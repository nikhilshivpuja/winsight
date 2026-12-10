import { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Loader2,
  Mail,
  Play,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wrench,
} from 'lucide-react';
import {
  OFFICIAL_FEEDBACK_EMAIL,
  getWindowsToolById,
  type AuditRecord,
  type DeepDiveInput,
  type DiagnosisResponse,
  type WindowsToolDefinition,
  type WindowsToolRunResult,
} from '@winsight/shared';
import { getPlatformBridge } from '../bridge';

interface Props {
  diagnosis: DiagnosisResponse;
  busy?: boolean;
  onDiveDeeper?: (input: DeepDiveInput) => void;
}

export function DiagnosisCard({ diagnosis, busy = false, onDiveDeeper }: Props) {
  const [showReceipts, setShowReceipts] = useState(false);
  const [activeTab, setActiveTab] = useState<'local' | 'web' | 'audit'>('local');
  const [audit, setAudit] = useState<AuditRecord | null>(null);
  const [auditView, setAuditView] = useState<'post' | 'pre'>('post');
  const [completedSteps, setCompletedSteps] = useState<string[]>([]);
  const [followUpNote, setFollowUpNote] = useState('');
  const [copiedFeedback, setCopiedFeedback] = useState(false);
  const [confirmingStepIdx, setConfirmingStepIdx] = useState<number | null>(null);
  const [runningStepIdx, setRunningStepIdx] = useState<number | null>(null);
  const [stepToolResults, setStepToolResults] = useState<Record<number, WindowsToolRunResult>>({});

  useEffect(() => {
    setCompletedSteps([]);
    setFollowUpNote('');
    setAudit(null);
    setActiveTab('local');
    setConfirmingStepIdx(null);
    setRunningStepIdx(null);
    setStepToolResults({});
  }, [diagnosis.id]);

  async function runStepTool(idx: number, stepTitle: string, tool: WindowsToolDefinition) {
    setConfirmingStepIdx(null);
    setRunningStepIdx(idx);
    try {
      const result = await getPlatformBridge().runWindowsTool(tool.id);
      setStepToolResults((prev) => ({ ...prev, [idx]: result }));
      if (result.ok && !result.cancelled) {
        setCompletedSteps((prev) => (prev.includes(stepTitle) ? prev : [...prev, stepTitle]));
      }
    } catch (err) {
      setStepToolResults((prev) => ({
        ...prev,
        [idx]: {
          toolId: tool.id,
          ok: false,
          exitCode: 1,
          durationMs: 0,
          output: err instanceof Error ? err.message : 'Tool execution failed.',
          ranElevated: tool.requiresAdmin,
          executedAt: new Date().toISOString(),
        },
      }));
    } finally {
      setRunningStepIdx(null);
    }
  }

  function toggleCompletedStep(title: string) {
    setCompletedSteps((prev) =>
      prev.includes(title) ? prev.filter((item) => item !== title) : [...prev, title],
    );
  }

  async function openAudit() {
    setActiveTab('audit');
    if (!audit && diagnosis.auditId) {
      const rec = await getPlatformBridge().getAuditRecord(diagnosis.auditId);
      setAudit(rec);
    }
  }

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <div style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
            {new Date(diagnosis.createdAt).toLocaleString()} • {diagnosis.playbook.replace('_', ' ')}
            {diagnosis.collectedAsAdmin ? ' • Admin' : ''}
          </div>
          <div style={{ fontWeight: 600, marginTop: 2 }}>{diagnosis.question}</div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {diagnosis.groundingMode === 'deep_2pass' && (
            <span className="badge Safe">2-Pass AI Search</span>
          )}
          <span className={`badge ${diagnosis.confidence}`}>{diagnosis.confidence}</span>
        </div>
      </div>

      <p style={{ margin: '8px 0', fontSize: '0.98rem', lineHeight: 1.55 }}>
        {diagnosis.bottomLine}
      </p>

      {diagnosis.whyItHappened && (
        <p style={{ margin: '8px 0 14px', color: 'var(--muted)', fontSize: '0.88rem', lineHeight: 1.5 }}>
          {diagnosis.whyItHappened}
        </p>
      )}

      {diagnosis.missingProbe && (
        <div className="step-item" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ fontSize: '0.86rem' }}>
            <strong>Missing probe:</strong> {diagnosis.missingProbe.topic}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              className="btn"
              onClick={() => {
                const payload = [
                  `To: ${OFFICIAL_FEEDBACK_EMAIL}`,
                  `Subject: [WinSight][Probe-Request] ${diagnosis.missingProbe!.topic.slice(0, 80)}`,
                  '',
                  'Tag: #winsight #winsight-probe-request',
                  `Requested capability: ${diagnosis.missingProbe!.topic}`,
                ].join('\n');
                void navigator.clipboard.writeText(payload);
                setCopiedFeedback(true);
                setTimeout(() => setCopiedFeedback(false), 1800);
              }}
              title="Useful if you use Gmail/Outlook in a browser instead of a desktop email app"
            >
              {copiedFeedback ? <Check size={14} color="#34d399" /> : <Copy size={14} />}
              {copiedFeedback ? 'Copied Email Details' : 'Copy Email Details'}
            </button>
            <button
              className="btn btn-primary"
              onClick={() => void getPlatformBridge().openExternalUrl(diagnosis.missingProbe!.mailtoUrl)}
            >
              <Mail size={15} />
              Request This Check via Email
            </button>
          </div>
        </div>
      )}

      {diagnosis.nextSteps.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <div style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--muted)', textTransform: 'uppercase' }}>
            Recommended Next Steps (Read-Only Advice)
          </div>
          {diagnosis.nextSteps.map((step, idx) => {
            const isDone = completedSteps.includes(step.title);
            const linkedTool = step.recommendedToolId
              ? getWindowsToolById(step.recommendedToolId)
              : undefined;
            const isConfirming = confirmingStepIdx === idx;
            const isRunning = runningStepIdx === idx;
            const toolResult = stepToolResults[idx];
            return (
              <div
                key={idx}
                className="step-item"
                style={{ opacity: isDone ? 0.72 : 1 }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      cursor: onDiveDeeper ? 'pointer' : 'default',
                      textDecoration: isDone ? 'line-through' : 'none',
                    }}
                  >
                    {onDiveDeeper && (
                      <input
                        type="checkbox"
                        checked={isDone}
                        disabled={busy}
                        onChange={() => toggleCompletedStep(step.title)}
                        title="Mark this step as already tried before running a 2-pass follow-up"
                      />
                    )}
                    <strong>{step.title}</strong>
                  </label>
                  <span className={`badge ${step.risk.split(' ')[0]}`}>{step.risk}</span>
                </div>
                <p style={{ margin: '6px 0', fontSize: '0.86rem', lineHeight: 1.45 }}>
                  {step.instructions}
                </p>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, fontSize: '0.78rem', color: 'var(--muted)', flexWrap: 'wrap' }}>
                  <span>Risk note: {step.riskNote}</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    {linkedTool && (
                      <button
                        className="btn"
                        style={{ padding: '4px 10px', fontSize: '0.78rem' }}
                        disabled={busy || runningStepIdx !== null}
                        onClick={() => {
                          if (linkedTool.category === 'repair') {
                            setConfirmingStepIdx((prev) => (prev === idx ? null : idx));
                          } else {
                            void runStepTool(idx, step.title, linkedTool);
                          }
                        }}
                        title={`Command: ${linkedTool.commandPreview}`}
                      >
                        {isRunning ? (
                          <Loader2 size={12} className="spin" />
                        ) : linkedTool.category === 'builtin_ui' ? (
                          <ExternalLink size={12} />
                        ) : (
                          <Wrench size={12} />
                        )}
                        {isRunning ? 'Running...' : linkedTool.shortLabel}
                      </button>
                    )}
                    {step.sourceUrl && (
                      <button
                        className="link-btn"
                        onClick={() => void getPlatformBridge().openExternalUrl(step.sourceUrl!)}
                      >
                        {step.sourceLabel || 'Source'} <ExternalLink size={12} style={{ verticalAlign: 'middle' }} />
                      </button>
                    )}
                  </div>
                </div>
                {linkedTool && isConfirming && (
                  <div
                    style={{
                      marginTop: 8,
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid rgba(245, 158, 11, 0.45)',
                      background: 'rgba(245, 158, 11, 0.08)',
                      fontSize: '0.79rem',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#fbbf24', fontWeight: 600 }}>
                        <ShieldAlert size={13} />
                        <span>Preview: <code>{linkedTool.commandPreview}</code></span>
                      </div>
                      <div style={{ color: 'var(--text)', marginTop: 2 }}>{linkedTool.sideEffectNote}</div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button className="btn" style={{ padding: '4px 10px', fontSize: '0.77rem' }} onClick={() => setConfirmingStepIdx(null)}>
                        Cancel
                      </button>
                      <button
                        className="btn btn-primary"
                        style={{ padding: '4px 10px', fontSize: '0.77rem' }}
                        onClick={() => void runStepTool(idx, step.title, linkedTool)}
                      >
                        <Play size={12} />
                        Confirm &amp; Run
                      </button>
                    </div>
                  </div>
                )}
                {toolResult && (
                  <pre
                    className="pre-box"
                    style={{
                      marginTop: 8,
                      maxHeight: 120,
                      fontSize: '0.75rem',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                    }}
                  >
                    {toolResult.output}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      )}

      {!diagnosis.missingProbe && (
        <div style={{ marginTop: 14 }}>
          {onDiveDeeper &&
            (diagnosis.groundingMode !== 'deep_2pass' ||
              completedSteps.length > 0 ||
              followUpNote.trim().length > 0) && (
              <div
                style={{
                  marginBottom: 10,
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: '1px solid var(--border)',
                  background: 'rgba(15, 23, 42, 0.45)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>
                    {completedSteps.length > 0
                      ? `${completedSteps.length} step${completedSteps.length === 1 ? '' : 's'} marked done (won't be repeated)`
                      : 'Check off tried steps above or add what is still happening for a deeper 2-pass follow-up:'}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <input
                    className="input"
                    style={{ flex: '1 1 240px', padding: '8px 10px', fontSize: '0.85rem' }}
                    placeholder="Optional: what still happens after trying those steps?"
                    value={followUpNote}
                    disabled={busy}
                    onChange={(e) => setFollowUpNote(e.target.value)}
                  />
                  <button
                    className={
                      diagnosis.confidence !== 'Confirmed' ||
                      completedSteps.length > 0 ||
                      followUpNote.trim().length > 0
                        ? 'btn btn-primary'
                        : 'btn'
                    }
                    disabled={busy}
                    onClick={() =>
                      onDiveDeeper({
                        diagnosisId: diagnosis.id,
                        completedSteps: completedSteps.length > 0 ? completedSteps : undefined,
                        followUpNote: followUpNote.trim() || undefined,
                      })
                    }
                    title="Run a 2-pass neutral AI query plan and fresh web search using the already collected logs"
                  >
                    <Sparkles size={15} />
                    {diagnosis.groundingMode === 'deep_2pass'
                      ? 'Follow up with AI (2-pass)'
                      : 'Dive deeper with AI (2-pass search)'}
                  </button>
                </div>
              </div>
            )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <button
              className="btn"
              onClick={() => setShowReceipts((prev) => !prev)}
            >
              <ShieldCheck size={15} />
              {showReceipts ? 'Hide Receipts & Data Inspector' : 'Inspect Local Receipts & Sent Data'}
              {showReceipts ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>
          </div>

          {showReceipts && (
            <div>
              <div className="tabs">
                <button
                  className={`tab ${activeTab === 'local' ? 'active' : ''}`}
                  onClick={() => setActiveTab('local')}
                >
                  Local Evidence ({diagnosis.localReceipts.length})
                </button>
                <button
                  className={`tab ${activeTab === 'web' ? 'active' : ''}`}
                  onClick={() => setActiveTab('web')}
                >
                  Trusted Web Sources ({diagnosis.webSources.length})
                </button>
                <button
                  className={`tab ${activeTab === 'audit' ? 'active' : ''}`}
                  onClick={() => void openAudit()}
                >
                  Pre / Post-Scrub Audit
                </button>
              </div>

              {activeTab === 'local' && (
                <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {diagnosis.localReceipts.length === 0 ? (
                    <div style={{ color: 'var(--muted)', fontSize: '0.84rem' }}>
                      No matching error or warning events were returned in this window.
                    </div>
                  ) : (
                    diagnosis.localReceipts.map((r, idx) => (
                      <div key={idx} className="code-box" style={{ maxHeight: 110 }}>
                        [{r.timestamp}] {r.channel} {r.eventId ? `(Event ${r.eventId})` : ''}{'\n'}
                        {r.summary}
                      </div>
                    ))
                  )}
                </div>
              )}

              {activeTab === 'web' && (
                <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {diagnosis.webSources.length === 0 ? (
                    <div style={{ color: 'var(--muted)', fontSize: '0.84rem' }}>
                      Answered from local diagnostic evidence (no external citations attached).
                    </div>
                  ) : (
                    diagnosis.webSources.map((src, idx) => (
                      <div key={idx} className="step-item" style={{ marginTop: 0 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                          <button
                            className="link-btn"
                            onClick={() => void getPlatformBridge().openExternalUrl(src.url)}
                          >
                            {src.title}
                          </button>
                          <span className="badge Safe">{src.trustTier}</span>
                        </div>
                        {src.snippet && (
                          <div style={{ fontSize: '0.8rem', color: 'var(--muted)', marginTop: 4 }}>
                            {src.snippet}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}

              {activeTab === 'audit' && (
                <div style={{ marginTop: 10 }}>
                  {!audit ? (
                    <div style={{ color: 'var(--muted)', fontSize: '0.84rem' }}>
                      Audit log unavailable or cleared.
                    </div>
                  ) : (
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                        <div style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>
                          Redactions: {Object.entries(audit.redactionCounts).map(([k, v]) => `${k}: ${v}`).join(', ') || 'None needed'}
                        </div>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            className={`tab ${auditView === 'post' ? 'active' : ''}`}
                            onClick={() => setAuditView('post')}
                          >
                            Post-Scrub (Sent)
                          </button>
                          <button
                            className={`tab ${auditView === 'pre' ? 'active' : ''}`}
                            onClick={() => setAuditView('pre')}
                          >
                            Pre-Scrub (Local Raw)
                          </button>
                        </div>
                      </div>
                      <div className="code-box">
                        {auditView === 'post' ? audit.postScrubPayload : audit.preScrubPayload}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
