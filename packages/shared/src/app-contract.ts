import type { FlightRecorderSnapshot, PlaybookId, ProbeId } from './probe-contract.js';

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
  feedbackEmail: string;
  auditRetentionDays: number;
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
  missingProbe?: {
    topic: string;
    mailtoUrl: string;
  };
}

export interface RunDiagnosisInput {
  question: string;
  triage: TriageDecision;
  allowElevation: boolean;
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
  getAuditRecord(auditId: string): Promise<AuditRecord | null>;
  listRecentDiagnoses(limit?: number): Promise<DiagnosisResponse[]>;
  clearDiagnosticHistory(): Promise<void>;
  getFlightRecorderStatus(): Promise<{
    enabled: boolean;
    snapshotCount: number;
    latestSnapshot?: FlightRecorderSnapshot;
  }>;
  setTrayCollectorEnabled(enabled: boolean): Promise<boolean>;
  openExternalUrl(url: string): Promise<void>;
  testLlmConnection(config: LlmConfig): Promise<{ ok: boolean; message: string }>;
}
