# REZPAD — STITCH UI/UX IMPLEMENTATION MAPPING AUDIT & PLAN
**Baseline Branch:** `main`  
**Verified Commit:** `f5e30de7d12088a27a24e10f7fdeb62f4892265f` (tag `m23.1-taskbarfix-qa-pass`, annotated tag object `2df3c07d95e8e92471e6ac4d01d00bf075615218`)  
**Product:** RezPad (*"Pick up where you left off."*) — Local-First Windows Desktop Context Recovery  
**Audit Scope:** Pre-implementation mapping of the 6 reviewed Stitch screens (`stitch_rezpad_desktop_ui_redesign`) against the verified M23.1 Electron/React/TypeScript codebase.  
**Authorization Gate:** Pre-implementation audit and staged plan **only**. Zero application source files (`src/`), styles, schemas, IPC channels, configs, or user data have been modified.

---

## 1. Repository Baseline Status (Verified Facts)

- **Branch:** `main`
- **Current HEAD:** `f5e30de7d12088a27a24e10f7fdeb62f4892265f`
- **Expected Commit Ancestor Check:** `git merge-base --is-ancestor f5e30de7d12088a27a24e10f7fdeb62f4892265f HEAD` exited `0` (exact match).
- **Expected Tag Verification:** Annotated tag `m23.1-taskbarfix-qa-pass` exists (`2df3c07d95e8e92471e6ac4d01d00bf075615218`) and dereferences via `^{commit}` directly to `f5e30de7d12088a27a24e10f7fdeb62f4892265f`.
- **Starting Working Tree (`git status --short --untracked-files=all`):** Clean (no modified tracked files, no untracked files prior to authoring this audit document; no user work in progress to preserve/stash).
- **Package Scripts (`resumecue/package.json`):**
  - `typecheck`: `npm run typecheck:node && npm run typecheck:web`
  - `lint`: `eslint --cache .`
  - `test`: `vitest run`
  - `build`: `npm run typecheck && electron-vite build`
  - `dev` / `start`: `electron-vite dev` / `electron-vite preview`
  - `build:unpack` / `build:win`: `npm run build && electron-builder --dir|--win`
- **Baseline Verification Results (Read-Only Run):**
  - `npm run typecheck`: **PASS** (`0` errors across `tsconfig.node.json` and `tsconfig.web.json`).
  - `npm run lint`: **PASS** (`0` errors, `894` pre-existing Prettier formatting warnings; `.eslintcache` is ignored in root `.gitignore`).
  - `npm test`: **`23 / 24` test files passed (`319 / 320` tests passed)**. Single failure: `test/scalability.test.ts:8` SLA assertion (`metrics.dbInitMs` measured `6246.70ms` vs `< 5000ms` threshold while running under concurrent baseline checks; all functional, privacy, IPC, backup, lightbox, region capture, recovery, and native host suites passed). *Note:* `vitest.config.ts` runs in `environment: 'node'` (`fileParallelism: false`); zero React Testing Library / jsdom DOM component tests exist today.
- **Documentation Location & Collision Check:** Existing milestone reports live in `C:\Users\Admin\Desktop\ResumeCue\docs\`. Confirmed non-existence before creation: `docs\REZPAD_STITCH_IMPLEMENTATION_MAPPING_AUDIT.md`, `REZPAD_STITCH_IMPLEMENTATION_MAPPING_AUDIT.md`, `docs\REZPAD_STITCH_IMPLEMENTATION_REPORT.md`, `docs\REZPAD_STITCH_MANUAL_QA_CHECKLIST.md` all tested `False`.

---

## 2. Application Architecture & Non-Negotiable Contracts

### UI Entry & Shell
- **Main Window (`resumecue/src/main/index.ts:108-187`):** Native Windows frame (`1120 × 780`, `minWidth: 940`, `minHeight: 650`, `autoHideMenuBar: true`, `backgroundColor: '#17191F'`, unpacked `icon.ico`, Win32 `AppUserModelId` `'com.resumecue.app'` packaged / `'com.resumecue.app.dev'` dev).
- **Renderer Entry (`resumecue/src/renderer/src/main.tsx`):** Hash check `#region-overlay` -> `<RegionOverlayApp />` (standalone transparent capture window); default -> `<App />`.
- **Renderer Root (`resumecue/src/renderer/src/App.tsx`):** Fixed `234px` left sidebar (brand + `v1.0.0` badge + tagline `"Pick up where you left off."`, 5 workspace tabs `'dashboard' | 'activity' | 'checkpoints' | 'analytics' | 'settings'`, `100% Local & Private` footer card) + `56px` `.app-header` (page title/subtitle + `<MasterSwitch />`) + active tab view + root-mounted global modals (`CheckpointModal`, `ViewCheckpointModal`, `DeleteConfirmModal`).
- **Styling & Icons:** Vanilla CSS (`resumecue/src/renderer/src/assets/base.css` + `main.css`), bundled M23.1 PNG brand marks (`rezpad-mark.png`, `rezpad-logo.png`), inline SVG components (`Icons.tsx`). Zero bundled `.woff/.ttf/.otf` font files exist in `src/` or `resources/`. Renderer CSP in `index.html:11` enforces `default-src 'self'`.

### Protected Contracts (Remain Untouched)
`com.resumecue.app`, `com.resumecue.native_host`, `mckmebgbfmfijinodnhamikhjcmgogdf`, `resumecue.exe`, `resumecue-host.exe`, `resumecue-media://`, `\\.\pipe\resumecue-native-messaging`, `resumecue:*` (`IPC_CHANNELS`), `ResumeCueAPI` / `window.resumeCue`, `resumecue.db` (SQLite schema v5), `%APPDATA%\ResumeCue`, `%APPDATA%\ResumeCue\attachments\`, `deleteAppDataOnUninstall: false`, backup `.rcbackup` compatibility (RezPad / Reflow / ResumeCue).

---

## 3. Six-Screen Stitch Mapping (`stitch_rezpad_desktop_ui_redesign`)

| # | Stitch Reference File | Target RezPad Component(s) | State / Data Owner & IPC / Service Source | Verified Parity Gaps & Constraints |
|---|---|---|---|---|
| **1** | `dashboard_monitoring_off/code.html` | `App.tsx`, `MasterSwitch.tsx`, `DashboardView.tsx`, `CheckpointCard.tsx` | `App.tsx` (`status`, `checkpoints` via `getMonitoringStatus`, `getCheckpoints`); `DashboardView.tsx` (`liveActivity` via `getCurrentActivity` + `onActivityUpdated`, `recoveryContext` via `getRecoveryContext` + `onRecoveryTriggered`, 1s ticker). | **Critical privacy-gate mismatch:** Stitch enables header `"New checkpoint"` button (`L167`) & displays `"Manual capture (always available) — Create checkpoints anytime... do not require monitoring"` (`L202-228`). Actual backend (`monitoringService.ts:143`, `checkpointService.ts:63,159`, `checkpointPrivacy.test.ts:54-80`) **throws `PrivacyGateError`** when creating/editing checkpoints or capturing media while Monitoring is OFF. Keep disabled guards & accurate copy! Stitch header also omits the live interactive `<MasterSwitch />` toggle; **Recommendation:** preserve `<MasterSwitch />` in header styled cleanly alongside Stitch's status badge aesthetics. |
| **2** | `dashboard_welcome_back_recovery/code.html` | `DashboardView.tsx`, `RecoveryBanner.tsx` | `DashboardView` state `recoveryContext`; `RecoveryBanner` (`dismissRecovery`, `openSafeUrl`, `excludeRecoveryItem`, `getAttachmentData`, `resumecue-media://`) backed by `ContextRecoveryService` & `SessionReconstructionService`. | Stitch adds a right-hand quick timeline + recent checkpoints 2-col layout below the recovery banner, and a clean 3-tile pre-away summary (`Last active window` [`Recorded`], `Last browser tab` [`Recorded (Chrome)`], `Work session` [`Grouped`]) + explicit unobscured away gap notice (`"PC locked — no activity recorded during absence"`). Stitch **omits** RezPad's existing per-tab `Reopen`/`Copy`/`Exclude (×)`, `Evidence Quality` badge, staleness warnings, collapsible chronological timeline, inline `AudioPlayer`, and screenshot Lightbox thumbs—**all existing features must remain accessible**. Note: Dashboard currently shows 4 redundant monitoring banners (`MasterSwitch`, `dashboard-summary-strip`, `notice-banner`, `inline-requirement-notice`)—consolidating these resolves banner fatigue cleanly. |
| **3** | `activity_timeline_work_sessions/code.html` | `ActivityView.tsx` | Local state in `ActivityView` (`viewMode`: `'log' | 'sessions' | 'recovery'`; `sessions`, `totalCount`, `workSessions`, `recoveryHistory`, `inspectedRecovery`, `interruptions`, `liveStatus`, `lastBrowserSession`; `searchQuery` 200ms debounce, `selectedSource`, `selectedDateFilter`: `'all' | 'today' | 'yesterday'`, `page` 50/p vs 15/p). | **Behavior/Layout differences:** Stitch offers a `Last 7 days` date option (`activityIpc.ts:73` only validates `'today' | 'yesterday' | undefined`), a sticky right sidebar showing `Work sessions` accordions & `Recovery history` beside `Activity Log`, and hides live desktop/browser status cards cleanly. Actual `ActivityView` puts `Activity Log | Work Sessions | Recovery History` as 3 mode tabs over full width (keeping table columns legible at `940×650`!). **Verified bug fixed in redesign:** `ActivityView:1213` uses `.pagination-controls` instead of `.pagination-bar` (`line 922`), and `.activity-view-container` lacks `max-width: 1280px`. |
| **4** | `checkpoints_create_modal/code.html` | `CheckpointsView.tsx`, `CheckpointCard.tsx`, `CheckpointModal.tsx` (+ existing unmocked `ViewCheckpointModal`, `DeleteConfirmModal`, `SourcePickerModal`, `ScreenshotLightbox`, `RegionSelector`, `RegionOverlayApp`) | `App.tsx` holds `checkpoints` CRUD (`createCheckpoint`, `updateCheckpoint`, `deleteCheckpoint`, `onTriggerQuickCheckpoint`), `CheckpointsView` filters `cp.content`; `CheckpointModal` handles `MediaRecorder`, `SourcePickerModal`, `AudioPlayer`, existing/pending attachments. | **Schema & UX differences:** Stitch shows a separate `"Checkpoint title"` input + `"Context notes"` textarea (`L303-312`), whereas SQLite `checkpoints` table & `Checkpoint` interface (`types.ts:35-42`) have **no `title` column** (single `content: string`). **Safe Category A/B adaptation:** derive a crisp first-line/summary heading visually on cards while retaining the single textarea in `CheckpointModal`! Stitch modal shows `Full screen` & `Select region` as direct buttons rather than opening `SourcePickerModal` (which also includes `Application Window` + multi-display selection & preview—keep `SourcePickerModal`!). Stitch also shows `"Ctrl+Enter to save · Esc"` hint; adding optional `Ctrl+Enter` submit (safe Category B keyboard enhancement) fits cleanly, alongside preserving Monitoring-OFF read/delete rules. |
| **5** | `analytics_reports/code.html` | `AnalyticsView.tsx` | `AnalyticsView` loads `getAnalyticsSummary()` -> `ActivityRepository.getAnalyticsSummary()` (`activityRepository.ts:332-612`). | **Data-scope mismatch:** Stitch shows `Today | Last 7 days | Last 30 days` filter buttons, 7-day sums (`28h 42m`, `19 Work sessions`, `14 Context recoveries`, `11 Checkpoints`), a 7-bar daily column chart, and `Top applications`. Actual backend `GET_ANALYTICS_SUMMARY` takes **no parameters** and returns: **Today-only KPIs** (`todayActiveMs`, `todaySessionsCount`, `todayInterruptionCount`, `averageAwayDurationMs`), **all-time** `topApplications` (top 5) + `topDomains` (top 5 — absent from Stitch!), and **7-day rolling** `dailyStats` (`activeMs`, `checkpointCount`, `interruptionCount`). Keep all real backend metrics accurately labeled by their true scope, render the clean 7-day vertical column chart from `dailyStats` + both `Top Applications` & `Top Domains` + 7-day breakdown table + loading/error states, and do **not** invent unimplemented `Last 30 days` filtering! |
| **6** | `settings_privacy/code.html` | `SettingsView.tsx` | `SettingsView` (`getAppInfo`, `getCurrentActivity`, `onExtensionStatusChanged`, `getShortcutConfig`, `setShortcutConfig`, `getUserSettings`, `setUserSettings`, `exportBackup`, `importBackup`). | **Major fabricated-settings gap (Category D):** Stitch includes controls/data that **do not exist** in RezPad: `Polling interval` (30s/60s vs actual 1s `WindowsTrackerService`), `Skip Incognito / InPrivate`, `Excluded executables` (`1Password.exe`, `KeePassXC.exe`, `CredentialUIBroker.exe`), `Launch on startup`, static `<kbd>Ctrl+Shift+R</kbd>` (actual default is editable `CommandOrControl+Alt+Shift+S`), fake `142 MB` DB size / `Today, 08:30` backup time / `.zip` filename (actual is `.rcbackup`), and 4 bulk destructive buttons (`Clear Activity`, `Delete Checkpoints`, `Delete Attachments`, `Reset Application Data`). **Must implement Stitch's clean 2-column visual card organization strictly over RezPad's REAL settings** (Threshold, Notifications, Close-to-Tray, Backup `.rcbackup` Export/Restore, Editable Global Shortcut, Chrome Extension w/ real IDs & copy buttons, Privacy Charter, AppInfo). |

*(Note: Stitch's uploaded preview PNG `image_70f1cf.png/screen.png` depicts an unrelated generic mood-board ("Stay on Track Today", user avatar "Kate Schowalter") and does NOT override RezPad's product rules or 6 Stitch HTML specs.)*

---

## 4. Shared Component Mapping

| UI Concept | Existing Implementation (`src/renderer/src/`) | Stitch Pattern / Target Action |
|---|---|---|
| **Shell, Sidebar, Header** | `App.tsx`, `MasterSwitch.tsx`, `Icons.tsx` (`LogoIcon` `rezpad-mark.png`) | Keep M23.1 `LogoIcon` PNGs (do NOT replace with Stitch placeholder `R` SVG). Apply `#1B1C21` rail (`234px`) + `#15161A` canvas + `56px` `#1B1C21` header, left amber active indicator bar, subtle `.nav-live-dot`, `.nav-counter`, styled `<MasterSwitch />` pill. |
| **Buttons & Icon Buttons** | `.btn`, `.btn-primary`, `.btn-secondary`, `.btn-danger`, `.btn-outline-danger`, `.btn-secondary-disabled`, `.icon-action-btn` | Unify height (`32px`), radii (`6px`), `#FFB000` / `#101114` primary, `#2B2E35` / `#F0F0ED` / `#383B43` secondary, consistent disabled opacity, subtle destructive button styling using verified-contrast `--error-container` (`#410005`) / `--on-error-container` (`#FFDAD7`). |
| **Switches / Toggles** | Duplicate `.switch-control` (`MasterSwitch.tsx`, `38×20px`, green) & `.toggle-switch` (`SettingsView.tsx`, `36×20px`, amber) | Merge into one parameterized switch style supporting active green/amber accent + crisp `input:focus-visible + .switch-slider` amber outline! |
| **Cards & Section Containers** | `.section-card` (`18px 20px`) vs Activity's `.live-context-section` / `.activity-history-section` (`14px 16px`), `.stat-tile`, `.checkpoint-card`, `.dashboard-context-card` vs `.live-card` | Standardize onto `.section-card` (`#22242A`, `1px solid #383B43`, `10px`/`12px` radius) and inset deep-black `#101114` sub-wells for inner context/tab rows—eliminating `.live-card` vs `.dashboard-context-card` CSS split. |
| **Status Badges & Category Pills** | `.recovery-evidence-pill`, `.source-badge` (`.desktop`, `.browser`, `.suspend`), `.ext-status-pill`, `.badge-media`, `.milestone-badge`, `.duration-pill` | Use Stitch semantic container tokens (`--success-container`, `--info-container`, `--primary-container`, `--surface-elevated`) — removing hardcoded hexes `#7dd3fc`, `#86efac`, `#d8b4fe`. |
| **Inputs, Search, Filters, Tabs** | `.search-input-wrap` + `.search-icon-adornment` vs `.search-input-wrapper` + `.search-icon-inside`, `.filter-button-group` + `.filter-btn`, `.source-tabs` + `.source-tab-btn`, `.setting-select`, `.form-textarea` vs `.modal-textarea` | Consolidate into one `.search-input-group`, one `.segmented-tabs` (`role="tablist"` / `aria-selected`), one `.form-control` / `.form-textarea` style on `#101114` fill with `#383B43` border and `#FFB000` `:focus-visible`. |
| **Tables & Pagination** | `.sessions-table` + `.pagination-bar` (`ActivityView:922`) vs misapplied `.pagination-controls` (`ActivityView:1213`) | Unify table container borders & fix Recovery History pagination to `.pagination-bar` (`Previous` / `Next` + page summary). |
| **Modals & Confirmation Dialogs** | `CheckpointModal.tsx`, `ViewCheckpointModal.tsx`, `DeleteConfirmModal.tsx`, `SourcePickerModal.tsx`, `ScreenshotLightbox.tsx`, `RegionSelector.tsx` | Elevate onto `#2B2E35` (`--surface-elevated`) or `#22242A` cleanly with `#101114/80` backdrop, shared keyboard Escape + focus-trap + `aria-labelledby` hook. Preserve `DeleteConfirmModal` exact confirmation safety. |
| **Empty / Loading / Error / Alerts** | `.empty-state-box`, `.activity-empty-state`, `.alert-box` (`.alert-warning`, `.alert-danger`, `.alert-success`, `.alert-info`, duplicate `.alert-box.error`) | Standardize `.alert-box` modifiers + crisp empty/loading/error cards across Analytics, Activity, Checkpoints, Dashboard, Modals. Add missing initial loading & IPC error UI to `AnalyticsView`. |
| **Media Components** | `AudioPlayer.tsx`, `ScreenshotLightbox.tsx`, `RegionSelector.tsx` / `RegionOverlayApp.tsx` | Restyle tokens cleanly; add `aria-label` to `AudioPlayer` range scrubber; keep `RegionSelector` coordinate math and `lightboxZoom.ts` pan/zoom math 100% untouched. |
| **Tooltips** | Native `title="..."` attributes across buttons, timestamps, and truncated window/URL strings. | Keep native `title` tooltips (zero added JS tooltip dependency or hover overhead), ensure clean truncation contrast. |

---

## 5. CSS Architecture Audit Findings (Verified Current Source)

- **File Sizes & Imports:** `base.css` (70 lines) imported by `main.css` (**4,286 lines**).
- **Verified Defects Confirmed in Current CSS:**
  1. `base.css:12` sets `font-weight: 400;` on universal `*`, silently stripping bold weight from native `<strong>` / `<b>` tags unless re-declared per selector (`main.css` only has `38x font-weight: 500` and `14x font-weight: 600`).
  2. `base.css:22` sets `font-size: 13px` root body, while `main.css` scatters **14 un-tokenized font-size values** (`9.5px` 2x, `10px` 10x, `10.5px` 11x, `11px` 57x, `11.5px` 29x = **109 rules `<=11.5px`**) + one broken `0.75rem` rule (`9.75px` computed!) at `main.css:3707`.
  3. **Current Contrast Fail:** `--text-muted` (`#7C8598`) fails `4.5:1` on current surfaces (`4.39:1` on `#1D2028`, `3.97:1` on `#242833`, `3.56:1` on `#2B303C`).
  4. **Stitch Palette Verified Contrast (Exact Relative Luminance Math):**
     - `#F0F0ED` on `#101114..#2B2E35`: **16.53:1 – 11.90:1**
     - `#D0D1D0` on `#101114..#2B2E35`: **12.33:1 – 8.88:1**
     - `#9099AC` on `#101114..#2B2E35`: **6.60:1 – 4.75:1** (passes `4.5:1` across all 5 surfaces!)
     - `#101114` on `#FFB000`: **10.30:1**
     - **Important Warning on `#EF5A5A`:** `#EF5A5A` foreground over `#2B2E35` (`surface-elevated`) drops to **`4.07:1` (`< 4.5:1`)**! Over `#2B2E35` or alert containers, destructive text must use `--on-error-container` (`#FFDAD7` on `#410005` = **`13.25:1`**) or `#F87171` (`4.77:1` on `#2B303C`).
  5. **Container & Breakpoint Drift:** `.activity-view-container` (`main.css:3082`) lacks `.content-scrollable`'s `max-width: 1280px`; 6 conflicting `@media` breakpoints exist (`1100px`, `1050px`, `1000px`, `980px`, `960px`, `900px`) plus duplicate class definitions (`.recovery-thumb-img` at `2455` & `3986`; `.analytics-grid` vs `.analytics-metrics-grid`).
  6. **Font Availability:** Neither `Space Grotesk`, `Geist`, nor `Space Mono` is bundled locally; external Google Fonts `<link>` CDN tags from Stitch HTML **must not** be added (`default-src 'self'`). Configure `'Space Grotesk', 'Segoe UI Variable Display', 'Segoe UI', sans-serif`, `'Geist', 'Segoe UI Variable Text', 'Segoe UI', ...`, and `'Space Mono', 'Cascadia Code', ui-monospace, ...` cleanly with zero network requests.

---

## 6. Accessibility Audit Findings (Verified Current Source)

Every issue flagged by prior inspection was re-verified against current TSX/CSS:
1. **Global `user-select: none` (`base.css:27`):** `0` `user-select: text` rules exist in `main.css`. Users cannot select/copy checkpoint prose, error alerts, paths, URLs, or Extension IDs/Named Pipes. **Fix:** Keep `user-select: none` on chrome/buttons (`sidebar`, `nav`, buttons, switches) and apply `user-select: text` explicitly to notes, tables, URLs, paths, errors, and technical `<code>` blocks.
2. **Invisible Switch Focus (`main.css:396-400, 1310-1314`):** `.switch-control input` & `.toggle-switch input` hide `<input>` at `width: 0; height: 0; opacity: 0;` with zero `:focus-visible + .*-slider` rule.
3. **`SourcePickerModal.tsx` Keyboard Gaps:** Missing `Escape` keydown listener completely; `.source-grid-item` (`L416, 458`) sets `role="button" tabIndex={0} onClick` without `onKeyDown`; `.display-card` (`L514`) has `onClick` with no `role`, `tabIndex`, or keyboard handler.
4. **Other Non-Semantic Click Targets:** `CheckpointCard.tsx:34` (`<div className="checkpoint-card" onClick>`), `CheckpointModal.tsx:712,752` (`<img onClick>`), `ViewCheckpointModal.tsx:140` (`<div onClick>`), `ActivityView.tsx:1261` (`<div className="section-header" onClick>` wrapping `<button aria-expanded>`).
5. **Missing Accessible Labels:** `SettingsView.tsx:258` (`<select>`), `288 & 310` (checkboxes), `ActivityView.tsx:736` (search `<input>`), `CheckpointsView.tsx:73` (search `<input>`), `AudioPlayer.tsx:208` (range scrubber `<input type="range">`).
6. **Modal ARIA & Focus Management:** All modals (`CheckpointModal`, `ViewCheckpointModal`, `DeleteConfirmModal`, `SourcePickerModal`, `ScreenshotLightbox`, `RegionSelector`) render `role="dialog" aria-modal="true"`, but lack `aria-labelledby`, focus trapping (`Tab` escapes behind backdrop), and focus restoration to invoking element on close.
7. **Small-Window & Status Redundancy:** At `940×650` (`706px` main area), Activity 5-column table squeezes context and RecoveryBanner `3×260px` grid wraps unevenly; Dashboard stacks 4 monitoring banners pushing checkpoints below the `780px` fold.

---

## 7. Data, Recovery, Analytics & Destructive-Action Verification

### Verified Data Sources & Honest Recovery Rules
- **Recorded directly:** Desktop `ActivitySession` (`applicationName`, `processName`, `processId`, `executablePath`, `windowTitle`, `startedAt`, `endedAt`) polled every `1000ms` via `WindowsTrackerService` (`GetWindowsProvider` / `get-windows`); Browser `ActivitySession` (`browserName`, `tabTitle`, sanitized `url` w/o query/hash) via Chrome MV3 extension + Native Host pipe when Chrome is foreground; manual `Checkpoint` (`content`, audio WebM/OGG/MP4, PNG screenshots); `InterruptionPeriod` (`idle` / `locked` / `suspend`).
- **Grouped / Reconstructed:** `SessionReconstructionService` groups activity steps using explicit thresholds (`MAX_ACTIVITY_GAP_MS = 10m`, `MICRO_SWITCH_THRESHOLD_MS = 10s`, `DUPLICATE_EVENT_WINDOW_MS = 2s`) and deduplicates overlapping desktop+browser wall time (`mergeOverlappingIntervalsMs`).
- **Inferred / Linked:** `ContextRecoveryService` links checkpoints (`workSessionId` match or temporal lookback prior to interruption -> `'direct' | 'nearby'`), computes `evidenceQuality` (`strong | partial | minimal | empty`, `isStale` warnings), excludes hidden recovery items via `excludedItemKeys`, and persists `dismissedAt` (`dismissRecovery` hides banner without deleting activity/checkpoint records).
- **Never Recorded (Must Never Appear in UI):** Keystrokes, typed content, clipboard history, passwords, screen pixels outside explicit manual screenshot/region captures, terminal commands (only window title!), arbitrary page DOM/contents, Chrome Incognito exclusion rules, or excluded `.exe` blocklists.

### Verified Analytics Calculations (`activityRepository.ts:332-612`)
- `todayActiveMs` & `dailyStats[i].activeMs`: 7 local calendar buckets (`[today-6d..today]`), using `COALESCE(ended_at, last_seen_at, started_at)` clipped & merged via `mergeOverlappingIntervals` (no double-counting concurrent desktop+browser intervals).
- `todaySessionsCount`: Count of `activity_sessions` overlapping today's local calendar window.
- `todayInterruptionCount` & `averageAwayDurationMs`: Today-scoped `interruption_periods` (`AVG(CASE WHEN duration_ms > 0 THEN duration_ms END)`).
- `topApplications` & `topDomains`: **All-time SQL sums** across desktop `application_name` (`source_type = 'desktop'`) and normalized browser URL hostnames (`source_type = 'browser'`, stripping `www.`), limited to top 5 each, percentages computed within each medium separately.

### Verified Destructive-Action Semantics
- **Checkpoint Delete (`checkpointService.ts:220-225`):** Calls `_attachmentService.deleteCheckpointAttachments(id)` (`attachmentRepo.deleteByCheckpointId(id)` + `unlinkSync` on every attachment file) BEFORE `checkpointRepo.delete(id)`. **Yes — deleting a checkpoint removes all associated attachment files and DB rows cleanly.**
- **Single Attachment Delete (`attachmentService.ts:517-535`, `mediaIpc.ts:112-117`):** Deletes DB row via `attachmentRepo.delete(id)` and unlinks physical file via `unlinkSync`. **Leaves zero orphaned DB references.**
- **Backup Restore (`backupService.ts`):** Validates `.rcbackup` checksums & SQLite integrity in staging, snapshots current state for transactional rollback, and replaces live DB/attachments.
- **Unimplemented Stitch Danger Zone Actions (`Clear Activity`, `Delete Checkpoints` bulk, `Delete Attachments` bulk, `Reset Application Data`):** Confirmed **absent** across `src/main/`, `src/preload/`, and `src/shared/types.ts` (zero IPC channels or backend handlers).

---

## 8. Change Classification & Unresolved Owner Decisions

| Category | Scope of Changes | Plan Decision |
|---|---|---|
| **A. Visual-Only** | Black Graphite & Signature Amber color tokens (`#101114`..`#383B43`, `#F0F0ED`, `#D0D1D0`, `#9099AC`, `#FFB000`, `#34D399`, `#EF5A5A`/`#FFDAD7`, `#7DD3FC`); clean 6-step typography scale (`base.css` `* { font-weight: 400 }` fix, removing `<12px` drift & `0.75rem`); spacing/radius consistency; SVG brand-safe icon/button/card/table/modal/chart styling; deduplicating `main.css`; preserving `LogoIcon` PNGs & zero CDN links. | **Implement across Stages 1–8** |
| **B. Component UX & Accessibility** | Consolidate Dashboard redundant status chrome into calm Readiness bar; refactor `RecoveryBanner` hierarchy while keeping Reopen/Copy/Exclude/Audio/Thumbs/Timeline; unify `.content-scrollable` (`1280px`) & `.pagination-bar` on `ActivityView`; extract isolated `<ElapsedTimer />`; settings visual grouping + Copy buttons for real IDs/Named Pipe; Analytics 7-day bar chart from real `dailyStats` + loading/error UI; full keyboard/ARIA/focus-ring/focus-trap fixes + scoped `user-select: text`. | **Implement across Stages 1–10** |
| **C. Narrow Justified Renderer Behavior** | (1) `SourcePickerModal`: add `Escape` close + Enter/Space activation on `.source-grid-item` / `.display-card`; (2) `CheckpointModal`: optional `Ctrl+Enter` form submit shortcut & optional visual first-line headline derivation in `CheckpointCard` display (read-only formatting, zero schema change); (3) `SettingsView`: clipboard Copy feedback for Extension ID / Host ID / Named Pipe. | **Implement carefully with tests** |
| **D. Prohibited / Out-of-Scope** | (1) Enabling checkpoint/audio/screenshot creation when Monitoring is OFF; (2) Removing `<MasterSwitch />` from `.app-header`; (3) Adding `Clear Activity`, bulk `Delete Checkpoints`/`Attachments`, `Reset Application Data`, `Polling interval`, `Skip Incognito`, `Excluded executables`, `Launch on startup`, or `30-day` Analytics SQL queries; (4) Adding a `title` column to SQLite; (5) Altering `RegionSelector` crop math or `backupService`/IPC/extension contracts. | **Do NOT implement unless separately approved** |

### Open Questions for Owner Sign-Off Before Editing Code
1. **Header Controls:** Keep live interactive `<MasterSwitch />` in `.app-header` (styled as a crisp Stitch status-toggle pill) so Monitoring ON/OFF remains one click from every page, and optionally place a Monitoring-gated `+ New checkpoint` secondary button next to it (matching Stitch header)?
2. **Monitoring-OFF Dashboard:** Because backend `PrivacyGateError` strictly blocks creating/editing checkpoints & capturing media when Monitoring is OFF, confirm keeping Stitch's cleaner Dashboard Monitoring-OFF visual layout while displaying **accurate disabled-until-monitoring-ON copy** (never claiming manual capture works while OFF).
3. **Settings Danger Zone & Extra Stitch Controls:** Confirm **omitting** Stitch's unimplemented controls (`Clear Activity`, bulk deletes, `Reset App Data`, `Polling interval`, `Incognito`, `Excluded apps`, `Startup`) so zero fake/non-functional UI appears in Settings.
4. **Analytics View:** Confirm replacing current plain `AnalyticsView` layout with Stitch's visual design driven by **real existing metrics** (`Today` KPIs + `7-Day` vertical column chart from `dailyStats` + `Top Applications` & `Top Browser Domains` + `7-Day Table`), **without** adding fake `Last 30 days` filter buttons.
5. **Checkpoint Cards Headline:** Approve deriving a clean single-line visual display heading from the first line of `checkpoint.content` (or attachment summary when content is empty) in `CheckpointCard` without changing SQLite schema or `CheckpointModal`'s single textarea.

---

## 9. Planned Ten-Stage Implementation Sequence

| Stage | Target Files & Scope | Per-Stage Verification |
|---|---|---|
| **Stage 1: Shared Tokens & Shell Base** | `base.css`, `main.css` (`:root`, typography, focus rings, radius/spacing, removal of `* { font-weight: 400 }`, scoped `user-select: text`, semantic Black Graphite/Amber palette, accessible `#FFDAD7`/`#410005` alert contrast). | `npm run typecheck`, visual CSS parse/lint check, contrast math audit. |
| **Stage 2: Sidebar & Header** | `App.tsx`, `MasterSwitch.tsx`, `main.css` (234px `#1B1C21` rail w/ official `LogoIcon`, amber active bar, `100% Local & Private` `%APPDATA%\ResumeCue` footer, 56px header w/ unified focus-visible switch pill). | `typecheck`, `lint`, verify 5 nav routes & `MasterSwitch` focus ring at `1120×780` & `940×650`. |
| **Stage 3: Dashboard (Monitoring OFF)** | `DashboardView.tsx`, `main.css` (calm compact Readiness card replacing redundant multi-banners, accurate disabled capture guidance, 2-col recent checkpoints + activity card rhythm). | `typecheck`, `test/checkpointPrivacy.test.ts` parity check. |
| **Stage 4: Dashboard (Welcome Back Recovery)** | `RecoveryBanner.tsx`, `DashboardView.tsx`, `main.css` (2-tier recovery header w/ amber icon well, clean 3-tile `Recorded / Chrome / Grouped` summary + explicit away gap strip + preserved Reopen/Copy/Exclude/Audio/Thumbs/Timeline, 2-col timeline + checkpoints below). | `typecheck`, `test/milestone9Recovery.test.ts`, verify dismiss preserves records. |
| **Stage 5: Checkpoints & Modals** | `CheckpointsView.tsx`, `CheckpointCard.tsx`, `CheckpointModal.tsx`, `ViewCheckpointModal.tsx`, `DeleteConfirmModal.tsx`, `SourcePickerModal.tsx`, `ScreenshotLightbox.tsx`, `AudioPlayer.tsx`, `RegionSelector.tsx` (visual polish, card typography/derived heading, shared `useDialogFocusTrap`, `SourcePickerModal` `Escape`+`Enter`/`Space`, keyboard `<button>` thumbs). | `typecheck`, `test/voiceRecording.test.ts`, `test/regionCapture.test.ts`, `test/screenshotLightbox.test.ts`. |
| **Stage 6: Activity & Work Sessions** | `ActivityView.tsx`, `main.css` (unify `.content-scrollable` 1280px, compact live indicator bar, segmented `role="tablist"`, clean search/filter toolbar w/ clear button, `.pagination-bar` fix on Recovery History, accessible accordion header). | `typecheck`, `test/activityDatabase.test.ts`, `test/milestone9Remediation.test.ts`. |
| **Stage 7: Settings & Privacy** | `SettingsView.tsx`, `main.css` (Stitch 2-col 7/5 layout over **real** settings: Idle Threshold/Notifications/Close-to-Tray, Chrome Extension w/ 1-click Copy ID/Host/Pipe, `.rcbackup` Export/Restore, Editable Global Shortcut, Privacy Charter, AppInfo). | `typecheck`, `test/m17BackupHardening.test.ts`, `test/productionQa.test.ts`. |
| **Stage 8: Analytics & Reports** | `AnalyticsView.tsx`, `main.css` (4 KPI stat tiles using real Today totals, 7-day vertical column bar chart from `dailyStats` + legend + peak highlight, Top Apps & Top Domains horizontal bars, 7-day trend table, loading/error retry states). | `typecheck`, verify calculation parity against `activityRepository.ts`. |
| **Stage 9: Accessibility & Responsive Polish** | Audit all TSX/CSS at `1120×780` & `940×650`, unify breakpoints (`1040px`, `820px`), verify every form `<label>`/`aria-label`, switch focus rings, modal traps, copyable code/errors/notes, `prefers-reduced-motion`. | Full `typecheck`, `lint`, static TSX a11y scan, contrast verification. |
| **Stage 10: Performance, Final Tests & Reports** | Isolate `<ElapsedTimer />` in `DashboardView` & `ActivityView` (stop 1s full-table/banner rerenders), prune duplicate CSS rules in `main.css`, run full `npm run typecheck && npm run lint && npm test && npm run build`, write `REZPAD_STITCH_IMPLEMENTATION_REPORT.md` & `REZPAD_STITCH_MANUAL_QA_CHECKLIST.md`. | Zero TS/lint/build errors, Vitest verification, clean report & manual QA checklist. |

---

## 10. Test Strategy

- **Automated Verification (`resumecue`):**
  - `npm run typecheck` (Node + Web TS strict check)
  - `npm run lint` (`eslint --cache .` confirming 0 errors and zero new warnings introduced)
  - `npm run build` (`electron-vite build` main/preload/renderer production bundle check)
  - `npm test` (existing 24 Vitest suites with synthetic temp DBs/mocks; extract any pure UI helper—such as first-line checkpoint title formatter or `<ElapsedTimer />` formatter—for isolated Vitest coverage if appropriate)
- **Manual Windows QA Checklist (`REZPAD_STITCH_MANUAL_QA_CHECKLIST.md`):** Because Vitest runs headless in Node without Electron/Chromium DOM rendering, interactive testing by the product owner will validate live `1120×780` & `940×650` layouts, Windows DPI scaling, keyboard Tab/Shift+Tab/Escape focus trapping across modals, `MasterSwitch` Monitoring OFF/ON gating, voice recording, region capture overlay coordinates, lock/sleep recovery banner actions, Chrome extension live sync, and `.rcbackup` export/restore flows on an isolated profile.

---

**GATE STATUS:** Ready for owner review. Awaiting explicit approval of implementation and resolution of the 5 open questions in Section 8 before modifying any application files.

