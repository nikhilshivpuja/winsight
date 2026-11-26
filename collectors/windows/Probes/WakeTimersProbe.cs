using System.Diagnostics;
using System.Runtime.Versioning;
using WinSight.Collector.Models;

namespace WinSight.Collector.Probes;

[SupportedOSPlatform("windows")]
internal sealed class WakeTimersProbe : IProbe
{
    public string ProbeId => "wake_timers";
    public bool RequiresAdmin => false;

    public async Task<ProbeResult> RunAsync(ProbeContext context, CancellationToken cancellationToken = default)
    {
        var sw = Stopwatch.StartNew();
        var warnings = new List<string>();

        var (events, warn) = ProbeHelpers.QueryEventLog(
            "System",
            "*[System[Provider[@Name='Microsoft-Windows-Power-Troubleshooter'] and EventID=1]]",
            context.WindowHours,
            maxEvents: 25);
        if (warn != null) warnings.Add(warn);

        var (lwCode, lastWakeOut, _) = await ProbeHelpers.RunCommandAsync("powercfg", "/lastwake", 6000, cancellationToken);
        var (wtCode, wakeTimersOut, _) = await ProbeHelpers.RunCommandAsync("powercfg", "/waketimers", 6000, cancellationToken);

        string? lastWakeSummary = lwCode == 0 ? lastWakeOut.Replace("\r\n", " ").Trim() : null;
        string? wakeTimersSummary = wtCode == 0 ? wakeTimersOut.Replace("\r\n", " ").Trim() : null;

        if (!string.IsNullOrWhiteSpace(lastWakeSummary))
        {
            events.Add(new DiagnosticEvent
            {
                Id = "powercfg:lastwake",
                Timestamp = DateTimeOffset.UtcNow.ToString("O"),
                Source = "powercfg",
                Channel = "powercfg /lastwake",
                Level = "info",
                Message = $"Last wake details: {lastWakeSummary}"
            });
        }

        if (!string.IsNullOrWhiteSpace(wakeTimersSummary))
        {
            events.Add(new DiagnosticEvent
            {
                Id = "powercfg:waketimers",
                Timestamp = DateTimeOffset.UtcNow.ToString("O"),
                Source = "powercfg",
                Channel = "powercfg /waketimers",
                Level = wakeTimersSummary.Contains("no active wake timers", StringComparison.OrdinalIgnoreCase) ? "info" : "warning",
                Message = $"Active wake timers: {wakeTimersSummary}"
            });
        }

        sw.Stop();
        return new ProbeResult
        {
            ProbeId = ProbeId,
            Status = warnings.Count > 0 && events.Count == 0 ? "partial" : "ok",
            RequiresAdmin = RequiresAdmin,
            CollectedAsAdmin = context.IsElevated,
            DurationMs = sw.ElapsedMilliseconds,
            Summary = new Dictionary<string, object?>
            {
                ["wakeEventCount"] = events.Count,
                ["lastWake"] = lastWakeSummary
            },
            Events = events.OrderByDescending(e => e.Timestamp).ToList(),
            Warnings = warnings.Count > 0 ? warnings : null
        };
    }
}
