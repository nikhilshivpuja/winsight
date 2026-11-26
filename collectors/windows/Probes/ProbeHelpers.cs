using System.Diagnostics;
using System.Diagnostics.Eventing.Reader;
using System.Management;
using System.Runtime.Versioning;
using WinSight.Collector.Models;

namespace WinSight.Collector.Probes;

[SupportedOSPlatform("windows")]
internal static class ProbeHelpers
{
    public static (List<DiagnosticEvent> Events, string? AccessWarning) QueryEventLog(
        string channel,
        string? queryFilter,
        int windowHours,
        int maxEvents = 40)
    {
        var events = new List<DiagnosticEvent>();
        long msBack = (long)windowHours * 3600L * 1000L;
        string timeFilter = $"*[System[TimeCreated[timediff(@SystemTime) <= {msBack}]]]";
        string fullQuery = string.IsNullOrWhiteSpace(queryFilter)
            ? timeFilter
            : $"{timeFilter} and {queryFilter}";

        try
        {
            var logQuery = new EventLogQuery(channel, PathType.LogName, fullQuery)
            {
                ReverseDirection = true
            };

            using var reader = new EventLogReader(logQuery);
            EventRecord? record;
            while (events.Count < maxEvents && (record = reader.ReadEvent()) != null)
            {
                using (record)
                {
                    string message = SafeFormatDescription(record);
                    events.Add(new DiagnosticEvent
                    {
                        Id = $"{channel}:{record.RecordId ?? 0}",
                        Timestamp = (record.TimeCreated?.ToUniversalTime() ?? DateTime.UtcNow).ToString("O"),
                        Source = record.ProviderName ?? channel,
                        Channel = channel,
                        EventId = record.Id,
                        Level = MapLevel(record.Level),
                        Message = Truncate(message, 600)
                    });
                }
            }

            return (events, null);
        }
        catch (UnauthorizedAccessException)
        {
            return (events, $"Access denied reading '{channel}'.");
        }
        catch (EventLogNotFoundException)
        {
            return (events, $"Log channel '{channel}' not found on this Windows edition.");
        }
        catch (Exception ex)
        {
            return (events, $"Could not query '{channel}': {ex.Message}");
        }
    }

    public static List<Dictionary<string, object?>> QueryWmi(string wql, string scopePath = @"root\cimv2")
    {
        var rows = new List<Dictionary<string, object?>>();
        using var searcher = new ManagementObjectSearcher(scopePath, wql);
        searcher.Options.Timeout = TimeSpan.FromSeconds(6);

        foreach (ManagementBaseObject obj in searcher.Get())
        {
            using (obj)
            {
                var row = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
                foreach (PropertyData prop in obj.Properties)
                {
                    row[prop.Name] = prop.Value;
                }
                rows.Add(row);
            }
        }
        return rows;
    }

    public static async Task<(int ExitCode, string StdOut, string StdErr)> RunCommandAsync(
        string fileName,
        string arguments,
        int timeoutMs = 15000,
        CancellationToken cancellationToken = default)
    {
        using var proc = new Process
        {
            StartInfo = new ProcessStartInfo
            {
                FileName = fileName,
                Arguments = arguments,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true
            }
        };

        proc.Start();
        var stdOutTask = proc.StandardOutput.ReadToEndAsync(cancellationToken);
        var stdErrTask = proc.StandardError.ReadToEndAsync(cancellationToken);

        using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        cts.CancelAfter(timeoutMs);

        try
        {
            await proc.WaitForExitAsync(cts.Token);
        }
        catch (OperationCanceledException)
        {
            try { proc.Kill(entireProcessTree: true); } catch { /* ignore */ }
            return (-1, string.Empty, "Command timed out.");
        }

        return (proc.ExitCode, await stdOutTask, await stdErrTask);
    }

    private static string SafeFormatDescription(EventRecord record)
    {
        try
        {
            var desc = record.FormatDescription();
            if (!string.IsNullOrWhiteSpace(desc))
            {
                return desc.Replace("\r\n", " ").Replace("\n", " ").Trim();
            }
        }
        catch
        {
            // Fallback to event properties if provider message DLL is unavailable.
        }

        if (record.Properties.Count > 0)
        {
            var parts = record.Properties
                .Select(p => p.Value?.ToString())
                .Where(s => !string.IsNullOrWhiteSpace(s));
            return string.Join(" | ", parts);
        }

        return $"Event ID {record.Id} from {record.ProviderName}";
    }

    private static string MapLevel(byte? level) => level switch
    {
        1 => "critical",
        2 => "error",
        3 => "warning",
        _ => "info"
    };

    private static string Truncate(string input, int maxLen) =>
        input.Length <= maxLen ? input : input[..maxLen] + "...";
}
