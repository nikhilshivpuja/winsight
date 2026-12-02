using System.Diagnostics;
using System.Runtime.Versioning;
using WinSight.Collector.Models;

namespace WinSight.Collector.Probes;

[SupportedOSPlatform("windows")]
internal sealed class HardwareInventoryProbe : IProbe
{
    public string ProbeId => "hardware_inventory";
    public bool RequiresAdmin => false;

    public Task<ProbeResult> RunAsync(ProbeContext context, CancellationToken cancellationToken = default)
    {
        var sw = Stopwatch.StartNew();
        var hw = ProbeHelpers.CollectHardwareProfile();
        var events = new List<DiagnosticEvent>();
        var warnings = new List<string>();
        string nowIso = DateTimeOffset.UtcNow.ToString("O");

        if (hw.RamModules != null)
        {
            foreach (var dimm in hw.RamModules)
            {
                events.Add(new DiagnosticEvent
                {
                    Id = $"hw:ram:{dimm.Slot ?? "slot"}:{events.Count}",
                    Timestamp = nowIso,
                    Source = "Win32_PhysicalMemory",
                    Channel = @"root\cimv2",
                    Level = "info",
                    Message = $"RAM {dimm.Slot ?? "Module"}: {dimm.CapacityGb} GB" +
                              (dimm.ConfiguredSpeedMhz.HasValue ? $" @ {dimm.ConfiguredSpeedMhz} MT/s" : "") +
                              (!string.IsNullOrWhiteSpace(dimm.Manufacturer) ? $" ({dimm.Manufacturer})" : "")
                });
            }
        }

        int diskCount = 0;
        try
        {
            foreach (var disk in ProbeHelpers.QueryWmi("SELECT FriendlyName, MediaType, BusType, Size, HealthStatus FROM MSFT_PhysicalDisk", @"root\Microsoft\Windows\Storage"))
            {
                diskCount += 1;
                string name = disk.GetValueOrDefault("FriendlyName")?.ToString()?.Trim() ?? $"Disk {diskCount}";
                string bus = disk.GetValueOrDefault("BusType")?.ToString()?.Trim() ?? "";
                string health = disk.GetValueOrDefault("HealthStatus")?.ToString()?.Trim() ?? "";
                double? sizeGb = disk.GetValueOrDefault("Size") is IConvertible sz
                    ? Math.Round(Convert.ToDouble(sz) / (1024.0 * 1024.0 * 1024.0), 0)
                    : null;

                events.Add(new DiagnosticEvent
                {
                    Id = $"hw:disk:{diskCount}",
                    Timestamp = nowIso,
                    Source = "MSFT_PhysicalDisk",
                    Channel = @"root\Microsoft\Windows\Storage",
                    Level = "info",
                    Message = $"Drive: {name}" +
                              (sizeGb.HasValue ? $" ({sizeGb} GB)" : "") +
                              (!string.IsNullOrWhiteSpace(bus) ? $" • Bus {bus}" : "") +
                              (!string.IsNullOrWhiteSpace(health) ? $" • Health {health}" : "")
                });
            }
        }
        catch (Exception ex)
        {
            warnings.Add($"Physical disk WMI query skipped: {ex.Message}");
        }

        sw.Stop();
        var summary = new Dictionary<string, object?>
        {
            ["manufacturer"] = hw.Manufacturer,
            ["model"] = hw.Model,
            ["motherboard"] = string.Join(" ", new[] { hw.MotherboardManufacturer, hw.MotherboardModel }.Where(s => !string.IsNullOrWhiteSpace(s))),
            ["biosVersion"] = hw.BiosVersion,
            ["osBuild"] = hw.OsBuild,
            ["cpuName"] = hw.CpuName,
            ["cpuCores"] = hw.CpuCores,
            ["cpuThreads"] = hw.CpuThreads,
            ["cpuMaxClockMhz"] = hw.CpuMaxClockMhz,
            ["totalRamGb"] = hw.TotalRamGb,
            ["ramSlotsUsed"] = hw.RamModules?.Count,
            ["ramTotalSlots"] = hw.RamTotalSlots,
            ["secureBootEnabled"] = hw.SecureBootEnabled,
            ["tpmPresent"] = hw.TpmPresent,
            ["physicalDiskCount"] = diskCount
        };

        return Task.FromResult(new ProbeResult
        {
            ProbeId = ProbeId,
            Status = "ok",
            RequiresAdmin = RequiresAdmin,
            CollectedAsAdmin = context.IsElevated,
            DurationMs = sw.ElapsedMilliseconds,
            Summary = summary,
            Events = events,
            Warnings = warnings.Count > 0 ? warnings : null
        });
    }
}
