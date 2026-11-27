# Reflow (ResumeCue) — Milestone 7 Gap Analysis & Risk Assessment
**Document Version**: 1.0.0  
**Audit Date**: 2026-11-10  
**Audit Status**: READ-ONLY AUDIT PHASE  
**Total Issues Identified**: 12 (0 P0, 3 P1, 5 P2, 4 P3)  
**Workspace Root**: `c:\Users\Admin\Desktop\ResumeCue`

---

## 1. Executive Summary

Milestone 6 successfully resolved the critical security vulnerabilities (path traversal, symlink attacks, unbounded memory allocation, async privacy races, and backup rollback). The application engine is mathematically and architecturally solid:
- 18 test files, 175 tests verified passing.
- 100,000 activity sessions benchmarked with sub-3ms query latencies.
- Zero AI, zero cloud telemetry, and zero remote network dependencies.

However, an exhaustive product functionality audit across the entire codebase revealed **3 High-Priority (P1) functional gaps** where features promised to the user or supported by the database are either missing or unsurfaced in the React renderer, along with **5 Medium-Priority (P2) reliability/workflow gaps** and **4 Low-Priority (P3) polish items**.

No P0 (Critical data loss or active privacy breach) issues currently exist in the codebase.

---

## 2. Issue Severity Classification

| Priority | Definition | Action Required |
|---|---|---|
| **P0: Critical** | Data loss, privacy gate bypass, remote security exploit, or application unusable | Immediate blocker for any usage |
| **P1: High** | Core product promise broken, major feature missing from UI, or persistent data unsurfaced | Must resolve before public beta |
| **P2: Medium** | Important workflow defect, test harness bottleneck, or usability degradation | Should resolve during Milestone 7 Phase 2 |
| **P3: Low** | Visual inconsistency, minor polish, or edge-case platform quirk | Scheduled for UI/UX redesign |

---

## 3. Detailed Gap Inventory

---

### GAP-01: Missing Analytics, Aggregates & Productivity Reporting View
- **Priority**: **P1 (High)**
- **Category**: Broken / Missing Functionality within Existing Promises
- **Affected Subsystem**: React Renderer (`src/renderer/src/App.tsx`, `DashboardView.tsx`, `ActivityView.tsx`)
- **Observed Deficiency**:
  - The product definition and E2E requirements describe comparing dashboard statistics with database records, viewing productivity charts, and inspecting analytics reports.
  - In reality, `App.tsx` has only four navigation tabs (`Dashboard`, `Activity`, `Checkpoints`, `Settings`).
  - There is **no Analytics page, no charting library, no daily active time calculation, no top-5 applications breakdown, and no domain usage summary**.
- **Impact**:
  - The application continuously records rich desktop and browser activity in SQLite, but the user has no way to understand their daily work patterns, context switching frequency, or aggregate time spent per tool.
- **Root Cause**:
  - Milestones 1–5 focused on the low-level capture engine (window polling, named pipes, audio recording, screenshots, and recovery). High-level analytics and charting components were deferred.
- **Recommended Remediation (Milestone 7 Phase 2)**:
  - Add an "Analytics & Insights" view or widget.
  - Implement SQLite aggregate queries in `activityRepository.ts` (`getDailySummary()`, `getTopApplications()`, `getTopDomains()`).
  - Render local SVG/HTML charts (e.g. daily active hours, transition distribution) with zero external cloud dependencies.

---

### GAP-02: Unsurfaced Interruption History (`GET_INTERRUPTIONS` Orphaned Endpoint)
- **Priority**: **P1 (High)**
- **Category**: Missing Functionality / Unsurfaced Data
- **Affected Subsystem**: Preload Bridge (`src/preload/index.ts`), IPC (`recoveryIpc.ts`), Database (`interruptionRepository.ts`)
- **Observed Deficiency**:
  - `InactivityService` detects user absence (idle, lock, suspend) and persists each occurrence into the SQLite `interruption_periods` table.
  - `recoveryIpc.ts` registers `IPC_CHANNELS.GET_INTERRUPTIONS` (channel 9) and exposes `window.resumeCue.getInterruptions(limit)`.
  - **However, `getInterruptions` is never called anywhere in the React renderer**.
  - When returning from an interruption, the user sees the `RecoveryBanner` once on the Dashboard. If they click "Dismiss", that interruption period is never visible again anywhere in the UI.
- **Impact**:
  - Users cannot review their interruption history, identify patterns in when their focus was broken, or track how often they step away from deep work.
- **Root Cause**:
  - The backend repository and IPC handlers were fully implemented in Milestone 5, but the UI team only built the transient `RecoveryBanner` without an "Interruption Log" table or history view.
- **Recommended Remediation (Milestone 7 Phase 2)**:
  - Add an "Interruption History" card or drawer in `ActivityView` or `DashboardView` displaying recent away periods, timestamps, duration, and triggering reason (`idle`, `locked`, `suspend`).

---

### GAP-03: Missing Text Search, Date Range Filtering & Pagination in Activity Timeline
- **Priority**: **P1 (High)**
- **Category**: Usability & Scalability Limitation
- **Affected Subsystem**: Renderer (`src/renderer/src/components/ActivityView.tsx`), Repository (`activityRepository.ts`)
- **Observed Deficiency**:
  - `ActivityView.tsx` only offers three source filter buttons: `All`, `Desktop`, and `Browser`.
  - The UI provides **zero text search** (users cannot search for `"Figma"`, `"PR #42"`, or `"Code"`).
  - The UI provides **zero date range filtering** (users cannot select "Today", "Yesterday", or "Last 7 Days").
  - The table query uses a hardcoded default limit of 100 sessions. There are **no pagination controls** (Next / Previous / Page Size), rendering sessions beyond the 100th completely inaccessible in the UI despite being stored in SQLite.
- **Impact**:
  - A full-time worker switches windows 500–1,500 times a day. After just two days of use, the 100-row table pushes all prior work history out of view, and the user cannot search for past contexts.
- **Root Cause**:
  - `ActivityView.tsx` was built as a proof-of-concept timeline in Milestone 3 and was never upgraded with server-side pagination controls or search inputs.
- **Recommended Remediation (Milestone 7 Phase 2)**:
  - Add search input for window titles, process names, and URLs.
  - Add Date Picker / Quick Preset filter (Today, Yesterday, This Week).
  - Add standard pagination controls (`Showing 1–50 of 2,410 sessions`, `[Prev] [Next]`).

---

### GAP-04: Mechanical HDD Concurrency Saturation During Parallel Vitest Run
- **Priority**: **P2 (Medium)**
- **Category**: Performance / Test Harness Reliability
- **Affected Subsystem**: Build Tooling (`resumecue/package.json`, `test/scalability.test.ts`)
- **Observed Deficiency**:
  - The automated test suite contains 18 test files and 175 tests.
  - `test/scalability.test.ts` ingests 100,000 activity sessions, 10,000 checkpoints, and 10,000 attachments in temporary SQLite databases.
  - On the test workstation (5400 RPM mechanical HDD), running all 18 test suites in parallel causes extreme disk head contention. Vitest executes `scalability.test.ts` in 117–135 seconds, dangerously brushing against or exceeding the default 120,000ms test runner timeout.
  - When run standalone, `test/scalability.test.ts` passes cleanly in ~64 seconds.
- **Impact**:
  - False-positive CI/CD timeouts and developer friction when executing `npm test` on mechanical storage.
- **Root Cause**:
  - `package.json` runs `"test": "vitest run"` across all files indiscriminately, mixing lightweight 50ms unit tests with a heavy 100k-record scalability benchmark.
- **Recommended Remediation (Milestone 7 Phase 2)**:
  - In `resumecue/package.json`, split scripts into:
    - `"test"` / `"test:unit"`: `vitest run --exclude **/*.bench.ts --exclude **/scalability.test.ts` (~40s execution)
    - `"test:bench"`: `vitest run test/scalability.test.ts`
    - `"test:all"`: `vitest run`

---

### GAP-05: Incomplete User-Visible Branding Migration (Phase 2 Rebranding)
- **Priority**: **P2 (Medium)**
- **Category**: Visual & Brand Inconsistency
- **Affected Subsystem**: Packaging, UI Header, Installer, Extension Manifest
- **Observed Deficiency**:
  - The project was officially renamed from "ResumeCue" to "Reflow".
  - In Milestone 6, backend manifests and backup files were updated to accept both "Reflow" and "ResumeCue".
  - However, user-visible strings throughout the application still read "ResumeCue":
    - Window title: `ResumeCue` (`src/main/index.ts` line 49)
    - UI header brand text: `ResumeCue` (`src/renderer/src/App.tsx` line 183)
    - Sidebar version badge: `M4` (`src/renderer/src/App.tsx` line 184)
    - Tray icon tooltip: `ResumeCue — Monitoring OFF` (`src/main/services/trayService.ts` line 67)
    - Installer output: `resumecue-1.0.0-setup.exe` (`electron-builder.yml`)
    - Chrome extension title: `ResumeCue Active Tab Companion` (`extensions/chrome/manifest.json`)
- **Impact**:
  - Confuses users who were promised the "Reflow" application but see "ResumeCue M4" in the UI and setup wizard.
- **Root Cause**:
  - Phase 1 migration deliberately preserved storage paths (`%APPDATA%\ResumeCue`) to avoid breaking existing databases. Phase 2 visual rebranding was deferred.
- **Recommended Remediation (Milestone 7 Phase 2)**:
  - Execute a coordinated Phase 2 rebranding: update UI text, window titles, tray tooltips, and installer product name to "Reflow" while strictly retaining `%APPDATA%\ResumeCue` directory aliasing and native messaging named pipe compatibility.

---

### GAP-06: In-Memory Checkpoint Filtering Rather Than SQLite Search
- **Priority**: **P2 (Medium)**
- **Category**: Performance & Scalability
- **Affected Subsystem**: Renderer (`src/renderer/src/components/CheckpointsView.tsx`)
- **Observed Deficiency**:
  - In `CheckpointsView.tsx` line 25:
    ```typescript
    const filtered = checkpoints.filter((cp) =>
      cp.content.toLowerCase().includes(searchTerm.toLowerCase())
    )
    ```
  - Reflow loads all checkpoints into React state (`setCheckpoints(records)`) and executes text filtering directly in JavaScript memory on every keystroke.
- **Impact**:
  - Acceptable for 20–50 checkpoints. For an active power user with 2,000 checkpoints containing voice memos and screenshot metadata, loading all rows into the renderer heap causes garbage collection pauses and typing lag.
- **Root Cause**:
  - Implemented as a rapid client-side filter during Milestone 2.
- **Recommended Remediation (Milestone 7 Phase 2)**:
  - Leverage SQLite's indexed search with a debounced backend query in `checkpointRepository.ts` (`searchCheckpoints(query, limit, offset)`).

---

### GAP-07: Zero Automated Component / Renderer Test Coverage
- **Priority**: **P2 (Medium)**
- **Category**: Missing Automated Coverage
- **Affected Subsystem**: Test Harness (`resumecue/test/`)
- **Observed Deficiency**:
  - All 18 existing test suites test Electron main process services, repositories, IPC contracts, and security rules.
  - There are **zero React Testing Library, Playwright, or Spectron tests** for the renderer UI.
  - UI components like `CheckpointModal.tsx`, `AudioPlayer.tsx`, `RegionSelector.tsx`, `DashboardView.tsx`, and `SourcePickerModal.tsx` have no automated regression coverage.
- **Impact**:
  - Future UI styling, state management refactors, or icon updates could break user interactions without failing any automated test.
- **Root Cause**:
  - Vitest was configured primarily for Node.js main process integration tests.
- **Recommended Remediation (Milestone 7 Phase 2)**:
  - Introduce `@testing-library/react` and `jsdom` into Vitest for smoke-testing critical interactive modals (`CheckpointModal`, `DeleteConfirmModal`, `SourcePickerModal`).

---

### GAP-08: WebM Opus Duration Metadata Absence in HTML5 `<audio>` Element
- **Priority**: **P2 (Medium)**
- **Category**: Usability & Multimedia Handling
- **Affected Subsystem**: Renderer (`src/renderer/src/components/AudioPlayer.tsx`, `CheckpointModal.tsx`)
- **Observed Deficiency**:
  - When recording audio via Chromium's `MediaRecorder` with `audio/webm;codecs=opus`, Chromium streams raw audio chunks without writing the final EBML `Duration` header tag to the container.
  - When `AudioPlayer.tsx` mounts the `<audio>` tag pointing to `resumecue-media://attachment/<id>`, `audio.duration` initially reports `Infinity` or `NaN` until the user presses play and the stream reaches EOF.
- **Impact**:
  - The audio seek bar may display `0:00 / 0:00` or an inaccurate progress slider until playback starts.
- **Root Cause**:
  - Standard Chromium MediaRecorder behavior for streaming WebM recordings.
- **Recommended Remediation (Milestone 7 Phase 2)**:
  - Pass the known `durationMs` stored in the SQLite `attachments` table directly as a prop to `AudioPlayer.tsx`, overriding the uninitialized `<audio>` element duration until playback metadata stabilizes.

---

### GAP-09: Lack of Table Virtualization for Large Datasets
- **Priority**: **P3 (Low)**
- **Category**: Performance Polish
- **Affected Subsystem**: Renderer (`src/renderer/src/components/ActivityView.tsx`)
- **Observed Deficiency**:
  - `ActivityView` renders plain HTML `<tr>` elements mapped directly from the `sessions` state array.
  - If a user increases the page size to 500 or 1,000 rows, rendering hundreds of unvirtualized DOM nodes causes layout thrashing and choppy scrolling.
- **Impact**:
  - Scroll stutter on low-spec hardware when viewing large unpaginated tables.
- **Recommended Remediation**:
  - Integrate virtualized table scrolling (e.g. `@tanstack/react-virtual`) when building Milestone 7 Phase 2 pagination.

---

### GAP-10: Windows Explorer Crash & Taskbar Icon Re-creation (`TaskbarCreated`)
- **Priority**: **P3 (Low)**
- **Category**: Platform Edge Case
- **Affected Subsystem**: Main (`src/main/services/trayService.ts`)
- **Observed Deficiency**:
  - In `TrayService.ts`, the tray icon is created during app startup.
  - If Windows Explorer crashes or is restarted (`Stop-Process -Name explorer -Force`), the Windows taskbar notification chevron is recreated and destroys existing tray icons.
  - Applications must listen for the registered Windows message `TaskbarCreated` to recreate their tray icon.
- **Impact**:
  - If a user's Windows shell restarts, the Reflow tray icon disappears, requiring the user to relaunch Reflow to get the tray icon back.
- **Recommended Remediation**:
  - In `TrayService`, register a hook for Windows `TaskbarCreated` or verify tray presence on focus.

---

### GAP-11: Outdated Sidebar Version Badge Displays "M4"
- **Priority**: **P3 (Low)**
- **Category**: Visual Polish
- **Affected Subsystem**: Renderer (`src/renderer/src/App.tsx`, line 184)
- **Observed Deficiency**:
  - The brand header in the sidebar currently hardcodes:
    ```tsx
    <div className="brand-name">
      ResumeCue
      <span className="brand-badge">M4</span>
    </div>
    ```
  - The application is currently completing Milestone 6 and 7, but the badge still displays "M4" (Milestone 4: Voice Notes + Screenshots).
- **Impact**:
  - Visual confusion for testers and reviewers.
- **Recommended Remediation**:
  - Update badge to dynamic version (`v1.0.0` or `Beta`) pulled from `appInfo.version`.

---

### GAP-12: Unsigned Windows NSIS Installer SmartScreen Warning
- **Priority**: **P3 (Low)**
- **Category**: Release & Distribution
- **Affected Subsystem**: Packaging (`resumecue/electron-builder.yml`)
- **Observed Deficiency**:
  - NSIS installer generation completes with warning: `no code signing certificate configured, signing is skipped`.
  - When running `resumecue-1.0.0-setup.exe` on a fresh Windows machine, Windows SmartScreen presents an "Unknown Publisher" warning modal.
- **Impact**:
  - Requires users to click "More info" -> "Run anyway" during installation.
- **Recommended Remediation**:
  - Acquire an Authenticode code signing certificate (EV or standard) prior to commercial public distribution. Normal and expected for internal beta testing.

---

## 4. Priority Breakdown & Implementation Matrix

| Priority | Issue Count | Defect IDs | Primary Impact Area |
|---|---|---|---|
| **P0: Critical** | **0** | None | Zero active data loss or security breaches |
| **P1: High** | **3** | GAP-01, GAP-02, GAP-03 | Missing analytics view, hidden interruption history, unpaginated activity table |
| **P2: Medium** | **5** | GAP-04, GAP-05, GAP-06, GAP-07, GAP-08 | Test runner timeouts on HDD, rebranding cohesion, in-memory filtering, missing UI tests, WebM audio duration |
| **P3: Low** | **4** | GAP-09, GAP-10, GAP-11, GAP-12 | DOM virtualization, Explorer restart tray hook, "M4" badge, SmartScreen certificate |
| **Total** | **12** | | |

