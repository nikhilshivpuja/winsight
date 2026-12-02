import {
  OFFICIAL_FEEDBACK_EMAIL,
  PROBE_CATALOG,
  type PlaybookId,
  type ProbeId,
  type TriageDecision,
} from '@winsight/shared';

interface PlaybookRule {
  id: PlaybookId;
  summary: string;
  keywords: RegExp[];
  fuzzyTerms: string[];
  probes: ProbeId[];
  defaultWindowHours: number;
}

const PLAYBOOK_RULES: PlaybookRule[] = [
  {
    id: 'unexpected_restart',
    summary: 'Investigate unexpected restarts, shutdowns, or Blue Screen crashes',
    keywords: [
      /\b(restart(?:ed|ing)?|reboot(?:ed|ing)?|shut\s?down|bsod|blue\s?screen|power\s?off|turned off|kernel[- ]?power)\b/i,
    ],
    fuzzyTerms: ['restart', 'restarted', 'reboot', 'shutdown', 'bluescreen', 'kernel'],
    probes: ['restart_events', 'reliability_records', 'windows_update_history', 'minidump_metadata'],
    defaultWindowHours: 24,
  },
  {
    id: 'sleep_battery',
    summary: 'Investigate battery drain, sleep failures, or unexpected laptop wakes',
    keywords: [
      /\b(sleep|woke\s?up|wake\s?up|battery|drain(?:ed|ing)?|hibernat|modern standby|hot in (?:my )?bag|overnight)\b/i,
    ],
    fuzzyTerms: ['battery', 'sleeping', 'hibernate', 'hibernation', 'overnight', 'standby'],
    probes: ['sleep_battery_report', 'wake_timers', 'restart_events'],
    defaultWindowHours: 48,
  },
  {
    id: 'gaming_performance',
    summary:
      'Investigate game crashes, FPS stutter, DirectX/Vulkan/GPU TDR resets, anti-cheat errors, and HAGS/Game Mode state',
    keywords: [
      /\b(game(?:s|ing)?|fps|stutter(?:ing)?|microstutter|frame\s?drop(?:s)?|framedrop(?:s)?|directx|dx11|dx12|dxgi|vulkan|shader(?:s)?|tdr|4101|nvlddmkm|amdkmdag|anti[- ]?cheat|easyanticheat|battleye|vanguard|vgk|vgc|steam|valorant|fortnite|apex|cs2|cyberpunk|elden\s?ring|hags|game\s?mode|gamedvr)\b/i,
    ],
    fuzzyTerms: ['gaming', 'stutter', 'stuttering', 'directx', 'vulkan', 'shader', 'anticheat', 'vanguard'],
    probes: ['gaming_diagnostics', 'app_device_crashes', 'live_performance', 'predictive_health', 'restart_events'],
    defaultWindowHours: 48,
  },
  {
    id: 'live_sluggishness',
    summary: 'Investigate system slowness, lag, high CPU/RAM/disk, or fan/thermal throttling',
    keywords: [
      /\b(slow|sluggish|lag(?:gy|ging)?|stutter|freez(?:e|ing)|unresponsive|fan(?:s)?\s?(?:loud|spin)|overheat|thermal|100%\s?(?:disk|cpu)|high\s?(?:cpu|ram|memory|disk))\b/i,
    ],
    fuzzyTerms: ['sluggish', 'lagging', 'freeze', 'freezing', 'unresponsive', 'overheat', 'thermal'],
    probes: ['live_performance', 'boot_performance', 'reliability_records'],
    defaultWindowHours: 12,
  },
  {
    id: 'app_device_crash',
    summary:
      'Investigate GPU/video artifacts, TDR resets, app freezes/crashes, display/dock issues, input/biometrics, or hardware failing after updates',
    keywords: [
      /\b(crash(?:ed|es|ing)?|app\s?hang|not responding|wi-?fi|bluetooth|audio|sound|gpu|graphics?(?:\s*cards?)?|video(?:\s*(?:card|window|playback|glitch|noise|artifact|corrupt\w*))?|vram|rtx|geforce|radeon|artifact(?:s|ing)?|glitch(?:es|ing)?|checkerboard|pixelat\w*|noise\s+pattern\w*|tearing|dwm|desktop\s+window\s+manager|nvidia|amd|driver(?:s)?|display|monitor|screen|flicker(?:ing)?|hdmi|displayport|usb-?c|thunderbolt|usb4|dock|touchpad|trackpad|keyboard|mouse|stylus|pen|touchscreen|webcam|camera|windows\s?hello|fingerprint|biometric|npu|chipset|sd\s?card|card\s?reader|printer|spooler|after (?:an? )?update)\b/i,
    ],
    fuzzyTerms: [
      'graphic',
      'graphics',
      'video',
      'artifact',
      'artifacts',
      'glitch',
      'checkerboard',
      'nvidia',
      'radeon',
      'geforce',
      'driver',
      'drivers',
      'display',
      'monitor',
      'flicker',
      'bluetooth',
      'touchpad',
      'keyboard',
      'camera',
      'webcam',
      'printer',
    ],
    probes: [
      'app_device_crashes',
      'gaming_diagnostics',
      'predictive_health',
      'reliability_records',
      'windows_update_history',
    ],
    defaultWindowHours: 48,
  },
  {
    id: 'storage_usb',
    summary: 'Investigate USB/thumbdrive disconnects, SMART/NVMe alerts, or disk I/O errors',
    keywords: [
      /\b(usb|thumb\s?drive|flash\s?drive|pen\s?drive|external\s?(?:drive|hdd|ssd)|disconnect(?:ed|ing)?|reconnect(?:ed|ing)?|surprise\s?remov|eject(?:ed|ing)?|nvme|stornvme|ssd|hdd|storage\s?(?:drive|error)|disk\s?(?:error|errors|reset|failing)|bad\s?(?:sector|block)|ntfs|smart\s+(?:status|health|error|errors|drive|disk|ssd|hdd))\b/i,
      /\bSMART\b/,
    ],
    fuzzyTerms: ['disconnect', 'reconnect', 'storage', 'thumbdrive', 'pendrive'],
    probes: ['storage_usb_health', 'predictive_health', 'app_device_crashes', 'windows_update_history'],
    defaultWindowHours: 48,
  },
  {
    id: 'hardware_info',
    summary: 'Inspect detailed native Windows PC hardware specs, RAM layout, motherboard, BIOS, and security state',
    keywords: [
      /\b(pc\s+specs?|system\s+info|hardware\s+(?:specs?|info|inventory)|specifications?|what\s+(?:cpu|processor|gpu|graphics\s+card|ram|memory|motherboard|board|bios|monitor|refresh\s+rate|specs?)|how\s+much\s+(?:ram|memory|vram)|ram\s+(?:speed|slots?|sticks?|mhz|mt\/s)|dimm(?:s)?|motherboard|baseboard|bios\s+version|secure\s+boot|tpm\s+(?:version|status)|xmp|expo|cpu\s+cores)\b/i,
    ],
    fuzzyTerms: ['specifications', 'motherboard', 'baseboard'],
    probes: ['hardware_inventory'],
    defaultWindowHours: 1,
  },
];

/**
 * Restricted Damerau-Levenshtein distance <= 1 checker for typo tolerance
 * (e.g. "grpahic" -> "graphic", "batteyr" -> "battery").
 */
function isWithinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;

  if (a.length === b.length) {
    let diffs = 0;
    const diffIdx: number[] = [];
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        diffs += 1;
        diffIdx.push(i);
        if (diffs > 2) return false;
      }
    }
    if (diffs === 1) return true;
    if (diffs === 2) {
      const [i, j] = diffIdx;
      return j === i + 1 && a[i] === b[j] && a[j] === b[i];
    }
    return false;
  }

  const shorter = a.length < b.length ? a : b;
  const longer = a.length < b.length ? b : a;
  let si = 0;
  let li = 0;
  let skipped = false;
  while (si < shorter.length && li < longer.length) {
    if (shorter[si] === longer[li]) {
      si += 1;
      li += 1;
    } else if (!skipped) {
      skipped = true;
      li += 1;
    } else {
      return false;
    }
  }
  return true;
}

function countFuzzyKeywordMatches(normalized: string, canonicalTerms: string[]): number {
  const words = normalized
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 5);
  let hits = 0;
  for (const word of words) {
    if (canonicalTerms.some((term) => isWithinOneEdit(word, term))) {
      hits += 1;
    }
  }
  return hits;
}

const UNSUPPORTED_HINTS: Array<{ pattern: RegExp; topic: string; explanation: string }> = [
  {
    pattern: /\b(bitlocker|tpm recovery|bios flash|uefi firmware|packet capture|wireshark|firewall rule|malware|virus|ransomware)\b/i,
    topic: 'Security / Firmware / Network Packet Diagnostics',
    explanation:
      'WinSight does not currently have specialized sensors for BitLocker/BIOS firmware recovery, deep packet capture, or malware forensics.',
  },
];

export function extractTimeWindow(question: string, now: Date = new Date()): {
  windowHours: number;
  targetTimeIso?: string;
} {
  const minMatch = question.match(/(\d+|half\s+an)\s*(?:min|minute)s?\s*(?:ago|back)/i);
  if (minMatch) {
    const raw = minMatch[1].toLowerCase();
    const mins = raw.includes('half') ? 30 : Math.max(1, Number.parseInt(raw, 10));
    const target = new Date(now.getTime() - mins * 60_000);
    return {
      windowHours: Math.max(2, Math.ceil(mins / 60) + 1),
      targetTimeIso: target.toISOString(),
    };
  }

  const hrMatch = question.match(/(\d+|an?)\s*hours?\s*(?:ago|back)/i);
  if (hrMatch) {
    const raw = hrMatch[1].toLowerCase();
    const hours = raw === 'a' || raw === 'an' ? 1 : Math.max(1, Number.parseInt(raw, 10));
    const target = new Date(now.getTime() - hours * 3_600_000);
    return {
      windowHours: Math.min(168, Math.max(4, hours + 2)),
      targetTimeIso: target.toISOString(),
    };
  }

  if (/\b(last night|overnight|yesterday)\b/i.test(question)) {
    return { windowHours: 48 };
  }

  if (/\b(2\s*days?\s*ago|two\s*days?\s*ago|couple\s*(?:of\s*)?days?\s*ago|this week|past few days|lately)\b/i.test(question)) {
    return { windowHours: 72 };
  }

  return { windowHours: 24 };
}

export function triageQuestion(question: string, now: Date = new Date()): TriageDecision {
  const normalized = question.trim();
  const timeInfo = extractTimeWindow(normalized, now);

  for (const hint of UNSUPPORTED_HINTS) {
    if (hint.pattern.test(normalized)) {
      return {
        playbook: 'missing_probe',
        summary: hint.topic,
        windowHours: timeInfo.windowHours,
        targetTimeIso: timeInfo.targetTimeIso,
        probes: [],
        adminProbes: [],
        missingCapability: {
          topic: hint.topic,
          explanation: hint.explanation,
        },
      };
    }
  }

  // Score playbooks so multi-symptom queries (e.g., "restarted and now slow") pick the strongest match
  let bestRule: PlaybookRule | null = null;
  let bestScore = 0;
  for (const rule of PLAYBOOK_RULES) {
    let score = 0;
    for (const kw of rule.keywords) {
      const flags = kw.flags.includes('g') ? kw.flags : `${kw.flags}g`;
      const matches = normalized.match(new RegExp(kw.source, flags));
      if (matches) {
        score += matches.length;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestRule = rule;
    }
  }

  // If exact keywords miss (for example due to typos like "grpahic card"), fall back to edit-distance-1 matching
  if (!bestRule) {
    for (const rule of PLAYBOOK_RULES) {
      const fuzzyScore = countFuzzyKeywordMatches(normalized, rule.fuzzyTerms);
      if (fuzzyScore > bestScore) {
        bestScore = fuzzyScore;
        bestRule = rule;
      }
    }
  }

  if (!bestRule) {
    return {
      playbook: 'missing_probe',
      summary: 'Unsupported diagnostic topic',
      windowHours: timeInfo.windowHours,
      targetTimeIso: timeInfo.targetTimeIso,
      probes: [],
      adminProbes: [],
      missingCapability: {
        topic: normalized.slice(0, 120) || 'General system question',
        explanation:
          "WinSight doesn't have a dedicated diagnostic probe for this question yet—we'll build it soon.",
      },
    };
  }

  const adminProbes = bestRule.probes
    .map((id) => PROBE_CATALOG[id])
    .filter((def) => def.requiresAdmin)
    .map((def) => ({
      probeId: def.id,
      title: def.title,
      reason: def.adminReason,
    }));

  return {
    playbook: bestRule.id,
    summary: bestRule.summary,
    windowHours: Math.max(timeInfo.windowHours, bestRule.defaultWindowHours === 48 ? 48 : timeInfo.windowHours),
    targetTimeIso: timeInfo.targetTimeIso,
    probes: bestRule.probes,
    adminProbes,
  };
}

export function buildMissingProbeMailto(
  _feedbackEmail: string,
  topic: string,
  osVersion: string,
): string {
  const safeRecipient = OFFICIAL_FEEDBACK_EMAIL;
  const subject = encodeURIComponent(`[WinSight][Probe-Request] ${topic.slice(0, 80)}`);
  const body = encodeURIComponent(
    [
      'Tag: #winsight #winsight-probe-request',
      '',
      'Hi WinSight team,',
      '',
      'I ran into a question that WinSight does not have a diagnostic probe for yet:',
      `Requested capability: ${topic}`,
      `OS Version: ${osVersion}`,
      '',
      '(Note: No private logs or personal machine identifiers were attached.)',
    ].join('\n'),
  );
  return `mailto:${safeRecipient}?subject=${subject}&body=${body}`;
}

export function buildGeneralFeedbackMailto(): string {
  const subject = encodeURIComponent('[WinSight][Feedback] Desktop App Feedback');
  const body = encodeURIComponent(
    [
      'Tag: #winsight #winsight-feedback',
      '',
      'Hi WinSight team,',
      '',
      'Feedback / Suggestion:',
      '',
      '(Note: No private logs or personal machine identifiers were attached.)',
    ].join('\n'),
  );
  return `mailto:${OFFICIAL_FEEDBACK_EMAIL}?subject=${subject}&body=${body}`;
}
