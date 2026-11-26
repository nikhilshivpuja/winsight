import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, CollectorResponse } from '@winsight/shared';
import { runDiagnosticPipeline, triageQuestion } from '../src/index.js';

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
    expect(result.diagnosis.missingProbe?.mailtoUrl).toContain('mailto:feedback@example.com');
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
});
