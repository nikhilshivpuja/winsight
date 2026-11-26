import { app, Menu, nativeImage, Notification, Tray, type BrowserWindow } from 'electron';
import type { EarlyWarning } from '@winsight/shared';
import {
  evaluatePredictiveSignals,
  mergeAndFilterWatchdogWarnings,
} from '@winsight/core';
import { captureFlightSnapshot, runWindowsCollector } from './collector-runner.js';
import type { WinSightStorage } from './storage.js';

export class TrayFlightRecorder {
  private tray: Tray | null = null;
  private snapshotTimer: NodeJS.Timeout | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private initialWatchdogTimeout: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly storage: WinSightStorage,
    private readonly ensureWindow: () => BrowserWindow,
    private readonly onStatusChanged: (enabled: boolean) => void,
  ) {}

  isRunning(): boolean {
    return this.running;
  }

  async setEnabled(enabled: boolean): Promise<boolean> {
    if (enabled === this.running) {
      return this.running;
    }

    if (enabled) {
      this.start();
    } else {
      this.stop();
    }

    return this.running;
  }

  async runPredictiveScanNow(): Promise<EarlyWarning[]> {
    const snapshots = this.storage.getRecentFlightSnapshots(24, 30);
    let collectorResponse;
    try {
      collectorResponse = await runWindowsCollector(
        {
          probes: ['predictive_health'],
          windowHours: 48,
        },
        false,
      );
    } catch {
      // Trend rules on Flight Recorder snapshots still work even if collector fails
    }

    const candidates = evaluatePredictiveSignals({
      snapshots,
      collectorResponse,
    });

    const existing = this.storage.listEarlyWarnings(true);
    const { upserts, toNotify } = mergeAndFilterWatchdogWarnings(candidates, existing);

    if (upserts.length > 0) {
      await this.storage.upsertEarlyWarnings(upserts);
    }

    for (const warning of toNotify) {
      this.showWarningNotification(warning);
    }

    return this.storage.listEarlyWarnings(false);
  }

  private start(): void {
    this.running = true;
    this.ensureTray();

    const sampleOnce = async () => {
      if (!this.running) return;
      try {
        const snapshot = await captureFlightSnapshot();
        await this.storage.saveFlightSnapshot(snapshot);
      } catch {
        // Ignore transient sampling errors in background loop
      }
    };

    void sampleOnce();
    this.snapshotTimer = setInterval(() => {
      void sampleOnce();
    }, 60_000);

    // Run predictive watchdog 20s after boot/start, then every 5 minutes (zero LLM cost)
    this.initialWatchdogTimeout = setTimeout(() => {
      if (this.running) void this.runPredictiveScanNow();
    }, 20_000);

    this.watchdogTimer = setInterval(() => {
      if (this.running) void this.runPredictiveScanNow();
    }, 5 * 60_000);
  }

  stop(): void {
    this.running = false;
    if (this.snapshotTimer) {
      clearInterval(this.snapshotTimer);
      this.snapshotTimer = null;
    }
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.initialWatchdogTimeout) {
      clearTimeout(this.initialWatchdogTimeout);
      this.initialWatchdogTimeout = null;
    }
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }

  private showWarningNotification(warning: EarlyWarning): void {
    if (!Notification.isSupported()) return;

    const notif = new Notification({
      title: `WinSight Early Warning (${warning.severity.toUpperCase()})`,
      body: `${warning.title} — ${warning.summary}`,
    });
    notif.on('click', () => this.showWindow());
    notif.show();
  }

  private ensureTray(): void {
    if (this.tray) return;

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="#2563eb"/><circle cx="8" cy="8" r="4" fill="none" stroke="#ffffff" stroke-width="2"/></svg>`;
    const icon = nativeImage.createFromDataURL(
      `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
    );

    this.tray = new Tray(icon);
    this.tray.setToolTip('WinSight Flight Recorder & Predictive Watchdog (Active)');
    this.tray.on('double-click', () => this.showWindow());

    const menu = Menu.buildFromTemplate([
      {
        label: 'Open WinSight',
        click: () => this.showWindow(),
      },
      {
        label: 'Run Predictive Health Scan Now',
        click: () => void this.runPredictiveScanNow(),
      },
      {
        label: 'Pause Flight Recorder',
        click: async () => {
          this.stop();
          const settings = await this.storage.getSettings();
          await this.storage.saveSettings({ ...settings, trayCollectorEnabled: false });
          this.onStatusChanged(false);
        },
      },
      { type: 'separator' },
      {
        label: 'Quit WinSight',
        click: () => {
          this.stop();
          app.quit();
        },
      },
    ]);

    this.tray.setContextMenu(menu);
  }

  private showWindow(): void {
    const win = this.ensureWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
}
