using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text.RegularExpressions;
using WinSight.Collector.Models;

namespace WinSight.Collector.Probes;

[SupportedOSPlatform("windows")]
internal sealed partial class StorageUsbHealthProbe : IProbe
{
    public string ProbeId => "storage_usb_health";
    public bool RequiresAdmin => false;

    [GeneratedRegex(@"Current\s+(AC|DC)\s+Power\s+Setting\s+Index:\s+0x([0-9a-fA-F]+)", RegexOptions.IgnoreCase)]
    private static partial Regex PowerIndexRegex();

    public async Task<ProbeResult> RunAsync(ProbeContext context, CancellationToken cancellationToken = default)
    {
        var sw = Stopwatch.StartNew();
        var events = new List<DiagnosticEvent>();
        var warnings = new List<string>();
        int lookbackHours = Math.Max(context.WindowHours, 48);

        // 1. Storage, USB, and Surprise-Removal events from System log
        const string systemFilter =
            "*[System[(Provider[@Name='disk' or @Name='Ntfs' or @Name='stornvme' or @Name='USBSTOR' or @Name='USBXHCI' or @Name='usbhub' or @Name='USBHUB3' or @Name='partmgr'] " +
            "and (Level=1 or Level=2 or Level=3 or EventID=157 or EventID=129 or EventID=153 or EventID=154 or EventID=55 or EventID=98 or EventID=140)) " +
            "or (Provider[@Name='Microsoft-Windows-Kernel-PnP'] and (EventID=219 or EventID=225))]]";

        var (sysEvents, sysWarn) = ProbeHelpers.QueryEventLog("System", systemFilter, lookbackHours, maxEvents: 50);
        if (sysWarn != null) warnings.Add(sysWarn);
        events.AddRange(sysEvents);

        // 2. Kernel-PnP device installation / removal / reset configuration log
        var (pnpEvents, pnpWarn) = ProbeHelpers.QueryEventLog(
            "Microsoft-Windows-Kernel-PnP/Configuration",
            "*[System[(EventID=400 or EventID=410 or EventID=420 or EventID=430 or EventID=441 or EventID=442)]]",
            lookbackHours,
            maxEvents: 35);
        if (pnpWarn != null) warnings.Add(pnpWarn);
        events.AddRange(pnpEvents);

        // 3. Logical drive letters (C:, D:, USB drives) + Physical disk mapping & Storage WMI counters
        var logicalVolumes = CollectLogicalVolumes();
        var physicalDisks = CollectPhysicalDiskHealth(warnings);

        // 4. Power settings: USB Selective Suspend & PCIe ASPM
        bool? usbSelectiveSuspend = await QueryPowerSettingBoolAsync(
            "2a737441-1930-4402-8d77-b2bebba308a3",
            "48e6b7a6-50f5-4782-a5d4-53bb8f07e226",
            cancellationToken);

        string? pcieAspm = await QueryPcieAspmAsync(cancellationToken);

        int surpriseRemovals = sysEvents.Count(e => e.EventId == 157);
        int storageResetErrors = sysEvents.Count(e => e.EventId is 129 or 153 or 154 or 7 or 11 or 51);
        int ntfsErrors = sysEvents.Count(e => e.Source.Equals("Ntfs", StringComparison.OrdinalIgnoreCase));

        sw.Stop();
        return new ProbeResult
        {
            ProbeId = ProbeId,
            Status = warnings.Count > 0 && events.Count == 0 && physicalDisks.Count == 0 && logicalVolumes.Count == 0 ? "partial" : "ok",
            RequiresAdmin = RequiresAdmin,
            CollectedAsAdmin = context.IsElevated,
            DurationMs = sw.ElapsedMilliseconds,
            Summary = new Dictionary<string, object?>
            {
                ["surpriseRemovalCount"] = surpriseRemovals,
                ["storageResetOrIoErrorCount"] = storageResetErrors,
                ["ntfsErrorCount"] = ntfsErrors,
                ["pnpConfigEventCount"] = pnpEvents.Count,
                ["usbSelectiveSuspendEnabled"] = usbSelectiveSuspend,
                ["pcieAspmSetting"] = pcieAspm,
                ["logicalVolumes"] = logicalVolumes,
                ["physicalDisks"] = physicalDisks
            },
            Events = events.OrderByDescending(e => e.Timestamp).ToList(),
            Warnings = warnings.Count > 0 ? warnings : null
        };
    }

    private static List<Dictionary<string, object?>> CollectLogicalVolumes()
    {
        var list = new List<Dictionary<string, object?>>();
        try
        {
            foreach (var drive in DriveInfo.GetDrives())
            {
                if (!drive.IsReady) continue;
                list.Add(new Dictionary<string, object?>
                {
                    ["driveLetter"] = drive.Name.TrimEnd('\\'),
                    ["driveType"] = drive.DriveType.ToString(),
                    ["label"] = string.IsNullOrWhiteSpace(drive.VolumeLabel) ? null : drive.VolumeLabel,
                    ["fileSystem"] = drive.DriveFormat,
                    ["totalGb"] = Math.Round(drive.TotalSize / (1024.0 * 1024.0 * 1024.0), 1),
                    ["freeGb"] = Math.Round(drive.AvailableFreeSpace / (1024.0 * 1024.0 * 1024.0), 1)
                });
            }
        }
        catch { /* ignore */ }
        return list;
    }

    private static List<Dictionary<string, object?>> CollectPhysicalDiskHealth(List<string> warnings)
    {
        var cimByIndex = new Dictionary<string, Dictionary<string, object?>>(StringComparer.OrdinalIgnoreCase);
        var driveLettersByIndex = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);

        try
        {
            var win32Disks = ProbeHelpers.QueryWmi("SELECT Index, DeviceID, Model, InterfaceType, MediaType, Size FROM Win32_DiskDrive");
            var partToLogical = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);

            try
            {
                var logicalLinks = ProbeHelpers.QueryWmi("SELECT Antecedent, Dependent FROM Win32_LogicalDiskToPartition");
                foreach (var link in logicalLinks)
                {
                    string part = ExtractWmiKey(link.GetValueOrDefault("Antecedent")?.ToString());
                    string vol = ExtractWmiKey(link.GetValueOrDefault("Dependent")?.ToString());
                    if (!string.IsNullOrEmpty(part) && !string.IsNullOrEmpty(vol))
                    {
                        if (!partToLogical.TryGetValue(part, out var vols))
                            partToLogical[part] = vols = new List<string>();
                        if (!vols.Contains(vol)) vols.Add(vol);
                    }
                }

                var diskLinks = ProbeHelpers.QueryWmi("SELECT Antecedent, Dependent FROM Win32_DiskDriveToDiskPartition");
                foreach (var link in diskLinks)
                {
                    string diskDev = ExtractWmiKey(link.GetValueOrDefault("Antecedent")?.ToString());
                    string part = ExtractWmiKey(link.GetValueOrDefault("Dependent")?.ToString());
                    if (!string.IsNullOrEmpty(diskDev) && partToLogical.TryGetValue(part, out var vols))
                    {
                        foreach (var v in vols)
                        {
                            if (!driveLettersByIndex.TryGetValue(diskDev, out var dl))
                                driveLettersByIndex[diskDev] = dl = new List<string>();
                            if (!dl.Contains(v)) dl.Add(v);
                        }
                    }
                }
            }
            catch { /* partition association optional */ }

            foreach (var d in win32Disks)
            {
                string idx = d.GetValueOrDefault("Index")?.ToString() ?? "";
                string devId = d.GetValueOrDefault("DeviceID")?.ToString() ?? "";
                if (string.IsNullOrEmpty(idx)) continue;

                driveLettersByIndex.TryGetValue(devId, out var letters);
                cimByIndex[idx] = new Dictionary<string, object?>
                {
                    ["diskNumber"] = int.TryParse(idx, out int n) ? n : idx,
                    ["driveLetters"] = letters ?? new List<string>(),
                    ["friendlyName"] = d.GetValueOrDefault("Model")?.ToString()?.Trim(),
                    ["busType"] = d.GetValueOrDefault("InterfaceType")?.ToString(),
                    ["mediaType"] = d.GetValueOrDefault("MediaType")?.ToString(),
                    ["sizeGb"] = d.GetValueOrDefault("Size") is IConvertible sz
                        ? Math.Round(Convert.ToDouble(sz) / (1024.0 * 1024.0 * 1024.0), 1)
                        : null
                };
            }
        }
        catch (Exception ex)
        {
            warnings.Add($"Win32_DiskDrive mapping skipped: {ex.Message}");
        }

        var disks = new List<Dictionary<string, object?>>();
        try
        {
            var rawDisks = ProbeHelpers.QueryWmi(
                "SELECT DeviceId, FriendlyName, MediaType, BusType, HealthStatus, OperationalStatus, Size FROM MSFT_PhysicalDisk",
                @"root\Microsoft\Windows\Storage");

            var countersById = new Dictionary<string, Dictionary<string, object?>>(StringComparer.OrdinalIgnoreCase);
            try
            {
                var counters = ProbeHelpers.QueryWmi(
                    "SELECT DeviceId, Temperature, Wear, ReadErrorsUncorrected, WriteErrorsUncorrected, PowerOnHours, FlushLatencyMax FROM MSFT_StorageReliabilityCounter",
                    @"root\Microsoft\Windows\Storage");
                foreach (var c in counters)
                {
                    string? id = c.GetValueOrDefault("DeviceId")?.ToString();
                    if (!string.IsNullOrEmpty(id)) countersById[id] = c;
                }
            }
            catch (Exception ex)
            {
                warnings.Add($"Storage reliability counters skipped: {ex.Message}");
            }

            foreach (var d in rawDisks)
            {
                string id = d.GetValueOrDefault("DeviceId")?.ToString() ?? "";
                cimByIndex.TryGetValue(id, out var mapped);

                var entry = new Dictionary<string, object?>
                {
                    ["diskNumber"] = int.TryParse(id, out int num) ? num : id,
                    ["driveLetters"] = mapped?.GetValueOrDefault("driveLetters") ?? new List<string>(),
                    ["friendlyName"] = d.GetValueOrDefault("FriendlyName")?.ToString(),
                    ["busType"] = MapBusType(d.GetValueOrDefault("BusType")),
                    ["mediaType"] = MapMediaType(d.GetValueOrDefault("MediaType")),
                    ["healthStatus"] = MapHealthStatus(d.GetValueOrDefault("HealthStatus")),
                    ["sizeGb"] = d.GetValueOrDefault("Size") is IConvertible sz
                        ? Math.Round(Convert.ToDouble(sz) / (1024.0 * 1024.0 * 1024.0), 1)
                        : null
                };

                if (!string.IsNullOrEmpty(id) && countersById.TryGetValue(id, out var c))
                {
                    entry["temperatureC"] = c.GetValueOrDefault("Temperature");
                    entry["wearPercent"] = c.GetValueOrDefault("Wear");
                    entry["readErrorsUncorrected"] = c.GetValueOrDefault("ReadErrorsUncorrected");
                    entry["writeErrorsUncorrected"] = c.GetValueOrDefault("WriteErrorsUncorrected");
                    entry["powerOnHours"] = c.GetValueOrDefault("PowerOnHours");
                    entry["flushLatencyMaxMs"] = c.GetValueOrDefault("FlushLatencyMax");
                }

                disks.Add(entry);
            }
        }
        catch (Exception ex)
        {
            warnings.Add($"PhysicalDisk WMI skipped: {ex.Message}");
            disks.AddRange(cimByIndex.Values);
        }

        return disks;
    }

    private static string ExtractWmiKey(string? path)
    {
        if (string.IsNullOrWhiteSpace(path)) return "";
        int eq = path.IndexOf('=');
        if (eq < 0) return "";
        return path[(eq + 1)..].Trim().Trim('"').Replace(@"\\", @"\");
    }

    private static async Task<bool?> QueryPowerSettingBoolAsync(
        string subgroupGuid,
        string settingGuid,
        CancellationToken ct)
    {
        var (code, output, _) = await ProbeHelpers.RunCommandAsync(
            "powercfg",
            $"/q SCHEME_CURRENT {subgroupGuid} {settingGuid}",
            5000,
            ct);
        if (code != 0 || string.IsNullOrWhiteSpace(output)) return null;

        var matches = PowerIndexRegex().Matches(output);
        if (matches.Count == 0) return null;
        return matches.Any(m => int.TryParse(m.Groups[2].Value, System.Globalization.NumberStyles.HexNumber, null, out int val) && val == 1);
    }

    private static async Task<string?> QueryPcieAspmAsync(CancellationToken ct)
    {
        var (code, output, _) = await ProbeHelpers.RunCommandAsync(
            "powercfg",
            "/q SCHEME_CURRENT 501a4d13-42af-4429-9fd1-a8218c268e20 ee12f906-d277-404b-b6da-e5fa1a576df5",
            5000,
            ct);
        if (code != 0 || string.IsNullOrWhiteSpace(output)) return null;

        var matches = PowerIndexRegex().Matches(output);
        if (matches.Count == 0) return null;
        int maxVal = matches
            .Select(m => int.TryParse(m.Groups[2].Value, System.Globalization.NumberStyles.HexNumber, null, out int v) ? v : 0)
            .DefaultIfEmpty(0)
            .Max();

        return maxVal switch
        {
            0 => "Off",
            1 => "Moderate power savings",
            2 => "Maximum power savings",
            _ => $"Mode {maxVal}"
        };
    }

    private static string MapBusType(object? raw) => raw is IConvertible c
        ? Convert.ToInt32(c) switch
        {
            7 => "USB",
            11 => "SATA",
            17 => "NVMe",
            _ => $"Bus({c})"
        }
        : "Unknown";

    private static string MapMediaType(object? raw) => raw is IConvertible c
        ? Convert.ToInt32(c) switch
        {
            3 => "HDD",
            4 => "SSD",
            5 => "SCM",
            _ => "Unspecified"
        }
        : "Unknown";

    private static string MapHealthStatus(object? raw) => raw is IConvertible c
        ? Convert.ToInt32(c) switch
        {
            0 => "Healthy",
            1 => "Warning",
            2 => "Unhealthy",
            _ => "Unknown"
        }
        : "Unknown";
}
