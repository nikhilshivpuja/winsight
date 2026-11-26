using System.Diagnostics;
using System.Runtime.Versioning;
using WinSight.Collector.Models;

namespace WinSight.Collector.Probes;

[SupportedOSPlatform("windows")]
internal sealed class BootPerformanceProbe : IProbe
{
    public string ProbeId => "boot_performance";
    public bool RequiresAdmin => false;

    public Task<ProbeResult> RunAsync(ProbeContext context, CancellationToken cancellationToken = default)
    {
        var sw = Stopwatch.StartNew();
        var warnings = new List<string>();

        var (events, warn) = ProbeHelpers.QueryEventLog(
            "Microsoft-Windows-Diagnostics-Performance/Operational",
            "*[System[(EventID >= 100 and EventID <= 299) and (Level=1 or Level=2 or Level=3)]]",
            Math.Max(context.WindowHours, 72),
            maxEvents: 30);

        if (warn != null) warnings.Add(warn);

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
                ["degradationEventCount"] = events.Count
            },
            Events = events,
            Warnings = warnings.Count > 0 ? warnings : null
        });
    }
}
