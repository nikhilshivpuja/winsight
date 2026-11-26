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
