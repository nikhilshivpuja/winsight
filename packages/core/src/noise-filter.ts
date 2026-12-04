import type { CollectorResponse, DiagnosticEvent, ProbeResult } from '@winsight/shared';

interface BenignSignature {
  sourcePattern: RegExp;
  eventIds?: number[];
  messagePattern?: RegExp;
}

/**
 * Well-known benign Windows Event Log chatter that frequently alarms users
 * despite occurring routinely on healthy machines.
 */
const BENIGN_SIGNATURES: BenignSignature[] = [
  {
    sourcePattern: /DistributedCOM/i,
    eventIds: [10016],
  },
  {
    sourcePattern: /Kernel-EventTracing/i,
    eventIds: [2, 3],
    messagePattern: /Session ".*" failed to start|backing file.*reached/i,
  },
  {
    sourcePattern: /Service Control Manager/i,
    eventIds: [7036, 7040],
  },
  {
    sourcePattern: /DeviceSetupManager/i,
    eventIds: [131],
    messagePattern: /Metadata staging failed/i,
  },
];

function isBenignEvent(event: DiagnosticEvent, criticalTimestampsMs: number[]): boolean {
  if (event.level === 'critical') {
    return false;
  }

  const matched = BENIGN_SIGNATURES.some((sig) => {
    if (!sig.sourcePattern.test(event.source)) {
      return false;
    }
    if (sig.eventIds && (event.eventId === undefined || !sig.eventIds.includes(event.eventId))) {
      return false;
    }
    if (sig.messagePattern && !sig.messagePattern.test(event.message)) {
      return false;
    }
    return true;
  });

  if (!matched) {
    return false;
  }

  // Keep even noisy warnings if they occur within 60 seconds of a critical event
  const ts = Date.parse(event.timestamp);
  if (!Number.isNaN(ts)) {
    const nearCritical = criticalTimestampsMs.some((critTs) => Math.abs(ts - critTs) <= 60_000);
    if (nearCritical) {
      return false;
    }
  }

  return true;
}

export interface CrashExecutableBucket {
  executable: string;
  count: number;
  percentage: number;
  latestTimestamp: string;
  modules?: string[];
}

export interface CrashAnalysisSummary {
  totalEvent1000Crashes: number;
  totalEvent1002Hangs: number;
  totalEvent1001WerReports: number;
  buckets: CrashExecutableBucket[];
  oneLineSummary?: string;
}

function basenameExe(raw: string): string {
  const normalized = raw.trim().replace(/^["']|["']$/g, '');
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] || normalized;
}

/**
 * Extracts the faulting executable basename from Event 1000/1001/1002 messages or metadata.
 */
export function extractFaultingExecutable(event: DiagnosticEvent): string | undefined {
  const meta = event.metadata;
  if (meta) {
    for (const key of ['AppName', 'appName', 'param0']) {
      const val = meta[key];
      if (typeof val === 'string' && /\.exe$/i.test(val.trim())) {
        return basenameExe(val);
      }
    }
  }

  const explicit = event.message.match(/Faulting application name:\s*([^\s,;]+)/i);
  if (explicit?.[1]) {
    return basenameExe(explicit[1]);
  }

  const exeMatch = event.message.match(/\b([A-Za-z0-9_.\-]+\.exe)\b/i);
  if (exeMatch?.[1]) {
    return basenameExe(exeMatch[1]);
  }

  return undefined;
}

/**
 * Extracts the faulting module basename (e.g. nvwgf2umx.dll, ntdll.dll) from Event 1000 messages or metadata.
 */
export function extractFaultingModule(event: DiagnosticEvent): string | undefined {
  const meta = event.metadata;
  if (meta) {
    for (const key of ['ModuleName', 'moduleName', 'param3']) {
      const val = meta[key];
      if (typeof val === 'string') {
        const cleaned = basenameExe(val);
        if (cleaned && cleaned !== '-') {
          return cleaned;
        }
      }
    }
  }

  const explicit = event.message.match(/Faulting module name:\s*([^\s,;]+)/i);
  if (explicit?.[1]) {
    const cleaned = basenameExe(explicit[1]);
    if (cleaned && cleaned !== '-') {
      return cleaned;
    }
  }

  return undefined;
}

function formatModuleBreakdown(
  moduleMap: Map<string, { displayName: string; count: number }>,
  limit = 5,
): string[] | undefined {
  if (moduleMap.size === 0) return undefined;
  return Array.from(moduleMap.values())
    .sort((a, b) => b.count - a.count || a.displayName.localeCompare(b.displayName))
    .slice(0, limit)
    .map((m) => `${m.displayName} (${m.count})`);
}

function recordModule(
  moduleMap: Map<string, { displayName: string; count: number }>,
  moduleName: string | undefined,
): void {
  if (!moduleName) return;
  const key = moduleName.toLowerCase();
  const existing = moduleMap.get(key);
  if (existing) {
    existing.count += 1;
  } else {
    moduleMap.set(key, { displayName: moduleName, count: 1 });
  }
}

/**
 * Separates Event 1000 (APPCRASH) from Event 1002 (AppHang) and non-fatal Event 1001 (WER),
 * buckets Event 1000 crashes by executable, and generates a one-line plain-English summary.
 */
export function summarizeCrashBuckets(events: DiagnosticEvent[]): CrashAnalysisSummary {
  const crash1000 = events.filter((e) => e.eventId === 1000);
  const hang1002 = events.filter((e) => e.eventId === 1002);
  const wer1001 = events.filter((e) => e.eventId === 1001);

  const grouped = new Map<
    string,
    {
      displayName: string;
      count: number;
      latestTimestamp: string;
      modules: Map<string, { displayName: string; count: number }>;
    }
  >();
  for (const ev of crash1000) {
    const exe = extractFaultingExecutable(ev) ?? 'unknown.exe';
    const mod = extractFaultingModule(ev);
    const key = exe.toLowerCase();
    const existing = grouped.get(key);
    if (existing) {
      existing.count += 1;
      if (ev.timestamp > existing.latestTimestamp) {
        existing.latestTimestamp = ev.timestamp;
      }
      recordModule(existing.modules, mod);
    } else {
      const modules = new Map<string, { displayName: string; count: number }>();
      recordModule(modules, mod);
      grouped.set(key, {
        displayName: exe,
        count: 1,
        latestTimestamp: ev.timestamp,
        modules,
      });
    }
  }

  const total = crash1000.length;
  const buckets: CrashExecutableBucket[] = Array.from(grouped.values())
    .sort((a, b) => b.count - a.count || b.latestTimestamp.localeCompare(a.latestTimestamp))
    .map((item) => {
      const modules = formatModuleBreakdown(item.modules);
      return {
        executable: item.displayName,
        count: item.count,
        percentage: total > 0 ? Math.round((item.count * 100) / total) : 0,
        latestTimestamp: item.latestTimestamp,
        ...(modules ? { modules } : {}),
      };
    });

  let oneLineSummary: string | undefined;
  if (total > 0 && buckets.length > 0) {
    const top = buckets[0];
    const otherApps = buckets.length - 1;
    if (otherApps === 0) {
      oneLineSummary = `${top.executable} accounts for all ${total} Event 1000 crash(es).`;
    } else if (top.count >= 2 && top.percentage >= 45) {
      const allOthersSingle = buckets.slice(1).every((b) => b.count === 1);
      if (allOthersSingle) {
        oneLineSummary = `${top.executable} accounts for ${top.count} of ${total} Event 1000 crashes (${top.percentage}%), alongside ${otherApps} other app(s) crashing once each.`;
      } else {
        const runners = buckets
          .slice(1, 3)
          .map((b) => `${b.executable} (${b.count})`)
          .join(', ');
        const remaining = Math.max(0, otherApps - Math.min(2, otherApps));
        const tail = remaining > 0 ? `, and ${remaining} other app(s)` : '';
        oneLineSummary = `${top.executable} accounts for ${top.count} of ${total} Event 1000 crashes (${top.percentage}%), followed by ${runners}${tail}.`;
      }
    } else {
      const topList = buckets
        .slice(0, 3)
        .map((b) => `${b.executable} (${b.count})`)
        .join(', ');
      oneLineSummary = `${total} Event 1000 crashes spread across ${buckets.length} executables (${topList}).`;
    }
  }

  return {
    totalEvent1000Crashes: total,
    totalEvent1002Hangs: hang1002.length,
    totalEvent1001WerReports: wer1001.length,
    buckets,
    oneLineSummary,
  };
}

function deduplicateEvents(events: DiagnosticEvent[]): DiagnosticEvent[] {
  const grouped = new Map<
    string,
    {
      first: DiagnosticEvent;
      count: number;
      modules: Map<string, { displayName: string; count: number }>;
    }
  >();

  for (const ev of events) {
    const isAppLifecycle = ev.eventId === 1000 || ev.eventId === 1001 || ev.eventId === 1002;
    const exeKey = isAppLifecycle ? extractFaultingExecutable(ev)?.toLowerCase() : undefined;
    const mod = ev.eventId === 1000 ? extractFaultingModule(ev) : undefined;
    const normalizedMsg = ev.message.replace(/\s+/g, ' ').trim().slice(0, 140);
    const key = exeKey
      ? `${ev.source}|${ev.eventId}|exe:${exeKey}`
      : `${ev.source}|${ev.eventId ?? 'none'}|${ev.level}|${normalizedMsg}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.count += 1;
      recordModule(existing.modules, mod);
      // Keep most recent timestamp on representative entry
      if (ev.timestamp > existing.first.timestamp) {
        existing.first = { ...ev, message: ev.message };
      }
    } else {
      const modules = new Map<string, { displayName: string; count: number }>();
      recordModule(modules, mod);
      grouped.set(key, { first: ev, count: 1, modules });
    }
  }

  return Array.from(grouped.values()).map(({ first, count, modules }) => {
    if (count <= 1) return first;
    const moduleList = modules.size > 1 ? formatModuleBreakdown(modules) : undefined;
    const moduleSuffix = moduleList ? ` (faulting modules: ${moduleList.join(', ')})` : '';
    return {
      ...first,
      message: `${first.message} [repeated ${count}x in window]${moduleSuffix}`,
    };
  });
}

export interface NoiseFilterStats {
  suppressedCount: number;
  deduplicatedCount: number;
}

export function filterCollectorNoise(response: CollectorResponse): {
  filtered: CollectorResponse;
  stats: NoiseFilterStats;
} {
  const criticalTimestampsMs: number[] = [];
  for (const result of response.results) {
    for (const ev of result.events) {
      if (ev.level === 'critical') {
        const parsed = Date.parse(ev.timestamp);
        if (!Number.isNaN(parsed)) {
          criticalTimestampsMs.push(parsed);
        }
      }
    }
  }

  let suppressedCount = 0;
  let deduplicatedCount = 0;

  const filteredResults: ProbeResult[] = response.results.map((probe) => {
    const kept: DiagnosticEvent[] = [];
    for (const ev of probe.events) {
      if (isBenignEvent(ev, criticalTimestampsMs)) {
        suppressedCount += 1;
      } else {
        kept.push(ev);
      }
    }

    const crashSummary = summarizeCrashBuckets(kept);
    const deduped = deduplicateEvents(kept);
    deduplicatedCount += kept.length - deduped.length;

    const updatedSummary = { ...probe.summary };
    if (
      crashSummary.totalEvent1000Crashes > 0 ||
      crashSummary.totalEvent1002Hangs > 0 ||
      crashSummary.totalEvent1001WerReports > 0
    ) {
      if (updatedSummary.appCrash1000Count === undefined) {
        updatedSummary.appCrash1000Count = crashSummary.totalEvent1000Crashes;
      }
      if (updatedSummary.appHang1002Count === undefined) {
        updatedSummary.appHang1002Count = crashSummary.totalEvent1002Hangs;
      }
      if (updatedSummary.werReport1001Count === undefined) {
        updatedSummary.werReport1001Count = crashSummary.totalEvent1001WerReports;
      }
      if (!Array.isArray(updatedSummary.crashBuckets) && crashSummary.buckets.length > 0) {
        updatedSummary.crashBuckets = crashSummary.buckets.slice(0, 10);
      }
      if (!updatedSummary.crashConcentrationSummary && crashSummary.oneLineSummary) {
        updatedSummary.crashConcentrationSummary = crashSummary.oneLineSummary;
      }
    }

    return {
      ...probe,
      summary: updatedSummary,
      events: deduped.sort((a, b) => b.timestamp.localeCompare(a.timestamp)),
    };
  });

  return {
    filtered: {
      ...response,
      results: filteredResults,
    },
    stats: {
      suppressedCount,
      deduplicatedCount,
    },
  };
}
