import { app } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';

export type LogLevel = 'INFO' | 'WARN' | 'ERROR';

const MAX_LOG_BYTES = 1_500_000;

function redactSensitive(input: string): string {
  return input
    .replace(/(Bearer\s+)[A-Za-z0-9._\-+=/]+/gi, '$1<REDACTED>')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/gi, '<REDACTED_KEY>')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '<REDACTED_KEY>')
    .replace(/\r?\n/g, ' ');
}

class AppLogger {
  private logDir = '';
  private logPath = '';
  private queue: Promise<void> = Promise.resolve();
  private rateLimitMap = new Map<string, number>();

  private resolvePaths(): void {
    if (this.logPath) return;
    const baseDir = app.getPath('userData');
    this.logDir = path.join(baseDir, 'logs');
    this.logPath = path.join(this.logDir, 'winsight.log');
  }

  getLogPath(): string {
    this.resolvePaths();
    return this.logPath;
  }

  getLogDir(): string {
    this.resolvePaths();
    return this.logDir;
  }

  info(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.enqueue('INFO', scope, message, meta);
  }

  warn(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.enqueue('WARN', scope, message, meta);
  }

  error(scope: string, message: string, errOrMeta?: unknown): void {
    let meta: Record<string, unknown> | undefined;
    if (errOrMeta instanceof Error) {
      meta = { error: errOrMeta.message };
    } else if (errOrMeta && typeof errOrMeta === 'object') {
      meta = errOrMeta as Record<string, unknown>;
    } else if (errOrMeta !== undefined) {
      meta = { error: String(errOrMeta) };
    }
    this.enqueue('ERROR', scope, message, meta);
  }

  warnRateLimited(
    key: string,
    intervalMs: number,
    scope: string,
    message: string,
    meta?: Record<string, unknown>,
  ): void {
    const now = Date.now();
    const last = this.rateLimitMap.get(key) ?? 0;
    if (now - last < intervalMs) {
      return;
    }
    this.rateLimitMap.set(key, now);
    this.warn(scope, message, meta);
  }

  private enqueue(
    level: LogLevel,
    scope: string,
    message: string,
    meta?: Record<string, unknown>,
  ): void {
    const ts = new Date().toISOString();
    const cleanMsg = redactSensitive(message);
    const metaSuffix = meta && Object.keys(meta).length > 0 ? ` ${redactSensitive(JSON.stringify(meta))}` : '';
    const line = `[${ts}] [${level}] [${scope}] ${cleanMsg}${metaSuffix}\n`;

    this.queue = this.queue
      .then(() => this.appendLine(line))
      .catch(() => undefined);
  }

  private async appendLine(line: string): Promise<void> {
    this.resolvePaths();
    await fs.mkdir(this.logDir, { recursive: true });

    try {
      const stat = await fs.stat(this.logPath);
      if (stat.size >= MAX_LOG_BYTES) {
        const backupPath = `${this.logPath}.1`;
        await fs.rm(backupPath, { force: true }).catch(() => undefined);
        await fs.rename(this.logPath, backupPath).catch(() => undefined);
      }
    } catch {
      // Log file does not exist yet
    }

    await fs.appendFile(this.logPath, line, 'utf8');
  }

  async readTail(maxLines = 220): Promise<{ logPath: string; content: string }> {
    await this.queue;
    this.resolvePaths();
    try {
      const raw = await fs.readFile(this.logPath, 'utf8');
      const lines = raw.trimEnd().split(/\r?\n/);
      const tail = lines.slice(-Math.max(1, maxLines)).join('\n');
      return { logPath: this.logPath, content: tail };
    } catch {
      return {
        logPath: this.logPath,
        content: 'No application log entries recorded yet.',
      };
    }
  }
}

export const appLogger = new AppLogger();
