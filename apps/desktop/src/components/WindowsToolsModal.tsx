import { useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Loader2,
  Play,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import {
  WINDOWS_TOOLS_CATALOG,
  type WindowsToolCategory,
  type WindowsToolDefinition,
  type WindowsToolId,
  type WindowsToolRunResult,
} from '@winsight/shared';
import { getPlatformBridge } from '../bridge';

interface Props {
  onClose: () => void;
}

const CATEGORY_LABELS: Record<'all' | WindowsToolCategory, string> = {
  all: 'All Tools',
  verify: 'Read-Only Checks',
  builtin_ui: 'Windows Built-in UI',
  repair: 'Guided Fixes',
};

const AREA_LABELS: Record<WindowsToolDefinition['area'], string> = {
  system_files: 'System Files & Servicing',
  network: 'Network & Wi-Fi',
  windows_update: 'Windows Update',
  storage_memory: 'Storage & Memory',
  shell_store: 'Shell & Microsoft Store',
};

export function WindowsToolsModal({ onClose }: Props) {
  const [filter, setFilter] = useState<'all' | WindowsToolCategory>('all');
  const [runningId, setRunningId] = useState<WindowsToolId | null>(null);
  const [confirmingId, setConfirmingId] = useState<WindowsToolId | null>(null);
  const [lastResult, setLastResult] = useState<WindowsToolRunResult | null>(null);
  const [copiedOutput, setCopiedOutput] = useState(false);

  const visibleTools =
    filter === 'all'
      ? WINDOWS_TOOLS_CATALOG
      : WINDOWS_TOOLS_CATALOG.filter((tool) => tool.category === filter);

  async function executeTool(tool: WindowsToolDefinition) {
    setConfirmingId(null);
    setRunningId(tool.id);
    try {
      const result = await getPlatformBridge().runWindowsTool(tool.id);
      setLastResult(result);
    } catch (err) {
      setLastResult({
        toolId: tool.id,
        ok: false,
        exitCode: 1,
        durationMs: 0,
        output: err instanceof Error ? err.message : 'Failed to run Windows tool.',
        ranElevated: tool.requiresAdmin,
        executedAt: new Date().toISOString(),
      });
    } finally {
      setRunningId(null);
    }
  }

  function handleTrigger(tool: WindowsToolDefinition) {
    if (tool.category === 'repair') {
      setConfirmingId((prev) => (prev === tool.id ? null : tool.id));
      return;
    }
    void executeTool(tool);
  }

  async function copyLastOutput() {
    if (!lastResult) return;
    await navigator.clipboard.writeText(lastResult.output);
    setCopiedOutput(true);
    setTimeout(() => setCopiedOutput(false), 1800);
  }

  return (
    <div className="modal-backdrop">
      <div className="modal" style={{ maxWidth: 780 }}>
        <div className="card-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Wrench size={18} color="#60a5fa" />
            <h2 style={{ margin: 0, fontSize: '1.15rem' }}>Windows Built-in Tools &amp; Base Controls</h2>
          </div>
          <button className="btn" disabled={runningId !== null} onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <p style={{ margin: '0 0 12px', fontSize: '0.84rem', color: 'var(--muted)', lineHeight: 1.45 }}>
          Stock Windows repair utilities and official troubleshooting tools only — zero third-party cleaners.
          Mutating repairs always preview the exact command and side effects before running.
        </p>

        <div className="tag-filters" style={{ marginBottom: 12 }}>
          {(['all', 'verify', 'builtin_ui', 'repair'] as const).map((cat) => {
            const count =
              cat === 'all'
                ? WINDOWS_TOOLS_CATALOG.length
                : WINDOWS_TOOLS_CATALOG.filter((t) => t.category === cat).length;
            return (
              <button
                key={cat}
                className={`tag-pill ${filter === cat ? 'active' : ''}`}
                onClick={() => setFilter(cat)}
              >
                {CATEGORY_LABELS[cat]} ({count})
              </button>
            );
          })}
        </div>

        {lastResult && (
          <div
            className="step-item"
            style={{
              marginTop: 0,
              marginBottom: 14,
              borderColor: lastResult.cancelled
                ? 'rgba(245, 158, 11, 0.45)'
                : lastResult.ok
                  ? 'rgba(16, 185, 129, 0.45)'
                  : 'rgba(239, 68, 68, 0.45)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.85rem' }}>
                <Terminal size={14} color="#60a5fa" />
                <strong>
                  Last Run: {WINDOWS_TOOLS_CATALOG.find((t) => t.id === lastResult.toolId)?.title ?? lastResult.toolId}
                </strong>
                <span className={`badge ${lastResult.ok ? 'Safe' : lastResult.cancelled ? 'Needs' : 'Advanced'}`}>
                  {lastResult.cancelled
                    ? 'Cancelled'
                    : lastResult.ok
                      ? 'Succeeded'
                      : `Exit ${lastResult.exitCode ?? 1}`}
                </span>
                <span style={{ color: 'var(--muted)', fontSize: '0.78rem' }}>
                  {(lastResult.durationMs / 1000).toFixed(1)}s
                </span>
              </div>
              <button className="btn" style={{ padding: '4px 10px', fontSize: '0.78rem' }} onClick={() => void copyLastOutput()}>
                {copiedOutput ? <Check size={13} color="#34d399" /> : <Copy size={13} />}
                {copiedOutput ? 'Copied' : 'Copy Output'}
              </button>
            </div>
            <pre
              className="pre-box"
              style={{
                marginTop: 8,
                maxHeight: 160,
                fontSize: '0.76rem',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              }}
            >
              {lastResult.output}
            </pre>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {visibleTools.map((tool) => {
            const isRunning = runningId === tool.id;
            const isConfirming = confirmingId === tool.id;
            return (
              <div key={tool.id} className="step-item" style={{ marginTop: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: '0.92rem' }}>{tool.title}</strong>
                      <span className="badge" style={{ background: 'rgba(59, 130, 246, 0.14)', color: '#93c5fd', borderColor: 'rgba(59, 130, 246, 0.35)' }}>
                        {AREA_LABELS[tool.area]}
                      </span>
                      {tool.category === 'verify' && (
                        <span className="badge Safe">
                          <ShieldCheck size={11} style={{ verticalAlign: 'middle', marginRight: 3 }} />
                          Read-Only
                        </span>
                      )}
                      {tool.requiresAdmin && <span className="badge Needs">Admin (UAC)</span>}
                      {tool.requiresRestart && <span className="badge Advanced">Needs Restart</span>}
                    </div>
                    <p style={{ margin: '5px 0', fontSize: '0.83rem', color: 'var(--muted)', lineHeight: 1.4 }}>
                      {tool.description}
                    </p>
                    <div style={{ fontSize: '0.77rem', color: '#93c5fd' }}>
                      <code>{tool.commandPreview}</code>
                    </div>
                  </div>

                  <button
                    className={`btn ${tool.category === 'repair' ? '' : 'btn-primary'}`}
                    disabled={runningId !== null}
                    onClick={() => handleTrigger(tool)}
                    style={{ whiteSpace: 'nowrap' }}
                  >
                    {isRunning ? (
                      <Loader2 size={14} className="spin" />
                    ) : tool.category === 'builtin_ui' ? (
                      <ExternalLink size={14} />
                    ) : (
                      <Play size={14} />
                    )}
                    {isRunning
                      ? 'Running...'
                      : tool.category === 'repair'
                        ? isConfirming
                          ? 'Hide Preview'
                          : 'Preview & Run'
                        : tool.shortLabel}
                  </button>
                </div>

                {isConfirming && (
                  <div
                    style={{
                      marginTop: 10,
                      padding: '10px 12px',
                      borderRadius: 8,
                      border: '1px solid rgba(245, 158, 11, 0.45)',
                      background: 'rgba(245, 158, 11, 0.08)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 12,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ flex: 1, fontSize: '0.8rem', lineHeight: 1.45 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#fbbf24', fontWeight: 600 }}>
                        <ShieldAlert size={14} />
                        Confirm built-in repair before running
                      </div>
                      <div style={{ color: 'var(--text)', marginTop: 2 }}>{tool.sideEffectNote}</div>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button className="btn" onClick={() => setConfirmingId(null)}>
                        Cancel
                      </button>
                      <button className="btn btn-primary" onClick={() => void executeTool(tool)}>
                        <Play size={13} />
                        Confirm &amp; Run
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
