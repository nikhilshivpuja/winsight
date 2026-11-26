import { app, Menu, nativeImage, Tray, type BrowserWindow } from 'electron';
import { captureFlightSnapshot } from './collector-runner.js';
import type { WinSightStorage } from './storage.js';

export class TrayFlightRecorder {
  private tray: Tray | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly storage: WinSightStorage,
    private readonly getWindow: () => BrowserWindow | null,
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
    this.timer = setInterval(() => {
      void sampleOnce();
    }, 60_000);
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }

  private ensureTray(): void {
    if (this.tray) return;

    // Minimal 16x16 embedded SVG icon so Tray works cleanly without external icon assets
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="#2563eb"/><circle cx="8" cy="8" r="4" fill="none" stroke="#ffffff" stroke-width="2"/></svg>`;
    const icon = nativeImage.createFromDataURL(
      `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
    );

    this.tray = new Tray(icon);
    this.tray.setToolTip('WinSight Flight Recorder (Active)');
    this.tray.on('double-click', () => this.showWindow());

    const menu = Menu.buildFromTemplate([
      {
        label: 'Open WinSight',
        click: () => this.showWindow(),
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
    const win = this.getWindow();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
}
