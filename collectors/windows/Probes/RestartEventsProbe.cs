using System.Diagnostics;
using System.Runtime.Versioning;
using WinSight.Collector.Models;

namespace WinSight.Collector.Probes;

[SupportedOSPlatform("windows")]
internal sealed class RestartEventsProbe : IProbe
{
    public string ProbeId => "restart_events";
    public bool RequiresAdmin => false;

    public Task<ProbeResult> RunAsync(ProbeContext context, CancellationToken cancellationToken = default)
    {
        var sw = Stopwatch.StartNew();
        var warnings = new List<string>();

        const string systemFilter =
            "*[System[(EventID=41 or EventID=1074 or EventID=6005 or EventID=6006 or EventID=6008 or EventID=1001 or EventID=37 or EventID=86 or EventID=87)]]";

        var (events, warning) = ProbeHelpers.QueryEventLog("System", systemFilter, context.WindowHours, maxEvents: 50);
        if (warning != null) warnings.Add(warning);

        int unexpectedCount = events.Count(e => e.EventId is 41 or 6008);
        int plannedCount = events.Count(e => e.EventId == 1074);
        int bugCheckCount = events.Count(e => e.EventId == 1001 && e.Source.Contains("BugCheck", StringComparison.OrdinalIgnoreCase));
        int thermalCount = events.Count(e => e.EventId is 86 or 87 or 37);

        var latestRestart = events.FirstOrDefault(e => e.EventId is 41 or 1074 or 6008 or 1001);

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
                ["unexpectedShutdownCount"] = unexpectedCount,
                ["plannedRestartCount"] = plannedCount,
                ["bugCheckCount"] = bugCheckCount,
                ["thermalWarningCount"] = thermalCount,
                ["latestRestartSummary"] = latestRestart?.Message
            },
            Events = events,
            Warnings = warnings.Count > 0 ? warnings : null
        });
    }
}
