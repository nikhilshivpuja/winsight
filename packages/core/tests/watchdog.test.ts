import { describe, expect, it } from 'vitest';
import type { CollectorResponse, EarlyWarning, FlightRecorderSnapshot } from '@winsight/shared';
import {
  evaluatePredictiveSignals,
  mergeAndFilterWatchdogWarnings,
} from '../src/index.js';

function makeSnap(
  idx: number,
  overrides: Partial<FlightRecorderSnapshot> = {},
): FlightRecorderSnapshot {
  return {
    capturedAt: new Date(Date.UTC(2026, 10, 26, 10, idx)).toISOString(),
    cpuPercent: 25,
    memoryUsedPercent: 60,
    diskActivePercent: 10,
    onBattery: false,
    thermalThrottling: false,
    topProcesses: [{ name: 'AppHelper', pid: 100, cpuPercent: 5, memoryMb: 300 }],
    ...overrides,
  };
}

describe('evaluatePredictiveSignals', () => {
  it('ignores single transient blips without raising false alarms', () => {
    const snapshots = [
      makeSnap(0, { diskActivePercent: 95, thermalThrottling: true }),
      makeSnap(1),
      makeSnap(2),
    ];
    const collectorResponse: CollectorResponse = {
      schemaVersion: '1.0',
      os: 'windows',
      osVersion: 'Windows 11',
      machineContext: {},
      collectedAt: new Date().toISOString(),
      elevated: false,
      results: [
        {
          probeId: 'predictive_health',
          status: 'ok',
          requiresAdmin: false,
          collectedAsAdmin: false,
          durationMs: 10,
          summary: { smartPredictFailure: false, kernelPower41Count7d: 1 },
          events: [
            {
              id: '1',
              timestamp: new Date().toISOString(),
              source: 'WHEA-Logger',
              channel: 'System',
              eventId: 17,
              level: 'warning',
              message: 'Single corrected hardware warning',
            },
          ],
        },
      ],
    };

    const candidates = evaluatePredictiveSignals({ snapshots, collectorResponse });
    expect(candidates).toHaveLength(0);
  });

  it('detects repeating WHEA errors, SMART failure, thermal throttling, disk saturation, and memory leaks', () => {
    const snapshots = Array.from({ length: 8 }, (_, idx) =>
      makeSnap(idx, {
        diskActivePercent: 94,
        thermalThrottling: true,
        memoryUsedPercent: 85,
        topProcesses: [{ name: 'LeakyService', pid: 222, cpuPercent: 12, memoryMb: 300 + idx * 90 }],
      }),
    );

    const collectorResponse: CollectorResponse = {
      schemaVersion: '1.0',
      os: 'windows',
      osVersion: 'Windows 11',
      machineContext: {},
      collectedAt: new Date().toISOString(),
      elevated: false,
      results: [
        {
          probeId: 'predictive_health',
          status: 'ok',
          requiresAdmin: false,
          collectedAsAdmin: false,
          durationMs: 12,
          summary: { smartPredictFailure: true, kernelPower41Count7d: 2 },
          events: [
            { id: 'w1', timestamp: '2026-11-26T09:00:00Z', source: 'WHEA-Logger', channel: 'System', eventId: 17, level: 'warning', message: 'PCIe error' },
            { id: 'w2', timestamp: '2026-11-26T09:05:00Z', source: 'WHEA-Logger', channel: 'System', eventId: 17, level: 'warning', message: 'PCIe error' },
            { id: 'w3', timestamp: '2026-11-26T09:10:00Z', source: 'WHEA-Logger', channel: 'System', eventId: 17, level: 'warning', message: 'PCIe error' },
          ],
        },
      ],
    };

    const rules = evaluatePredictiveSignals({ snapshots, collectorResponse }).map((c) => c.ruleId);
    expect(rules).toContain('disk_saturation_trend');
    expect(rules).toContain('memory_creep_leak');
    expect(rules).toContain('sustained_thermal_throttling');
    expect(rules).toContain('storage_smart_or_io');
    expect(rules).toContain('whea_hardware_errors');
    expect(rules).toContain('repeated_abrupt_power_loss');
  });

  it('respects 24h cooldown and snooze dismissals', () => {
    const now = new Date('2026-11-26T15:00:00Z');
    const candidates = evaluatePredictiveSignals({
      snapshots: Array.from({ length: 5 }, (_, i) => makeSnap(i, { diskActivePercent: 96 })),
    });

    const first = mergeAndFilterWatchdogWarnings(candidates, [], now);
    expect(first.toNotify).toHaveLength(1);

    // Within 24h cooldown & same evidence fingerprint: no duplicate upsert or toast
    const second = mergeAndFilterWatchdogWarnings(
      candidates,
      first.upserts,
      new Date('2026-11-26T16:00:00Z'),
    );
    expect(second.upserts).toHaveLength(0);
    expect(second.toNotify).toHaveLength(0);

    // Snoozed for 24h: new episode increments occurrenceCount and records timestamp quietly
    const snoozed: EarlyWarning[] = [
      { ...first.upserts[0], dismissedUntil: '2026-11-27T15:00:00Z', status: 'snoozed' },
    ];
    const laterCandidates = evaluatePredictiveSignals({
      snapshots: Array.from({ length: 5 }, (_, i) =>
        makeSnap(i + 30, {
          capturedAt: new Date(Date.UTC(2026, 10, 26, 18, i)).toISOString(),
          diskActivePercent: 97,
        }),
      ),
    });
    const third = mergeAndFilterWatchdogWarnings(laterCandidates, snoozed, new Date('2026-11-26T18:10:00Z'));
    expect(third.toNotify).toHaveLength(0);
    expect(third.upserts).toHaveLength(1);
    expect(third.upserts[0].status).toBe('snoozed');
    expect(third.upserts[0].occurrenceCount).toBe(2);
    expect(third.upserts[0].occurrenceTimestamps).toHaveLength(2);
  });

  it('tracks repeats while ignored forever without waking, and only re-alerts after investigation on newer events', () => {
    const collectorA: CollectorResponse = {
      schemaVersion: '1.0',
      os: 'windows',
      osVersion: 'Windows 11',
      machineContext: {},
      collectedAt: '2026-11-28T10:00:00Z',
      elevated: false,
      results: [
        {
          probeId: 'predictive_health',
          status: 'ok',
          requiresAdmin: false,
          collectedAsAdmin: false,
          durationMs: 10,
          summary: {},
          events: [
            {
              id: 'nv1',
              timestamp: '2026-11-28T10:00:00Z',
              source: 'nvlddmkm',
              channel: 'System',
              eventId: 153,
              level: 'error',
              message: 'NV error 1',
            },
          ],
        },
      ],
    };

    const candA = evaluatePredictiveSignals({ snapshots: [], collectorResponse: collectorA });
    const initial = mergeAndFilterWatchdogWarnings(candA, [], new Date('2026-11-28T10:05:00Z'));
    expect(initial.upserts).toHaveLength(1);

    // Investigated at 10:10 -> old 10:00 event must NOT re-trigger
    const investigated: EarlyWarning[] = [
      {
        ...initial.upserts[0],
        status: 'investigated',
        investigatedAt: '2026-11-28T10:10:00Z',
      },
    ];
    const staleScan = mergeAndFilterWatchdogWarnings(candA, investigated, new Date('2026-11-29T12:00:00Z'));
    expect(staleScan.upserts).toHaveLength(0);
    expect(staleScan.toNotify).toHaveLength(0);

    // New event at 11:00 after investigation -> reactivates cleanly with count = 2
    const collectorB: CollectorResponse = {
      ...collectorA,
      results: [
        {
          ...collectorA.results[0],
          events: [
            ...collectorA.results[0].events,
            {
              id: 'nv2',
              timestamp: '2026-11-28T11:00:00Z',
              source: 'nvlddmkm',
              channel: 'System',
              eventId: 153,
              level: 'error',
              message: 'NV error 2',
            },
          ],
        },
      ],
    };
    const candB = evaluatePredictiveSignals({ snapshots: [], collectorResponse: collectorB });
    const reTriggered = mergeAndFilterWatchdogWarnings(candB, investigated, new Date('2026-11-28T11:05:00Z'));
    expect(reTriggered.toNotify).toHaveLength(1);
    expect(reTriggered.upserts[0].status).toBe('active');
    expect(reTriggered.upserts[0].occurrenceCount).toBe(2);

    // Ignored forever -> still logs new repeats silently without notifying or changing status
    const ignoredForever: EarlyWarning[] = [
      {
        ...initial.upserts[0],
        status: 'ignored',
      },
    ];
    const ignoredRepeat = mergeAndFilterWatchdogWarnings(candB, ignoredForever, new Date('2026-11-28T11:05:00Z'));
    expect(ignoredRepeat.toNotify).toHaveLength(0);
    expect(ignoredRepeat.upserts).toHaveLength(1);
    expect(ignoredRepeat.upserts[0].status).toBe('ignored');
    expect(ignoredRepeat.upserts[0].occurrenceCount).toBe(2);
    expect(ignoredRepeat.upserts[0].occurrenceTimestamps).toContain('2026-11-28T11:00:00Z');
  });

  it('excludes browsers, Steam, and Windows Update from memory-leak and disk-saturation false alarms', () => {
    const snapshots = Array.from({ length: 8 }, (_, idx) =>
      makeSnap(idx, {
        diskActivePercent: 96,
        memoryUsedPercent: 86,
        topProcesses: [
          { name: 'chrome', pid: 10, cpuPercent: 10, memoryMb: 800 + idx * 120 },
          { name: 'TiWorker', pid: 20, cpuPercent: 25, memoryMb: 200 },
        ],
      }),
    );

    const rules = evaluatePredictiveSignals({ snapshots }).map((c) => c.ruleId);
    expect(rules).not.toContain('memory_creep_leak');
    expect(rules).not.toContain('disk_saturation_trend');
  });

  it('catches critical nvlddmkm driver faults and repeated DWM/DirectX crashes without triggering on random app crashes', () => {
    const collectorWithNvFault: CollectorResponse = {
      schemaVersion: '1.0',
      os: 'windows',
      osVersion: 'Windows 11',
      machineContext: {},
      collectedAt: new Date().toISOString(),
      elevated: false,
      results: [
        {
          probeId: 'predictive_health',
          status: 'ok',
          requiresAdmin: false,
          collectedAsAdmin: false,
          durationMs: 14,
          summary: {},
          events: [
            {
              id: 'nv1',
              timestamp: '2026-11-28T10:00:00Z',
              source: 'nvlddmkm',
              channel: 'System',
              eventId: 153,
              level: 'error',
              message: 'The description for Event ID 153 from source nvlddmkm cannot be found.',
            },
          ],
        },
      ],
    };

    const nvWarnings = evaluatePredictiveSignals({ snapshots: [], collectorResponse: collectorWithNvFault });
    expect(nvWarnings).toHaveLength(1);
    expect(nvWarnings[0].ruleId).toBe('gpu_tdr_instability');
    expect(nvWarnings[0].severity).toBe('high');

    const collectorWithRandomAppCrash: CollectorResponse = {
      ...collectorWithNvFault,
      results: [
        {
          probeId: 'predictive_health',
          status: 'ok',
          requiresAdmin: false,
          collectedAsAdmin: false,
          durationMs: 14,
          summary: {},
          events: [
            {
              id: 'app1',
              timestamp: '2026-11-28T10:00:00Z',
              source: 'Application Error',
              channel: 'Application',
              eventId: 1000,
              level: 'error',
              message: 'Faulting application name: notepad.exe, faulting module: ucrtbase.dll',
            },
          ],
        },
      ],
    };
    expect(
      evaluatePredictiveSignals({ snapshots: [], collectorResponse: collectorWithRandomAppCrash }),
    ).toHaveLength(0);
  });
});
