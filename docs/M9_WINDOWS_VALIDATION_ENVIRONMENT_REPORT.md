# Reflow Milestone 9 — Windows Validation Environment Report

**Date:** November 14, 2026  
**Project Path:** `C:\Users\Admin\Desktop\ResumeCue\resumecue`  
**Profile Location:** `C:\Users\Admin\AppData\Roaming\resumecue`  
**Status:** Validation Environment Inspection Complete — Blockers & Preconditions Identified  
**Mode:** Preparation-Only (Read-Only Inspection; Zero Destructive Actions)

---

## Executive Summary

Before executing manual Windows validation tests for **Milestone 9: Context Recovery Improvement**, an exhaustive read-only inspection of the local Windows environment was conducted in accordance with all strict safety rules:
- No running processes were terminated.
- No user profiles or databases were modified, moved, or deleted.
- No registry entries were modified.
- No second instances or installers were launched.
- No code or build configurations were altered.

### Critical Status Summary

| Area | Status | Key Finding |
|---|---|---|
| **Reflow Processes** | ⚠️ **ACTIVE** | `electron.exe` (3 processes, Main PID 10348) and `resumecue-host.exe` (PID 1804) are running. |
| **Active Profile** | ℹ️ **FOUND** | Located at `%APPDATA%\resumecue` (`C:\Users\Admin\AppData\Roaming\resumecue`). Note: `%APPDATA%\ResumeCue` does not exist. |
| **SQLite Database** | 🔒 **LOCKED (WAL)** | `resumecue.db` (212 KB) + `resumecue.db-wal` (157 KB) + `resumecue.db-shm` (32 KB). Schema is already **Version 5**. |
| **Media Attachments** | 🟢 **INTACT** | 4 files (2 audio, 2 screenshots) totaling ~942 KB, exactly matching the 4 records in the `attachments` table. |
| **Backup Readiness** | ⚠️ **CONDITIONAL** | Database is currently locked by active Electron process. Safe backup requires application closure or SQLite backup API. |
| **Chrome Native Messaging** | 🟢 **REGISTERED** | Registered in `HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host` pointing to valid manifest and host. |
| **Named Pipe Channel** | ⚠️ **IN USE** | `\\.\pipe\resumecue-native-messaging` is currently bound by PID 10348. |
| **Build Artifacts** | ⚠️ **STALE PACKAGES** | `out/main` is fresh (Nov 14), but `out/renderer` is from Nov 11, and `dist/resumecue-1.0.0-setup.exe` is from Nov 10 (Milestone 8). |

---

## 1. Running Process Status

A complete query of Windows processes (`Get-CimInstance Win32_Process`) identified the following active Reflow processes:

### 1.1 Electron Instances
- **Main Process (PID 10348)**
  - **Executable:** `C:\Users\Admin\Desktop\ResumeCue\resumecue\node_modules\electron\dist\electron.exe`
  - **Command Line:** `"C:\Users\Admin\Desktop\ResumeCue\resumecue\node_modules\electron\dist\electron.exe" .`
  - **Working Directory:** `C:\Users\Admin\Desktop\ResumeCue\resumecue`
  - **Parent Process:** PowerShell (PID 9104)
  - **State:** Running actively; holds the master database handle, named pipe server, and window manager.
- **GPU Subprocess (PID 8668)**
  - **Command Line:** `"C:\Users\Admin\Desktop\ResumeCue\resumecue\node_modules\electron\dist\electron.exe" --type=gpu-process ... --user-data-dir="C:\Users\Admin\AppData\Roaming\resumecue"`
- **Renderer Subprocess (PID 13552)**
  - **Command Line:** `"C:\Users\Admin\Desktop\ResumeCue\resumecue\node_modules\electron\dist\electron.exe" --type=renderer ... --user-data-dir="C:\Users\Admin\AppData\Roaming\resumecue"`

### 1.2 Chrome Native Messaging Host
- **Host Process (PID 1804)**
  - **Executable:** `C:\Users\Admin\Desktop\ResumeCue\resumecue\native-host\resumecue-host.exe`
  - **Command Line:** `"C:\Users\Admin\Desktop\ResumeCue\resumecue\native-host\resumecue-host.exe"`
  - **State:** Running actively; connected to stdio from Google Chrome and forwarding messages to the Reflow Named Pipe.

> [!WARNING]
> Because these processes are actively running, starting a new validation instance or running the installer at this moment would cause file lock collisions, SQLite bus errors, and Named Pipe (`EADDRINUSE`) exceptions.

---

## 2. Existing Profile Structure

Inspection of `%APPDATA%` revealed the following directory layout:

- `C:\Users\Admin\AppData\Roaming\ResumeCue` — **Does not exist**.
- `C:\Users\Admin\AppData\Roaming\resumecue` — **Active Profile Directory** (lowercase name assigned by Electron `app.name`).

### Detailed Profile Inventory:
```text
C:\Users\Admin\AppData\Roaming\resumecue\
├── attachments\
│   ├── audio\
│   │   ├── b5d739ae-1e45-4468-9d73-9f0f68976a21.webm  (98,047 bytes, 2026-11-10 11:34:00)
│   │   └── da63565b-186f-4f2e-a0b7-3d6639f2fe2a.webm  (112,585 bytes, 2026-11-10 11:59:28)
│   ├── screenshots\
│   │   ├── 012e0754-69c2-43d6-9589-5eb4f822ecbb.png   (280,784 bytes, 2026-11-10 11:31:02)
│   │   └── 2aabd289-b7cb-478e-987b-1de04fc681eb.png   (451,225 bytes, 2026-11-10 11:43:08)
│   └── .staging\                                       (directory, 0 bytes)
├── resumecue.db                                        (217,088 bytes, 2026-11-10 11:59:28)
├── resumecue.db-wal                                    (160,712 bytes, 2026-11-11 19:25:27)
├── resumecue.db-shm                                    (32,768 bytes, 2026-11-14 16:37:37)
├── resumecue.db.bak                                    (217,088 bytes, 2026-11-10 11:59:28)
├── Preferences                                         (132 bytes, 2026-11-14 16:38:00)
├── Cache\                                              (Chromium HTTP cache)
├── Code Cache\                                         (V8 bytecode cache)
├── DawnGraphiteCache\                                  (GPU pipeline cache)
├── DawnWebGPUCache\                                    (WebGPU shader cache)
├── GPUCache\                                           (Chromium GPU shader cache)
├── Local Storage\                                      (LevelDB store)
├── Network\                                            (Chromium network state)
└── Session Storage\                                    (DOM session storage)
```

---

## 3. Database and Attachment Inspection (Read-Only)

A non-invasive, read-only inspection script (`better-sqlite3` in `readonly: true` mode) verified the schema and data contents of `C:\Users\Admin\AppData\Roaming\resumecue\resumecue.db`:

### 3.1 Schema Version & Integrity
- **`PRAGMA user_version`:** `5` (The active profile has already been migrated to Milestone 9 Schema Version 5).
- **`PRAGMA integrity_check`:** `ok`
- **Journal Mode:** `WAL` (`resumecue.db-wal` contains 160 KB of active write pages).

### 3.2 Table Inventory & Row Counts
| Table Name | Row Count | Schema / Key Columns Verified |
|---|---|---|
| `activity_sessions` | 336 | `id`, `application_name`, `window_title`, `url`, `start_time`, `end_time`, `duration_seconds`, `category`, `domain`, `tab_count`, `audible`, `browser_name`, `created_at` |
| `attachments` | 4 | `id`, `checkpoint_id`, `file_path`, `file_type`, `file_size`, `mime_type`, `created_at` |
| `checkpoints` | 5 | `id`, `content`, `work_session_id`, `created_at`, `updated_at` |
| `interruption_periods` | 0 | `id`, `start_time`, `end_time`, `work_session_id`, `excluded_items_json`, `dismissed_at`, `ended_reason`, `created_at`, `updated_at` |
| `user_preferences` | 0 | `key`, `value`, `updated_at` |

### 3.3 Media Attachment Consistency
- The 4 records in the `attachments` table directly reference:
  - 2 WebM audio recordings in `attachments/audio/`
  - 2 PNG screenshots in `attachments/screenshots/`
- Every file referenced by the database exists on disk with identical file sizes and valid headers.

---

## 4. Backup Readiness Assessment

### 4.1 Assessment Findings
Can a complete, restorable backup be created immediately?
- **Current State:** **UNSAFE FOR DIRECT FILE COPY**. Because PID 10348 is running and holding open file locks on `resumecue.db-shm` and `resumecue.db-wal`, performing a simple filesystem copy (`Copy-Item`) risks copying an un-checkpointed WAL state or inconsistent database pages.
- **Requirements for Safe Backup:**
  1. **Clean Closure (Recommended):** The user closes Reflow cleanly. When Electron shuts down, SQLite executes a WAL checkpoint, flushes all transactions into `resumecue.db`, and deletes/truncates `-shm` and `-wal`. At that moment, copying the `resumecue` directory yields a 100% deterministic, byte-for-byte restorable snapshot.
  2. **Live Online Backup (Alternative):** If Reflow remains open, backup must be executed via SQLite's Online Backup API (`VACUUM INTO 'backup.db'`) rather than raw file copying.

### 4.2 Restorability Verification
Once Reflow is closed, the backup manifest consists of:
- `resumecue.db`
- `resumecue.db.bak`
- `attachments/` (including `audio/` and `screenshots/`)
- `Preferences`

Restoring this snapshot to `%APPDATA%\resumecue` on any Windows workstation running Reflow M9 will immediately restore all 336 activity sessions, 5 checkpoints, and 4 attachments without data loss.

---

## 5. Chrome Native Messaging Host Registration Status

### 5.1 Windows Registry Inspection
- **Hive:** `HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host`
- **Default Value:** `C:\Users\Admin\Desktop\ResumeCue\resumecue\native-host\com.resumecue.native_host.json`
- **Status:** **VERIFIED & PRESENT**.
- **System-Wide Hive (`HKLM`):** Not present (expected; per-user install pattern).

### 5.2 Host Manifest Configuration
File: `C:\Users\Admin\Desktop\ResumeCue\resumecue\native-host\com.resumecue.native_host.json`
```json
{
  "name": "com.resumecue.native_host",
  "description": "ResumeCue Chrome Companion Native Messaging Host",
  "path": "resumecue-host.exe",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://mckmebgbfmfijinodnhamikhjcmgogdf/"
  ]
}
```

### 5.3 Host Binary & Chrome Extension Alignment
- **Host Binary:** `C:\Users\Admin\Desktop\ResumeCue\resumecue\native-host\resumecue-host.exe` (15,360 bytes, Last Modified: Nov 9, 2026). Present and executable.
- **Chrome Extension Manifest:** `C:\Users\Admin\Desktop\ResumeCue\resumecue\extensions\chrome\manifest.json` specifies `"key": "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA..."`.
- **Extension ID Derivation:** The key deterministically generates Extension ID: `mckmebgbfmfijinodnhamikhjcmgogdf`.
- **Conclusion:** Chrome Native Messaging registration is fully valid and active.

---

## 6. Test-Profile Isolation Strategy

To test Milestone 9 migrations, recovery banners, session reconstruction, and installer scenarios without risking corruption or loss of existing user data, Reflow must be tested with an **isolated user profile**.

### 6.1 Electron Custom User-Data Directory
Inspection of `src/main/database/db.ts` reveals:
```typescript
const userDataPath = app?.getPath ? app.getPath('userData') : path.join(process.env.APPDATA || '', 'resumecue');
```
When Electron is launched with the standard Chromium CLI switch:
```powershell
--user-data-dir="C:\Users\Admin\AppData\Roaming\resumecue-test-m9"
```
Electron routes all `app.getPath('userData')` requests, the SQLite database (`resumecue.db`), and `attachments/` to `resumecue-test-m9`.

### 6.2 The Named Pipe Limitation
`src/main/nativeHostBridge.ts` declares:
```typescript
const PIPE_NAME = '\\\\.\\pipe\\resumecue-native-messaging';
```
Because the named pipe name is hardcoded globally on the machine:
- An isolated test profile **cannot run concurrently** with the production instance.
- Running a second instance while the first is active will trigger `EADDRINUSE` or drop browser companion events.
- **Isolation Requirement:** The production Reflow instance must be closed before launching any test profile instance.

---

## 7. Current Source Build and Packaged Artifact Timestamps

A comparative audit of build outputs vs. source code changes revealed significant discrepancies:

| Target | Path | Last Modified | Status |
|---|---|---|---|
| **Main Process Bundle** | `resumecue/out/main/index.js` | 2026-11-14 16:36:14 | 🟢 Fresh (compiled today) |
| **Preload Bundle** | `resumecue/out/preload/index.js` | 2026-11-14 16:36:14 | 🟢 Fresh (compiled today) |
| **Renderer HTML** | `resumecue/out/renderer/index.html` | 2026-11-11 22:21:28 | ⚠️ Older than M9 remediation |
| **Renderer JS** | `resumecue/out/renderer/assets/index-BvezIHiW.js` | 2026-11-11 22:21:28 | ⚠️ Does NOT include duration formatting / error fixes from today |
| **Packaged Setup Installer** | `resumecue/dist/resumecue-1.0.0-setup.exe` | 2026-11-10 19:18:43 | ❌ **STALE (Milestone 8)** |
| **Packaged Unpacked Binary**| `resumecue/dist/win-unpacked/resumecue.exe` | 2026-11-10 19:06:45 | ❌ **STALE (Milestone 8)** |

> [!CRITICAL]
> The binaries in `resumecue/dist/` are 4 days old and predate Milestone 9 entirely. **Do not run or validate `dist/resumecue-1.0.0-setup.exe` in its current state.** Testing it would validate obsolete Milestone 8 code. A fresh build (`npm run build:win`) must be performed before running installer validation.

---

## 8. Environmental Blockers & Risks

Before proceeding with manual validation, the following blockers must be addressed:

1. **Active Process Lock (Blocker 1):**
   - Electron (PID 10348) and Native Host (PID 1804) are running.
   - Any launch of Reflow (test or production) will encounter SQLite lock errors or Named Pipe collisions.
2. **Stale Packaged Artifacts (Blocker 2):**
   - `dist/` contains Milestone 8 binaries from Nov 10, 2026.
   - Installer and portable exe tests cannot proceed until rebuilt.
3. **Outdated Renderer Build (Blocker 3):**
   - `out/renderer` was last compiled on Nov 11, 2026.
   - The UI remediation for duration formatting (`formatDuration`) and ActivityView loading/error states implemented on Nov 14 is present in `src/`, but not yet bundled into `out/renderer/`.
4. **Active Database Already at Version 5 (Blocker 4):**
   - `resumecue.db` is already at `user_version = 5`.
   - Migration 4 -> 5 verification cannot be tested against this database directly. A v4 test fixture database must be used in an isolated profile to test the automatic migration on first launch.

---

## 9. Exact Recommended Next Steps

Follow this exact sequence to safely transition from the preparation phase into manual validation:

### Step 1: Clean Application Shutdown
- Close the running Reflow application via its user interface (or system tray).
- Confirm that PIDs 10348, 8668, 13552, and 1804 have terminated. If the processes remain hung, terminate them cleanly.

### Step 2: Create Baseline Offline Backup
- With Reflow closed and WAL checkpointed, execute:
  ```powershell
  New-Item -ItemType Directory -Force -Path "C:\Users\Admin\Desktop\ResumeCue\backups\pre_m9_validation_snapshot"
  Copy-Item -Path "C:\Users\Admin\AppData\Roaming\resumecue\*" -Destination "C:\Users\Admin\Desktop\ResumeCue\backups\pre_m9_validation_snapshot" -Recurse
  ```
- This guarantees zero risk of data loss.

### Step 3: Rebuild Application Bundles
- In `C:\Users\Admin\Desktop\ResumeCue\resumecue`:
  ```powershell
  npm run build
  ```
  This will compile fresh bundles in `out/main`, `out/preload`, and `out/renderer` containing all M9 context recovery logic and remediation fixes.

### Step 4: Rebuild Windows Packaged Installer
- In `C:\Users\Admin\Desktop\ResumeCue\resumecue`:
  ```powershell
  npm run build:win
  ```
  This updates `dist/resumecue-1.0.0-setup.exe` and `dist/win-unpacked/` to the current M9 codebase.

### Step 5: Execute Manual Validation in Isolated Test Profile
- Launch Reflow targeting a fresh, isolated test directory:
  ```powershell
  & "C:\Users\Admin\Desktop\ResumeCue\resumecue\node_modules\electron\dist\electron.exe" . --user-data-dir="C:\Users\Admin\AppData\Roaming\resumecue-test-m9"
  ```
- Validate:
  1. **New Boot:** Clean profile initialization, table creation, default settings.
  2. **Migration:** Copy a v4 database into `resumecue-test-m9/resumecue.db`, launch, and verify automatic migration to v5 with `.bak` generation.
  3. **Context Recovery Banner:** Leave idle for >5 minutes (or simulate idle via debug IPC), return, and verify the Context Recovery Banner appears with accurate application name, tab count, duration, and checkpoints.
  4. **Activity View:** Verify duration formatting ("2m 30s", "1h 15m" instead of raw seconds), tab switching, and work session expansion.
  5. **Restore & Preservation:** Verify that existing attachments and records are displayed accurately without data loss.

---
*Report prepared in compliance with all Reflow Milestone 9 validation guidelines and safety invariants.*

