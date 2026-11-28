using System.Diagnostics;
using System.Runtime.Versioning;
using WinSight.Collector.Models;

namespace WinSight.Collector.Probes;

[SupportedOSPlatform("windows")]
internal sealed class PredictiveHealthProbe : IProbe
{
    public string ProbeId => "predictive_health";
    public bool RequiresAdmin => false;

    public Task<ProbeResult> RunAsync(ProbeContext context, CancellationToken cancellationToken = default)
    {
        var sw = Stopwatch.StartNew();
        var events = new List<DiagnosticEvent>();
        var warnings = new List<string>();

        int lookbackHours = Math.Max(context.WindowHours, 48);

        // 1. Predictive System Event signatures: WHEA-Logger, storage/NVMe resets, GPU TDR/driver errors, Processor-Power 37
        const string predictiveFilter =
            "*[System[(Provider[@Name='Microsoft-Windows-WHEA-Logger'] and (EventID=17 or EventID=18 or EventID=19 or EventID=47)) " +
            "or ((Provider[@Name='stornvme'] or Provider[@Name='disk'] or Provider[@Name='Ntfs']) and (EventID=7 or EventID=11 or EventID=51 or EventID=129 or EventID=153 or EventID=154)) " +
            "or (Provider[@Name='Display'] and (EventID=4101 or EventID=4109)) " +
            "or (Provider[@Name='nvlddmkm'] and (EventID=13 or EventID=14 or EventID=153)) " +
            "or ((Provider[@Name='amdwddmg'] or Provider[@Name='amdkmdag']) and (Level=1 or Level=2 or Level=3)) " +
            "or (Provider[@Name='Microsoft-Windows-Kernel-Processor-Power'] and EventID=37)]]";

        var (sysEvents, sysWarn) = ProbeHelpers.QueryEventLog("System", predictiveFilter, lookbackHours, maxEvents: 60);
        if (sysWarn != null) warnings.Add(sysWarn);
        events.AddRange(sysEvents);

        // 1b. Critical compositor (dwm.exe) or DirectX/Vulkan/GPU driver faults in Application log
        var (appEvents, appWarn) = ProbeHelpers.QueryEventLog(
            "Application",
            "*[System[(EventID=1000 or EventID=1001 or EventID=1002)]]",
            lookbackHours,
            maxEvents: 35);
        if (appWarn != null) warnings.Add(appWarn);
        foreach (var appEv in appEvents)
        {
            if (IsCriticalGpuAppCrash(appEv.Message))
            {
                events.Add(appEv);
            }
        }

        // 2. Repeated Kernel-Power 41 across 7 days (168h)
        var (kp41Events, kpWarn) = ProbeHelpers.QueryEventLog(
            "System",
            "*[System[Provider[@Name='Microsoft-Windows-Kernel-Power'] and EventID=41]]",
            168,
            maxEvents: 15);
        if (kpWarn != null) warnings.Add(kpWarn);
        events.AddRange(kp41Events);

        // 3. WMI SMART PredictFailure check (gracefully handles non-admin access restrictions)
        bool smartPredictFailure = false;
        try
        {
            var smartRows = ProbeHelpers.QueryWmi("SELECT PredictFailure, Reason, InstanceName FROM MSStorageDriver_FailurePredictStatus", @"root\wmi");
            foreach (var row in smartRows)
            {
                bool failed = row.GetValueOrDefault("PredictFailure") is bool b && b;
                if (failed)
                {
                    smartPredictFailure = true;
                    string instance = row.GetValueOrDefault("InstanceName")?.ToString() ?? "StorageDrive";
                    events.Add(new DiagnosticEvent
                    {
                        Id = $"smart:{instance}",
                        Timestamp = DateTimeOffset.UtcNow.ToString("O"),
                        Source = "MSStorageDriver_FailurePredictStatus",
                        Channel = @"root\wmi",
                        Level = "critical",
                        Message = $"Drive SMART failure prediction triggered on {instance} (Reason={row.GetValueOrDefault("Reason")})."
                    });
                }
            }
        }
        catch (Exception ex)
        {
            warnings.Add($"SMART WMI check skipped: {ex.Message}");
        }

        // 4. LiveKernelReports count in last 48h
        int liveKernelDumpCount = 0;
        try
        {
            string lkrDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "LiveKernelReports");
            if (Directory.Exists(lkrDir))
            {
                var cutoffUtc = DateTime.UtcNow.AddHours(-lookbackHours);
                var files = new DirectoryInfo(lkrDir)
                    .GetFiles("*.dmp", SearchOption.AllDirectories)
                    .Where(f => f.LastWriteTimeUtc >= cutoffUtc)
                    .OrderByDescending(f => f.LastWriteTimeUtc)
                    .Take(10)
                    .ToList();
                liveKernelDumpCount = files.Count;

                foreach (var f in files)
                {
                    events.Add(new DiagnosticEvent
                    {
                        Id = $"lkr:{f.Name}",
                        Timestamp = new DateTimeOffset(f.LastWriteTimeUtc, TimeSpan.Zero).ToString("O"),
                        Source = "LiveKernelReport",
                        Channel = @"C:\Windows\LiveKernelReports",
                        Level = "warning",
                        Message = $"LiveKernelReport watchdog dump {Path.GetRelativePath(lkrDir, f.FullName)} ({f.Length / 1024} KB)"
                    });
                }
            }
        }
        catch (Exception ex)
        {
            warnings.Add($"LiveKernelReports check skipped: {ex.Message}");
        }

        sw.Stop();
        return Task.FromResult(new ProbeResult
        {
            ProbeId = ProbeId,
            Status = warnings.Count > 0 && events.Count == 0 ? "partial" : "ok",
            RequiresAdmin = RequiresAdmin,
            CollectedAsAdmin = context.IsElevated,
            DurationMs = sw.ElapsedMilliseconds,
            Summary = new Dictionary<string, object?>
            {
                ["smartPredictFailure"] = smartPredictFailure,
                ["kernelPower41Count7d"] = kp41Events.Count,
                ["liveKernelDumpCount"] = liveKernelDumpCount,
                ["predictiveEventCount"] = events.Count
            },
            Events = events.OrderByDescending(e => e.Timestamp).ToList(),
            Warnings = warnings.Count > 0 ? warnings : null
        });
    }

    private static bool IsCriticalGpuAppCrash(string message)
    {
        if (string.IsNullOrWhiteSpace(message)) return false;
        string[] gpuTokens =
        [
            "dwm.exe",
            "d3d11.dll",
            "d3d12.dll",
            "dxgi.dll",
            "vulkan-1.dll",
            "nvlddmkm",
            "nvwgf2umx",
            "amdwddmg",
            "amdkmdag",
            "aticfx64",
            "amdxc64",
            "igd10iumd",
        ];
        return gpuTokens.Any(tok => message.Contains(tok, StringComparison.OrdinalIgnoreCase));
    }
}
