export type WindowsToolCategory = 'verify' | 'builtin_ui' | 'repair';

export type WindowsToolArea =
  | 'system_files'
  | 'network'
  | 'windows_update'
  | 'storage_memory'
  | 'shell_store';

export type WindowsToolId =
  | 'sfc_verify'
  | 'dism_scanhealth'
  | 'chkdsk_scan'
  | 'open_troubleshooters'
  | 'open_windows_update'
  | 'open_recovery'
  | 'open_reliability_monitor'
  | 'open_memory_diag'
  | 'run_wsreset'
  | 'flush_dns'
  | 'renew_ip'
  | 'reset_network_stack'
  | 'dism_restore_health'
  | 'sfc_scannow'
  | 'reset_wu_cache'
  | 'restart_explorer'
  | 'wlan_report';

export interface WindowsToolDefinition {
  id: WindowsToolId;
  title: string;
  shortLabel: string;
  category: WindowsToolCategory;
  area: WindowsToolArea;
  description: string;
  commandPreview: string;
  requiresAdmin: boolean;
  requiresRestart: boolean;
  sideEffectNote: string;
  timeoutMs: number;
}

export interface WindowsToolRunResult {
  toolId: WindowsToolId;
  ok: boolean;
  cancelled?: boolean;
  exitCode: number | null;
  durationMs: number;
  output: string;
  ranElevated: boolean;
  executedAt: string;
}

export const WINDOWS_TOOLS_CATALOG: readonly WindowsToolDefinition[] = [
  // --- Read-Only Checks ---
  {
    id: 'sfc_verify',
    title: 'Verify Windows System Files (Read-Only)',
    shortLabel: 'Run sfc /verifyonly',
    category: 'verify',
    area: 'system_files',
    description:
      'Scans all protected Windows system files and reports any integrity violations without altering files.',
    commandPreview: 'sfc.exe /verifyonly',
    requiresAdmin: true,
    requiresRestart: false,
    sideEffectNote: 'Read-only scan; takes 2–5 minutes and makes no file modifications.',
    timeoutMs: 600_000,
  },
  {
    id: 'dism_scanhealth',
    title: 'Scan Windows Component Store (Read-Only)',
    shortLabel: 'Run DISM /ScanHealth',
    category: 'verify',
    area: 'system_files',
    description:
      'Checks the Windows servicing image and component store for corruption without modifying anything.',
    commandPreview: 'DISM.exe /Online /Cleanup-Image /ScanHealth',
    requiresAdmin: true,
    requiresRestart: false,
    sideEffectNote: 'Read-only component store check; takes 2–5 minutes.',
    timeoutMs: 600_000,
  },
  {
    id: 'chkdsk_scan',
    title: 'Online Drive Health Scan (chkdsk /scan)',
    shortLabel: 'Run chkdsk /scan',
    category: 'verify',
    area: 'storage_memory',
    description:
      'Performs an online NTFS scan of your Windows system drive without scheduling an offline reboot lock.',
    commandPreview: 'chkdsk.exe %SystemDrive% /scan',
    requiresAdmin: true,
    requiresRestart: false,
    sideEffectNote: 'Online NTFS scan; safe for SSDs and avoids hours-long boot-time /r locks.',
    timeoutMs: 300_000,
  },
  {
    id: 'wlan_report',
    title: 'Generate Windows Wi-Fi Drop & Roaming Report',
    shortLabel: 'Generate WLAN Report',
    category: 'verify',
    area: 'network',
    description:
      'Builds Windows’ official 3-day Wi-Fi diagnostic report (disconnect causes, roaming, sleep/wake) and opens it.',
    commandPreview: 'netsh.exe wlan show wlanreport',
    requiresAdmin: true,
    requiresRestart: false,
    sideEffectNote: 'Read-only report written to %ProgramData%\\Microsoft\\Windows\\WlanReport\\wlan-report-latest.html.',
    timeoutMs: 90_000,
  },

  // --- Windows Built-in Fixing Tools & UIs ---
  {
    id: 'open_troubleshooters',
    title: 'Windows Built-in Troubleshooters',
    shortLabel: 'Open Troubleshooters',
    category: 'builtin_ui',
    area: 'system_files',
    description:
      'Opens Windows Settings → System → Troubleshoot for official Network, Audio, Bluetooth, Update, and Printer wizards.',
    commandPreview: 'ms-settings:troubleshoot',
    requiresAdmin: false,
    requiresRestart: false,
    sideEffectNote: 'Opens native Windows Settings.',
    timeoutMs: 15_000,
  },
  {
    id: 'open_windows_update',
    title: 'Windows Update & Optional Driver Updates',
    shortLabel: 'Open Windows Update',
    category: 'builtin_ui',
    area: 'windows_update',
    description:
      'Opens Windows Update to install pending cumulative updates, servicing fixes, or OEM driver packages.',
    commandPreview: 'ms-settings:windowsupdate',
    requiresAdmin: false,
    requiresRestart: false,
    sideEffectNote: 'Opens native Windows Settings.',
    timeoutMs: 15_000,
  },
  {
    id: 'open_recovery',
    title: 'Windows Recovery & Repair Tools',
    shortLabel: 'Open Recovery Settings',
    category: 'builtin_ui',
    area: 'system_files',
    description:
      'Opens Windows Settings → Recovery (Fix problems using Windows Update, Go back, Advanced startup).',
    commandPreview: 'ms-settings:recovery',
    requiresAdmin: false,
    requiresRestart: false,
    sideEffectNote: 'Opens native Windows Settings.',
    timeoutMs: 15_000,
  },
  {
    id: 'open_reliability_monitor',
    title: 'Windows Reliability Monitor',
    shortLabel: 'Open Reliability Monitor',
    category: 'builtin_ui',
    area: 'system_files',
    description:
      'Opens Windows’ built-in daily stability timeline showing app crashes, hardware faults, and update installs.',
    commandPreview: 'perfmon.exe /rel',
    requiresAdmin: false,
    requiresRestart: false,
    sideEffectNote: 'Launches built-in Windows Reliability Monitor UI.',
    timeoutMs: 15_000,
  },
  {
    id: 'open_memory_diag',
    title: 'Windows Memory Diagnostic',
    shortLabel: 'Open Memory Diagnostic',
    category: 'builtin_ui',
    area: 'storage_memory',
    description:
      'Opens Microsoft’s RAM test prompt so you can choose whether to restart and test physical memory.',
    commandPreview: 'mdsched.exe',
    requiresAdmin: false,
    requiresRestart: false,
    sideEffectNote: 'Opens Windows prompt; does not reboot unless you choose "Restart now".',
    timeoutMs: 15_000,
  },
  {
    id: 'run_wsreset',
    title: 'Reset Microsoft Store Cache',
    shortLabel: 'Run wsreset.exe',
    category: 'builtin_ui',
    area: 'shell_store',
    description:
      'Clears the Microsoft Store cache and re-launches the Store cleanly when downloads or updates hang.',
    commandPreview: 'wsreset.exe',
    requiresAdmin: false,
    requiresRestart: false,
    sideEffectNote: 'Clears Microsoft Store app cache without signing you out.',
    timeoutMs: 30_000,
  },

  // --- Guided Opt-In Repairs ---
  {
    id: 'flush_dns',
    title: 'Flush DNS Resolver Cache',
    shortLabel: 'Run ipconfig /flushdns',
    category: 'repair',
    area: 'network',
    description:
      'Clears stale cached DNS lookups so broken domains or sites after VPN/router switches resolve cleanly.',
    commandPreview: 'ipconfig.exe /flushdns',
    requiresAdmin: false,
    requiresRestart: false,
    sideEffectNote: 'Clears local DNS cache only; zero connection drop.',
    timeoutMs: 30_000,
  },
  {
    id: 'renew_ip',
    title: 'Release & Renew IP Address (DHCP)',
    shortLabel: 'Run ipconfig /release & /renew',
    category: 'repair',
    area: 'network',
    description:
      'Drops your stale DHCP lease and requests a fresh local IP and gateway configuration from your router.',
    commandPreview: 'ipconfig.exe /release && ipconfig.exe /renew',
    requiresAdmin: false,
    requiresRestart: false,
    sideEffectNote: 'Briefly disconnects Wi-Fi/Ethernet/VPN for ~3–10 seconds while renewing.',
    timeoutMs: 60_000,
  },
  {
    id: 'reset_network_stack',
    title: 'Reset Winsock & TCP/IP Stack',
    shortLabel: 'Run netsh winsock & ip reset',
    category: 'repair',
    area: 'network',
    description:
      'Restores Windows Sockets catalog and TCP/IP configuration to clean defaults after stubborn network breakage.',
    commandPreview: 'netsh.exe winsock reset && netsh.exe int ip reset',
    requiresAdmin: true,
    requiresRestart: true,
    sideEffectNote: 'Resets Winsock LSPs & TCP/IP stack (custom static IPs may reset); reboot required.',
    timeoutMs: 60_000,
  },
  {
    id: 'dism_restore_health',
    title: 'Repair Windows Component Store (DISM)',
    shortLabel: 'Run DISM /RestoreHealth',
    category: 'repair',
    area: 'system_files',
    description:
      'Repairs damaged Windows servicing files using Windows Update so sfc /scannow has a healthy source image.',
    commandPreview: 'DISM.exe /Online /Cleanup-Image /RestoreHealth',
    requiresAdmin: true,
    requiresRestart: false,
    sideEffectNote: 'Modifies Windows servicing store using clean Windows Update payloads; takes 5–15 minutes.',
    timeoutMs: 900_000,
  },
  {
    id: 'sfc_scannow',
    title: 'Repair Protected System Files (SFC)',
    shortLabel: 'Run sfc /scannow',
    category: 'repair',
    area: 'system_files',
    description:
      'Scans all protected OS DLLs/system files and replaces corrupted files from the local component store.',
    commandPreview: 'sfc.exe /scannow',
    requiresAdmin: true,
    requiresRestart: false,
    sideEffectNote: 'Replaces damaged protected system files; takes 3–8 minutes (run DISM /RestoreHealth first if corrupted).',
    timeoutMs: 600_000,
  },
  {
    id: 'reset_wu_cache',
    title: 'Reset Stuck Windows Update Cache',
    shortLabel: 'Reset Windows Update Folders',
    category: 'repair',
    area: 'windows_update',
    description:
      'Stops wuauserv/bits/cryptsvc, renames SoftwareDistribution & catroot2 to .old backups, and restarts update services.',
    commandPreview:
      'net stop wuauserv / bits / cryptsvc && rename SoftwareDistribution & catroot2 to .old && net start',
    requiresAdmin: true,
    requiresRestart: false,
    sideEffectNote: 'Clears pending download cache and Windows Update UI history list (keeps .old backups).',
    timeoutMs: 120_000,
  },
  {
    id: 'restart_explorer',
    title: 'Restart File Explorer & Taskbar Shell',
    shortLabel: 'Restart explorer.exe',
    category: 'repair',
    area: 'shell_store',
    description:
      'Cleanly restarts explorer.exe to unfreeze the taskbar, Start menu, system tray, or desktop icons without rebooting.',
    commandPreview: 'taskkill.exe /f /im explorer.exe && start explorer.exe',
    requiresAdmin: false,
    requiresRestart: false,
    sideEffectNote: 'Closes open File Explorer folder windows; taskbar and desktop icons flicker for ~2 seconds.',
    timeoutMs: 20_000,
  },
] as const;

const TOOL_MAP = new Map<string, WindowsToolDefinition>(
  WINDOWS_TOOLS_CATALOG.map((tool) => [tool.id, tool]),
);

export function isValidWindowsToolId(id: unknown): id is WindowsToolId {
  return typeof id === 'string' && TOOL_MAP.has(id);
}

export function getWindowsToolById(id: string): WindowsToolDefinition | undefined {
  return TOOL_MAP.get(id);
}
