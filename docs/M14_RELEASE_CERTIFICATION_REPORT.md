# RezPad v1.0.0 — M14 Controlled Beta, Isolated QA & Release Certification Report

**Date:** 2026-11-28  
**Frozen Release Candidate:** M13 RC (`resumecue/dist/`, unmodified since M13 build)  
**Git HEAD:** `aa4c217b608a234c1d47b12fb181ec3a01d86c74` (`master`, `0` remotes; `54` pre-existing M13 working-tree items plus this M14 report; zero commits, pushes, resets, cleans, or stashes performed)  
**Primary Compatibility Data:** `%APPDATA%\ResumeCue\` untouched (`Admin` local user profile; live user dev Electron session left running without interruption)  
**Preserved External Backups:** `Reflow-Backup-2026-11-27.zip`, `RezPad-PreBranding-Backup-2026-11-27.zip`, `ResumeCue.zip`, `RezPad-Previous-Dist-Artifacts`, `RezPad-M12-Dist-Snapshot`

Status taxonomy used throughout this report: **PASS**, **FAIL**, **NOT VERIFIED**, **BLOCKED**.

---

## 1. Environment and Hardware

| Component | Observed Value | Status / Notes |
|---|---|---|
| Operating System | Microsoft Windows 11 Pro `10.0.22621` Build `22621` (64-bit) | Verified |
| CPU | Intel Core i7-3520M @ 2.90 GHz | Verified |
| System RAM | `8,271,998,976` bytes (~`7.70 GiB`) | Verified |
| Free Disk (`C:`) | `22.24 GB` free | Verified |
| GPU & Displays | Intel HD Graphics 4000; single display `\\.\DISPLAY1` (`1600x900`, WorkingArea `1600x860`, `--device-scale-factor=1`, `LogPixels` unset / 100% scaling) | Single-monitor host |
| Audio Hardware | `Speakers (2- High Definition Audio Device)` (`OK`), `Microphone (2- High Definition Audio Device)` (`OK`), `SD-1001` (`OK`) | Real audio devices present |
| Virtualization / Sandbox | `WindowsSandbox.exe=False`, `HyperVCmd=False`, `HypervisorPresent=False`, `VBoxManage=False`, `VMwareRun=False` | No VM/sandbox available on host |
| Local Windows Accounts | Only `Admin` enabled (`Administrator`, `DefaultAccount`, `Guest`, `WDAGUtilityAccount` all disabled) | User elected external VM/machine QA rather than creating a local account |
| Live Background Conflict | Chrome (`34` processes) and an active dev Electron instance (`electron.exe` with `--user-data-dir="%APPDATA%\ResumeCue"`) are running in the `Admin` session (`PIPE_CONNECT_OK` on `\\.\pipe\resumecue-native-messaging`) | Preserved untouched |

---

## 2. Exact Installer & Release Candidate Inspected

- **Installer binary:** `resumecue\dist\RezPad-1.0.0-setup.exe`
  - **Size:** `130,571,708` bytes
  - **PE VersionInfo:** `ProductName=RezPad`, `FileVersion=1.0.0`, `Company=RezPad Contributors`
  - **NSIS Inspection (`7z-x64.exe`):** `Type = Nsis`, `SubType = NSIS-3 Unicode`, `10 files` (`$PLUGINSDIR\app-64.7z` = `129,864,390` bytes; `$R0\Uninstall resumecue.exe` = `175,280` bytes) — **PASS**
  - **SHA-256 Verification (`SHA256SUMS-RC.txt`):** `58c0db9095e23cb93733bb884179b1e6cea57f4bbb3fdf244b6ca63c744186f0` (`0` mismatches across all `7` manifest entries) — **PASS**
- **Desktop binary:** `resumecue\dist\win-unpacked\resumecue.exe` (`246,380,544` bytes, `ProductName=RezPad`, `FileVersion=1.0.0`, `Company=RezPad Contributors`)
- **Native host binary:** `resumecue\dist\win-unpacked\resources\native-host\resumecue-host.exe` (`8,704` bytes, `FileVersion=0.0.0.0`)

---

## 3. Installation, Upgrade & Uninstall Results

| Check | Status | Evidence / Details |
|---|---|---|
| `SHA256SUMS-RC.txt` frozen RC verification (`7/7` files) | **PASS** | `RC_CHECKSUM_MISMATCHES=0` |
| NSIS archive structural check (`7z-x64.exe l`) | **PASS** | Valid `NSIS-3 Unicode` installer with `app-64.7z` & uninstaller |
| `electron-builder.yml` & `installer.nsh` config audit | **PASS** | `appId: com.resumecue.app`, `productName: RezPad`, `executableName: resumecue`, `shortcutName: RezPad`, `uninstallDisplayName: RezPad`, `deleteAppDataOnUninstall: false`, `REFLOW_INSTDIR` env handoff + `HKCU\...\com.resumecue.native_host` write/delete |
| Packaged `configure-manifest.ps1` via `$env:REFLOW_INSTDIR` (isolated `%TEMP%` matrix) | **PASS** | `Exit=0`, `ValidJSON=True`, `UTF8_NoBOM=True`, `PathMatch=True` across `Standard\RezPad`, `Program Files (x86)\RezPad & App`, and `O'Connor Café\RezPad v1.0` |
| Live NSIS GUI install (standard & special-char paths) | **NOT VERIFIED / BLOCKED** | Blocked on this host to protect `Admin` `%APPDATA%\ResumeCue` and live dev session; queued for external Windows VM |
| Desktop / Start Menu shortcuts & Add/Remove Programs UI | **NOT VERIFIED / BLOCKED** | Queued for external Windows VM |
| Live HKCU native-host registry creation/cleanup by NSIS | **NOT VERIFIED / BLOCKED** | Currently `HKCU\...\com.resumecue.native_host` points to repo dev manifest (`C:\Users\Admin\Desktop\ResumeCue\resumecue\native-host\com.resumecue.native_host.json`); untouched |
| Single-instance second launch, upgrade over existing install, DB/attachment continuity, uninstall data retention (`deleteAppDataOnUninstall: false`), reinstall | **NOT VERIFIED / BLOCKED** | Queued for external Windows VM |

---

## 4. Chrome Companion (`RezPad Companion`) Integration Results

| Check | Status | Evidence / Details |
|---|---|---|
| Packaged `manifest.json` inspection (`dist\win-unpacked\resources\extensions\chrome\manifest.json`) | **PASS** | `manifest_version: 3`, `name: "RezPad Companion"`, `version: "1.0.0"`, `permissions: ["tabs", "nativeMessaging"]`, `action.default_title: "RezPad Companion"` |
| Packaged native-host manifest inspection | **PASS** | `name: "com.resumecue.native_host"`, `allowed_origins: ["chrome-extension://mckmebgbfmfijinodnhamikhjcmgogdf/"]` |
| Bundled `background.js` bit-for-bit sync & M13 MV3 `vm` wake-reconnect test | **PASS** | Packaged hash matches repo `f53b910ed0c132674dda4d409f11304916d5139a67b8508435e28bf1b3961f4f` (M13 `chromeExtensionEvents.test.ts` #9 verified wake reconnect, zero `TAB_ACTIVITY` when OFF, query/fragment stripping) |
| Standalone `win-unpacked` `resumecue-host.exe` named-pipe roundtrip on live pipe name | **BLOCKED** | Active user dev Electron instance owns `\\.\pipe\resumecue-native-messaging` (`EADDRINUSE` for mock server; `PIPE_CONNECT_OK` as client; dev instance intentionally left untouched) |
| Live Chrome browser install (`chrome://extensions`), active-tab updates, Monitoring OFF/ON sync, browser/app restarts, disable/re-enable, 30s MV3 service-worker sleep/wake in real Chrome | **NOT VERIFIED / BLOCKED** | Queued for external Windows VM |

---

## 5. Interactive Windows Lifecycle Results

| Check | Status | Notes |
|---|---|---|
| Launch, second-instance focus restore, tray minimize/restore, tray Start/Pause sync | **NOT VERIFIED / BLOCKED** | Automated tests intentionally excluded per M14 rules; queued for external Windows VM |
| Physical `Win+L` lock/unlock, sleep/resume, wake while locked, away-state recovery | **NOT VERIFIED / BLOCKED** | Queued for external Windows VM |
| Clean GUI shutdown and restart | **NOT VERIFIED / BLOCKED** | Queued for external Windows VM |

---

## 6. Real Hardware Capture Workflows

Real audio input (`Microphone (2- High Definition Audio Device)`) and output (`Speakers (2- High Definition Audio Device)`) and display (`\\.\DISPLAY1`, `1600x900`) are present on the host, but live GUI execution on `Admin` is restricted to preserve user data/session:

- Full screenshot capture & retrieval: **NOT VERIFIED / BLOCKED**
- Region screenshot capture, overlay drag & crop: **NOT VERIFIED / BLOCKED**
- Live microphone recording, mid-recording cancellation, audio playback: **NOT VERIFIED / BLOCKED**
- Attachment deletion & offline (`Monitoring OFF`) retrieval in GUI: **NOT VERIFIED / BLOCKED**

---

## 7. Performance & Extended Interactive Session

| Measurement / Benchmark | Status | Result / Notes |
|---|---|---|
| Preserved M13 100-User Scalability Benchmark (`test/scalability.test.ts`) | **PASS** | `77.6s` total; `100,000` activities + `10,000` checkpoints + `10,000` attachments; page 0 `2.27ms`, offset `99.9k` `15.69ms`, text search `0.86ms`, SQLite DB `62.01 MB`, V8 heap `14.05 MB` / `17.22 MB`, RSS `70.64 MB` |
| Interactive 30-minute GUI endurance session (idle/active CPU, main/renderer RAM growth, WAL growth, attachment storage growth, UI responsiveness, cleanup) | **NOT VERIFIED / BLOCKED** | Not extrapolated from synthetic probes; queued for external Windows VM |

---

## 8. Multi-Monitor / Fractional DPI Scaling Results

- Observed host hardware: single display `\\.\DISPLAY1` (`1600x900`), `100%` scaling (`--device-scale-factor=1`).
- Multi-monitor & fractional DPI (`125%`, `150%`, `175%`) capture and region overlay alignment: **NOT VERIFIED / BLOCKED** (single-display host + external VM QA pending).

---

## 9. Authenticode Code Signing Status

- **Status:** **BLOCKED (`UNSIGNED`)**
- **Certificate Audit:** `ENV_CSC_LINK=False`, `ENV_WIN_CSC_LINK=False`, `Cert:\CurrentUser\My` (`0` certs), `Cert:\LocalMachine\My` (`0` certs).
- **Binary Verification (`Get-AuthenticodeSignature`):** `RezPad-1.0.0-setup.exe`, `resumecue.exe`, and `resumecue-host.exe` all report `NotSigned`.
- **Policy Compliance:** No self-signed certificate was generated or claimed trusted.
- **External Requirement for Public Release:** Provide a trusted Windows Authenticode `.pfx`/`.p12` certificate or EV signing token via `$env:CSC_LINK` + `$env:CSC_KEY_PASSWORD`, rebuild (`npm run build:win`), run `scripts\prepare-release.ps1 -RequireSigned`, and verify `RELEASE_SIGNING_STATUS=SIGNED`.

---

## 10. Automated & Static Verification Counts (Frozen M13 RC Baseline)

| Suite / Check | Status | Counts / Notes |
|---|---|---|
| TypeScript (`npm run typecheck`, M13 RC) | **PASS** | Exit `0` (node + web; RC unchanged in M14) |
| ESLint (`npm run lint`, M13 RC) | **PASS** | `0 errors`, `747 warnings` (formatting warnings only) |
| Vitest (`npx vitest run`, M13 RC) | **PASS** | `23/23` files passed, `295/295` tests passed (`236.96s`) |
| M14 Non-Destructive RC Integrity & Temp Manifest Matrix | **PASS** | `7/7` RC SHA-256 matches (`0` mismatches); `3/3` `configure-manifest.ps1` temp-path cases passed; `7z-x64.exe` NSIS check passed |

---

## 11. Defects Discovered & Fixes (M14)

- **Source-code defects discovered in M14:** None requiring code modification (`0` source edits made in M14; M13 RC remains immutable).
- **Test-environment observation:** An active dev Electron instance on `Admin` owns `\\.\pipe\resumecue-native-messaging` and `%APPDATA%\ResumeCue\`; intentionally avoided terminating or interfering with it.

---

## 12. Frozen RC SHA-256 Checksums (`resumecue/dist/SHA256SUMS-RC.txt`)

- `58c0db9095e23cb93733bb884179b1e6cea57f4bbb3fdf244b6ca63c744186f0  RezPad-1.0.0-setup.exe` (`130,571,708` B)
- `e8c41893f70a09aa1673d2170e9fb46589e56c048d90734d8408b35db432c30d  win-unpacked/resumecue.exe` (`246,380,544` B)
- `fce0bd3cd3bcf1f48913c997acd01a007a903e7223f503c47cf4fa54b120c3b5  win-unpacked/resources/native-host/resumecue-host.exe` (`8,704` B)
- `2a8270645af6f9e0b5e41de3fdd21bbd547d5f298bd26a4ed3ae4c29baeaddba  win-unpacked/resources/native-host/configure-manifest.ps1`
- `9605dc57834ff5b7981b388ee2a8275f2b7dd31b1966cc19e8a7b22f3b1de664  win-unpacked/resources/native-host/com.resumecue.native_host.json`
- `7c6fbb04079435ddfb4d8764f44558795b1408a0b153a7a299bacefd6e30aaaa  win-unpacked/resources/extensions/chrome/manifest.json`
- `f53b910ed0c132674dda4d409f11304916d5139a67b8508435e28bf1b3961f4f  win-unpacked/resources/extensions/chrome/background.js`

---

## 13. External Windows VM Execution Checklist & Remaining Blockers

To finish public-release certification in your external clean Windows 10/11 VM or dedicated test PC:

1. **Copy RC artifacts & verify SHA-256:** Copy `RezPad-1.0.0-setup.exe` and `SHA256SUMS-RC.txt` to the clean VM and verify `Get-FileHash` matches `58c0db9095e23cb93733bb884179b1e6cea57f4bbb3fdf244b6ca63c744186f0`.
2. **Installer & Upgrade Matrix:** Run `RezPad-1.0.0-setup.exe` to standard path and custom special-character path (`C:\QA Test & Apps\O'Connor\RezPad`); confirm Desktop/Start Menu shortcuts, Installed Apps entry, `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host`, and `com.resumecue.native_host.json` `path`; create checkpoint + screenshot/audio under `%APPDATA%\ResumeCue\`; run upgrade install and confirm data continuity; uninstall and verify `%APPDATA%\ResumeCue\` remains preserved and HKCU key is removed; reinstall and confirm normal launch.
3. **Chrome Companion Matrix:** Load unpacked extension from `<InstallDir>\resources\extensions\chrome`, confirm ID `mckmebgbfmfijinodnhamikhjcmgogdf` and title **RezPad Companion**, verify Monitoring OFF rejects tabs, toggle Monitoring ON and verify tab updates (no duplicates/queries), restart Chrome, restart RezPad, toggle extension off/on, and idle >60s for MV3 SW sleep/wake reconnect.
4. **Windows Lifecycle & Real Capture:** Verify single-instance restore, tray minimize/restore & Start/Pause sync, physical `Win+L` lock/unlock & sleep/resume & wake-while-locked, full & region screenshot, mic record / cancel / playback, deletion & offline viewing, plus multi-monitor / fractional DPI scaling (`125%` / `150%`).
5. **30-Minute Interactive Session:** Monitor Task Manager CPU/RAM, `%APPDATA%\ResumeCue\resumecue.db-wal` growth, and `attachments\` storage during 30 minutes of active usage.
6. **Public Release Signing:** Sign with a trusted Authenticode `.pfx`/`.p12` (`CSC_LINK` + `CSC_KEY_PASSWORD`), run `npm run build:win`, then run `.\scripts\prepare-release.ps1 -RequireSigned` and confirm `RELEASE_SIGNING_STATUS=SIGNED`.

---

## 14. Final Release Recommendation

**READY FOR PRIVATE BETA, PUBLIC RELEASE BLOCKED.**

- The frozen M13 Release Candidate passes all automated checks (`295/295` Vitest tests, TypeScript, zero-error ESLint), bit-for-bit SHA-256 verification (`7/7`), NSIS packaging inspection, and isolated `REFLOW_INSTDIR` special-character manifest checks without regressions.
- Public release remains blocked until external clean-VM Windows interactive acceptance testing completes and all binaries/installer are signed with a trusted Authenticode certificate (`-RequireSigned`).

