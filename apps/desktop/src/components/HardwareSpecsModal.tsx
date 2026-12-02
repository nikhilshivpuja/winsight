import { useEffect, useState } from 'react';
import { Check, Copy, Cpu, RefreshCw, X } from 'lucide-react';
import type { HardwareProfile } from '@winsight/shared';
import { getPlatformBridge } from '../bridge';

interface Props {
  onClose: () => void;
}

function formatSpecsAsText(hw: HardwareProfile): string {
  const lines: string[] = [];
  if (hw.manufacturer || hw.model) {
    lines.push(`System: ${[hw.manufacturer, hw.model].filter(Boolean).join(' ')}`);
  }
  if (hw.motherboardManufacturer || hw.motherboardModel) {
    lines.push(
      `Motherboard: ${[hw.motherboardManufacturer, hw.motherboardModel].filter(Boolean).join(' ')}`,
    );
  }
  if (hw.biosVersion) lines.push(`BIOS: ${hw.biosVersion}`);
  if (hw.osBuild) lines.push(`OS: ${hw.osBuild}`);
  if (hw.cpuName) {
    const cpuMeta = [
      hw.cpuCores ? `${hw.cpuCores} cores` : null,
      hw.cpuThreads ? `${hw.cpuThreads} threads` : null,
      hw.cpuMaxClockMhz ? `up to ${hw.cpuMaxClockMhz} MHz` : null,
    ]
      .filter(Boolean)
      .join(', ');
    lines.push(`CPU: ${hw.cpuName}${cpuMeta ? ` (${cpuMeta})` : ''}`);
  }
  if (hw.totalRamGb !== undefined) {
    const slotNote = hw.ramTotalSlots
      ? ` — ${hw.ramModules?.length ?? '?'}/${hw.ramTotalSlots} slots used`
      : '';
    lines.push(`Memory: ${hw.totalRamGb} GB${slotNote}`);
    for (const dimm of hw.ramModules ?? []) {
      lines.push(
        `  - ${dimm.slot || 'DIMM'}: ${dimm.capacityGb} GB${dimm.configuredSpeedMhz ? ` @ ${dimm.configuredSpeedMhz} MT/s` : ''}${dimm.manufacturer ? ` (${dimm.manufacturer})` : ''}`,
      );
    }
  }
  for (const gpu of hw.gpus ?? []) {
    const mode = hw.displayModes?.find((m) => m.name === gpu.name);
    const extras = [
      gpu.driverVersion ? `Driver ${gpu.driverVersion}` : null,
      mode?.resolution ? mode.resolution : null,
      mode?.refreshRateHz ? `${mode.refreshRateHz} Hz` : null,
    ]
      .filter(Boolean)
      .join(', ');
    lines.push(`GPU: ${gpu.name}${extras ? ` (${extras})` : ''}`);
  }
  if (hw.secureBootEnabled !== undefined || hw.tpmPresent !== undefined) {
    lines.push(
      `Security: Secure Boot ${hw.secureBootEnabled === true ? 'Enabled' : hw.secureBootEnabled === false ? 'Disabled' : 'Unknown'}, TPM ${hw.tpmPresent === true ? 'Present' : hw.tpmPresent === false ? 'Not detected' : 'Unknown'}`,
    );
  }
  return lines.join('\n');
}

export function HardwareSpecsModal({ onClose }: Props) {
  const [specs, setSpecs] = useState<HardwareProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function loadSpecs() {
    setLoading(true);
    setError(null);
    try {
      const data = await getPlatformBridge().getHardwareSpecs();
      setSpecs(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to inspect Windows hardware specs.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSpecs();
  }, []);

  async function handleCopy() {
    if (!specs) return;
    await navigator.clipboard.writeText(formatSpecsAsText(specs));
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="modal-backdrop">
      <div className="modal" style={{ maxWidth: 680 }}>
        <div className="card-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Cpu size={18} color="#60a5fa" />
            <h2 style={{ margin: 0, fontSize: '1.15rem' }}>Native Windows Hardware Specs</h2>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn" disabled={loading || !specs} onClick={() => void handleCopy()}>
              {copied ? <Check size={14} color="#34d399" /> : <Copy size={14} />}
              {copied ? 'Copied' : 'Copy Specs'}
            </button>
            <button className="btn" disabled={loading} onClick={() => void loadSpecs()}>
              <RefreshCw size={14} className={loading ? 'spin' : ''} />
              Refresh
            </button>
            <button className="btn" onClick={onClose} aria-label="Close">
              <X size={16} />
            </button>
          </div>
        </div>

        <p style={{ margin: '0 0 14px', fontSize: '0.84rem', color: 'var(--muted)' }}>
          Collected locally using native Windows WMI &amp; Registry queries — zero third-party hardware tools and zero AI usage.
        </p>

        {error && (
          <div className="step-item" style={{ borderColor: 'rgba(239, 68, 68, 0.5)', color: '#fca5a5' }}>
            {error}
          </div>
        )}

        {loading && !specs ? (
          <div className="step-item" style={{ color: 'var(--muted)' }}>
            Reading CPU, memory DIMMs, motherboard, GPU, and security state...
          </div>
        ) : specs ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="step-item" style={{ marginTop: 0 }}>
              <strong>System &amp; Motherboard</strong>
              <div style={{ fontSize: '0.85rem', color: 'var(--muted)', marginTop: 4, lineHeight: 1.5 }}>
                <div>
                  <strong style={{ color: 'var(--text)' }}>PC Model:</strong>{' '}
                  {[specs.manufacturer, specs.model].filter(Boolean).join(' ') || 'Unknown'}
                </div>
                {(specs.motherboardManufacturer || specs.motherboardModel) && (
                  <div>
                    <strong style={{ color: 'var(--text)' }}>Motherboard:</strong>{' '}
                    {[specs.motherboardManufacturer, specs.motherboardModel].filter(Boolean).join(' ')}
                  </div>
                )}
                {specs.biosVersion && (
                  <div>
                    <strong style={{ color: 'var(--text)' }}>BIOS:</strong> {specs.biosVersion}
                  </div>
                )}
                {specs.osBuild && (
                  <div>
                    <strong style={{ color: 'var(--text)' }}>OS:</strong> {specs.osBuild}
                  </div>
                )}
                <div>
                  <strong style={{ color: 'var(--text)' }}>Security:</strong>{' '}
                  Secure Boot {specs.secureBootEnabled === true ? 'Enabled' : specs.secureBootEnabled === false ? 'Disabled' : 'Unknown'} •{' '}
                  TPM {specs.tpmPresent === true ? 'Present' : specs.tpmPresent === false ? 'Not detected' : 'Unknown'}
                </div>
              </div>
            </div>

            <div className="step-item" style={{ marginTop: 0 }}>
              <strong>CPU &amp; Memory</strong>
              <div style={{ fontSize: '0.85rem', color: 'var(--muted)', marginTop: 4, lineHeight: 1.5 }}>
                <div>
                  <strong style={{ color: 'var(--text)' }}>Processor:</strong> {specs.cpuName || 'Unknown'}
                  {(specs.cpuCores || specs.cpuThreads || specs.cpuMaxClockMhz) && (
                    <span>
                      {' '}
                      (
                      {[
                        specs.cpuCores ? `${specs.cpuCores} cores` : null,
                        specs.cpuThreads ? `${specs.cpuThreads} threads` : null,
                        specs.cpuMaxClockMhz ? `${specs.cpuMaxClockMhz} MHz max` : null,
                      ]
                        .filter(Boolean)
                        .join(', ')}
                      )
                    </span>
                  )}
                </div>
                <div>
                  <strong style={{ color: 'var(--text)' }}>RAM:</strong>{' '}
                  {specs.totalRamGb !== undefined ? `${specs.totalRamGb} GB` : 'Unknown'}
                  {specs.ramTotalSlots ? ` (${specs.ramModules?.length ?? '?'}/${specs.ramTotalSlots} slots populated)` : ''}
                </div>
                {specs.ramModules && specs.ramModules.length > 0 && (
                  <div style={{ marginTop: 4 }}>
                    {specs.ramModules.map((dimm, idx) => (
                      <div key={idx} style={{ fontSize: '0.81rem' }}>
                        • {dimm.slot || `Slot ${idx + 1}`}: {dimm.capacityGb} GB
                        {dimm.configuredSpeedMhz ? ` @ ${dimm.configuredSpeedMhz} MT/s` : ''}
                        {dimm.manufacturer ? ` (${dimm.manufacturer})` : ''}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="step-item" style={{ marginTop: 0 }}>
              <strong>Graphics &amp; Displays</strong>
              <div style={{ fontSize: '0.85rem', color: 'var(--muted)', marginTop: 4, lineHeight: 1.5 }}>
                {(specs.gpus ?? []).map((gpu, idx) => {
                  const mode = specs.displayModes?.find((m) => m.name === gpu.name);
                  return (
                    <div key={idx}>
                      • <strong style={{ color: 'var(--text)' }}>{gpu.name}</strong>
                      {gpu.driverVersion ? ` • Driver ${gpu.driverVersion}` : ''}
                      {mode?.resolution ? ` • ${mode.resolution}` : ''}
                      {mode?.refreshRateHz ? ` @ ${mode.refreshRateHz} Hz` : ''}
                    </div>
                  );
                })}
                {specs.monitors && specs.monitors.length > 0 && (
                  <div style={{ marginTop: 4, fontSize: '0.81rem' }}>
                    Displays/Controllers: {specs.monitors.map((m) => m.name).join(', ')}
                  </div>
                )}
              </div>
            </div>

            {(specs.networkAdapters?.length || specs.bluetoothAndAudio?.length || specs.storageControllers?.length) && (
              <div className="step-item" style={{ marginTop: 0 }}>
                <strong>Controllers &amp; Connectivity</strong>
                <div style={{ fontSize: '0.81rem', color: 'var(--muted)', marginTop: 4, lineHeight: 1.5 }}>
                  {specs.storageControllers && specs.storageControllers.length > 0 && (
                    <div>
                      <strong style={{ color: 'var(--text)' }}>Storage:</strong>{' '}
                      {specs.storageControllers.map((d) => d.name).join(', ')}
                    </div>
                  )}
                  {specs.networkAdapters && specs.networkAdapters.length > 0 && (
                    <div>
                      <strong style={{ color: 'var(--text)' }}>Network:</strong>{' '}
                      {specs.networkAdapters.map((d) => d.name).join(', ')}
                    </div>
                  )}
                  {specs.bluetoothAndAudio && specs.bluetoothAndAudio.length > 0 && (
                    <div>
                      <strong style={{ color: 'var(--text)' }}>Audio/Bluetooth:</strong>{' '}
                      {specs.bluetoothAndAudio.map((d) => d.name).join(', ')}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
