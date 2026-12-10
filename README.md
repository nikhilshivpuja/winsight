<div align="center">
  <img src="apps/desktop/assets/icon.png" alt="WinSight Logo" width="96" />
  <h1>WinSight</h1>
  <p><strong>An open-source Windows diagnostic detective that reads the system logs Windows hides, scrubs private data locally, and explains what happened in plain English.</strong></p>

  <p>
    <a href="https://github.com/nikhilshivpuja/winsight/releases/latest/download/WinSight.Setup.0.2.0.exe">
      <img src="https://img.shields.io/badge/Download-WinSight%20Setup%20v0.2.0%20(.exe)-2563eb?style=for-the-badge&logo=windows&logoColor=white" alt="Download WinSight Setup v0.2.0" />
    </a>
  </p>

  <p>
    <a href="#why-winsight-is-different">Why WinSight</a> •
    <a href="#quick-start-windows-users">Install Guide</a> •
    <a href="https://github.com/nikhilshivpuja/winsight/releases/latest">Release Notes &amp; SHA-256</a> •
    <a href="#privacy--transparency">Privacy &amp; Audit</a> •
    <a href="#diagnostic-probes">13 Native Probes</a> •
    <a href="#quick-start-developers">Developers</a>
  </p>
</div>

---

## What is WinSight?

When your Windows laptop randomly reboots overnight, drains battery in your bag, drops FPS with DirectX errors, or shows GPU glitches, Windows already recorded the clues — scattered across Event Viewer XML channels, `Reliability Monitor`, `LiveKernelReports`, `powercfg` reports, `Win32_PhysicalMemory`, and `MSFT_PhysicalDisk`.

Nobody wants to dig through 500 cryptic `DCOM 10016` noise entries to find one real `nvlddmkm` or `Kernel-Power 41` root cause.

<p align="center">
  <img width="2212" height="1438" alt="WinSight main diagnostic view" src="https://github.com/user-attachments/assets/a81e040d-5886-4d99-9427-c7956aad11bf" />
</p>

**WinSight** is a read-only desktop app (`Electron` + `React` + TypeScript core + `.NET 8` native Windows collector) that:
1. Understands your plain-English question (even with typos like `"grpahic card"`).
2. Runs **only** the relevant read-only Windows diagnostic probes locally.
3. Strips background OS chatter and redacts PII **on your machine**.
4. Connects pre-crash timelines with verified web documentation — or runs 100% offline with Ollama — and hands you ranked, plain-English next steps with safety labels.

---

## Why WinSight Is Different

- **🔍 Evidence First, AI Second:** Never relies on generic "run `sfc /scannow`" guesses. WinSight inspects actual Event Viewer timestamps, sweeps `-15 minutes` before abrupt shutdowns (`Event 41` / `6008`), checks `BugcheckCode`, and inspects configuration flags before explaining anything.

  <img width="2196" height="1422" alt="WinSight evidence-based diagnosis card" src="https://github.com/user-attachments/assets/8076dfdd-e865-468e-9a6f-bcafc22c9913" />

- **🛡️ Radical Privacy + Inspectable Pre/Post-Scrub Audit:** Before any cloud LLM or search call happens, [scrubber.ts](packages/core/src/scrubber.ts) strips usernames, `C:\Users\<name>` paths, hostnames, Windows SIDs, Wi-Fi SSIDs, MAC addresses, local IPs, emails, and serial numbers. Every diagnosis saves an inspectable **Pre-Scrub (Local Raw) vs. Post-Scrub (Sent)** diff right inside the card. API keys are encrypted locally with Windows DPAPI.

  <img width="1532" height="820" alt="WinSight Pre-Scrub and Post-Scrub audit inspector" src="https://github.com/user-attachments/assets/586f795a-4e40-4386-92bb-d12aa05a7dfa" />

- **🔒 Read-Only by Design & Upfront Admin Consent:** WinSight never edits your Registry, installs background services, or downloads "PC Fixer" utilities. Most probes run unprivileged; Administrator-only checks (`Minidump` headers and `powercfg /sleepstudy`) pause for explicit user consent first.
- **🧠 Never Suggests Settings You Already Enabled:** Reads live system state (`verifiedSystemState`) first so it won't tell you to turn on Small Memory Dumps, disable Fast Startup, or toggle HAGS/Game Mode when they're already configured that way — and filters spam "driver updater" websites from citations.
- **⚡ Fast 1-Pass Default + Checkable "Dive Deeper (2-Pass AI Search)":** Get quick, cheap 1-pass answers by default. If logs look ambiguous, check off steps you've already tried, add a note on what's still broken, and click **Dive deeper with AI** — reusing your saved snapshot with a neutral, anti-confirmation-bias query planner without re-running collector probes.
- **📡 Zero-AI Background Watchdog & Repeat History:** Opt into the lightweight Tray Flight Recorder (5,000-row rolling SQLite ring buffer, adaptive `60s AC / 180s battery` sampling) and local watchdog rules (`WHEA`, `SMART`, `nvlddmkm`/`Display 4101`/`dwm.exe` GPU faults, disk saturation, memory leaks, thermal throttling). Snooze for 24h while still counting deduplicated repeats and timestamps, ignore forever, or investigate with AI.

  <img width="2196" height="1422" alt="WinSight Proactive Alerts and repeat history" src="https://github.com/user-attachments/assets/775c69fe-a409-4f15-97fc-e6c601356ca1" />

- **🖥️ Native PC Specs & Windows Built-in Tools Base Controls:** Click **PC Specs** in the top bar (zero AI tokens) for motherboard, BIOS, CPU, RAM DIMM `MT/s` slots, GPUs, Secure Boot, TPM, and storage drives — or open **Windows Tools** for stock read-only checks (`sfc /verifyonly`, `DISM /ScanHealth`, `chkdsk /scan`, Wi-Fi report), native Windows Troubleshooters & Reliability Monitor, and preview-confirmed built-in fixes (`DISM /RestoreHealth`, `sfc /scannow`, `ipconfig /flushdns`, `wsreset`, Windows Update cache reset) wired right into allowlisted diagnosis steps.

---

## Privacy & Transparency

- **BYOK or 100% Offline:** Supports **OpenRouter**, **OpenAI**, **Anthropic**, **Google Gemini**, or **Local LLM** (`Ollama` / `LM Studio`).
- **Web Grounding Choices:** **OpenRouter Built-In (`:online`)**, **Brave Search**, **Exa**, **Serper**, **Tavily**, or **Local Logs Only** (`none`).
- **Self-Check Logs:** Rotating local operational logs (`<userData>/logs/winsight.log`, max 1.5 MB + 1 backup, automatic secret redaction) inspectable under **Settings → App Self-Check & Diagnostic Logs**.

---

## Diagnostic Probes

All 13 native probes live in [collectors/windows/Probes](collectors/windows/Probes):

| Probe ID | What It Inspects | Admin Required |
| :--- | :--- | :--- |
| `restart_events` | `Kernel-Power 41` (+ `BugcheckCode`), `6008`, `1074`, `1001`, `-15m` pre-crash sweep | No |
| `reliability_records` | Windows Reliability Monitor crash/hang/update history | No |
| `windows_update_history` | `Setup` and `WindowsUpdateClient` update & reboot triggers | No |
| `minidump_metadata` | Crash minidump file timestamps and header metadata in `C:\Windows\Minidump` | **Yes** |
| `sleep_battery_report` | `powercfg /sleepstudy` and `powercfg /batteryreport` XML/HTML parsing | **Yes** |
| `wake_timers` | `Power-Troubleshooter` wake sources, active timers, wake-armed devices | No |
| `live_performance` | Live CPU, RAM, Disk%, ACPI thermal zones, top processes | No |
| `boot_performance` | `Diagnostics-Performance` boot/shutdown degradation (`Event 100/200`) | No |
| `app_device_crashes` | App crashes (`1000/1001/1002`), `Display 4101`, `Kernel-PnP`, biometrics, spooler | No |
| `predictive_health` | `WHEA-Logger`, NVMe/Disk/Ntfs errors, critical `nvlddmkm`/`AMD`/`dwm.exe` GPU faults, `SMART`, `LiveKernelReports` | No *(SMART/LKR fuller with Admin)* |
| `storage_usb_health` | USB disconnects, USB Selective Suspend, PCIe ASPM, physical/logical disks | No |
| `gaming_diagnostics` | DirectX/Vulkan/shader crashes, `4101`/`4109` TDRs, anti-cheat service errors (`EAC`/`BattlEye`/`Vanguard`), HAGS/Game Mode/GameDVR, Steam/CrashDumps logs | No |
| `hardware_inventory` | Motherboard (`Win32_BaseBoard`), RAM DIMMs & `MT/s`, CPU cores/threads, GPU display modes, OS build, Secure Boot/TPM, `MSFT_PhysicalDisk` | No |

---

## Architecture

```text
winsight/
├── packages/shared/       # Cross-runtime TypeScript types, probe contracts, official feedback config
├── packages/core/         # Triage + typo fallback, noise filter, PII scrubber, 1-pass/2-pass grounding, watchdog, LLM router
├── collectors/windows/    # .NET 8 C# WinSight.Collector CLI outputting normalized JSON over stdout/file
└── apps/desktop/          # Electron + React + sql.js SQLite desktop shell & DPAPI credential store
```

---

## Quick Start (Windows Users)

No coding, Node.js, or `.NET` runtime installation required — the Windows installer bundles everything inside.

1. **Download the Installer:** **[Direct Download `WinSight Setup 0.2.0.exe`](https://github.com/nikhilshivpuja/winsight/releases/latest/download/WinSight.Setup.0.2.0.exe)** (or view **[all releases &amp; SHA-256 checksums](https://github.com/nikhilshivpuja/winsight/releases/latest)**).
2. **Run Setup:** Double-click `WinSight Setup 0.2.0.exe`.
   - *Windows SmartScreen note:* Because WinSight is currently an unsigned open-source build, Windows Defender SmartScreen may show **"Windows protected your PC"** on first launch. Click **More info → Run anyway** (or verify the SHA-256 checksum on the release page / build from source below).
3. **Complete 30-Second Setup:** Launch **WinSight** from your Desktop or Start Menu:
   - Pick an AI provider (**OpenRouter** recommended for 1-key setup, **OpenAI / Anthropic / Gemini**, or **Local LLM** with `Ollama` for 100% offline use).
   - API keys are encrypted locally using Windows DPAPI.
4. **Ask or Inspect Immediately:**
   - Click a starter question or type what went wrong in plain English (e.g., *"Why did my laptop restart half an hour ago?"* or *"Why is my game stuttering with DirectX errors?"*).
   - Click **PC Specs** in the top bar for instant hardware details with zero AI tokens, or **Health Scan** for an instant local check for early `WHEA`, `SMART`, or GPU driver errors.
   - *(Optional)* Enable **Tray Flight Recorder** in **Settings** to catch intermittent slowdowns, thermal throttling, or repeat GPU resets passively in the **Alerts** tab.

---

## Quick Start (Developers)

**Prerequisites (Windows 10/11 x64):**
- Node.js `20+` and `pnpm`
- `.NET 8 SDK` (`dotnet --version`)

```powershell
# 1. Install JS workspace dependencies
pnpm install

# 2. Build the Windows C# diagnostic collector
pnpm run collector:build

# 3. Run the Electron desktop app in dev mode (or build + launch)
pnpm run dev
# In another terminal (or after vite is ready): pnpm run start

# 4. Run typecheck and unit/pipeline tests
pnpm run typecheck
pnpm --filter @winsight/core test
```

---

## Building the Windows Installer

Build a standalone NSIS setup `.exe` (`apps/desktop/release/WinSight Setup <version>.exe`) with the self-contained single-file `.NET 8` collector bundled inside:

```powershell
pnpm run package:win
```

*(Note: Builds are currently unsigned; downloading or running an unsigned build locally will show the standard Windows SmartScreen prompt until signed or published via trusted release workflows.)*

---

## Feedback & Probe Requests

Spotted a missing Windows sensor or have feedback? Click **Request This Check via Email** inside WinSight or write to `workwithme@shivpuja.in` with `[WinSight]` in the subject.

---

## License

Licensed under the [Apache License 2.0](LICENSE).

---

<div align="center">
  <img src="apps/desktop/assets/creator-logo.png" alt="Nikhil Shivpuja" width="44" />
  <br />
  <sub>Built by Nikhil Shivpuja</sub>
</div>
