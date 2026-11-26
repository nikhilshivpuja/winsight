# WinSight — Product Requirements Document (PRD)

**Status:** Draft (Pre-Implementation)  
**Target Platform (V1):** Windows 10 / Windows 11  
**Target Users:** Everyday Windows users from Day 1 (plain English first, verifiable technical receipts underneath)

---

## 1. Vision & Problem Statement

Windows already records detailed diagnostic evidence across Event Viewer, Reliability Monitor, Windows Update history, crash minidumps, `powercfg` reports, and live performance counters. However, these tools are fragmented, noisy, and written in cryptic system jargon designed for IT administrators.

When an everyday user’s laptop restarts unexpectedly, drains battery in a backpack, or suddenly becomes slow, they are left guessing—or searching error codes on Google and landing on spammy "PC Fixer" sites.

**WinSight** is a conversational Windows diagnostic assistant ("system detective"). Users ask natural-language questions—such as *"Why did my laptop restart half an hour ago?"* or *"Why is it so slow right now?"*—and WinSight runs targeted, read-only system probes, filters out harmless log noise, grounds findings with trusted web/community knowledge, and delivers a clear, honest, verifiable answer.

---

## 2. Core Product Principles

1. **Everyday Users from Day 1:** Zero CLI/Python setup required. Clean desktop installer, guided onboarding, and plain-English answers upfront.
2. **Never a Black Box:** Every answer exposes its "receipts"—exact local Windows evidence (Event IDs, timestamps, drivers, KB numbers), external web sources, and an inspectable pre-scrub vs. post-scrub data log.
3. **Ask Permission Upfront, Not Halfway:** Determine whether elevated permissions are needed *before* running a diagnosis, explain *why* in plain English, and ask once rather than giving a half-baked answer first.
4. **Read-Only & Safe by Default:** WinSight never silently alters the registry, kills processes, or changes system settings. Every recommended fix includes its **source** and an explicit **risk level**.
5. **Honest Uncertainty:** If logs are empty (e.g., sudden hardware/battery cutoff with no dump) or a diagnostic probe does not exist yet, say so clearly instead of guessing.
6. **Cross-Platform Ready Architecture:** Build Windows deeply first, while keeping the reasoning engine, UI, scrubber, and probe contract OS-agnostic so Linux, SteamOS/Steam Deck, and macOS collectors can be plugged in later.

---

## 3. Functional Scope (V1 — Windows)

### 3.1 Execution Modes
- **On-Demand (Default):** Runs only when the user opens WinSight. Zero background footprint, zero battery drain.
- **Optional System Tray Collector ("Flight Recorder"):** Disabled by default; users can opt in from Settings. When enabled, a lightweight background sampler records a snapshot every 60 seconds into a rolling **7-day local SQLite ring buffer**:
  - CPU %, memory pressure/commit charge, disk queue/latency, GPU %
  - Power source (AC/Battery), battery %, active power plan, CPU frequency/thermal throttling signals
  - Top 5 processes by CPU, RAM, and Disk I/O
  - Unlocks historical performance questions like *"Why was my laptop slow 2 hours ago?"*

### 3.2 V1 Diagnostic Playbooks (All 4 Required)

| Playbook | Example User Questions | Primary Windows Diagnostic Sources |
| :--- | :--- | :--- |
| **1. Unexpected Restarts & BSODs** | *"Why did my laptop restart 30 mins ago?"* / *"Did it crash?"* | `System` events (`41` Kernel-Power, `1074` shutdown initiator, `6005`/`6006`/`6008`, `1001` BugCheck, thermal/ACPI events), Reliability Monitor (`Win32_ReliabilityRecords`), Windows Update reboot/install history (`UsoClient`, `TrustedInstaller`), `C:\Windows\Minidump\*.dmp` header/faulting module metadata. |
| **2. Laptop Sleep & Battery Drain** | *"Why did it wake up in my bag?"* / *"Why is battery draining fast?"* | `powercfg /sleepstudy` & `powercfg /batteryreport` (XML/HTML parsing), `Power-Troubleshooter` / `Kernel-Power` wake sources, `powercfg /waketimers` and `/lastwake`, Modern Standby DRIPS blockers. |
| **3. Live & Recent Sluggishness** | *"Why is my PC so slow?"* / *"Why are fans spinning?"* | Live CPU/RAM/Disk/GPU metrics, active power plan & battery saver state, throttling indicators, top resource-consuming processes, active Windows Update / Defender scans, `Diagnostics-Performance/Operational` boot/shutdown degradation (`100`–`299`), plus Flight Recorder history (if enabled). |
| **4. Device & App Crashes After Updates** | *"My game/app keeps crashing"* / *"Wi-Fi/GPU broke after update"* | `Application` log (`1000` AppCrash, `1002` AppHang), Reliability Monitor failure history, GPU TDR events (`Display 4101`), `Kernel-PnP` / `UserPnp` recent driver installs, recent Windows Update KBs. |

### 3.3 Missing-Probe Fallback & Feedback Loop
- If the user asks about a problem outside WinSight's supported probes (e.g., deep packet inspection, BitLocker recovery, BIOS firmware flash errors), WinSight must:
  1. Tell the user clearly: *"WinSight doesn't have a diagnostic sensor for this yet—we'll build it soon."*
  2. Offer a **`Request This Check via Email`** action that opens a pre-filled, sanitized `mailto:` draft containing **only** the generic missing probe/topic and Windows OS edition/version—never personal logs or identifiers.

### 3.4 Proactive & Predictive Early-Warning Watchdog
When the opt-in Tray Flight Recorder is enabled (and optionally configured to start minimized at Windows login via `--tray-only`), WinSight runs a **zero-LLM-cost local predictive watchdog** every 5 minutes:
- **Deterministic Signature Matching:** Compares Flight Recorder resource trends and `predictive_health` probe deltas against a curated local catalog of known pre-failure signatures:
  - `whea_hardware_errors`: Repeating `WHEA-Logger` (`17`, `18`, `19`, `47`) corrected hardware/PCIe/CPU cache errors.
  - `storage_smart_or_io`: WMI SMART `PredictFailure = true` or repeating `stornvme` / `disk` / `ntfs` reset/bad-block events (`7`, `11`, `51`, `129`, `153`, `154`).
  - `gpu_tdr_instability`: Repeated `Display 4101` driver resets or new `LiveKernelReports` watchdog dumps.
  - `sustained_thermal_throttling`: Sustained thermal/clock throttling across Flight Recorder snapshots or `Kernel-Processor-Power 37` events.
  - `disk_saturation_trend`: Sustained `>= 90%` disk busy saturation across consecutive snapshots.
  - `memory_creep_leak`: Monotonic RAM growth on a non-browser background process across Flight Recorder history.
  - `repeated_abrupt_power_loss`: Multiple `Kernel-Power 41` (`BugcheckCode=0`) events within 7 days.
- **Anti-Fatigue & Cost Mitigations:**
  - Never calls an LLM in the background; AI + web grounding only runs if the user clicks **"Investigate with AI"** on a warning.
  - Enforces minimum repeat thresholds (never alerts on a single transient blip, except hardware SMART `PredictFailure`) and 24-hour per-rule cooldown/dismissal.
  - Surfaces alerts calmly via Windows Toast notification and an **Early Warnings** inbox card inside WinSight.

---

## 4. Permission & UAC Model

1. **Pre-Collection Triage:** When the user submits a question, WinSight classifies the intent into a playbook (or Missing-Probe Fallback) and lists the exact probes required.
2. **Upfront Permission Card:** If any required probe requires Administrator rights (e.g., `powercfg /sleepstudy`, reading protected minidumps, `Setup`/`Security` channels), WinSight pauses *before* running probes and shows:
   - Which elevated check is needed
   - Why it is needed to answer their specific question
   - Options: **`Allow & Run Full Check`** (triggers one UAC prompt for the collector binary) or **`Run Basic Checks Only`**.

---

## 5. AI, Credentials & Privacy Architecture

### 5.1 Supported AI Providers (BYOK Stored Locally)
All API keys and credentials are encrypted locally via Windows DPAPI (Electron `safeStorage`) and never stored in plaintext.
- **OpenRouter (Recommended Default for Everyday Users):** Single-key setup, curated model presets (`Fast` vs. `Deep Reasoning`), and native web-grounding support (`:online`).
- **Direct Cloud LLMs:** OpenAI, Anthropic, Google Gemini.
- **Local / Self-Hosted LLMs:** Ollama, LM Studio, or any OpenAI-compatible local/LAN endpoint (`baseUrl` + optional API key), enabling offline/private diagnosis.

### 5.2 Deterministic Noise Filtering
Before passing events to the AI, a deterministic filter suppresses known harmless background Windows chatter (such as routine `DistributedCOM 10016` permission warnings or benign service template notices) unless directly tied to the incident timestamp.

### 5.3 Local PII Scrubber & Pre/Post-Scrub Audit Log
- **Mandatory Scrubbing:** Before any data leaves the machine to a cloud LLM or web search, a local scrubber replaces:
  - Windows username & user SID
  - Computer / hostname
  - User profile file paths (`C:\Users\<name>\...`)
  - Wi-Fi SSIDs, MAC addresses, and internal/public IP addresses
- **Pre-Scrub & Post-Scrub Logging:** Every diagnostic run logs **both** the raw collected JSON (pre-scrub) and the exact sanitized payload (post-scrub) in local SQLite.
  - No mandatory blocking preview dialog before every query (keeps UX fast for everyday users).
  - An **"Inspect Data & Prompts"** drawer on every answer lets curious users verify exactly what was read vs. what was sent.
  - Auto-pruned on a rolling 14-day window, with a one-click **"Clear Diagnostic History"** control.

---

## 6. Web Grounding & Anti-Spam Strategy

### 6.1 Search Provider Architecture
- **Tier 1 (Zero Extra Key — Default with OpenRouter):** OpenRouter `:online` / `web` plugin so everyday users only configure a single OpenRouter key.
- **Tier 2 (Direct Search APIs — Full Filtering & Local-LLM Support):** Optional user keys for **Brave Search API** (1,000 free searches/month) or **Exa** (2,500 free searches/month), plus extensible adapters for **Serper.dev** and **Tavily**.
- *(Future option: A lightweight, rate-limited hosted search proxy if needed to remove search-key setup for Local-LLM/direct-key users.)*

### 6.2 Trusted Sources & Anti-Installer Guardrails
Searching Windows errors online is plagued by SEO-spam sites pushing questionable "PC Repair" or "Driver Updater" installers. WinSight enforces strict grounding rules:
- **Prioritized Domains:** `learn.microsoft.com`, `support.microsoft.com`, `reddit.com` (`r/Windows11`, `r/Windows10`, `r/TechSupport`, OEM subs), `elevenforum.com`, `tenforums.com`, `bleepingcomputer.com`, `github.com`, and official vendor domains (`nvidia.com`, `amd.com`, `intel.com`, `dell.com`, `lenovo.com`, `hp.com`, `asus.com`).
- **Installer/Spam Filtering:** Exclude known SEO-spam fixer domains; instruct the reasoning layer to disregard any guide pushing a third-party executable/installer unless it is from an official vendor or has independent corroboration across trusted community sources.

---

## 7. Response UX & Safety Format

Every WinSight diagnostic response follows a consistent structure:
1. **Bottom Line:** 2–3 sentences in plain English explaining *What happened* and *Most likely why*, tagged with a **Confidence Badge** (`Confirmed` | `Likely` | `Inconclusive`).
2. **Recommended Next Steps:** Actionable, read-only guidance where **every item** displays:
   - **Risk Label:** `Safe` | `Needs Restart` | `Advanced`
   - **Source Citation:** Clickable URL to the trusted guide/Microsoft doc/community thread.
3. **Receipts (Expandable Drawer):**
   - Local Windows evidence (Event IDs, channels, timestamps, driver/KB identifiers)
   - Pre-scrub vs. Post-scrub data comparison.

---

## 8. Technical Architecture ("How We Build It")

### 8.1 V1 Stack & Migration Boundary
- **Desktop App & Tray (V1):** **Electron + React + TypeScript + Vite** (packages into a standard Windows installer, native System Tray, DPAPI `safeStorage`).
- **Windows Collector Sidecar (V1):** **C# / .NET 8 CLI (`WinSight.Collector.exe`)** for native `EventLogReader`, CIM/WMI, `powercfg`, minidump metadata inspection, and single-run UAC elevation (`runas`).
- **OS-Agnostic Core (`packages/core`):** Triage router, noise filter, PII scrubber, audit logger, LLM provider router, web search & anti-spam filter, response formatter—zero Electron dependencies.
- **Shared Probe Contract (`packages/shared`):** Strongly typed JSON schemas separating OS collectors from the analysis/UI brain.
- **UI Bridge Abstraction:** The React frontend communicates only through a thin `PlatformBridge` interface (`invoke`), keeping the UI and core cleanly portable for an eventual migration from **Electron + .NET 8** to **Tauri + Rust**.
- **Local Database:** **SQLite** for conversation history, pre/post-scrub audit trail, and opt-in Flight Recorder snapshots.

### 8.2 Repository Layout
```text
winsight/
├── apps/
│   └── desktop/             # Electron main/preload, Tray, UAC launcher, React UI
├── packages/
│   ├── core/                # OS-agnostic triage, noise filter, scrubber, LLM & web layers
│   └── shared/              # Probe request/response JSON contracts & types
└── collectors/
    └── windows/             # .NET 8 native Windows diagnostic collector CLI
```

---

## 9. Multi-Platform & Future Roadmap (Post-V1)

Because `packages/core` and `apps/desktop` depend only on the JSON Probe Contract:
1. **V1.x — Windows Gaming Diagnostics:** Add probes for DirectX/Vulkan crashes, GPU driver resets, anti-cheat failures, shader compilation stalls, and frame-pacing bottlenecks; evaluate distribution via **Steam Store (Utilities)**.
2. **V2 — Linux & SteamOS / Steam Deck:** Implement `collectors/linux` (`journalctl`, `dmesg`, `coredumpctl`, `/sys/class/thermal`, `upower`, `apt`/`pacman`/`dnf`) plus Steam/Proton/Gamescope log probes.
3. **V3 — macOS:** Implement `collectors/macos` (Unified Log `log show`, `.ips` crash/panic reports, `pmset -g log` sleep/wake battery diagnostics) with TCC/Full Disk Access onboarding.

---

## 10. V1 Non-Goals & Open Items

### Explicit V1 Non-Goals
- Automatic or silent system modifications (no auto-editing Registry, killing services, or uninstalling drivers).
- Antivirus / malware forensics replacement.
- Deep network packet capture or enterprise multi-PC fleet management.

### Confirmed Decisions & Remaining Configuration
1. **Stack (Confirmed):** **Electron + React/TypeScript + .NET 8 Collector** for V1, isolated behind a thin IPC bridge and JSON probe contract for future migration to **Tauri + Rust**.
2. **Feedback Email (Configurable):** Stored as a configurable constant/setting for the Missing-Probe `mailto:` fallback (final email address to be plugged in later).
