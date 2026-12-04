# WinSight — Future Improvements & Backlog

This document captures planned post-V1 enhancements and architectural improvements discussed during V1 development so we can pick them up cleanly later.

---

## 1. Git-Based Signed Signature Feed + Automated PRs (Priority)

**Goal:** Catch newly discovered Windows Update KB bugs, bad GPU/Wi-Fi driver versions, and emerging failure patterns **without** running a backend server or shipping a new desktop installer for every rule.

### How It Works
1. **Static `signatures.json` in GitHub (Zero Backend):**
   - Host a versioned `signatures.json` file directly in the `winsight` GitHub repo (or GitHub Pages) with an accompanying `signatures.json.sig`.
   - WinSight fetches the feed at most once every **24 hours** (using `ETag` / `If-None-Match` caching and keeping the last verified copy locally so offline machines still work).
   - `packages/core/src/watchdog.ts` merges these feed rules alongside the built-in 7 universal Windows signatures (`WHEA`, storage/SMART, GPU TDR, thermal throttling, disk saturation, memory creep, repeated Kernel-Power 41).
2. **Automated Daily GitHub Action → Pull Request:**
   - A scheduled GitHub Action (`cron: daily`) checks official **Microsoft Windows Release Health / Known Issues** feeds and curated vendor/community advisories.
   - When a new KB issue or driver regression matches a structured rule template, the workflow opens a **Pull Request** editing `signatures.json` for human review before merging—never auto-publishing unverified community rumors.
3. **Security & Trust Guardrails:**
   - **Ed25519 Signature Verification:** Bake a public verification key into WinSight so tampered/unsigned feed files are rejected automatically (sign on PR merge / release tag).
   - **Strictly Read-Only Rule Schema:** Rules in `signatures.json` may only specify passive matchers (Event IDs, provider names, KB numbers, driver version ranges, plain-English risk summaries, and trusted Microsoft/vendor citation URLs)—never shell commands, registry edits, or third-party executable downloads.

---

## 2. Smarter Watchdog Re-Alert Debouncing

- **Current behavior:** Snoozing or clicking **Investigate with AI** suppresses a warning for 24 hours (`dismissedUntil`). After 24 hours, if older events (e.g., 2 `Kernel-Power 41` events from 3 days ago) are still inside the 7-day or 48-hour lookback window, the warning can re-appear even if nothing new happened.
- **Improvement:** Record `acknowledgedLatestTimestamp` (and/or `acknowledgedEventIds`) on `EarlyWarning` when dismissed or investigated, and only re-alert if **newer** matching events occur after that timestamp.

---

## 3. Unattended Elevated SMART & `LiveKernelReports` Checks

- **Current behavior:** Background tray scans run unprivileged to avoid UAC popups every 5 minutes, and the UI offers a one-click **Run Deep Scan (Admin)** button when SMART (`root\wmi`) or `C:\Windows\LiveKernelReports` is restricted.
- **Improvement:** When packaging an MSI/NSIS installer later, optionally offer a scoped, read-only Windows Scheduled Task (configured once during install) so SMART pre-failure prediction runs unattended without periodic UAC prompts.

---

## 4. Onboarding, Feedback & Search Scaling

- **Feedback Email:** Replace the placeholder `feedback@winsight.local` default in `apps/desktop/electron/storage.ts` with the production support inbox for Missing-Probe `mailto:` requests.
- **Optional Rate-Limited Search Proxy:** If non-OpenRouter / Local-LLM everyday users struggle with setting up a separate Brave or Exa search key, consider a lightweight rate-limited proxy (e.g. Cloudflare Worker + Serper/Exa) enforcing the trusted-domain allowlist centrally.

---

## 5. Multi-Platform & Shell Migration Roadmap

- **Windows Gaming Probes:** Add DirectX/Vulkan crash, anti-cheat, shader compilation stall, and frame-time stutter probes; evaluate **Steam Store (Utilities)** release.
- **Linux & SteamOS / Steam Deck (`collectors/linux`):** `journalctl`, `dmesg`, `coredumpctl`, `/sys/class/thermal`, `upower`, package history, plus Steam/Proton/Gamescope log probes.
- **macOS (`collectors/macos`):** Unified Log (`log show`), `.ips` crash/panic reports, `pmset -g log` sleep/battery diagnostics.
- **Tauri v2 + Rust Migration:** Swap the Electron shell (`apps/desktop/electron`) for Tauri + Rust while keeping the React UI (behind `PlatformBridge`), `packages/core`, and the `1.0` JSON Probe Contract intact.

---

## 6. Public Release & Launch Checklist (Reddit → Product Hunt)

**Distribution Model:** Keep the repository **open source** (for user trust on UAC/log-reading security) and attach a pre-built **`WinSight Setup.exe`** installer on GitHub Releases so everyday users don't need Node or `.NET 8` SDK.

### Pre-Release Checklist (Before Posting Anywhere)
1. **Repository Essentials:** Add a clear `README.md` (with screenshots, architecture summary, how local PII scrubbing + pre/post-scrub auditing works, and quick setup for OpenRouter / Ollama) and an open-source `LICENSE` (e.g., MIT).
2. **Standalone Installer Build & Clean-PC Test:** Run `dotnet publish -c Release -r win-x64 --self-contained` + `pnpm --filter @winsight/desktop package:win` and verify `WinSight Setup.exe` on a clean Windows machine without Node or `.NET 8` SDK installed.
3. **SmartScreen & Trust Transparency:** Because an unsigned `.exe` triggers Windows SmartScreen warnings initially, publish SHA-256 checksums + a VirusTotal link alongside the GitHub Release.
4. **Feedback Email & Icon Polish:** Replace `feedback@winsight.local` with a real email or GitHub Issues link, and optionally abstract the literal Windows flag silhouette slightly before submitting to public app stores or Product Hunt to avoid trademark friction (while keeping the dark rounded-square + dissolving-pixels motif for 16px tray & multi-OS branding).

### Launch Sequence
1. **Phase 1 — Reddit First (`r/windowsapps`, `r/software`, `r/coolgithubprojects`, `r/SideProject`):** Gather real-world feedback across Dell/Lenovo/HP/ASUS hardware, uncover missing probes, and refine onboarding. Lead with *Open Source + Read-Only + Inspectable Pre/Post-Scrub Audit + Upfront UAC*.
2. **Phase 2 — Product Hunt (1–2 Weeks Later):** Launch once installer friction is ironed out, with a 30-second demo GIF/video and a frictionless 3-step OpenRouter/Ollama onboarding flow.

---

## 7. On-Demand 2-Pass AI Web Grounding ("Dive Deeper with AI") (Implemented)

To keep initial answers fast and low-cost while still giving users deep cross-log grounding when logs look ambiguous, `packages/core` and `@winsight/desktop` pair a **fast 1-pass default** with an explicit **Dive deeper with AI (2-pass search)** button on every `DiagnosisCard` (highlighted when confidence is `Inconclusive` or `Likely`):

1. **Fast 1-Pass Default + Audit Snapshot Reuse (`collectorResponseFromAudit`):** Initial queries use deterministic `buildDiagnosticSearchQueries` (`groundingMode: 'fast_1pass'`). Clicking **Dive deeper with AI** rehydrates the already-collected log snapshot from SQLite `audit_logs` (`deepGrounding: true`, `groundingMode: 'deep_2pass'`) without re-running the C# collector probes.
2. **Anti-Confirmation Bias (`QUERY_PLANNER_SYSTEM_PROMPT`):** Instructs the planner to treat logs neutrally and generate competing hypotheses rather than locking onto a single unverified subsystem.
3. **Narrow + Broad Query Ladder:** Requests 1–2 narrow queries (anchored on exact error/Event IDs or hardware models) paired with 1–2 broad neutral symptom queries covering alternative causes (power delivery, firmware/BIOS, drivers, thermals). For OpenRouter `:online`, these are passed as `targetedSearchHints`; for Brave/Exa/Serper/Tavily, they are paired with the trusted-site bias filter (`DEFAULT_SITE_BIAS`).
4. **Post-Query PII Scrubbing & Token Sanitization (`sanitizeSearchQuery`):** Every candidate AI query is stripped of quotes, URLs, Windows paths, and registry keys, passed through `scrubText` with pre-scrub `filtered.machineContext`, stripped of redaction placeholders (`<USER>`, `<HOSTNAME>`), and capped cleanly at 100 characters before reaching any search provider. Step 1 also forces `useOpenRouterOnline: false` so OpenRouter never bills an intermediate search.
5. **Small-Model JSON Resilience (`parsePlannedQueriesJson`):** Defensively strips markdown fences, extracts balanced `{...}` blocks, ignores non-string entries, and falls back to deterministic `buildDiagnosticSearchQueries` without failing the diagnosis if Step 1 returns malformed JSON or errors out.
6. **Completed-Step Follow-Ups & Rotating Local App Logs:** Users can check off already-tried recommendations on `DiagnosisCard` and add what still happens (`completedSteps` + `followUpNote`), which are excluded from both Step 1 query generation and Step 2 `nextSteps`. WinSight also writes rotating local operational logs (`<userData>/logs/winsight.log`, max 1.5 MB + `.1` backup, secret-redacted) covering startup, collector timings/failures, Tray Flight Recorder errors, and Step 1 fallback events, inspectable in **Settings → View App Logs**.
   *(Also retains `needsAiQueryPlanning` in `web-grounding.ts` for any future optional auto-2-pass Settings toggle.)*

---

## 8. Windows Gaming Diagnostics (Implemented)

Added dedicated gaming crash, stutter, and configuration telemetry across `@winsight/shared`, `@winsight/core`, `@winsight/desktop`, and `WinSight.Collector`:

- **Playbook & Triage (`gaming_performance`):** Automatically routes DirectX/DX11/DX12/DXGI, Vulkan, shader, `4101` TDR/`nvlddmkm`/`amdkmdag`, EasyAntiCheat/BattlEye/Vanguard, FPS stutter, HAGS, and Steam crash queries to `gaming_diagnostics`, `app_device_crashes`, `live_performance`, `predictive_health`, and `restart_events`.
- **Collector Probe (`GamingDiagnosticsProbe.cs`):** Read-only, unprivileged probe collecting:
  - System GPU resets (`Display 4101`/`4109`, `nvlddmkm` `14`/`13`/`153`, `amdkmdag`)
  - Anti-cheat service failures (`Service Control Manager` events matching `EasyAntiCheat`, `BEService`/`BattlEye`, `vgk`/`vgc` Vanguard, `Ricochet`, `FairFight`, etc.)
  - Application crashes (`1000`/`1001`/`1002`) involving `d3d11.dll`, `d3d12.dll`, `dxgi.dll`, `vulkan-1.dll`, GPU/engine DLLs, or game launchers
  - Graphics registry state (`HwSchMode` HAGS toggle, `AutoGameModeEnabled`, `GameDVR_Enabled`), active power plan, and thermal zones
  - Recent `LiveKernelReports\WATCHDOG` / `%LOCALAPPDATA%\CrashDumps` `.dmp` timestamps and Steam `logs/*.txt` error tails
- **Verified State Guardrails:** `extractVerifiedSystemState` and `filterRedundantRecommendations` check `hagsEnabled` and `gameModeEnabled` so WinSight never suggests toggling a setting that is already in the recommended state.

---

## 9. Deliberate Proactive Alerts Lifecycle & Repeat Tracking (Implemented)

Upgraded the predictive alert lifecycle across `@winsight/shared`, `@winsight/core`, SQLite persistence, and the React UI:

- **Sidebar Tabs & Tag Filters:** Split the left sidebar into **Questions** (`Asked Questions`) and **Alerts** (`Proactive Alerts`) with tag filters (`All`, `Active`, `Snoozed`, `Ignored`) and status/count pills (`Nx detected`, `Active` / `Snoozed 24h` / `Ignored`).
- **Evidence Fingerprinting & Repeat History (`watchdog.ts`):** Tracks `occurrenceCount` and up to 100 `occurrenceTimestamps[]` per rule, deduplicated by underlying event ID/timestamp fingerprint (and 15-minute buckets for continuous Flight Recorder spikes) so background 5-minute scans never inflate counts on stale logs.
- **Ignore 24h vs. Ignore Forever vs. Investigated:**
  - **Ignore 24h (Count Repeats):** Silences notifications/banners for 24h while continuing to increment repeat counts and timestamps silently; only re-alerts if repeats occurred or new events arrive.
  - **Ignore Forever / Un-ignore:** Permanently mutes banners/toasts while remaining filterable under the **Ignored** tag.
  - **Investigate with AI:** Transitions the alert into **Questions** (`status: 'investigated'`, stamped with `investigatedAt`), ensuring the 48h/7d log window never re-triggers that alert unless newer incidents occur strictly after the investigation.

---

## 10. Native Windows Hardware Specs Module & Installer Packaging (Implemented)

- **Native Specs Collector (`HardwareInventoryProbe.cs` & `ProbeHelpers.CollectHardwareProfile`):** Reads `Win32_BaseBoard` (motherboard manufacturer/model), `Win32_PhysicalMemory` & `Win32_PhysicalMemoryArray` (per-DIMM capacity, `MT/s` clock speed, slots), CPU cores/threads/max clock, `Win32_VideoController` display resolution/refresh rate/VRAM, OS build, Secure Boot (`UEFISecureBootEnabled`), TPM state, and `MSFT_PhysicalDisk` drives cleanly without third-party utilities.
- **Triage & UI (`hardware_info` & `HardwareSpecsModal.tsx`):** Routes spec/RAM/motherboard/BIOS/TPM/Secure Boot questions to `hardware_inventory` and adds a zero-AI-cost **PC Specs** modal in the topbar with one-click **Copy Specs**.
- **NSIS Installer Pipeline (`package:win`):** Resolves `sql-wasm.wasm` cleanly inside packaged Electron ASAR bundles, publishes `WinSight.Collector` self-contained single-file for `win-x64`, and packages a wizard-style NSIS `.exe` installer via `electron-builder`.

---

## 11. Event 1000 vs. 1001/1002 Separation, Exe Crash Bucketing & WER ACL Reporting (Implemented)

- **Separate Event ID Queries (`AppDeviceCrashesProbe.cs` & `GamingDiagnosticsProbe.cs`):** Separates `Event 1000` (`APPCRASH`) from `Event 1002` (`AppHang`) and `Event 1001` (`WER` informational) so 1001 entries never inflate crash counts or crowd out real crashes.
- **Faulting Executable Bucketing & Dedup (`noise-filter.ts` & `AppDeviceCrashesProbe.cs`):** Groups `Event 1000` by faulting executable basename (even across varying timestamps/PIDs/offsets), collapses repeats into `[repeated Nx in window]` so long-tail apps stay visible in top receipts, and generates a one-line concentration summary (e.g., `"UnrealEditor.exe accounts for 19 of 25 Event 1000 crashes (76%), alongside 6 other app(s) crashing once each."`).
- **Explicit WER `ReportArchive` ACL & CrashDumps Checks (`ProbeHelpers.cs`):** Reads unprivileged `.dmp` metadata in `%LOCALAPPDATA%\CrashDumps` and counts only readable `Report.wer` files inside `%ProgramData%\Microsoft\Windows\WER\ReportArchive`, emitting explicit Access Denied counts/warnings (`werArchiveAccessDeniedFolders` of `werArchiveTotalFoldersSeen`) instead of treating folder names as reports.
