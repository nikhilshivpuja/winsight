using System.Diagnostics;
using System.Runtime.Versioning;
using WinSight.Collector.Models;

namespace WinSight.Collector.Probes;

[SupportedOSPlatform("windows")]
internal sealed class AppDeviceCrashesProbe : IProbe
{
    public string ProbeId => "app_device_crashes";
    public bool RequiresAdmin => false;

    public Task<ProbeResult> RunAsync(ProbeContext context, CancellationToken cancellationToken = default)
    {
        var sw = Stopwatch.StartNew();
        var events = new List<DiagnosticEvent>();
        var warnings = new List<string>();

        var (appEvents, appWarn) = ProbeHelpers.QueryEventLog(
            "Application",
            "*[System[(EventID=1000 or EventID=1001 or EventID=1002)]]",
            context.WindowHours,
            maxEvents: 30);
        if (appWarn != null) warnings.Add(appWarn);
        events.AddRange(appEvents);

        var (sysTdr, sysWarn) = ProbeHelpers.QueryEventLog(
            "System",
            "*[System[(EventID=4101 or EventID=219) or (Level=2)]]",
            context.WindowHours,
            maxEvents: 25);
        if (sysWarn != null) warnings.Add(sysWarn);
        events.AddRange(sysTdr);

        var (pnpEvents, pnpWarn) = ProbeHelpers.QueryEventLog(
            "Microsoft-Windows-Kernel-PnP/Configuration",
            "*[System[(EventID=400 or EventID=410 or EventID=411 or EventID=420 or EventID=430 or EventID=441 or EventID=442)]]",
            context.WindowHours,
            maxEvents: 25);
        if (pnpWarn != null) warnings.Add(pnpWarn);
        events.AddRange(pnpEvents);

        var (bioEvents, _) = ProbeHelpers.QueryEventLog(
            "Microsoft-Windows-Biometrics/Operational",
            "*[System[(Level=1 or Level=2 or Level=3)]]",
            context.WindowHours,
            maxEvents: 15);
        events.AddRange(bioEvents);

        var (printEvents, _) = ProbeHelpers.QueryEventLog(
            "Microsoft-Windows-PrintService/Admin",
            "*[System[(Level=1 or Level=2 or Level=3)]]",
            context.WindowHours,
            maxEvents: 15);
        events.AddRange(printEvents);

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
                ["appCrashCount"] = appEvents.Count,
                ["systemDriverOrTdrCount"] = sysTdr.Count,
                ["pnpDriverEventCount"] = pnpEvents.Count,
                ["biometricsEventCount"] = bioEvents.Count,
                ["printServiceEventCount"] = printEvents.Count
            },
            Events = events.OrderByDescending(e => e.Timestamp).ToList(),
            Warnings = warnings.Count > 0 ? warnings : null
        });
    }
}
