export type PlaybookId =
  | 'unexpected_restart'
  | 'sleep_battery'
  | 'live_sluggishness'
  | 'app_device_crash'
  | 'storage_usb'
  | 'gaming_performance'
  | 'hardware_info'
  | 'missing_probe';

export type ProbeId =
  | 'restart_events'
  | 'reliability_records'
  | 'windows_update_history'
  | 'minidump_metadata'
  | 'sleep_battery_report'
  | 'wake_timers'
  | 'live_performance'
  | 'boot_performance'
  | 'app_device_crashes'
  | 'predictive_health'
  | 'storage_usb_health'
  | 'gaming_diagnostics'
  | 'hardware_inventory';

export type EventLevel = 'critical' | 'error' | 'warning' | 'info';

export type ProbeStatus =
  | 'ok'
  | 'partial'
  | 'access_denied'
  | 'unsupported'
  | 'error';

export interface CollectorRequest {
  probes: ProbeId[];
  windowHours: number;
  targetTimeIso?: string;
}

export interface DiagnosticEvent {
  id: string;
  timestamp: string;
  source: string;
  channel: string;
  eventId?: number;
  level: EventLevel;
  message: string;
  metadata?: Record<string, unknown>;
}

export interface ProbeResult {
  probeId: ProbeId;
  status: ProbeStatus;
  requiresAdmin: boolean;
  collectedAsAdmin: boolean;
  durationMs: number;
  summary: Record<string, unknown>;
  events: DiagnosticEvent[];
  warnings?: string[];
}

export interface MachineContext {
  username?: string;
  hostname?: string;
  userSid?: string;
  wifiSsid?: string;
  localIps?: string[];
  macAddresses?: string[];
}

export interface HardwareDeviceInfo {
  name: string;
  deviceClass?: string;
  driverVersion?: string;
  pnpDeviceId?: string;
}

export interface RamModuleInfo {
  slot?: string;
  capacityGb: number;
  configuredSpeedMhz?: number;
  manufacturer?: string;
  partNumber?: string;
}

export interface DisplayModeInfo {
  name: string;
  resolution?: string;
  refreshRateHz?: number;
  vramGb?: number;
}

export interface HardwareProfile {
  manufacturer?: string;
  model?: string;
  motherboardManufacturer?: string;
  motherboardModel?: string;
  biosVersion?: string;
  osBuild?: string;
  cpuName?: string;
  cpuCores?: number;
  cpuThreads?: number;
  cpuMaxClockMhz?: number;
  totalRamGb?: number;
  ramTotalSlots?: number;
  ramModules?: RamModuleInfo[];
  displayModes?: DisplayModeInfo[];
  secureBootEnabled?: boolean;
  tpmPresent?: boolean;
  gpus?: HardwareDeviceInfo[];
  networkAdapters?: HardwareDeviceInfo[];
  bluetoothAndAudio?: HardwareDeviceInfo[];
  storageControllers?: HardwareDeviceInfo[];
  usbDevices?: HardwareDeviceInfo[];
  monitors?: HardwareDeviceInfo[];
  inputDevices?: HardwareDeviceInfo[];
  cameraAndBiometrics?: HardwareDeviceInfo[];
  npuAndChipset?: HardwareDeviceInfo[];
  cardReadersAndPrinters?: HardwareDeviceInfo[];
  thermalZonesC?: number[];
}

export interface CollectorResponse {
  schemaVersion: '1.0';
  os: 'windows' | 'linux' | 'macos';
  osVersion: string;
  machineContext: MachineContext;
  hardwareProfile?: HardwareProfile;
  collectedAt: string;
  elevated: boolean;
  results: ProbeResult[];
}

export interface ProcessMetric {
  name: string;
  pid: number;
  cpuPercent: number;
  memoryMb: number;
  diskBytesPerSec?: number;
}

export interface FlightRecorderSnapshot {
  capturedAt: string;
  cpuPercent: number;
  memoryUsedPercent: number;
  diskActivePercent: number;
  gpuPercent?: number;
  onBattery: boolean;
  batteryPercent?: number;
  powerPlan?: string;
  thermalThrottling?: boolean;
  topProcesses: ProcessMetric[];
}

export interface ProbeDefinition {
  id: ProbeId;
  title: string;
  requiresAdmin: boolean;
  adminReason: string;
}

export const PROBE_CATALOG: Record<ProbeId, ProbeDefinition> = {
  restart_events: {
    id: 'restart_events',
    title: 'System Reboot & Shutdown Events',
    requiresAdmin: false,
    adminReason: 'Standard System log access is sufficient.',
  },
  reliability_records: {
    id: 'reliability_records',
    title: 'Windows Reliability Monitor History',
    requiresAdmin: false,
    adminReason: 'Readable via standard WMI query.',
  },
  windows_update_history: {
    id: 'windows_update_history',
    title: 'Windows Update & Reboot Triggers',
    requiresAdmin: false,
    adminReason: 'Update history is readable without elevation.',
  },
  minidump_metadata: {
    id: 'minidump_metadata',
    title: 'Crash Minidump Inspection',
    requiresAdmin: true,
    adminReason:
      'Reading protected crash dump headers in C:\\Windows\\Minidump requires Administrator access.',
  },
  sleep_battery_report: {
    id: 'sleep_battery_report',
    title: 'Sleep Study & Battery Health Report',
    requiresAdmin: true,
    adminReason:
      'Generating Windows Sleep Study (powercfg /sleepstudy) requires Administrator access.',
  },
  wake_timers: {
    id: 'wake_timers',
    title: 'Sleep Wake Timers & Sources',
    requiresAdmin: false,
    adminReason: 'Power-Troubleshooter logs and wake sources are readable normally.',
  },
  live_performance: {
    id: 'live_performance',
    title: 'Live CPU, Memory, Disk & Thermal Snapshot',
    requiresAdmin: false,
    adminReason: 'Live process and resource usage is readable normally.',
  },
  boot_performance: {
    id: 'boot_performance',
    title: 'Boot & Startup Degradation Logs',
    requiresAdmin: false,
    adminReason: 'Diagnostics-Performance channel is readable normally.',
  },
  app_device_crashes: {
    id: 'app_device_crashes',
    title: 'Application, GPU & Driver Crash Logs',
    requiresAdmin: false,
    adminReason: 'Application and PnP driver events are readable normally.',
  },
  predictive_health: {
    id: 'predictive_health',
    title: 'Predictive Hardware, Storage & Driver Health Scan',
    requiresAdmin: false,
    adminReason: 'Scans WHEA, disk/NVMe, GPU TDR, thermal, and SMART indicators.',
  },
  storage_usb_health: {
    id: 'storage_usb_health',
    title: 'Storage Drive, NVMe SMART & USB Disconnect Diagnostics',
    requiresAdmin: false,
    adminReason:
      'Reads disk/Ntfs/USB/Kernel-PnP logs, USB Selective Suspend, PCIe ASPM, and Storage WMI counters.',
  },
  gaming_diagnostics: {
    id: 'gaming_diagnostics',
    title: 'Gaming, DirectX/GPU TDR & Anti-Cheat Diagnostics',
    requiresAdmin: false,
    adminReason:
      'Reads DirectX/Vulkan/game crashes, Display 4101 TDRs, anti-cheat service errors, HAGS/Game Mode settings, and recent crash metadata.',
  },
  hardware_inventory: {
    id: 'hardware_inventory',
    title: 'Hardware Specifications & System Inventory',
    requiresAdmin: false,
    adminReason:
      'Reads motherboard, CPU cores/clock, RAM DIMM slots/speed, GPUs, monitors, Secure Boot/TPM, and storage drive specs via native Windows WMI/Registry.',
  },
};
