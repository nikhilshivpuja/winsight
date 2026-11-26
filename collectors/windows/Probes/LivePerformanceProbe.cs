using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using WinSight.Collector.Models;

namespace WinSight.Collector.Probes;

[SupportedOSPlatform("windows")]
internal sealed class LivePerformanceProbe : IProbe
{
    public string ProbeId => "live_performance";
    public bool RequiresAdmin => false;

    public async Task<ProbeResult> RunAsync(ProbeContext context, CancellationToken cancellationToken = default)
    {
        var sw = Stopwatch.StartNew();
        var snapshot = await CaptureLiveSnapshotAsync(topCount: 10, cancellationToken);
        var events = new List<DiagnosticEvent>();

        if (snapshot.MemoryUsedPercent >= 88)
        {
            events.Add(new DiagnosticEvent
            {
                Id = "live:high-ram",
                Timestamp = snapshot.CapturedAt,
                Source = "WinSight.LivePerf",
                Channel = "LivePerformance",
                Level = "warning",
                Message = $"Memory usage is high at {snapshot.MemoryUsedPercent:0.0}%."
            });
        }

        if (snapshot.DiskActivePercent >= 90)
        {
            events.Add(new DiagnosticEvent
            {
                Id = "live:high-disk",
                Timestamp = snapshot.CapturedAt,
                Source = "WinSight.LivePerf",
                Channel = "LivePerformance",
                Level = "warning",
                Message = $"Disk busy time is {snapshot.DiskActivePercent:0.0}%."
            });
        }

        if (snapshot.CpuPercent >= 85)
        {
            events.Add(new DiagnosticEvent
            {
                Id = "live:high-cpu",
                Timestamp = snapshot.CapturedAt,
                Source = "WinSight.LivePerf",
                Channel = "LivePerformance",
                Level = "warning",
                Message = $"Total CPU load is {snapshot.CpuPercent:0.0}%."
            });
        }

        var backgroundScanners = snapshot.TopProcesses
            .Where(p => p.Name.Equals("MsMpEng", StringComparison.OrdinalIgnoreCase) ||
                        p.Name.Equals("TiWorker", StringComparison.OrdinalIgnoreCase) ||
                        p.Name.Equals("TrustedInstaller", StringComparison.OrdinalIgnoreCase) ||
                        p.Name.Equals("SearchIndexer", StringComparison.OrdinalIgnoreCase))
            .Where(p => p.CpuPercent >= 5 || p.MemoryMb >= 400)
            .ToList();

        foreach (var bg in backgroundScanners)
        {
            events.Add(new DiagnosticEvent
            {
                Id = $"live:bg:{bg.Pid}",
                Timestamp = snapshot.CapturedAt,
                Source = bg.Name,
                Channel = "LiveProcesses",
                Level = "info",
                Message = $"Background Windows service {bg.Name} is actively using {bg.CpuPercent:0.1}% CPU and {bg.MemoryMb:0} MB RAM."
            });
        }

        var thermalZonesC = ProbeHelpers.ReadThermalZonesCelsius();
        double? maxThermalC = thermalZonesC.Count > 0 ? thermalZonesC.Max() : null;
        if (maxThermalC >= 92)
        {
            events.Add(new DiagnosticEvent
            {
                Id = "live:high-temp",
                Timestamp = snapshot.CapturedAt,
                Source = "MSAcpi_ThermalZoneTemperature",
                Channel = @"root\wmi",
                Level = "warning",
                Message = $"ACPI thermal zone sensor reported {maxThermalC:0.1} °C."
            });
        }

        sw.Stop();
        return new ProbeResult
        {
            ProbeId = ProbeId,
            Status = "ok",
            RequiresAdmin = RequiresAdmin,
            CollectedAsAdmin = context.IsElevated,
            DurationMs = sw.ElapsedMilliseconds,
            Summary = new Dictionary<string, object?>
            {
                ["cpuPercent"] = snapshot.CpuPercent,
                ["memoryUsedPercent"] = snapshot.MemoryUsedPercent,
                ["diskActivePercent"] = snapshot.DiskActivePercent,
                ["onBattery"] = snapshot.OnBattery,
                ["batteryPercent"] = snapshot.BatteryPercent,
                ["powerPlan"] = snapshot.PowerPlan,
                ["thermalThrottling"] = snapshot.ThermalThrottling,
                ["thermalZonesC"] = thermalZonesC.Count > 0 ? thermalZonesC : null,
                ["topProcesses"] = snapshot.TopProcesses
            },
            Events = events
        };
    }

    public static async Task<FlightRecorderSnapshot> CaptureLiveSnapshotAsync(
        int topCount = 5,
        CancellationToken cancellationToken = default)
    {
        var firstSample = SampleProcesses();
        await Task.Delay(400, cancellationToken);
        var secondSample = SampleProcesses();

        int cores = Math.Max(1, Environment.ProcessorCount);
        const double elapsedMs = 400.0;

        var metrics = new List<ProcessMetric>();
        double totalCpu = 0;

        foreach (var (pid, curr) in secondSample)
        {
            if (pid == 0) continue; // Skip System Idle Process
            if (!firstSample.TryGetValue(pid, out var prev)) continue;

            double deltaMs = (curr.CpuTime - prev.CpuTime).TotalMilliseconds;
            double cpuPct = Math.Clamp((deltaMs / (elapsedMs * cores)) * 100.0, 0, 100);
            totalCpu += cpuPct;

            metrics.Add(new ProcessMetric
            {
                Name = curr.Name,
                Pid = pid,
                CpuPercent = Math.Round(cpuPct, 1),
                MemoryMb = Math.Round(curr.MemoryMb, 1)
            });
        }

        double memPct = GetMemoryUsedPercent();
        double diskPct = GetDiskActivePercent();
        var (onBattery, batteryPct) = GetBatteryState();
        string? powerPlan = await GetActivePowerPlanAsync(cancellationToken);
        bool? throttling = CheckCpuClockThrottled();

        var top = metrics
            .OrderByDescending(m => m.CpuPercent)
            .ThenByDescending(m => m.MemoryMb)
            .Take(topCount)
            .ToList();

        return new FlightRecorderSnapshot
        {
            CapturedAt = DateTimeOffset.UtcNow.ToString("O"),
            CpuPercent = Math.Round(Math.Clamp(totalCpu, 0, 100), 1),
            MemoryUsedPercent = Math.Round(memPct, 1),
            DiskActivePercent = Math.Round(diskPct, 1),
            OnBattery = onBattery,
            BatteryPercent = batteryPct,
            PowerPlan = powerPlan,
            ThermalThrottling = throttling,
            TopProcesses = top
        };
    }

    private sealed record ProcSample(string Name, TimeSpan CpuTime, double MemoryMb);

    private static Dictionary<int, ProcSample> SampleProcesses()
    {
        var map = new Dictionary<int, ProcSample>();
        foreach (var proc in Process.GetProcesses())
        {
            try
            {
                map[proc.Id] = new ProcSample(
                    proc.ProcessName,
                    proc.TotalProcessorTime,
                    proc.WorkingSet64 / (1024.0 * 1024.0));
            }
            catch
            {
                // Ignore protected system processes.
            }
            finally
            {
                proc.Dispose();
            }
        }
        return map;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    private struct MemoryStatusEx
    {
        public uint dwLength;
        public uint dwMemoryLoad;
        public ulong ullTotalPhys;
        public ulong ullAvailPhys;
        public ulong ullTotalPageFile;
        public ulong ullAvailPageFile;
        public ulong ullTotalVirtual;
        public ulong ullAvailVirtual;
        public ulong ullAvailExtendedVirtual;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GlobalMemoryStatusEx(ref MemoryStatusEx lpBuffer);

    private static double GetMemoryUsedPercent()
    {
        var status = new MemoryStatusEx { dwLength = (uint)Marshal.SizeOf<MemoryStatusEx>() };
        return GlobalMemoryStatusEx(ref status) ? status.dwMemoryLoad : 0;
    }

    private static double GetDiskActivePercent()
    {
        try
        {
            var rows = ProbeHelpers.QueryWmi("SELECT Name, PercentDiskTime FROM Win32_PerfFormattedData_PerfDisk_LogicalDisk WHERE Name='_Total'");
            if (rows.Count > 0 && rows[0].TryGetValue("PercentDiskTime", out var val) && val is IConvertible c)
            {
                return Math.Clamp(Convert.ToDouble(c), 0, 100);
            }
        }
        catch { /* ignore */ }
        return 0;
    }

    private static (bool OnBattery, double? BatteryPct) GetBatteryState()
    {
        try
        {
            var rows = ProbeHelpers.QueryWmi("SELECT BatteryStatus, EstimatedChargeRemaining FROM Win32_Battery");
            if (rows.Count > 0)
            {
                int status = rows[0].GetValueOrDefault("BatteryStatus") is IConvertible s ? Convert.ToInt32(s) : 2;
                double? pct = rows[0].GetValueOrDefault("EstimatedChargeRemaining") is IConvertible p ? Convert.ToDouble(p) : null;
                // BatteryStatus == 1 means discharging (on battery)
                return (status == 1, pct);
            }
        }
        catch { /* desktop or WMI failure */ }
        return (false, null);
    }

    private static async Task<string?> GetActivePowerPlanAsync(CancellationToken ct)
    {
        var (code, output, _) = await ProbeHelpers.RunCommandAsync("powercfg", "/getactivescheme", 4000, ct);
        if (code != 0 || string.IsNullOrWhiteSpace(output)) return null;
        int open = output.IndexOf('(');
        int close = output.LastIndexOf(')');
        return open >= 0 && close > open ? output[(open + 1)..close].Trim() : output.Trim();
    }

    private static bool? CheckCpuClockThrottled()
    {
        try
        {
            var rows = ProbeHelpers.QueryWmi("SELECT CurrentClockSpeed, MaxClockSpeed FROM Win32_Processor");
            if (rows.Count > 0)
            {
                double curr = rows[0].GetValueOrDefault("CurrentClockSpeed") is IConvertible c ? Convert.ToDouble(c) : 0;
                double max = rows[0].GetValueOrDefault("MaxClockSpeed") is IConvertible m ? Convert.ToDouble(m) : 0;
                if (max > 0 && curr > 0)
                {
                    return curr < (max * 0.45);
                }
            }
        }
        catch { /* ignore */ }
        return null;
    }
}
