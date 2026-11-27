# Reflow (ResumeCue) — Milestone 7 Feature Inventory
**Document Version**: 1.0.0  
**Audit Date**: 2026-11-10  
**Status**: Comprehensive Read-Only Functionality Audit  
**Workspace Root**: `c:\Users\Admin\Desktop\ResumeCue`  
**Application Root**: `c:\Users\Admin\Desktop\ResumeCue\resumecue`

---

## 1. Executive Overview & Architecture Foundation

Reflow (developed as ResumeCue) is a privacy-first, local-only Windows desktop application designed to capture work context (active desktop applications, browser tabs, manual text notes, voice memos, and screen captures) so that knowledge workers can immediately resume interrupted tasks without cognitive friction.

### Core Architectural Invariants:
1. **Zero AI / Zero ML**: No large language models, machine learning heuristics, external inference APIs, or algorithmic classifiers exist in the codebase.
2. **Zero Cloud / Zero Backend**: 100% offline. No telemetry, analytics, user accounts, crash-reporting SDKs, or cloud synchronization endpoints.
3. **Master Privacy Gate**: Monitoring strictly starts `OFF` on every cold boot and application launch. When `OFF`, zero polling, zero extension messaging, and zero database writes are permitted.
4. **Local SQLite Persistence**: All application data is stored in `%APPDATA%\ResumeCue\resumecue.db` using SQLite with WAL (Write-Ahead Logging), 5,000ms busy timeout, and enforced foreign key constraints.
5. **Secure Preload Isolation**: The Electron renderer executes with `contextIsolation: true`, `sandbox: true`, and `nodeIntegration: false`. All operations communicate over strongly validated IPC channels.

---

## 2. Complete Product Feature Inventory

The following inventory details every implemented user-facing feature across the Electron main process, preload bridge, React renderer, Chrome extension, native messaging host, and SQLite repositories.

---

### Feature 1: Master Privacy Gatekeeper & Session Epoch Isolation
- **User-Facing Purpose**: Provides an unmistakable global toggle in the app header (`MasterSwitch`) allowing the user to enable or disable all background monitoring, window tracking, extension communication, and media capture with a single click.
- **Relevant Source Files**:
  - Main: `resumecue/src/main/services/monitoringService.ts`
  - IPC: `resumecue/src/main/ipc/monitoringIpc.ts`
  - Preload: `resumecue/src/preload/index.ts` (lines 33–52)
  - Renderer: `resumecue/src/renderer/src/components/MasterSwitch.tsx`, `resumecue/src/renderer/src/App.tsx`
  - Shared Types: `resumecue/src/shared/types.ts` (`MonitoringStatus`, `IPC_CHANNELS`)
- **Main Process / Service Responsible**: `MonitoringService` (`monitoringService` singleton).
- **IPC Communication Involved**:
  - `resumecue:get-monitoring-status` (Invoke -> Returns `MonitoringStatus`)
  - `resumecue:set-monitoring-status` (Invoke -> Sets state, triggers epoch increment, returns `MonitoringStatus`)
  - `resumecue:monitoring-status-changed` (Send -> Broadcasts state to all active `BrowserWindow` instances)
- **Database Tables Involved**: None. State is strictly in-memory and never written to disk or configuration files.
- **Dependencies on Other Features**: Foundation for all monitoring and capture operations (Desktop Tracking, Chrome Extension, Screenshots, Audio Notes, Inactivity Detection).
- **Existing Automated Tests**:
  - `test/monitoringService.test.ts` (10 tests)
  - `test/milestone6Security.test.ts` (Tests 1–2: Master Privacy Gate & Session Epoch Invalidation)
  - `test/productionQa.test.ts` (Test 18: Starts OFF by default; Test 19: Blocks persistence when OFF)
- **Missing Test Coverage**:
  - Renderer-level component test verifying that toggling `MasterSwitch` renders the loading spinner during IPC transition.
- **Potential Functional Weaknesses**:
  - If an IPC invocation takes abnormally long due to system load, the UI toggle button disables briefly; if an unhandled promise rejection occurs, the button could remain visually locked in `isUpdatingStatus` until tab switch.

---

### Feature 2: Windows Foreground Desktop Activity Tracking
- **User-Facing Purpose**: Automatically records the active foreground application, process name, window title, process ID (PID), and executable path every second when monitoring is active, detecting context transitions without keylogging or continuous screen recording.
- **Relevant Source Files**:
  - Main: `resumecue/src/main/services/windowsTrackerService.ts`, `resumecue/src/main/services/activeWindowProvider.ts`, `resumecue/src/main/services/activityService.ts`
  - Database: `resumecue/src/main/database/activityRepository.ts`
  - Preload: `resumecue/src/preload/index.ts` (lines 105–122)
  - Renderer: `resumecue/src/renderer/src/components/DashboardView.tsx`, `resumecue/src/renderer/src/components/ActivityView.tsx`
- **Main Process / Service Responsible**: `WindowsTrackerService` powered by `get-windows` library wrapped in `GetWindowsProvider`.
- **IPC Communication Involved**:
  - `resumecue:get-current-activity` (Invoke -> Returns `ActivityStatus`)
  - `resumecue:activity-updated` (Send -> Live push to renderer when active window changes)
- **Database Tables Involved**: `activity_sessions` (`source_type = 'desktop'`).
- **Dependencies on Other Features**:
  - Depends on `MonitoringService` (gatekeeper).
  - Depends on `InactivityService` (must pause polling while user is away).
  - Self-exclusion filter prevents Reflow from tracking its own window transitions.
- **Existing Automated Tests**:
  - `test/windowsTracker.test.ts` (6 tests)
  - `test/activityDatabase.test.ts` (6 tests)
  - `test/scalability.test.ts` (100k activity benchmark)
- **Missing Test Coverage**:
  - Test for Windows elevation / UAC boundaries (when an elevated application has focus and `get-windows` returns restricted or generic titles).
  - Test for multi-monitor window focus changes where `get-windows` returns identical process names but differing window handles.
- **Potential Functional Weaknesses**:
  - `get-windows` executes native Windows API calls (`GetForegroundWindow`, `GetWindowTextW`). On older or high-DPI multi-monitor configurations, rapid window switching can occasionally cause brief 100ms polling latency spikes.

---

### Feature 3: Chrome Browser Companion Extension & Native Messaging Host
- **User-Facing Purpose**: Captures active browser tabs (browser name, sanitized URL, tab title) in Google Chrome and streams them to Reflow without injecting scripts, inspecting web page DOM, or logging private user credentials.
- **Relevant Source Files**:
  - Chrome Extension: `extensions/chrome/manifest.json`, `extensions/chrome/background.js`
  - Native Host C#: `resumecue/native-host/Program.cs`, `resumecue/native-host/com.resumecue.native_host.json`
  - Electron Bridge: `resumecue/src/main/services/nativeHostBridge.ts`
  - Database: `resumecue/src/main/database/activityRepository.ts`
  - Scripts: `extensions/scripts/install-host.ps1`, `install-host.bat`, `uninstall-host.ps1`, `uninstall-host.bat`
- **Main Process / Service Responsible**: `NativeHostBridge` (Node.js Named Pipe Server at `\\.\pipe\resumecue-native-messaging`) communicating with `resumecue-host.exe`.
- **IPC Communication Involved**:
  - `resumecue:get-extension-status` (Invoke -> Returns boolean connection state)
  - `resumecue:extension-status-changed` (Send -> Live push to renderer)
  - `resumecue:activity-updated` (Send -> Pushes new browser tab session)
- **Database Tables Involved**: `activity_sessions` (`source_type = 'browser'`).
- **Dependencies on Other Features**:
  - `MonitoringService` (bridge immediately transmits `MONITORING_STATE` to extension on toggle).
  - `InactivityService` (bridge transmits `MONITORING_STANDBY` during screen lock or idle).
- **Existing Automated Tests**:
  - `test/chromeExtensionEvents.test.ts` (8 tests)
  - `test/extensionPrivacy.test.ts` (11 tests)
  - `test/hostProcess.test.ts` (1 test: full-duplex binary stdin/pipe bridge test)
  - `test/milestone6Security.test.ts` (Test 10: Standby mode rejection)
- **Missing Test Coverage**:
  - Chrome extension service worker suspension/wake cycle under aggressive Manifest V3 memory throttling.
  - Multi-window Chrome browser scenarios (multiple Chrome windows on different virtual desktops).
- **Potential Functional Weaknesses**:
  - Manifest V3 service workers are aggressively terminated by Chromium after 30 seconds of inactivity. While `background.js` attempts auto-reconnection every 2–30s, an idle tab left open for hours may experience a 1-second delay upon switching tabs before the worker reconnects to the native host.

---

### Feature 4: User Inactivity & Idle Interruption Detection
- **User-Facing Purpose**: Automatically identifies when the user has stepped away from the keyboard and mouse (or when the computer is locked/suspended). Pauses tracking during absence and records the duration as an interruption period.
- **Relevant Source Files**:
  - Main: `resumecue/src/main/services/inactivityService.ts`
  - Database: `resumecue/src/main/database/interruptionRepository.ts`, `preferencesRepository.ts`
  - IPC: `resumecue/src/main/ipc/recoveryIpc.ts`
  - Shared Types: `resumecue/src/shared/types.ts` (`PresenceState`, `InterruptionPeriod`)
- **Main Process / Service Responsible**: `InactivityService` using Electron's `powerMonitor` API (`getSystemIdleTime`, `lock-screen`, `unlock-screen`, `suspend`, `resume`).
- **IPC Communication Involved**:
  - `resumecue:get-presence-state` (Invoke -> Returns `PresenceState`)
  - `resumecue:presence-state-changed` (Send -> Pushes state changes: `active`, `idle`, `locked`, `suspended`)
- **Database Tables Involved**: `interruption_periods` (`reason = 'idle' | 'locked' | 'suspend'`).
- **Dependencies on Other Features**:
  - `MonitoringService` (inactivity detection is completely bypassed when monitoring is OFF).
  - Integrates with `WindowsTrackerService` and `NativeHostBridge` to halt collection.
- **Existing Automated Tests**:
  - `test/inactivityAndRecovery.test.ts` (Tests 1–4: presence state transitions, lock/unlock, wake while locked)
  - `test/productionQa.test.ts` (Interruption period database lifecycle)
- **Missing Test Coverage**:
  - Rapid lock-unlock cycles within the same 3-second polling tick.
  - Power transition edge cases during Windows Modern Standby (S0 Low Power Idle).
- **Potential Functional Weaknesses**:
  - Electron's `powerMonitor.getSystemIdleTime()` queries `GetLastInputInfo`. If virtual media players, conference calls, or mouse jigglers reset the input timer, Reflow will not trigger idle state.

---

### Feature 5: Work Context Recovery Engine & Banner
- **User-Facing Purpose**: When returning to the PC after being away, Reflow computes the exact absence duration, fetches the last active desktop application, the last active Chrome tab, and the most recent context checkpoint, presenting a unified `RecoveryBanner` to help the user reorient instantly.
- **Relevant Source Files**:
  - Main: `resumecue/src/main/services/contextRecoveryService.ts`
  - IPC: `resumecue/src/main/ipc/recoveryIpc.ts`
  - Preload: `resumecue/src/preload/index.ts` (lines 220–236)
  - Renderer: `resumecue/src/renderer/src/components/RecoveryBanner.tsx`, `resumecue/src/renderer/src/components/DashboardView.tsx`
- **Main Process / Service Responsible**: `ContextRecoveryService`.
- **IPC Communication Involved**:
  - `resumecue:get-recovery-context` (Invoke -> Returns `RecoveryContext | null`)
  - `resumecue:dismiss-recovery` (Invoke -> Clears pending recovery context)
  - `resumecue:recovery-triggered` (Send -> Pushes recovery context on return from away)
  - `resumecue:open-safe-url` (Invoke -> Safely launches browser for recovery tab URL)
- **Database Tables Involved**: Reads from `interruption_periods`, `activity_sessions`, `checkpoints`, `attachments`.
- **Dependencies on Other Features**: Depends on `InactivityService`, `ActivityRepository`, `CheckpointRepository`.
- **Existing Automated Tests**:
  - `test/inactivityAndRecovery.test.ts` (Tests 5–7: deterministic context recovery assembly, safe URL launching)
- **Missing Test Coverage**:
  - UI component testing for `RecoveryBanner` dismissal, checkpoint clicking, and lightbox triggering.
- **Potential Functional Weaknesses**:
  - If an interruption was triggered by a quick lock/unlock lasting under 3 seconds, Reflow still creates an interruption period; however, the recovery banner requires an away duration to be meaningful.

---

### Feature 6: Context Checkpoints CRUD (Notes & Recovery Anchors)
- **User-Facing Purpose**: Allows users to write markdown/plain-text notes summarizing their immediate goals, status, or context before leaving their workstation. Checkpoints are indexed chronologically and can be searched, viewed, edited, and deleted.
- **Relevant Source Files**:
  - Main: `resumecue/src/main/services/checkpointService.ts`
  - Database: `resumecue/src/main/database/checkpointRepository.ts`
  - IPC: `resumecue/src/main/ipc/checkpointIpc.ts`
  - Preload: `resumecue/src/preload/index.ts` (lines 58–103)
  - Renderer: `resumecue/src/renderer/src/components/CheckpointsView.tsx`, `CheckpointCard.tsx`, `CheckpointModal.tsx`, `ViewCheckpointModal.tsx`, `DeleteConfirmModal.tsx`
- **Main Process / Service Responsible**: `CheckpointService`.
- **IPC Communication Involved**:
  - `resumecue:create-checkpoint` (Invoke -> Creates row with UUID and UTC timestamps)
  - `resumecue:get-checkpoints` (Invoke -> Returns all checkpoints with attachment metadata)
  - `resumecue:get-checkpoint-by-id` (Invoke -> Returns single checkpoint)
  - `resumecue:update-checkpoint` (Invoke -> Updates content and timestamps)
  - `resumecue:delete-checkpoint` (Invoke -> Deletes checkpoint; cascade deletes attachments)
- **Database Tables Involved**: `checkpoints`, `attachments`.
- **Dependencies on Other Features**:
  - Creation/Editing requires `MonitoringService` to be active.
  - Viewing and deletion remain strictly allowed when monitoring is `OFF` (Privacy Rule 5).
- **Existing Automated Tests**:
  - `test/database.test.ts` (8 tests: persistence, ordering, editing, rejection of empty notes)
  - `test/checkpointPrivacy.test.ts` (8 tests: privacy gating rules)
  - `test/ipcValidation.test.ts` (Tests 1–6: payload validation)
- **Missing Test Coverage**:
  - Maximum text payload boundaries (e.g. pasting 500KB of text into a note).
- **Potential Functional Weaknesses**:
  - Frontend `CheckpointsView` performs in-memory filtering rather than leveraging SQLite `WHERE content LIKE ?`, which could cause micro-stutters if a user has thousands of checkpoints.

---

### Feature 7: Voice Notes Recording & Playback
- **User-Facing Purpose**: Enables users to record voice memos up to several minutes long directly into a checkpoint. Features live recording timers, waveform playback preview, and persistent playback in checkpoints.
- **Relevant Source Files**:
  - Renderer: `resumecue/src/renderer/src/components/CheckpointModal.tsx`, `AudioPlayer.tsx`
  - Main Protocol: `resumecue/src/main/index.ts` (`protocol.registerSchemesAsPrivileged`, `protocol.handle('resumecue-media', ...)`)
  - Storage: `resumecue/src/main/services/attachmentService.ts`, `attachmentRepository.ts`
- **Main Process / Service Responsible**: `AttachmentService` + Electron custom protocol handler `resumecue-media://`.
- **IPC Communication Involved**:
  - Base64 payload transmitted via `resumecue:create-checkpoint` or `resumecue:update-checkpoint`.
  - Binary streaming served over custom privileged scheme `resumecue-media://attachment/<id>`.
- **Database Tables Involved**: `attachments` (`type = 'audio'`).
- **Dependencies on Other Features**:
  - Requires microphone permission via `navigator.mediaDevices.getUserMedia`.
  - Privacy gate: immediately stops microphone track and discards uncommitted audio if monitoring toggles `OFF`.
- **Existing Automated Tests**:
  - `test/voiceRecording.test.ts` (8 tests: MIME detection, Base64 conversion, duration formatting)
  - `test/attachmentDatabase.test.ts` (14 tests: database persistence, cascading deletion, file cleanup)
- **Missing Test Coverage**:
  - Physical audio device disconnection during an active recording.
  - Audio playback error handling if an audio file on disk is corrupted.
- **Potential Functional Weaknesses**:
  - `AudioPlayer.tsx` uses the HTML5 `<audio>` element with `resumecue-media://`. If WebM Opus audio chunks have missing container metadata headers, some Chromium builds fail to calculate audio duration without seeking to the end.

---

### Feature 8: Fullscreen & Window Screenshot Capture
- **User-Facing Purpose**: Allows users to take high-resolution screenshots of either their entire monitor or a specific running application window and attach them to a context checkpoint.
- **Relevant Source Files**:
  - Main: `resumecue/src/main/services/screenshotService.ts`, `attachmentService.ts`
  - IPC: `resumecue/src/main/ipc/mediaIpc.ts`
  - Preload: `resumecue/src/preload/index.ts` (lines 134–150)
  - Renderer: `resumecue/src/renderer/src/components/SourcePickerModal.tsx`, `ScreenshotLightbox.tsx`, `CheckpointModal.tsx`
- **Main Process / Service Responsible**: `ScreenshotService` utilizing Electron's `desktopCapturer`.
- **IPC Communication Involved**:
  - `resumecue:get-screenshot-sources` (Invoke -> Captures 1920x1080 thumbnails of screens & windows)
- **Database Tables Involved**: `attachments` (`type = 'image'`).
- **Dependencies on Other Features**:
  - Requires `MonitoringService` to be active. Re-checks gate across async `desktopCapturer` boundary.
- **Existing Automated Tests**:
  - `test/mediaCaptureAndShortcut.test.ts` (7 tests: screenshot source querying, privacy assertion)
  - `test/screenshotLightbox.test.ts` (5 tests: zoom, pan, aspect ratio bounds)
- **Missing Test Coverage**:
  - Multiple rapid screenshot captures in a single checkpoint session.
- **Potential Functional Weaknesses**:
  - `desktopCapturer.getSources({ types: ['screen', 'window'] })` can take between 200ms and 800ms on Windows machines with multiple 4K displays or heavy GPU load.

---

### Feature 9: Custom Screen-Region Area Selection ("Select Area")
- **User-Facing Purpose**: Allows the user to select an exact rectangular region on any connected monitor by dragging a visual crop box over a frozen desktop screenshot.
- **Relevant Source Files**:
  - Main: `resumecue/src/main/services/screenshotService.ts` (`startRegionCapture`, `cropRegion`, `discardRegionSession`)
  - IPC: `resumecue/src/main/ipc/mediaIpc.ts`
  - Renderer: `resumecue/src/renderer/src/components/RegionSelector.tsx`, `SourcePickerModal.tsx`
  - Shared Types: `resumecue/src/shared/types.ts` (`RegionCaptureSessionInfo`, `CropRegionInput`, `CroppedRegionResult`)
- **Main Process / Service Responsible**: `ScreenshotService` (in-memory native image buffer + `NativeImage.crop`).
- **IPC Communication Involved**:
  - `resumecue:get-displays` (Invoke -> Returns display list with bounds and DPI scale factors)
  - `resumecue:start-region-capture` (Invoke -> Captures native resolution frame, returns session ID)
  - `resumecue:crop-region-screenshot` (Invoke -> Crops rect, returns data URL)
  - `resumecue:discard-region-session` (Invoke -> Cleans up in-memory session)
- **Database Tables Involved**: Stored in `attachments` once checkpoint is saved.
- **Dependencies on Other Features**:
  - Privacy gate: clearing sessions and closing picker if monitoring switches OFF.
  - Multi-monitor DPI scaling calculation (`bounds.width * scaleFactor`).
- **Existing Automated Tests**:
  - `test/regionCapture.test.ts` (18 tests: coordinate translation, clamping, letterboxing, DPI scaling, session cleanup)
- **Missing Test Coverage**:
  - Dynamic monitor disconnection while `RegionSelector` modal is active.
- **Potential Functional Weaknesses**:
  - On heterogeneous multi-monitor setups (e.g. 100% DPI 1080p laptop + 200% DPI 4K external display), mouse dragging across monitor bounds requires strict coordinate letterbox translation.

---

### Feature 10: Activity Timeline & Session History
- **User-Facing Purpose**: Displays a comprehensive chronological table of all past desktop window transitions and browser tab navigations. Allows filtering by "All", "Desktop", and "Browser".
- **Relevant Source Files**:
  - Renderer: `resumecue/src/renderer/src/components/ActivityView.tsx`
  - Main: `resumecue/src/main/services/activityService.ts`
  - Database: `resumecue/src/main/database/activityRepository.ts`
  - IPC: `resumecue/src/main/ipc/activityIpc.ts`
- **Main Process / Service Responsible**: `ActivityService`.
- **IPC Communication Involved**:
  - `resumecue:get-activity-sessions` (Invoke -> Returns filtered activity session array)
  - `resumecue:activity-updated` (Push -> Automatically reloads table on context switch)
- **Database Tables Involved**: `activity_sessions`.
- **Dependencies on Other Features**: Depends on `WindowsTrackerService` and `NativeHostBridge`.
- **Existing Automated Tests**:
  - `test/activityDatabase.test.ts` (6 tests: retrieval, filtering, limit/offset)
  - `test/milestone6Security.test.ts` (Test 13: Pagination performance)
- **Missing Test Coverage**:
  - Renderer table virtualization test with 5,000 DOM elements.
- **Potential Functional Weaknesses**:
  - Currently loads default 100 sessions. There is no pagination control (Next / Prev / Page Size) in the `ActivityView` UI, meaning older sessions beyond 100 cannot be inspected directly in the table.

---

### Feature 11: Real-Time Context Dashboard
- **User-Facing Purpose**: Acts as mission control for Reflow. Displays live monitoring status, active foreground window card with live timer, active Chrome tab card with domain and URL preview, privacy pillars, and top 3 recent checkpoints.
- **Relevant Source Files**:
  - Renderer: `resumecue/src/renderer/src/components/DashboardView.tsx`, `RecoveryBanner.tsx`, `CheckpointCard.tsx`
  - Main: `resumecue/src/main/services/activityService.ts`, `monitoringService.ts`
- **Main Process / Service Responsible**: React Renderer orchestrating multiple service IPC hooks.
- **IPC Communication Involved**:
  - `resumecue:get-current-activity`, `resumecue:get-monitoring-status`, `resumecue:get-checkpoints`.
- **Database Tables Involved**: `checkpoints`, `activity_sessions`.
- **Dependencies on Other Features**: Integrates all subsystem states.
- **Existing Automated Tests**:
  - Verified through integration suites (`test/productionQa.test.ts`, `test/chromeExtensionEvents.test.ts`).
- **Missing Test Coverage**:
  - Dedicated React Testing Library unit test for `DashboardView` ticker and live card switching.
- **Potential Functional Weaknesses**:
  - When the computer wakes from sleep or lock, both desktop and browser cards must transition synchronously; if Chrome is not open, the Chrome card displays standby.

---

### Feature 12: Inactivity Threshold & Preference Settings
- **User-Facing Purpose**: Allows the user to configure system idle detection threshold (1m, 3m, 5m, 10m, 15m, 30m), toggle Windows desktop return notifications, and configure close-to-tray behavior.
- **Relevant Source Files**:
  - Renderer: `resumecue/src/renderer/src/components/SettingsView.tsx`
  - Main: `resumecue/src/main/services/inactivityService.ts`, `trayService.ts`
  - Database: `resumecue/src/main/database/preferencesRepository.ts`
  - IPC: `resumecue/src/main/ipc/recoveryIpc.ts`
- **Main Process / Service Responsible**: `PreferencesRepository` (persisted in SQLite `user_preferences` table).
- **IPC Communication Involved**:
  - `resumecue:get-user-settings` (Invoke -> Returns `UserSettings`)
  - `resumecue:set-user-settings` (Invoke -> Saves partial settings and updates running services)
- **Database Tables Involved**: `user_preferences`.
- **Dependencies on Other Features**: Controls `InactivityService` and `TrayService`.
- **Existing Automated Tests**:
  - `test/inactivityAndRecovery.test.ts` (Test 2: Typed preferences repository)
  - `test/milestone6Security.test.ts` (Tests 14–15: Close-to-tray setting persistence)
- **Missing Test Coverage**:
  - Corrupted non-numeric values in `user_preferences` table fallback verification.
- **Potential Functional Weaknesses**:
  - Settings changes take effect immediately in memory and SQLite, but if written during an abrupt power loss, WAL write could be delayed until checkpoint.

---

### Feature 13: Global Quick Checkpoint Shortcut (`Ctrl + Alt + Shift + S`)
- **User-Facing Purpose**: Allows knowledge workers to press `Ctrl + Alt + Shift + S` from any running application or game to bring Reflow to the foreground and open the checkpoint creation dialog instantly.
- **Relevant Source Files**:
  - Main: `resumecue/src/main/services/shortcutService.ts`
  - IPC: `resumecue/src/main/ipc/mediaIpc.ts`
  - Preload: `resumecue/src/preload/index.ts` (lines 152–171)
  - Renderer: `resumecue/src/renderer/src/components/SettingsView.tsx`, `App.tsx`
- **Main Process / Service Responsible**: `ShortcutService` using Electron's `globalShortcut`.
- **IPC Communication Involved**:
  - `resumecue:get-shortcut-config` (Invoke -> Returns current accelerator and registration status)
  - `resumecue:set-shortcut-config` (Invoke -> Validates and registers new shortcut)
  - `resumecue:trigger-quick-checkpoint` (Send -> Pushes to renderer to open modal)
- **Database Tables Involved**: `user_preferences` (`key = 'globalShortcut'`).
- **Dependencies on Other Features**: Depends on `BrowserWindow` focus management.
- **Existing Automated Tests**:
  - `test/mediaCaptureAndShortcut.test.ts` (Tests 4–7: registration, conflict detection, accelerator formatting)
  - `test/productionQa.test.ts` (Test 5: Shortcut consistency across docs and code)
- **Missing Test Coverage**:
  - Test verifying window unminimizes and restores from system tray upon global shortcut trigger.
- **Potential Functional Weaknesses**:
  - If another background application has already registered the exact same key combination, Windows silently refuses registration; Reflow detects this and returns `conflictError`, but the user must pick an alternative shortcut.

---

### Feature 14: Standalone Backup Export & Restore (`.rcbackup`)
- **User-Facing Purpose**: Enables users to export their entire database, checkpoints, voice notes, screenshots, and activity records into a portable, compressed `.rcbackup` archive file, and restore it on any machine with automatic safety snapshots.
- **Relevant Source Files**:
  - Main: `resumecue/src/main/services/backupService.ts`
  - IPC: `resumecue/src/main/ipc/recoveryIpc.ts`
  - Renderer: `resumecue/src/renderer/src/components/SettingsView.tsx`
  - Shared Types: `resumecue/src/shared/types.ts` (`BackupExportResult`, `BackupRestoreResult`)
- **Main Process / Service Responsible**: `BackupService` with zlib gzip compression and crypto SHA-256 verification.
- **IPC Communication Involved**:
  - `resumecue:export-backup` (Invoke -> Prompts Windows Save Dialog, packages archive)
  - `resumecue:import-backup` (Invoke -> Prompts Windows Open Dialog, verifies checksums, restores)
- **Database Tables Involved**: Full database snapshot (`resumecue.db`), WAL truncate, and `attachments/` folder.
- **Dependencies on Other Features**: Depends on `AttachmentService` and `DatabaseManager`.
- **Existing Automated Tests**:
  - `test/productionQa.test.ts` (Tests 8–11: export, pre-restore backup snapshot, corruption rollback, path traversal defense)
  - `test/milestone6Security.test.ts` (Tests 7–9: 500MB compressed size limit, SHA-256 rollback, Reflow/ResumeCue manifest compatibility)
- **Missing Test Coverage**:
  - Synthetic 1GB decompression bomb payload test.
  - SQLite page corruption recovery test.
- **Potential Functional Weaknesses**:
  - Exporting a backup with gigabytes of high-resolution screenshots will take several seconds to compress; during compression, Node's event loop must remain responsive.

---

### Feature 15: Application Lifecycle, System Tray & Crash Recovery
- **User-Facing Purpose**: Sits unobtrusively in the Windows taskbar notification area (System Tray). Left-clicking or double-clicking toggles the window; right-clicking provides quick monitoring toggles and quit options. Gracefully recovers orphaned activity sessions after unexpected shutdowns.
- **Relevant Source Files**:
  - Main: `resumecue/src/main/index.ts`, `resumecue/src/main/services/trayService.ts`
  - Database: `resumecue/src/main/database/activityRepository.ts` (`recoverOrphanedSessions`)
- **Main Process / Service Responsible**: `TrayService` and `app.on('before-quit')`.
- **IPC Communication Involved**: Direct native Electron window and tray event orchestration.
- **Database Tables Involved**: `activity_sessions` (`ended_reason = 'crash_recovery'`).
- **Dependencies on Other Features**: Integrates with `MonitoringService` and `PreferencesRepository`.
- **Existing Automated Tests**:
  - `test/productionQa.test.ts` (Tests 6–7: crash recovery; Tests 12–16: tray lifecycle and confirmation)
  - `test/milestone6Security.test.ts` (Tests 14–15: close-to-tray preferences)
- **Missing Test Coverage**:
  - Windows explorer.exe crash and restart (tray icon recreation event `TaskbarCreated`).
- **Potential Functional Weaknesses**:
  - If Windows Explorer crashes, native tray icons created prior to the crash disappear from the taskbar notification area unless listening to the Windows `TaskbarCreated` message.

---

### Feature 16: Local SQLite Storage Engine & Database Migrations
- **User-Facing Purpose**: Provides zero-configuration, robust local storage that never corrupts or loses user data across application updates.
- **Relevant Source Files**:
  - Main: `resumecue/src/main/database/db.ts`, `resumecue/src/main/database/migrations.ts`
  - Repositories: `checkpointRepository.ts`, `activityRepository.ts`, `attachmentRepository.ts`, `interruptionRepository.ts`, `preferencesRepository.ts`
- **Main Process / Service Responsible**: `DatabaseManager` using `better-sqlite3`.
- **IPC Communication Involved**: Backs all CRUD IPC endpoints.
- **Database Tables Involved**: `checkpoints`, `activity_sessions`, `attachments`, `interruption_periods`, `user_preferences`.
- **Dependencies on Other Features**: Foundational persistence layer.
- **Existing Automated Tests**:
  - `test/database.test.ts` (8 tests)
  - `test/activityDatabase.test.ts` (6 tests)
  - `test/attachmentDatabase.test.ts` (14 tests)
  - `test/inactivityAndRecovery.test.ts` (Tests 1–3)
  - `test/scalability.test.ts` (100k records benchmark)
- **Missing Test Coverage**:
  - Disk full / I/O write failure simulation during migration.
- **Potential Functional Weaknesses**:
  - SQLite WAL files (`resumecue.db-wal` and `resumecue.db-shm`) remain on disk while the database connection is open; if third-party backup software copies `resumecue.db` without WAL, inconsistent snapshots could occur (which is why Reflow's internal `BackupService` executes `wal_checkpoint(TRUNCATE)` first).

---

### Feature 17: Windows NSIS Installer & Packaging Integration
- **User-Facing Purpose**: Delivers an official, standard Windows Setup wizard (`resumecue-1.0.0-setup.exe`) allowing per-user installation, desktop shortcut creation, start menu entry, and clean uninstall that preserves the user's notes and database.
- **Relevant Source Files**:
  - Config: `resumecue/electron-builder.yml`
  - Scripts: `resumecue/build/installer.nsh`
  - Manifest: `resumecue/native-host/com.resumecue.native_host.json`
- **Main Process / Service Responsible**: `electron-builder` + NSIS script.
- **IPC Communication Involved**: None (Installer level).
- **Database Tables Involved**: User database is strictly preserved (`deleteAppDataOnUninstall: false`).
- **Dependencies on Other Features**: Packages C# native host binary and Chrome extension.
- **Existing Automated Tests**:
  - `test/productionQa.test.ts` (Tests 1–5: electron-builder configuration, NSIS script, native host JSON, pipe name)
- **Missing Test Coverage**:
  - Silent/unattended automated installation test (`/S` switch).
- **Potential Functional Weaknesses**:
  - Unsigned installer: without an Authenticode certificate, Windows Defender SmartScreen presents a "Windows protected your PC" banner on first install.

---

### Feature 18: Analytics, Daily Aggregates & Productivity Reporting
- **User-Facing Purpose**: (Envisioned) Aggregate reports showing daily active work time, top 5 most frequently used applications, top browser domains, interruption frequency charts, and exportable context summaries.
- **Relevant Source Files**:
  - Backend queries: `activityRepository.ts` (`count`, `limit`, `offset`), `interruptionRepository.ts` (`findAll`)
  - Renderer: **NOT IMPLEMENTED**. No analytics view or charting component exists in `src/renderer/src/`.
- **Main Process / Service Responsible**: None currently assigned.
- **IPC Communication Involved**: Partial (`resumecue:get-interruptions` exists but is never invoked by the renderer).
- **Database Tables Involved**: `activity_sessions`, `interruption_periods`.
- **Dependencies on Other Features**: Depends on `ActivityService` and `InterruptionRepository`.
- **Existing Automated Tests**: None for UI/analytics reporting.
- **Missing Test Coverage**: Entire analytics subsystem lacks frontend tests.
- **Potential Functional Weaknesses**:
  - Prominent gap in user-facing context analytics. Users currently have no way to view total time spent per application, interruption trends, or weekly productivity summaries.

---

## 3. Architecture Component Summary Matrix

| Subsystem / Feature | Responsible Process | Primary Files | Persistent Table(s) | Automated Test Suites |
|---|---|---|---|---|
| Master Privacy Gate | Main Process | `monitoringService.ts` | In-Memory Only | `monitoringService`, `milestone6Security` |
| Desktop Activity Tracking | Main Process | `windowsTrackerService.ts` | `activity_sessions` | `windowsTracker`, `activityDatabase` |
| Chrome Tab Tracking | Extension + Host + Main | `background.js`, `Program.cs`, `nativeHostBridge.ts` | `activity_sessions` | `chromeExtensionEvents`, `extensionPrivacy`, `hostProcess` |
| Inactivity Detection | Main Process | `inactivityService.ts` | `interruption_periods` | `inactivityAndRecovery` |
| Context Recovery Engine | Main Process | `contextRecoveryService.ts` | Cross-table read | `inactivityAndRecovery` |
| Checkpoints CRUD | Main + Preload + Renderer | `checkpointService.ts`, `CheckpointModal.tsx` | `checkpoints`, `attachments` | `database`, `checkpointPrivacy`, `ipcValidation` |
| Voice Recording | Renderer + Main | `CheckpointModal.tsx`, `AudioPlayer.tsx`, `attachmentService.ts` | `attachments` | `voiceRecording`, `attachmentDatabase` |
| Screenshot Capture | Main + Renderer | `screenshotService.ts`, `SourcePickerModal.tsx` | `attachments` | `mediaCaptureAndShortcut`, `screenshotLightbox` |
| Custom Region Capture | Main + Renderer | `screenshotService.ts`, `RegionSelector.tsx` | `attachments` | `regionCapture` |
| Activity Timeline | Renderer | `ActivityView.tsx`, `activityService.ts` | `activity_sessions` | `activityDatabase`, `milestone6Security` |
| Dashboard View | Renderer | `DashboardView.tsx`, `RecoveryBanner.tsx` | Cross-table read | `productionQa` |
| User Settings | Main + Renderer | `preferencesRepository.ts`, `SettingsView.tsx` | `user_preferences` | `inactivityAndRecovery`, `milestone6Security` |
| Global Shortcut | Main Process | `shortcutService.ts`, `mediaIpc.ts` | `user_preferences` | `mediaCaptureAndShortcut`, `productionQa` |
| Backup & Restore | Main Process | `backupService.ts`, `recoveryIpc.ts` | Full SQLite DB + Disk | `productionQa`, `milestone6Security` |
| System Tray & Lifecycle | Main Process | `trayService.ts`, `index.ts` | `activity_sessions` | `productionQa`, `milestone6Security` |
| SQLite Engine & Migrations | Main Process | `db.ts`, `migrations.ts` | PRAGMA user_version 4 | `database`, `scalability` |
| NSIS Installer | Build Tooling | `electron-builder.yml`, `installer.nsh` | File System / Reg | `productionQa` |
| Analytics & Reports | Missing / Gap | N/A (Backend queries only) | N/A | None |

