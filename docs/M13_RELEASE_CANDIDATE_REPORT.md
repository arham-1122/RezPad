# RezPad v1.0.0 — M13 Release Candidate Engineering & QA Report

**Date:** 2026-11-28  
**Branch / Baseline HEAD:** `master` (`aa4c217b608a234c1d47b12fb181ec3a01d86c74`, clean working tree preserved; no commits or pushes made)  
**Primary Compatibility Data Preserved:** `%APPDATA%\ResumeCue\` untouched (`Admin` local profile)  
**Prior M12 Release Snapshot Preserved:** `C:\Users\Admin\Desktop\RezPad-M12-Dist-Snapshot\` (`4` files including M12 `SHA256SUMS.txt`)

---

## A. Summary of Completed Work

- Executed deep M13 audit of the main process (`checkpointService.ts`, `backupService.ts`, `sessionReconstructionService.ts`, `contextRecoveryService.ts`), renderer UI components (`ViewCheckpointModal.tsx`, `CheckpointCard.tsx`, `CheckpointsView.tsx`, `MasterSwitch.tsx`, `AudioPlayer.tsx`, `ScreenshotLightbox.tsx`), and the **RezPad Companion** Chrome MV3 extension (`extensions/chrome/background.js`).
- Fixed 3 concrete software defects (1 High, 1 Medium, 1 Low) across the extension worker, checkpoint update boundary, and screenshot fallback handler.
- Enhanced `resumecue/scripts/prepare-release.ps1` with `-OutputChecksumFile`, `-RequireSigned`, non-secret `CSC_LINK` / `WIN_CSC_LINK` readiness detection, and `SignerCertificate.Subject` output; updated `docs/RELEASE_GUIDE.md` with Work Sessions & RC release usage details.
- Added automated regression tests executing the real `extensions/chrome/background.js` file in a `vm` sandbox and verifying cross-checkpoint attachment deletion isolation in `CheckpointService.updateCheckpoint`.
- Re-ran TypeScript, ESLint, the full 295-test Vitest suite (including 100k-row SQLite scalability SLA benchmarking), built the fresh Windows NSIS installer, and generated `resumecue/dist/SHA256SUMS-RC.txt`.

---

## B. Defective / Missing Behavior Found & Fixed

| Severity | File | Issue | Fix Applied |
|---|---|---|---|
| **High** | `extensions/chrome/background.js` | Chrome MV3 service workers unload after ~30s idle, cancelling `setTimeout` backoff reconnects in `scheduleReconnect()`. `tabs.onActivated`, `tabs.onUpdated`, and `windows.onFocusChanged` returned immediately when `!isMonitoringActive \|\| isStandby`, leaving `nativePort === null` until Chrome restarted if Chrome launched before RezPad or slept >30s while disconnected. | Added `ensureNativeConnection()` with 2000ms reconnect cooldown, invoked on tab/window activation and `chrome.runtime.onStartup` / `onInstalled` while keeping `processAndSendTab` / `queryAndSendActiveTab` strictly gated on `isMonitoringActive && !isStandby`. |
| **Medium** | `resumecue/src/main/services/checkpointService.ts` | `updateCheckpoint()` deleted caller-supplied `removeAttachmentIds` without verifying each ID belonged to `existing.attachments`, permitting cross-checkpoint attachment removal via crafted IPC args and skewing `remainingCount`. | Filtered `removeAttachmentIds` against `existingAttachmentIds = new Set(currentAttachments.map(a => a.id))` before computing `remainingCount` and calling `deleteAttachment(attId)`. |
| **Low** | `resumecue/src/renderer/src/components/ViewCheckpointModal.tsx`, `CheckpointCard.tsx` | Image `onError` handlers called `window.resumeCue.getAttachmentData(id)` without a retry guard, allowing repeated fallback IPC attempts on corrupt/missing images. | Added `if (img.dataset.fallbackTried) return; img.dataset.fallbackTried = '1'` before invoking `getAttachmentData`. |
| **Release Tooling** | `resumecue/scripts/prepare-release.ps1`, `docs/RELEASE_GUIDE.md` | Release script only checked default `SHA256SUMS.txt` without non-secret signing preflight or `-RequireSigned` enforcement; `RELEASE_GUIDE.md` lacked explicit Work Sessions summary and RC checksum usage notes. | Added `-OutputChecksumFile`, `-RequireSigned`, non-secret `CSC_LINK`/`WIN_CSC_LINK` presence reporting, and `SignerCertificate.Subject` output; updated `docs/RELEASE_GUIDE.md`. |

---

## C. Automated Verification Results (Post-Final Edit)

| Check | Command | Result |
|---|---|---|
| TypeScript check | `npm run typecheck` | **PASS** (exit `0` — node + web) |
| ESLint check | `npm run lint` | **PASS** (exit `0` — `0 errors`, `747 warnings`, formatting warnings only) |
| Full test suite | `npx vitest run` | **PASS** (`23/23` files, `295/295` tests passed in `236.96s`) |
| MV3 real-script test | `test/chromeExtensionEvents.test.ts` (#9) | **PASS** (verified MV3 `vm` wakeup reconnect, zero `TAB_ACTIVITY` when Monitoring OFF, `?query` / `#hash` stripping, standby suppression) |
| Attachment ownership test | `test/m10HardeningAndSecurity.test.ts` | **PASS** (verified `updateCheckpoint()` preserves Checkpoint B attachments when B's ID is passed to Checkpoint A) |
| 100-user scale SLA | `test/scalability.test.ts` | **PASS** (`77.6s` total; `100,000` activities + `10,000` checkpoints + `10,000` attachments; `2.27ms` first page, `15.69ms` offset `99.9k`, `0.86ms` text search, `62.01 MB` DB, `70.64 MB` RSS) |
| Windows packaging | `npm run build:win` | **PASS** (exit `0`; built NSIS setup + `win-unpacked`) |
| RC manifest check | `scripts/prepare-release.ps1 -OutputChecksumFile SHA256SUMS-RC.txt` | **PASS** (`RELEASE_SIGNING_STATUS=UNSIGNED`, `SIGNING_ENV_CONFIGURED=False`, wrote `dist/SHA256SUMS-RC.txt`, `EXT_BG_SYNC=MATCH`) |

---

## D. Interactive Windows QA & Code Signing Status (Remaining Blockers)

| Verification Area | Status | Reason / Evidence |
|---|---|---|
| Live NSIS GUI install/upgrade/uninstall & Add/Remove Programs UI | **NOT VERIFIED / BLOCKED** | Host has only 1 enabled local account (`Admin`), `WindowsSandboxAvailable=False`, `PrimaryAppDataExists=True`, and active `%APPDATA%\ResumeCue` compatibility data/HKCU registration. Executing installer interactively as `Admin` violates data/registry preservation without an isolated standard user account. |
| Interactive Electron GUI, System Tray menu & `Win+L` / Sleep / Multi-DPI capture | **NOT VERIFIED / BLOCKED** | Same host isolation constraint (launching `resumecue.exe` directly opens real `FOLDERID_RoamingAppData\ResumeCue` because Win32 shell API ignores `$env:APPDATA` spoofing), plus single-display (`1600x900`) hardware. |
| Live Chrome browser UI loading `RezPad Companion` + multi-tab recovery UX | **NOT VERIFIED / BLOCKED** | Chrome (`chrome.exe`) is active in the `Admin` user session; live end-to-end handshake with named pipe requires live desktop launch + interactive extension load. |
| Windows Authenticode code signing (`CSC_LINK` / EV cert) | **BLOCKED** | No `.pfx`/`.p12` certificate or hardware token is present (`SIGNING_ENV_CONFIGURED=False`). |

---

## E. Release Candidate Artifacts (`resumecue/dist/`)

Checksum manifest: `resumecue/dist/SHA256SUMS-RC.txt` (signing status: `UNSIGNED`)

| Artifact | Size (Bytes) | SHA-256 |
|---|---|---|
| `RezPad-1.0.0-setup.exe` | `130,571,708` | `58c0db9095e23cb93733bb884179b1e6cea57f4bbb3fdf244b6ca63c744186f0` |
| `win-unpacked/resumecue.exe` | `246,380,544` | `e8c41893f70a09aa1673d2170e9fb46589e56c048d90734d8408b35db432c30d` |
| `win-unpacked/resources/native-host/resumecue-host.exe` | `8,704` | `fce0bd3cd3bcf1f48913c997acd01a007a903e7223f503c47cf4fa54b120c3b5` |
| `win-unpacked/resources/native-host/configure-manifest.ps1` | — | `2a8270645af6f9e0b5e41de3fdd21bbd547d5f298bd26a4ed3ae4c29baeaddba` |
| `win-unpacked/resources/native-host/com.resumecue.native_host.json` | — | `9605dc57834ff5b7981b388ee2a8275f2b7dd31b1966cc19e8a7b22f3b1de664` |
| `win-unpacked/resources/extensions/chrome/manifest.json` | — | `7c6fbb04079435ddfb4d8764f44558795b1408a0b153a7a299bacefd6e30aaaa` |
| `win-unpacked/resources/extensions/chrome/background.js` | — | `f53b910ed0c132674dda4d409f11304916d5139a67b8508435e28bf1b3961f4f` |

---

## F. Preserved Backups & Git Safety

- **Repository status:** `54` uncommitted paths (`48` modified tracked files `M`, `6` untracked files/dirs `??`: `docs/M12_WINDOWS_ACCEPTANCE_REPORT.md`, `docs/M13_RELEASE_CANDIDATE_REPORT.md`, `docs/RELEASE_GUIDE.md`, `resumecue/native-host/configure-manifest.ps1`, `resumecue/scripts/`, `resumecue/src/main/utils/appPaths.ts`). No commits, resets, cleans, or pushes executed.
- **External backups preserved intact on Desktop:** `Reflow-Backup-2026-11-27.zip`, `RezPad-PreBranding-Backup-2026-11-27.zip`, `ResumeCue.zip`, `RezPad-Previous-Dist-Artifacts`, and `RezPad-M12-Dist-Snapshot`.

---

## G. Completion Assessment & Final Recommendation

- **Feature Implementation & Security Hardening:** **~95%**
- **Automated Verification & Packaging Coverage:** **~93%** (`295/295` tests passing, NSIS + unpack + SHA256 RC manifest built cleanly)
- **Interactive Windows QA & Public Release Signing:** **Blocked / External** (requires isolated test VM or standard Windows test account + real Authenticode certificate)
- **Overall Practical Completion (Code + Automated QA + Packaging Readiness):** **~91%**

**Final Recommendation:** **2. READY FOR PRIVATE BETA, PUBLIC RELEASE BLOCKED.**  
Controlled private beta distribution with SHA-256 verification (`SHA256SUMS-RC.txt`) is appropriate, while broad public release remains blocked until Authenticode signing (`-RequireSigned` via `CSC_LINK` / `WIN_CSC_LINK`) and an interactive clean-account/VM Windows acceptance run complete.
