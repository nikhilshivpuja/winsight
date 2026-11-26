using System.Buffers.Binary;
using System.Diagnostics;
using System.Runtime.Versioning;
using WinSight.Collector.Models;

namespace WinSight.Collector.Probes;

[SupportedOSPlatform("windows")]
internal sealed class MinidumpMetadataProbe : IProbe
{
    public string ProbeId => "minidump_metadata";
    public bool RequiresAdmin => true;

    public Task<ProbeResult> RunAsync(ProbeContext context, CancellationToken cancellationToken = default)
    {
        var sw = Stopwatch.StartNew();
        var events = new List<DiagnosticEvent>();
        var warnings = new List<string>();

        string minidumpDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.Windows),
            "Minidump");

        if (!context.IsElevated)
        {
            // Check if directory is readable as standard user; typically protected by default.
            try
            {
                if (Directory.Exists(minidumpDir))
                {
                    _ = Directory.GetFiles(minidumpDir, "*.dmp");
                }
            }
            catch (UnauthorizedAccessException)
            {
                sw.Stop();
                return Task.FromResult(new ProbeResult
                {
                    ProbeId = ProbeId,
                    Status = "access_denied",
                    RequiresAdmin = RequiresAdmin,
                    CollectedAsAdmin = false,
                    DurationMs = sw.ElapsedMilliseconds,
                    Summary = new Dictionary<string, object?>
                    {
                        ["reason"] = "Administrator permission required to inspect C:\\Windows\\Minidump."
                    },
                    Events = events,
                    Warnings = new List<string> { "Minidump folder requires elevation." }
                });
            }
        }

        int dumpCount = 0;
        var cutoff = DateTimeOffset.UtcNow.AddHours(-context.WindowHours);

        if (Directory.Exists(minidumpDir))
        {
            try
            {
                var files = new DirectoryInfo(minidumpDir)
                    .GetFiles("*.dmp")
                    .Where(f => f.LastWriteTimeUtc >= cutoff.UtcDateTime)
                    .OrderByDescending(f => f.LastWriteTimeUtc)
                    .Take(10)
                    .ToList();

                dumpCount = files.Count;

                foreach (var file in files)
                {
                    var header = TryReadDumpHeader(file.FullName);
                    events.Add(new DiagnosticEvent
                    {
                        Id = $"dmp:{file.Name}",
                        Timestamp = new DateTimeOffset(file.LastWriteTimeUtc, TimeSpan.Zero).ToString("O"),
                        Source = "WindowsMinidump",
                        Channel = "C:\\Windows\\Minidump",
                        Level = "critical",
                        Message = header is not null
                            ? $"Crash dump {file.Name}: BugCheck {header.BugCheckHex} (Params: {header.ParamsSummary})"
                            : $"Crash dump {file.Name} ({file.Length / 1024} KB)"
                    });
                }
            }
            catch (UnauthorizedAccessException)
            {
                warnings.Add("Access denied reading minidump files.");
            }
            catch (Exception ex)
            {
                warnings.Add($"Error scanning minidumps: {ex.Message}");
            }
        }

        // Also check BugCheck 1001 events which often hold the BugCheck code & dump path even when dump reading fails
        var (bugChecks, bcWarn) = ProbeHelpers.QueryEventLog(
            "System",
            "*[System[Provider[@Name='Microsoft-Windows-WER-SystemErrorReporting'] or (EventID=1001)]]",
            context.WindowHours,
            maxEvents: 15);
        if (bcWarn != null) warnings.Add(bcWarn);
        events.AddRange(bugChecks);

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
                ["minidumpDirectoryExists"] = Directory.Exists(minidumpDir),
                ["recentDumpCount"] = dumpCount,
                ["bugCheckEventCount"] = bugChecks.Count
            },
            Events = events.OrderByDescending(e => e.Timestamp).ToList(),
            Warnings = warnings.Count > 0 ? warnings : null
        });
    }

    private sealed record DumpHeaderInfo(string BugCheckHex, string ParamsSummary);

    private static DumpHeaderInfo? TryReadDumpHeader(string path)
    {
        try
        {
            using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            Span<byte> header = stackalloc byte[128];
            int read = fs.Read(header);
            if (read < 88) return null;

            string sig = System.Text.Encoding.ASCII.GetString(header[..8]);
            if (sig == "PAGEDU64")
            {
                uint code = BinaryPrimitives.ReadUInt32LittleEndian(header.Slice(0x38, 4));
                ulong p1 = BinaryPrimitives.ReadUInt64LittleEndian(header.Slice(0x40, 8));
                ulong p2 = BinaryPrimitives.ReadUInt64LittleEndian(header.Slice(0x48, 8));
                return new DumpHeaderInfo($"0x{code:X8}", $"0x{p1:X}, 0x{p2:X}");
            }
            if (sig == "PAGEDUMP")
            {
                uint code = BinaryPrimitives.ReadUInt32LittleEndian(header.Slice(0x38, 4));
                uint p1 = BinaryPrimitives.ReadUInt32LittleEndian(header.Slice(0x3C, 4));
                uint p2 = BinaryPrimitives.ReadUInt32LittleEndian(header.Slice(0x40, 4));
                return new DumpHeaderInfo($"0x{code:X8}", $"0x{p1:X}, 0x{p2:X}");
            }
        }
        catch
        {
            // Ignore unreadable dump headers.
        }
        return null;
    }
}
