# RezPad M15 — Isolated Windows QA Environment & Acceptance Test Plan

**Date:** 2026-11-28  
**Frozen Installer Under Test:** `C:\Users\Public\RezPad-M15-RC\RezPad-1.0.0-setup.exe` (`130,571,708` B, SHA-256 `58c0db9095e23cb93733bb884179b1e6cea57f4bbb3fdf244b6ca63c744186f0`)  
**SHA-256 Manifest:** `C:\Users\Public\RezPad-M15-RC\SHA256SUMS-RC.txt`  
**Isolated Standard Account:** `RezPad-QA` (`SID S-1-5-21-594154128-3909004823-2573562596-1001`, Profile: `C:\Users\RezPad-QA`)

---

## Phase 1 — Installer Scope & Cross-Account Safety Summary

- **Per-User vs Per-Machine (`resumecue/electron-builder.yml`, `dist/builder-debug.yml`, `assistedInstaller.nsh`, `multiUser.nsh`):**
  - `nsis.oneClick` is `false` and `perMachine` is unset (`false` default), so the NSIS wizard displays **Choose Installation Options** (`PAGE_INSTALL_MODE`).
  - Choosing **"Only for me (RezPad-QA)"** runs as `RequestExecutionLevel user` (no UAC elevation):
    - Installs under `%LOCALAPPDATA%\Programs\` (never `C:\Program Files`).
    - Writes Uninstall metadata to `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\...`.
    - Writes Chrome Native Messaging registry (`build/installer.nsh`) to `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host`.
    - Creates shortcuts under `RezPad-QA`'s own `%USERPROFILE%\Desktop` & `%APPDATA%\Microsoft\Windows\Start Menu\Programs`.
  - Choosing **"Anyone who uses this computer"** would elevate (`Admin` UAC prompt), write `Program Files` + `HKLM` + All-Users shortcuts — **DO NOT select All Users** during `RezPad-QA` testing.
- **Data Continuity & Deletion Guard (`appPaths.ts`, `uninstaller.nsh`):**
  - `pinLegacyUserDataPath()` uses Electron `app.getPath('appData')` (`FOLDERID_RoamingAppData`) + `'ResumeCue'`, so inside `RezPad-QA` it resolves strictly to `C:\Users\RezPad-QA\AppData\Roaming\ResumeCue` (isolated from `C:\Users\Admin\AppData\Roaming\ResumeCue`).
  - `deleteAppDataOnUninstall: false` is enforced (`uninstaller.nsh` preserves `%APPDATA%\ResumeCue` unless `--delete-app-data` is passed).
- **Critical Cross-Account Pipe Warning (`nativeHostBridge.ts`):**
  - `\\.\pipe\resumecue-native-messaging` is global across concurrent Windows sessions. If `Admin` remains logged in with a running Electron dev/app instance while switching into `RezPad-QA`, both sessions compete for the same named pipe. **Always Sign out of `Admin` (and close the `Admin` Electron session) before signing into `RezPad-QA`.**

---

## Phase 2 — Manual Password Setup & Account Sign-In Instructions

`RezPad-QA` was created as a **Standard User** (`Users` only; excluded from `Administrators`) with `/logonpasswordchg:yes` and **no invented password**.

1. Sign out of `Admin` completely (`Start -> Profile icon -> Sign out`, ensuring the dev Electron process is closed).
2. On the Windows Sign-in screen, select **RezPad QA**.
3. Windows will prompt *"The user's password must be changed before signing in"*: leave Old password blank, type your own secure password twice, and submit.
   *(Alternative before signing out: in `Admin` open Settings -> Accounts -> Other users -> RezPad QA, or run `net user RezPad-QA *` in a local prompt to type a password interactively.)*
4. Once on the `RezPad-QA` desktop, copy `C:\Users\Public\RezPad-M15-RC\RezPad-1.0.0-setup.exe` locally or run it directly from `C:\Users\Public\RezPad-M15-RC\`.

---

## Phase 3 — Sequential M15 QA Test Plan (Under `RezPad-QA` Only)

### Test 1 — First-Time RezPad Installation
- **Action:** Verify `Get-FileHash C:\Users\Public\RezPad-M15-RC\RezPad-1.0.0-setup.exe -Algorithm SHA256` matches `58c0db9095e23cb93733bb884179b1e6cea57f4bbb3fdf244b6ca63c744186f0`. Run `RezPad-1.0.0-setup.exe`, select **"Only for me (RezPad-QA)"**, install first to default path (then optionally repeat/upgrade test in a special-character path like `C:\Users\RezPad-QA\Apps\O'Connor & Café\RezPad`).
- **Expected Result:** Installer finishes cleanly without requesting Admin UAC; Desktop shortcut `RezPad` & Start Menu shortcut appear for `RezPad-QA`; Windows Settings -> Installed Apps lists `RezPad` (`1.0.0`); `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host` points to `<InstallDir>\resources\native-host\com.resumecue.native_host.json`; that JSON contains valid BOM-free UTF-8 with `"path": "<InstallDir>\\resources\\native-host\\resumecue-host.exe"`.
- **Evidence to Collect:** Screenshots of wizard **"Only for me"** selection, shortcuts, Installed Apps entry, and PowerShell output of `(Get-ItemProperty HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host).'(default)'` + `Get-Content <manifest>`.

### Test 2 — First Launch & Initial Setup
- **Action:** Launch **RezPad** from Desktop shortcut; launch shortcut a second time while minimized or open.
- **Expected Result:** Window opens cleanly titled **RezPad**; `C:\Users\RezPad-QA\AppData\Roaming\ResumeCue\resumecue.db` is created cleanly (zero Admin data visible); second launch focuses/restores the existing window without spawning a second SQLite lock or error dialog.
- **Evidence to Collect:** Screenshot of clean empty dashboard/checkpoints + Task Manager showing single `resumecue.exe` main process + `dir C:\Users\RezPad-QA\AppData\Roaming\ResumeCue`.

### Test 3 — Monitoring OFF by Default
- **Action:** Inspect initial master switch, tray menu state, and Activity timeline immediately after first launch (leave idle/switch apps for 30s).
- **Expected Result:** Master Monitoring toggle starts **OFF**; zero desktop or browser activity sessions are recorded; Quick Capture shortcuts/screen capture remain blocked until enabled.
- **Evidence to Collect:** Screenshot showing Monitoring OFF state and empty Activity timeline.

### Test 4 — Explicitly Enabling and Disabling Monitoring
- **Action:** Toggle Monitoring **ON**, switch between 2 apps (e.g. Notepad + Explorer) for 15s, toggle Monitoring **OFF** from UI and verify tray sync; toggle **ON** from Tray and **OFF** from Tray.
- **Expected Result:** Desktop activity records appear only while Monitoring is **ON**; UI toggle and Tray menu ("Start/Pause Monitoring") stay synchronized; turning **OFF** stops tracking immediately and finalizes the open session.
- **Evidence to Collect:** Screenshot of recorded desktop sessions + tray menu state transitions.

### Test 5 — Chrome Companion Installation & Native Messaging Connection
- **Action:** Open Google Chrome inside `RezPad-QA` -> `chrome://extensions` -> enable **Developer mode** -> **Load unpacked** -> select `<InstallDir>\resources\extensions\chrome`. Inspect extension card ID/name and Service Worker DevTools console.
- **Expected Result:** Extension loads as **RezPad Companion** `1.0.0` with ID `mckmebgbfmfijinodnhamikhjcmgogdf`; service worker logs `CONNECTED` / `MONITORING_STATE`; with Monitoring OFF, browsing emits zero `TAB_ACTIVITY` messages; toggling Monitoring ON/OFF updates Chrome immediately without duplicate sends; restarting Chrome or restarting RezPad automatically reconnects on next tab switch.
- **Evidence to Collect:** Screenshot of `chrome://extensions` card + service worker console logs across OFF, ON, restart, and >60s idle wake.

### Test 6 — Browser Activity Tracking & Work Sessions
- **Action:** With Monitoring ON, browse 3 URLs containing `?token=test#frag` parameters alongside desktop window switches, then open Activity & Work Sessions views.
- **Expected Result:** URLs stored strip `?token=...#frag` (e.g. `https://example.com/path`), browser sessions correlate into chronological Work Sessions without duplicates, and switching Chrome out of focus pauses duplicate Chrome records cleanly.
- **Evidence to Collect:** Screenshot of Work Sessions & URL entries showing query strings stripped.

### Test 7 — Lock, Unlock, Idle, Sleep & Resume Behavior
- **Action:** While Monitoring is ON: (a) wait past idle threshold or lock screen with `Win+L` for 20s, attempt global capture hotkey while locked/idle if applicable, unlock; (b) put Windows to Sleep and wake after 15s.
- **Expected Result:** Lock/idle/sleep immediately finalize active sessions, set Chrome companion to Standby, reject tab updates while away, suppress capture hotkeys, and show expected Context Recovery banner/prompt upon return.
- **Evidence to Collect:** Screenshot of Context Recovery prompt + Activity timeline gap timestamps.

### Test 8 — Text Checkpoints, Voice Notes & Screenshots
- **Action:** Create (a) text-only checkpoint, (b) full-screen screenshot checkpoint, (c) region-crop screenshot checkpoint, (d) microphone voice recording checkpoint, (e) start & cancel a voice recording mid-capture, (f) delete one attachment, (g) turn Monitoring **OFF** and view/play saved checkpoint attachments offline.
- **Expected Result:** All checkpoints save under `C:\Users\RezPad-QA\AppData\Roaming\ResumeCue\attachments\{screenshots,audio}`; cancelled recording writes zero DB row/file; deleted attachment disappears cleanly; viewing/playing past items works while Monitoring is **OFF**.
- **Evidence to Collect:** Screenshots of Checkpoint cards, AudioPlayer playback, ViewCheckpointModal, and `attachments\` directory contents.

### Test 9 — Backup & Restore
- **Action:** Settings -> Data Backup -> export `.rcbackup` (`rezpad-backup-YYYY-MM-DD.rcbackup`); create/modify a dummy checkpoint; import the exported `.rcbackup`.
- **Expected Result:** `.rcbackup` exports with valid SHA-256 verification; restore brings back exact backed-up checkpoints and attachments (`.pre-restore-bak` created safely) without restarting into broken state or touching `Admin` data.
- **Evidence to Collect:** Screenshot of export/restore confirmation + restored checkpoints list.

### Test 10 — Application Upgrade
- **Action:** With existing checkpoints, DB, and attachments present in `RezPad-QA`, run `RezPad-1.0.0-setup.exe` again ("Only for me") over the installed `RezPad-QA` location and launch.
- **Expected Result:** Installer upgrades cleanly over existing installation; all prior checkpoints, voice recordings, and screenshots remain intact and viewable.
- **Evidence to Collect:** Installer completion log + before/after screenshot & `resumecue.db` size check.

### Test 11 — Uninstallation & User Data Preservation Verification
- **Action:** Close RezPad; uninstall **RezPad** via Windows Settings -> Installed Apps; inspect installation directory, `HKCU` registry, shortcuts, `C:\Users\RezPad-QA\AppData\Roaming\ResumeCue\`, and reinstall once to confirm continuity.
- **Expected Result:** Program binaries, Desktop/Start Menu shortcuts, Installed Apps entry, and `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host` are cleanly removed; **`C:\Users\RezPad-QA\AppData\Roaming\ResumeCue\` (`resumecue.db` + `attachments\`) IS PRESERVED INTACT (`deleteAppDataOnUninstall: false`)**; reinstalling restores immediate access to all prior QA checkpoints.
- **Evidence to Collect:** Directory listings before/after uninstall & after reinstall, `Test-Path HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host` (`False` after uninstall, `True` after reinstall).

