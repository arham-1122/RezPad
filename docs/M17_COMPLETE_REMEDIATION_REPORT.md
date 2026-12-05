# RezPad M17 — Complete Backup/Restore Hardening, Security Remediation & Release Readiness Report

**Date:** 2026-11-30  
**Target Product:** RezPad v1.0.0 (`ResumeCue` repository)  
**Repository:** `https://github.com/arham-1122/RezPad` (`main` @ `1e1e2559efdc3abb0860045c8ce2186eab260849`)  
**Release Readiness Verdict:** **`CONDITIONAL`** (Automated security/reliability engineering gates **PASS**; external Authenticode signing certificate and interactive Windows desktop acceptance remain **BLOCKED / UNVERIFIED**)

---

## 1. Executive Summary

Milestone M17 implemented and verified all actionable remediations identified in the M16 Read-Only Backup Restore Safety & Public Repository Security Audit without committing, pushing, or rewriting Git history, and without touching live `%APPDATA%\ResumeCue\` data, `%USERPROFILE%\Desktop\rezpad-backup-2026-11-29.rcbackup`, or the frozen M13 release candidate (`resumecue/dist/RezPad-1.0.0-setup.exe`).

Key completed work:
- **Transactional Backup & Restore Engine (`backupService.ts` + `backupJournal.ts` + `index.ts`):** Replaced non-atomic live-database overwriting and per-attachment skip loops with a staged, journaled transaction (`prepared -> orig_att_moved -> db_swapped -> att_swapped -> committed`, plus `rolling_back`) featuring WAL checkpoint validation, SHA-256 verified pre-restore snapshots, staged SQLite `integrity_check`/`foreign_key_check`/table/attachment cross-checks, coordinated `attachments/` + `resumecue.db` swaps, dual rollback on failure, and automatic startup crash recovery.
- **Archive & Path Hardening:** Added streaming decompression byte-limit enforcement (`decompressGzipWithinLimits`), process-wide single-flight operation locking (`activeBackupOperation`), strict archive path canonicalization (rejecting drive letters, UNC paths, ADS `:`, reserved Windows names, `..`, backslashes, duplicates, and symlinks/junctions), total attachment size budgeting (`MAX_TOTAL_ATTACHMENTS_BYTES`), and structured `BackupOperationError` diagnostics.
- **Windows Named Pipe Access Isolation (`windowsPipeSecurity.ts` + `nativeHostBridge.ts`):** Enforced Protected DACL (`D:P(A;;FA;;;SY)(A;;FA;;;UserSID)`) via Win32 `SetSecurityInfo` (`RezPadPipeSecurity_v1.dll`), stripping default `Everyone` (`WD`) and `ANONYMOUS LOGON` (`AN`) permissions while keeping same-user Native Messaging connections functional.
- **Public Repository & Packaging Hygiene:** Replaced the hardcoded developer path in `resumecue/native-host/com.resumecue.native_host.json` with `"path": "resumecue-host.exe"`, updated `extensions/scripts/install-host.ps1` to generate UTF-8 no-BOM manifests in `%LOCALAPPDATA%\RezPad\NativeMessaging\com.resumecue.native_host.json`, and sanitized workstation names, local user profile paths, personal emails, and the deleted QA account SID across 24 `docs/*.md` files.

---

## 2. Pre-Edit Baseline & Safety Preservation Evidence

Before editing any file, a timestamped repository zip backup was created and live artifacts were verified:

- **Pre-Edit Backup Archive:** `%USERPROFILE%\Desktop\RezPad-M17-PreEdit-Backup-2026-11-30_170540.zip` (`1,843,515` bytes, `439` entries).
- **Frozen M13 Release Candidate (`resumecue/dist/RezPad-1.0.0-setup.exe`):**
  - Preserved untouched (`LastWriteTimeUtc`: `2026-11-28T15:21:26.7707192Z`, `130,571,708` bytes).
  - Post-edit SHA-256 verified: `58c0db9095e23cb93733bb884179b1e6cea57f4bbb3fdf244b6ca63c744186f0` (`MATCH=True`).
- **M15 User Backup (`%USERPROFILE%\Desktop\rezpad-backup-2026-11-29.rcbackup`):**
  - Preserved untouched (`819,752` bytes).
  - Post-edit SHA-256 verified: `CF2BF231EE9F2C4207FC27A4D4A482F12875252FAD431E9F71047456CF6733B7` (`MATCH=True`).
- **Live User Profile (`%APPDATA%\ResumeCue\`):**
  - Audited via read-only filesystem metadata only (`Get-ChildItem`, zero SQLite opens or writes).
  - `resumecue.db` (`393,216` bytes, `LastWriteUtc=2026-11-29T16:40:24.1632152Z`) and `resumecue.db-wal` (`2,278,392` bytes, `LastWriteUtc=2026-11-29T17:16:46.3178205Z`) remained completely untouched throughout M17.

---

## 3. Transactional Backup & Restore Remediation (`backupService.ts`, `backupJournal.ts`, `index.ts`)

### 3.1 Coordinated Transaction & Journal Protocol
- Implemented in `resumecue/src/main/services/backupJournal.ts` and `resumecue/src/main/services/backupService.ts`:
  - **Journal States (`RestoreJournalStage`):** `prepared` -> `orig_att_moved` -> `db_swapped` -> `att_swapped` -> `committed`, plus `rolling_back`.
  - **Durable Persistence (`writeFileSyncDurable` & `writeRestoreJournalDurable`):** Writes JSON via temp file + `fsyncSync` + `renameSync` before every destructive transition.
  - **Staging Before Live Mutation:**
    1. Streams `.rcbackup` through `decompressGzipWithinLimits` enforcing `MAX_BACKUP_COMPRESSED_BYTES` (`500 MB`) and `MAX_BACKUP_UNCOMPRESSED_BYTES` (`1 GB` default, configurable for testing via `maxUncompressedBytes`) before parsing JSON.
    2. Validates modern `RezPad` (schema v5) `dbSha256` and attachment `sha256` checksums, plus SQLite header (`SQLite format 3`), before prompting user confirmation.
    3. Stages and hashes all attachments into `.restore_tx/<txId>/staged_attachments`, enforcing `MAX_ATTACHMENT_COUNT` (`25,000`), `MAX_SINGLE_ATTACHMENT_BYTES` (`50 MB`), and `MAX_TOTAL_ATTACHMENTS_BYTES` (`800 MB`).
    4. Writes `staged.db` and verifies `PRAGMA integrity_check` (`ok`), `PRAGMA foreign_key_check` (zero violations), supported schema `user_version` (`1..5`, running `runMigrations` inside staging for v1–v4), presence of all 5 core tables (`checkpoints`, `activity_sessions`, `attachments`, `interruption_periods`, `user_preferences`), 1:1 DB-to-staged attachment existence & byte-length parity, and `wal_checkpoint(TRUNCATE)` (`busy === 0`).
  - **WAL Checkpoint & Live Snapshot Safety:**
    - Runs `wal_checkpoint(TRUNCATE)` on the live DB and aborts (`WAL_CHECKPOINT_FAILED`) if `busy !== 0` or if `<db>-wal` remains non-empty after closing `DatabaseManager` / connection handles.
    - Creates `orig.db` snapshot and verifies SHA-256 parity against live `resumecue.db` + `verifySqliteIntegrity(orig.db)` (`SNAPSHOT_VERIFICATION_FAILED` on mismatch) before writing `prepared` journal.
  - **Coordinated Swap, Post-Swap Verification & Dual Rollback:**
    - Uses `retryWindowsFileOp` (handling transient `EBUSY`/`EPERM`/`EACCES` Windows Defender/Explorer scan locks) when swapping `attachments/` -> `orig_attachments`, `staged.db` -> `dbPath`, and `staged_attachments` -> `attachments/`.
    - Re-verifies post-swap live DB `integrity_check`, `foreign_key_check`, and every DB-referenced & staged attachment hash on disk BEFORE writing `committed`.
    - Any pre-commit failure executes `executeJournalRollback(journal)`, restoring both `attachments/` and `orig.db` via verified temp-write + `renameSync` while preserving recovery artifacts if rollback itself fails (`ROLLBACK_FAILED`, `partialRecovery: true`).
    - Post-commit finalization (after `committed` is durably persisted) runs non-fatally outside the rollback `catch` block so transient post-commit cleanup failures never roll back a committed restore and are cleanly swept on restart.

### 3.2 Startup Crash Recovery (`index.ts`)
- `recoverInterruptedRestore(resolveUserDataDir())` runs in `resumecue/src/main/index.ts` **before** `getDatabaseManager().initialize()` and `attachmentService.cleanupOrphanedAttachments()`.
- Handles interrupted journals across all stages:
  - `prepared` / `orig_att_moved` / `db_swapped` / `att_swapped` / `rolling_back`: recovers or rolls back original DB & attachments cleanly.
  - `committed`: preserves committed restore, creates `.pre-restore-bak` if missing, and cleans journal/staging artifacts (`finalized_committed`).
  - Unrecoverable failure (`recovered === false`): displays `dialog.showErrorBox` and exits cleanly via `app.quit()` without deleting `.restore_journal.json` or snapshot directories.

### 3.3 Path Traversal, Symlink, Concurrency & UI Error Clarity
- **`validateArchiveRelativePath` & `assertNoSymlinkEscape`:** Rejects null bytes, drive prefixes (`C:...`), UNC prefixes (`\\`), alternate data streams (`:`), backslashes (`\`), leading `/`, non-allowlisted characters, `.` / `..`, trailing spaces/dots, reserved Windows device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`), duplicate archive paths, and symlinks/junctions (`lstatSync().isSymbolicLink()` + `realpathSync()` escape checks).
- **Single-Flight Concurrency Lock:** `activeBackupOperation` (`'export' | 'import' | null`) prevents simultaneous exports/restores (`OPERATION_IN_PROGRESS`).
- **Types & Settings UI (`shared/types.ts`, `SettingsView.tsx`):** Added `errorCode`, `rolledBack`, and `partialRecovery` fields to backup results and updated `SettingsView.tsx` copy so users clearly understand backup restores **replace** existing local checkpoints, activity history, and attachments with transactional rollback protection.

---

## 4. Windows Named Pipe User-SID DACL Isolation (`windowsPipeSecurity.ts`, `nativeHostBridge.ts`)

- Created `resumecue/src/main/services/windowsPipeSecurity.ts` exporting `hardenWindowsNamedPipeDacl` and `inspectWindowsNamedPipeDacl`.
- On `win32` named pipes matching `^\\\\\.\\pipe\\[a-zA-Z0-9._-]+$`, calls `SetSecurityInfo` (`PROTECTED_DACL_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION`, `0x80000004`) via a TEMP-cached compiled .NET assembly (`RezPadPipeSecurity_v1.dll`) granting access strictly to `WindowsIdentity.GetCurrent().User` (`currentUser`) and `LocalSystemSid` (`NT AUTHORITY\SYSTEM`).
- Eliminates default Node.js named pipe `Everyone` (`WD`) and `ANONYMOUS LOGON` (`AN`) DACL ACEs (`D:P`, verified non-`;;;WD` / non-`;;;AN`), integrated directly into `NativeHostBridge.start()` in `resumecue/src/main/services/nativeHostBridge.ts`.

---

## 5. Native Host Manifest Portability & Public Repo Sanitization

- **`resumecue/native-host/com.resumecue.native_host.json`:** Reset tracked template `"path"` from an absolute developer machine path to `"resumecue-host.exe"`.
- **`extensions/scripts/install-host.ps1`:** Updated to write the machine-specific manifest outside the tracked Git tree (`%LOCALAPPDATA%\RezPad\NativeMessaging\com.resumecue.native_host.json`, overridable via `-ManifestOutputPath` and `-RegistryPath` for isolated tests) strictly as UTF-8 without BOM while leaving Git status clean on usage.
- **`docs/*.md` Sanitization (24 files) & `docs/RELEASE_GUIDE.md`:** Removed developer username paths, workstation identifier, personal author email occurrences in docs, and the deleted QA account SID across milestone reports, and documented transactional backup/restore guarantees, known limitations, and Authenticode signing setup in `docs/RELEASE_GUIDE.md`.

---

## 6. Verification & Test Execution Results

All checks below were executed cleanly **after the final code and test edits**:

| Check | Command | Exit Code | Observed Result |
| --- | --- | --- | --- |
| TypeScript Check | `npm run typecheck` | `0` | Node & Web (`tsc --noEmit`) passed with 0 errors |
| ESLint Full | `npm run lint` (`eslint --cache .`) | `0` | `817 problems (0 errors, 817 warnings)` (pre-existing Prettier style warnings only) |
| ESLint Quiet | `npx eslint . --quiet` | `0` | `0` errors |
| Full Test Suite | `npx vitest run` | `0` | **`24 passed (24)` files, `310 passed (310)` tests** (`294.86s`), including `m17BackupHardening.test.ts` (`14 passed`) & `hostProcess.test.ts` (`9 passed`) |
| Production Build | `npm run build` (`electron-vite build`) | `0` | `out/main/index.js` (`270.55 kB`), `out/preload/index.js` (`12.50 kB`), renderer bundle built cleanly |
| Isolated NSIS Package | `npx electron-builder --win --config.directories.output="%TEMP%\rezpad-m17-dist-2008"` | `0` | Produced `RezPad-1.0.0-setup.exe` (`381,995,321` B), `resumecue.exe` (`246,380,544` B), `resumecue-host.exe` (`8,704` B), portable `com.resumecue.native_host.json` (`304` B); temp output deleted afterward (`ISO_DIST_REMOVED=True`) |
| Authenticode Gate | `scripts/prepare-release.ps1 -RequireSigned` (isolated copy) | `1` (expected block) | `SIGNING_ENV_CONFIGURED=False`, `RELEASE_SIGNING_STATUS=UNSIGNED`, correctly blocked release when `-RequireSigned` is set |
| Offline Dependency Audit | `npm audit --offline` | `0` | `found 0 vulnerabilities` offline; live CVE database check `UNVERIFIED` offline (`boolean`, `eslint@9.39.5`, `glob@7.2.3`, `inflight`, `rimraf@2.6.3` deprecated notes in lockfile) |
| Privacy & History Scan | PowerShell scan + `git grep` across 6 commits (`COMMIT_COUNT=6`) | `0` | `PRIVACY_SCAN_HITS=0` (`docs/`, `extensions/`, `resumecue/src/`, `native-host/`, `scripts/`, root docs/config), `TEST_PRIVACY_HITS=0` (`resumecue/test/`), `HIST_KEY_HITS=0`, `HIST_TOKEN_MATCH_EXIT=1`, zero `.rcbackup`/`.db`/`.pfx`/`.key` blobs in Git history |
| Compatibility Contracts | `git grep -l --fixed-strings` | `0` | Preserved: `com.resumecue.app` (14), `com.resumecue.native_host` (29), `mckmebgbfmfijinodnhamikhjcmgogdf` (13), `resumecue-media` (22), `resumecue-native-messaging` (21), `window.resumeCue` (25), `deleteAppDataOnUninstall: false` (8) |

### M17 Regression Coverage (`resumecue/test/m17BackupHardening.test.ts` — 14/14 passing)
- **WAL & SQLite Validation:** Busy WAL checkpoint abort without live mutation; committed WAL transactions preserved across failed restore rollback; transient Windows `EBUSY` retry during swap; rejection of corrupt SQLite, wrong schema versions, and `foreign_key_check` failures.
- **Attachments & Unsafe Paths:** Coordinated DB + attachment rollback on simulated `ENOSPC`; rejection of bad SHA-256 hashes, missing DB-referenced files, duplicate paths, null bytes, drive/UNC/ADS paths, backslashes, `..`, reserved Windows device names (`CON`, `NUL`, etc.), and symlink/junction `attachments` root.
- **Crash Recovery & Startup Finalization:** Stage-by-stage termination recovery across pre-commit and post-commit stages (`prepared`, `orig_att_moved`, `db_swapped`, `att_swapped`, `committed`, `during_finalization`, `during_journal_cleanup`, `during_rollback`); raw interrupted journal recovery (`finalized_committed` vs `rolled_back`); fatal rollback preservation of `.restore_journal.json`.
- **Resource Limits, Locking & Pipe ACLs:** Streaming decompression bomb rejection (`DECOMPRESSED_TOO_LARGE`); total attachments cap (`ATTACHMENT_TOTAL_SIZE_EXCEEDED`); single-flight operation lock (`OPERATION_IN_PROGRESS`); monitoring OFF preservation across failed restore; 20-attachment export/restore latency benchmark (<10s budget each); Windows Named Pipe SDDL verification (`D:P` present, `;;;WD` and `;;;AN` absent) with live same-user client connection.

---

## 7. Changed Files Summary (Uncommitted for Review)

- **New Source & Tests (`??`):**
  - `resumecue/src/main/services/backupJournal.ts`
  - `resumecue/src/main/services/windowsPipeSecurity.ts`
  - `resumecue/test/m17BackupHardening.test.ts`
  - `docs/M17_COMPLETE_REMEDIATION_REPORT.md`
- **Modified Source, Packaging, Docs & Tests (`M`):**
  - `resumecue/src/main/services/backupService.ts`
  - `resumecue/src/main/services/nativeHostBridge.ts`
  - `resumecue/src/main/index.ts`
  - `resumecue/src/shared/types.ts`
  - `resumecue/src/renderer/src/components/SettingsView.tsx`
  - `resumecue/native-host/com.resumecue.native_host.json`
  - `extensions/scripts/install-host.ps1`
  - `resumecue/test/hostProcess.test.ts`, `resumecue/test/productionQa.test.ts`, `resumecue/test/milestone6Security.test.ts`, `resumecue/test/milestone9Recovery.test.ts`, `resumecue/test/m10HardeningAndSecurity.test.ts`
  - `docs/RELEASE_GUIDE.md` and 23 historical milestone/audit markdown docs sanitized in `docs/`

---

## 8. Remaining External Release Gates (`CONDITIONAL` Status)

1. **CODE SIGNING: BLOCKED — EXTERNAL CERTIFICATE REQUIRED:** `CSC_LINK` / `WIN_CSC_LINK` certificate is absent in this environment; all `.exe` and setup artifacts remain `NotSigned`, and `prepare-release.ps1 -RequireSigned` properly blocks release promotion.
2. **Interactive Windows Desktop & VM Acceptance (`UNVERIFIED` in headless CI):** Live NSIS GUI wizard install/upgrade/uninstall, live Chrome Native Messaging extension round-trip on the signed/fresh build, real power-loss crash recovery on physical hardware/VM, and SmartScreen verification remain to be executed before broad public distribution.
3. **Git Commit/Push (`HELD BY POLICY`):** Per M17 instructions, all edits are held uncommitted in the working tree for user inspection before committing or pushing to `https://github.com/arham-1122/RezPad`.
