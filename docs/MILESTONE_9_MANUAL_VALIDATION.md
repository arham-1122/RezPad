# REFLOW — MILESTONE 9: MANUAL WINDOWS VALIDATION CHECKLIST

**Purpose**: Interactive Windows desktop, Electron tray, Chrome companion, audio/screenshot, responsive layout, and upgrade-path checks plus environment-verified evidence.  
**Last Audit / Remediation**: November 11, 2026 (`M9 Final Remediation Completed & Verified via Automated CLI Pipeline`)  
**Important Precondition Notice**: `npm run build` updated compiled bundles in [out/](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/out) (`2026-11-11`), **however** packaged artifacts in [dist/](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/dist) (`win-unpacked/` and `resumecue-1.0.0-setup.exe`) remain stale until rebuilt. Run `npm run build:win` inside `c:\Users\Admin\Desktop\ResumeCue\resumecue` before running packaged/installer tests.

---

## Automated & CLI Environment Pre-Checks (Executed 2026-11-11 After Final Remediation)

- [x] **Full Automated Verification Pipeline**: Passed after final M9 remediation edits (`npm run lint`: `0` errors / `806` warnings; `npm run typecheck`: exit `0`; `npm test`: **21/21 files, 209/209 tests passed** in `199.70s`; `npm run build`: exit `0`).
- [x] **C# Native Host Full-Duplex Pipe Execution (`hostProcess.test.ts`)**: Executed live [resumecue-host.exe](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/native-host/resumecue-host.exe) over an isolated test named pipe (`resumecue-test-*`); bi-directional framing passed in `2471ms`.
- [x] **Windows Chrome Native Messaging Host Registration (Read-Only Check)**: Verified `HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host` exists and points to [com.resumecue.native_host.json](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/native-host/com.resumecue.native_host.json), referencing `resumecue-host.exe`.
- [x] **Isolated v4 → v5 Migration & 100k Index Verification (`audit_m9_db.cjs`)**: Verified in isolated temp DB that Migration 5 creates `resumecue.db.bak` cleanly (note: suffix is `.bak`, not `.pre-m*-bak`) and SQLite uses indexes (`0.47ms`–`19.16ms` pure SQL on 100,000 activity rows).
- [~] **Interactive Electron Launch Held Back Safely**: Active `electron.exe` and `resumecue-host.exe` processes plus `%APPDATA%\ResumeCue` were already present on the workstation during audit, so GUI launch / live profile mutation was intentionally skipped to preserve user state and avoid named-pipe contention.

---

## 1. Cold Launch & Upgrade Compatibility *(Pending Manual Windows Execution)*

- [ ] **Fresh Launch Privacy Invariant**: Launch compiled M9 Reflow cleanly (`npm run start` or refreshed `npm run build:win` binary) and confirm **Session Monitoring** defaults to **OFF**; confirm Dashboard displays `Monitoring is OFF` and records zero background activity.
- [ ] **Existing Schema v4/v5 Profile Upgrade**: Launch Reflow against an existing `%APPDATA%\ResumeCue\resumecue.db` (or test profile copy):
  - [ ] Confirm `resumecue.db.bak` safety backup is created alongside `resumecue.db` when upgrading from `< v5` (matches [migrations.ts](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/src/main/database/migrations.ts#L10)).
  - [ ] Confirm existing checkpoints, voice notes, screenshots, activity rows, and user preferences remain intact.
  - [ ] Export a `.rcbackup` file via **Settings** and verify restore (`resumecue.db.pre-restore-bak` safety copy created, schema v4 and v5 archives restore cleanly).

---

## 2. Real Interruption & Recovery Flow *(Pending Manual Hardware & GUI Execution)*

- [ ] **Session Grouping & Micro-Switches**: Turn Monitoring ON, switch rapidly between VS Code, Windows Terminal (`< 10s`), and 2 Chrome tabs over 3–5 minutes without going idle → verify under **Activity → Work Sessions** that they appear grouped as one Work Session with non-double-counted active duration and explainability note.
- [ ] **Idle Interruption & Recovery Banner**: Set Inactivity Threshold in **Settings** to `1 minute (Testing / Rapid)` → wait 1 minute without mouse/keyboard input → confirm Reflow transitions to Away (`idle`) → move mouse to return → confirm `RecoveryBanner` appears once on Dashboard (and Windows desktop notification appears once if window was minimized/backgrounded).
- [ ] **Windows Lock + Sleep Sequence**: Lock Windows (`Win + L`), wait 15+ seconds (or sleep & wake while locked), then unlock → confirm no duplicate banner triggers on wake before unlock, and single Recovery Banner shows post-unlock.
- [ ] **Restart While Away**: Lock Windows or let idle away period stay active, force-close/quit Reflow, reopen Reflow → confirm crash/quit downtime is NOT displayed as a multi-hour fake interruption banner or entry in **Recovery History**.

---

## 3. Recovery Cards, Timeline, Resume Actions & User Control *(Pending Manual GUI Execution)*

- [ ] **Safe Browser Resume**: Click **Reopen** next to a captured `https://` tab in `RecoveryBanner` → verify it opens in default Windows browser; click **Copy** → verify URL copies cleanly and inline confirmation appears.
- [ ] **Unsafe Scheme Feedback**: Visit an internal `chrome://settings` tab while monitoring → confirm **Reopen** is disabled with clear explanation badge rather than executing anything.
- [ ] **Checkpoints, Audio & Screenshots**: Save a text+voice+screenshot checkpoint while working, wait through a test interruption → confirm `RecoveryBanner` labels it **`Direct Match`**, audio plays back inside `AudioPlayer`, screenshot opens cleanly inside `ScreenshotLightbox`, and **View Full Checkpoint** opens `ViewCheckpointModal`.
- [ ] **Chronological Timeline Toggle**: Expand **Timeline** in `RecoveryBanner` → confirm chronological order from work session start → app/tab events → checkpoint → away → return.
- [ ] **Non-Destructive Item Exclusion & Dismissal Persistence**:
  - [ ] Click **×** on a desktop, tab, or checkpoint item in `RecoveryBanner` → confirm it disappears from the recovery card/history while still remaining visible inside **Activity → Activity Log** and **Checkpoints**.
  - [ ] Click **Dismiss** (or focus banner and press `Esc`) → restart Reflow → confirm inside **Activity → Recovery History** that the interruption stays marked **`Dismissed`**.
- [ ] **Recovery History Inspector**: Open **Activity → Recovery History**, inspect an older completed interruption via **Inspect Context & Timeline**, and test **Previous** / **Next** pagination controls.

---

## 4. Layout, Packaging & Visual Acceptance *(Pending Manual Execution)*

- [ ] **Rebuild Windows Package (`dist/`)**: Run `npm run build:win` in `resumecue/` so [dist/](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/dist) installer (`resumecue-1.0.0-setup.exe`) includes Milestone 9 changes (currently stale from `2026-11-10`).
- [ ] **NSIS Upgrade Over Existing Profile**: Run `resumecue-1.0.0-setup.exe` over an existing M8 installation and confirm `%APPDATA%\ResumeCue` and Chrome Native Messaging registration remain intact.
- [ ] **Dark-Only Milled Graphite Visual Audit**: Verify zero horizontal overflow, overlapping controls, or clipped text at **`1366x768`** and **`1920x1080`** across Dashboard (`RecoveryBanner` expanded with timeline), Activity (`Work Sessions` + `Recovery History`), Checkpoints, Analytics, and Settings.
