# Reflow Milestone 6: Architectural, Security & Reliability Audit
**Document Created**: 2026-11-10  
**Project**: Reflow (formerly ResumeCue) — Milestone 6  
**Auditor**: Senior Architect, Security Engineer & QA Lead

---

## 1. Executive Summary & Baseline

Reflow is a privacy-first, zero-cloud Windows desktop application for work context recovery. It operates on strict principles:
- Zero AI / LLMs.
- Zero cloud storage / backend servers.
- Zero user accounts.
- Zero telemetry / external synchronization.
- User-controlled monitoring (strictly OFF by default on every launch).
- Fully deterministic local persistence (better-sqlite3) and offline operation.

Before applying modifications for Milestone 6 ("First-100-Users Readiness"), a line-by-line inspection of all first-party TypeScript, React, C#, and extension files was conducted. This audit documents all confirmed vulnerabilities, race conditions, schema/storage issues, and reliability gaps.

---

## 2. System Architecture & Dependency Map

The application comprises five execution contexts communicating over typed IPC and local transports:

```
┌────────────────────────────────────────────────────────────────────────┐
│                        Google Chrome Browser                           │
│  extensions/chrome/background.js (Manifest V3 Service Worker)         │
└──────────────────────────────────┬─────────────────────────────────────┘
                                   │ Standard I/O (Chrome Native Messaging)
                                   ▼
┌────────────────────────────────────────────────────────────────────────┐
│            C# Native Messaging Host (Win32 Console App)                │
│  resumecue/native-host/resumecue-host.exe                              │
└──────────────────────────────────┬─────────────────────────────────────┘
                                   │ Windows Named Pipe: \\.\pipe\resumecue-native-messaging
                                   ▼
┌────────────────────────────────────────────────────────────────────────┐
│                        Electron Main Process                           │
│  src/main/index.ts                                                     │
│   ├── Services:                                                        │
│   │    ├── MonitoringService (Single Source of Privacy Truth)          │
│   │    ├── InactivityService (powerMonitor: idle, lock, suspend)       │
│   │    ├── WindowsTrackerService (get-windows polling)                 │
│   │    ├── NativeHostBridge (Named Pipe Server)                        │
│   │    ├── ContextRecoveryService (Deterministic Context Assembler)    │
│   │    ├── AttachmentService (Secure local storage & path resolver)    │
│   │    ├── ScreenshotService (desktopCapturer & NativeImage.crop)      │
│   │    ├── ShortcutService (Global Accelerator Registration)           │
│   │    ├── BackupService (Export / Import .rcbackup archives)          │
│   │    └── TrayService (System Tray & Lifecycle Management)            │
│   ├── IPC Handlers: monitoringIpc, activityIpc, checkpointIpc,        │
│   │                 mediaIpc, recoveryIpc                              │
│   ├── Custom Protocol: resumecue-media:// (local audio/image stream)   │
│   └── Database: DatabaseManager -> SQLite WAL -> user_version = 4      │
│        Repositories: Activity, Checkpoint, Attachment,                 │
│                      Interruption, Preferences                         │
└──────────────────────────────────┬─────────────────────────────────────┘
                                   │ Secure Preload Bridge (contextBridge)
                                   ▼
┌────────────────────────────────────────────────────────────────────────┐
│                    React 19 Frontend (Renderer)                        │
│  src/renderer/src/App.tsx                                              │
│   ├── DashboardView (MasterSwitch, RecoveryBanner, Live Timeline)      │
│   ├── ActivityView (Historical filterable activity sessions)           │
│   ├── CheckpointsView (Chronological multi-modal cards)                │
│   ├── SettingsView (Idle threshold, Tray, Shortcuts, Backup/Restore)   │
│   ├── CheckpointModal (Text notes, Audio recorder, Screenshot picker)  │
│   ├── RegionSelector (Full-screen canvas crop selector)               │
│   └── AudioPlayer, ScreenshotLightbox, DeleteConfirmModal              │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Confirmed Audit Findings & Remediation Plan

### Issue 1: Asynchronous Privacy Gate Race Conditions in Screen Capture & Window Tracking
- **Severity**: **Critical**
- **Affected Files**:
  - `src/main/services/screenshotService.ts`
  - `src/main/services/windowsTrackerService.ts`
  - `src/main/services/monitoringService.ts`
  - `src/renderer/src/components/CheckpointModal.tsx`
- **Root Cause**:
  `desktopCapturer.getSources()` and `provider.getActiveWindow()` are asynchronous operations. The service checks `assertMonitoringGate()` *before* invoking the async call, but does *not* re-verify the monitoring state *after* the async boundary resolves. If the user toggles monitoring OFF during the 100–500ms capture/query window, the result is processed or returned, violating the non-negotiable rule that monitoring OFF is an absolute boundary. In `CheckpointModal.tsx`, `navigator.mediaDevices.getUserMedia()` similarly lacks a post-await check on `isMonitoringActive`.
- **Security & Reliability Implications**:
  Screenshots or foreground application titles could be collected and cached or persisted after the user explicitly turned off monitoring.
- **Proposed Solution**:
  1. In `MonitoringService`, introduce an incremental `sessionEpoch` (generation counter). Every transition to `startMonitoring` increments the epoch; `stopMonitoring` invalidates active epochs.
  2. In `ScreenshotService`, capture the current session token before calling `desktopCapturer.getSources()` and re-assert the gate and epoch matching immediately after the promise resolves.
  3. In `WindowsTrackerService`, verify `monitoringService.isMonitoringActive()` and epoch after `provider.getActiveWindow()`.
  4. In `CheckpointModal.tsx`, immediately stop tracks and discard the media stream if `!isMonitoringActive` when `getUserMedia` resolves.
- **Regression Tests**:
  `test/privacyRaceConditions.test.ts` simulating async resolution after monitoring has toggled OFF.

---

### Issue 2: Missing `MONITORING_STANDBY` Handling & Standby Activity Leak in Chrome Integration
- **Severity**: **High**
- **Affected Files**:
  - `extensions/chrome/background.js`
  - `src/main/services/nativeHostBridge.ts`
  - `src/main/services/contextRecoveryService.ts`
  - `src/main/services/activityService.ts`
- **Root Cause**:
  `ContextRecoveryService` broadcasts `{ type: 'MONITORING_STANDBY', standby: true, enabled: false }` when a user goes away (idle, screen lock, suspend). However, `background.js` has no case for `MONITORING_STANDBY` in `handleDesktopMessage()`; it falls through to `UNKNOWN_MESSAGE` and continues capturing and transmitting active tab switches. Concurrently, `nativeHostBridge.ts` checks only `_monitoring.isMonitoringActive()` (which remains `true` while the user is away) and records incoming `TAB_ACTIVITY` into SQLite. Additionally, upon extension reconnect during standby, `nativeHostBridge` responds with `enabled: true`, wrongly waking the extension.
- **Security & Reliability Implications**:
  Browser tab changes while the user is away or locked are persisted to the database, polluting recovery timelines and violating privacy expectations during standby.
- **Proposed Solution**:
  1. In `background.js`, implement explicit `MONITORING_STANDBY` handling: set `isStandby = true` and suppress tab change queries. Clear standby upon receiving `MONITORING_STATE` with `standby: false` or `enabled: true`.
  2. In `nativeHostBridge.ts`, verify both `monitoringService.isMonitoringActive()` AND `!inactivityService.isAway()` before accepting or saving `TAB_ACTIVITY`.
  3. In `nativeHostBridge.ts` `GET_STATE` response, return both `enabled` and `standby` states.
  4. Discard any pending or delayed browser events queued during standby.
- **Regression Tests**:
  `test/chromeStandbyAndReconnection.test.ts` verifying tab events are discarded during idle/locked states and reconnection preserves standby.

---

### Issue 3: Inadequate Path Traversal Defense & Archive Size Checks in Filesystem/Backup Services
- **Severity**: **Critical**
- **Affected Files**:
  - `src/main/services/attachmentService.ts`
  - `src/main/services/backupService.ts`
- **Root Cause**:
  1. In `attachmentService.ts` (`resolveSecurePath`) and `backupService.ts` (`importBackup`), directory containment is checked using `resolved.startsWith(baseNormalized)`. As established in security guidelines, prefix checking via `startsWith()` is vulnerable if paths share common prefixes (e.g. `attachments_fake`).
  2. Absolute paths and parent-directory traversal (`..`) are not strictly normalized and validated with `path.relative()`.
  3. In `backupService.ts`, `gunzipSync` decompresses untrusted user-supplied `.rcbackup` archives into memory without checking for decompression bomb limits (e.g. 100MB uncompressed limit, file count limit).
  4. Filenames inside imported archives are trusted and concatenated directly to filesystem paths.
- **Security & Reliability Implications**:
  Maliciously crafted backup archives or attachment payloads could write arbitrary files to the user's filesystem or cause Denial-of-Service (Out-Of-Memory) crashes.
- **Proposed Solution**:
  1. Replace all `startsWith` checks with robust `path.relative()` containment:
     ```typescript
     const rel = path.relative(baseDir, targetPath);
     if (rel.startsWith('..') || path.isAbsolute(rel) || rel === '') {
       throw new Error('Path traversal attack detected');
     }
     ```
  2. Enforce `fs.realpathSync` where paths exist to neutralize symbolic link attacks.
  3. In `BackupService`, implement strict uncompressed archive limits (max 500MB total, max 10,000 files, max 50MB per attachment).
  4. Validate that archive relative paths contain only safe alphanumeric characters, dashes, underscores, and forward slashes (`/`).
- **Regression Tests**:
  `test/securityPathTraversal.test.ts` asserting rejection of `..`, symlinks, absolute paths, and oversized archives.

---

### Issue 4: Lack of SHA-256 Checksums, Atomic Staging & Rollback in Backup/Restore Subsystem
- **Severity**: **High**
- **Affected Files**:
  - `src/main/services/backupService.ts`
  - `src/main/database/db.ts`
- **Root Cause**:
  1. `BackupService.exportBackup()` does not compute or store SHA-256 checksums for the database or attachments in the manifest.
  2. `BackupService.importBackup()` writes extracted attachments directly into the live `attachmentsDir` before verifying overall restoration success. If an error occurs halfway, old attachments may be corrupted or partially overwritten.
  3. Monitoring is not paused during restoration, risking concurrent writes.
  4. `BackupService.importBackup()` rejects archives if `manifest.appName !== 'ResumeCue'`, meaning future Reflow archives would fail validation.
- **Security & Reliability Implications**:
  Silent data corruption on restored media, incomplete restores leaving mismatched database/attachment states, and failure during rebranding migration.
- **Proposed Solution**:
  1. Add SHA-256 hash generation for the SQLite database snapshot and every individual attachment in `exportBackup()`.
  2. In `importBackup()`:
     - Stop monitoring and pause active trackers.
     - Validate archive structure, limits, and SHA-256 hashes against staged data *before* touching live data.
     - Stage all restored files in a temporary directory (`attachments/.restore_staging`).
     - Backup current database and current attachments folder (`attachments.pre-restore-bak`).
     - Atomically swap staged files and database.
     - On any verification failure, perform complete rollback of both database and attachments.
     - Accept both `appName: 'ResumeCue'` and `appName: 'Reflow'`.
- **Regression Tests**:
  `test/backupIntegrityAndRollback.test.ts` covering corrupted archives, mismatched checksums, and rollback guarantees.

---

### Issue 5: Missing SQLite `busy_timeout` & Unbounded Checkpoint Loading (Scalability & 100-User Barrier)
- **Severity**: **High**
- **Affected Files**:
  - `src/main/database/db.ts`
  - `src/main/database/checkpointRepository.ts`
  - `src/main/database/activityRepository.ts`
- **Root Cause**:
  1. `DatabaseManager.initialize()` enables `WAL` and `foreign_keys`, but does not configure `busy_timeout`. Better-sqlite3 defaults to `busy_timeout = 0`, causing instant `SQLITE_BUSY` crashes if another connection briefly locks the file.
  2. `CheckpointRepository.findAll()` performs `SELECT * FROM checkpoints` and joins all attachments into memory without limit or pagination. With 10,000 checkpoints and 10,000 attachments, this exhausts hundreds of megabytes of heap and stalls the main process event loop.
- **Security & Reliability Implications**:
  Intermittent database lock crashes and severe UI lag/OOM crashes for active users accumulating long histories.
- **Proposed Solution**:
  1. Execute `db.pragma('busy_timeout = 5000')` on all SQLite connection initializations.
  2. Add optional pagination (`limit`, `offset`) to `CheckpointRepository.findAll({ limit?: number; offset?: number })` with a safe default ceiling (e.g. 100 records) while preserving backward compatibility.
  3. Ensure all timestamp indexes (`idx_checkpoints_created_at`, `idx_activity_sessions_started_at`) are utilized.
- **Regression Tests**:
  `test/databaseHardeningAndScalability.test.ts` with 100k activity rows and 10k checkpoints.

---

### Issue 6: Functional Defects in Startup Preferences & Close-To-Tray Behavior
- **Severity**: **Medium**
- **Affected Files**:
  - `src/main/index.ts`
  - `src/main/services/trayService.ts`
  - `src/main/services/inactivityService.ts`
- **Root Cause**:
  1. `src/main/index.ts` never loads the saved `inactivityThresholdMs` or `closeToTray` preferences from `PreferencesRepository` upon application launch. As a result, user-configured idle thresholds in Settings are ignored until explicitly re-saved.
  2. In `trayService.ts` (`handleWindowClose`), when monitoring is OFF, it unconditionally executes `win.hide(); return true;`, completely ignoring the user's `closeToTray` preference setting. If a user sets `closeToTray: false`, clicking close still traps the window in the tray instead of quitting.
  3. In `index.ts`, `app.on('before-quit')` is an async function calling `await nativeHostBridge.stop()`. Because Electron does not await promises in `before-quit`, the process terminates abruptly without waiting for clean pipe teardown.
- **Security & Reliability Implications**:
  User preferences are ignored; close button behavior does not respect user intent; unexpected process exit during shutdown.
- **Proposed Solution**:
  1. In `src/main/index.ts`, initialize `inactivityService.setThresholdSeconds(prefs.getPreference('inactivityThresholdMs', 300000) / 1000)`.
  2. Pass `PreferencesRepository` to `TrayService` and respect `closeToTray` boolean. If `closeToTray === false` and monitoring is OFF, allow the window to close and application to quit cleanly.
  3. Synchronously initiate teardown in `before-quit` or handle graceful async shutdown before calling `app.quit()`.
- **Regression Tests**:
  `test/preferencesAndTrayLifecycle.test.ts`.

---

### Issue 7: Uncommitted Media Persistence When Monitoring Toggles OFF
- **Severity**: **High**
- **Affected Files**:
  - `src/renderer/src/components/CheckpointModal.tsx`
  - `src/main/services/attachmentService.ts`
  - `src/main/services/checkpointService.ts`
- **Root Cause**:
  In `CheckpointModal.tsx`, when monitoring turns OFF, the `useEffect` cleans up active recording if `recordingState === 'recording'`. However, if the user already recorded a voice memo (`recordingState === 'recorded'`) or selected pending screenshots, these uncommitted media blobs remain in state. The user can then turn monitoring OFF, and click "Save Checkpoint", persisting media that was prepared during monitoring or uncommitted.
- **Security & Reliability Implications**:
  Allows persisting voice or screenshot media to SQLite/disk while monitoring is in the OFF state.
- **Proposed Solution**:
  1. In `CheckpointModal.tsx`, when `isMonitoringActive` becomes `false`, immediately purge `recordedAudioRef`, clear `pendingScreenshots`, revoke object URLs, and notify the user that uncommitted media was discarded.
  2. In `checkpointService.ts`, re-assert `monitoringService.assertMonitoringGate()` before saving any attachments.
- **Regression Tests**:
  `test/checkpointPrivacy.test.ts` asserting uncommitted media is purged on monitoring OFF.

---

## 4. Audit Summary Matrix

| Issue ID | Subsystem | Severity | Impact | Status |
| :--- | :--- | :--- | :--- | :--- |
| **SEC-01** | Screen & Window Capture Privacy Race | **Critical** | Asynchronous leak after monitoring OFF | Confirmed — Target Stage 2 & 4 |
| **SEC-02** | Chrome Extension Standby Disconnect | **High** | Tab events saved during away/standby | Confirmed — Target Stage 3 |
| **SEC-03** | Path Traversal & Unbounded Archive Bomb | **Critical** | Filesystem escape / OOM crash | Confirmed — Target Stage 5 |
| **SEC-04** | Backup Restore Atomicity & Checksums | **High** | Corrupted media restore / no rollback | Confirmed — Target Stage 6 |
| **DB-01** | SQLite Busy Timeout & Unbounded Loading | **High** | SQLITE_BUSY & OOM with 10k items | Confirmed — Target Stage 7 |
| **FUNC-01** | Startup Preferences & Close-to-Tray | **Medium** | Saved idle threshold & close ignored | Confirmed — Target Stage 8 |
| **PRIV-01** | Uncommitted Checkpoint Media Gate | **High** | Media saved while monitoring is OFF | Confirmed — Target Stage 2 & 4 |

---
*End of Reflow Milestone 6 Audit.*

