using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.Versioning;
using System.Security.Principal;
using System.Text.Json;
using System.Text.Json.Serialization;
using WinSight.Collector.Models;
using WinSight.Collector.Probes;

namespace WinSight.Collector;

[SupportedOSPlatform("windows")]
internal static class Program
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        WriteIndented = false
    };

    public static async Task<int> Main(string[] args)
    {
        var parsed = ParseArgs(args);

        if (parsed.ShowHelp)
        {
            Console.WriteLine("Usage: WinSight.Collector [--probes id1,id2] [--window-hours 24] [--target-time ISO] [--snapshot] [--out path]");
            return 0;
        }

        if (parsed.SnapshotOnly)
        {
            var snapshot = await LivePerformanceProbe.CaptureLiveSnapshotAsync(topCount: 5);
            await WriteOutputAsync(JsonSerializer.Serialize(snapshot, JsonOptions), parsed.OutputPath);
            return 0;
        }

        bool isElevated = IsAdministrator();
        var context = new ProbeContext(parsed.WindowHours, parsed.TargetTime, isElevated);
        var registry = CreateRegistry();

        var selectedIds = parsed.Probes.Count > 0
            ? parsed.Probes
            : registry.Keys.ToList();

        var tasks = selectedIds.Select(async probeId =>
        {
            if (!registry.TryGetValue(probeId, out var probe))
            {
                return new ProbeResult
                {
                    ProbeId = probeId,
                    Status = "unsupported",
                    RequiresAdmin = false,
                    CollectedAsAdmin = isElevated,
                    DurationMs = 0,
                    Summary = new Dictionary<string, object?> { ["reason"] = $"Unknown probe '{probeId}'." },
                    Events = new List<DiagnosticEvent>()
                };
            }

            return await probe.RunAsync(context);
        });

        var results = (await Task.WhenAll(tasks)).ToList();

        var response = new CollectorResponse
        {
            OsVersion = Environment.OSVersion.VersionString,
            MachineContext = await CollectMachineContextAsync(),
            HardwareProfile = ProbeHelpers.CollectHardwareProfile(),
            CollectedAt = DateTimeOffset.UtcNow.ToString("O"),
            Elevated = isElevated,
            Results = results
        };

        await WriteOutputAsync(JsonSerializer.Serialize(response, JsonOptions), parsed.OutputPath);
        return 0;
    }

    private static Dictionary<string, IProbe> CreateRegistry()
    {
        IProbe[] probes =
        [
            new RestartEventsProbe(),
            new ReliabilityRecordsProbe(),
            new WindowsUpdateHistoryProbe(),
            new MinidumpMetadataProbe(),
            new SleepBatteryReportProbe(),
            new WakeTimersProbe(),
            new LivePerformanceProbe(),
            new BootPerformanceProbe(),
            new AppDeviceCrashesProbe(),
            new PredictiveHealthProbe(),
            new StorageUsbHealthProbe(),
            new GamingDiagnosticsProbe(),
            new HardwareInventoryProbe()
        ];

        return probes.ToDictionary(p => p.ProbeId, StringComparer.OrdinalIgnoreCase);
    }

    private static async Task WriteOutputAsync(string json, string? outputPath)
    {
        if (!string.IsNullOrWhiteSpace(outputPath))
        {
            var dir = Path.GetDirectoryName(outputPath);
            if (!string.IsNullOrEmpty(dir))
            {
                Directory.CreateDirectory(dir);
            }
            await File.WriteAllTextAsync(outputPath, json);
            return;
        }

        Console.WriteLine(json);
    }

    private static bool IsAdministrator()
    {
        using var identity = WindowsIdentity.GetCurrent();
        var principal = new WindowsPrincipal(identity);
        return principal.IsInRole(WindowsBuiltInRole.Administrator);
    }

    private static async Task<MachineContext> CollectMachineContextAsync()
    {
        string? userSid = null;
        try
        {
            using var identity = WindowsIdentity.GetCurrent();
            userSid = identity.User?.Value;
        }
        catch
        {
            // Ignore SID lookup errors.
        }

        var localIps = new List<string>();
        var macs = new List<string>();

        try
        {
            foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (nic.OperationalStatus != OperationalStatus.Up)
                {
                    continue;
                }

                var mac = nic.GetPhysicalAddress().ToString();
                if (!string.IsNullOrWhiteSpace(mac) && mac.Length == 12)
                {
                    macs.Add(string.Join(":", Enumerable.Range(0, 6).Select(i => mac.Substring(i * 2, 2))));
                }

                foreach (var addr in nic.GetIPProperties().UnicastAddresses)
                {
                    if (addr.Address.AddressFamily == AddressFamily.InterNetwork)
                    {
                        localIps.Add(addr.Address.ToString());
                    }
                }
            }
        }
        catch
        {
            // Ignore network interface enumeration errors.
        }

        string? wifiSsid = null;
        try
        {
            var (code, wlanOut, _) = await ProbeHelpers.RunCommandAsync("netsh", "wlan show interfaces", 2500);
            if (code == 0 && !string.IsNullOrWhiteSpace(wlanOut))
            {
                foreach (var line in wlanOut.Split('\n'))
                {
                    var trimmed = line.Trim();
                    if (trimmed.StartsWith("SSID", StringComparison.OrdinalIgnoreCase) &&
                        !trimmed.StartsWith("BSSID", StringComparison.OrdinalIgnoreCase))
                    {
                        int colon = trimmed.IndexOf(':');
                        if (colon > 0)
                        {
                            var val = trimmed[(colon + 1)..].Trim();
                            if (!string.IsNullOrWhiteSpace(val)) wifiSsid = val;
                            break;
                        }
                    }
                }
            }
        }
        catch
        {
            // Ignore WLAN interface errors.
        }

        return new MachineContext
        {
            Username = Environment.UserName,
            Hostname = Environment.MachineName,
            UserSid = userSid,
            WifiSsid = wifiSsid,
            LocalIps = localIps.Distinct().ToList(),
            MacAddresses = macs.Distinct().ToList()
        };
    }

    private static ParsedArgs ParseArgs(string[] args)
    {
        var probes = new List<string>();
        int windowHours = 24;
        DateTimeOffset? targetTime = null;
        string? outputPath = null;
        bool snapshotOnly = false;
        bool showHelp = false;

        for (int i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--help":
                case "-h":
                    showHelp = true;
                    break;
                case "--snapshot":
                    snapshotOnly = true;
                    break;
                case "--probes" when i + 1 < args.Length:
                    probes.AddRange(args[++i].Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries));
                    break;
                case "--window-hours" when i + 1 < args.Length && int.TryParse(args[++i], out int h):
                    windowHours = Math.Clamp(h, 1, 720);
                    break;
                case "--target-time" when i + 1 < args.Length && DateTimeOffset.TryParse(args[++i], out var dt):
                    targetTime = dt;
                    break;
                case "--out" when i + 1 < args.Length:
                    outputPath = args[++i];
                    break;
            }
        }

        return new ParsedArgs(probes, windowHours, targetTime, outputPath, snapshotOnly, showHelp);
    }

    private sealed record ParsedArgs(
        List<string> Probes,
        int WindowHours,
        DateTimeOffset? TargetTime,
        string? OutputPath,
        bool SnapshotOnly,
        bool ShowHelp
    );
}
