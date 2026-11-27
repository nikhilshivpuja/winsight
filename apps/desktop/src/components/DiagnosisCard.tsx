import { useState } from 'react';
import { ChevronDown, ChevronUp, ExternalLink, Mail, ShieldCheck, Sparkles } from 'lucide-react';
import type { AuditRecord, DiagnosisResponse } from '@winsight/shared';
import { getPlatformBridge } from '../bridge';

interface Props {
  diagnosis: DiagnosisResponse;
  busy?: boolean;
  onDiveDeeper?: (diagnosis: DiagnosisResponse) => void;
}

export function DiagnosisCard({ diagnosis, busy = false, onDiveDeeper }: Props) {
  const [showReceipts, setShowReceipts] = useState(false);
  const [activeTab, setActiveTab] = useState<'local' | 'web' | 'audit'>('local');
  const [audit, setAudit] = useState<AuditRecord | null>(null);
  const [auditView, setAuditView] = useState<'post' | 'pre'>('post');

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
        <div className="step-item" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <div style={{ fontSize: '0.86rem' }}>
            <strong>Missing probe:</strong> {diagnosis.missingProbe.topic}
          </div>
          <button
            className="btn btn-primary"
            onClick={() => void getPlatformBridge().openExternalUrl(diagnosis.missingProbe!.mailtoUrl)}
          >
            <Mail size={15} />
            Request This Check via Email
          </button>
        </div>
      )}

      {diagnosis.nextSteps.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <div style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--muted)', textTransform: 'uppercase' }}>
            Recommended Next Steps (Read-Only Advice)
          </div>
          {diagnosis.nextSteps.map((step, idx) => (
            <div key={idx} className="step-item">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <strong>{step.title}</strong>
                <span className={`badge ${step.risk.split(' ')[0]}`}>{step.risk}</span>
              </div>
              <p style={{ margin: '6px 0', fontSize: '0.86rem', lineHeight: 1.45 }}>
                {step.instructions}
              </p>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, fontSize: '0.78rem', color: 'var(--muted)' }}>
                <span>Risk note: {step.riskNote}</span>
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
          ))}
        </div>
      )}

      {!diagnosis.missingProbe && (
        <div style={{ marginTop: 14 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <button
              className="btn"
              onClick={() => setShowReceipts((prev) => !prev)}
            >
              <ShieldCheck size={15} />
              {showReceipts ? 'Hide Receipts & Data Inspector' : 'Inspect Local Receipts & Sent Data'}
              {showReceipts ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>

            {onDiveDeeper && diagnosis.groundingMode !== 'deep_2pass' && (
              <button
                className={diagnosis.confidence === 'Confirmed' ? 'btn' : 'btn btn-primary'}
                disabled={busy}
                onClick={() => onDiveDeeper(diagnosis)}
                title="Run a 2-pass neutral AI query plan and fresh web search using the already collected logs"
              >
                <Sparkles size={15} />
                Dive deeper with AI (2-pass search)
              </button>
            )}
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
