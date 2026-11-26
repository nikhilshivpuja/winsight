using System.Buffers.Binary;
using System.Diagnostics;
using System.Runtime.Versioning;
using Microsoft.Win32;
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

        string windowsDir = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        string minidumpDir = Path.Combine(windowsDir, "Minidump");
        string liveKernelDir = Path.Combine(windowsDir, "LiveKernelReports");
        string dumpSetting = DescribeCrashControlSetting();

        if (!context.IsElevated)
        {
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
                        ["reason"] = "Administrator permission required to inspect C:\\Windows\\Minidump.",
                        ["crashDumpConfig"] = dumpSetting
                    },
                    Events = events,
                    Warnings = new List<string> { "Minidump folder requires elevation." }
                });
            }
        }

        var cutoffUtc = DateTimeOffset.UtcNow.AddHours(-context.WindowHours).UtcDateTime;
        int minidumpCount = ScanDumpDirectory(minidumpDir, SearchOption.TopDirectoryOnly, "WindowsMinidump", "C:\\Windows\\Minidump", cutoffUtc, events, warnings);
        int liveKernelCount = ScanDumpDirectory(liveKernelDir, SearchOption.AllDirectories, "LiveKernelReport", "C:\\Windows\\LiveKernelReports", cutoffUtc, events, warnings);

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
                ["recentDumpCount"] = minidumpCount,
                ["liveKernelReportCount"] = liveKernelCount,
                ["bugCheckEventCount"] = bugChecks.Count,
                ["crashDumpConfig"] = dumpSetting
            },
            Events = events.OrderByDescending(e => e.Timestamp).ToList(),
            Warnings = warnings.Count > 0 ? warnings : null
        });
    }

    private static int ScanDumpDirectory(
        string dirPath,
        SearchOption option,
        string source,
        string channel,
        DateTime cutoffUtc,
        List<DiagnosticEvent> events,
        List<string> warnings)
    {
        if (!Directory.Exists(dirPath)) return 0;

        try
        {
            var files = new DirectoryInfo(dirPath)
                .GetFiles("*.dmp", option)
                .Where(f => f.LastWriteTimeUtc >= cutoffUtc)
                .OrderByDescending(f => f.LastWriteTimeUtc)
                .Take(10)
                .ToList();

            foreach (var file in files)
            {
                var header = TryReadDumpHeader(file.FullName);
                string relName = Path.GetRelativePath(dirPath, file.FullName);
                events.Add(new DiagnosticEvent
                {
                    Id = $"dmp:{source}:{relName}",
                    Timestamp = new DateTimeOffset(file.LastWriteTimeUtc, TimeSpan.Zero).ToString("O"),
                    Source = source,
                    Channel = channel,
                    Level = "critical",
                    Message = header is not null
                        ? $"Dump {relName}: BugCheck {header.BugCheckHex} (Params: {header.ParamsSummary})"
                        : $"Live/crash dump {relName} ({file.Length / 1024} KB)"
                });
            }

            return files.Count;
        }
        catch (UnauthorizedAccessException)
        {
            warnings.Add($"Access denied scanning {channel}.");
        }
        catch (Exception ex)
        {
            warnings.Add($"Error scanning {channel}: {ex.Message}");
        }

        return 0;
    }

    private static string DescribeCrashControlSetting()
    {
        try
        {
            using var key = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\CrashControl");
            if (key == null) return "unknown";
            int enabled = Convert.ToInt32(key.GetValue("CrashDumpEnabled", -1));
            return enabled switch
            {
                0 => "Disabled (0) - Windows is configured not to save crash dumps",
                1 => "Complete Memory Dump (1)",
                2 => "Kernel Memory Dump (2)",
                3 => "Small Memory Dump 256KB (3)",
                7 => "Automatic Memory Dump (7)",
                _ => $"Code {enabled}"
            };
        }
        catch
        {
            return "unknown";
        }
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
