using System.Diagnostics;
using System.Globalization;
using System.Runtime.Versioning;
using System.Text.RegularExpressions;
using WinSight.Collector.Models;

namespace WinSight.Collector.Probes;

[SupportedOSPlatform("windows")]
internal sealed partial class RestartEventsProbe : IProbe
{
    public string ProbeId => "restart_events";
    public bool RequiresAdmin => false;

    [GeneratedRegex(@"at\s+(\d{1,2}:\d{2}:\d{2}(?:\s*[AP]M)?)\s+on\s+(\d{1,2}/\d{1,2}/\d{4}|\d{4}-\d{2}-\d{2})", RegexOptions.IgnoreCase)]
    private static partial Regex Event6008TimeRegex();

    private static readonly (string Channel, string Filter)[] PreCrashChannels =
    [
        ("System", "*[System[(Level=1 or Level=2 or Level=3) and not(EventID=41 or EventID=6005 or EventID=6006 or EventID=6008 or EventID=10016)]]"),
        ("Application", "*[System[(Level=1 or Level=2)]]"),
        ("Microsoft-Windows-Kernel-PnP/Configuration", "*[System[(Level=1 or Level=2 or Level=3)]]"),
        ("Microsoft-Windows-Kernel-Power/Thermal-Operational", "*[System[(Level=1 or Level=2 or Level=3)]]")
    ];

    public Task<ProbeResult> RunAsync(ProbeContext context, CancellationToken cancellationToken = default)
    {
        var sw = Stopwatch.StartNew();
        var warnings = new List<string>();

        const string systemFilter =
            "*[System[(EventID=41 or EventID=1074 or EventID=6005 or EventID=6006 or EventID=6008 or EventID=1001 or EventID=37 or EventID=86 or EventID=87)]]";

        var (anchorEvents, warning) = ProbeHelpers.QueryEventLog("System", systemFilter, context.WindowHours, maxEvents: 50);
        if (warning != null) warnings.Add(warning);

        var enrichedAnchors = anchorEvents.Select(EnrichKernelPower41).ToList();
        var crashAnchors = CollectCrashAnchors(enrichedAnchors);

        // Sweep 15 minutes before each unexpected shutdown/BugCheck across multiple Windows channels
        var preCrashEvents = new List<DiagnosticEvent>();
        var seenIds = new HashSet<string>(enrichedAnchors.Select(e => e.Id));

        foreach (var anchorUtc in crashAnchors.Take(3))
        {
            var startUtc = anchorUtc.AddMinutes(-15);
            var endUtc = anchorUtc.AddMinutes(1);

            foreach (var (channel, filter) in PreCrashChannels)
            {
                var (swept, _) = ProbeHelpers.QueryEventLogRange(channel, filter, startUtc, endUtc, maxEvents: 25);
                foreach (var ev in swept)
                {
                    if (!seenIds.Add(ev.Id)) continue;

                    double leadSecs = DateTimeOffset.TryParse(ev.Timestamp, out var evUtc)
                        ? Math.Round((anchorUtc - evUtc).TotalSeconds)
                        : 0;

                    string leadTag = leadSecs >= 0
                        ? $"[Pre-Crash -{FormatLead(leadSecs)}]"
                        : $"[Near Crash +{FormatLead(Math.Abs(leadSecs))}]";

                    var meta = new Dictionary<string, object?>(ev.Metadata ?? new Dictionary<string, object?>())
                    {
                        ["preCrashLeadSeconds"] = leadSecs,
                        ["anchorTimestamp"] = anchorUtc.ToString("O")
                    };

                    preCrashEvents.Add(ev with
                    {
                        Message = $"{leadTag} {ev.Message}",
                        Metadata = meta
                    });
                }
            }
        }

        var allEvents = enrichedAnchors
            .Concat(preCrashEvents.Take(35))
            .OrderByDescending(e => e.Timestamp)
            .ToList();

        int unexpectedCount = enrichedAnchors.Count(e => e.EventId is 41 or 6008);
        int plannedCount = enrichedAnchors.Count(e => e.EventId == 1074);
        int bugCheckCount = enrichedAnchors.Count(e => e.EventId == 1001 && e.Source.Contains("BugCheck", StringComparison.OrdinalIgnoreCase));
        int thermalCount = enrichedAnchors.Count(e => e.EventId is 86 or 87 or 37);

        var latestKp41 = enrichedAnchors.FirstOrDefault(e => e.EventId == 41 && e.Source.Contains("Kernel-Power", StringComparison.OrdinalIgnoreCase));
        string? bugcheckHex = latestKp41?.Metadata?.GetValueOrDefault("bugcheckHex")?.ToString();

        var latestRestart = enrichedAnchors.FirstOrDefault(e => e.EventId is 41 or 1074 or 6008 or 1001);
        var systemConfig = ProbeHelpers.ReadSystemConfigState();

        sw.Stop();
        return Task.FromResult(new ProbeResult
        {
            ProbeId = ProbeId,
            Status = warnings.Count > 0 && allEvents.Count == 0 ? "partial" : "ok",
            RequiresAdmin = RequiresAdmin,
            CollectedAsAdmin = context.IsElevated,
            DurationMs = sw.ElapsedMilliseconds,
            Summary = new Dictionary<string, object?>
            {
                ["unexpectedShutdownCount"] = unexpectedCount,
                ["plannedRestartCount"] = plannedCount,
                ["bugCheckCount"] = bugCheckCount,
                ["thermalWarningCount"] = thermalCount,
                ["preCrashClueCount"] = preCrashEvents.Count,
                ["kernelPowerBugcheckHex"] = bugcheckHex,
                ["latestRestartSummary"] = latestRestart?.Message,
                ["crashDumpEnabled"] = systemConfig.GetValueOrDefault("crashDumpEnabled"),
                ["crashDumpConfig"] = systemConfig.GetValueOrDefault("crashDumpConfig"),
                ["fastStartupEnabled"] = systemConfig.GetValueOrDefault("fastStartupEnabled"),
                ["pendingWindowsUpdateReboot"] = systemConfig.GetValueOrDefault("pendingWindowsUpdateReboot")
            },
            Events = allEvents,
            Warnings = warnings.Count > 0 ? warnings : null
        });
    }

    private static DiagnosticEvent EnrichKernelPower41(DiagnosticEvent ev)
    {
        if (ev.EventId != 41 || !ev.Source.Contains("Kernel-Power", StringComparison.OrdinalIgnoreCase) || ev.Metadata == null)
        {
            return ev;
        }

        string? rawCode = ev.Metadata.GetValueOrDefault("BugcheckCode")?.ToString();
        string bugcheckHex = uint.TryParse(rawCode, out uint codeVal) ? $"0x{codeVal:X8}" : (rawCode ?? "unknown");
        string sleepInProgress = ev.Metadata.GetValueOrDefault("SleepInProgress")?.ToString() ?? "unknown";
        string powerButtonTs = ev.Metadata.GetValueOrDefault("PowerButtonTimestamp")?.ToString() ?? "0";
        string p1 = ev.Metadata.GetValueOrDefault("BugcheckParameter1")?.ToString() ?? "0";

        var meta = new Dictionary<string, object?>(ev.Metadata)
        {
            ["bugcheckHex"] = bugcheckHex
        };

        string interpretation = codeVal == 0
            ? "BugcheckCode=0x00000000 (no Windows BSOD code recorded before power dropped)"
            : $"BugcheckCode={bugcheckHex} Param1={p1} (Windows kernel stop code recorded)";

        return ev with
        {
            Message = $"{ev.Message} [{interpretation}; SleepInProgress={sleepInProgress}; PowerButtonTimestamp={powerButtonTs}]",
            Metadata = meta
        };
    }

    private static List<DateTimeOffset> CollectCrashAnchors(List<DiagnosticEvent> anchors)
    {
        var list = new List<DateTimeOffset>();

        foreach (var ev in anchors)
        {
            if (ev.EventId == 6008)
            {
                var parsed6008 = TryParseEvent6008ShutdownTime(ev);
                if (parsed6008.HasValue)
                {
                    AddIfDistinct(list, parsed6008.Value);
                    continue;
                }
            }

            if (ev.EventId is 41 or 6008 or 1001 && DateTimeOffset.TryParse(ev.Timestamp, out var ts))
            {
                AddIfDistinct(list, ts);
            }
        }

        return list;
    }

    private static void AddIfDistinct(List<DateTimeOffset> list, DateTimeOffset candidate)
    {
        if (!list.Any(existing => Math.Abs((existing - candidate).TotalMinutes) < 5))
        {
            list.Add(candidate);
        }
    }

    private static DateTimeOffset? TryParseEvent6008ShutdownTime(DiagnosticEvent ev)
    {
        if (ev.Metadata != null &&
            ev.Metadata.TryGetValue("param0", out var tObj) &&
            ev.Metadata.TryGetValue("param1", out var dObj))
        {
            string combined = $"{dObj} {tObj}";
            if (DateTime.TryParse(combined, CultureInfo.CurrentCulture, DateTimeStyles.AssumeLocal, out var localDt))
            {
                return new DateTimeOffset(localDt).ToUniversalTime();
            }
        }

        var match = Event6008TimeRegex().Match(ev.Message);
        if (match.Success)
        {
            string combined = $"{match.Groups[2].Value} {match.Groups[1].Value}";
            if (DateTime.TryParse(combined, CultureInfo.CurrentCulture, DateTimeStyles.AssumeLocal, out var localDt))
            {
                return new DateTimeOffset(localDt).ToUniversalTime();
            }
        }

        return null;
    }

    private static string FormatLead(double seconds)
    {
        if (seconds < 60) return $"{seconds:0}s";
        int mins = (int)(seconds / 60);
        int rem = (int)(seconds % 60);
        return $"{mins}m{rem:00}s";
    }
}
