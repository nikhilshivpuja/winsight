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

function deduplicateEvents(events: DiagnosticEvent[]): DiagnosticEvent[] {
  const grouped = new Map<string, { first: DiagnosticEvent; count: number }>();

  for (const ev of events) {
    const normalizedMsg = ev.message.replace(/\s+/g, ' ').trim().slice(0, 140);
    const key = `${ev.source}|${ev.eventId ?? 'none'}|${ev.level}|${normalizedMsg}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.count += 1;
      // Keep most recent timestamp on representative entry
      if (ev.timestamp > existing.first.timestamp) {
        existing.first = { ...existing.first, timestamp: ev.timestamp };
      }
    } else {
      grouped.set(key, { first: ev, count: 1 });
    }
  }

  return Array.from(grouped.values()).map(({ first, count }) =>
    count > 1
      ? {
          ...first,
          message: `${first.message} [repeated ${count}x in window]`,
        }
      : first,
  );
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

    const deduped = deduplicateEvents(kept);
    deduplicatedCount += kept.length - deduped.length;

    return {
      ...probe,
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
