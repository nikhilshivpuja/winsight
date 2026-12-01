import type {
  CollectorResponse,
  EarlyWarning,
  FlightRecorderSnapshot,
  PredictiveRuleId,
  WarningSeverity,
} from '@winsight/shared';

export interface EarlyWarningCandidate {
  ruleId: PredictiveRuleId;
  severity: WarningSeverity;
  title: string;
  summary: string;
  predictedRisk: string;
  recommendedAction: string;
  suggestedQuestion: string;
  evidenceSummary: string[];
  evidenceFingerprint: string;
  latestEvidenceAt?: string;
}

const DEFAULT_COOLDOWN_MS = 24 * 3_600_000;
const SNAPSHOT_EPISODE_BUCKET_MS = 15 * 60_000;
const MAX_OCCURRENCE_TIMESTAMPS = 100;

function fingerprintEvents(
  events: Array<{ id: string; timestamp: string; eventId?: number }>,
): { fingerprint: string; latestAt?: string } {
  if (events.length === 0) {
    return { fingerprint: 'empty' };
  }
  const ordered = [...events].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  const latestAt = ordered[0]?.timestamp;
  const sig = ordered
    .slice(0, 12)
    .map((e) => `${e.timestamp}|${e.eventId ?? ''}|${e.id}`)
    .join(';');
  return {
    fingerprint: `events:${ordered.length}:${sig}`,
    latestAt,
  };
}

function fingerprintSnapshots(
  snaps: FlightRecorderSnapshot[],
  prefix: string,
): { fingerprint: string; latestAt?: string } {
  if (snaps.length === 0) {
    return { fingerprint: `${prefix}:empty` };
  }
  const ordered = [...snaps].sort((a, b) => b.capturedAt.localeCompare(a.capturedAt));
  const latestAt = ordered[0].capturedAt;
  const ms = Date.parse(latestAt);
  const bucket = Number.isFinite(ms) ? Math.floor(ms / SNAPSHOT_EPISODE_BUCKET_MS) : latestAt;
  return {
    fingerprint: `${prefix}:bucket:${bucket}`,
    latestAt,
  };
}

/**
 * Processes whose RAM growth or disk burst is usually legitimate user activity
 * (browsers, game updaters, Windows Update, IDEs/compilers) so we avoid noisy alerts.
 */
const EXPECTED_MEMORY_HEAVY_PROCS =
  /^(chrome|msedge|firefox|brave|opera|vivaldi|steam|steamwebhelper|epicgameslauncher|code|devenv|msbuild|node|dotnet|cargo|rustc|blender|premiere|obs64)$/i;

const EXPECTED_DISK_BURST_PROCS =
  /^(tiworker|trustedinstaller|msiexec|steam|epicgameslauncher|battle\.net|robocopy|onedrive)$/i;

function detectMemoryCreep(snapshots: FlightRecorderSnapshot[]): {
  processName: string;
  deltaMb: number;
  latestMemoryPercent: number;
} | null {
  if (snapshots.length < 6) return null;

  // Snapshots may arrive newest-first; sort chronologically oldest -> newest
  const ordered = [...snapshots]
    .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))
    .slice(-10);

  const latest = ordered[ordered.length - 1];
  if (latest.memoryUsedPercent < 80) return null;

  const seriesByProc = new Map<string, number[]>();
  for (const snap of ordered) {
    for (const proc of snap.topProcesses) {
      if (EXPECTED_MEMORY_HEAVY_PROCS.test(proc.name)) continue;
      const list = seriesByProc.get(proc.name) ?? [];
      list.push(proc.memoryMb);
      seriesByProc.set(proc.name, list);
    }
  }

  for (const [name, vals] of seriesByProc.entries()) {
    if (vals.length < 6) continue;
    let monotonicIncreases = 0;
    for (let i = 1; i < vals.length; i++) {
      if (vals[i] >= vals[i - 1]) monotonicIncreases += 1;
    }
    const delta = vals[vals.length - 1] - vals[0];
    if (monotonicIncreases >= vals.length - 2 && delta >= 400) {
      return {
        processName: name,
        deltaMb: Math.round(delta),
        latestMemoryPercent: latest.memoryUsedPercent,
      };
    }
  }

  return null;
}

export function evaluatePredictiveSignals(input: {
  snapshots: FlightRecorderSnapshot[];
  collectorResponse?: CollectorResponse;
}): EarlyWarningCandidate[] {
  const warnings: EarlyWarningCandidate[] = [];
  const snapshots = [...input.snapshots].sort((a, b) =>
    b.capturedAt.localeCompare(a.capturedAt),
  );

  // 1. Flight Recorder Trend Rules
  const recentTen = snapshots.slice(0, 10);
  const throttleHits = recentTen.filter((s) => s.thermalThrottling === true).length;
  const recentFive = snapshots.slice(0, 5);
  const diskSatHits = recentFive.filter((s) => s.diskActivePercent >= 90).length;
  const allExpectedDiskBursts =
    recentFive.length === 5 &&
    recentFive.every((s) =>
      s.topProcesses.some((p) => EXPECTED_DISK_BURST_PROCS.test(p.name)),
    );

  if (recentFive.length === 5 && diskSatHits === 5 && !allExpectedDiskBursts) {
    const fp = fingerprintSnapshots(recentFive, 'disk_sat');
    warnings.push({
      ruleId: 'disk_saturation_trend',
      severity: 'medium',
      title: 'Sustained Storage Saturation Detected',
      summary: `Your disk stayed at ≥90% busy across ${diskSatHits} consecutive Flight Recorder samples.`,
      predictedRisk: 'Severe UI freezes, app hangs, or storage timeout resets if sustained.',
      recommendedAction: 'Check which process is saturating disk I/O and inspect drive health.',
      suggestedQuestion: 'Why is my PC so slow and disk usage staying near 100%?',
      evidenceSummary: recentFive.map(
        (s) =>
          `${s.capturedAt}: Disk ${s.diskActivePercent}% (Top: ${s.topProcesses[0]?.name ?? 'unknown'})`,
      ),
      evidenceFingerprint: fp.fingerprint,
      latestEvidenceAt: fp.latestAt,
    });
  }

  const memCreep = detectMemoryCreep(snapshots);
  if (memCreep) {
    const fp = fingerprintSnapshots(recentTen.slice(0, 1), `mem_creep:${memCreep.processName}`);
    warnings.push({
      ruleId: 'memory_creep_leak',
      severity: 'medium',
      title: `Possible Memory Leak in ${memCreep.processName}`,
      summary: `${memCreep.processName} grew by +${memCreep.deltaMb} MB across recent Flight Recorder snapshots while system RAM reached ${memCreep.latestMemoryPercent}%.`,
      predictedRisk: 'Out-of-memory slowdowns, browser/app crashes, or forced pagefile thrashing.',
      recommendedAction: 'Restart the growing app or check for updates/extensions.',
      suggestedQuestion: `Why is my PC slowing down and ${memCreep.processName} memory climbing?`,
      evidenceSummary: [
        `${memCreep.processName} grew +${memCreep.deltaMb} MB; system RAM at ${memCreep.latestMemoryPercent}%`,
      ],
      evidenceFingerprint: fp.fingerprint,
      latestEvidenceAt: fp.latestAt,
    });
  }

  // 2. Windows Event & Hardware Signature Rules (from predictive_health probe)
  const predictiveProbe = input.collectorResponse?.results.find(
    (r) => r.probeId === 'predictive_health',
  );
  const events = predictiveProbe?.events ?? [];
  const summary = predictiveProbe?.summary ?? {};

  const smartFailure = summary.smartPredictFailure === true;
  const smartEvents = events.filter((e) => /MSStorageDriver_FailurePredictStatus/i.test(e.source));
  const storageEvents = events.filter((e) =>
    /\b(stornvme|disk|ntfs|iaStor)/i.test(e.source),
  );
  if (smartFailure || storageEvents.length >= 2) {
    const matched = [...smartEvents, ...storageEvents];
    const fp = fingerprintEvents(matched);
    warnings.push({
      ruleId: 'storage_smart_or_io',
      severity: smartFailure ? 'critical' : 'high',
      title: smartFailure
        ? 'Drive SMART Predicts Hardware Failure'
        : 'Repeated Storage / NVMe I/O Warnings',
      summary: smartFailure
        ? 'Windows WMI SMART health reported PredictFailure = True on a storage drive.'
        : `Detected ${storageEvents.length} storage controller/disk warnings (${storageEvents.map((e) => e.eventId).join(', ')}) recently.`,
      predictedRisk: 'Potential SSD/HDD failure, data corruption, or sudden freezes/crashes.',
      recommendedAction: 'Back up important files immediately and inspect drive SMART health.',
      suggestedQuestion: 'My storage drive logged SMART or NVMe disk errors—what should I do?',
      evidenceSummary: [
        ...(smartFailure ? ['WMI MSStorageDriver_FailurePredictStatus: PredictFailure = true'] : []),
        ...storageEvents.slice(0, 4).map((e) => `[${e.timestamp}] ${e.source} (${e.eventId}): ${e.message.slice(0, 140)}`),
      ],
      evidenceFingerprint: smartFailure && matched.length === 0 ? 'smart:true' : fp.fingerprint,
      latestEvidenceAt: fp.latestAt,
    });
  }

  const wheaEvents = events.filter((e) => /WHEA-Logger/i.test(e.source));
  if (wheaEvents.length >= 3) {
    const fp = fingerprintEvents(wheaEvents);
    warnings.push({
      ruleId: 'whea_hardware_errors',
      severity: 'high',
      title: 'Rising WHEA Corrected Hardware Errors',
      summary: `Windows logged ${wheaEvents.length} WHEA-Logger hardware error events recently.`,
      predictedRisk: 'Increasing likelihood of Blue Screens (BSODs) or sudden hardware reboots.',
      recommendedAction: 'Check BIOS/chipset updates, thermals, RAM seating, or disable aggressive undervolts/overclocks.',
      suggestedQuestion: 'Why is Windows logging WHEA-Logger hardware errors and could it cause crashes?',
      evidenceSummary: wheaEvents
        .slice(0, 4)
        .map((e) => `[${e.timestamp}] Event ${e.eventId}: ${e.message.slice(0, 140)}`),
      evidenceFingerprint: fp.fingerprint,
      latestEvidenceAt: fp.latestAt,
    });
  }

  const gpuDriverErrors = events.filter((e) =>
    /\b(nvlddmkm|amdwddmg|amdkmdag)\b/i.test(e.source) || e.eventId === 4109,
  );
  const gpuEvents = events.filter(
    (e) =>
      e.eventId === 4101 ||
      e.eventId === 4109 ||
      /LiveKernelReport/i.test(e.source) ||
      /\b(nvlddmkm|amdwddmg|amdkmdag)\b/i.test(e.source) ||
      /\b(dwm\.exe|d3d11\.dll|d3d12\.dll|dxgi\.dll|vulkan-1\.dll|nvlddmkm|nvwgf2umx|amdwddmg|amdkmdag|aticfx64|amdxc64|igd10iumd)\b/i.test(
        e.message,
      ),
  );
  if (gpuDriverErrors.length >= 1 || gpuEvents.length >= 2) {
    const fp = fingerprintEvents(gpuEvents);
    warnings.push({
      ruleId: 'gpu_tdr_instability',
      severity: gpuDriverErrors.length >= 1 || gpuEvents.length >= 3 ? 'high' : 'medium',
      title: 'Critical GPU Driver Errors / Display Resets Detected',
      summary: `Detected ${gpuEvents.length} critical GPU event(s) (TDR resets, NVIDIA/AMD driver faults, DirectX/DWM crashes, or watchdog dumps) recently.`,
      predictedRisk: 'Visual artifacts, application/game crashes, screen blackouts, or full system restarts.',
      recommendedAction: 'Inspect Display 4101 / nvlddmkm / amdwddmg logs and perform a clean WHQL GPU driver reinstall.',
      suggestedQuestion: 'Are my graphics card drivers or Display 4101 TDRs causing instability or visual artifacts?',
      evidenceSummary: gpuEvents
        .slice(0, 4)
        .map((e) => `[${e.timestamp}] ${e.source}${e.eventId ? ` (${e.eventId})` : ''}: ${e.message.slice(0, 140)}`),
      evidenceFingerprint: fp.fingerprint,
      latestEvidenceAt: fp.latestAt,
    });
  }

  const thermalEvents = events.filter(
    (e) => /Kernel-Processor-Power/i.test(e.source) && e.eventId === 37,
  );
  if (throttleHits >= 5 || thermalEvents.length >= 3) {
    const throttledSnaps = recentTen.filter((s) => s.thermalThrottling === true);
    const fp =
      thermalEvents.length >= 3
        ? fingerprintEvents(thermalEvents)
        : fingerprintSnapshots(throttledSnaps, 'thermal');
    warnings.push({
      ruleId: 'sustained_thermal_throttling',
      severity: 'medium',
      title: 'Sustained CPU Thermal / Power Throttling',
      summary:
        throttleHits >= 5
          ? `CPU clock throttling appeared in ${throttleHits} of the last ${recentTen.length} Flight Recorder snapshots.`
          : `Windows logged ${thermalEvents.length} processor speed-limit events (Event ID 37).`,
      predictedRisk: 'Chronic slowdowns under load or eventual thermal shutdowns.',
      recommendedAction: 'Check blocked vents/fans, power plan, and high-CPU background tasks.',
      suggestedQuestion: 'Why is my laptop thermal throttling and running slow?',
      evidenceSummary: [
        ...(throttleHits >= 5 ? [`Flight Recorder thermalThrottling=true (${throttleHits}/${recentTen.length} samples)`] : []),
        ...thermalEvents.slice(0, 3).map((e) => `[${e.timestamp}] Event 37: ${e.message.slice(0, 140)}`),
      ],
      evidenceFingerprint: fp.fingerprint,
      latestEvidenceAt: fp.latestAt,
    });
  }

  const kp41Events = events.filter((e) => e.eventId === 41);
  const kp41Count = Number(summary.kernelPower41Count7d ?? 0);
  if (kp41Count >= 2) {
    const fp = fingerprintEvents(kp41Events);
    warnings.push({
      ruleId: 'repeated_abrupt_power_loss',
      severity: 'high',
      title: 'Multiple Abrupt Reboots / Power Losses This Week',
      summary: `Windows recorded ${kp41Count} Kernel-Power 41 unexpected restarts in the past 7 days.`,
      predictedRisk: 'Recurring data loss risk from unstable power delivery, battery, or driver crashes.',
      recommendedAction: 'Investigate recent shutdowns and inspect battery/charger and Event 41 BugcheckCodes.',
      suggestedQuestion: 'Why has my laptop restarted unexpectedly multiple times this week?',
      evidenceSummary: kp41Events
        .slice(0, 4)
        .map((e) => `[${e.timestamp}] Event 41: ${e.message.slice(0, 140)}`),
      evidenceFingerprint: kp41Events.length > 0 ? fp.fingerprint : `kp41:${kp41Count}`,
      latestEvidenceAt: fp.latestAt,
    });
  }

  return warnings;
}

function normalizeStatus(prev?: EarlyWarning): EarlyWarning['status'] {
  if (!prev) return 'active';
  const raw = prev.status as string;
  if (raw === 'dismissed') {
    return prev.dismissedUntil ? 'snoozed' : 'ignored';
  }
  return prev.status;
}

function appendOccurrenceTimestamp(existing: string[] | undefined, nextTs: string): string[] {
  const base = existing ? [...existing] : [];
  if (base[base.length - 1] !== nextTs) {
    base.push(nextTs);
  }
  return base.slice(-MAX_OCCURRENCE_TIMESTAMPS);
}

export function mergeAndFilterWatchdogWarnings(
  candidates: EarlyWarningCandidate[],
  existing: EarlyWarning[],
  now: Date = new Date(),
): {
  upserts: EarlyWarning[];
  toNotify: EarlyWarning[];
} {
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const existingByRule = new Map(existing.map((w) => [w.ruleId, w]));

  const upserts: EarlyWarning[] = [];
  const toNotify: EarlyWarning[] = [];

  for (const cand of candidates) {
    const prev = existingByRule.get(cand.ruleId);
    const incidentAt = cand.latestEvidenceAt ?? nowIso;

    if (!prev) {
      const record: EarlyWarning = {
        id: `warn-${cand.ruleId}`,
        ruleId: cand.ruleId,
        severity: cand.severity,
        title: cand.title,
        summary: cand.summary,
        predictedRisk: cand.predictedRisk,
        recommendedAction: cand.recommendedAction,
        suggestedQuestion: cand.suggestedQuestion,
        evidenceSummary: cand.evidenceSummary,
        firstSeenAt: nowIso,
        lastSeenAt: nowIso,
        lastNotifiedAt: nowIso,
        status: 'active',
        occurrenceCount: 1,
        occurrenceTimestamps: [incidentAt],
        lastEvidenceFingerprint: cand.evidenceFingerprint,
      };
      upserts.push(record);
      toNotify.push(record);
      continue;
    }

    const prevStatus = normalizeStatus(prev);
    const prevCount = prev.occurrenceCount ?? Math.max(1, prev.occurrenceTimestamps?.length ?? 1);
    const prevTimestamps =
      prev.occurrenceTimestamps && prev.occurrenceTimestamps.length > 0
        ? prev.occurrenceTimestamps
        : [prev.lastSeenAt || prev.firstSeenAt];
    const isNewIncident =
      Boolean(prev.lastEvidenceFingerprint)
        ? cand.evidenceFingerprint !== prev.lastEvidenceFingerprint
        : cand.latestEvidenceAt
          ? Date.parse(cand.latestEvidenceAt) > Date.parse(prevTimestamps[prevTimestamps.length - 1] ?? prev.lastSeenAt)
          : false;

    if (prevStatus === 'investigated') {
      const investigatedMs = prev.investigatedAt ? Date.parse(prev.investigatedAt) : Date.parse(prev.lastSeenAt);
      const evidenceMs = cand.latestEvidenceAt ? Date.parse(cand.latestEvidenceAt) : NaN;
      const occurredAfterInvestigation =
        isNewIncident &&
        (Number.isFinite(evidenceMs) ? evidenceMs > investigatedMs : nowMs > investigatedMs);
      if (!occurredAfterInvestigation) {
        continue;
      }

      const nextTimestamps = appendOccurrenceTimestamp(prevTimestamps, incidentAt);
      const record: EarlyWarning = {
        ...prev,
        severity: cand.severity,
        title: cand.title,
        summary: cand.summary,
        predictedRisk: cand.predictedRisk,
        recommendedAction: cand.recommendedAction,
        suggestedQuestion: cand.suggestedQuestion,
        evidenceSummary: cand.evidenceSummary,
        lastSeenAt: nowIso,
        lastNotifiedAt: nowIso,
        dismissedUntil: undefined,
        investigatedAt: undefined,
        investigatedDiagnosisId: undefined,
        status: 'active',
        occurrenceCount: prevCount + 1,
        occurrenceTimestamps: nextTimestamps,
        lastEvidenceFingerprint: cand.evidenceFingerprint,
      };
      upserts.push(record);
      toNotify.push(record);
      continue;
    }

    if (prevStatus === 'ignored') {
      if (!isNewIncident) {
        continue;
      }
      const nextTimestamps = appendOccurrenceTimestamp(prevTimestamps, incidentAt);
      upserts.push({
        ...prev,
        severity: cand.severity,
        title: cand.title,
        summary: cand.summary,
        evidenceSummary: cand.evidenceSummary,
        lastSeenAt: nowIso,
        status: 'ignored',
        dismissedUntil: undefined,
        occurrenceCount: prevCount + 1,
        occurrenceTimestamps: nextTimestamps,
        lastEvidenceFingerprint: cand.evidenceFingerprint,
      });
      continue;
    }

    if (prevStatus === 'snoozed') {
      const dismissedUntilMs = prev.dismissedUntil ? Date.parse(prev.dismissedUntil) : 0;
      if (dismissedUntilMs > nowMs) {
        // Still within 24h ignore: stay quiet, but count any genuinely new repeats & timestamps.
        if (!isNewIncident) {
          continue;
        }
        const nextTimestamps = appendOccurrenceTimestamp(prevTimestamps, incidentAt);
        upserts.push({
          ...prev,
          severity: cand.severity,
          title: cand.title,
          summary: cand.summary,
          evidenceSummary: cand.evidenceSummary,
          lastSeenAt: nowIso,
          status: 'snoozed',
          occurrenceCount: prevCount + 1,
          occurrenceTimestamps: nextTimestamps,
          lastEvidenceFingerprint: cand.evidenceFingerprint,
        });
        continue;
      }

      // 24h snooze has expired: only re-activate if new repeats occurred during snooze or right now.
      const prevLatestMs = Date.parse(prevTimestamps[prevTimestamps.length - 1] ?? prev.firstSeenAt);
      const lastNotifiedMs = prev.lastNotifiedAt ? Date.parse(prev.lastNotifiedAt) : 0;
      const repeatedDuringSnooze = Number.isFinite(prevLatestMs) && prevLatestMs > lastNotifiedMs;
      if (!isNewIncident && !repeatedDuringSnooze) {
        continue;
      }

      const nextCount = isNewIncident ? prevCount + 1 : prevCount;
      const nextTimestamps = isNewIncident
        ? appendOccurrenceTimestamp(prevTimestamps, incidentAt)
        : prevTimestamps;
      const record: EarlyWarning = {
        ...prev,
        severity: cand.severity,
        title: cand.title,
        summary: cand.summary,
        predictedRisk: cand.predictedRisk,
        recommendedAction: cand.recommendedAction,
        suggestedQuestion: cand.suggestedQuestion,
        evidenceSummary: cand.evidenceSummary,
        lastSeenAt: nowIso,
        lastNotifiedAt: nowIso,
        dismissedUntil: undefined,
        status: 'active',
        occurrenceCount: nextCount,
        occurrenceTimestamps: nextTimestamps,
        lastEvidenceFingerprint: cand.evidenceFingerprint,
      };
      upserts.push(record);
      toNotify.push(record);
      continue;
    }

    // Active status: update timestamp/count only when a genuinely new incident happens
    const lastNotifiedMs = prev.lastNotifiedAt ? Date.parse(prev.lastNotifiedAt) : 0;
    const cooldownExpired = !lastNotifiedMs || nowMs - lastNotifiedMs >= DEFAULT_COOLDOWN_MS;
    if (!isNewIncident && !cooldownExpired) {
      continue;
    }

    const nextCount = isNewIncident ? prevCount + 1 : prevCount;
    const nextTimestamps = isNewIncident
      ? appendOccurrenceTimestamp(prevTimestamps, incidentAt)
      : prevTimestamps;
    const shouldNotify = cooldownExpired && isNewIncident;

    const record: EarlyWarning = {
      ...prev,
      severity: cand.severity,
      title: cand.title,
      summary: cand.summary,
      predictedRisk: cand.predictedRisk,
      recommendedAction: cand.recommendedAction,
      suggestedQuestion: cand.suggestedQuestion,
      evidenceSummary: cand.evidenceSummary,
      lastSeenAt: isNewIncident ? nowIso : prev.lastSeenAt,
      lastNotifiedAt: shouldNotify ? nowIso : prev.lastNotifiedAt,
      dismissedUntil: undefined,
      status: 'active',
      occurrenceCount: nextCount,
      occurrenceTimestamps: nextTimestamps,
      lastEvidenceFingerprint: cand.evidenceFingerprint,
    };

    upserts.push(record);
    if (shouldNotify) {
      toNotify.push(record);
    }
  }

  return { upserts, toNotify };
}
