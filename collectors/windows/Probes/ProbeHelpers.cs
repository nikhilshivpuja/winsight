using System.Diagnostics;
using System.Diagnostics.Eventing.Reader;
using System.Management;
using System.Runtime.Versioning;
using System.Xml.Linq;
using Microsoft.Win32;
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
        long msBack = (long)windowHours * 3600L * 1000L;
        string timeFilter = $"*[System[TimeCreated[timediff(@SystemTime) <= {msBack}]]]";
        string fullQuery = string.IsNullOrWhiteSpace(queryFilter)
            ? timeFilter
            : $"{timeFilter} and {queryFilter}";

        return ExecuteEventLogQuery(channel, fullQuery, maxEvents, includeEventData: true);
    }

    public static (List<DiagnosticEvent> Events, string? AccessWarning) QueryEventLogRange(
        string channel,
        string? queryFilter,
        DateTimeOffset startUtc,
        DateTimeOffset endUtc,
        int maxEvents = 35)
    {
        string startIso = startUtc.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
        string endIso = endUtc.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
        string timeFilter = $"*[System[TimeCreated[@SystemTime >= '{startIso}' and @SystemTime <= '{endIso}']]]";
        string fullQuery = string.IsNullOrWhiteSpace(queryFilter)
            ? timeFilter
            : $"{timeFilter} and {queryFilter}";

        return ExecuteEventLogQuery(channel, fullQuery, maxEvents, includeEventData: false);
    }

    private static (List<DiagnosticEvent> Events, string? AccessWarning) ExecuteEventLogQuery(
        string channel,
        string fullQuery,
        int maxEvents,
        bool includeEventData)
    {
        var events = new List<DiagnosticEvent>();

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
                    Dictionary<string, object?>? metadata = includeEventData
                        ? ExtractEventData(record)
                        : null;

                    events.Add(new DiagnosticEvent
                    {
                        Id = $"{channel}:{record.RecordId ?? 0}",
                        Timestamp = (record.TimeCreated?.ToUniversalTime() ?? DateTime.UtcNow).ToString("O"),
                        Source = record.ProviderName ?? channel,
                        Channel = channel,
                        EventId = record.Id,
                        Level = MapLevel(record.Level),
                        Message = Truncate(message, 600),
                        Metadata = metadata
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

    private static Dictionary<string, object?>? ExtractEventData(EventRecord record)
    {
        try
        {
            string xml = record.ToXml();
            if (string.IsNullOrWhiteSpace(xml)) return null;

            var doc = XDocument.Parse(xml);
            var dataNodes = doc.Descendants()
                .Where(e => e.Name.LocalName == "Data")
                .ToList();

            if (dataNodes.Count == 0) return null;

            var dict = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
            int unnamedIdx = 0;
            foreach (var node in dataNodes)
            {
                string key = node.Attribute("Name")?.Value ?? $"param{unnamedIdx++}";
                string val = node.Value?.Trim() ?? "";
                if (!string.IsNullOrEmpty(val))
                {
                    dict[key] = val;
                }
            }

            return dict.Count > 0 ? dict : null;
        }
        catch
        {
            return null;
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

    public static Dictionary<string, object?> ReadSystemConfigState()
    {
        var config = new Dictionary<string, object?>();

        try
        {
            using var crashKey = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\CrashControl");
            if (crashKey != null)
            {
                int enabled = Convert.ToInt32(crashKey.GetValue("CrashDumpEnabled", -1));
                config["crashDumpEnabled"] = enabled > 0;
                config["crashDumpConfig"] = enabled switch
                {
                    0 => "Disabled (0) - Windows is configured not to save crash dumps",
                    1 => "Complete Memory Dump (1)",
                    2 => "Kernel Memory Dump (2)",
                    3 => "Small Memory Dump 256KB (3)",
                    7 => "Automatic Memory Dump (7)",
                    _ => $"Code {enabled}"
                };
            }
        }
        catch { /* ignore */ }

        try
        {
            using var powerKey = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\Session Manager\Power");
            if (powerKey != null)
            {
                object? hiber = powerKey.GetValue("HiberbootEnabled");
                if (hiber != null)
                {
                    config["fastStartupEnabled"] = Convert.ToInt32(hiber) == 1;
                }
            }
        }
        catch { /* ignore */ }

        try
        {
            using var wuReboot = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired");
            config["pendingWindowsUpdateReboot"] = wuReboot != null;
        }
        catch { /* ignore */ }

        return config;
    }

    public static HardwareProfile CollectHardwareProfile()
    {
        string? manufacturer = null;
        string? model = null;
        string? motherboardManufacturer = null;
        string? motherboardModel = null;
        string? biosVersion = null;
        string? osBuild = null;
        string? cpuName = null;
        int? cpuCores = null;
        int? cpuThreads = null;
        int? cpuMaxClockMhz = null;
        double? totalRamGb = null;
        int? ramTotalSlots = null;
        var ramModules = new List<RamModuleInfo>();
        var displayModes = new List<DisplayModeInfo>();
        bool? secureBootEnabled = null;
        bool? tpmPresent = null;

        try
        {
            var cs = QueryWmi("SELECT Manufacturer, Model, TotalPhysicalMemory FROM Win32_ComputerSystem").FirstOrDefault();
            if (cs != null)
            {
                manufacturer = cs.GetValueOrDefault("Manufacturer")?.ToString()?.Trim();
                model = cs.GetValueOrDefault("Model")?.ToString()?.Trim();
                if (cs.GetValueOrDefault("TotalPhysicalMemory") is IConvertible mem)
                {
                    totalRamGb = Math.Round(Convert.ToDouble(mem) / (1024.0 * 1024.0 * 1024.0), 1);
                }
            }
        }
        catch { /* ignore */ }

        try
        {
            var bb = QueryWmi("SELECT Manufacturer, Product FROM Win32_BaseBoard").FirstOrDefault();
            if (bb != null)
            {
                motherboardManufacturer = bb.GetValueOrDefault("Manufacturer")?.ToString()?.Trim();
                motherboardModel = bb.GetValueOrDefault("Product")?.ToString()?.Trim();
            }
        }
        catch { /* ignore */ }

        try
        {
            var bios = QueryWmi("SELECT SMBIOSBIOSVersion FROM Win32_BIOS").FirstOrDefault();
            biosVersion = bios?.GetValueOrDefault("SMBIOSBIOSVersion")?.ToString()?.Trim();
        }
        catch { /* ignore */ }

        try
        {
            var cpu = QueryWmi("SELECT Name, NumberOfCores, NumberOfLogicalProcessors, MaxClockSpeed FROM Win32_Processor").FirstOrDefault();
            if (cpu != null)
            {
                cpuName = cpu.GetValueOrDefault("Name")?.ToString()?.Trim();
                if (cpu.GetValueOrDefault("NumberOfCores") is IConvertible cores) cpuCores = Convert.ToInt32(cores);
                if (cpu.GetValueOrDefault("NumberOfLogicalProcessors") is IConvertible threads) cpuThreads = Convert.ToInt32(threads);
                if (cpu.GetValueOrDefault("MaxClockSpeed") is IConvertible clk) cpuMaxClockMhz = Convert.ToInt32(clk);
            }
        }
        catch { /* ignore */ }

        try
        {
            var memArr = QueryWmi("SELECT MemoryDevices FROM Win32_PhysicalMemoryArray").FirstOrDefault();
            if (memArr?.GetValueOrDefault("MemoryDevices") is IConvertible slots)
            {
                ramTotalSlots = Convert.ToInt32(slots);
            }
            foreach (var dimm in QueryWmi("SELECT DeviceLocator, BankLabel, Capacity, ConfiguredClockSpeed, Speed, Manufacturer, PartNumber FROM Win32_PhysicalMemory"))
            {
                if (dimm.GetValueOrDefault("Capacity") is not IConvertible capObj) continue;
                double capGb = Math.Round(Convert.ToDouble(capObj) / (1024.0 * 1024.0 * 1024.0), 1);
                if (capGb <= 0) continue;

                int? spd = null;
                if (dimm.GetValueOrDefault("ConfiguredClockSpeed") is IConvertible cfgSpd && Convert.ToInt32(cfgSpd) > 0)
                {
                    spd = Convert.ToInt32(cfgSpd);
                }
                else if (dimm.GetValueOrDefault("Speed") is IConvertible ratedSpd && Convert.ToInt32(ratedSpd) > 0)
                {
                    spd = Convert.ToInt32(ratedSpd);
                }

                string? slot = dimm.GetValueOrDefault("DeviceLocator")?.ToString()?.Trim();
                if (string.IsNullOrWhiteSpace(slot))
                {
                    slot = dimm.GetValueOrDefault("BankLabel")?.ToString()?.Trim();
                }

                ramModules.Add(new RamModuleInfo
                {
                    Slot = slot,
                    CapacityGb = capGb,
                    ConfiguredSpeedMhz = spd,
                    Manufacturer = dimm.GetValueOrDefault("Manufacturer")?.ToString()?.Trim(),
                    PartNumber = dimm.GetValueOrDefault("PartNumber")?.ToString()?.Trim()
                });
            }
        }
        catch { /* ignore */ }

        // Registry fallback for restricted/non-WMI environments & OS build
        try
        {
            using var biosKey = Registry.LocalMachine.OpenSubKey(@"HARDWARE\DESCRIPTION\System\BIOS");
            if (biosKey != null)
            {
                manufacturer ??= biosKey.GetValue("SystemManufacturer")?.ToString()?.Trim();
                model ??= biosKey.GetValue("SystemProductName")?.ToString()?.Trim();
                motherboardManufacturer ??= biosKey.GetValue("BaseBoardManufacturer")?.ToString()?.Trim();
                motherboardModel ??= biosKey.GetValue("BaseBoardProduct")?.ToString()?.Trim();
                biosVersion ??= biosKey.GetValue("BIOSVersion")?.ToString()?.Trim();
            }
            using var cpuKey = Registry.LocalMachine.OpenSubKey(@"HARDWARE\DESCRIPTION\System\CentralProcessor\0");
            cpuName ??= cpuKey?.GetValue("ProcessorNameString")?.ToString()?.Trim();

            using var ntKey = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
            if (ntKey != null)
            {
                string? displayVer = ntKey.GetValue("DisplayVersion")?.ToString()?.Trim();
                string? build = ntKey.GetValue("CurrentBuild")?.ToString()?.Trim();
                string? ubr = ntKey.GetValue("UBR")?.ToString()?.Trim();
                string? product = ntKey.GetValue("ProductName")?.ToString()?.Trim();
                if (!string.IsNullOrWhiteSpace(build))
                {
                    if (int.TryParse(build, out int buildNum) && buildNum >= 22000 &&
                        !string.IsNullOrWhiteSpace(product) && product.Contains("Windows 10", StringComparison.OrdinalIgnoreCase))
                    {
                        product = product.Replace("Windows 10", "Windows 11", StringComparison.OrdinalIgnoreCase);
                    }
                    osBuild = $"{product ?? "Windows"} {displayVer} (Build {build}{(string.IsNullOrWhiteSpace(ubr) ? "" : $".{ubr}")})".Replace("  ", " ").Trim();
                }
            }

            cpuThreads ??= Environment.ProcessorCount;
            if (!totalRamGb.HasValue)
            {
                long availBytes = GC.GetGCMemoryInfo().TotalAvailableMemoryBytes;
                if (availBytes > 0)
                {
                    totalRamGb = Math.Round(availBytes / (1024.0 * 1024.0 * 1024.0), 1);
                }
            }

            using var sbKey = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\SecureBoot\State");
            if (sbKey?.GetValue("UEFISecureBootEnabled") is IConvertible sbVal)
            {
                secureBootEnabled = Convert.ToInt32(sbVal) == 1;
            }

            using var tpmKey = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\TPM\WMI");
            tpmPresent = tpmKey != null;
        }
        catch { /* ignore */ }

        var gpus = new List<HardwareDeviceInfo>();
        try
        {
            foreach (var gpu in QueryWmi("SELECT Name, DriverVersion, PNPDeviceID, AdapterRAM, CurrentHorizontalResolution, CurrentVerticalResolution, CurrentRefreshRate FROM Win32_VideoController"))
            {
                string? name = gpu.GetValueOrDefault("Name")?.ToString()?.Trim();
                if (string.IsNullOrWhiteSpace(name)) continue;
                gpus.Add(new HardwareDeviceInfo
                {
                    Name = name,
                    DeviceClass = "Display",
                    DriverVersion = gpu.GetValueOrDefault("DriverVersion")?.ToString()?.Trim(),
                    PnpDeviceId = gpu.GetValueOrDefault("PNPDeviceID")?.ToString()?.Trim()
                });

                int? hz = gpu.GetValueOrDefault("CurrentRefreshRate") is IConvertible r && Convert.ToInt32(r) > 0
                    ? Convert.ToInt32(r)
                    : null;
                int? wPx = gpu.GetValueOrDefault("CurrentHorizontalResolution") is IConvertible wVal && Convert.ToInt32(wVal) > 0
                    ? Convert.ToInt32(wVal)
                    : null;
                int? hPx = gpu.GetValueOrDefault("CurrentVerticalResolution") is IConvertible hVal && Convert.ToInt32(hVal) > 0
                    ? Convert.ToInt32(hVal)
                    : null;
                double? vramGb = gpu.GetValueOrDefault("AdapterRAM") is IConvertible vVal && Convert.ToDouble(vVal) > 0
                    ? Math.Round(Convert.ToDouble(vVal) / (1024.0 * 1024.0 * 1024.0), 1)
                    : null;

                if (wPx.HasValue && hPx.HasValue || hz.HasValue || vramGb.HasValue)
                {
                    displayModes.Add(new DisplayModeInfo
                    {
                        Name = name,
                        Resolution = wPx.HasValue && hPx.HasValue ? $"{wPx}x{hPx}" : null,
                        RefreshRateHz = hz,
                        VramGb = vramGb
                    });
                }
            }
        }
        catch { /* ignore */ }

        if (gpus.Count == 0)
        {
            try
            {
                using var dispClass = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}");
                if (dispClass != null)
                {
                    foreach (var subName in dispClass.GetSubKeyNames())
                    {
                        if (!int.TryParse(subName, out _)) continue;
                        using var sub = dispClass.OpenSubKey(subName);
                        string? desc = sub?.GetValue("DriverDesc")?.ToString()?.Trim();
                        if (string.IsNullOrWhiteSpace(desc)) continue;
                        AddUniqueHardware(gpus, new HardwareDeviceInfo
                        {
                            Name = desc,
                            DeviceClass = "Display",
                            DriverVersion = sub?.GetValue("DriverVersion")?.ToString()?.Trim()
                        }, 6);
                    }
                }
            }
            catch { /* ignore */ }
        }

        var network = new List<HardwareDeviceInfo>();
        var btAudio = new List<HardwareDeviceInfo>();
        var storageCtrls = new List<HardwareDeviceInfo>();
        var usb = new List<HardwareDeviceInfo>();
        var monitors = new List<HardwareDeviceInfo>();
        var inputDevices = new List<HardwareDeviceInfo>();
        var cameraBio = new List<HardwareDeviceInfo>();
        var npuChipset = new List<HardwareDeviceInfo>();
        var cardPrinters = new List<HardwareDeviceInfo>();

        try
        {
            const string driverQuery =
                "SELECT DeviceName, DeviceClass, DriverVersion, DeviceID FROM Win32_PnPSignedDriver " +
                "WHERE DeviceClass='NET' OR DeviceClass='Bluetooth' OR DeviceClass='MEDIA' OR DeviceClass='SCSIAdapter' " +
                "OR DeviceClass='USB' OR DeviceClass='Monitor' OR DeviceClass='HIDClass' OR DeviceClass='Mouse' " +
                "OR DeviceClass='Keyboard' OR DeviceClass='Camera' OR DeviceClass='Image' OR DeviceClass='Biometric' " +
                "OR DeviceClass='ComputeAccelerator' OR DeviceClass='MTD' OR DeviceClass='SDHost' OR DeviceClass='System'";

            foreach (var row in QueryWmi(driverQuery))
            {
                string? name = row.GetValueOrDefault("DeviceName")?.ToString()?.Trim();
                if (string.IsNullOrWhiteSpace(name)) continue;

                string cls = row.GetValueOrDefault("DeviceClass")?.ToString()?.Trim() ?? "";
                var info = new HardwareDeviceInfo
                {
                    Name = name,
                    DeviceClass = cls,
                    DriverVersion = row.GetValueOrDefault("DriverVersion")?.ToString()?.Trim(),
                    PnpDeviceId = row.GetValueOrDefault("DeviceID")?.ToString()?.Trim()
                };

                if (cls.Equals("NET", StringComparison.OrdinalIgnoreCase))
                {
                    if (!name.Contains("WAN Miniport", StringComparison.OrdinalIgnoreCase) &&
                        !name.Contains("Virtual", StringComparison.OrdinalIgnoreCase))
                    {
                        AddUniqueHardware(network, info, 10);
                    }
                }
                else if (cls.Equals("Bluetooth", StringComparison.OrdinalIgnoreCase) ||
                         cls.Equals("MEDIA", StringComparison.OrdinalIgnoreCase))
                {
                    AddUniqueHardware(btAudio, info, 12);
                }
                else if (cls.Equals("SCSIAdapter", StringComparison.OrdinalIgnoreCase))
                {
                    AddUniqueHardware(storageCtrls, info, 8);
                }
                else if (cls.Equals("Monitor", StringComparison.OrdinalIgnoreCase))
                {
                    AddUniqueHardware(monitors, info, 8);
                }
                else if (cls.Equals("USB", StringComparison.OrdinalIgnoreCase))
                {
                    if (IsDockOrUsb4Controller(name))
                    {
                        AddUniqueHardware(monitors, info, 12);
                    }
                    else
                    {
                        AddUniqueHardware(usb, info, 15);
                    }
                }
                else if (cls.Equals("HIDClass", StringComparison.OrdinalIgnoreCase) ||
                         cls.Equals("Mouse", StringComparison.OrdinalIgnoreCase) ||
                         cls.Equals("Keyboard", StringComparison.OrdinalIgnoreCase))
                {
                    if (!IsGenericHidNoise(name))
                    {
                        AddUniqueHardware(inputDevices, info, 14);
                    }
                }
                else if (cls.Equals("Camera", StringComparison.OrdinalIgnoreCase) ||
                         cls.Equals("Image", StringComparison.OrdinalIgnoreCase) ||
                         cls.Equals("Biometric", StringComparison.OrdinalIgnoreCase))
                {
                    AddUniqueHardware(cameraBio, info, 10);
                }
                else if (cls.Equals("ComputeAccelerator", StringComparison.OrdinalIgnoreCase) ||
                         (cls.Equals("System", StringComparison.OrdinalIgnoreCase) && IsNpuOrChipsetDriver(name)))
                {
                    if (IsDockOrUsb4Controller(name))
                    {
                        AddUniqueHardware(monitors, info, 12);
                    }
                    else
                    {
                        AddUniqueHardware(npuChipset, info, 14);
                    }
                }
                else if (cls.Equals("MTD", StringComparison.OrdinalIgnoreCase) ||
                         cls.Equals("SDHost", StringComparison.OrdinalIgnoreCase))
                {
                    AddUniqueHardware(cardPrinters, info, 12);
                }
            }
        }
        catch { /* ignore */ }

        // Enrich external monitors via WmiMonitorID (manufacturer + friendly monitor name)
        try
        {
            foreach (var mon in QueryWmi("SELECT ManufacturerName, UserFriendlyName, InstanceName FROM WmiMonitorID", @"root\wmi"))
            {
                string mfg = DecodeWmiString(mon.GetValueOrDefault("ManufacturerName"));
                string friendly = DecodeWmiString(mon.GetValueOrDefault("UserFriendlyName"));
                string combined = $"{mfg} {friendly}".Trim();
                if (string.IsNullOrWhiteSpace(combined)) continue;
                AddUniqueHardware(monitors, new HardwareDeviceInfo
                {
                    Name = combined,
                    DeviceClass = "Monitor",
                    PnpDeviceId = mon.GetValueOrDefault("InstanceName")?.ToString()?.Trim()
                }, 12);
            }
        }
        catch { /* ignore */ }

        // Also enrich connected USB storage / peripheral friendly names from Win32_PnPEntity
        try
        {
            foreach (var row in QueryWmi("SELECT Name, PNPClass, DeviceID FROM Win32_PnPEntity WHERE DeviceID LIKE 'USB%' AND Present=True"))
            {
                string? name = row.GetValueOrDefault("Name")?.ToString()?.Trim();
                if (string.IsNullOrWhiteSpace(name)) continue;
                if (name.Equals("USB Composite Device", StringComparison.OrdinalIgnoreCase) ||
                    name.Equals("USB Mass Storage Device", StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }
                AddUniqueHardware(usb, new HardwareDeviceInfo
                {
                    Name = name,
                    DeviceClass = row.GetValueOrDefault("PNPClass")?.ToString()?.Trim(),
                    PnpDeviceId = row.GetValueOrDefault("DeviceID")?.ToString()?.Trim()
                }, 20);
            }
        }
        catch { /* ignore */ }

        // Printers via Win32_Printer + Registry fallback for Printers / Cameras / Biometrics
        try
        {
            foreach (var pr in QueryWmi("SELECT Name, DriverName, PortName FROM Win32_Printer"))
            {
                string? name = pr.GetValueOrDefault("Name")?.ToString()?.Trim();
                if (string.IsNullOrWhiteSpace(name) || IsVirtualPrinter(name)) continue;
                AddUniqueHardware(cardPrinters, new HardwareDeviceInfo
                {
                    Name = name,
                    DeviceClass = "Printer",
                    DriverVersion = pr.GetValueOrDefault("DriverName")?.ToString()?.Trim()
                }, 12);
            }
        }
        catch
        {
            ReadPrintersFromRegistry(cardPrinters);
        }

        if (cameraBio.Count == 0)
        {
            ReadClassFromRegistry(@"SYSTEM\CurrentControlSet\Control\Class\{ca3e7ab9-b4c3-4ae6-8251-579ef933890f}", "Camera", cameraBio, 8);
            ReadClassFromRegistry(@"SYSTEM\CurrentControlSet\Control\Class\{53d29ef7-377c-4d14-864b-eb3a85769359}", "Biometric", cameraBio, 8);
        }

        var thermalZonesC = ReadThermalZonesCelsius();

        return new HardwareProfile
        {
            Manufacturer = manufacturer,
            Model = model,
            MotherboardManufacturer = motherboardManufacturer,
            MotherboardModel = motherboardModel,
            BiosVersion = biosVersion,
            OsBuild = osBuild,
            CpuName = cpuName,
            CpuCores = cpuCores,
            CpuThreads = cpuThreads,
            CpuMaxClockMhz = cpuMaxClockMhz,
            TotalRamGb = totalRamGb,
            RamTotalSlots = ramTotalSlots,
            RamModules = ramModules.Count > 0 ? ramModules : null,
            DisplayModes = displayModes.Count > 0 ? displayModes : null,
            SecureBootEnabled = secureBootEnabled,
            TpmPresent = tpmPresent,
            Gpus = gpus.Count > 0 ? gpus : null,
            NetworkAdapters = network.Count > 0 ? network : null,
            BluetoothAndAudio = btAudio.Count > 0 ? btAudio : null,
            StorageControllers = storageCtrls.Count > 0 ? storageCtrls : null,
            UsbDevices = usb.Count > 0 ? usb : null,
            Monitors = monitors.Count > 0 ? monitors : null,
            InputDevices = inputDevices.Count > 0 ? inputDevices : null,
            CameraAndBiometrics = cameraBio.Count > 0 ? cameraBio : null,
            NpuAndChipset = npuChipset.Count > 0 ? npuChipset : null,
            CardReadersAndPrinters = cardPrinters.Count > 0 ? cardPrinters : null,
            ThermalZonesC = thermalZonesC.Count > 0 ? thermalZonesC : null
        };
    }

    public static List<double> ReadThermalZonesCelsius()
    {
        var temps = new List<double>();
        try
        {
            foreach (var row in QueryWmi("SELECT CurrentTemperature FROM MSAcpi_ThermalZoneTemperature", @"root\wmi"))
            {
                if (row.GetValueOrDefault("CurrentTemperature") is IConvertible raw)
                {
                    double c = Math.Round((Convert.ToDouble(raw) / 10.0) - 273.15, 1);
                    if (c > -20 && c < 130) temps.Add(c);
                }
            }
        }
        catch { /* ignore if ACPI thermal zone WMI restricted */ }
        return temps;
    }

    private static void ReadPrintersFromRegistry(List<HardwareDeviceInfo> list)
    {
        try
        {
            using var printKey = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\Print\Printers");
            if (printKey == null) return;
            foreach (var name in printKey.GetSubKeyNames())
            {
                if (IsVirtualPrinter(name)) continue;
                using var sub = printKey.OpenSubKey(name);
                AddUniqueHardware(list, new HardwareDeviceInfo
                {
                    Name = name,
                    DeviceClass = "Printer",
                    DriverVersion = sub?.GetValue("Printer Driver")?.ToString()?.Trim()
                }, 12);
            }
        }
        catch { /* ignore */ }
    }

    private static void ReadClassFromRegistry(string subKeyPath, string deviceClass, List<HardwareDeviceInfo> list, int cap)
    {
        try
        {
            using var cls = Registry.LocalMachine.OpenSubKey(subKeyPath);
            if (cls == null) return;
            foreach (var subName in cls.GetSubKeyNames())
            {
                if (!int.TryParse(subName, out _)) continue;
                using var sub = cls.OpenSubKey(subName);
                string? desc = sub?.GetValue("DriverDesc")?.ToString()?.Trim();
                if (string.IsNullOrWhiteSpace(desc)) continue;
                AddUniqueHardware(list, new HardwareDeviceInfo
                {
                    Name = desc,
                    DeviceClass = deviceClass,
                    DriverVersion = sub?.GetValue("DriverVersion")?.ToString()?.Trim()
                }, cap);
            }
        }
        catch { /* ignore */ }
    }

    private static string DecodeWmiString(object? raw)
    {
        if (raw is not Array arr) return "";
        var chars = new List<char>();
        foreach (var item in arr)
        {
            if (item is IConvertible c)
            {
                int code = Convert.ToInt32(c);
                if (code == 0) break;
                chars.Add((char)code);
            }
        }
        return new string(chars.ToArray()).Trim();
    }

    private static bool IsDockOrUsb4Controller(string name) =>
        name.Contains("USB4", StringComparison.OrdinalIgnoreCase) ||
        name.Contains("Thunderbolt", StringComparison.OrdinalIgnoreCase) ||
        name.Contains("UCM", StringComparison.OrdinalIgnoreCase) ||
        name.Contains("Type-C", StringComparison.OrdinalIgnoreCase);

    private static bool IsGenericHidNoise(string name) =>
        name.Equals("HID-compliant consumer control device", StringComparison.OrdinalIgnoreCase) ||
        name.Equals("HID-compliant vendor-defined device", StringComparison.OrdinalIgnoreCase) ||
        name.Equals("HID-compliant system controller", StringComparison.OrdinalIgnoreCase) ||
        name.Equals("Microsoft Input Configuration Device", StringComparison.OrdinalIgnoreCase);

    private static bool IsNpuOrChipsetDriver(string name) =>
        name.Contains("NPU", StringComparison.OrdinalIgnoreCase) ||
        name.Contains("IPU", StringComparison.OrdinalIgnoreCase) ||
        name.Contains("Ryzen AI", StringComparison.OrdinalIgnoreCase) ||
        name.Contains("Chipset", StringComparison.OrdinalIgnoreCase) ||
        name.Contains("PSP", StringComparison.OrdinalIgnoreCase) ||
        name.Contains("SMU", StringComparison.OrdinalIgnoreCase) ||
        name.Contains("Management Engine", StringComparison.OrdinalIgnoreCase) ||
        name.Contains("ACPI", StringComparison.OrdinalIgnoreCase) ||
        name.Contains("Embedded Controller", StringComparison.OrdinalIgnoreCase) ||
        name.Contains("Serial IO", StringComparison.OrdinalIgnoreCase) ||
        name.Contains("I2C", StringComparison.OrdinalIgnoreCase);

    private static bool IsVirtualPrinter(string name) =>
        name.Equals("Microsoft Print to PDF", StringComparison.OrdinalIgnoreCase) ||
        name.Contains("XPS Document Writer", StringComparison.OrdinalIgnoreCase) ||
        name.Contains("OneNote", StringComparison.OrdinalIgnoreCase) ||
        name.StartsWith("S-1-5-", StringComparison.OrdinalIgnoreCase) ||
        name.Equals("Fax", StringComparison.OrdinalIgnoreCase);

    private static void AddUniqueHardware(List<HardwareDeviceInfo> list, HardwareDeviceInfo item, int cap)
    {
        if (list.Count >= cap) return;
        if (list.Any(existing => existing.Name.Equals(item.Name, StringComparison.OrdinalIgnoreCase)))
        {
            return;
        }
        list.Add(item);
    }

    public static string? ExtractFaultingExecutable(DiagnosticEvent ev)
    {
        if (ev.Metadata != null)
        {
            foreach (string key in new[] { "AppName", "param0" })
            {
                if (ev.Metadata.TryGetValue(key, out object? val) && val != null)
                {
                    string candidate = Path.GetFileName(val.ToString()?.Trim() ?? "");
                    if (!string.IsNullOrWhiteSpace(candidate) &&
                        candidate.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
                    {
                        return candidate;
                    }
                }
            }
        }

        if (!string.IsNullOrWhiteSpace(ev.Message))
        {
            var explicitMatch = System.Text.RegularExpressions.Regex.Match(
                ev.Message,
                @"Faulting application name:\s*([^\s,;]+)",
                System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            if (explicitMatch.Success)
            {
                string candidate = Path.GetFileName(explicitMatch.Groups[1].Value.Trim());
                if (!string.IsNullOrWhiteSpace(candidate))
                {
                    return candidate;
                }
            }

            var exeMatch = System.Text.RegularExpressions.Regex.Match(
                ev.Message,
                @"\b([A-Za-z0-9_.\-]+\.exe)\b",
                System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            if (exeMatch.Success)
            {
                return Path.GetFileName(exeMatch.Groups[1].Value.Trim());
            }
        }

        return null;
    }

    public static string? ExtractFaultingModule(DiagnosticEvent ev)
    {
        if (ev.Metadata != null)
        {
            foreach (string key in new[] { "ModuleName", "param3" })
            {
                if (ev.Metadata.TryGetValue(key, out object? val) && val != null)
                {
                    string candidate = Path.GetFileName(val.ToString()?.Trim() ?? "");
                    if (!string.IsNullOrWhiteSpace(candidate) && candidate != "-")
                    {
                        return candidate;
                    }
                }
            }
        }

        if (!string.IsNullOrWhiteSpace(ev.Message))
        {
            var explicitMatch = System.Text.RegularExpressions.Regex.Match(
                ev.Message,
                @"Faulting module name:\s*([^\s,;]+)",
                System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            if (explicitMatch.Success)
            {
                string candidate = Path.GetFileName(explicitMatch.Groups[1].Value.Trim());
                if (!string.IsNullOrWhiteSpace(candidate) && candidate != "-")
                {
                    return candidate;
                }
            }
        }

        return null;
    }

    public static int CollectRecentDumpEvents(
        List<DiagnosticEvent> events,
        List<string> warnings,
        DateTime cutoffUtc,
        IEnumerable<(string DirectoryPath, string SourceLabel)> dirs)
    {
        int found = 0;
        foreach (var (dirPath, sourceLabel) in dirs)
        {
            if (!Directory.Exists(dirPath)) continue;
            try
            {
                var recentFiles = new DirectoryInfo(dirPath)
                    .EnumerateFiles("*.dmp")
                    .Where(f => f.LastWriteTimeUtc >= cutoffUtc)
                    .OrderByDescending(f => f.LastWriteTimeUtc)
                    .Take(10)
                    .ToList();

                foreach (var file in recentFiles)
                {
                    found += 1;
                    double sizeMb = Math.Round(file.Length / (1024.0 * 1024.0), 2);
                    events.Add(new DiagnosticEvent
                    {
                        Id = $"dump:{sourceLabel}:{file.Name}",
                        Timestamp = file.LastWriteTimeUtc.ToString("O"),
                        Source = sourceLabel,
                        Channel = sourceLabel,
                        Level = "warning",
                        Message = $"Crash/Watchdog dump recorded: {file.Name} ({sizeMb:0.##} MB) in {dirPath}."
                    });
                }
            }
            catch (UnauthorizedAccessException)
            {
                warnings.Add($"Access denied reading dump directory '{dirPath}'.");
            }
            catch (Exception ex)
            {
                warnings.Add($"Could not inspect '{dirPath}': {ex.Message}");
            }
        }
        return found;
    }

    public static (int TotalFoldersSeen, int ReadableReports, int AccessDeniedFolders) InspectWerReportArchive(
        DateTime cutoffUtc,
        List<DiagnosticEvent> events,
        List<string> warnings)
    {
        string archiveDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
            "Microsoft", "Windows", "WER", "ReportArchive");

        if (!Directory.Exists(archiveDir))
        {
            return (0, 0, 0);
        }

        int totalFoldersSeen = 0;
        int readableReports = 0;
        int accessDeniedFolders = 0;
        int emittedEvents = 0;

        try
        {
            // Filter by LastWriteTimeUtc before opening Report.wer so stale folders
            // never trigger unnecessary UnauthorizedAccessExceptions on ACL-locked folders.
            var dirs = new DirectoryInfo(archiveDir)
                .EnumerateDirectories()
                .Where(d => d.LastWriteTimeUtc >= cutoffUtc)
                .OrderByDescending(d => d.LastWriteTimeUtc)
                .Take(120);

            foreach (var dir in dirs)
            {
                totalFoldersSeen += 1;
                try
                {
                    string reportPath = Path.Combine(dir.FullName, "Report.wer");
                    using var fs = new FileStream(reportPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
                    using var sr = new StreamReader(fs);
                    readableReports += 1;

                    if (emittedEvents < 8)
                    {
                        string? appName = null;
                        string? eventType = null;
                        string? line;
                        int linesRead = 0;
                        while (linesRead < 60 && (line = sr.ReadLine()) != null)
                        {
                            linesRead += 1;
                            if (line.StartsWith("AppName=", StringComparison.OrdinalIgnoreCase))
                            {
                                appName = line["AppName=".Length..].Trim();
                            }
                            else if (line.StartsWith("EventType=", StringComparison.OrdinalIgnoreCase))
                            {
                                eventType = line["EventType=".Length..].Trim();
                            }
                        }

                        emittedEvents += 1;
                        events.Add(new DiagnosticEvent
                        {
                            Id = $"wer:archive:{dir.Name}",
                            Timestamp = dir.LastWriteTimeUtc.ToString("O"),
                            Source = "WER.ReportArchive",
                            Channel = "WER/ReportArchive",
                            Level = "info",
                            Message = $"Readable WER report ({eventType ?? "Report"}): {appName ?? dir.Name}."
                        });
                    }
                }
                catch (UnauthorizedAccessException)
                {
                    accessDeniedFolders += 1;
                }
                catch (System.Security.SecurityException)
                {
                    accessDeniedFolders += 1;
                }
                catch (FileNotFoundException)
                {
                    // Folder exists without a readable Report.wer file; never count folder names as reports
                }
                catch (DirectoryNotFoundException)
                {
                    // Ignore transient cleanup
                }
            }
        }
        catch (UnauthorizedAccessException)
        {
            warnings.Add($"Access denied enumerating WER ReportArchive '{archiveDir}'.");
        }
        catch (Exception ex)
        {
            warnings.Add($"Could not inspect WER ReportArchive: {ex.Message}");
        }

        if (accessDeniedFolders > 0)
        {
            warnings.Add(
                $"WER ReportArchive permission limit: {accessDeniedFolders} of {totalFoldersSeen} in-window folders returned Access Denied without elevation; inspected {readableReports} readable Report.wer file(s) only (folder names are not counted as reports).");
        }

        return (totalFoldersSeen, readableReports, accessDeniedFolders);
    }
}
