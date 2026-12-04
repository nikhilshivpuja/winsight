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
        DateTime cutoffUtc = DateTime.UtcNow.AddHours(-Math.Max(1, context.WindowHours));

        // 1. Separate Application Event IDs cleanly so noisy Event 1001 WER entries never inflate or crowd out Event 1000 APPCRASH
        var (crash1000Events, crashWarn) = ProbeHelpers.QueryEventLog(
            "Application",
            "*[System[EventID=1000]]",
            context.WindowHours,
            maxEvents: 80);
        if (crashWarn != null) warnings.Add(crashWarn);

        var (hang1002Events, hangWarn) = ProbeHelpers.QueryEventLog(
            "Application",
            "*[System[EventID=1002]]",
            context.WindowHours,
            maxEvents: 30);
        if (hangWarn != null) warnings.Add(hangWarn);

        var (wer1001Events, werWarn) = ProbeHelpers.QueryEventLog(
            "Application",
            "*[System[EventID=1001]]",
            context.WindowHours,
            maxEvents: 30);
        if (werWarn != null) warnings.Add(werWarn);

        // Bucket Event 1000 crashes by faulting executable name and track faulting modules per exe
        var bucketMap = new Dictionary<string, CrashBucketAccumulator>(StringComparer.OrdinalIgnoreCase);
        foreach (var ev in crash1000Events)
        {
            string exe = ProbeHelpers.ExtractFaultingExecutable(ev) ?? "unknown.exe";
            string? mod = ProbeHelpers.ExtractFaultingModule(ev);
            if (!bucketMap.TryGetValue(exe, out var acc))
            {
                acc = new CrashBucketAccumulator(exe, ev.Timestamp);
                bucketMap[exe] = acc;
            }
            acc.Count += 1;
            if (string.CompareOrdinal(ev.Timestamp, acc.LatestTimestamp) > 0)
            {
                acc.LatestTimestamp = ev.Timestamp;
            }
            if (!string.IsNullOrWhiteSpace(mod))
            {
                acc.ModuleCounts[mod] = acc.ModuleCounts.GetValueOrDefault(mod, 0) + 1;
            }
        }

        var orderedBuckets = bucketMap.Values
            .OrderByDescending(b => b.Count)
            .ThenByDescending(b => b.LatestTimestamp)
            .Select(b =>
            {
                List<string>? topModules = b.ModuleCounts.Count > 0
                    ? b.ModuleCounts
                        .OrderByDescending(m => m.Value)
                        .ThenBy(m => m.Key, StringComparer.OrdinalIgnoreCase)
                        .Take(5)
                        .Select(m => $"{m.Key} ({m.Value})")
                        .ToList()
                    : null;

                return new CrashBucket(
                    b.Executable,
                    b.Count,
                    crash1000Events.Count > 0
                        ? (int)Math.Round(b.Count * 100.0 / crash1000Events.Count)
                        : 0,
                    b.LatestTimestamp,
                    topModules);
            })
            .ToList();

        string? concentrationSummary = BuildCrashConcentrationSummary(crash1000Events.Count, orderedBuckets);

        events.AddRange(crash1000Events);
        events.AddRange(hang1002Events);
        // Include only up to 5 non-fatal WER 1001 samples so they never flood receipts
        events.AddRange(wer1001Events.Take(5));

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

        // User-readable local crash dumps (%LOCALAPPDATA%\CrashDumps) + explicit ACL inspection of WER\ReportArchive
        string localCrashDumpsDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "CrashDumps");
        int localCrashDumpCount = ProbeHelpers.CollectRecentDumpEvents(
            events,
            warnings,
            cutoffUtc,
            [(localCrashDumpsDir, "LocalAppData:CrashDumps")]);

        var (werFoldersSeen, werReadable, werAccessDenied) =
            ProbeHelpers.InspectWerReportArchive(cutoffUtc, events, warnings);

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
                ["appCrash1000Count"] = crash1000Events.Count,
                ["appHang1002Count"] = hang1002Events.Count,
                ["werReport1001Count"] = wer1001Events.Count,
                ["crashBuckets"] = orderedBuckets.Take(10).ToList(),
                ["crashConcentrationSummary"] = concentrationSummary,
                ["systemDriverOrTdrCount"] = sysTdr.Count,
                ["pnpDriverEventCount"] = pnpEvents.Count,
                ["biometricsEventCount"] = bioEvents.Count,
                ["printServiceEventCount"] = printEvents.Count,
                ["localCrashDumpCount"] = localCrashDumpCount,
                ["werArchiveTotalFoldersSeen"] = werFoldersSeen,
                ["werArchiveReadableReports"] = werReadable,
                ["werArchiveAccessDeniedFolders"] = werAccessDenied
            },
            Events = events.OrderByDescending(e => e.Timestamp).ToList(),
            Warnings = warnings.Count > 0 ? warnings : null
        });
    }

    private sealed class CrashBucketAccumulator(string executable, string latestTimestamp)
    {
        public string Executable { get; } = executable;
        public int Count { get; set; }
        public string LatestTimestamp { get; set; } = latestTimestamp;
        public Dictionary<string, int> ModuleCounts { get; } = new(StringComparer.OrdinalIgnoreCase);
    }

    private sealed record CrashBucket(
        string executable,
        int count,
        int percentage,
        string latestTimestamp,
        IReadOnlyList<string>? modules = null);

    private static string? BuildCrashConcentrationSummary(int total, List<CrashBucket> buckets)
    {
        if (total == 0 || buckets.Count == 0) return null;

        var top = buckets[0];
        int topCount = top.count;
        int pct = top.percentage;
        string topExe = top.executable;
        int otherApps = buckets.Count - 1;

        if (otherApps == 0)
        {
            return $"{topExe} accounts for all {total} Event 1000 crash(es).";
        }

        if (topCount >= 2 && pct >= 45)
        {
            bool allOthersSingle = buckets.Skip(1).All(b => b.count == 1);
            if (allOthersSingle)
            {
                return $"{topExe} accounts for {topCount} of {total} Event 1000 crashes ({pct}%), alongside {otherApps} other app(s) crashing once each.";
            }

            var runners = buckets
                .Skip(1)
                .Take(2)
                .Select(b => $"{b.executable} ({b.count})")
                .ToList();
            int remaining = Math.Max(0, otherApps - runners.Count);
            string extra = remaining > 0 ? $", and {remaining} other app(s)" : "";
            return $"{topExe} accounts for {topCount} of {total} Event 1000 crashes ({pct}%), followed by {string.Join(", ", runners)}{extra}.";
        }

        var topList = string.Join(", ", buckets.Take(3).Select(b => $"{b.executable} ({b.count})"));
        return $"{total} Event 1000 crashes spread across {buckets.Count} executables ({topList}).";
    }
}
