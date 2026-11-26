import { AlertTriangle, BellOff, Sparkles } from 'lucide-react';
import type { EarlyWarning } from '@winsight/shared';

interface Props {
  warnings: EarlyWarning[];
  busy: boolean;
  onInvestigate: (warning: EarlyWarning) => void;
  onDismiss: (warningId: string) => void;
}

function mapSeverityClass(severity: EarlyWarning['severity']): string {
  if (severity === 'critical' || severity === 'high') return 'Inconclusive';
  return 'Likely';
}

export function EarlyWarningsPanel({ warnings, busy, onInvestigate, onDismiss }: Props) {
  if (warnings.length === 0) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {warnings.map((w) => (
        <div
          key={w.id}
          className="card"
          style={{
            borderColor:
              w.severity === 'critical' || w.severity === 'high'
                ? 'rgba(239, 68, 68, 0.5)'
                : 'rgba(245, 158, 11, 0.45)',
          }}
        >
          <div className="card-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
              <AlertTriangle
                size={18}
                color={w.severity === 'medium' ? '#fbbf24' : '#f87171'}
              />
              <span>Early Warning: {w.title}</span>
            </div>
            <span className={`badge ${mapSeverityClass(w.severity)}`}>
              {w.severity.toUpperCase()}
            </span>
          </div>

          <p style={{ margin: '0 0 6px', fontSize: '0.9rem', lineHeight: 1.45 }}>{w.summary}</p>
          <p style={{ margin: '0 0 10px', fontSize: '0.82rem', color: 'var(--muted)' }}>
            <strong>Possible future risk:</strong> {w.predictedRisk} •{' '}
            <strong>Suggested action:</strong> {w.recommendedAction}
          </p>

          {w.evidenceSummary.length > 0 && (
            <div className="code-box" style={{ maxHeight: 90, marginBottom: 10 }}>
              {w.evidenceSummary.join('\n')}
            </div>
          )}

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={() => onInvestigate(w)}
            >
              <Sparkles size={14} />
              Investigate with AI
            </button>
            <button
              className="btn"
              disabled={busy}
              onClick={() => onDismiss(w.id)}
            >
              <BellOff size={14} />
              Snooze 24h
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
