using System.Diagnostics;
using System.Runtime.Versioning;
using System.Xml.Linq;
using WinSight.Collector.Models;

namespace WinSight.Collector.Probes;

[SupportedOSPlatform("windows")]
internal sealed class SleepBatteryReportProbe : IProbe
{
    public string ProbeId => "sleep_battery_report";
    public bool RequiresAdmin => true;

    public async Task<ProbeResult> RunAsync(ProbeContext context, CancellationToken cancellationToken = default)
    {
        var sw = Stopwatch.StartNew();
        var events = new List<DiagnosticEvent>();
        var warnings = new List<string>();
        var summary = new Dictionary<string, object?>();

        string tempDir = Path.Combine(Path.GetTempPath(), $"winsight-pwr-{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDir);

        try
        {
            // 1. Battery Report (works without admin too on laptops with batteries)
            string batteryXmlPath = Path.Combine(tempDir, "battery.xml");
            var (batCode, _, batErr) = await ProbeHelpers.RunCommandAsync(
                "powercfg",
                $"/batteryreport /xml /output \"{batteryXmlPath}\"",
                12000,
                cancellationToken);

            if (batCode == 0 && File.Exists(batteryXmlPath))
            {
                ParseBatteryXml(batteryXmlPath, summary, events);
            }
            else if (!string.IsNullOrWhiteSpace(batErr))
            {
                warnings.Add($"Battery report skipped: {batErr.Trim()}");
            }

            // 2. Sleep Study (requires Admin)
            if (!context.IsElevated)
            {
                warnings.Add("Sleep Study (powercfg /sleepstudy) requires Administrator permission.");
                summary["sleepStudyStatus"] = "requires_admin";
            }
            else
            {
                string sleepXmlPath = Path.Combine(tempDir, "sleepstudy.xml");
                var (sleepCode, _, sleepErr) = await ProbeHelpers.RunCommandAsync(
                    "powercfg",
                    $"/sleepstudy /xml /output \"{sleepXmlPath}\"",
                    15000,
                    cancellationToken);

                if (sleepCode == 0 && File.Exists(sleepXmlPath))
                {
                    ParseSleepStudyXml(sleepXmlPath, summary, events);
                }
                else
                {
                    warnings.Add($"Sleep Study unavailable: {(string.IsNullOrWhiteSpace(sleepErr) ? $"exit {sleepCode}" : sleepErr.Trim())}");
                }
            }
        }
        finally
        {
            try { Directory.Delete(tempDir, recursive: true); } catch { /* ignore cleanup */ }
        }

        sw.Stop();
        string status = !context.IsElevated && events.Count == 0 ? "access_denied" : (warnings.Count > 0 ? "partial" : "ok");

        return new ProbeResult
        {
            ProbeId = ProbeId,
            Status = status,
            RequiresAdmin = RequiresAdmin,
            CollectedAsAdmin = context.IsElevated,
            DurationMs = sw.ElapsedMilliseconds,
            Summary = summary,
            Events = events.OrderByDescending(e => e.Timestamp).ToList(),
            Warnings = warnings.Count > 0 ? warnings : null
        };
    }

    private static void ParseBatteryXml(string path, Dictionary<string, object?> summary, List<DiagnosticEvent> events)
    {
        try
        {
            var doc = XDocument.Load(path);
            var battery = doc.Descendants().FirstOrDefault(e => e.Name.LocalName == "Battery");
            if (battery != null)
            {
                string? designCap = battery.Elements().FirstOrDefault(e => e.Name.LocalName == "DesignCapacity")?.Value;
                string? fullCap = battery.Elements().FirstOrDefault(e => e.Name.LocalName == "FullChargeCapacity")?.Value;
                string? cycleCount = battery.Elements().FirstOrDefault(e => e.Name.LocalName == "CycleCount")?.Value;

                if (double.TryParse(designCap, out double d) && double.TryParse(fullCap, out double f) && d > 0)
                {
                    double healthPct = Math.Round((f / d) * 100.0, 1);
                    summary["batteryHealthPercent"] = healthPct;
                    summary["batteryDesignCapacityMwh"] = d;
                    summary["batteryFullChargeCapacityMwh"] = f;
                    if (!string.IsNullOrWhiteSpace(cycleCount)) summary["batteryCycleCount"] = cycleCount;

                    if (healthPct < 75)
                    {
                        events.Add(new DiagnosticEvent
                        {
                            Id = "bat:wear",
                            Timestamp = DateTimeOffset.UtcNow.ToString("O"),
                            Source = "BatteryReport",
                            Channel = "powercfg/batteryreport",
                            Level = "warning",
                            Message = $"Battery full-charge capacity has degraded to {healthPct}% of original design capacity ({f:0} / {d:0} mWh)."
                        });
                    }
                }
            }
        }
        catch
        {
            // Ignore malformed battery XML.
        }
    }

    private static void ParseSleepStudyXml(string path, Dictionary<string, object?> summary, List<DiagnosticEvent> events)
    {
        try
        {
            var doc = XDocument.Load(path);
            var sessions = doc.Descendants()
                .Where(e => e.Name.LocalName == "Session")
                .TakeLast(15)
                .Reverse()
                .ToList();

            summary["sleepSessionCount"] = sessions.Count;

            foreach (var session in sessions)
            {
                string start = session.Attribute("StartTimeStamp")?.Value ?? DateTimeOffset.UtcNow.ToString("O");
                string duration = session.Attribute("Duration")?.Value ?? "";
                string type = session.Attribute("Type")?.Value ?? "Sleep";
                string drain = session.Attribute("EnergyChange")?.Value ?? "";

                var topOffenders = session.Descendants()
                    .Where(e => e.Name.LocalName is "TopOffender" or "Offender")
                    .Select(o => o.Attribute("Name")?.Value ?? o.Value)
                    .Where(n => !string.IsNullOrWhiteSpace(n))
                    .Distinct()
                    .Take(3)
                    .ToList();

                string offenderNote = topOffenders.Count > 0 ? $" Top wake/drain offenders: {string.Join(", ", topOffenders)}" : "";

                events.Add(new DiagnosticEvent
                {
                    Id = $"sleep:{start}",
                    Timestamp = DateTimeOffset.TryParse(start, out var dt) ? dt.ToUniversalTime().ToString("O") : DateTimeOffset.UtcNow.ToString("O"),
                    Source = "SleepStudy",
                    Channel = "powercfg/sleepstudy",
                    Level = topOffenders.Count > 0 ? "warning" : "info",
                    Message = $"Power session [{type}] duration={duration} energyChange={drain}.{offenderNote}"
                });
            }
        }
        catch
        {
            // Ignore malformed sleepstudy XML.
        }
    }
}
