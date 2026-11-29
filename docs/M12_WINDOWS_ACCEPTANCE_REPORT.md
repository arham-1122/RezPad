# RezPad M12 — Windows Acceptance Test Procedure & Execution Report

**Product:** RezPad (`v1.0.0`) & RezPad Companion (`mckmebgbfmfijinodnhamikhjcmgogdf`)  
**Installer Artifact:** `resumecue\dist\RezPad-1.0.0-setup.exe` (`130,569,772` bytes, SHA-256 `c925e7cf34069c2f40ead7343f7c31d6baefe11da06fe69f95d58cf1cf9cc70f`)  
**Host Environment Audited:** Microsoft Windows 11 Pro Build 22621 (64-bit), Intel Core i7-3520M @ 2.90GHz (2 cores / 4 threads), 7.7 GB RAM, single display (`\\.\DISPLAY1`, `1600x900`), local user `Admin` (`%APPDATA%\ResumeCue` live primary data present; `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host` registered to source dev tree; `WindowsSandboxAvailable: False`; 1 enabled Windows account).

---

## Executive Acceptance Decision

**CAN REZPAD PROCEED TO FINAL SIGNING AND PUBLIC RELEASE?**  
**HOLD FOR SIGNING & INTERACTIVE DESKTOP QA (CONDITIONALLY READY).**

- **Code Signing Status:** **BLOCKED** — No Windows Authenticode certificate configured (`Get-AuthenticodeSignature`: `NotSigned` on `RezPad-1.0.0-setup.exe`, `resumecue.exe`, `resumecue-host.exe`).
- **Automated & Disposable-Sandbox Verification:** **PASS** — `SHA256SUMS.txt` (`0` mismatches), NSIS `app-64.7z` internal payload inspection, packaged `configure-manifest.ps1` execution on `RezPad (x86) & 'QA' Café\`, live packaged `resumecue-host.exe` named-pipe handshake, and 293/293 Vitest tests (`typecheck` 0 errors, `lint` 0 errors).
- **Interactive Windows GUI / Multi-Monitor / Chrome / Sleep-Lock QA:** **NOT VERIFIED** — Cannot be executed non-destructively in this session because only one enabled local Windows account (`Admin`) exists with live `%APPDATA%\ResumeCue\` data, live `chrome.exe` session, `WindowsSandboxAvailable: False`, and 1 physical monitor (`1600x900`). Because `appPaths.ts` resolves `FOLDERID_RoamingAppData` (`app.getPath('appData')`) via Win32 shell folders, launching `resumecue.exe` under `Admin` would touch the primary user's real `%APPDATA%\ResumeCue\resumecue.db` (strictly prohibited).

---

## TEST 1 — WINDOWS NSIS INSTALLER (`dist\RezPad-1.0.0-setup.exe`)

| ID | Test Case | Status | Evidence / Notes |
| --- | --- | --- | --- |
| T1.1 | Installer Checksum & PE Metadata | **PASS** | `SHA256SUMS.txt`: `0` mismatches. `RezPad-1.0.0-setup.exe` PE `ProductName=RezPad`, `FileVersion=1.0.0`. `resumecue.exe` PE `ProductName=RezPad`, `InternalName=resumecue`. |
| T1.2 | NSIS Internal Payload (`app-64.7z`) | **PASS** | Verified via `7z-x64.exe l`: contains `resumecue.exe`, `resources\app.asar`, `better-sqlite3` & `get-windows` native Win32 bindings, `resources\native-host\{Program.cs,com.resumecue.native_host.json,configure-manifest.ps1,resumecue-host.exe}`, `resources\extensions\chrome\{manifest.json,background.js}`, and `$R0\Uninstall resumecue.exe`. |
| T1.3 | Special-Character & Non-ASCII Manifest Repair | **PASS** | Ran packaged `configure-manifest.ps1` in disposable `$TEMP\...\RezPad (x86) & 'QA' Café\`: exit `0`, BOM-free UTF-8 (`HAS_UTF8_BOM=False`), valid JSON `path` pointing to existing `resumecue-host.exe`, preserved `allowed_origins`. |
| T1.4 | Live Interactive Install (Standard & Special Paths), Shortcuts, Add/Remove Programs, Single-Instance, Upgrade, Uninstall & Reinstall | **NOT VERIFIED** | Blocked from automated execution to protect primary `%APPDATA%\ResumeCue\` and `HKCU` registry. |

### Manual Execution Procedure (Disposable Windows Test User / Clean VM)
1. **Create Disposable Windows Profile:** Sign in as a dedicated QA standard/admin user (or Windows Sandbox / clean VM) where `%APPDATA%\ResumeCue\` does not hold personal production data.
2. **Pre-Upgrade Legacy Seed (for Upgrade Continuity):** Before installing, optionally copy a disposable test `resumecue.db` + `attachments\` into `%APPDATA%\ResumeCue\`, or install an older ResumeCue/Reflow build and create 1 test checkpoint.
3. **Fresh / Standard Install (T1.4a):** Run `RezPad-1.0.0-setup.exe` -> verify wizard displays **RezPad** -> install to `C:\Users\<QA>\AppData\Local\Programs\RezPad`. Verify Desktop & Start Menu shortcuts say **RezPad** and launch `resumecue.exe`.
4. **Special-Character Install (T1.4b):** Uninstall and reinstall into `C:\Users\<QA>\Desktop\RezPad (x86) & 'QA' Café`. Confirm installer completes cleanly (`Abort` not triggered), inspect `<installDir>\resources\native-host\com.resumecue.native_host.json` for BOM-free JSON pointing to `<installDir>\resources\native-host\resumecue-host.exe`, and inspect `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host`.
5. **Add/Remove Programs & Launch Metadata:** Open Windows *Installed Apps*, confirm entry name is **RezPad** (`1.0.0`). Launch **RezPad**, verify window title is `RezPad - Local Context Recovery`, tray tooltip is `RezPad — Context Recovery (Monitoring: OFF)`, and Settings -> Runtime Environment shows `RezPad`.
6. **Single-Instance Verification:** Minimize RezPad to system tray (`Close` with `closeToTray=true`), then double-click the **RezPad** Desktop shortcut again. Confirm existing window restores/focuses and Task Manager shows no duplicate RezPad main/pipe processes.
7. **Upgrade / Uninstall / Reinstall Data Continuity:** Create a checkpoint, record `%APPDATA%\ResumeCue\resumecue.db` SHA-256/row count, uninstall **RezPad** via *Installed Apps*, confirm `resumecue.exe` and `HKCU\...\com.resumecue.native_host` are removed while `%APPDATA%\ResumeCue\` remains intact. Reinstall **RezPad** and verify all prior checkpoints and attachments load immediately.

---

## TEST 2 — CHROME COMPANION (`dist\win-unpacked\resources\extensions\chrome`)

| ID | Test Case | Status | Evidence / Notes |
| --- | --- | --- | --- |
| T2.1 | Manifest Branding, Permissions & Key ID | **PASS** | Packaged `manifest.json`: `"name": "RezPad Companion"`, `"default_title": "RezPad Companion"`, `"key"` intact (`mckmebgbfmfijinodnhamikhjcmgogdf`), permissions `["tabs", "nativeMessaging"]`. |
| T2.2 | Live Packaged `resumecue-host.exe` Pipe Handshake & Privacy Gate | **PASS** | Spawned packaged `dist\win-unpacked\resources\native-host\resumecue-host.exe` against `NativeHostBridge` (`\\.\pipe\rezpad-m12-...`). Host connected, received `MONITORING_STATE {enabled:false}`, rejected `TAB_ACTIVITY` while OFF (`0` SQLite rows), then accepted `TAB_ACTIVITY` when `Monitoring ON` + Chrome foreground, stripping `?token=abc`. |
| T2.3 | Interactive Google Chrome Session, Chrome Restart, Extension Disable/Enable, Desktop App Restart | **NOT VERIFIED** | User has live `chrome.exe` running on `Admin`; automated Chrome profile manipulation avoided. |

### Manual Execution Procedure
1. In the disposable QA environment after installing RezPad, open Google Chrome -> `chrome://extensions` -> enable **Developer mode** -> **Load unpacked** -> select `<installDir>\resources\extensions\chrome` (or `dist\win-unpacked\resources\extensions\chrome` when registered).
2. Confirm card title is **RezPad Companion**, ID is `mckmebgbfmfijinodnhamikhjcmgogdf`, and toolbar tooltip reads `RezPad Companion`.
3. With RezPad Monitoring **OFF**, open and switch 3 Chrome tabs (`https://example.com?secret=123`). Confirm RezPad Settings shows extension connected/standby as appropriate and **Activity Timeline** records **0** browser rows.
4. Toggle RezPad Monitoring **ON**, bring Chrome to foreground, switch tabs, and verify RezPad logs the active tab title and query-stripped URL (`https://example.com/`).
5. Close Chrome completely, reopen Chrome, switch tabs -> confirm automatic reconnection and tab sync resumes.
6. Disable **RezPad Companion** in `chrome://extensions`, wait 3 seconds, re-enable -> confirm Settings status transitions Connected -> Standby -> Connected and resumes sync.
7. Close & quit RezPad desktop completely (`Quit RezPad` in tray), wait 5s, relaunch RezPad (Monitoring defaults to **OFF**), toggle Monitoring **ON** -> confirm MV3 service worker backoff reconnects automatically (`2s..30s`) without reinstalling extension.

---

## TEST 3 — WINDOWS LIFECYCLE & TRAY SYNC

| ID | Test Case | Status | Evidence / Notes |
| --- | --- | --- | --- |
| T3.1 | Automated State Transitions, Tray Sync, Single-Instance Guards & Clean Destroy | **PASS** | Automated Vitest suites verified `requestSingleInstanceLock` / `second-instance` presence, centralized `ON_MONITORING_STATUS_CHANGED` & `ON_PRESENCE_STATE_CHANGED` single-broadcast on tray/backup transitions, `TrayService.destroy()` unsubscribe, and away/locked/suspended/wake-while-locked transitions (`293/293` passing). |
| T3.2 | Live Windows Tray UI, `Win+L`, Sleep/Resume, Wake-While-Locked, Shutdown/Restart | **NOT VERIFIED** | Physical Windows lock/sleep power transitions and GUI tray interaction cannot be triggered from headless automation. |

### Manual Execution Procedure
1. Launch RezPad -> verify startup Monitoring is **OFF** and a single **RezPad** tray icon appears.
2. Click Window Close (`X`) with `closeToTray=true` -> verify window hides to tray with zero prompt; click tray icon -> verify window restores/focuses; repeat 5× and verify Task Manager still shows only 1 tray icon and stable process count.
3. Right-click tray icon -> click **Start Monitoring** -> verify RezPad top-bar `MasterSwitch` updates immediately to **ON** without clicking inside the app window. Click **Pause Monitoring** in tray -> verify `MasterSwitch` updates to **OFF**.
4. Toggle Monitoring **ON** -> press `Win+L` (wait 10s) -> unlock Windows -> verify Context Recovery notification (`RezPad — Welcome Back`) and Dashboard recovery card appear without duplicate notifications.
5. Toggle Monitoring **ON** -> put PC to Sleep -> wake PC to the Windows lock screen (stay on lock screen 10s BEFORE entering PIN/password) -> log in -> verify recovery interruption duration covers full sleep + lock interval and did **not** prematurely mark `returned` while locked.
6. Right-click tray -> **Quit RezPad** -> verify tray icon disappears cleanly with zero lingering `resumecue.exe` / `resumecue-host.exe` processes in Task Manager, then relaunch RezPad and confirm Monitoring starts **OFF**.

---

## TEST 4 — SCREEN AND AUDIO CAPTURE

| ID | Test Case | Status | Evidence / Notes |
| --- | --- | --- | --- |
| T4.1 | Automated Capture Gates, 9-MIME Signature Validation, Overlay Ownership & Mid-Record Cancel Guard | **PASS** | Verified via `attachmentDatabase.test.ts`, `m10HardeningAndSecurity.test.ts`, `regionCapture.test.ts`, `screenshotLightbox.test.ts`, and `voiceRecording.test.ts` (including `CheckpointModal` cancel-during-recording race fix). |
| T4.2 | Live Microphone Recording, Cancel, Playback & Region Screenshot on Single Display | **NOT VERIFIED** | Requires interactive GUI + microphone/audio device. |
| T4.3 | Multi-Monitor & Fractional DPI Scaling (100% / 125% / 150% / 175%) | **NOT VERIFIED / BLOCKED BY HARDWARE** | Current host has only `1` connected monitor (`1600x900`). Requires secondary monitor setup. |

### Manual Execution Procedure
1. Toggle Monitoring **ON** -> click **New Checkpoint** -> **Capture Screenshot** -> test Screen Capture, Window Capture, and **Select Area** (`Ctrl+Alt+Shift+S`). Verify RezPad window hides cleanly before overlay appears, drag backwards/forwards across regions, confirm no clipped UI, and verify cropped preview opens in `ScreenshotLightbox` (`resumecue-media://`).
2. Connect a second monitor with mismatched fractional DPI (e.g., Primary `125%` + Secondary `150%` or `175%`), run **Select Area** on each display independently, and confirm crop coordinates match exact selected desktop bounds cleanly.
3. Click **Record Voice Note**, speak 5s, click **Cancel / Discard** mid-recording (and also test closing modal mid-recording) -> confirm microphone indicator turns off immediately and no orphaned recording revives. Record another 5s voice note, save checkpoint, play back via `AudioPlayer`, close & reopen RezPad, and verify attachment playback still works when Monitoring is **OFF**.

---

## TEST 5 — PERFORMANCE & RESOURCE MEASUREMENTS

| ID | Test Case | Status | Observed Measurements (Actual Hardware) |
| --- | --- | --- | --- |
| T5.1 | 100k-Row SQLite Scalability Benchmark (`test/scalability.test.ts`) | **PASS** | Host: Win 11 Pro Build 22621, i7-3520M 2c/4t, 7.7GB RAM, 5400 RPM SATA HDD. First page: `2.22 ms`; Mid page (50k): `12.69 ms`; Deep page (99.9k): `24.65 ms`; Checkpoint page + attachments: `3.99 ms`; Search: `1.79 ms`; DB size (100k act + 10k cp): `62.06 MB`; V8 Heap: `14.10 MB`; RSS: `67.02 MB` (`70,884 ms` total). |
| T5.2 | Disposable Idle CPU, Active 1,000-Switch Soak & Pipe Latency Probe (`m12_soak_probe`) | **PASS** | Startup RSS: `55.52 MB` (Heap `12.57 MB`); **10s Idle (Monitoring OFF) CPU:** `0.000%` (RSS `55.52 MB`); **1,000 switches + 50 PNG/WebM checkpoint create/delete cycles:** `8,370 ms`, CPU `11.39%`, Post-soak RSS `79.06 MB` (Heap `16.70 MB`), `1,002` activity rows, `25` remaining checkpoints, DB size `608 KB`. |
| T5.3 | 30-Minute Sustained Interactive Electron GUI Soak | **NOT VERIFIED** | Full Electron Chromium + GPU + tray GUI 30-min soak requires running `resumecue.exe` interactively under the disposable Windows QA account. |

### Manual 30-Minute Sustained Procedure
1. Launch installed `RezPad` in disposable QA profile and record Task Manager **Memory (Private Working Set)** & **CPU %** at launch (Monitoring **OFF**, idle 5 min).
2. Enable Monitoring **ON**, connect **RezPad Companion**, and work normally across apps + Chrome tabs for >= 30 minutes (including 10+ window switches/min and 3 voice record+cancel cycles + 3 region captures).
3. Record Task Manager **CPU %**, **Memory**, and `%APPDATA%\ResumeCue\resumecue.db` size at `t=0`, `t=15m`, and `t=30m`; verify zero steady-state memory growth and responsive UI navigation across Dashboard, Activity, Checkpoints, Analytics, and Settings.

---

## SUMMARY MATRIX & RELEASE GATE

- **Verified Automatically (PASS):** Checksums (`SHA256SUMS.txt` `0` mismatches), PE metadata, NSIS `app-64.7z` contents, special-character + non-ASCII manifest configuration, live `resumecue-host.exe` named-pipe handshake + privacy gate + URL sanitization, 100k SQLite scalability SLAs, 10s idle `0.000%` CPU & 1,000-switch soak (`79.06 MB` RSS), `typecheck`, `lint` (`0` errors), and `23/23` Vitest files (`293/293` tests).
- **Remaining Blockers / Unverified Manual Scope:**
  1. **Authenticode Code Signing (`BLOCKED`):** Supply `CSC_LINK` + `CSC_KEY_PASSWORD` and re-run `npm run build:win` + `.\scripts\prepare-release.ps1` (`RELEASE_SIGNING_STATUS=SIGNED`).
  2. **Interactive QA on Disposable Profile (`NOT VERIFIED`):** Execute Manual Procedures in Tests 1–5 (especially NSIS install/upgrade/uninstall on disposable profile, live Chrome `RezPad Companion` reconnect across restarts, `Win+L` & sleep/wake-while-locked, multi-monitor fractional DPI, and 30-minute Electron GUI soak).
- **Source-Code Fixes Required Before Release:** **None identified** in current codebase; ready to proceed to manual QA sign-off and Authenticode signing.

