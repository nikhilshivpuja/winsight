using System.Diagnostics;
using System.Management;
using System.Runtime.Versioning;
using WinSight.Collector.Models;

namespace WinSight.Collector.Probes;

[SupportedOSPlatform("windows")]
internal sealed class ReliabilityRecordsProbe : IProbe
{
    public string ProbeId => "reliability_records";
    public bool RequiresAdmin => false;

    public Task<ProbeResult> RunAsync(ProbeContext context, CancellationToken cancellationToken = default)
    {
        var sw = Stopwatch.StartNew();
        var events = new List<DiagnosticEvent>();
        var warnings = new List<string>();

        try
        {
            var cutoff = DateTime.UtcNow.AddHours(-context.WindowHours);
            var dmtfCutoff = ManagementDateTimeConverter.ToDmtfDateTime(cutoff);
            string wql = $"SELECT RecordNumber, TimeGenerated, SourceName, EventIdentifier, ProductName, Message FROM Win32_ReliabilityRecords WHERE TimeGenerated >= '{dmtfCutoff}'";

            var rows = ProbeHelpers.QueryWmi(wql);
            foreach (var row in rows.Take(40))
            {
                string timeStr = DateTime.UtcNow.ToString("O");
                if (row.TryGetValue("TimeGenerated", out var rawTime) && rawTime is string dmtf && !string.IsNullOrEmpty(dmtf))
                {
                    try
                    {
                        timeStr = ManagementDateTimeConverter.ToDateTime(dmtf).ToUniversalTime().ToString("O");
                    }
                    catch { /* keep fallback */ }
                }

                string source = row.GetValueOrDefault("SourceName")?.ToString() ?? "ReliabilityMonitor";
                string product = row.GetValueOrDefault("ProductName")?.ToString() ?? "";
                string msg = row.GetValueOrDefault("Message")?.ToString() ?? product;
                int? eventId = row.GetValueOrDefault("EventIdentifier") is IConvertible c ? Convert.ToInt32(c) : null;

                string level = msg.Contains("stopped working", StringComparison.OrdinalIgnoreCase) ||
                               msg.Contains("shut down unexpectedly", StringComparison.OrdinalIgnoreCase)
                    ? "error"
                    : "info";

                events.Add(new DiagnosticEvent
                {
                    Id = $"rel:{row.GetValueOrDefault("RecordNumber") ?? events.Count}",
                    Timestamp = timeStr,
                    Source = source,
                    Channel = "Win32_ReliabilityRecords",
                    EventId = eventId,
                    Level = level,
                    Message = string.IsNullOrWhiteSpace(product) ? msg : $"{product}: {msg}"
                });
            }
        }
        catch (Exception ex)
        {
            warnings.Add($"Reliability Monitor query failed: {ex.Message}");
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
                ["recordCount"] = events.Count
            },
            Events = events,
            Warnings = warnings.Count > 0 ? warnings : null
        });
    }
}
