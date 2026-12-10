import { describe, expect, it } from 'vitest';
import {
  WINDOWS_TOOLS_CATALOG,
  isValidWindowsToolId,
  type CollectorResponse,
} from '@winsight/shared';
import {
  buildDiagnosticSearchQueries,
  buildGeneralFeedbackMailto,
  buildMissingProbeMailto,
  classifyUrlTrust,
  extractVerifiedSystemState,
  filterCollectorNoise,
  filterTrustedCitations,
  inferRecommendedToolId,
  needsAiQueryPlanning,
  parseStructuredDiagnosis,
  sanitizeSearchQuery,
  scrubCollectorResponse,
  summarizeCrashBuckets,
  triageQuestion,
} from '../src/index.js';

function makeFixtureResponse(): CollectorResponse {
  return {
    schemaVersion: '1.0',
    os: 'windows',
    osVersion: 'Microsoft Windows NT 10.0.22631.0',
    machineContext: {
      username: 'nikhi',
      hostname: 'LAPTOP-X99',
      userSid: 'S-1-5-21-1234567890-987654321-111111111-1001',
      wifiSsid: 'HomeFiber5G',
      localIps: ['192.168.1.42'],
      macAddresses: ['AA:BB:CC:DD:EE:FF'],
    },
    collectedAt: '2026-11-26T05:00:00.000Z',
    elevated: false,
    results: [
      {
        probeId: 'restart_events',
        status: 'ok',
        requiresAdmin: false,
        collectedAsAdmin: false,
        durationMs: 40,
        summary: { rebootCount: 1 },
        events: [
          {
            id: '1',
            timestamp: '2026-11-26T04:30:00.000Z',
            source: 'Microsoft-Windows-Kernel-Power',
            channel: 'System',
            eventId: 41,
            level: 'critical',
            message:
              'The system has rebooted without cleanly shutting down first on LAPTOP-X99 for user C:\\Users\\nikhi\\AppData\\Local. Bugcheck 0x00000116 nvlddmkm.sys.',
          },
          {
            id: '2',
            timestamp: '2026-11-26T04:00:00.000Z',
            source: 'Microsoft-Windows-DistributedCOM',
            channel: 'System',
            eventId: 10016,
            level: 'warning',
            message: 'The application-specific permission settings do not grant Local Activation permission for SID S-1-5-21-1234567890-987654321-111111111-1001.',
          },
          {
            id: '3',
            timestamp: '2026-11-26T04:05:00.000Z',
            source: 'Service Control Manager',
            channel: 'System',
            eventId: 7036,
            level: 'info',
            message: 'Background Intelligent Transfer Service entered the running state.',
          },
        ],
      },
    ],
  };
}

describe('triageQuestion', () => {
  it('routes unexpected restart questions and surfaces admin probes upfront', () => {
    const decision = triageQuestion('Why did my laptop restart half an hour ago?');
    expect(decision.playbook).toBe('unexpected_restart');
    expect(decision.probes).toContain('restart_events');
    expect(decision.probes).toContain('minidump_metadata');
    expect(decision.adminProbes.some((p) => p.probeId === 'minidump_metadata')).toBe(true);
    expect(decision.targetTimeIso).toBeTruthy();

    expect(triageQuestion('Why did my laptop shut down yesterday?').windowHours).toBe(48);
    expect(triageQuestion('Why did it restart 2 days ago?').windowHours).toBe(72);
  });

  it('routes sleep and battery drain questions with sleepstudy admin notice', () => {
    const decision = triageQuestion('Why did my laptop wake up in my bag and drain battery overnight?');
    expect(decision.playbook).toBe('sleep_battery');
    expect(decision.adminProbes.some((p) => p.probeId === 'sleep_battery_report')).toBe(true);
  });

  it('routes slowness questions to live_sluggishness', () => {
    const decision = triageQuestion('Why is my PC so slow and fans spinning loudly?');
    expect(decision.playbook).toBe('live_sluggishness');
    expect(decision.adminProbes).toHaveLength(0);
  });

  it('routes USB thumbdrive disconnect and SMART/NVMe disk questions to storage_usb', () => {
    const usbDecision = triageQuestion('can you tell me why my thumbdrive hot disconnected and reconnected');
    expect(usbDecision.playbook).toBe('storage_usb');
    expect(usbDecision.probes).toContain('storage_usb_health');

    const smartDecision = triageQuestion('My storage drive logged SMART or NVMe disk errors—what should I do?');
    expect(smartDecision.playbook).toBe('storage_usb');
    expect(smartDecision.probes).toContain('storage_usb_health');
    expect(smartDecision.probes).toContain('predictive_health');
  });

  it('routes monitors/docks, touchpad/stylus, camera/biometrics, NPU/chipset, and printer questions to app_device_crash', () => {
    expect(triageQuestion('Why did my external monitor and USB-C dock flicker?').playbook).toBe('app_device_crash');
    expect(triageQuestion('Why did my touchpad and fingerprint Windows Hello stop working?').playbook).toBe('app_device_crash');
    expect(triageQuestion('Why is my printer spooler stuck and SD card reader failing?').playbook).toBe('app_device_crash');
  });

  it('falls back cleanly to missing_probe for unsupported topics and builds sanitized mailto', () => {
    const decision = triageQuestion('Can you decode BitLocker TPM recovery keys?');
    expect(decision.playbook).toBe('missing_probe');
    expect(decision.missingCapability?.topic).toBe('Security / Firmware / Network Packet Diagnostics');

    const unknownDecision = triageQuestion('Why is my smart fridge failing to sync recipes?');
    expect(unknownDecision.playbook).toBe('missing_probe');
    expect(unknownDecision.missingCapability?.topic).toContain('fridge');

    const mailto = buildMissingProbeMailto('ignored@example.com', 'BitLocker TPM', 'Windows 11');
    expect(mailto).toContain('mailto:workwithme@shivpuja.in');
    expect(mailto).toContain(encodeURIComponent('[WinSight][Probe-Request]'));
    expect(mailto).toContain(encodeURIComponent('#winsight-probe-request'));
    expect(mailto).toContain('No%20private%20logs');

    const generalMailto = buildGeneralFeedbackMailto();
    expect(generalMailto).toContain('mailto:workwithme@shivpuja.in');
    expect(generalMailto).toContain(encodeURIComponent('[WinSight][Feedback]'));
  });
});

describe('filterCollectorNoise', () => {
  it('suppresses routine DCOM 10016 and SCM 7036 chatter outside critical windows', () => {
    const { filtered, stats } = filterCollectorNoise(makeFixtureResponse());
    expect(stats.suppressedCount).toBe(2);
    expect(filtered.results[0].events).toHaveLength(1);
    expect(filtered.results[0].events[0].eventId).toBe(41);
  });
});

describe('scrubCollectorResponse', () => {
  it('redacts usernames, paths, hostnames, SIDs, Wi-Fi SSIDs, MACs, and local IPs while keeping pre-scrub intact', () => {
    const fixture = makeFixtureResponse();
    fixture.hardwareProfile = {
      model: 'ProArt PX13',
      gpus: [{ name: 'NVIDIA GeForce RTX 4070', driverVersion: '32.0.15.6614' }],
      bluetoothAndAudio: [{ name: "nikhi's AirPods", deviceClass: 'Bluetooth' }],
    };
    fixture.results[0].events[0].message +=
      ' WiFi HomeFiber5G IP 192.168.1.42 MAC AA:BB:CC:DD:EE:FF email test@example.com';

    const { scrubbed, preScrubJson, postScrubJson, redactionCounts } =
      scrubCollectorResponse(fixture);

    expect(preScrubJson).toContain('nikhi');
    expect(preScrubJson).toContain('LAPTOP-X99');
    expect(postScrubJson).not.toContain('nikhi');
    expect(postScrubJson).not.toContain('LAPTOP-X99');
    expect(postScrubJson).not.toContain('HomeFiber5G');
    expect(scrubbed.hardwareProfile?.gpus?.[0]?.name).toBe('NVIDIA GeForce RTX 4070');
    expect(postScrubJson).not.toContain('192.168.1.42');
    expect(postScrubJson).not.toContain('AA:BB:CC:DD:EE:FF');
    expect(postScrubJson).not.toContain('test@example.com');
    expect(scrubbed.machineContext.username).toBe('<USER>');
    expect(redactionCounts.userPath).toBeGreaterThanOrEqual(1);
  });
});

describe('web-grounding trust filter', () => {
  it('allows Microsoft and Reddit while blocking SEO fixer/installer sites', () => {
    expect(classifyUrlTrust('https://learn.microsoft.com/en-us/windows/kernel-power')).toBe('official');
    expect(classifyUrlTrust('https://www.reddit.com/r/Windows11/comments/abc/kernel_power_41/')).toBe(
      'trusted_community',
    );
    expect(classifyUrlTrust('https://www.restoro.com/fix-kernel-power-41')).toBe('blocked');
    expect(
      classifyUrlTrust(
        'https://someblog.example/fix',
        'Download our repair tool now',
        'Scan your PC now with one-click fix',
      ),
    ).toBe('blocked');

    const filtered = filterTrustedCitations([
      { title: 'Restoro Fix', url: 'https://restoro.com/fix' },
      { title: 'Reddit Thread', url: 'https://reddit.com/r/techsupport/123' },
      { title: 'MS Docs', url: 'https://learn.microsoft.com/windows/event-41' },
    ]);
    expect(filtered.map((c) => c.domain)).toEqual(['learn.microsoft.com', 'reddit.com']);
  });

  it('builds scrubbed technical search queries without user PII', () => {
    const { scrubbed } = scrubCollectorResponse(makeFixtureResponse());
    const queries = buildDiagnosticSearchQueries('Why did my laptop restart?', scrubbed);
    expect(queries.length).toBeGreaterThan(0);
    expect(queries.join(' ')).toContain('nvlddmkm.sys');
    expect(queries.join(' ')).not.toContain('nikhi');
  });
});

describe('parseStructuredDiagnosis', () => {
  it('parses fenced JSON and filters untrusted extra URLs', () => {
    const raw = `\`\`\`json
{
  "confidence": "Confirmed",
  "bottomLine": "Your NVIDIA GPU driver crashed and triggered a reboot.",
  "whyItHappened": "Event 41 followed nvlddmkm.sys timeout.",
  "nextSteps": [
    {
      "title": "Update NVIDIA driver",
      "instructions": "Use official NVIDIA app or clean install.",
      "risk": "Needs Restart",
      "riskNote": "Screen will flicker briefly during driver install.",
      "sourceUrl": "https://www.nvidia.com/drivers",
      "sourceLabel": "NVIDIA"
    }
  ],
  "extraWebUrls": [
    { "title": "Sketchy Fixer", "url": "https://restoro.com/nvidia" },
    { "title": "Microsoft Support", "url": "https://support.microsoft.com/bsod" }
  ]
}
\`\`\``;
    const out = parseStructuredDiagnosis(raw, []);
    expect(out.confidence).toBe('Confirmed');
    expect(out.nextSteps[0].risk).toBe('Needs Restart');
    expect(out.webSources.map((s) => s.domain)).toEqual(['support.microsoft.com']);
  });
});

describe('2-step grounding mitigations', () => {
  it('skips AI query planning when logs already contain a .sys driver or planned 1074 reboot', () => {
    const fixture = makeFixtureResponse();
    expect(needsAiQueryPlanning(fixture)).toBe(false);

    const plannedOnly: CollectorResponse = {
      ...fixture,
      results: [
        {
          probeId: 'restart_events',
          status: 'ok',
          requiresAdmin: false,
          collectedAsAdmin: false,
          durationMs: 12,
          summary: { unexpectedShutdownCount: 0, plannedRestartCount: 1 },
          events: [],
        },
      ],
    };
    expect(needsAiQueryPlanning(plannedOnly)).toBe(false);
  });

  it('triggers AI query planning when Event 41 has ambiguous BugcheckCode 0x00000000', () => {
    const ambiguous = makeFixtureResponse();
    ambiguous.results = [
      {
        probeId: 'restart_events',
        status: 'ok',
        requiresAdmin: false,
        collectedAsAdmin: false,
        durationMs: 18,
        summary: { unexpectedShutdownCount: 1, plannedRestartCount: 0 },
        events: [
          {
            id: 'sys:41',
            timestamp: '2026-11-26T04:55:00.000Z',
            source: 'Microsoft-Windows-Kernel-Power',
            channel: 'System',
            eventId: 41,
            level: 'critical',
            message: 'The system has rebooted without cleanly shutting down first. BugcheckCode 0x00000000.',
          },
        ],
      },
    ];
    expect(needsAiQueryPlanning(ambiguous)).toBe(true);
  });

  it('scrubs PII, paths, registry keys, and quotes from planned search queries', () => {
    const cleaned = sanitizeSearchQuery(
      '"Kernel-Power 41" on LAPTOP-X99 for nikhi at C:\\Users\\nikhi\\dumps HKLM\\SOFTWARE\\Test',
      {
        username: 'nikhi',
        hostname: 'LAPTOP-X99',
        wifiSsid: 'HomeFiber5G',
      },
    );
    expect(cleaned).not.toContain('nikhi');
    expect(cleaned).not.toContain('LAPTOP-X99');
    expect(cleaned).not.toContain('C:\\Users');
    expect(cleaned).not.toContain('HKLM\\');
    expect(cleaned).not.toContain('<USER>');
    expect(cleaned).toContain('Kernel-Power 41');
  });
});

describe('gaming diagnostics triage and verified state filtering', () => {
  it('routes DirectX, TDR, stutter, and anti-cheat questions to gaming_performance playbook', () => {
    const dxDecision = triageQuestion('Why did my game crash with DXGI error and Display 4101 TDR?');
    expect(dxDecision.playbook).toBe('gaming_performance');
    expect(dxDecision.probes).toContain('gaming_diagnostics');
    expect(dxDecision.probes).toContain('live_performance');

    const eacDecision = triageQuestion('EasyAntiCheat fails to launch with FPS stutter in Valorant');
    expect(eacDecision.playbook).toBe('gaming_performance');
    expect(eacDecision.probes).toContain('gaming_diagnostics');
  });

  it('routes graphics card errors, video noise patterns, and common typos like grpahic card to GPU probes', () => {
    const typoQuery = triageQuestion(
      'are there a lot of grpahic card errors logged because i see noise patterns in video windows i jump back too',
    );
    expect(typoQuery.playbook).toBe('app_device_crash');
    expect(typoQuery.probes).toContain('app_device_crashes');
    expect(typoQuery.probes).toContain('gaming_diagnostics');
    expect(typoQuery.probes).toContain('predictive_health');

    const explicitQuery = triageQuestion('Why are there checkerboard artifacts and glitches on my graphics card?');
    expect(explicitQuery.playbook).toBe('app_device_crash');
    expect(explicitQuery.probes).toContain('gaming_diagnostics');

    const specsQuery = triageQuestion('What motherboard and RAM speed do I have?');
    expect(specsQuery.playbook).toBe('hardware_info');
    expect(specsQuery.probes).toEqual(['hardware_inventory']);
  });

  it('filters redundant HAGS and Game Mode recommendations when already in target state', () => {
    const raw = JSON.stringify({
      confidence: 'Likely',
      bottomLine: 'DirectX shader timeout occurred.',
      whyItHappened: 'Display 4101 TDR recovered during GPU load.',
      nextSteps: [
        {
          title: 'Turn on Windows Game Mode',
          instructions: 'Enable Game Mode in Windows Settings.',
          risk: 'Safe',
          riskNote: 'Low risk.',
        },
        {
          title: 'Disable HAGS',
          instructions: 'Disable Hardware-Accelerated GPU Scheduling.',
          risk: 'Needs Restart',
          riskNote: 'Requires reboot.',
        },
        {
          title: 'Clean install GPU driver',
          instructions: 'Install latest studio/game-ready WHQL driver.',
          risk: 'Needs Restart',
          riskNote: 'Screen flickers during install.',
        },
      ],
    });

    const parsed = parseStructuredDiagnosis(raw, [], {
      hagsEnabled: false,
      gameModeEnabled: true,
    });
    expect(parsed.nextSteps).toHaveLength(1);
    expect(parsed.nextSteps[0].title).toBe('Clean install GPU driver');
  });

  it('filters out steps already marked as completed/tried by the user', () => {
    const raw = JSON.stringify({
      confidence: 'Likely',
      bottomLine: 'Still investigating intermittent stutter.',
      whyItHappened: 'Checking remaining causes.',
      nextSteps: [
        {
          title: 'Clean install GPU driver',
          instructions: 'Use DDU and reinstall WHQL driver.',
          risk: 'Needs Restart',
          riskNote: 'Screen flickers.',
        },
        {
          title: 'Check SSD firmware and thermal throttling',
          instructions: 'Inspect NVMe temperature and firmware updates.',
          risk: 'Safe',
          riskNote: 'Read-only check.',
        },
      ],
    });

    const parsed = parseStructuredDiagnosis(raw, [], {}, ['Clean install GPU driver']);
    expect(parsed.nextSteps).toHaveLength(1);
    expect(parsed.nextSteps[0].title).toBe('Check SSD firmware and thermal throttling');
  });
});

describe('Event 1000/1001/1002 separation, exe bucketing, and ACL awareness', () => {
  it('buckets 19x single-exe crashes plus 6 single crashes without inflating count with 51 Event 1001 WER entries', () => {
    const editorCrashes = Array.from({ length: 19 }, (_, idx) => {
      const mod = idx < 14 ? 'nvwgf2umx.dll' : 'd3d12.dll';
      return {
        id: `app:1000:${idx}`,
        timestamp: `2026-12-03T10:${String(idx).padStart(2, '0')}:00.000Z`,
        source: 'Application Error',
        channel: 'Application',
        eventId: 1000,
        level: 'error' as const,
        message: `Faulting application name: UnrealEditor.exe, version: 5.4.0.${idx}, time stamp: 0x65f00${idx}, faulting module name: ${mod}`,
      };
    });

    const otherExes = [
      'explorer.exe',
      'PushHost.exe',
      'ChatApp.exe',
      'Installer.exe',
      'chrome.exe',
      'SearchApp.exe',
    ].map((exe, idx) => ({
      id: `app:1000:other:${idx}`,
      timestamp: `2026-12-03T09:0${idx}:00.000Z`,
      source: 'Application Error',
      channel: 'Application',
      eventId: 1000,
      level: 'error' as const,
      message: `Faulting application name: ${exe}, version: 1.0.0.0, faulting module name: ntdll.dll`,
    }));

    const wer1001Noise = Array.from({ length: 51 }, (_, idx) => ({
      id: `app:1001:${idx}`,
      timestamp: `2026-12-03T08:${String(idx % 60).padStart(2, '0')}:00.000Z`,
      source: 'Windows Error Reporting',
      channel: 'Application',
      eventId: 1001,
      level: 'info' as const,
      message: `Fault bucket 12345${idx}, type 4 Event Name: APPCRASH P1: UnrealEditor.exe`,
    }));

    const summary = summarizeCrashBuckets([...editorCrashes, ...otherExes, ...wer1001Noise]);
    expect(summary.totalEvent1000Crashes).toBe(25);
    expect(summary.totalEvent1001WerReports).toBe(51);
    expect(summary.buckets[0]).toMatchObject({
      executable: 'UnrealEditor.exe',
      count: 19,
      percentage: 76,
      modules: ['nvwgf2umx.dll (14)', 'd3d12.dll (5)'],
    });
    expect(summary.oneLineSummary).toBe(
      'UnrealEditor.exe accounts for 19 of 25 Event 1000 crashes (76%), alongside 6 other app(s) crashing once each.',
    );

    const probeInput: CollectorResponse = {
      ...makeFixtureResponse(),
      results: [
        {
          probeId: 'app_device_crashes',
          status: 'ok',
          requiresAdmin: false,
          collectedAsAdmin: false,
          durationMs: 40,
          summary: {
            werArchiveTotalFoldersSeen: 500,
            werArchiveReadableReports: 5,
            werArchiveAccessDeniedFolders: 495,
          },
          events: [...editorCrashes, ...otherExes, ...wer1001Noise],
        },
      ],
    };

    const { filtered } = filterCollectorNoise(probeInput);
    const appProbe = filtered.results[0];
    expect(appProbe.summary.appCrash1000Count).toBe(25);
    expect(appProbe.summary.werReport1001Count).toBe(51);
    expect(appProbe.summary.crashConcentrationSummary).toBe(
      'UnrealEditor.exe accounts for 19 of 25 Event 1000 crashes (76%), alongside 6 other app(s) crashing once each.',
    );
    // 19 UnrealEditor crashes + 51 UnrealEditor WER entries collapse by (source|eventId|exe)
    // so all 6 other executables remain cleanly visible in top receipts
    const app1000Remaining = appProbe.events.filter((e) => e.eventId === 1000);
    expect(app1000Remaining).toHaveLength(7);
    const editorReceipt = app1000Remaining.find((e) => e.message.includes('[repeated 19x in window]'));
    expect(editorReceipt).toBeDefined();
    expect(editorReceipt?.message).toContain('nvwgf2umx.dll (14)');
    expect(editorReceipt?.message).toContain('d3d12.dll (5)');

    const verifiedState = extractVerifiedSystemState(filtered);
    expect(verifiedState.appCrash1000Count).toBe(25);
    expect(verifiedState.werArchiveAccessNote).toContain('495 of 500 WER ReportArchive folders');
  });
});

describe('Windows Built-in Tools allowlist & recommendation wiring', () => {
  it('enforces a unique static allowlist catalog and rejects arbitrary commands', () => {
    expect(WINDOWS_TOOLS_CATALOG.length).toBeGreaterThanOrEqual(15);
    const ids = WINDOWS_TOOLS_CATALOG.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);

    expect(isValidWindowsToolId('sfc_verify')).toBe(true);
    expect(isValidWindowsToolId('dism_restore_health')).toBe(true);
    expect(isValidWindowsToolId('open_troubleshooters')).toBe(true);
    expect(isValidWindowsToolId('cmd /c del *.*')).toBe(false);
    expect(isValidWindowsToolId('powershell -enc abc')).toBe(false);
    expect(isValidWindowsToolId(null)).toBe(false);
  });

  it('validates and infers allowlisted recommendedToolId on diagnosis nextSteps', () => {
    const raw = JSON.stringify({
      confidence: 'Likely',
      bottomLine: 'Windows servicing or DNS state may need verification.',
      whyItHappened: 'App crashes occurred alongside corrupt system files.',
      nextSteps: [
        {
          title: 'Run DISM health repair',
          instructions: 'Run DISM /Online /Cleanup-Image /RestoreHealth from elevated command prompt.',
          risk: 'Safe',
          riskNote: 'Repairs Windows image.',
          recommendedToolId: 'dism_restore_health',
        },
        {
          title: 'Flush local DNS cache',
          instructions: 'Clear resolver cache using ipconfig /flushdns.',
          risk: 'Safe',
          riskNote: 'No disconnect.',
          recommendedToolId: 'rm -rf /',
        },
        {
          title: 'Run Windows Built-in Troubleshooters',
          instructions: 'Open ms-settings:troubleshoot and select Audio.',
          risk: 'Safe',
          riskNote: 'Read-only launcher.',
        },
      ],
    });

    const parsed = parseStructuredDiagnosis(raw, []);
    expect(parsed.nextSteps).toHaveLength(3);
    expect(parsed.nextSteps[0].recommendedToolId).toBe('dism_restore_health');
    // Unapproved recommendedToolId rejected; safe deterministic fallback maps "ipconfig /flushdns" -> 'flush_dns'
    expect(parsed.nextSteps[1].recommendedToolId).toBe('flush_dns');
    expect(parsed.nextSteps[2].recommendedToolId).toBe('open_troubleshooters');
    expect(inferRecommendedToolId('Reset Store', 'Run wsreset.exe')).toBe('run_wsreset');
  });
});
