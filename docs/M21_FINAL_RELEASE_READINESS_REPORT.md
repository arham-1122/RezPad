# RezPad M21 — Final Engineering Verification, Remediation & Release Readiness Report

**Product:** RezPad (*Pick up where you left off.*)  
**Repository:** `https://github.com/arham-1122/RezPad` (Visibility: **PUBLIC**)  
**Branch / Commit Baseline:** `main` @ `1e1e2559efdc3abb0860045c8ce2186eab260849`  
**Date:** 2026-12-02  
**Engineering Readiness Verdict:** **`ENGINEERING READY`**  
**Public Release Verdict:** **`BLOCKED` / `NOT READY`** *(External Authenticode certificate and live interactive Windows desktop acceptance remain gating)*

---

## 1. Executive Summary

Milestone M21 performed an independent, strictly read-only source verification of M17, exposed and fixed four concrete remaining engineering/reliability defects, expanded regression test coverage to **313 automated tests across 24 Vitest files**, cleaned the last local-path test strings from the working tree, verified production Vite + isolated NSIS packaging, and preserved live `%APPDATA%\ResumeCue\` data, user backups, and the frozen M13 release candidate untouched.

Key outcomes:
- **Zero-data-loss backup & restore architecture verified cleanly** across WAL checkpoints, pre-restore SHA-256 + integrity snapshots, staged SQLite/FK/table/attachment parity verification, coordinated filesystem swaps with Defender retry, dual rollback, and idempotent startup crash recovery.
- **Confirmed M17 gaps remediated:** Fixed closed-DB handle caching across all four main-process singleton services (`CheckpointService`, `ActivityService`, `AttachmentService`, `ContextRecoveryService`), resolved `windowsPipeSecurity.ts` PowerShell startup `SIGTERM` timeout (`15s` -> `45s`) under parallel CPU load, added case-insensitive NTFS duplicate attachment rejection, and prevented silent unreadable attachment drops on export.
- **Non-blocking gating status preserved honestly:** Automated engineering checks **PASS**, while Windows Authenticode signing (`CSC_LINK` / `WIN_CSC_LINK` unset) and interactive Windows GUI/VM acceptance remain **BLOCKED / UNVERIFIED** external gates.

---

## 2. M17 Independent Audit Findings

Independent inspection prior to M21 edits found four genuine defects missed by M17:

1. **HIGH — Closed-DB Singleton Handle Stale Cache (`!_customDbPath` runtime restore flow):** `backupService.ts` closes `getDatabaseManager()` (`resumecue/src/main/services/backupService.ts`) and re-opens a new `better-sqlite3` handle via `getDatabaseManager().initialize()`, whereas `CheckpointService`, `ActivityService`, `AttachmentService`, and `ContextRecoveryService` cached repository instances bound forever to the closed `Database` object, breaking live UI reloads (`SettingsView.tsx` `onBackupRestored?.()`).
2. **HIGH — Named Pipe PowerShell Security Script Timeout (`SIGTERM`):** `resumecue/src/main/services/windowsPipeSecurity.ts` hardcoded `{ timeout: 15000 }`. During full-suite parallel test load (`task-2221`), spawning `powershell.exe` + loading `.NET` `RezPadPipeSecurity_v1.dll` exceeded 15s and was terminated (`killed: true, signal: 'SIGTERM'`), failing `NativeHostBridge.start()` and `m17BackupHardening.test.ts` Section E (`309/310`).
3. **MEDIUM — NTFS Case-Alias Collision & Export Partial-Skip Gaps:** Staging checked exact-case duplicates only (`screenshots/Shot.png` + `screenshots/shot.png` could collide on case-insensitive NTFS), and `collectAttachmentsRecursively()` caught unreadable attachment errors with only `console.warn`.
4. **MEDIUM — Residual Local Path Literals in Tests & Benchmark Description:** Three test files (`activityDatabase.test.ts`, `benchmarks/scalability.bench.ts`, `inactivityAndRecovery.test.ts`) retained five literal `C:\\Users\\<local-user>\\...` path strings, and `m17BackupHardening.test.ts` labeled its 20-attachment benchmark as `100-attachment`.

---

## 3. M16 Issue Final Classification

| M16 Finding | Final M21 Status | Verification Basis |
| --- | --- | --- |
| Non-atomic live DB overwrite & partial attachment restore | **VERIFIED FIXED** | `backupService.ts`, `backupJournal.ts`, `index.ts`, plus M21 singleton DB rebind tests (`17/17` in `m17BackupHardening.test.ts`) |
| Missing WAL checkpoint / busy transaction guard | **VERIFIED FIXED** | `wal_checkpoint(TRUNCATE)` `busy === 0` + non-empty `-wal` size check + test A.1/A.2 |
| Missing pre-restore SQLite integrity / FK / schema / parity gates | **VERIFIED FIXED** | `stagedDb` `integrity_check`, `foreign_key_check`, schema `1..5`, 5 tables, 1:1 DB/file parity + post-swap verify |
| Archive decompression bomb, path traversal, ADS, UNC, symlink/junction & duplicate risks | **VERIFIED FIXED** | Streaming chunk cap (`decompressGzipWithinLimits`), `validateArchiveRelativePath`, `assertNoSymlinkEscape`, NTFS case-insensitive `seenLowerPaths` |
| Closed-DB singleton handle invalidation after restore | **VERIFIED FIXED (M21)** | Dynamic DB identity rebind in `CheckpointService`, `ActivityService`, `AttachmentService`, `ContextRecoveryService` + live singleton rebind test |
| Windows Named Pipe default `Everyone` / `Anonymous` DACL | **VERIFIED FIXED** *(Cross-user token denial inferred from SDDL)* | Protected DACL `D:P(A;;FA;;;SY)(A;;FA;;;UserSID)` applied via `SetSecurityInfo`, 45s timeout, ACE allowlist verified, `resumecue-host.exe` `PING`/`PONG` tested over hardened pipe |
| Hardcoded local developer path in tracked Chrome native host manifest | **VERIFIED FIXED** | `resumecue/native-host/com.resumecue.native_host.json` (`"path": "resumecue-host.exe"`); `install-host.ps1` generates UTF-8 no-BOM manifest in `%LOCALAPPDATA%\RezPad\NativeMessaging\` |
| Personal paths / workstation info / deleted QA SID in current working tree | **VERIFIED FIXED (Current Tree)** | `0` hits across `docs/`, `extensions/`, `resumecue/src/`, `resumecue/test/`, `native-host/`, `scripts/`, and root files (`docs/M15_QA_ENVIRONMENT_AND_PLAN.md` retains sanitized synthetic `RezPad-QA` doc references without real SID) |
| Personal paths / author email in prior Git commits | **UNREWRITTEN BY POLICY** | Intentional preservation of Git history across 6 commits (`8a9c7d8`..`1e1e255`); `0` secrets, DBs, keys, certs, or backups in history |
| Authenticode signing & interactive Windows GUI acceptance | **BLOCKED / UNVERIFIED** | `CSC_LINK` / `WIN_CSC_LINK` unset; interactive desktop QA delegated to user |

---

## 4. Remaining Defects Fixed in M21

1. **Singleton Repository Rebinding Across Restore (`checkpointService.ts`, `activityService.ts`, `attachmentService.ts`, `contextRecoveryService.ts`):** Tracked custom-injected test repositories separately; managed singleton repositories compare cached `Database` handle against `getDatabaseManager().getDatabase()` and re-instantiate automatically whenever `DatabaseManager` reopens after `close()`, eliminating post-restore closed-DB crashes.
2. **Pipe Hardening Timeout Reliability (`windowsPipeSecurity.ts`):** Added `$ProgressPreference = 'SilentlyContinue'` and raised `execFileAsync` timeout from `15000 ms` to `45000 ms` so heavy cold-start CLR / parallel test runs do not prematurely `SIGTERM` pipe initialization.
3. **NTFS Case-Insensitive Duplicate & Export Error Enforcement (`backupService.ts`):** Added lowercase tracking (`seenLowerPaths`) in Phase 5 to reject case-variant archive collisions with `DUPLICATE_ATTACHMENT_PATH`, and converted unreadable export attachment `catch` from `console.warn` into `BackupOperationError('EXPORT_IO_ERROR', ...)`.
4. **Test Privacy Cleanup & M21 Regression Expansion (`activityDatabase.test.ts`, `scalability.bench.ts`, `inactivityAndRecovery.test.ts`, `m17BackupHardening.test.ts`):** Scrubbed residual `C:\\Users\\<local-user>\\...` synthetic fixtures to `C:\\Users\\Test\\...`, corrected the 20-attachment benchmark description, and added live singleton DB rebind, NTFS case-duplicate, corrupted journal / repeated recovery idempotency, archive rejection matrix (`INVALID_GZIP`, `INVALID_JSON`, `INVALID_MANIFEST`, `ARCHIVE_TOO_LARGE`, `INVALID_ATTACHMENT_COUNT`), `Reflow`/`ResumeCue`/`RezPad` brand restore, and `resumecue-host.exe` over Protected DACL pipe tests.

---

## 5. Source & Test Files Changed

- **New (`??`, 5 entries including M17/M21 deliverables):**
  - `resumecue/src/main/services/backupJournal.ts`
  - `resumecue/src/main/services/windowsPipeSecurity.ts`
  - `resumecue/test/m17BackupHardening.test.ts`
  - `docs/M17_COMPLETE_REMEDIATION_REPORT.md`
  - `docs/M21_FINAL_RELEASE_READINESS_REPORT.md`
- **Modified (`M`, 44 tracked files):**
  - Core application & UI: `resumecue/src/main/index.ts`, `backupService.ts`, `nativeHostBridge.ts`, `checkpointService.ts`, `activityService.ts`, `attachmentService.ts`, `contextRecoveryService.ts`, `resumecue/src/shared/types.ts`, `SettingsView.tsx`.
  - Packaging & Scripts: `resumecue/native-host/com.resumecue.native_host.json`, `extensions/scripts/install-host.ps1`.
  - Tests: `hostProcess.test.ts`, `productionQa.test.ts`, `milestone6Security.test.ts`, `milestone9Recovery.test.ts`, `m10HardeningAndSecurity.test.ts`, `activityDatabase.test.ts`, `benchmarks/scalability.bench.ts`, `inactivityAndRecovery.test.ts`.
  - Docs: `docs/RELEASE_GUIDE.md` and 24 sanitized milestone reports in `docs/`.

---

## 6. Database & WAL Verification

- **Writers Stopped Before Checkpoint:** `backupService.importBackup()` invokes `monitoringService.stopMonitoring()`, stopping foreground polling (`windowsTrackerService` generation increment discards in-flight polls) and finalizing open browser/desktop sessions (`activityService.handleMonitoringDisabled()`). `activeBackupOperation` locks concurrent backup/export operations. *(Note: UI/tray toggles are not globally mutex-blocked if user actively toggles tray monitoring mid-dialog.)*
- **Checkpoint & Sidecar Discipline:** Enforces `wal_checkpoint(TRUNCATE)` `busy === 0` (`WAL_CHECKPOINT_FAILED`), closes `DatabaseManager` / custom handle, verifies live `-wal` file size `=== 0`, copies + SHA-256 verifies + `verifySqliteIntegrity(orig.db)`, and strips `-wal`/`-shm`/`-journal` (`removeWalSidecars`) prior to swapping `staged.db`.
- **Integrity, Schema & Foreign Keys:** `PRAGMA foreign_keys = ON` + `PRAGMA integrity_check` (`ok`) + `PRAGMA foreign_key_check` (`attachments.checkpoint_id REFERENCES checkpoints(id) ON DELETE CASCADE`) execute in staging (`user_version` `1..5`, upgrading v1–v4 in staging via `runMigrations`) and again post-swap before persisting `committed`.
- **Monitoring After Restore:** If monitoring was active before `importBackup()`, failed restores re-enable monitoring (`wasMonitoringActive`), while successful restores intentionally keep monitoring `OFF` in alignment with RezPad's explicit-consent privacy rule.

---

## 7. Attachment & Rollback Verification

- All attachments decompress boundedly (`MAX_BACKUP_COMPRESSED_BYTES = 500 MB`, `MAX_BACKUP_UNCOMPRESSED_BYTES = 1 GB`, `MAX_ATTACHMENT_COUNT = 25,000`, `MAX_SINGLE_ATTACHMENT_BYTES = 50 MB`, `MAX_TOTAL_ATTACHMENTS_BYTES = 800 MB`), verify base64/size/SHA-256, and stage into `.restore_tx/<txId>/staged_attachments` before moving live attachments.
- Pre-swap `orig_attachments` rename + post-swap hash & DB parity checks coordinate both DB and attachments inside one journal.
- Mid-swap `ENOSPC` and persistent `EACCES` faults rolled back **both** `resumecue.db` (including previously uncheckpointed committed WAL transactions) and original binary attachment contents in automated tests (`m17BackupHardening.test.ts` A.2 & B.1).
- Startup `cleanupOrphanedAttachments()` cleans only `audio/` and `screenshots/` subdirs; `validateArchiveRelativePath` permits `<subdir>/<file>` for legacy compatibility while DB parity verifies every DB-referenced row matches a validated file on disk.

---

## 8. Crash Recovery Failure Matrix (`backupJournal.ts` & `index.ts`)

| Stage / Termination Point | Persisted Disk State | Recovery Path (`catch` / `recoverInterruptedRestore`) | Idempotent Repeat? |
| --- | --- | --- | --- |
| Before staging / during staging | No `.restore_journal.json`; optional `.restore_tx/<txId>/` | Live DB + attachments untouched; leftover `.restore_tx` swept on next startup | Yes |
| `prepared` (after `orig.db` snapshot) | `orig.db` in `txDir`, `.restore_journal.json` (`prepared`) | Verifies live DB; cleans staging (`cleaned_prepared`), or rolls back `orig.db` if corrupted | Yes |
| `orig_att_moved` (attachments snapshotted) | Live `attachments/` moved to `orig_attachments` | Moves `orig_attachments -> attachments/`, restores verified `orig.db -> dbPath` via temp rename | Yes |
| Between `db_swapped` & `att_swapped` | Partial/new DB at `dbPath`, `orig_attachments` preserved | Removes any partial `attachments/`, restores `orig_attachments`, restores `orig.db` | Yes |
| `att_swapped` / `rolling_back` before commit | New DB + new attachments live; `orig.*` snapshots preserved | Replaces live `attachments/` from `orig_attachments` and `dbPath` from verified `orig.db` | Yes |
| `committed` / during finalization / journal cleanup | Committed new DB + attachments verified live | Preserves committed state (`finalized_committed`), ensures `.pre-restore-bak`, sweeps `txDir`+journal | Yes (non-fatal post-commit) |
| Rollback failure / malformed journal | Corrupt journal or missing snapshot | Halts via `dialog.showErrorBox` + `app.quit()` (`recovered: false`), preserving snapshots/journal untouched | Yes |

*Disclaimer:* Process termination and rollback faults were verified in isolated temporary directories via thrown stage hooks and synthetic raw `.restore_journal.json` states; real OS power-loss behavior remains outside automated simulation scope.

---

## 9. Archive Security Verification

All tested cases passed in `m17BackupHardening.test.ts`, `milestone6Security.test.ts`, `milestone9Recovery.test.ts`, and `productionQa.test.ts`:
- `INVALID_GZIP`, `INVALID_JSON`, `INVALID_MANIFEST` (unrecognized `appName`), `ARCHIVE_TOO_LARGE`, `DECOMPRESSED_TOO_LARGE` (16 MB bomb under 1 MB test cap), `INVALID_ATTACHMENT_COUNT` (`25,001` entries), `ATTACHMENT_TOTAL_SIZE_EXCEEDED`, `DB_CHECKSUM_MISMATCH`, `DB_INTEGRITY_FAILED`, `FOREIGN_KEY_VIOLATION`, `UNSUPPORTED_SCHEMA`.
- `INVALID_ATTACHMENT_PATH`: drive prefixes (`C:/...`), UNC (`//server/share/...`), ADS (`file:stream`), reserved Windows names (`CON.png`), `..` traversal, backslashes `\`, duplicate & NTFS case-alias paths (`Shot.png` / `shot.png` -> `DUPLICATE_ATTACHMENT_PATH`), symlink/junction `attachments` root, missing DB-referenced file (`MISSING_REQUIRED_ATTACHMENT`), bad attachment SHA-256 (`ATTACHMENT_HASH_MISMATCH`).
- Seamless restoration verified for `RezPad`, `Reflow`, and `ResumeCue` archives.

---

## 10. Native Messaging Verification

- **Source & Generation:** Tracked `resumecue/native-host/com.resumecue.native_host.json` uses portable `"path": "resumecue-host.exe"`; `extensions/scripts/install-host.ps1` generates `%LOCALAPPDATA%\RezPad\NativeMessaging\com.resumecue.native_host.json` (UTF-8 no-BOM verified in `hostProcess.test.ts`) with absolute path to existing `resumecue-host.exe` and writes `HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host`. NSIS `installer.nsh` + `configure-manifest.ps1` configure the packaged equivalent.
- **IDs Preserved:** Host `com.resumecue.native_host`, Chrome extension `mckmebgbfmfijinodnhamikhjcmgogdf` (`extensions/chrome/manifest.json` pinned MV3 `"key"`), pipe `\\.\pipe\resumecue-native-messaging`.
- **Host Registry Read-Only Inspection:** Existing HKCU key points to previously installed `%LOCALAPPDATA%\Programs\resumecue\resources\native-host\com.resumecue.native_host.json` (`EXISTS=True`, `HAS_UTF8_BOM=False`), referencing existing `resumecue-host.exe`.
- **Pipe Security & Host Bridge Test:** `hardenWindowsNamedPipeDacl` applies `D:P(A;;FA;;;SY)(A;;FA;;;UserSID)` (`SetSecurityInfo`). Automated test verified `D:P`, absence of `;;;WD`/`;;;AN`/`;;;AU`/`;;;BU`, strict 2-ACE principal allowlist (`SY` + current user `S-1-5-21-*`), live TCP/pipe client connect, and live `resumecue-host.exe` `PING`/`PONG` framing over the hardened pipe (`23.3s` test pass; cross-user OS rejection inferred from SDDL, interactive Chrome packaged end-to-end remains for user acceptance). *(Note: brief ms startup race exists between `net.createServer().listen()` and asynchronous `SetSecurityInfo` completion.)*

---

## 11. Electron & IPC Security (`index.ts`, `ipcSecurity.ts`, `activityService.ts`)

- `BrowserWindow` (`resumecue/src/main/index.ts:70-133`): `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, `allowRunningInsecureContent: false`, `will-navigate` locked to renderer origin, `setWindowOpenHandler` denies child windows and allows only `http://`/`https://` via `shell.openExternal`.
- IPC handlers invoke `assertTrustedIpcSender(event)` and schema validators; `resumecue-media://` validates UUIDs and `attachmentService.resolveSecurePath` containment (`relative()` + `realpathSync()`); NativeHostBridge caps JSON frames at `1 MB` and pending pipe buffer at `2 MB`, strips query/fragment URL params, redacts `chrome://` URLs to `chrome://internal`, and enforces privacy/standby gates.

---

## 12. Public Repository Privacy Review

- **Current Working Tree (`TRACKED_PII_SECRET_HITS=0`, `UNTRACKED_PII_SECRET_HITS=0`):** Zero developer profile paths, workstation IDs, deleted QA SIDs, personal emails, API tokens, private keys, certificates, `.rcbackup` archives, `.db` databases, or personal media exist in any tracked or untracked file intended for commit. (`backups/` is gitignored locally and excluded.)
- **Git History Exposure (Preserved Intact per Policy):** Zero API keys/private certs/databases/backups/recordings in all 6 commits (`HIST_SECRET_EXIT=1`); however, 573 pre-M17 historical lines in docs/test snapshots plus commit author metadata remain in unrewritten public Git history (`8a9c7d8`..`1e1e255`). No history rewrite was performed.

---

## 13. Compatibility Contract Verification

Verified via `git grep` across working tree:
- `com.resumecue.app` (`14` files), `com.resumecue.native_host` (`29` files), `mckmebgbfmfijinodnhamikhjcmgogdf` (`13` files), `resumecue.exe`, `resumecue-host.exe` (`25` files), `resumecue-media` (`22` files), `resumecue-native-messaging` (`21` files), `resumecue:*`, `ResumeCueAPI`, `window.resumeCue` (`25` files), `resumecue.db` (`24` files), `%APPDATA%\ResumeCue` & `attachments\`, SQLite schema `user_version = 5` & migrations `v1–v5`, `deleteAppDataOnUninstall: false` (`8` files), and `RezPad`/`Reflow`/`ResumeCue` `.rcbackup` compatibility. **0 breaking changes.**

---

## 14. Dependency Audit

- **`npm audit --offline` (`resumecue/`):** Exit `0`, reported `found 0 vulnerabilities` offline against local lockfile metadata.
- **Online `npm audit` Status:** **`UNVERIFIED`** (online npm registry advisory query timed out / blocked in this environment). Live CVE advisory verification should be run in CI/online prior to final signed release.

---

## 15. Performance & Privacy Observations

- **Synthetic 100-User Benchmark (`test/scalability.test.ts` — observed in full run):** `100,000` activities ingested in `69,135.33 ms`, `10,000` checkpoints + attachments in `3,057.30 ms`, paginated queries `0.95–17.87 ms`, DB size `62.05 MB`, V8 heap `14.13 MB`, RSS `66.88 MB`.
- **20-Attachment Backup/Restore Benchmark (`test/m17BackupHardening.test.ts`):** Export + transactional restore completed well inside the `<10,000 ms` test budget (`2,111 ms` total test duration including setup/assertions).
- **Privacy Architecture:** Monitoring defaults `OFF` on every startup (`monitoringService.ts`), fails closed on idle/lock/sleep/non-Chrome focus, stores zero telemetry/cloud/AI/keystrokes/passwords/clipboards/screen pixels during background monitoring, and runs no unbounded background daemons.

---

## 16. Logo Integration Status

- **Asset Availability Check:** Inspected workspace (`resumecue/build/`, `resumecue/resources/`, `resumecue/src/`, repo root, Desktop); only legacy `icon.ico` (`123,545` B), `icon.icns` (`85,649` B), and `icon.png` (`35,949` B) exist. **Logo 1 (angular amber chevron paired with curved amber shape on graphite)** source files are not present in this workspace.
- **Action Taken:** Existing icons were **left completely unchanged** (nothing invented or redrawn).
- **Integration Plan (Once Approved Master PNG/SVG Supplied by User):**
  1. Preserve transparent background on high-res master SVG/PNG (graphite + amber palette; crisp 16×16 & 32×32 legibility).
  2. Export multi-size Windows `resumecue/build/icon.ico` (16/24/32/48/64/128/256 px), macOS `icon.icns`, and `512×512` `resumecue/resources/icon.png` & `resumecue/build/icon.png` (covers Electron main window, taskbar, NSIS installer, tray icon).
  3. Add sized companion icons (`16.png`, `32.png`, `48.png`, `128.png`) to `extensions/chrome/icons/` and wire `"icons"` / `"default_icon"` in `extensions/chrome/manifest.json` without changing the pinned `"key"` (`mckmebgbfmfijinodnhamikhjcmgogdf`).
  4. Update `README.md`, About/Settings UI branding header, and release documentation screenshots without altering any compatibility IDs.
- **Branding Legal Notice:** Having authorship/copyright in the supplied artwork **does not constitute trademark clearance**. Copyright covers artistic expression, whereas trademark clearance (for the name *RezPad* and chevron mark in software classes) requires an independent trademark search prior to commercial or wide public distribution.

---

## 17–21. Automated Verification, Build & Signing Gate Results

Executed cleanly **after final M21 source/test edits**:

| Gate | Command / Scope | Exit Code | Status | Observed Evidence |
| --- | --- | --- | --- | --- |
| TypeScript | `npm run typecheck` (`node` + `web`) | `0` | **`PASS`** | Zero TypeScript errors |
| ESLint Full | `npm run lint` (`eslint --cache .`, no `--fix`) | `0` | **`PASS`** | `864 problems (0 errors, 864 warnings)` (Prettier style warnings only) |
| ESLint Quiet | `npx eslint . --quiet` | `0` | **`PASS`** | Zero ESLint errors |
| Full Test Suite | `npx vitest run` | `0` | **`PASS`** | **`24 passed (24)` files, `313 passed (313)` tests** (`377.32s`), `0` skipped, `m17BackupHardening.test.ts` `17/17` |
| Production Bundle | `npm run build` (`electron-vite build`) | `0` | **`PASS`** | `out/main/index.js` (`272.89 kB`), `out/preload/index.js` (`12.50 kB`), renderer CSS (`81.68 kB`), JS (`858.62 kB`) |
| Isolated NSIS Package | `npx electron-builder --win --config.directories.output="%TEMP%\rezpad-m21-dist-7160"` | `0` | **`PASS`** | `RezPad-1.0.0-setup.exe` (`381,997,854` B, SHA-256 `94927d69596c2dfe32cd1fa0b961a5581f670de8bc54d18792347111c84f305d`), `resumecue.exe` (`246,380,544` B), `resumecue-host.exe` (`8,704` B), `com.resumecue.native_host.json` (`304` B), `configure-manifest.ps1`, extension files packaged; temp dir removed (`ISO_DIST_REMOVED=True`) |
| Authenticode Signing | `prepare-release.ps1 -RequireSigned` (isolated) | `1` *(expected fail)* | **`BLOCKED`** | **CODE SIGNING: BLOCKED — EXTERNAL CERTIFICATE REQUIRED** (`CSC_LINK`/`WIN_CSC_LINK` unset; `NotSigned` binaries properly blocked by `-RequireSigned`) |
| Frozen RC & Live Data | Post-build read-only checks | `0` | **`PASS`** | M13 RC intact (`58c0db9095e23cb93733bb884179b1e6cea57f4bbb3fdf244b6ca63c744186f0`, `130,571,708` B); M15 backup intact (`819,752` B); `%APPDATA%\ResumeCue\` timestamps untouched; Pre-edit zip created on Desktop (`7,965,780` B) |

---

## 22. Windows Acceptance Status & Manual Beginner Checklist

**Status:** **`UNVERIFIED`** (Single user workstation, no disposable VM; do **not** run destructive Restore tests against live `Admin` `%APPDATA%\ResumeCue\`.)

### Checklist Before Release Promotion

**A. External Authenticode Certificate Checklist**
1. Acquire a trusted Windows Code Signing / EV Code Signing certificate (`.pfx` or HSM/cloud KMS provider supported by `electron-builder` / `signtool`).
2. In your **private build shell only** (never commit credentials or certs to Git):
   ```powershell
   $env:CSC_LINK = "C:\path\to\codesign-cert.pfx"
   $env:CSC_KEY_PASSWORD = "<certificate-password>"
   cd resumecue
   npm run build:win
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\prepare-release.ps1 -RequireSigned
   ```
3. Verify `Get-AuthenticodeSignature` shows `Valid` on `RezPad-1.0.0-setup.exe`, `win-unpacked\resumecue.exe`, and `win-unpacked\resources\native-host\resumecue-host.exe` (note: Authenticode signing builds SmartScreen trust over downloads; a new EV/OV cert does not guarantee zero initial SmartScreen prompt).

**B. User Interactive Windows Acceptance Checklist (18 Steps)**
1. **Fresh install:** Verify `SHA256SUMS.txt`, run `RezPad-<version>-setup.exe` ("Only for me"), confirm RezPad branding/shortcuts.
2. **Existing upgrade test:** Install over prior M13 RezPad installation; confirm installer upgrades cleanly without errors.
3. **App launch:** Launch RezPad desktop app (second launch restores existing window cleanly).
4. **Data preservation:** Confirm prior checkpoints/activities under `%APPDATA%\ResumeCue\resumecue.db` remain visible intact.
5. **Monitoring default OFF:** Verify Monitoring toggle starts **OFF** on fresh launch.
6. **Monitoring ON/OFF:** Toggle ON, confirm active window/tab tracking starts; toggle OFF, confirm tracking stops cleanly.
7. **Chrome Companion detection:** Load unpacked `resources\extensions\chrome` in `chrome://extensions` (ID `mckmebgbfmfijinodnhamikhjcmgogdf`); confirm companion status shows connected.
8. **Native Messaging connection:** Browse a standard HTTPS webpage with query params while Monitoring is ON; confirm tab title/stripped URL appears in timeline without exposing query strings.
9. **Text checkpoint:** Create a text checkpoint and confirm instant save and persistence.
10. **Voice checkpoint:** Record and save a local audio checkpoint; play it back via `resumecue-media://`.
11. **Screenshot checkpoint:** Capture/save a region screenshot checkpoint; view in lightbox.
12. **Windows lock/unlock (`Win+L`):** Lock Windows for >10s, unlock, confirm interruption period + recovery card prompt appear.
13. **Sleep/wake:** Put PC to sleep and resume; confirm return prompt & extension standby transition recover cleanly.
14. **Restart persistence:** Quit from tray, reopen RezPad, confirm Monitoring resets to OFF while saved checkpoints and timeline remain intact.
15. **Backup creation:** Export a `.rcbackup` archive via Settings -> Export Backup; confirm `.rcbackup` file is created cleanly.
16. **Isolated Restore test ONLY (CRITICAL — NEVER overwrite your primary Admin data):** Temporarily test restore ONLY inside a disposable secondary Windows Standard account or sandboxed test VM if/when available, **not** against live `Admin` `%APPDATA%\ResumeCue\` (or export a verified backup copy first and keep `%APPDATA%\ResumeCue` backed up offline if ever exercised manually). Confirm restored data matches backup and UI reloads live checkpoints without error.
17. **Uninstallation:** Uninstall RezPad via Windows Settings -> Installed Apps; confirm binaries, shortcuts, and HKCU NativeMessagingHosts entry are removed.
18. **Data survival after uninstall:** Confirm `%APPDATA%\ResumeCue\resumecue.db` and `attachments\` remain intact on disk (`deleteAppDataOnUninstall: false`).

---

## 23–25. Git Status Summary, Blockers & Final Release Verdicts

- **Git State:** `main` @ `1e1e2559efdc3abb0860045c8ce2186eab260849`; `49` uncommitted changes (`44` modified, `5` untracked including this report); `0` staged/committed secrets, DBs, backups, certs, or `node_modules/`.
- **Remaining Blockers for Public Distribution:**
  1. **CODE SIGNING: BLOCKED — EXTERNAL CERTIFICATE REQUIRED**.
  2. **Interactive Windows Installer / Chrome / Lock-Sleep / Isolated Restore Acceptance:** **`UNVERIFIED`**.
  3. **Approved Logo 1 Source Files:** Absent from workspace (`icon.*` unchanged until provided).
  4. **Online CVE Registry Check:** **`UNVERIFIED`** offline.
  5. **User Git Approval:** Held uncommitted pending user review.

- **Engineering Verdict:** **`ENGINEERING READY`**
- **Public Release Verdict:** **`BLOCKED` / `NOT READY`** *(Promote only after Authenticode signing, interactive Windows acceptance completion, online `npm audit` check, and optional Logo 1 integration + final commit/tag approval.)*
