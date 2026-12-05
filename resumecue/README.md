# RezPad — Pick Up Where You Left Off

RezPad (using legacy compatibility identifiers `com.resumecue.app`, `resumecue.exe`, and `%APPDATA%\ResumeCue\` for seamless Windows upgrades and local-data preservation) is a privacy-first, 100% local-only Windows desktop productivity and context-recovery application.

After meetings, lock screens, or interruptions, RezPad helps you recover what you were working on—your active desktop applications, browser tabs, work sessions, and manual checkpoints—without cloud sync, user accounts, telemetry, or AI services.

---

## Core Features

- **Privacy-First Master Switch:** Monitoring is strictly **OFF on every fresh application launch** (`MonitoringService`). Zero activity or screen data is recorded until you explicitly turn monitoring ON.
- **Explicit Desktop & Browser Tracking (Chrome):** Tracks Windows foreground application switches (`WindowsTrackerService` + `get-windows`) paired with verified Google Chrome tab context over Chrome Native Messaging (`NativeHostBridge` + C# native host). Unverified (`UNKNOWN`) or non-Chrome foreground states never directly commit browser history.
- **Presence & Lifecycle Awareness:** Detects Windows idle, lock-screen, and suspend/resume transitions (`InactivityService`), revoking foreground authorization, closing active sessions at the away boundary, and offering a Context Recovery banner when you return.
- **Work Session Reconstruction & Timeline:** Groups desktop sessions, browser sessions, interruptions, and checkpoints into cohesive work blocks (`SessionReconstructionService`) with daily timelines and local analytics.
- **User-Initiated Context Checkpoints:**
  - Text notes
  - Voice notes (local WebM/OGG/WAV/MP4/AAC/MP3 audio attachments)
  - Full-screen or specific-window screenshots (user-initiated via picker)
  - Custom region screenshots (`Ctrl + Alt + Shift + S` global shortcut or modal action — captures on demand without background screen recording)
- **Local Backup & Restore (`.rcbackup`):** Export and restore gzip-compressed, SHA-256 verified SQLite database and media attachment archives with integrity checks and atomic rollback protection.

---

## Privacy & Monitoring Guarantees

1. **100% Local-Only:** All timelines, checkpoints, and media attachments stay on your machine under `%APPDATA%\ResumeCue\` (`resumecue.db` SQLite database and `attachments/`).
2. **No Cloud, No Accounts, No AI:** Zero network telemetry, external APIs, mandatory logins, or AI processing.
3. **OFF on Startup:** Fresh app launches always begin with monitoring disabled.
4. **Hard Privacy Gatekeeper:** Monitoring OFF, away/idle, Windows lock screen, and system sleep immediately halt desktop polling, ignore or discard unverified browser events, and block screen capture and checkpoint creation.
5. **URL Query & Hash Stripping:** Browser tab URLs are sanitized (`sanitizeUrl`) before persistence to strip query parameters and hash fragments (`?token=...#...`), and internal URLs (`chrome://`, `chrome-extension://`, `devtools://`) are redacted.

---

## Architecture & Tech Stack

- **Desktop Runtime:** Electron (Main, Preload with `contextIsolation: true` and `sandbox: true`, React Renderer)
- **Language & Tooling:** TypeScript, `electron-vite`, Vite, `electron-builder` (Windows NSIS installer)
- **Local Storage:** `better-sqlite3` (WAL mode, schema v5) + sandboxed attachment filesystem + custom `resumecue-media://` protocol for validated local playback
- **Windows Tracking:** `get-windows` foreground window inspection behind `WindowsTrackerService` single-flight generation-aware coordinator
- **Browser Integration:** Chrome Extension Manifest V3 (`../extensions/chrome`) + C# Native Messaging Host (`native-host/Program.cs`) + Windows Named Pipe (`\\.\pipe\resumecue-native-messaging`)
- **Testing:** Vitest unit, integration, security, lifecycle, and SQLite scalability benchmarks

---

## Project Structure

```text
ResumeCue/
├── README.md                       # Workspace overview
├── extensions/
│   ├── chrome/                     # Manifest V3 Chrome extension + RezPad Companion icons
│   └── scripts/                    # Native host install/uninstall PowerShell scripts
└── resumecue/
    ├── package.json                # Scripts, dependencies, build configuration
    ├── electron-builder.yml        # Windows NSIS packaging & resource bundling
    ├── build/                      # Windows icon.ico, icon.png, brand-assets/, installer.nsh
    ├── resources/                  # rezpad-logo-source.png, icon.png, tray-icon.png (@2x)
    ├── native-host/                # C# native messaging host & com.resumecue.native_host.json
    ├── src/
    │   ├── main/                   # Electron main process, SQLite repos, IPC & services
    │   ├── preload/                # Context-isolated preload bridge (window.resumeCue)
    │   ├── renderer/               # React UI components & styles
    │   └── shared/                 # Shared IPC channels & TypeScript domain models
    └── test/                       # Automated Vitest test suites & scalability benchmark
```

---

## Development, Build & Test Commands

Run from `resumecue/`:

```bash
# Install dependencies
npm install

# Start Electron + Vite in development mode
npm run dev

# Run TypeScript type checking (Node + Renderer)
npm run typecheck

# Run ESLint across source and tests
npm run lint

# Run full Vitest automated suite (includes scalability benchmark)
npm test

# Build main, preload, and renderer bundles
npm run build

# Build unpacked Windows directory (dist/win-unpacked)
npm run build:unpack

# Build Windows NSIS installer (dist/)
npm run build:win
```

---

## Windows Installation, Upgrades & Data Preservation

- **Installer:** Built via `electron-builder` using NSIS (`electron-builder.yml` + `build/installer.nsh`).
- **Local Data Path:** `%APPDATA%\ResumeCue\` stores `resumecue.db` (plus WAL/SHM and `.pre-restore-bak` safety backups) and `attachments/{audio,screenshots}`.
- **Upgrades & Uninstallation:** `deleteAppDataOnUninstall` is explicitly `false`. Uninstalling removes the application binaries and Chrome native messaging registry entry while preserving `%APPDATA%\ResumeCue\` so user checkpoints, timelines, and media are never silently deleted.

---

## Chrome Extension & Native Messaging Setup

1. When using the Windows NSIS installer, `build/installer.nsh` updates `$INSTDIR\resources\native-host\com.resumecue.native_host.json` so its `"path"` points to the installed `resumecue-host.exe` and registers `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host`.
2. For local development from the repository, run `extensions\scripts\install-host.bat` (or `install-host.ps1`) to generate `%LOCALAPPDATA%\RezPad\NativeMessaging\com.resumecue.native_host.json` from the tracked source template at `resumecue/native-host/com.resumecue.native_host.json` and register Chrome's Native Messaging host without modifying tracked files.
3. In Chrome, open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the `extensions/chrome` folder. If Chrome loads the extension with a different unpacked ID than the one in the source template (`resumecue/native-host/com.resumecue.native_host.json`), update `"allowed_origins"` and re-run the host registration script.

---

## Backups & Recovery (`.rcbackup`)

- Open **Settings → Data Management → Export Backup** to save a `.rcbackup` archive containing your SQLite snapshot, attachments, and SHA-256 manifest checksums.
- Open **Settings → Data Management → Restore Backup** to validate manifest schema compatibility and SHA-256 checksums, review archive item counts, pause monitoring, atomically swap the database and attachments directory, verify `PRAGMA integrity_check`, and retain a `.pre-restore-bak` rollback copy.

---

## Troubleshooting & Known Limitations

- **Browser tabs appear as `UNKNOWN` or "Waiting for Chrome focus":** Ensure the Chrome extension is loaded, `"allowed_origins"` in `com.resumecue.native_host.json` matches the loaded extension ID, and Chrome is the active Windows foreground window while Monitoring is ON.
- **Idle / Lock Recovery not appearing:** Windows presence polling runs only when Monitoring is ON, and recovery prompts appear when away durations meet your configured threshold or lock/suspend events occur.
- **Known Limitations:**
  - Browser activity tracking currently targets Google Chrome / Chromium processes via the Chrome Manifest V3 extension and Windows Named Pipe host; Firefox, Edge, and Safari extensions are not included.
  - Region capture and window capture depend on standard Windows DWM compositor APIs; hardware-protected DRM windows may render blank frames per Windows OS restrictions.
  - Packaged Windows installer execution is targeted at Windows 10/11 x64 (`win-unpacked` and NSIS setup).

---

## Release Notes

- **RezPad v1.0.0:** Completed RezPad product branding across the desktop app, Windows NSIS installer (`RezPad-1.0.0-setup.exe`), and RezPad Companion Chrome extension while preserving all legacy ResumeCue/Reflow storage (`%APPDATA%\ResumeCue\`), `.rcbackup` compatibility, M10 Phase A.1 generation-aware single-flight active-window polling and fail-closed Chrome foreground authorization (`CHROME` / `NON_CHROME` / `UNKNOWN`), RezPad/Reflow/ResumeCue self-window exclusion with authorization revocation, IPC sender origin validation, away/lock capture gating and overlay cleanup, atomic backup attachment replacement cleanup, and Windows NSIS native messaging manifest path configuration.
