# RezPad (formerly Reflow / ResumeCue) Branding Migration Audit
**Current Product Name:** **RezPad** (`productName: RezPad`, `RezPad-${version}-setup.exe`, **RezPad Companion** Chrome extension; legacy compatibility identifiers `com.resumecue.app`, `com.resumecue.native_host`, `resumecue.exe`, `resumecue-host.exe`, `resumecue-media://`, `\\.\pipe\resumecue-native-messaging`, `resumecue:*`, `mckmebgbfmfijinodnhamikhjcmgogdf`, `%APPDATA%\ResumeCue\`, `.rcbackup`, and `deleteAppDataOnUninstall: false` preserved).  
**Historical Baseline Note**: Milestone 6 Baseline (2026-11-10) retained below for audit history.
**Scope**: Comprehensive inventory of all legacy `ResumeCue` / `resumecue` branding, storage paths, IPC channels, and registry keys across first-party source code, native hosts, extensions, and configurations.

---

## 1. Migration Strategy & Non-Breaking Directives

> [!IMPORTANT]  
> **Milestone 6 Rule**: In this milestone, we document all branding dependencies but **do not perform a destructive or breaking rename**. All user data (SQLite database, attachments, audio recordings, screenshots, settings, and backups) must remain 100% backward-compatible. A future migration phase will implement automatic migration logic from `ResumeCue` to `Reflow` without data loss or broken Chrome extension pipes.

---

## 2. Categorized Inventory of Occurrences

### Category 1: User-Visible Branding
These strings appear in UI text, headers, notifications, dialogs, and window titles. These are safe to update in a targeted visual rebranding without breaking underlying IPC or database schemas, but should be phased in deliberately.

| File Location | Current Text / Occurrence | Target Reflow Branding | Notes |
| :--- | :--- | :--- | :--- |
| `resumecue/src/renderer/index.html` | `<title>ResumeCue</title>` | `<title>Reflow</title>` | Browser window title |
| `resumecue/src/renderer/src/App.tsx` | Header brand logo/title `ResumeCue` | `Reflow` | Main navigation title |
| `resumecue/src/renderer/src/components/SettingsView.tsx` | "About ResumeCue", "ResumeCue Desktop", "ResumeCue v1.0.0" | "About Reflow", "Reflow Desktop", "Reflow v1.0.0" | Settings UI presentation |
| `resumecue/src/renderer/src/components/DashboardView.tsx` | "Welcome Back to ResumeCue", "ResumeCue timeline" | "Welcome Back to Reflow", "Reflow timeline" | Context recovery and overview |
| `resumecue/src/main/services/trayService.ts` | Tray tooltip: `ResumeCue - Monitoring Active/Paused`, Menu: `Open ResumeCue`, `Quit ResumeCue` | `Reflow - Monitoring Active/Paused`, Menu: `Open Reflow`, `Quit Reflow` | Windows Taskbar system tray |
| `resumecue/src/main/services/notificationService.ts` | Native notification title: `ResumeCue: Context Recovery` | `Reflow: Context Recovery` | Windows Action Center toast |
| `extensions/chrome/manifest.json` | `"name": "ResumeCue Companion"` | `"name": "Reflow Companion"` | Chrome Extensions manager |

---

### Category 2: Internal Identifiers & IPC Channels
These strings represent internal wiring between processes (Electron Main, Preload, and React Renderer). Changing these requires simultaneous updates across main, preload, and renderer layers.

| Subsystem | Current Identifier | Affected Files | Migration Impact |
| :--- | :--- | :--- | :--- |
| **Window Global Bridge** | `window.resumeCue` | `src/preload/index.ts`, `src/preload/index.d.ts`, `src/renderer/src/**/*.tsx` | High: Renderer relies on typed `window.resumeCue` API. During migration, `window.reflow` can be introduced alongside `window.resumeCue` alias. |
| **Typed IPC Channels** | `resumecue:get-monitoring-status`<br>`resumecue:set-monitoring-status`<br>`resumecue:monitoring-status-changed`<br>`resumecue:get-app-info`<br>`resumecue:get-current-activity`<br>`resumecue:get-today-analytics`<br>`resumecue:get-activity-timeline`<br>`resumecue:create-checkpoint`<br>`resumecue:get-checkpoints`<br>`resumecue:delete-checkpoint`<br>`resumecue:trigger-quick-checkpoint`<br>`resumecue:save-audio-note`<br>`resumecue:capture-screen`<br>`resumecue:capture-region`<br>`resumecue:get-recovery-context`<br>`resumecue:get-shortcut-config`<br>`resumecue:set-shortcut-config`<br>`resumecue:reset-shortcut-config`<br>`resumecue:export-backup`<br>`resumecue:import-backup` | `src/shared/types.ts`<br>`src/main/ipc/*.ts`<br>`src/preload/index.ts` | Medium: Isolated in `IPC_CHANNELS` enum in `src/shared/types.ts`. All IPC calls use this dictionary, making batch migration straightforward. |
| **Custom Media Protocol** | `resumecue-media://` | `src/main/index.ts`, `src/main/services/attachmentService.ts`, `src/renderer/src/components/AudioPlayer.tsx`, `src/renderer/src/components/ScreenshotLightbox.tsx` | High: Registered privileged protocol used to securely stream voice notes and screenshots without disabling web security. Dual-registration (`reflow-media://` + `resumecue-media://`) required during transition. |
| **Windows Named Pipe** | `\\.\pipe\resumecue-native-messaging` | `src/main/services/nativeHostBridge.ts`, `native-host/Program.cs` | Critical: C# binary and Electron bridge communicate over this pipe. Changing pipe name requires synchronized C# host recompile and update. |

---

### Category 3: Database & Storage Identifiers
These file and directory names locate user data on disk. Changing these without a migration handler would lead to silent data loss or empty dashboards for existing users.

| Resource | Current Path / Identifier | Migration Requirement |
| :--- | :--- | :--- |
| **Electron UserData Folder** | `%APPDATA%\ResumeCue` (derived from `app.setName('ResumeCue')` / `appId: com.resumecue.app`) | Critical: If renamed to `Reflow`, Electron will point `app.getPath('userData')` to `%APPDATA%\Reflow`. **Must implement startup migration**: If `%APPDATA%\Reflow` is missing and `%APPDATA%\ResumeCue` exists, copy/move or symlink user data before opening SQLite. |
| **SQLite Database File** | `%APPDATA%\ResumeCue\resumecue.db` | Critical: Stores all historical activity sessions, checkpoints, attachments, interruption periods, and preferences. |
| **WAL & SHM Files** | `resumecue.db-wal`, `resumecue.db-shm` | Critical: SQLite write-ahead log files must be moved alongside the primary `.db` file. |
| **Database Backup** | `resumecue.db.bak` (pre-migration backup) | Medium: Retained during schema migrations. |
| **Attachment Storage** | `%APPDATA%\ResumeCue\attachments/` | Critical: Stores binary WebM audio recordings and PNG screenshots. |
| **Backup Archive Extension** | `.rcbackup` (ResumeCue Backup) | High: Existing users will have `.rcbackup` files. The backup subsystem must accept both `.reflowbackup` and `.rcbackup` indefinitely. |
| **Backup Manifest Identifier** | `"appName": "ResumeCue"` in `manifest.json` | High: `BackupService.validateManifest()` must accept `"ResumeCue"` or `"Reflow"`. |

---

### Category 4: Installer & Executable Identifiers
These keys dictate Windows OS integration, Start Menu shortcuts, and Programs & Features registry records.

| Location | Current Identifier | Target Reflow Value | Migration Consideration |
| :--- | :--- | :--- | :--- |
| `resumecue/package.json` | `"name": "resumecue"` | `"name": "reflow"` | Internal package name |
| `resumecue/electron-builder.yml` | `appId: com.resumecue.app` | `appId: com.reflow.app` | Windows Application User Model ID (AUMID) |
| `resumecue/electron-builder.yml` | `productName: ResumeCue` | `productName: Reflow` | Display name in taskbar and installer |
| `resumecue/electron-builder.yml` | `executableName: resumecue` | `executableName: reflow` | Main executable name (`reflow.exe`) |
| `resumecue/electron-builder.yml` | `artifactName: ${name}-${version}-setup.${ext}` | `reflow-${version}-setup.exe` | Output installer executable |
| `resumecue/electron-builder.yml` | `shortcutName: ResumeCue` | `Reflow` | Desktop and Start Menu shortcut |
| Windows Registry (Uninstaller) | `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\com.resumecue.app` | `...com.reflow.app` | Clean uninstall detection |

---

### Category 5: Chrome Integration & Native Messaging Identifiers
The Chrome Extension and Native Messaging Host communicate through a Windows Registry manifest.

| Item | Current Identifier | Target Reflow Value | Migration Consideration |
| :--- | :--- | :--- | :--- |
| **Host Manifest Key** | `com.resumecue.native_host` | `com.reflow.native_host` | Registry key under `HKCU\Software\Google\Chrome\NativeMessagingHosts\` |
| **Host Manifest File** | `com.resumecue.native_host.json` | `com.reflow.native_host.json` | JSON manifest file registered with Chrome |
| **Host Executable Name** | `resumecue-host.exe` | `reflow-host.exe` | Compiled C# Win32 binary |
| **Chrome Extension ID** | `mckmebgbfmfijinodnhamikhjcmgogdf` | Unchanged (derived from extension key) | Preserved to avoid breaking unpacked or webstore identities |
| **Extension Manifest `name`** | `ResumeCue Companion` | `Reflow Companion` | Displayed in Chrome toolbar |
| **Background Script Host Connection** | `chrome.runtime.connectNative("com.resumecue.native_host")` | `com.reflow.native_host` | Extension background service worker |

---

### Category 6: Documentation & Tests
- `README.md` and `resumecue/README.md`
- 16 Vitest test suites (`test/*.test.ts`) asserting string literals like `resumecue:get-monitoring-status` and `resumecue-native-messaging`.

---

## 3. Migration Roadmap for Reflow (Future Phase)

When executing the complete branding transition:
1. **Preload Alias Layer**: Expose `window.reflow = api; window.resumeCue = api;` simultaneously to ensure zero renderer breakage.
2. **Dual Scheme Registration**: Register both `reflow-media://` and `resumecue-media://` in Electron main process.
3. **Automated UserData Migration**:
   ```typescript
   const oldUserData = path.join(app.getPath('appData'), 'ResumeCue');
   const newUserData = path.join(app.getPath('appData'), 'Reflow');
   if (!fs.existsSync(newUserData) && fs.existsSync(oldUserData)) {
     // Safely copy or migrate directory
     fs.cpSync(oldUserData, newUserData, { recursive: true });
   }
   ```
4. **Backward-Compatible Backup Import**: Allow `BackupService` to restore both `.rcbackup` and `.reflowbackup`.
5. **Registry Cleanup**: In NSIS uninstaller, clean both legacy `com.resumecue.native_host` and new `com.reflow.native_host` keys.

---
*End of Reflow Branding Migration Audit.*

