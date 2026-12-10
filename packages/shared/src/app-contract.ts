import type { FlightRecorderSnapshot, HardwareProfile, PlaybookId, ProbeId } from './probe-contract.js';
import type { WindowsToolId, WindowsToolRunResult } from './windows-tools.js';

export const OFFICIAL_FEEDBACK_EMAIL = 'workwithme@shivpuja.in';

export type LlmProviderType = 'openrouter' | 'openai' | 'anthropic' | 'gemini' | 'local';

export type SearchProviderType =
  | 'openrouter_online'
  | 'brave'
  | 'exa'
  | 'serper'
  | 'tavily'
  | 'none';

export type ConfidenceLevel = 'Confirmed' | 'Likely' | 'Inconclusive';
export type RiskLevel = 'Safe' | 'Needs Restart' | 'Advanced';

export interface LlmConfig {
  provider: LlmProviderType;
  model: string;
  apiKey?: string;
  baseUrl?: string;
}

export interface SearchConfig {
  provider: SearchProviderType;
  apiKey?: string;
}

export interface AppSettings {
  llm: LlmConfig;
  search: SearchConfig;
  trayCollectorEnabled: boolean;
  startMinimizedOnBoot: boolean;
  feedbackEmail: string;
  auditRetentionDays: number;
}

export type PredictiveRuleId =
  | 'whea_hardware_errors'
  | 'storage_smart_or_io'
  | 'gpu_tdr_instability'
  | 'sustained_thermal_throttling'
  | 'disk_saturation_trend'
  | 'memory_creep_leak'
  | 'repeated_abrupt_power_loss';

export type WarningSeverity = 'critical' | 'high' | 'medium';
export type EarlyWarningStatus = 'active' | 'snoozed' | 'ignored' | 'investigated';
export type DismissAlertMode = 'snooze_24h' | 'ignore_forever' | 'reactivate';

export interface EarlyWarning {
  id: string;
  ruleId: PredictiveRuleId;
  severity: WarningSeverity;
  title: string;
  summary: string;
  predictedRisk: string;
  recommendedAction: string;
  suggestedQuestion: string;
  evidenceSummary: string[];
  firstSeenAt: string;
  lastSeenAt: string;
  lastNotifiedAt?: string;
  dismissedUntil?: string;
  status: EarlyWarningStatus;
  occurrenceCount?: number;
  occurrenceTimestamps?: string[];
  lastEvidenceFingerprint?: string;
  investigatedAt?: string;
  investigatedDiagnosisId?: string;
}

export interface TriageDecision {
  playbook: PlaybookId;
  summary: string;
  windowHours: number;
  targetTimeIso?: string;
  probes: ProbeId[];
  adminProbes: Array<{
    probeId: ProbeId;
    title: string;
    reason: string;
  }>;
  missingCapability?: {
    topic: string;
    explanation: string;
  };
}

export interface WebCitation {
  title: string;
  url: string;
  domain: string;
  trustTier: 'official' | 'trusted_community' | 'corroborated';
  snippet?: string;
}

export interface NextStepRecommendation {
  title: string;
  instructions: string;
  risk: RiskLevel;
  riskNote: string;
  sourceUrl?: string;
  sourceLabel?: string;
  recommendedToolId?: WindowsToolId;
}

export interface LocalReceipt {
  probeId: ProbeId;
  timestamp: string;
  channel: string;
  eventId?: number;
  summary: string;
}

export interface AuditRecord {
  id: string;
  createdAt: string;
  question: string;
  playbook: PlaybookId;
  preScrubPayload: string;
  postScrubPayload: string;
  redactionCounts: Record<string, number>;
}

export interface DiagnosisResponse {
  id: string;
  createdAt: string;
  question: string;
  playbook: PlaybookId;
  confidence: ConfidenceLevel;
  bottomLine: string;
  whyItHappened: string;
  nextSteps: NextStepRecommendation[];
  localReceipts: LocalReceipt[];
  webSources: WebCitation[];
  auditId: string;
  collectedAsAdmin: boolean;
  groundingMode?: 'fast_1pass' | 'deep_2pass';
  missingProbe?: {
    topic: string;
    mailtoUrl: string;
  };
}

export interface PredictiveScanSummary {
  warnings: EarlyWarning[];
  skippedAdminChecks: string[];
  ranElevated: boolean;
}

export interface RunDiagnosisInput {
  question: string;
  triage: TriageDecision;
  allowElevation: boolean;
}

export interface DeepDiveInput {
  diagnosisId: string;
  completedSteps?: string[];
  followUpNote?: string;
}

export interface AppLogsSnapshot {
  logPath: string;
  content: string;
}

/**
 * Thin cross-platform UI bridge.
 * Electron implements this over IPC; future Tauri/Rust replaces only this adapter.
 */
export interface PlatformBridge {
  getSettings(): Promise<AppSettings>;
  saveSettings(settings: AppSettings): Promise<AppSettings>;
  triageQuestion(question: string): Promise<TriageDecision>;
  runDiagnosis(input: RunDiagnosisInput): Promise<DiagnosisResponse>;
  runDeepDiveDiagnosis(input: DeepDiveInput): Promise<DiagnosisResponse>;
  getAuditRecord(auditId: string): Promise<AuditRecord | null>;
  listRecentDiagnoses(limit?: number): Promise<DiagnosisResponse[]>;
  clearDiagnosticHistory(): Promise<void>;
  getFlightRecorderStatus(): Promise<{
    enabled: boolean;
    snapshotCount: number;
    latestSnapshot?: FlightRecorderSnapshot;
  }>;
  setTrayCollectorEnabled(enabled: boolean): Promise<boolean>;
  listEarlyWarnings(): Promise<EarlyWarning[]>;
  dismissEarlyWarning(warningId: string, mode?: DismissAlertMode): Promise<void>;
  runPredictiveScanNow(elevated?: boolean): Promise<PredictiveScanSummary>;
  investigateEarlyWarning(warningId: string): Promise<DiagnosisResponse>;
  openExternalUrl(url: string): Promise<void>;
  testLlmConnection(config: LlmConfig): Promise<{ ok: boolean; message: string }>;
  getAppLogs(): Promise<AppLogsSnapshot>;
  openAppLogsFolder(): Promise<void>;
  getHardwareSpecs(): Promise<HardwareProfile>;
  runWindowsTool(toolId: WindowsToolId): Promise<WindowsToolRunResult>;
}
