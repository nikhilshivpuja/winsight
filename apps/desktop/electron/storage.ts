import { app, safeStorage } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import initSqlJs, { type Database } from 'sql.js';
import {
  OFFICIAL_FEEDBACK_EMAIL,
  type AppSettings,
  type AuditRecord,
  type DiagnosisResponse,
  type DismissAlertMode,
  type EarlyWarning,
  type FlightRecorderSnapshot,
} from '@winsight/shared';

const DEFAULT_SETTINGS: AppSettings = {
  llm: {
    provider: 'openrouter',
    model: 'openai/gpt-4o-mini',
    apiKey: '',
  },
  search: {
    provider: 'openrouter_online',
    apiKey: '',
  },
  trayCollectorEnabled: false,
  startMinimizedOnBoot: false,
  feedbackEmail: OFFICIAL_FEEDBACK_EMAIL,
  auditRetentionDays: 14,
};

interface StoredSettingsFile {
  llm: {
    provider: AppSettings['llm']['provider'];
    model: string;
    baseUrl?: string;
    encryptedApiKey?: string;
  };
  search: {
    provider: AppSettings['search']['provider'];
    encryptedApiKey?: string;
  };
  trayCollectorEnabled: boolean;
  startMinimizedOnBoot?: boolean;
  feedbackEmail: string;
  auditRetentionDays: number;
}

function encryptSecret(plain?: string): string | undefined {
  if (!plain?.trim()) return undefined;
  if (safeStorage.isEncryptionAvailable()) {
    return safeStorage.encryptString(plain).toString('base64');
  }
  return `b64:${Buffer.from(plain, 'utf8').toString('base64')}`;
}

function decryptSecret(cipher?: string): string {
  if (!cipher) return '';
  if (cipher.startsWith('b64:')) {
    return Buffer.from(cipher.slice(4), 'base64').toString('utf8');
  }
  if (safeStorage.isEncryptionAvailable()) {
    try {
      return safeStorage.decryptString(Buffer.from(cipher, 'base64'));
    } catch {
      return '';
    }
  }
  return '';
}

export class WinSightStorage {
  private db!: Database;
  private dbPath!: string;
  private settingsPath!: string;

  async init(): Promise<void> {
    const userData = app.getPath('userData');
    await fs.mkdir(userData, { recursive: true });
    this.dbPath = path.join(userData, 'winsight.db');
    this.settingsPath = path.join(userData, 'settings.json');

    let wasmDir: string | null = null;
    try {
      wasmDir = path.join(path.dirname(require.resolve('sql.js/package.json')), 'dist');
    } catch {
      wasmDir = null;
    }

    const SQL = await initSqlJs(
      wasmDir
        ? {
            locateFile: (file: string) => path.join(wasmDir!, file),
          }
        : undefined,
    );
    try {
      const fileBuf = await fs.readFile(this.dbPath);
      this.db = new SQL.Database(fileBuf);
    } catch {
      this.db = new SQL.Database();
    }

    this.db.run(`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        question TEXT NOT NULL,
        playbook TEXT NOT NULL,
        pre_scrub_payload TEXT NOT NULL,
        post_scrub_payload TEXT NOT NULL,
        redaction_counts TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS diagnoses (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS flight_recorder (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        captured_at TEXT NOT NULL,
        snapshot_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS early_warnings (
        id TEXT PRIMARY KEY,
        rule_id TEXT NOT NULL,
        severity TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        dismissed_until TEXT,
        payload_json TEXT NOT NULL
      );
    `);
    await this.flushDb();
  }

  private async flushDb(): Promise<void> {
    const data = this.db.export();
    await fs.writeFile(this.dbPath, Buffer.from(data));
  }

  async getSettings(): Promise<AppSettings> {
    try {
      const raw = await fs.readFile(this.settingsPath, 'utf8');
      const parsed = JSON.parse(raw) as StoredSettingsFile;
      return {
        llm: {
          provider: parsed.llm.provider,
          model: parsed.llm.model,
          baseUrl: parsed.llm.baseUrl,
          apiKey: decryptSecret(parsed.llm.encryptedApiKey),
        },
        search: {
          provider: parsed.search.provider,
          apiKey: decryptSecret(parsed.search.encryptedApiKey),
        },
        trayCollectorEnabled: Boolean(parsed.trayCollectorEnabled),
        startMinimizedOnBoot: Boolean(parsed.startMinimizedOnBoot),
        feedbackEmail: OFFICIAL_FEEDBACK_EMAIL,
        auditRetentionDays: parsed.auditRetentionDays || 14,
      };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  async saveSettings(settings: AppSettings): Promise<AppSettings> {
    const stored: StoredSettingsFile = {
      llm: {
        provider: settings.llm.provider,
        model: settings.llm.model,
        baseUrl: settings.llm.baseUrl,
        encryptedApiKey: encryptSecret(settings.llm.apiKey),
      },
      search: {
        provider: settings.search.provider,
        encryptedApiKey: encryptSecret(settings.search.apiKey),
      },
      trayCollectorEnabled: settings.trayCollectorEnabled,
      startMinimizedOnBoot: settings.startMinimizedOnBoot,
      feedbackEmail: OFFICIAL_FEEDBACK_EMAIL,
      auditRetentionDays: settings.auditRetentionDays,
    };
    await fs.writeFile(this.settingsPath, JSON.stringify(stored, null, 2), 'utf8');
    return {
      ...settings,
      feedbackEmail: OFFICIAL_FEEDBACK_EMAIL,
    };
  }

  async saveDiagnosis(diagnosis: DiagnosisResponse, audit?: AuditRecord, retentionDays = 14): Promise<void> {
    if (audit) {
      this.db.run(
        `INSERT OR REPLACE INTO audit_logs (id, created_at, question, playbook, pre_scrub_payload, post_scrub_payload, redaction_counts)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          audit.id,
          audit.createdAt,
          audit.question,
          audit.playbook,
          audit.preScrubPayload,
          audit.postScrubPayload,
          JSON.stringify(audit.redactionCounts),
        ],
      );
    }

    this.db.run(
      `INSERT OR REPLACE INTO diagnoses (id, created_at, payload_json) VALUES (?, ?, ?)`,
      [diagnosis.id, diagnosis.createdAt, JSON.stringify(diagnosis)],
    );

    const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
    this.db.run(`DELETE FROM audit_logs WHERE created_at < ?`, [cutoff]);
    await this.flushDb();
  }

  getAuditRecord(auditId: string): AuditRecord | null {
    const stmt = this.db.prepare(
      `SELECT id, created_at, question, playbook, pre_scrub_payload, post_scrub_payload, redaction_counts
       FROM audit_logs WHERE id = ?`,
    );
    stmt.bind([auditId]);
    if (!stmt.step()) {
      stmt.free();
      return null;
    }
    const row = stmt.getAsObject();
    stmt.free();
    return {
      id: String(row.id),
      createdAt: String(row.created_at),
      question: String(row.question),
      playbook: String(row.playbook) as AuditRecord['playbook'],
      preScrubPayload: String(row.pre_scrub_payload),
      postScrubPayload: String(row.post_scrub_payload),
      redactionCounts: JSON.parse(String(row.redaction_counts)) as Record<string, number>,
    };
  }

  listRecentDiagnoses(limit = 20): DiagnosisResponse[] {
    const stmt = this.db.prepare(
      `SELECT payload_json FROM diagnoses ORDER BY created_at DESC LIMIT ?`,
    );
    stmt.bind([limit]);
    const list: DiagnosisResponse[] = [];
    while (stmt.step()) {
      const row = stmt.getAsObject();
      try {
        list.push(JSON.parse(String(row.payload_json)) as DiagnosisResponse);
      } catch {
        // Skip malformed rows.
      }
    }
    stmt.free();
    return list;
  }

  getDiagnosisById(diagnosisId: string): DiagnosisResponse | null {
    const stmt = this.db.prepare(
      `SELECT payload_json FROM diagnoses WHERE id = ?`,
    );
    stmt.bind([diagnosisId]);
    if (!stmt.step()) {
      stmt.free();
      return null;
    }
    const row = stmt.getAsObject();
    stmt.free();
    try {
      return JSON.parse(String(row.payload_json)) as DiagnosisResponse;
    } catch {
      return null;
    }
  }

  async clearHistory(): Promise<void> {
    this.db.run(`DELETE FROM audit_logs`);
    this.db.run(`DELETE FROM diagnoses`);
    this.db.run(`DELETE FROM early_warnings`);
    await this.flushDb();
  }

  async upsertEarlyWarnings(warnings: EarlyWarning[]): Promise<void> {
    for (const warning of warnings) {
      this.db.run(
        `INSERT OR REPLACE INTO early_warnings (id, rule_id, severity, last_seen_at, dismissed_until, payload_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          warning.id,
          warning.ruleId,
          warning.severity,
          warning.lastSeenAt,
          warning.dismissedUntil ?? null,
          JSON.stringify(warning),
        ],
      );
    }
    if (warnings.length > 0) {
      await this.flushDb();
    }
  }

  private normalizeWarning(raw: EarlyWarning): EarlyWarning {
    const legacyStatus = raw.status as string;
    const status: EarlyWarning['status'] =
      legacyStatus === 'dismissed'
        ? raw.dismissedUntil
          ? 'snoozed'
          : 'ignored'
        : raw.status;
    return {
      ...raw,
      status,
      occurrenceCount: raw.occurrenceCount ?? Math.max(1, raw.occurrenceTimestamps?.length ?? 1),
      occurrenceTimestamps:
        raw.occurrenceTimestamps && raw.occurrenceTimestamps.length > 0
          ? raw.occurrenceTimestamps
          : [raw.lastSeenAt || raw.firstSeenAt],
    };
  }

  listEarlyWarnings(includeInvestigated = false): EarlyWarning[] {
    const stmt = this.db.prepare(
      `SELECT payload_json FROM early_warnings ORDER BY last_seen_at DESC`,
    );
    const list: EarlyWarning[] = [];
    while (stmt.step()) {
      const row = stmt.getAsObject();
      try {
        const w = this.normalizeWarning(JSON.parse(String(row.payload_json)) as EarlyWarning);
        if (!includeInvestigated && w.status === 'investigated') {
          continue;
        }
        list.push(w);
      } catch {
        // ignore malformed rows
      }
    }
    stmt.free();

    const statusRank: Record<EarlyWarning['status'], number> = {
      active: 0,
      snoozed: 1,
      ignored: 2,
      investigated: 3,
    };
    const sevRank: Record<EarlyWarning['severity'], number> = {
      critical: 0,
      high: 1,
      medium: 2,
    };
    return list.sort((a, b) => {
      const sDiff = statusRank[a.status] - statusRank[b.status];
      if (sDiff !== 0) return sDiff;
      const sevDiff = sevRank[a.severity] - sevRank[b.severity];
      if (sevDiff !== 0) return sevDiff;
      return b.lastSeenAt.localeCompare(a.lastSeenAt);
    });
  }

  getEarlyWarningById(warningId: string): EarlyWarning | null {
    const stmt = this.db.prepare(`SELECT payload_json FROM early_warnings WHERE id = ?`);
    stmt.bind([warningId]);
    if (!stmt.step()) {
      stmt.free();
      return null;
    }
    const row = stmt.getAsObject();
    stmt.free();
    try {
      return this.normalizeWarning(JSON.parse(String(row.payload_json)) as EarlyWarning);
    } catch {
      return null;
    }
  }

  async dismissEarlyWarning(
    warningId: string,
    mode: DismissAlertMode = 'snooze_24h',
  ): Promise<void> {
    const existing = this.getEarlyWarningById(warningId);
    if (!existing) return;

    const updated: EarlyWarning =
      mode === 'ignore_forever'
        ? {
            ...existing,
            status: 'ignored',
            dismissedUntil: undefined,
          }
        : mode === 'reactivate'
          ? {
              ...existing,
              status: 'active',
              dismissedUntil: undefined,
            }
          : {
              ...existing,
              status: 'snoozed',
              dismissedUntil: new Date(Date.now() + 24 * 3_600_000).toISOString(),
            };
    await this.upsertEarlyWarnings([updated]);
  }

  async markWarningInvestigated(warningId: string, diagnosisId: string): Promise<void> {
    const existing = this.getEarlyWarningById(warningId);
    if (!existing) return;

    const nowIso = new Date().toISOString();
    const updated: EarlyWarning = {
      ...existing,
      status: 'investigated',
      dismissedUntil: undefined,
      investigatedAt: nowIso,
      investigatedDiagnosisId: diagnosisId,
    };
    await this.upsertEarlyWarnings([updated]);
  }

  async saveFlightSnapshot(snapshot: FlightRecorderSnapshot): Promise<void> {
    const maxFlightSnapshots = 5000;
    this.db.run(
      `INSERT INTO flight_recorder (captured_at, snapshot_json) VALUES (?, ?)`,
      [snapshot.capturedAt, JSON.stringify(snapshot)],
    );
    // Keep a rolling 7-day / max 5,000-row ring buffer
    const cutoff = new Date(Date.now() - 7 * 86_400_000).toISOString();
    this.db.run(
      `DELETE FROM flight_recorder
       WHERE captured_at < ?
          OR id NOT IN (
            SELECT id FROM flight_recorder
            ORDER BY captured_at DESC, id DESC
            LIMIT ?
          )`,
      [cutoff, maxFlightSnapshots],
    );
    await this.flushDb();
  }

  getRecentFlightSnapshots(hours = 12, limit = 30): FlightRecorderSnapshot[] {
    const cutoff = new Date(Date.now() - hours * 3_600_000).toISOString();
    const stmt = this.db.prepare(
      `SELECT snapshot_json FROM flight_recorder WHERE captured_at >= ? ORDER BY captured_at DESC LIMIT ?`,
    );
    stmt.bind([cutoff, limit]);
    const rows: FlightRecorderSnapshot[] = [];
    while (stmt.step()) {
      const row = stmt.getAsObject();
      try {
        rows.push(JSON.parse(String(row.snapshot_json)) as FlightRecorderSnapshot);
      } catch {
        // ignore
      }
    }
    stmt.free();
    return rows;
  }

  getFlightRecorderSummary(): { count: number; latest?: FlightRecorderSnapshot } {
    const countRes = this.db.exec(`SELECT COUNT(*) AS cnt FROM flight_recorder`);
    const count = Number(countRes[0]?.values?.[0]?.[0] ?? 0);
    const latest = this.getRecentFlightSnapshots(168, 1)[0];
    return { count, latest };
  }
}
