import { useState } from 'react';
import { Check, Copy, FileText, FolderOpen, Mail, RefreshCw, Trash2, X } from 'lucide-react';
import {
  OFFICIAL_FEEDBACK_EMAIL,
  type AppLogsSnapshot,
  type AppSettings,
  type LlmProviderType,
  type SearchProviderType,
} from '@winsight/shared';
import { buildGeneralFeedbackMailto } from '@winsight/core';
import creatorLogoUrl from '../../assets/creator-logo.png';
import { getPlatformBridge } from '../bridge';

interface Props {
  initialSettings: AppSettings;
  isOnboarding?: boolean;
  onClose: () => void;
  onSaved: (settings: AppSettings) => void;
  onClearedHistory: () => void;
}

const DEFAULT_MODELS: Record<LlmProviderType, string> = {
  openrouter: 'openai/gpt-4o-mini',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-sonnet-latest',
  gemini: 'gemini-2.5-flash',
  local: 'llama3.1:8b',
};

export function SettingsModal({
  initialSettings,
  isOnboarding = false,
  onClose,
  onSaved,
  onClearedHistory,
}: Props) {
  const [draft, setDraft] = useState<AppSettings>(initialSettings);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [appLogs, setAppLogs] = useState<AppLogsSnapshot | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [copiedEmail, setCopiedEmail] = useState(false);

  async function handleLoadLogs() {
    setLoadingLogs(true);
    try {
      const snap = await getPlatformBridge().getAppLogs();
      setAppLogs(snap);
    } finally {
      setLoadingLogs(false);
    }
  }

  function updateProvider(provider: LlmProviderType) {
    setDraft((prev) => ({
      ...prev,
      llm: {
        ...prev.llm,
        provider,
        model: DEFAULT_MODELS[provider],
        baseUrl: provider === 'local' ? prev.llm.baseUrl || 'http://localhost:11434/v1' : undefined,
      },
      search:
        provider === 'openrouter'
          ? { ...prev.search, provider: 'openrouter_online' }
          : prev.search.provider === 'openrouter_online'
            ? { ...prev.search, provider: 'none' }
            : prev.search,
    }));
    setTestResult(null);
  }

  async function handleTest() {
    setTesting(true);
    try {
      const res = await getPlatformBridge().testLlmConnection(draft.llm);
      setTestResult(res);
    } finally {
      setTesting(false);
    }
  }

  async function handleSave() {
    const saved = await getPlatformBridge().saveSettings(draft);
    onSaved(saved);
    onClose();
  }

  async function handleClear() {
    await getPlatformBridge().clearDiagnosticHistory();
    onClearedHistory();
  }

  return (
    <div className="modal-backdrop">
      <div className="modal">
        <div className="card-header">
          <h2 style={{ margin: 0, fontSize: '1.15rem' }}>
            {isOnboarding ? 'Welcome to WinSight — Quick Setup' : 'WinSight Settings'}
          </h2>
          {!isOnboarding && (
            <button className="btn" onClick={onClose} aria-label="Close">
              <X size={16} />
            </button>
          )}
        </div>

        <p style={{ margin: '0 0 16px', fontSize: '0.86rem', color: 'var(--muted)', lineHeight: 1.5 }}>
          Your API keys are encrypted locally using Windows DPAPI. Local system logs are
          automatically scrubbed before anything is sent to a cloud AI.
        </p>

        <div className="field">
          <label>AI Provider</label>
          <select
            className="select"
            value={draft.llm.provider}
            onChange={(e) => updateProvider(e.target.value as LlmProviderType)}
          >
            <option value="openrouter">OpenRouter (Recommended — 1 key includes web search)</option>
            <option value="local">Local LLM (Ollama / LM Studio — 100% offline)</option>
            <option value="openai">OpenAI (Direct key)</option>
            <option value="anthropic">Anthropic (Direct key)</option>
            <option value="gemini">Google Gemini (Direct key)</option>
          </select>
        </div>

        <div className="field">
          <label>Model</label>
          <input
            className="text-field"
            value={draft.llm.model}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, llm: { ...prev.llm, model: e.target.value } }))
            }
          />
        </div>

        {draft.llm.provider === 'local' && (
          <div className="field">
            <label>Local OpenAI-Compatible Endpoint</label>
            <input
              className="text-field"
              value={draft.llm.baseUrl ?? 'http://localhost:11434/v1'}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, llm: { ...prev.llm, baseUrl: e.target.value } }))
              }
            />
          </div>
        )}

        <div className="field">
          <label>
            {draft.llm.provider === 'local' ? 'Local Endpoint Key (optional)' : 'API Key'}
          </label>
          <input
            type="password"
            className="text-field"
            placeholder={draft.llm.provider === 'openrouter' ? 'sk-or-v1-...' : 'Enter API key...'}
            value={draft.llm.apiKey ?? ''}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, llm: { ...prev.llm, apiKey: e.target.value } }))
            }
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
          <button className="btn" disabled={testing} onClick={() => void handleTest()}>
            {testing ? 'Testing...' : 'Test AI Connection'}
          </button>
          {testResult && (
            <span style={{ fontSize: '0.82rem', color: testResult.ok ? 'var(--ok)' : 'var(--danger)' }}>
              {testResult.message}
            </span>
          )}
        </div>

        <hr style={{ borderColor: 'var(--border)', margin: '16px 0' }} />

        <div className="field">
          <label>Trusted Web Grounding Provider</label>
          <select
            className="select"
            value={draft.search.provider}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                search: { ...prev.search, provider: e.target.value as SearchProviderType },
              }))
            }
          >
            {draft.llm.provider === 'openrouter' && (
              <option value="openrouter_online">OpenRouter Built-In Web Search (No extra key)</option>
            )}
            <option value="brave">Brave Search API (1,000 free/mo)</option>
            <option value="exa">Exa Search API (2,500 free/mo)</option>
            <option value="serper">Serper.dev (Google SERP)</option>
            <option value="tavily">Tavily AI</option>
            <option value="none">Local Logs Only (No web lookup)</option>
          </select>
        </div>

        {draft.search.provider !== 'openrouter_online' && draft.search.provider !== 'none' && (
          <div className="field">
            <label>Search API Key</label>
            <input
              type="password"
              className="text-field"
              value={draft.search.apiKey ?? ''}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  search: { ...prev.search, apiKey: e.target.value },
                }))
              }
            />
          </div>
        )}

        <div className="field">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text)', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={draft.trayCollectorEnabled}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  trayCollectorEnabled: e.target.checked,
                  startMinimizedOnBoot: e.target.checked ? prev.startMinimizedOnBoot : false,
                }))
              }
            />
            <span>
              Enable Opt-In Tray Flight Recorder &amp; Predictive Watchdog (samples every 60s + scans for early failure signs locally with zero AI cost)
            </span>
          </label>
        </div>

        <div className="field" style={{ paddingLeft: 24, opacity: draft.trayCollectorEnabled ? 1 : 0.5 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text)', cursor: draft.trayCollectorEnabled ? 'pointer' : 'not-allowed' }}>
            <input
              type="checkbox"
              disabled={!draft.trayCollectorEnabled}
              checked={draft.startMinimizedOnBoot}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, startMinimizedOnBoot: e.target.checked }))
              }
            />
            <span>
              Start quietly in System Tray when Windows boots
            </span>
          </label>
          <span style={{ fontSize: '0.75rem', color: 'var(--muted)', paddingLeft: 22 }}>
            In dev mode this registers your current repo path in Windows Startup; uncheck before moving or deleting this folder.
          </span>
        </div>

        <div className="field">
          <label>Official Feedback &amp; Probe Request Email (Locked)</label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              className="text-field"
              style={{ flex: '1 1 220px', opacity: 0.8, cursor: 'not-allowed' }}
              value={OFFICIAL_FEEDBACK_EMAIL}
              readOnly
              disabled
            />
            <button
              className="btn"
              onClick={() => {
                void navigator.clipboard.writeText(OFFICIAL_FEEDBACK_EMAIL);
                setCopiedEmail(true);
                setTimeout(() => setCopiedEmail(false), 1800);
              }}
            >
              {copiedEmail ? <Check size={14} color="#34d399" /> : <Copy size={14} />}
              {copiedEmail ? 'Copied' : 'Copy Email'}
            </button>
            <button
              className="btn"
              onClick={() => void getPlatformBridge().openExternalUrl(buildGeneralFeedbackMailto())}
            >
              <Mail size={14} /> Send Feedback
            </button>
          </div>
          <span style={{ fontSize: '0.75rem', color: 'var(--muted)' }}>
            Uses your default email client with tag [WinSight][Feedback], or copy the address into Gmail/webmail.
          </span>
        </div>

        <hr style={{ borderColor: 'var(--border)', margin: '16px 0' }} />

        <div className="field">
          <label>App Self-Check &amp; Diagnostic Logs</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button className="btn" disabled={loadingLogs} onClick={() => void handleLoadLogs()}>
              {loadingLogs ? <RefreshCw size={14} className="spin" /> : <FileText size={14} />}
              {appLogs ? 'Refresh App Logs' : 'View App Logs'}
            </button>
            <button className="btn" onClick={() => void getPlatformBridge().openAppLogsFolder()}>
              <FolderOpen size={14} /> Open Logs Folder
            </button>
          </div>
          {appLogs && (
            <div style={{ marginTop: 8 }}>
              <div style={{ fontSize: '0.75rem', color: 'var(--muted)', marginBottom: 4 }}>
                {appLogs.logPath}
              </div>
              <div className="code-box" style={{ maxHeight: 160 }}>
                {appLogs.content}
              </div>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 18 }}>
          <button className="btn" onClick={() => void handleClear()}>
            <Trash2 size={14} /> Clear Local History &amp; Audits
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            {!isOnboarding && (
              <button className="btn" onClick={onClose}>
                Cancel
              </button>
            )}
            <button className="btn btn-primary" onClick={() => void handleSave()}>
              Save &amp; Continue
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 10 }}>
          <img
            src={creatorLogoUrl}
            alt="Built by Nikhil Shivpuja"
            title="Built by Nikhil Shivpuja"
            style={{
              width: 18,
              height: 18,
              borderRadius: '50%',
              objectFit: 'cover',
              opacity: 0.78,
            }}
          />
        </div>
      </div>
    </div>
  );
}
