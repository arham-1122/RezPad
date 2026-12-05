# RezPad v1.0.0 — Release, Installation, Upgrade & Privacy Guide

**Product:** RezPad (*Pick up where you left off.*)  
**Desktop Packaging:** Windows x64 NSIS Installer (`RezPad-<version>-setup.exe`, internal compatibility binary `resumecue.exe`)  
**Browser Companion:** `RezPad Companion` (Chrome Manifest V3 Extension, ID `mckmebgbfmfijinodnhamikhjcmgogdf`)  
**Repository:** https://github.com/arham-1122/RezPad

---

## 1. Release Notes — RezPad v1.0.0

- **Product Identity & Packaging:** Official RezPad desktop UI, Windows NSIS installer (`RezPad-1.0.0-setup.exe`), Start Menu/Desktop shortcuts, and **RezPad Companion** Chrome extension while preserving all legacy upgrade and Chrome native messaging compatibility contracts.
- **Core Context-Recovery Workflows:** Instant manual **Checkpoints** (notes, local audio voice notes, and full/region screenshots), automatic Windows desktop & Chrome tab tracking (when Monitoring is enabled), chronological **Work Sessions** reconstruction, and return-from-interruption recovery prompts after away/lock/sleep.
- **Privacy-First Local Architecture:** 100% local SQLite (WAL mode, schema v5) + sandboxed local media attachments under `%APPDATA%\ResumeCue\`; monitoring strictly defaults to **OFF** on every launch; zero cloud sync, accounts, telemetry, or AI APIs.
- **Reliability & Security Hardening:**
  - Single-instance desktop enforcement (`app.requestSingleInstanceLock()`) so launching RezPad while minimized to tray restores the existing window without database or named-pipe contention.
  - Real-time monitoring state synchronization across tray menu toggles, backup restores, and renderer controls.
  - Strict 9-MIME attachment binary signature validation (`PNG`, `JPEG`, `WEBP`, `WebM`, `WAV`, `OGG`, `MP4`, `AAC`, `MP3`) with atomic create/update rejection and mid-recording cancel guard.
  - Generation-aware single-flight active-window polling, fail-closed Chrome authorization (`CHROME` / `NON_CHROME` / `UNKNOWN`), RezPad/Reflow/ResumeCue self-window exclusion, overlay ownership cleanup, and away/lock shortcut suppression.
  - NSIS Chrome Native Messaging manifest configuration (`configure-manifest.ps1`) supporting spaces, `&`, `(x86)`, `'`, and drive-root install paths with BOM-free UTF-8 JSON verification.

---

## 2. Installation Guide (Windows 10/11 x64)

1. Verify the SHA-256 hash of `RezPad-1.0.0-setup.exe` against `dist/SHA256SUMS.txt`.
2. Double-click `RezPad-1.0.0-setup.exe` and follow the NSIS wizard (per-user install by default; custom directories including paths with spaces or special characters are supported).
3. During installation, `configure-manifest.ps1` updates `resources\native-host\com.resumecue.native_host.json` to reference the installed `resumecue-host.exe` and registers `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host`.
4. To enable browser tab recovery context, open `chrome://extensions` in Google Chrome, enable **Developer mode**, click **Load unpacked**, and select the packaged `resources\extensions\chrome` directory (or `extensions/chrome` in source builds).

---

## 3. Upgrade & Data Continuity Guide

- **Upgrading from ResumeCue or Reflow:** Run `RezPad-1.0.0-setup.exe`. Existing user data remains at `%APPDATA%\ResumeCue\` (`resumecue.db`, WAL/SHM files, and `attachments\{audio,screenshots}`), pinned cleanly at process startup before service initialization.
- **Backup Compatibility & Transactional Restore:** Settings -> Data Backup exports `.rcbackup` archives (`rezpad-backup-YYYY-MM-DD.rcbackup`) with `wal_checkpoint(TRUNCATE)` and SHA-256 verification. Restoring **replaces** existing checkpoints, activity history, and attachments (rather than merging); it enforces streaming decompression limits, accepts archives created by **RezPad**, **Reflow**, and **ResumeCue**, requires exact SHA-256 and `PRAGMA integrity_check` + `PRAGMA foreign_key_check` validation in staging before touching live data, snapshots original database + attachments inside a crash-safe restore journal, rolls back both database and attachments automatically on failure, recovers interrupted restores safely at startup, and preserves a `.pre-restore-bak` copy.
- **Known Backup Limitations:** Unpacked legacy exports without per-attachment hashes rely on schema v4 migration + `foreign_key_check`; interactive Windows power-loss tests remain outside automated CI until external VM testing completes.

---

## 4. Uninstallation Guide

1. Uninstall **RezPad** from Windows **Installed Apps** / **Add or Remove Programs** or run the uninstaller in the installation folder.
2. Uninstallation removes application binaries, shortcuts, and `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host`.
3. `deleteAppDataOnUninstall` is **`false`**: `%APPDATA%\ResumeCue\` is intentionally preserved so user checkpoints, timelines, and media recordings are never silently deleted.

---

## 5. Privacy Guarantees

- **Offline Only:** All desktop activity, browser tab URLs/titles, checkpoints, voice recordings, and screenshots reside solely on the local filesystem.
- **Explicit Consent:** Monitoring starts **OFF** on every application launch.
- **URL Sanitization:** Query strings (`?...`) and fragments (`#...`) are stripped before storage; `chrome://` internal pages are redacted to `chrome://internal`.
- **Away / Lock / Sleep Protection:** Windows idle threshold, lock screen, and sleep immediately pause tracking, place RezPad Companion in standby, reject incoming tab payloads, and block screen capture and global quick-capture hotkeys.

---

## 6. Windows Authenticode Code Signing Setup

`electron-builder` natively signs `resumecue.exe`, `resumecue-host.exe`, and `RezPad-1.0.0-setup.exe` when standard certificate environment variables are supplied in CI or release shells (never commit `.pfx`/`.p12` certificates or passwords):

```powershell
$env:CSC_LINK = "C:\path\to\codesign-cert.pfx"
$env:CSC_KEY_PASSWORD = "<certificate-password>"
npm run build:win
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\prepare-release.ps1
```

If `CSC_LINK` (or `WIN_CSC_LINK`) is not set, `npm run build:win` skips signing and `prepare-release.ps1` reports `RELEASE_SIGNING_STATUS=UNSIGNED` (**CODE SIGNING: BLOCKED — EXTERNAL CERTIFICATE REQUIRED** for trusted public release). Passing `-RequireSigned` to `prepare-release.ps1` fails the release check if any executable or installer is unsigned, and `-OutputChecksumFile SHA256SUMS-RC.txt` lets Release Candidate checksums be recorded alongside existing manifests.

---

## 7. Known Limitations & Interactive Verification Scope

- Browser integration targets Google Chrome / Chromium Manifest V3 over Windows Named Pipes (`\\.\pipe\resumecue-native-messaging`).
- Hardware-DRM protected windows may capture as blank frames due to Windows Desktop Window Manager (DWM) protections.
- Live Windows GUI workflows (NSIS wizard install/uninstall, live Chrome Native Messaging extension connection, physical `Win+L` lock/unlock & sleep/resume, multi-DPI monitor overlay dragging, and SmartScreen/Authenticode signing with a real certificate) require interactive Windows desktop testing prior to broad public distribution.

