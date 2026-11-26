import { ShieldAlert } from 'lucide-react';
import type { TriageDecision } from '@winsight/shared';

interface Props {
  question: string;
  triage: TriageDecision;
  busy: boolean;
  onAllowElevation: () => void;
  onBasicOnly: () => void;
  onCancel: () => void;
}

export function PermissionCard({
  question,
  triage,
  busy,
  onAllowElevation,
  onBasicOnly,
  onCancel,
}: Props) {
  return (
    <div className="card" style={{ borderColor: 'rgba(245, 158, 11, 0.45)' }}>
      <div className="card-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
          <ShieldAlert size={18} color="#fbbf24" />
          <span>Administrator Permission Needed Before Running Full Check</span>
        </div>
        <span className="badge Likely">Ask Before</span>
      </div>

      <p style={{ margin: '0 0 10px', color: 'var(--muted)', fontSize: '0.9rem' }}>
        To fully answer <strong>&ldquo;{question}&rdquo;</strong> ({triage.summary}), WinSight
        needs elevated read-only access for:
      </p>

      <ul style={{ margin: '0 0 14px', paddingLeft: 20, fontSize: '0.88rem' }}>
        {triage.adminProbes.map((probe) => (
          <li key={probe.probeId} style={{ marginBottom: 6 }}>
            <strong>{probe.title}:</strong> {probe.reason}
          </li>
        ))}
      </ul>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <button
          className="btn btn-primary"
          disabled={busy}
          onClick={onAllowElevation}
        >
          Allow &amp; Run Full Diagnosis
        </button>
        <button className="btn" disabled={busy} onClick={onBasicOnly}>
          Run Basic Checks Only
        </button>
        <button className="btn" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
