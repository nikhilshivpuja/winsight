using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text.RegularExpressions;
using Microsoft.Win32;
using WinSight.Collector.Models;

namespace WinSight.Collector.Probes;

[SupportedOSPlatform("windows")]
internal sealed class GamingDiagnosticsProbe : IProbe
{
    public string ProbeId => "gaming_diagnostics";
    public bool RequiresAdmin => false;

    private static readonly Regex GamingModuleOrCrashRegex = new(
        @"(d3d11|d3d12|dxgi|vulkan-1|opengl32|nvlddmkm|nvwgf2umx|amdkmdag|aticfx64|amdxc64|igd10iumd|igdkmd|physx|unreal|unityplayer|steam|epicgames|riot|valorant|fortnite|apex|cs2|cyberpunk|eldenring|easyanticheat|battleye|beservice|vgk|vgc|vanguard|fairfight|ricochet|xigncode|dx12|dx11|shader)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly Regex AntiCheatServiceRegex = new(
        @"(EasyAntiCheat|BEService|BattlEye|vgk|vgc|Vanguard|FairFight|ACE-BASE|XignCode|GameGuard|nProtect|Ricochet)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    public async Task<ProbeResult> RunAsync(ProbeContext context, CancellationToken cancellationToken = default)
    {
        var sw = Stopwatch.StartNew();
        var events = new List<DiagnosticEvent>();
        var warnings = new List<string>();
        DateTime cutoffUtc = DateTime.UtcNow.AddHours(-Math.Max(1, context.WindowHours));

        // 1. Display Driver TDR & NVIDIA/AMD GPU resets (System channel)
        const string sysGpuFilter =
            "*[System[(EventID=4101 or EventID=4109 or EventID=14 or EventID=13 or EventID=153 or Provider[@Name='Display' or @Name='nvlddmkm' or @Name='amdwddmg' or @Name='amdkmdag'])]]";
        var (sysGpuEvents, sysGpuWarn) = ProbeHelpers.QueryEventLog("System", sysGpuFilter, context.WindowHours, maxEvents: 35);
        if (sysGpuWarn != null) warnings.Add(sysGpuWarn);
        int displayTdrCount = sysGpuEvents.Count(e => e.EventId == 4101 || e.EventId == 4109);
        events.AddRange(sysGpuEvents);

        // 2. Anti-cheat service & driver failures in System log (Service Control Manager 7000/7001/7023/7024/7031/7034)
        const string scmFilter =
            "*[System[Provider[@Name='Service Control Manager'] and (EventID=7000 or EventID=7001 or EventID=7023 or EventID=7024 or EventID=7031 or EventID=7034)]]";
        var (scmEvents, scmWarn) = ProbeHelpers.QueryEventLog("System", scmFilter, context.WindowHours, maxEvents: 40);
        if (scmWarn != null) warnings.Add(scmWarn);
        var antiCheatEvents = scmEvents.Where(e => AntiCheatServiceRegex.IsMatch(e.Message)).ToList();
        events.AddRange(antiCheatEvents);

        // 3. Separate Event 1000/1002/1001 queries so noisy Event 1001 WER entries don't starve real DirectX/game crashes
        var (crash1000, warn1000) = ProbeHelpers.QueryEventLog("Application", "*[System[EventID=1000]]", context.WindowHours, maxEvents: 50);
        if (warn1000 != null) warnings.Add(warn1000);
        var (hang1002, warn1002) = ProbeHelpers.QueryEventLog("Application", "*[System[EventID=1002]]", context.WindowHours, maxEvents: 25);
        if (warn1002 != null) warnings.Add(warn1002);
        var (wer1001, warn1001) = ProbeHelpers.QueryEventLog("Application", "*[System[EventID=1001]]", context.WindowHours, maxEvents: 20);
        if (warn1001 != null) warnings.Add(warn1001);

        var gameAppCrashes = crash1000
            .Concat(hang1002)
            .Concat(wer1001.Take(5))
            .Where(e => GamingModuleOrCrashRegex.IsMatch(e.Message))
            .ToList();
        events.AddRange(gameAppCrashes);

        // 4. Graphics / HAGS / Game Mode / GameDVR Registry Settings
        bool? hagsEnabled = ReadHagsEnabled();
        bool gameModeEnabled = ReadGameModeEnabled();
        bool? gameDvrEnabled = ReadGameDvrEnabled();

        // 5. Watchdog / GPU live kernel dumps + %LOCALAPPDATA%\CrashDumps metadata
        int watchdogDumpCount = ProbeHelpers.CollectRecentDumpEvents(
            events,
            warnings,
            cutoffUtc,
            [
                (@"C:\Windows\LiveKernelReports\WATCHDOG", "LiveKernelReports:WATCHDOG"),
                (@"C:\Windows\LiveKernelReports\PoW32kWatchdog", "LiveKernelReports:PoW32kWatchdog"),
            ]);

        string localCrashDumpsDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "CrashDumps");
        int localCrashDumpCount = ProbeHelpers.CollectRecentDumpEvents(
            events,
            warnings,
            cutoffUtc,
            [(localCrashDumpsDir, "LocalAppData:CrashDumps")]);

        // 6. Steam crash/content logs tail (read-only) if Steam is installed
        int steamLogMatches = CollectSteamCrashLines(events, cutoffUtc);

        // 7. Thermal & Active Power Plan context
        var thermalZonesC = ProbeHelpers.ReadThermalZonesCelsius();
        double? maxThermalC = thermalZonesC.Count > 0 ? thermalZonesC.Max() : null;
        string powerPlan = await ReadActivePowerPlanAsync(cancellationToken);

        sw.Stop();

        var summary = new Dictionary<string, object?>
        {
            ["hagsEnabled"] = hagsEnabled,
            ["gameModeEnabled"] = gameModeEnabled,
            ["gameDvrEnabled"] = gameDvrEnabled,
            ["displayTdrCount"] = displayTdrCount,
            ["gpuSystemEventCount"] = sysGpuEvents.Count,
            ["antiCheatEventCount"] = antiCheatEvents.Count,
            ["gameAppCrashCount"] = gameAppCrashes.Count,
            ["watchdogDumpCount"] = watchdogDumpCount,
            ["localCrashDumpCount"] = localCrashDumpCount,
            ["steamLogMatches"] = steamLogMatches,
            ["maxThermalCelsius"] = maxThermalC,
            ["powerPlan"] = powerPlan,
        };

        return new ProbeResult
        {
            ProbeId = ProbeId,
            Status = events.Count == 0 && warnings.Count > 0 ? "partial" : "ok",
            RequiresAdmin = RequiresAdmin,
            CollectedAsAdmin = context.IsElevated,
            DurationMs = sw.ElapsedMilliseconds,
            Summary = summary,
            Events = events
                .OrderByDescending(e => e.Timestamp)
                .Take(45)
                .ToList(),
            Warnings = warnings.Count > 0 ? warnings : null
        };
    }

    private static bool? ReadHagsEnabled()
    {
        try
        {
            using var key = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\GraphicsDrivers");
            object? val = key?.GetValue("HwSchMode");
            if (val == null) return null;
            return Convert.ToInt32(val) == 2;
        }
        catch
        {
            return null;
        }
    }

    private static bool ReadGameModeEnabled()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\GameBar");
            object? val = key?.GetValue("AutoGameModeEnabled");
            // On Windows 11/10 Game Mode is enabled by default unless explicitly set to 0.
            return val == null || Convert.ToInt32(val) != 0;
        }
        catch
        {
            return true;
        }
    }

    private static bool? ReadGameDvrEnabled()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"System\GameConfigStore");
            object? val = key?.GetValue("GameDVR_Enabled");
            if (val == null) return null;
            return Convert.ToInt32(val) == 1;
        }
        catch
        {
            return null;
        }
    }

    private static int CollectSteamCrashLines(List<DiagnosticEvent> events, DateTime cutoffUtc)
    {
        string? steamPath = null;
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Valve\Steam");
            steamPath = key?.GetValue("SteamPath")?.ToString();
        }
        catch { /* ignore */ }

        if (string.IsNullOrWhiteSpace(steamPath))
        {
            string defaultSteam = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Steam");
            if (Directory.Exists(defaultSteam)) steamPath = defaultSteam;
        }

        if (string.IsNullOrWhiteSpace(steamPath)) return 0;

        string logsDir = Path.Combine(steamPath, "logs");
        if (!Directory.Exists(logsDir)) return 0;

        int matchCount = 0;
        string[] candidateLogs = ["crashhandler.log", "bootstrap_log.txt", "content_log.txt"];

        foreach (string logName in candidateLogs)
        {
            string fullPath = Path.Combine(logsDir, logName);
            if (!File.Exists(fullPath)) continue;

            try
            {
                var info = new FileInfo(fullPath);
                if (info.LastWriteTimeUtc < cutoffUtc) continue;

                var tailLines = ReadTailLines(fullPath, 80)
                    .Where(l => l.Contains("crash", StringComparison.OrdinalIgnoreCase) ||
                                l.Contains("error", StringComparison.OrdinalIgnoreCase) ||
                                l.Contains("fail", StringComparison.OrdinalIgnoreCase) ||
                                l.Contains("corrupt", StringComparison.OrdinalIgnoreCase))
                    .TakeLast(4)
                    .ToList();

                foreach (string line in tailLines)
                {
                    matchCount += 1;
                    string truncated = line.Length <= 260 ? line : line[..260] + "...";
                    events.Add(new DiagnosticEvent
                    {
                        Id = $"steam:{logName}:{matchCount}",
                        Timestamp = info.LastWriteTimeUtc.ToString("O"),
                        Source = $"Steam/{logName}",
                        Channel = "SteamLogs",
                        Level = "warning",
                        Message = truncated
                    });
                }
            }
            catch
            {
                // Ignore locked or unreadable log files
            }
        }

        return matchCount;
    }

    private static List<string> ReadTailLines(string path, int maxLines)
    {
        var lines = new List<string>();
        using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
        using var sr = new StreamReader(fs);
        string? line;
        while ((line = sr.ReadLine()) != null)
        {
            if (lines.Count >= maxLines)
            {
                lines.RemoveAt(0);
            }
            lines.Add(line.Trim());
        }
        return lines;
    }

    private static async Task<string> ReadActivePowerPlanAsync(CancellationToken cancellationToken)
    {
        try
        {
            var (exit, stdOut, _) = await ProbeHelpers.RunCommandAsync("powercfg", "/getactivescheme", 5000, cancellationToken);
            if (exit == 0 && !string.IsNullOrWhiteSpace(stdOut))
            {
                return stdOut.Trim();
            }
        }
        catch { /* ignore */ }
        return "unknown";
    }
}
