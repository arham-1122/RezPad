# Milestone 9 — Stage C1: Isolated Test Environment Preparation Report

**Date**: 2026-11-14  
**Project**: `C:\Users\Admin\Desktop\ResumeCue\resumecue`  
**Target Profile**: `C:\Users\Admin\AppData\Roaming\resumecue-test-m9-20261114`  
**Source Baseline Snapshot**: `C:\Users\Admin\Desktop\ResumeCue\backups\pre_m9_validation_snapshot_20261114_173000`  
**Production Profile (Untouched)**: `C:\Users\Admin\AppData\Roaming\resumecue`

---

## 1. Test Profile Path and File Count

- **Test Profile Path**: `C:\Users\Admin\AppData\Roaming\resumecue-test-m9-20261114`
- **Total Files**: 466 files across 12 subdirectories
- **Total Size**: ~8.7 MB
- **Source Snapshot**: Copied from `C:\Users\Admin\Desktop\ResumeCue\backups\pre_m9_validation_snapshot_20261114_173000`
- **Target Freshness**: Created as a brand-new directory; verified non-existent prior to copying.

---

## 2. SHA-256 Comparison Results

All files copied from the baseline snapshot into the isolated test profile were hashed using SHA-256 and compared against source hashes:

- **Total Source Files Hashed**: 466
- **Total Copied Files Hashed**: 466
- **Bit-for-Bit Hash Matches**: 466 (100%)
- **Mismatches**: 0
- **Missing / Skipped Files**: 0
- **Integrity Status**: **PERFECT MATCH**

---

## 3. Test Database Integrity and Schema Version

The test database `C:\Users\Admin\AppData\Roaming\resumecue-test-m9-20261114\resumecue.db` was inspected:

- **Size**: 299,008 bytes
- **`PRAGMA integrity_check`**: `ok`
- **`PRAGMA user_version`**: `5` (Schema Version 5 active; Migration 5 applied)
- **WAL / SHM Status**: Cleanly checkpointed. No stale transaction journals.
- **Key Tables Present**: `work_sessions`, `interruption_periods`, `activities`, `activity_exclusions`, `checkpoints`, `attachments`, `schema_migrations`.

---

## 4. Attachment Verification

Queried the `attachments` table in `resumecue-test-m9-20261114\resumecue.db` and verified the physical presence and size of every file under `C:\Users\Admin\AppData\Roaming\resumecue-test-m9-20261114\attachments\`:

| ID | File Path | Type | DB Recorded Size | Disk Verified Size | Integrity |
|---|---|---|---|---|---|
| `15334c9c-097a-4299-a068-d748f217ee16` | `audio/1762955562854-15334c9c-097a-4299-a068-d748f217ee16.webm` | audio/webm | 48,460 bytes | 48,460 bytes | PASS |
| `36ff3966-2bf8-4680-a681-ef1a5fa2e690` | `audio/1762955683267-36ff3966-2bf8-4680-a681-ef1a5fa2e690.webm` | audio/webm | 48,460 bytes | 48,460 bytes | PASS |
| `276e06b9-52e4-436f-bfe1-9659b85c1c0a` | `screenshots/1762955563065-276e06b9-52e4-436f-bfe1-9659b85c1c0a.png` | image/png | 186,078 bytes | 186,078 bytes | PASS |
| `17eb1081-0d29-4581-9b69-8086202cbe3b` | `screenshots/1762955577695-17eb1081-0d29-4581-9b69-8086202cbe3b.png` | image/png | 256,423 bytes | 256,423 bytes | PASS |
| `8fafe1e5-6dd0-4ff6-8c08-a53ecfc42e47` | `screenshots/1762955683477-8fafe1e5-6dd0-4ff6-8c08-a53ecfc42e47.png` | image/png | 186,078 bytes | 186,078 bytes | PASS |

- **Summary**: All 5/5 attachments physically exist and match database records byte-for-byte.

---

## 5. Build Results and Exit Codes

Executed build pipeline from `C:\Users\Admin\Desktop\ResumeCue\resumecue`:

### A. TypeScript & Renderer Build
- **Command**: `npm run build`
- **Output Targets**:
  - `out/main/index.js`
  - `out/preload/index.js`
  - `out/renderer/index.html` (including humanized duration formatting & ActivityView loading/error states)
- **Exit Code**: `0` (Success)

### B. Windows Packaging Build
- **Command**: `npm run build:win`
- **Output Targets**:
  - `dist/win-unpacked/resumecue.exe` (unpacked standalone executable)
  - `dist/resumecue-1.0.0-setup.exe` (NSIS installer: 130,538,346 bytes)
- **Exit Code**: `0` (Success)
- **Installer Execution**: **NONE**. The installer was not executed or installed.

---

## 6. Exact Prepared Launch Command & Startup Sequence

### A. Environment Constraint Discovery
During inspection, it was discovered that the parent development environment defines:
```powershell
ELECTRON_RUN_AS_NODE = 1
```
When `ELECTRON_RUN_AS_NODE=1` is present in the environment block, Electron behaves as a pure Node.js CLI, does not initialize Electron GUI APIs (`electron.app` is undefined), and ignores Chromium command-line flags like `--user-data-dir`.

### B. Exact Prepared Launch Commands

#### Option 1: Direct Electron Executable (Zero-source change development runner)
```powershell
# Remove ELECTRON_RUN_AS_NODE before launching
$env:ELECTRON_RUN_AS_NODE = $null

# Launch direct Electron executable with isolated test profile
& "C:\Users\Admin\Desktop\ResumeCue\resumecue\node_modules\electron\dist\electron.exe" "C:\Users\Admin\Desktop\ResumeCue\resumecue" --user-data-dir="C:\Users\Admin\AppData\Roaming\resumecue-test-m9-20261114"
```

#### Option 2: Clean Subprocess Launch via ProcessStartInfo (Safe programmatic launch)
```powershell
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = "C:\Users\Admin\Desktop\ResumeCue\resumecue\node_modules\electron\dist\electron.exe"
$psi.Arguments = "C:\Users\Admin\Desktop\ResumeCue\resumecue --user-data-dir=`"C:\Users\Admin\AppData\Roaming\resumecue-test-m9-20261114`""
$psi.WorkingDirectory = "C:\Users\Admin\Desktop\ResumeCue\resumecue"
$psi.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE")
$proc = [System.Diagnostics.Process]::Start($psi)
```

#### Option 3: Packaged Unpacked Binary Launch
```powershell
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = "C:\Users\Admin\Desktop\ResumeCue\resumecue\dist\win-unpacked\resumecue.exe"
$psi.Arguments = "--user-data-dir=`"C:\Users\Admin\AppData\Roaming\resumecue-test-m9-20261114`""
$psi.WorkingDirectory = "C:\Users\Admin\Desktop\ResumeCue\resumecue\dist\win-unpacked"
$psi.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE")
$proc = [System.Diagnostics.Process]::Start($psi)
```

### C. Application Startup Sequence Audit
- In Chromium/Electron, `PreSandboxStartup` parses `--user-data-dir` and calls `base::PathService::OverrideAndCreateIfNeeded(chrome::DIR_USER_DATA, user_data_dir, false, true)`.
- Electron's `app.getPath('userData')` maps directly to `chrome::DIR_USER_DATA`.
- In `src/main/index.ts`, `app.whenReady()` triggers `initDatabase()`.
- Therefore, `userData` is redirected to `resumecue-test-m9-20261114` **before** `app.whenReady()` and before any database or attachment access occurs. Database initialization cannot occur prior to path resolution.

---

## 7. Confirmation that Production Profile Remains Untouched

- **Production Directory**: `C:\Users\Admin\AppData\Roaming\resumecue`
- **Database File**: `resumecue.db`
  - Size: `299,008` bytes (unchanged)
  - Last Modified: `11/14/2026 5:07:03 PM` (exact timestamp from Stage A graceful quit)
- **WAL / SHM**: `resumecue.db-wal` and `resumecue.db-shm` do **not** exist.
- **Attachments**: Intact and untouched.
- **File Count**: 464 files (identical to baseline inspection).
- **Status**: **100% UNTOUCHED AND PRISTINE**.

---

## 8. Warnings and Environmental Notes

1. **`ELECTRON_RUN_AS_NODE` Warning**:
   Any launch command executed in this PowerShell session must explicitly clear `$env:ELECTRON_RUN_AS_NODE = $null`, or use `ProcessStartInfo.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE")`. Failing to do so causes Electron to exit with `TypeError: Cannot read properties of undefined (reading 'isPackaged')`.
2. **Machine-Level OS Resources**:
   - `\\.\pipe\resumecue-native-messaging`: Currently free. When the test instance launches, it will open this pipe. Production Reflow is closed, so there will be no pipe collision.
   - `resumecue-host.exe`: Stateless native host relay. If invoked by Chrome during testing, it will communicate with the active test instance via the pipe.
3. **Running Processes**:
   - Currently, 0 Reflow, Electron, or Native Host processes are running.

---

## Stage C1 Conclusion & Status: READY FOR APPROVAL

Environment preparation is complete. All safety restrictions were observed. Reflow has **not** been launched. Awaiting user approval before proceeding to launch the test instance.

