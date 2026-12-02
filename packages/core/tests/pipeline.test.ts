import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, CollectorResponse } from '@winsight/shared';
import { collectorResponseFromAudit, runDiagnosticPipeline, triageQuestion } from '../src/index.js';

const baseSettings: AppSettings = {
  llm: {
    provider: 'openrouter',
    model: 'openai/gpt-4o-mini',
    apiKey: 'sk-or-test',
  },
  search: {
    provider: 'openrouter_online',
  },
  trayCollectorEnabled: false,
  startMinimizedOnBoot: false,
  feedbackEmail: 'feedback@example.com',
  auditRetentionDays: 14,
};

const sampleCollector: CollectorResponse = {
  schemaVersion: '1.0',
  os: 'windows',
  osVersion: 'Microsoft Windows NT 10.0.22631.0',
  machineContext: {
    username: 'alex',
    hostname: 'WORK-PC',
    userSid: 'S-1-5-21-999-888-777-1001',
    wifiSsid: 'OfficeWifi',
    localIps: ['10.0.0.15'],
  },
  collectedAt: '2026-11-26T05:00:00.000Z',
  elevated: false,
  results: [
    {
      probeId: 'restart_events',
      status: 'ok',
      requiresAdmin: false,
      collectedAsAdmin: false,
      durationMs: 25,
      summary: { plannedRestartCount: 1 },
      events: [
        {
          id: 'sys:1',
          timestamp: '2026-11-26T04:30:00.000Z',
          source: 'User32',
          channel: 'System',
          eventId: 1074,
          level: 'info',
          message:
            'The process C:\\Windows\\System32\\UsoClient.exe initiated the restart of WORK-PC for user C:\\Users\\alex on behalf of Windows Update.',
        },
      ],
    },
  ],
};

describe('runDiagnosticPipeline', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns missing_probe fallback with sanitized mailto without invoking collector/LLM', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const triage = triageQuestion('Can you extract BitLocker recovery keys?');
    const result = await runDiagnosticPipeline({
      id: 'diag-1',
      auditId: 'aud-1',
      question: 'Can you extract BitLocker recovery keys?',
      triage,
      settings: baseSettings,
      osVersion: 'Windows 11',
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.diagnosis.playbook).toBe('missing_probe');
    expect(result.diagnosis.missingProbe?.mailtoUrl).toContain('mailto:workwithme@shivpuja.in');
    expect(result.audit).toBeUndefined();
  });

  it('scrubs PII, records pre/post audit payloads, and formats cited diagnosis', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  confidence: 'Confirmed',
                  bottomLine: 'Windows Update automatically restarted your PC.',
                  whyItHappened: 'UsoClient.exe initiated a planned Event 1074 reboot.',
                  nextSteps: [
                    {
                      title: 'Set Active Hours in Windows Update',
                      instructions: 'Open Settings > Windows Update > Advanced options > Active hours.',
                      risk: 'Safe',
                      riskNote: 'Prevents automatic restarts while you are actively working.',
                      sourceUrl: 'https://support.microsoft.com/en-us/windows/manage-restarts',
                      sourceLabel: 'Microsoft Support',
                    },
                  ],
                  extraWebUrls: [
                    { title: 'Microsoft Support', url: 'https://support.microsoft.com/en-us/windows/manage-restarts' },
                    { title: 'Spam Fixer', url: 'https://restoro.com/fake' },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const triage = triageQuestion('Why did my laptop restart half an hour ago?');
    const result = await runDiagnosticPipeline({
      id: 'diag-2',
      auditId: 'aud-2',
      question: 'Why did my laptop restart half an hour ago?',
      triage,
      collectorResponse: sampleCollector,
      settings: baseSettings,
    });

    expect(result.audit).toBeDefined();
    expect(result.audit?.preScrubPayload).toContain('alex');
    expect(result.audit?.preScrubPayload).toContain('WORK-PC');
    expect(result.audit?.postScrubPayload).not.toContain('alex');
    expect(result.audit?.postScrubPayload).not.toContain('WORK-PC');

    expect(result.diagnosis.confidence).toBe('Confirmed');
    expect(result.diagnosis.nextSteps[0].risk).toBe('Safe');
    expect(result.diagnosis.localReceipts).toHaveLength(1);
    expect(result.diagnosis.webSources.map((w) => w.domain)).toEqual(['support.microsoft.com']);
  });

  it('filters out redundant recommendations like turning on Small Memory Dumps when already enabled', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  confidence: 'Likely',
                  bottomLine: 'Sudden power cutoff with BugcheckCode 0x00000000.',
                  whyItHappened: 'Small Memory Dumps are already enabled, but power dropped abruptly.',
                  nextSteps: [
                    {
                      title: 'Enable Small Memory Dumps',
                      instructions: 'Open System Properties and turn on Small Memory Dumps (256 KB).',
                      risk: 'Safe',
                      riskNote: 'Low risk.',
                    },
                    {
                      title: 'Inspect power adapter and battery',
                      instructions: 'Check USB-C PD cable and battery connector.',
                      risk: 'Safe',
                      riskNote: 'Physical inspection.',
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const collectorWithConfig: CollectorResponse = {
      ...sampleCollector,
      results: [
        {
          ...sampleCollector.results[0],
          summary: {
            ...sampleCollector.results[0].summary,
            crashDumpEnabled: true,
            crashDumpConfig: 'Small Memory Dump 256KB (3)',
            fastStartupEnabled: false,
          },
        },
      ],
    };

    const triage = triageQuestion('Why did my laptop shut down yesterday?');
    const result = await runDiagnosticPipeline({
      id: 'diag-3',
      auditId: 'aud-3',
      question: 'Why did my laptop shut down yesterday?',
      triage,
      collectorResponse: collectorWithConfig,
      settings: baseSettings,
    });

    expect(result.diagnosis.nextSteps).toHaveLength(1);
    expect(result.diagnosis.nextSteps[0].title).toBe('Inspect power adapter and battery');
  });

  it('defaults to fast 1-pass grounding even on ambiguous 0x00000000 shutdown unless deepGrounding is enabled', async () => {
    const ambiguousCollector: CollectorResponse = {
      ...sampleCollector,
      results: [
        {
          probeId: 'restart_events',
          status: 'ok',
          requiresAdmin: false,
          collectedAsAdmin: false,
          durationMs: 22,
          summary: { unexpectedShutdownCount: 1, plannedRestartCount: 0 },
          events: [
            {
              id: 'sys:41',
              timestamp: '2026-11-26T04:55:00.000Z',
              source: 'Microsoft-Windows-Kernel-Power',
              channel: 'System',
              eventId: 41,
              level: 'critical',
              message:
                'The system has rebooted without cleanly shutting down first. BugcheckCode 0x00000000.',
            },
          ],
        },
      ],
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  confidence: 'Likely',
                  bottomLine: 'Unexpected shutdown occurred with BugcheckCode 0x0.',
                  whyItHappened: 'Fast 1-pass result completed.',
                  nextSteps: [],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const triage = triageQuestion('Why did my laptop shut down yesterday?');
    const result = await runDiagnosticPipeline({
      id: 'diag-fast-1pass',
      auditId: 'aud-fast-1pass',
      question: 'Why did my laptop shut down yesterday?',
      triage,
      collectorResponse: ambiguousCollector,
      settings: baseSettings,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(result.diagnosis.groundingMode).toBe('fast_1pass');
  });

  it('reuses saved audit snapshot for 2-pass deepGrounding without :online on Step 1 and scrubs AI queries', async () => {
    const ambiguousCollector: CollectorResponse = {
      ...sampleCollector,
      results: [
        {
          probeId: 'restart_events',
          status: 'ok',
          requiresAdmin: false,
          collectedAsAdmin: false,
          durationMs: 22,
          summary: { unexpectedShutdownCount: 1, plannedRestartCount: 0 },
          events: [
            {
              id: 'sys:41',
              timestamp: '2026-11-26T04:55:00.000Z',
              source: 'Microsoft-Windows-Kernel-Power',
              channel: 'System',
              eventId: 41,
              level: 'critical',
              message:
                'The system has rebooted without cleanly shutting down first. BugcheckCode 0x00000000.',
            },
          ],
        },
      ],
    };

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    narrowQueries: [
                      'Kernel-Power Event 41 BugcheckCode 0x0 on WORK-PC for alex C:\\Users\\alex\\dump',
                    ],
                    broadQueries: ['Windows 11 sudden power loss vs thermal shutdown'],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    confidence: 'Inconclusive',
                    bottomLine: 'Sudden power cutoff with BugcheckCode 0x0.',
                    whyItHappened: 'No pre-crash driver dump was recorded.',
                    nextSteps: [],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    const triage = triageQuestion('Why did my laptop shut down yesterday?');
    const rehydrated = collectorResponseFromAudit({
      id: 'aud-saved',
      createdAt: '2026-11-26T05:00:00.000Z',
      question: 'Why did my laptop shut down yesterday?',
      playbook: 'unexpected_restart',
      preScrubPayload: JSON.stringify(ambiguousCollector),
      postScrubPayload: JSON.stringify(ambiguousCollector),
      redactionCounts: {},
    });

    const logs: string[] = [];
    const deepResult = await runDiagnosticPipeline({
      id: 'diag-step1',
      auditId: 'aud-step1',
      question: 'Why did my laptop shut down yesterday?',
      triage,
      collectorResponse: rehydrated,
      settings: baseSettings,
      deepGrounding: true,
      completedSteps: ['Update BIOS firmware'],
      followUpNote: 'Still happening after BIOS update when on battery',
      onLog: (entry) => logs.push(`${entry.level}:${entry.scope}`),
    });

    expect(deepResult.diagnosis.groundingMode).toBe('deep_2pass');
    expect(logs).toContain('info:pipeline:step1');
    expect(logs).toContain('info:pipeline:llm');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const step1Body = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body ?? '{}'));
    const step2Body = JSON.parse(String(fetchSpy.mock.calls[1]?.[1]?.body ?? '{}'));
    expect(step1Body.model).not.toContain(':online');
    expect(step1Body.plugins).toBeUndefined();
    expect(step2Body.model).toContain(':online');

    const step1Evidence = JSON.parse(step1Body.messages[1].content);
    expect(step1Evidence.alreadyCompletedSteps).toEqual(['Update BIOS firmware']);
    expect(step1Evidence.remainingIssueNote).toBe(
      'Still happening after BIOS update when on battery',
    );

    const step2UserPrompt = JSON.parse(step2Body.messages[1].content);
    expect(step2UserPrompt.alreadyCompletedSteps).toEqual(['Update BIOS firmware']);
    expect(step2UserPrompt.remainingIssueNote).toBe(
      'Still happening after BIOS update when on battery',
    );
    expect(step2UserPrompt.targetedSearchHints).toHaveLength(2);
    expect(step2UserPrompt.targetedSearchHints.join(' ')).not.toContain('alex');
    expect(step2UserPrompt.targetedSearchHints.join(' ')).not.toContain('WORK-PC');
    expect(step2UserPrompt.targetedSearchHints[1]).toBe(
      'Windows 11 sudden power loss vs thermal shutdown',
    );
  });

  it('gracefully falls back when Step 1 returns malformed JSON during deepGrounding', async () => {
    const ambiguousCollector: CollectorResponse = {
      ...sampleCollector,
      results: [
        {
          probeId: 'restart_events',
          status: 'ok',
          requiresAdmin: false,
          collectedAsAdmin: false,
          durationMs: 22,
          summary: { unexpectedShutdownCount: 1, plannedRestartCount: 0 },
          events: [
            {
              id: 'sys:41',
              timestamp: '2026-11-26T04:55:00.000Z',
              source: 'Microsoft-Windows-Kernel-Power',
              channel: 'System',
              eventId: 41,
              level: 'critical',
              message:
                'The system has rebooted without cleanly shutting down first. BugcheckCode 0x00000000.',
            },
          ],
        },
      ],
    };

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: 'Not valid JSON at all, sorry!' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    confidence: 'Inconclusive',
                    bottomLine: 'Unexpected shutdown occurred without a memory dump.',
                    whyItHappened: 'Fallback diagnostic path completed cleanly.',
                    nextSteps: [],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    const triage = triageQuestion('Why did my laptop shut down unexpectedly?');
    const result = await runDiagnosticPipeline({
      id: 'diag-malformed',
      auditId: 'aud-malformed',
      question: 'Why did my laptop shut down unexpectedly?',
      triage,
      collectorResponse: ambiguousCollector,
      settings: baseSettings,
      deepGrounding: true,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(result.diagnosis.confidence).toBe('Inconclusive');
    const step2Body = JSON.parse(String(fetchSpy.mock.calls[1]?.[1]?.body ?? '{}'));
    const step2UserPrompt = JSON.parse(step2Body.messages[1].content);
    expect(step2UserPrompt.targetedSearchHints).toBeUndefined();
  });
});
