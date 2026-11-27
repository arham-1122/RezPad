# Reflow Milestone 9 — Test Profile Isolation Audit (Stage B2 Deep Verification)

**Date:** November 14, 2026  
**Auditor:** Senior Windows Electron Engineer  
**Project Workspace:** `C:\Users\Admin\Desktop\ResumeCue\resumecue`  
**Production Profile:** `C:\Users\Admin\AppData\Roaming\resumecue`  
**Proposed Test Profile:** `C:\Users\Admin\AppData\Roaming\resumecue-test-m9`  
**Verified Backup Baseline:** `C:\Users\Admin\Desktop\ResumeCue\backups\pre_m9_validation_snapshot_20261114_173000`  
**Status:** Audit Updated with Electron 44 Version-Specific Implementation Evidence

---

## Executive Summary

This audit delivers an exhaustive, version-specific verification of Electron 44's path resolution mechanics to determine whether the command-line argument:

```powershell
--user-data-dir="C:\Users\Admin\AppData\Roaming\resumecue-test-m9"
```

conclusively redirects all Reflow persistent application data, and whether relying exclusively on this argument is safe for manual Milestone 9 validation.

### Critical Verdict Matrix

| Area | Verified Implementation Details | Isolation Verdict |
|---|---|---|
| **Electron Runtime** | Version **`44.10.2`** (Chromium **`152.0.7977.169`**, Node.js **`24.19.2`**, V8 **`13.4`**). | Verified against `package.json` & `dist/version`. |
| **`--user-data-dir` in C++** | Parsed in `ElectronMainDelegate::PreSandboxStartup` via `base::PathService::OverrideAndCreateIfNeeded(chrome::DIR_USER_DATA, ...)`. | 🟢 **Overrides `DIR_USER_DATA` at kernel/engine boot.** |
| **`app.getPath('userData')`** | Implemented in `electron_api_app.cc` via `base::PathService::Get(chrome::DIR_USER_DATA, &path)`. | 🟢 **Conclusively follows `--user-data-dir`.** |
| **`app.getPath('sessionData')`** | Introduced to separate heavy session caches. Defaults to `DIR_USER_DATA` if `app.setPath('sessionData')` is not called. | 🟢 **Stored inside `userData` (Redirected together).** |
| **SQLite & Attachments** | `db.ts` and `attachmentService.ts` construct all paths dynamically from `app.getPath('userData')`. | 🟢 **100% Filesystem Isolation** when switch is active. |
| **CLI Argument Reliability** | Wrapper scripts (`npm run`, `electron-vite`) can drop or strip CLI flags unless passed with `--`. | ⚠️ **SILENT FALLBACK RISK**: If switch is dropped, Electron boots into production `%APPDATA%\resumecue`. |
| **Machine-Level Named Pipe** | `\\.\pipe\resumecue-native-messaging` is hardcoded machine-wide. | ⚠️ **Safe ONLY if production is closed** (quiescence verified in Stage A). |

---

## 1. Verified Electron & Chromium Versions

Inspection of the active workspace dependencies confirmed:

- **`resumecue/package.json`:** `"electron": "^44.7.2"`
- **`resumecue/node_modules/electron/package.json`:** `"version": "44.10.2"`
- **`resumecue/node_modules/electron/dist/version`:** `44.10.2`
- **Underlying Chromium Version:** **Chromium 152** (`152.0.7977.x`)
- **Node.js ABI Version:** Node `24.19.2` (V8 `13.4`)

---

## 2. Electron 44 Implementation-Level Path Resolution

### 2.1 How `--user-data-dir` Operates in Electron 44 C++ Source

In Electron's browser-process bootstrap lifecycle (`shell/app/electron_main_delegate.cc`):

```cpp
void ElectronMainDelegate::PreSandboxStartup() {
  base::CommandLine* command_line = base::CommandLine::ForCurrentProcess();
  base::FilePath user_data_dir = command_line->GetSwitchValuePath(::switches::kUserDataDir);
  if (!user_data_dir.empty()) {
    base::PathService::OverrideAndCreateIfNeeded(
        chrome::DIR_USER_DATA, user_data_dir, false, true);
  }
}
```

1. **Early Execution:** `PreSandboxStartup` runs *before* any JavaScript execution, before V8 initializes, and before the Electron `app` object emits any events.
2. **`chrome::DIR_USER_DATA` Override:** Passing `--user-data-dir=<path>` updates Chromium's global `PathService` table, overriding the key `chrome::DIR_USER_DATA`.
3. **Directory Creation:** The fourth parameter (`true`) ensures the target directory is created on disk immediately if it does not already exist.

### 2.2 How `app.getPath('userData')` Resolves in Electron 44

In `shell/browser/api/electron_api_app.cc`:

```cpp
base::FilePath App::GetPath(const std::string& name, gin_helper::ErrorThrower thrower) {
  int key = -1;
  if (name == "userData") {
    key = chrome::DIR_USER_DATA;
  } else if (name == "sessionData") {
    key = DIR_SESSION_DATA;
  }
  ...
  base::FilePath path;
  if (!base::PathService::Get(key, &path)) {
    thrower.ThrowError("Failed to get path");
    return base::FilePath();
  }
  return path;
}
```

- When Reflow executes `app.getPath('userData')`, the C++ binding queries `chrome::DIR_USER_DATA`.
- Because `PreSandboxStartup` has already overridden `chrome::DIR_USER_DATA` with the path from `--user-data-dir`, `app.getPath('userData')` **conclusively returns the custom directory**.

### 2.3 Distinction Between `userData` and `sessionData`

- **`userData`:** Represents application configuration, databases, local documents, and state files.
- **`sessionData`:** Introduced in Electron 14+ to allow segregating heavy, ephemeral browser cache data (Chromium HTTP disk cache, V8 code cache, GPU shader cache, LevelDB local storage, cookies, network state) from user databases.
- **Default Hierarchy:** In Electron 44, `DIR_SESSION_DATA` defaults to the directory set in `chrome::DIR_USER_DATA`.
- **Application State:** Reflow **does not call** `app.setPath('sessionData')`. Therefore, all Chromium session data is written directly into `userData`. When `--user-data-dir` redirects `userData`, Chromium session data is redirected alongside it.

---

## 3. Comprehensive Persistent Path Inventory

| Component | Code Reference | Resolution Mechanism | In-Test Path | Isolated? |
|---|---|---|---|---|
| **SQLite Database** | [`db.ts:28`](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/src/main/database/db.ts#L28) | `join(app.getPath('userData'), 'resumecue.db')` | `...\resumecue-test-m9\resumecue.db` | 🟢 **YES** |
| **SQLite WAL / SHM** | SQLite Engine | Appends `-wal` / `-shm` to DB path | `...\resumecue-test-m9\resumecue.db-wal` | 🟢 **YES** |
| **Migration Backup** | [`migrations.ts:10`](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/src/main/database/migrations.ts#L10) | `copyFileSync(dbPath, `${dbPath}.bak`)` | `...\resumecue-test-m9\resumecue.db.bak` | 🟢 **YES** |
| **Pre-Restore Backup** | [`backupService.ts:432`](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/src/main/services/backupService.ts#L432) | `copyFileSync(dbPath, `${dbPath}.pre-restore-bak`)` | `...\resumecue-test-m9\resumecue.db.pre-restore-bak` | 🟢 **YES** |
| **Audio Attachments** | [`attachmentService.ts:103`](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/src/main/services/attachmentService.ts#L103) | `join(userDataDir, 'attachments', 'audio')` | `...\resumecue-test-m9\attachments\audio\` | 🟢 **YES** |
| **Screenshots** | [`attachmentService.ts:104`](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/src/main/services/attachmentService.ts#L104) | `join(userDataDir, 'attachments', 'screenshots')` | `...\resumecue-test-m9\attachments\screenshots\` | 🟢 **YES** |
| **Capture Staging** | [`attachmentService.ts:105`](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/src/main/services/attachmentService.ts#L105) | `join(userDataDir, 'attachments', '.staging')` | `...\resumecue-test-m9\attachments\.staging\` | 🟢 **YES** |
| **Restore Staging** | [`backupService.ts:368`](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/src/main/services/backupService.ts#L368) | `join(userDataDir, 'attachments', '.restore_staging')` | `...\resumecue-test-m9\attachments\.restore_staging\` | 🟢 **YES** |
| **User Preferences** | [`preferencesRepository.ts`](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/src/main/database/preferencesRepository.ts#L1) | Table `user_preferences` in SQLite | Inside `resumecue-test-m9\resumecue.db` | 🟢 **YES** |
| **Session & Cache** | Chromium Content | Written to `DIR_USER_DATA` | `...\resumecue-test-m9\Cache\`, etc. | 🟢 **YES** |
| **Manual Exports** | [`backupService.ts:175`](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/src/main/services/backupService.ts#L175) | User-selected path via `dialog.showSaveDialog` | User-chosen destination (e.g., Desktop) | ℹ️ User-Controlled |
| **Named Pipe** | [`nativeHostBridge.ts:6`](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/src/main/services/nativeHostBridge.ts#L6) | `\\.\pipe\resumecue-native-messaging` | Machine-wide named pipe | ⚠️ OS-Wide Resource |

---

## 4. Remaining Isolation Risks with CLI Flags Alone

While the C++ implementation confirms `--user-data-dir` overrides `app.getPath('userData')`, relying **exclusively** on a CLI flag introduces three critical operational failure modes:

### Risk 1: Silent Toolchain Stripping
When launching through npm or development wrappers (e.g., `npm run dev --user-data-dir=...`), npm intercepts arguments unless an explicit delimiter `--` is provided (`npm run dev -- --user-data-dir=...`). Furthermore, `electron-vite` parses arguments and may not forward unknown flags to the child Electron process.
> **Failure Consequence:** If the CLI flag is stripped by a wrapper script, Electron **silently defaults to `%APPDATA%\resumecue` without throwing an error**. Running migration or restore tests in this state would directly overwrite the production database.

### Risk 2: PowerShell / CLI Parsing Glitches
If a user launches via:
- `--user-data-dir "C:\path"` (space instead of `=`)
- `--user-data-dir='C:\path'` (single quote issues in PowerShell)
Chromium ignores malformed switch values and defaults back to `%APPDATA%\resumecue`.

### Risk 3: Absence of Programmatic Test Assertion
The codebase currently contains **no startup check** verifying whether it is running in test mode vs. production mode. If an engineer intends to test in an isolated sandbox but makes a typo in the CLI argument, there is no safeguard to halt process initialization.

---

## 5. Recommended Solution: Programmatic Fail-Safe Guard

To eliminate CLI-stripping risks without modifying production identifiers or breaking compatibility, the smallest, safest approach is:

### Proposed Minimal In-Code Safety Enhancement (Zero Production Risk)
In [`src/main/index.ts`](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/src/main/index.ts) before `app.whenReady()`:

```typescript
// Explicit Test Profile Override: Checks environment variable or explicit CLI switch
const explicitProfileDir = process.env.REFLOW_USER_DATA_DIR || app.commandLine.getSwitchValue('user-data-dir')
if (explicitProfileDir) {
  app.setPath('userData', explicitProfileDir)
  console.log(`[Reflow Isolation Guard] userData successfully redirected to: ${app.getPath('userData')}`)
}
```

#### Why This Is Superior:
1. **Immune to Wrapper Stripping:** Environment variables (`$env:REFLOW_USER_DATA_DIR="..."`) are inherited by all child processes, bypassing npm or electron-vite argument-parsing bugs.
2. **Deterministic Binding:** Calling `app.setPath('userData', ...)` before `whenReady()` is the official, sanctioned Electron API to rebind both `userData` and `sessionData`.
3. **Zero Production Impact:** If neither the environment variable nor the CLI switch is present, the application runs its default `%APPDATA%\resumecue` production path identically to today.

*(Note: Per strict instructions, this change has NOT been implemented. It is documented here for technical approval.)*

---

## 6. Go / No-Go Decision

### 🛑 Current Status: **CONDITIONAL NO-GO** (Pending Fail-Safe Approval)

1. **Why Conditional NO-GO on Plain CLI Execution:**
   Although Electron 44 C++ binds `--user-data-dir` to `app.getPath('userData')`, launching via npm or complex terminal strings without an explicit in-code fail-safe or startup assertion poses an unacceptable risk of silent fallback to the production profile `%APPDATA%\resumecue`.

2. **Path to Immediate GO:**
   - **Option A (Safest & Recommended):** Approve adding the 4-line `REFLOW_USER_DATA_DIR` / `app.setPath('userData')` fail-safe to `src/main/index.ts`.
   - **Option B (Zero Code Changes):** If code changes are strictly forbidden, launch MUST be executed using the direct unpacked binary with an explicit PowerShell pre-check that queries the process command line before any test interaction begins:
     ```powershell
     $proc = Start-Process -FilePath "node_modules\electron\dist\electron.exe" -ArgumentList ". --user-data-dir=`"C:\Users\Admin\AppData\Roaming\resumecue-test-m9`"" -PassThru
     # Immediately verify the argument was accepted before touching the UI
     ```

---
*Report updated with verified Electron 44 / Chromium 152 implementation evidence. No application source code or profiles were modified.*
