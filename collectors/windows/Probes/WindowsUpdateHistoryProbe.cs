using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text.RegularExpressions;
using WinSight.Collector.Models;

namespace WinSight.Collector.Probes;

[SupportedOSPlatform("windows")]
internal sealed partial class WindowsUpdateHistoryProbe : IProbe
{
    public string ProbeId => "windows_update_history";
    public bool RequiresAdmin => false;

    [GeneratedRegex(@"\bKB\d{6,8}\b", RegexOptions.IgnoreCase)]
    private static partial Regex KbRegex();

    public Task<ProbeResult> RunAsync(ProbeContext context, CancellationToken cancellationToken = default)
    {
        var sw = Stopwatch.StartNew();
        var events = new List<DiagnosticEvent>();
        var warnings = new List<string>();

        var (wuEvents, wuWarn) = ProbeHelpers.QueryEventLog(
            "Microsoft-Windows-WindowsUpdateClient/Operational",
            "*[System[(EventID=19 or EventID=20 or EventID=21 or EventID=25 or EventID=43 or EventID=44)]]",
            context.WindowHours,
            maxEvents: 35);
        if (wuWarn != null) warnings.Add(wuWarn);
        events.AddRange(wuEvents);

        var (setupEvents, setupWarn) = ProbeHelpers.QueryEventLog(
            "Setup",
            "*[System[(EventID=1 or EventID=2 or EventID=3 or EventID=4)]]",
            context.WindowHours,
            maxEvents: 25);
        if (setupWarn != null) warnings.Add(setupWarn);
        events.AddRange(setupEvents);

        var kbs = events
            .SelectMany(e => KbRegex().Matches(e.Message).Select(m => m.Value.ToUpperInvariant()))
            .Distinct()
            .ToList();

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
                ["updateEventCount"] = events.Count,
                ["kbNumbers"] = kbs
            },
            Events = events.OrderByDescending(e => e.Timestamp).ToList(),
            Warnings = warnings.Count > 0 ? warnings : null
        });
    }
}
