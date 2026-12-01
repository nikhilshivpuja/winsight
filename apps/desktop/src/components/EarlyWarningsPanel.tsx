import { AlertTriangle, Ban, BellOff, Clock, RotateCcw, Sparkles } from 'lucide-react';
import type { DismissAlertMode, EarlyWarning } from '@winsight/shared';

interface Props {
  warnings: EarlyWarning[];
  busy: boolean;
  onInvestigate: (warning: EarlyWarning) => void;
  onDismiss: (warningId: string, mode: DismissAlertMode) => void;
  showAllStatuses?: boolean;
}

function mapSeverityClass(severity: EarlyWarning['severity']): string {
  if (severity === 'critical' || severity === 'high') return 'Inconclusive';
  return 'Likely';
}

function getStatusBadge(warning: EarlyWarning): { label: string; className: string } {
  if (warning.status === 'snoozed') {
    return { label: 'Snoozed 24h', className: 'Likely' };
  }
  if (warning.status === 'ignored') {
    return { label: 'Ignored', className: 'badge-muted' };
  }
  return { label: 'Active', className: 'Safe' };
}

export function EarlyWarningsPanel({
  warnings,
  busy,
  onInvestigate,
  onDismiss,
  showAllStatuses = false,
}: Props) {
  const visible = showAllStatuses
    ? warnings
    : warnings.filter((w) => w.status === 'active');

  if (visible.length === 0) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {visible.map((w) => {
        const count = w.occurrenceCount ?? Math.max(1, w.occurrenceTimestamps?.length ?? 1);
        const timestamps =
          w.occurrenceTimestamps && w.occurrenceTimestamps.length > 0
            ? [...w.occurrenceTimestamps].reverse()
            : [w.lastSeenAt];
        const statusMeta = getStatusBadge(w);

        return (
          <div
            key={w.id}
            className="card"
            style={{
              borderColor:
                w.status === 'ignored'
                  ? 'var(--border)'
                  : w.severity === 'critical' || w.severity === 'high'
                    ? 'rgba(239, 68, 68, 0.5)'
                    : 'rgba(245, 158, 11, 0.45)',
              opacity: w.status === 'ignored' ? 0.8 : 1,
            }}
          >
            <div className="card-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                <AlertTriangle
                  size={18}
                  color={
                    w.status === 'ignored'
                      ? '#94a3b8'
                      : w.severity === 'medium'
                        ? '#fbbf24'
                        : '#f87171'
                  }
                />
                <span>Early Warning: {w.title}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span className="badge">{count}x detected</span>
                <span className={`badge ${statusMeta.className}`}>{statusMeta.label}</span>
                <span className={`badge ${mapSeverityClass(w.severity)}`}>
                  {w.severity.toUpperCase()}
                </span>
              </div>
            </div>

            <p style={{ margin: '0 0 6px', fontSize: '0.9rem', lineHeight: 1.45 }}>{w.summary}</p>
            <p style={{ margin: '0 0 8px', fontSize: '0.82rem', color: 'var(--muted)' }}>
              <strong>Possible future risk:</strong> {w.predictedRisk} •{' '}
              <strong>Suggested action:</strong> {w.recommendedAction}
            </p>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8, fontSize: '0.78rem', color: 'var(--muted)' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Clock size={13} /> First seen: {new Date(w.firstSeenAt).toLocaleString()}
              </span>
              <span>• Latest: {new Date(w.lastSeenAt).toLocaleString()}</span>
              {w.status === 'snoozed' && w.dismissedUntil && (
                <span>• Snoozed until {new Date(w.dismissedUntil).toLocaleString()}</span>
              )}
            </div>

            {showAllStatuses && timestamps.length > 0 && (
              <div style={{ marginBottom: 10 }}>
                <div style={{ fontSize: '0.76rem', fontWeight: 600, color: 'var(--muted)', marginBottom: 4 }}>
                  Repeat Occurrence Log ({timestamps.length} recorded)
                </div>
                <div className="code-box" style={{ maxHeight: 110 }}>
                  {timestamps
                    .map((ts, idx) => `#${timestamps.length - idx}  ${new Date(ts).toLocaleString()} (${ts})`)
                    .join('\n')}
                </div>
              </div>
            )}

            {w.evidenceSummary.length > 0 && (
              <div className="code-box" style={{ maxHeight: 90, marginBottom: 10 }}>
                {w.evidenceSummary.join('\n')}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                className="btn btn-primary"
                disabled={busy}
                onClick={() => onInvestigate(w)}
              >
                <Sparkles size={14} />
                Investigate with AI
              </button>
              {w.status !== 'snoozed' && (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => onDismiss(w.id, 'snooze_24h')}
                  title="Mute alerts for 24h while keeping repeat counts and timestamps logged"
                >
                  <BellOff size={14} />
                  Ignore 24h (Count Repeats)
                </button>
              )}
              {w.status !== 'ignored' ? (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => onDismiss(w.id, 'ignore_forever')}
                >
                  <Ban size={14} />
                  Ignore Forever
                </button>
              ) : (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => onDismiss(w.id, 'reactivate')}
                >
                  <RotateCcw size={14} />
                  Un-ignore
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
