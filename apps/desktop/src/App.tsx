import { useEffect, useRef, useState } from 'react';
import { Activity, Cpu, Loader2, Radar, Send, Settings, Wrench } from 'lucide-react';
import type {
  AppSettings,
  DeepDiveInput,
  DiagnosisResponse,
  DismissAlertMode,
  EarlyWarning,
  TriageDecision,
} from '@winsight/shared';
import logoUrl from '../assets/icon.png';
import { getPlatformBridge } from './bridge';
import { DiagnosisCard } from './components/DiagnosisCard';
import { EarlyWarningsPanel } from './components/EarlyWarningsPanel';
import { HardwareSpecsModal } from './components/HardwareSpecsModal';
import { PermissionCard } from './components/PermissionCard';
import { SettingsModal } from './components/SettingsModal';
import { WindowsToolsModal } from './components/WindowsToolsModal';

const STARTER_QUESTIONS = [
  'Why did my laptop restart half an hour ago?',
  'Why did my battery drain overnight while sleeping?',
  'Why is my PC so slow right now?',
  'Why did an app or driver crash after an update?',
  'Why did my game crash or stutter with DirectX / GPU errors?',
];

const LOADING_STAGES = [
  'Running local Windows diagnostic probes...',
  'Scanning pre-crash events & filtering background noise...',
  'Scrubbing private PC details before AI analysis...',
  'Checking trusted Microsoft & community guides...',
];

export function App() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showSpecs, setShowSpecs] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);

  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [runningQuestion, setRunningQuestion] = useState<string | null>(null);
  const [loadingStage, setLoadingStage] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const loaderRef = useRef<HTMLDivElement | null>(null);

  const [pendingConsent, setPendingConsent] = useState<{
    question: string;
    triage: TriageDecision;
  } | null>(null);

  const [history, setHistory] = useState<DiagnosisResponse[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sidebarTab, setSidebarTab] = useState<'questions' | 'alerts'>('questions');
  const [alertTagFilter, setAlertTagFilter] = useState<'all' | 'active' | 'snoozed' | 'ignored'>('all');
  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<EarlyWarning[]>([]);
  const [scanNotice, setScanNotice] = useState<{
    message: string;
    canEscalate: boolean;
  } | null>(null);
  const [scanningHealth, setScanningHealth] = useState(false);
  const [flightStatus, setFlightStatus] = useState<{
    enabled: boolean;
    snapshotCount: number;
  }>({ enabled: false, snapshotCount: 0 });

  async function refreshState() {
    const bridge = getPlatformBridge();
    const [loadedSettings, recent, flight, activeWarnings] = await Promise.all([
      bridge.getSettings(),
      bridge.listRecentDiagnoses(25),
      bridge.getFlightRecorderStatus(),
      bridge.listEarlyWarnings(),
    ]);
    setSettings(loadedSettings);
    setHistory(recent);
    setWarnings(activeWarnings);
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
    const onFocus = () => {
      void getPlatformBridge().listEarlyWarnings().then(setWarnings).catch(() => undefined);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  useEffect(() => {
    if (!busy) {
      setLoadingStage(0);
      return;
    }
    loaderRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    const interval = setInterval(() => {
      setLoadingStage((prev) => (prev + 1) % LOADING_STAGES.length);
    }, 2200);
    return () => clearInterval(interval);
  }, [busy]);

  async function submitQuestion(text: string) {
    const trimmed = text.trim();
    if (!trimmed || busy) return;

    setError(null);
    setBusy(true);
    setRunningQuestion(trimmed);
    try {
      const bridge = getPlatformBridge();
      const triage = await bridge.triageQuestion(trimmed);

      if (triage.adminProbes.length > 0) {
        setPendingConsent({ question: trimmed, triage });
        setBusy(false);
        setRunningQuestion(null);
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
      setRunningQuestion(null);
    }
  }

  async function resolveConsent(allowElevation: boolean) {
    if (!pendingConsent) return;
    const consent = pendingConsent;
    setPendingConsent(null);
    setBusy(true);
    setRunningQuestion(consent.question);
    setError(null);
    try {
      const diagnosis = await getPlatformBridge().runDiagnosis({
        question: consent.question,
        triage: consent.triage,
        allowElevation,
      });
      setHistory((prev) => [diagnosis, ...prev]);
      setSelectedId(diagnosis.id);
      setQuestion('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Elevated diagnostic run failed.');
    } finally {
      setBusy(false);
      setRunningQuestion(null);
    }
  }

  async function handleRunHealthScan(elevated = false) {
    if (scanningHealth || busy) return;
    setScanningHealth(true);
    setScanNotice(null);
    setError(null);
    try {
      const res = await getPlatformBridge().runPredictiveScanNow(elevated);
      setWarnings(res.warnings);
      if (res.skippedAdminChecks.length > 0 && !res.ranElevated) {
        setScanNotice({
          message:
            'Basic predictive scan completed (SMART drive health & LiveKernelReports require Administrator permission).',
          canEscalate: true,
        });
      } else if (res.warnings.length === 0) {
        setScanNotice({
          message: res.ranElevated
            ? 'Full elevated health scan completed: no early failure signatures detected.'
            : 'Health scan completed: no early failure signatures detected.',
          canEscalate: false,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Predictive health scan failed.');
    } finally {
      setScanningHealth(false);
    }
  }

  async function handleDiveDeeper(input: DeepDiveInput) {
    if (busy) return;
    const target = history.find((item) => item.id === input.diagnosisId);
    setError(null);
    setBusy(true);
    setRunningQuestion(`${target?.question ?? 'Follow-up'} (2-pass deep search)`);
    try {
      const deeper = await getPlatformBridge().runDeepDiveDiagnosis(input);
      setHistory((prev) => [deeper, ...prev]);
      setSelectedId(deeper.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Deep-dive analysis failed.');
    } finally {
      setBusy(false);
      setRunningQuestion(null);
    }
  }

  async function handleInvestigateWarning(warning: EarlyWarning) {
    if (busy) return;
    setBusy(true);
    setRunningQuestion(warning.suggestedQuestion);
    setError(null);
    try {
      const diagnosis = await getPlatformBridge().investigateEarlyWarning(warning.id);
      setHistory((prev) => [diagnosis, ...prev]);
      setSelectedId(diagnosis.id);
      setSelectedAlertId(null);
      setSidebarTab('questions');
      const updatedWarnings = await getPlatformBridge().listEarlyWarnings();
      setWarnings(updatedWarnings);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to investigate early warning.');
    } finally {
      setBusy(false);
      setRunningQuestion(null);
    }
  }

  async function handleDismissWarning(warningId: string, mode: DismissAlertMode = 'snooze_24h') {
    await getPlatformBridge().dismissEarlyWarning(warningId, mode);
    const updatedWarnings = await getPlatformBridge().listEarlyWarnings();
    setWarnings(updatedWarnings);
  }

  const activeAlertsCount = warnings.filter((w) => w.status === 'active').length;
  const snoozedAlertsCount = warnings.filter((w) => w.status === 'snoozed').length;
  const ignoredAlertsCount = warnings.filter((w) => w.status === 'ignored').length;
  const filteredAlerts =
    alertTagFilter === 'all'
      ? warnings
      : warnings.filter((w) => w.status === alertTagFilter);
  const selectedAlert =
    sidebarTab === 'alerts'
      ? filteredAlerts.find((w) => w.id === selectedAlertId) ?? filteredAlerts[0] ?? null
      : null;

  const activeDiagnosis = history.find((item) => item.id === selectedId) ?? history[0] ?? null;

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <img
            src={logoUrl}
            alt="WinSight"
            style={{ width: 28, height: 28, borderRadius: 7, objectFit: 'contain' }}
          />
          <span>WinSight</span>
        </div>

        <div className="sidebar-tabs" role="tablist" aria-label="Sidebar Views">
          <button
            role="tab"
            aria-selected={sidebarTab === 'questions'}
            className={`sidebar-tab ${sidebarTab === 'questions' ? 'active' : ''}`}
            onClick={() => setSidebarTab('questions')}
          >
            Questions ({history.length})
          </button>
          <button
            role="tab"
            aria-selected={sidebarTab === 'alerts'}
            className={`sidebar-tab ${sidebarTab === 'alerts' ? 'active' : ''}`}
            onClick={() => setSidebarTab('alerts')}
          >
            Alerts {activeAlertsCount > 0 ? `(${activeAlertsCount})` : warnings.length > 0 ? `(${warnings.length})` : '(0)'}
          </button>
        </div>

        {sidebarTab === 'questions' ? (
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
            <div className="sidebar-section-title">Asked Questions</div>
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
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
            <div className="sidebar-section-title">Proactive Alerts</div>
            <div className="tag-filters">
              <button
                className={`tag-pill ${alertTagFilter === 'all' ? 'active' : ''}`}
                onClick={() => setAlertTagFilter('all')}
              >
                All ({warnings.length})
              </button>
              <button
                className={`tag-pill ${alertTagFilter === 'active' ? 'active' : ''}`}
                onClick={() => setAlertTagFilter('active')}
              >
                Active ({activeAlertsCount})
              </button>
              <button
                className={`tag-pill ${alertTagFilter === 'snoozed' ? 'active' : ''}`}
                onClick={() => setAlertTagFilter('snoozed')}
              >
                Snoozed ({snoozedAlertsCount})
              </button>
              <button
                className={`tag-pill ${alertTagFilter === 'ignored' ? 'active' : ''}`}
                onClick={() => setAlertTagFilter('ignored')}
              >
                Ignored ({ignoredAlertsCount})
              </button>
            </div>
            <div className="history-list">
              {filteredAlerts.length === 0 ? (
                <div style={{ fontSize: '0.82rem', color: 'var(--muted)', padding: '6px 4px' }}>
                  No proactive alerts match this tag.
                </div>
              ) : (
                filteredAlerts.map((w) => {
                  const count = w.occurrenceCount ?? Math.max(1, w.occurrenceTimestamps?.length ?? 1);
                  const statusLabel =
                    w.status === 'snoozed'
                      ? 'Snoozed 24h'
                      : w.status === 'ignored'
                        ? 'Ignored'
                        : 'Active';
                  return (
                    <button
                      key={w.id}
                      className={`history-item ${selectedAlert?.id === w.id ? 'active' : ''}`}
                      onClick={() => setSelectedAlertId(w.id)}
                    >
                      <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {w.title}
                      </div>
                      <span className="history-meta">
                        {statusLabel} • {count}x • {w.severity.toUpperCase()} •{' '}
                        {new Date(w.lastSeenAt).toLocaleTimeString()}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}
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

          <div style={{ display: 'flex', gap: 8 }}>
            <button
              className="btn"
              disabled={busy}
              onClick={() => setShowTools(true)}
              title="Run read-only Windows integrity checks, launch built-in troubleshooters, or run guided stock fixes"
            >
              <Wrench size={15} />
              Windows Tools
            </button>
            <button
              className="btn"
              disabled={busy}
              onClick={() => setShowSpecs(true)}
              title="Inspect native Windows CPU, RAM slots, motherboard, GPU, and security specs with zero AI usage"
            >
              <Cpu size={15} />
              PC Specs
            </button>
            <button
              className="btn"
              disabled={scanningHealth || busy}
              onClick={() => void handleRunHealthScan()}
              title="Run zero-AI-cost predictive check for WHEA, SMART/disk, GPU TDR, and throttling warnings"
            >
              <Radar size={15} className={scanningHealth ? 'spin' : ''} />
              {scanningHealth ? 'Scanning...' : 'Health Scan'}
            </button>
            <button className="btn" onClick={() => setShowSettings(true)}>
              <Settings size={15} />
              Settings
            </button>
          </div>
        </header>

        <main className="content">
          {scanNotice && (
            <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <span style={{ fontSize: '0.86rem', color: 'var(--muted)' }}>{scanNotice.message}</span>
              {scanNotice.canEscalate && (
                <button
                  className="btn btn-primary"
                  disabled={scanningHealth || busy}
                  onClick={() => void handleRunHealthScan(true)}
                >
                  Run Deep Scan (Admin)
                </button>
              )}
            </div>
          )}

          <EarlyWarningsPanel
            warnings={selectedAlert ? [selectedAlert] : warnings}
            showAllStatuses={Boolean(selectedAlert)}
            busy={busy}
            onInvestigate={(w) => void handleInvestigateWarning(w)}
            onDismiss={(id, mode) => void handleDismissWarning(id, mode)}
          />

          <div className="hero">
            <h1>Ask your Windows PC what happened.</h1>
            <p>
              WinSight inspects Event Viewer, Reliability Monitor, Windows Update, sleep reports,
              and crash dumps locally—then translates what happened into plain English with verified
              sources.
            </p>
            <div className="chips">
              {STARTER_QUESTIONS.map((q) => (
                <button
                  key={q}
                  className="chip"
                  disabled={busy}
                  onClick={() => void submitQuestion(q)}
                >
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

          {pendingConsent && !busy && (
            <PermissionCard
              question={pendingConsent.question}
              triage={pendingConsent.triage}
              busy={busy}
              onAllowElevation={() => void resolveConsent(true)}
              onBasicOnly={() => void resolveConsent(false)}
              onCancel={() => setPendingConsent(null)}
            />
          )}

          {busy && (
            <div ref={loaderRef} className="card loader-card" role="status" aria-live="polite">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Loader2 size={18} color="#60a5fa" className="spin" />
                <div>
                  <strong>Investigating: {runningQuestion ?? 'your Windows diagnostics'}</strong>
                  <div style={{ color: 'var(--muted)', fontSize: '0.85rem', marginTop: 3 }}>
                    {LOADING_STAGES[loadingStage]}
                  </div>
                </div>
              </div>
              <div className="progress-track">
                <div className="progress-bar" />
              </div>
            </div>
          )}

          {activeDiagnosis && (
            <DiagnosisCard
              diagnosis={activeDiagnosis}
              busy={busy}
              onDiveDeeper={(req) => void handleDiveDeeper(req)}
            />
          )}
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
              {busy ? <Loader2 size={15} className="spin" /> : <Send size={15} />}
              {busy ? 'Investigating...' : 'Investigate'}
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
            setWarnings([]);
            setSelectedId(null);
          }}
        />
      )}

      {showSpecs && <HardwareSpecsModal onClose={() => setShowSpecs(false)} />}

      {showTools && <WindowsToolsModal onClose={() => setShowTools(false)} />}
    </div>
  );
}
