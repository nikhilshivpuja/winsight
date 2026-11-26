import { useEffect, useState } from 'react';
import { Activity, Cpu, Send, Settings } from 'lucide-react';
import type { AppSettings, DiagnosisResponse, TriageDecision } from '@winsight/shared';
import { getPlatformBridge } from './bridge';
import { DiagnosisCard } from './components/DiagnosisCard';
import { PermissionCard } from './components/PermissionCard';
import { SettingsModal } from './components/SettingsModal';

const STARTER_QUESTIONS = [
  'Why did my laptop restart half an hour ago?',
  'Why did my battery drain overnight while sleeping?',
  'Why is my PC so slow right now?',
  'Why did an app or driver crash after an update?',
];

export function App() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);

  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [pendingConsent, setPendingConsent] = useState<{
    question: string;
    triage: TriageDecision;
  } | null>(null);

  const [history, setHistory] = useState<DiagnosisResponse[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [flightStatus, setFlightStatus] = useState<{
    enabled: boolean;
    snapshotCount: number;
  }>({ enabled: false, snapshotCount: 0 });

  async function refreshState() {
    const bridge = getPlatformBridge();
    const [loadedSettings, recent, flight] = await Promise.all([
      bridge.getSettings(),
      bridge.listRecentDiagnoses(25),
      bridge.getFlightRecorderStatus(),
    ]);
    setSettings(loadedSettings);
    setHistory(recent);
    if (recent.length > 0 && !selectedId) {
      setSelectedId(recent[0].id);
    }
    setFlightStatus({ enabled: flight.enabled, snapshotCount: flight.snapshotCount });

    const missingCloudKey =
      loadedSettings.llm.provider !== 'local' && !loadedSettings.llm.apiKey?.trim();
    if (missingCloudKey) {
      setNeedsOnboarding(true);
    }
  }

  useEffect(() => {
    void refreshState();
  }, []);

  async function submitQuestion(text: string) {
    const trimmed = text.trim();
    if (!trimmed || busy) return;

    setError(null);
    setBusy(true);
    try {
      const bridge = getPlatformBridge();
      const triage = await bridge.triageQuestion(trimmed);

      if (triage.adminProbes.length > 0) {
        setPendingConsent({ question: trimmed, triage });
        setBusy(false);
        return;
      }

      const diagnosis = await bridge.runDiagnosis({
        question: trimmed,
        triage,
        allowElevation: false,
      });
      setHistory((prev) => [diagnosis, ...prev]);
      setSelectedId(diagnosis.id);
      setQuestion('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to run diagnosis.');
    } finally {
      setBusy(false);
    }
  }

  async function resolveConsent(allowElevation: boolean) {
    if (!pendingConsent) return;
    setBusy(true);
    setError(null);
    try {
      const diagnosis = await getPlatformBridge().runDiagnosis({
        question: pendingConsent.question,
        triage: pendingConsent.triage,
        allowElevation,
      });
      setHistory((prev) => [diagnosis, ...prev]);
      setSelectedId(diagnosis.id);
      setPendingConsent(null);
      setQuestion('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Elevated diagnostic run failed.');
    } finally {
      setBusy(false);
    }
  }

  const activeDiagnosis = history.find((item) => item.id === selectedId) ?? history[0] ?? null;

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-badge">
            <Cpu size={18} />
          </span>
          <span>WinSight</span>
        </div>

        <div>
          <div className="sidebar-section-title">Recent Investigations</div>
          <div className="history-list">
            {history.length === 0 ? (
              <div style={{ fontSize: '0.82rem', color: 'var(--muted)', padding: '6px 4px' }}>
                No questions asked yet.
              </div>
            ) : (
              history.map((item) => (
                <button
                  key={item.id}
                  className={`history-item ${activeDiagnosis?.id === item.id ? 'active' : ''}`}
                  onClick={() => setSelectedId(item.id)}
                >
                  <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.question}
                  </div>
                  <span className="history-meta">
                    {item.confidence} • {new Date(item.createdAt).toLocaleTimeString()}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="status-pill">
              <span className={`status-dot ${flightStatus.enabled ? 'on' : ''}`} />
              <Activity size={13} />
              {flightStatus.enabled
                ? `Tray Flight Recorder On (${flightStatus.snapshotCount} snapshots)`
                : 'On-Demand Mode (0% background usage)'}
            </span>
            {settings && (
              <span className="status-pill">
                {settings.llm.provider} / {settings.llm.model}
              </span>
            )}
          </div>

          <button className="btn" onClick={() => setShowSettings(true)}>
            <Settings size={15} />
            Settings
          </button>
        </header>

        <main className="content">
          <div className="hero">
            <h1>Ask your Windows PC what happened.</h1>
            <p>
              WinSight inspects Event Viewer, Reliability Monitor, Windows Update, sleep reports,
              and crash dumps locally—then translates what happened into plain English with verified
              sources.
            </p>
            <div className="chips">
              {STARTER_QUESTIONS.map((q) => (
                <button key={q} className="chip" onClick={() => void submitQuestion(q)}>
                  {q}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div className="card" style={{ borderColor: 'rgba(239, 68, 68, 0.5)', color: '#fca5a5' }}>
              {error}
            </div>
          )}

          {pendingConsent && (
            <PermissionCard
              question={pendingConsent.question}
              triage={pendingConsent.triage}
              busy={busy}
              onAllowElevation={() => void resolveConsent(true)}
              onBasicOnly={() => void resolveConsent(false)}
              onCancel={() => setPendingConsent(null)}
            />
          )}

          {busy && !pendingConsent && (
            <div className="card">
              <strong>Investigating your Windows diagnostics...</strong>
              <p style={{ margin: '6px 0 0', color: 'var(--muted)', fontSize: '0.86rem' }}>
                Running local probes, filtering noise, scrubbing private identifiers, and checking
                trusted guidance.
              </p>
            </div>
          )}

          {activeDiagnosis && <DiagnosisCard diagnosis={activeDiagnosis} />}
        </main>

        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            void submitQuestion(question);
          }}
        >
          <div className="composer-inner">
            <input
              className="input"
              placeholder="Ask why your PC restarted, drained battery, slowed down, or crashed..."
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              disabled={busy}
            />
            <button className="btn btn-primary" type="submit" disabled={busy || !question.trim()}>
              <Send size={15} />
              Investigate
            </button>
          </div>
        </form>
      </div>

      {(showSettings || needsOnboarding) && settings && (
        <SettingsModal
          initialSettings={settings}
          isOnboarding={needsOnboarding}
          onClose={() => {
            setShowSettings(false);
            setNeedsOnboarding(false);
          }}
          onSaved={(saved) => {
            setSettings(saved);
            void refreshState();
          }}
          onClearedHistory={() => {
            setHistory([]);
            setSelectedId(null);
          }}
        />
      )}
    </div>
  );
}
