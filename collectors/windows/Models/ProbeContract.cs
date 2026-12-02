using System.Text.Json.Serialization;

namespace WinSight.Collector.Models;

public sealed record DiagnosticEvent
{
    public required string Id { get; init; }
    public required string Timestamp { get; init; }
    public required string Source { get; init; }
    public required string Channel { get; init; }
    public int? EventId { get; init; }
    public required string Level { get; init; } // critical | error | warning | info
    public required string Message { get; init; }
    public Dictionary<string, object?>? Metadata { get; init; }
}

public sealed record ProbeResult
{
    public required string ProbeId { get; init; }
    public required string Status { get; init; } // ok | partial | access_denied | unsupported | error
    public required bool RequiresAdmin { get; init; }
    public required bool CollectedAsAdmin { get; init; }
    public required long DurationMs { get; init; }
    public required Dictionary<string, object?> Summary { get; init; }
    public required List<DiagnosticEvent> Events { get; init; }
    public List<string>? Warnings { get; init; }
}

public sealed record MachineContext
{
    public string? Username { get; init; }
    public string? Hostname { get; init; }
    public string? UserSid { get; init; }
    public string? WifiSsid { get; init; }
    public List<string>? LocalIps { get; init; }
    public List<string>? MacAddresses { get; init; }
}

public sealed record HardwareDeviceInfo
{
    public required string Name { get; init; }
    public string? DeviceClass { get; init; }
    public string? DriverVersion { get; init; }
    public string? PnpDeviceId { get; init; }
}

public sealed record RamModuleInfo
{
    public string? Slot { get; init; }
    public double CapacityGb { get; init; }
    public int? ConfiguredSpeedMhz { get; init; }
    public string? Manufacturer { get; init; }
    public string? PartNumber { get; init; }
}

public sealed record DisplayModeInfo
{
    public required string Name { get; init; }
    public string? Resolution { get; init; }
    public int? RefreshRateHz { get; init; }
    public double? VramGb { get; init; }
}

public sealed record HardwareProfile
{
    public string? Manufacturer { get; init; }
    public string? Model { get; init; }
    public string? MotherboardManufacturer { get; init; }
    public string? MotherboardModel { get; init; }
    public string? BiosVersion { get; init; }
    public string? OsBuild { get; init; }
    public string? CpuName { get; init; }
    public int? CpuCores { get; init; }
    public int? CpuThreads { get; init; }
    public int? CpuMaxClockMhz { get; init; }
    public double? TotalRamGb { get; init; }
    public int? RamTotalSlots { get; init; }
    public List<RamModuleInfo>? RamModules { get; init; }
    public List<DisplayModeInfo>? DisplayModes { get; init; }
    public bool? SecureBootEnabled { get; init; }
    public bool? TpmPresent { get; init; }
    public List<HardwareDeviceInfo>? Gpus { get; init; }
    public List<HardwareDeviceInfo>? NetworkAdapters { get; init; }
    public List<HardwareDeviceInfo>? BluetoothAndAudio { get; init; }
    public List<HardwareDeviceInfo>? StorageControllers { get; init; }
    public List<HardwareDeviceInfo>? UsbDevices { get; init; }
    public List<HardwareDeviceInfo>? Monitors { get; init; }
    public List<HardwareDeviceInfo>? InputDevices { get; init; }
    public List<HardwareDeviceInfo>? CameraAndBiometrics { get; init; }
    public List<HardwareDeviceInfo>? NpuAndChipset { get; init; }
    public List<HardwareDeviceInfo>? CardReadersAndPrinters { get; init; }
    public List<double>? ThermalZonesC { get; init; }
}

public sealed record CollectorResponse
{
    public string SchemaVersion { get; init; } = "1.0";
    public string Os { get; init; } = "windows";
    public required string OsVersion { get; init; }
    public required MachineContext MachineContext { get; init; }
    public HardwareProfile? HardwareProfile { get; init; }
    public required string CollectedAt { get; init; }
    public required bool Elevated { get; init; }
    public required List<ProbeResult> Results { get; init; }
}

public sealed record ProcessMetric
{
    public required string Name { get; init; }
    public required int Pid { get; init; }
    public required double CpuPercent { get; init; }
    public required double MemoryMb { get; init; }
    public long? DiskBytesPerSec { get; init; }
}

public sealed record FlightRecorderSnapshot
{
    public required string CapturedAt { get; init; }
    public required double CpuPercent { get; init; }
    public required double MemoryUsedPercent { get; init; }
    public required double DiskActivePercent { get; init; }
    public double? GpuPercent { get; init; }
    public required bool OnBattery { get; init; }
    public double? BatteryPercent { get; init; }
    public string? PowerPlan { get; init; }
    public bool? ThermalThrottling { get; init; }
    public required List<ProcessMetric> TopProcesses { get; init; }
}
