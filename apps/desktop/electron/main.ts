import { app, BrowserWindow, ipcMain, shell } from 'electron';
import crypto from 'node:crypto';
import path from 'node:path';
import type {
  AppSettings,
  CollectorResponse,
  LlmConfig,
  RunDiagnosisInput,
} from '@winsight/shared';
import {
  collectorResponseFromAudit,
  runDiagnosticPipeline,
  testLlmConnection,
  triageQuestion,
} from '@winsight/core';
import { runWindowsCollector } from './collector-runner.js';
import { WinSightStorage } from './storage.js';
import { TrayFlightRecorder } from './tray.js';

let mainWindow: BrowserWindow | null = null;
const storage = new WinSightStorage();
let trayRecorder: TrayFlightRecorder;

function createWindow(): BrowserWindow {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return mainWindow;
  }

  mainWindow = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 860,
    minHeight: 620,
    title: 'WinSight',
    icon: path.join(
      __dirname,
      '..',
      'assets',
      process.platform === 'win32' ? 'icon.ico' : 'icon.png',
    ),
    backgroundColor: '#0f172a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('close', (event) => {
    if (trayRecorder.isRunning()) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  return mainWindow;
}

function syncLoginStartup(settings: AppSettings): void {
  if (process.platform !== 'win32') return;
  const openAtLogin = Boolean(settings.trayCollectorEnabled && settings.startMinimizedOnBoot);
  const args = app.isPackaged ? ['--tray-only'] : [app.getAppPath(), '--tray-only'];
  app.setLoginItemSettings({
    openAtLogin,
    path: process.execPath,
    args,
  });
}

function attachFlightRecorderContext(
  collectorResponse: CollectorResponse,
  windowHours: number,
): CollectorResponse {
  const snapshots = storage.getRecentFlightSnapshots(windowHours, 20);
  if (snapshots.length === 0) {
    return collectorResponse;
  }

  const peakCpu = Math.max(...snapshots.map((s) => s.cpuPercent));
  const peakMem = Math.max(...snapshots.map((s) => s.memoryUsedPercent));
  const peakDisk = Math.max(...snapshots.map((s) => s.diskActivePercent));

  const extraEvents = snapshots
    .filter((s) => s.cpuPercent >= 80 || s.memoryUsedPercent >= 88 || s.diskActivePercent >= 85 || s.thermalThrottling)
    .slice(0, 6)
    .map((s, idx) => ({
      id: `flight:${idx}:${s.capturedAt}`,
      timestamp: s.capturedAt,
      source: 'WinSight.FlightRecorder',
      channel: 'TrayFlightRecorder',
      level: 'warning' as const,
      message: `Historical spike: CPU ${s.cpuPercent}%, RAM ${s.memoryUsedPercent}%, Disk ${s.diskActivePercent}%${s.thermalThrottling ? ' (thermal throttling detected)' : ''}. Top: ${s.topProcesses.slice(0, 3).map((p) => `${p.name} (${p.cpuPercent}% CPU, ${p.memoryMb} MB)`).join(', ')}`,
    }));

  return {
    ...collectorResponse,
    results: [
      ...collectorResponse.results,
      {
        probeId: 'live_performance',
        status: 'ok',
        requiresAdmin: false,
        collectedAsAdmin: false,
        durationMs: 1,
        summary: {
          source: 'TrayFlightRecorderHistory',
          snapshotCount: snapshots.length,
          peakCpuPercent: peakCpu,
          peakMemoryPercent: peakMem,
          peakDiskPercent: peakDisk,
        },
        events: extraEvents,
      },
    ],
  };
}

function registerIpc(): void {
  ipcMain.handle('winsight:getSettings', () => storage.getSettings());

  ipcMain.handle('winsight:saveSettings', async (_event, next: AppSettings) => {
    const saved = await storage.saveSettings(next);
    await trayRecorder.setEnabled(saved.trayCollectorEnabled);
    syncLoginStartup(saved);
    return saved;
  });

  ipcMain.handle('winsight:triageQuestion', (_event, question: string) =>
    triageQuestion(question),
  );

  ipcMain.handle('winsight:runDiagnosis', async (_event, input: RunDiagnosisInput) => {
    const settings = await storage.getSettings();
    const id = crypto.randomUUID();
    const auditId = crypto.randomUUID();

    if (input.triage.playbook === 'missing_probe') {
      const { diagnosis } = await runDiagnosticPipeline({
        id,
        auditId,
        question: input.question,
        triage: input.triage,
        settings,
        osVersion: `${process.platform} ${process.getSystemVersion?.() ?? ''}`.trim(),
      });
      await storage.saveDiagnosis(diagnosis, undefined, settings.auditRetentionDays);
      return diagnosis;
    }

    const useElevated = input.allowElevation && input.triage.adminProbes.length > 0;
    const probesToRun = input.allowElevation
      ? input.triage.probes
      : input.triage.probes.filter(
          (probeId) => !input.triage.adminProbes.some((a) => a.probeId === probeId),
        );

    let collectorResponse = await runWindowsCollector(
      {
        probes: probesToRun.length > 0 ? probesToRun : input.triage.probes,
        windowHours: input.triage.windowHours,
        targetTimeIso: input.triage.targetTimeIso,
      },
      useElevated,
    );

    if (input.triage.playbook === 'live_sluggishness') {
      collectorResponse = attachFlightRecorderContext(
        collectorResponse,
        input.triage.windowHours,
      );
    }

    const { diagnosis, audit } = await runDiagnosticPipeline({
      id,
      auditId,
      question: input.question,
      triage: input.triage,
      collectorResponse,
      settings,
    });

    await storage.saveDiagnosis(diagnosis, audit, settings.auditRetentionDays);
    return diagnosis;
  });

  ipcMain.handle('winsight:runDeepDiveDiagnosis', async (_event, diagnosisId: string) => {
    const existing = storage.getDiagnosisById(diagnosisId);
    if (!existing) {
      throw new Error('Original diagnosis record was not found.');
    }
    const priorAudit = existing.auditId ? storage.getAuditRecord(existing.auditId) : null;
    if (!priorAudit) {
      throw new Error('Saved diagnostic snapshot was not found or has expired.');
    }

    const settings = await storage.getSettings();
    const collectorResponse = collectorResponseFromAudit(priorAudit);
    const triage = triageQuestion(existing.question);
    const { diagnosis, audit } = await runDiagnosticPipeline({
      id: crypto.randomUUID(),
      auditId: crypto.randomUUID(),
      question: existing.question,
      triage: {
        ...triage,
        playbook: existing.playbook,
      },
      collectorResponse,
      settings,
      deepGrounding: true,
    });

    await storage.saveDiagnosis(diagnosis, audit, settings.auditRetentionDays);
    return diagnosis;
  });

  ipcMain.handle('winsight:getAuditRecord', (_event, auditId: string) =>
    storage.getAuditRecord(auditId),
  );

  ipcMain.handle('winsight:listRecentDiagnoses', (_event, limit = 20) =>
    storage.listRecentDiagnoses(limit),
  );

  ipcMain.handle('winsight:clearDiagnosticHistory', () => storage.clearHistory());

  ipcMain.handle('winsight:getFlightRecorderStatus', () => {
    const summary = storage.getFlightRecorderSummary();
    return {
      enabled: trayRecorder.isRunning(),
      snapshotCount: summary.count,
      latestSnapshot: summary.latest,
    };
  });

  ipcMain.handle('winsight:setTrayCollectorEnabled', async (_event, enabled: boolean) => {
    const settings = await storage.getSettings();
    const active = await trayRecorder.setEnabled(enabled);
    const updated = await storage.saveSettings({ ...settings, trayCollectorEnabled: active });
    syncLoginStartup(updated);
    return active;
  });

  ipcMain.handle('winsight:listEarlyWarnings', () => storage.listEarlyWarnings(false));

  ipcMain.handle(
    'winsight:dismissEarlyWarning',
    (_event, warningId: string, snoozeHours = 24) =>
      storage.dismissEarlyWarning(warningId, snoozeHours),
  );

  ipcMain.handle('winsight:runPredictiveScanNow', (_event, elevated = false) =>
    trayRecorder.runPredictiveScanNow(Boolean(elevated)),
  );

  ipcMain.handle('winsight:investigateEarlyWarning', async (_event, warningId: string) => {
    const warning = storage.getEarlyWarningById(warningId);
    if (!warning) {
      throw new Error('Early warning record not found.');
    }

    const settings = await storage.getSettings();
    const id = crypto.randomUUID();
    const auditId = crypto.randomUUID();
    const baseTriage = triageQuestion(warning.suggestedQuestion);
    const probes = Array.from(new Set([...baseTriage.probes, 'predictive_health'])) as typeof baseTriage.probes;

    let collectorResponse = await runWindowsCollector(
      {
        probes,
        windowHours: Math.max(baseTriage.windowHours, 48),
      },
      false,
    );
    collectorResponse = attachFlightRecorderContext(collectorResponse, 48);

    const { diagnosis, audit } = await runDiagnosticPipeline({
      id,
      auditId,
      question: warning.suggestedQuestion,
      triage: { ...baseTriage, probes },
      collectorResponse,
      settings,
    });

    await storage.saveDiagnosis(diagnosis, audit, settings.auditRetentionDays);
    await storage.dismissEarlyWarning(warningId, 24);
    return diagnosis;
  });

  ipcMain.handle('winsight:openExternalUrl', async (_event, rawUrl: string) => {
    if (/^(https?:|mailto:)/i.test(rawUrl)) {
      await shell.openExternal(rawUrl);
    }
  });

  ipcMain.handle('winsight:testLlmConnection', (_event, config: LlmConfig) =>
    testLlmConnection(config),
  );
}

app.whenReady().then(async () => {
  app.setAppUserModelId('com.winsight.desktop');
  await storage.init();
  trayRecorder = new TrayFlightRecorder(
    storage,
    () => createWindow(),
    () => undefined,
  );

  const settings = await storage.getSettings();
  if (settings.trayCollectorEnabled) {
    await trayRecorder.setEnabled(true);
  }
  syncLoginStartup(settings);

  registerIpc();
  const startInTrayOnly =
    process.argv.includes('--tray-only') && settings.trayCollectorEnabled;
  if (!startInTrayOnly) {
    createWindow();
  }
});

app.on('window-all-closed', () => {
  if (!trayRecorder?.isRunning()) {
    app.quit();
  }
});
