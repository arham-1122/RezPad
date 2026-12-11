# RezPad M23.1 — Manual Windows QA Checklist (Stitch Redesign)

Use this checklist when launching RezPad on Windows (`npm run dev` or an isolated QA build against a test profile) to visually and interactively verify the Stitch UI/UX redesign.

> **Reminder:** Never point test runs at your primary personal `%APPDATA%\ResumeCue` database if testing destructive backup/restore scenarios.

---

## 1. Shell, Navigation & Header
- [ ] Window opens cleanly at `1120 × 780` and resizes down to `940 × 650` without horizontal scrollbar overflow or cut-off buttons.
- [ ] Left sidebar (~`234px`, `#1B1C21`) displays the official RezPad PNG logo mark, `"RezPad"`, `"Pick up where you left off."`, concise nav items (`Dashboard`, `Activity`, `Checkpoints`, `Analytics`, `Settings`), and the bottom `Local storage only` card showing `%APPDATA%\ResumeCue`.
- [ ] Active navigation item shows the crisp `#FFB000` amber left indicator bar and readable contrast.
- [ ] Top `56px` header shows page title/subtitle on the left and the `Monitoring OFF` / `Monitoring ON` pill switch on the right (`MasterSwitch`).
- [ ] Tabbing across sidebar buttons, header switch, and inputs displays clear `#FFB000` `:focus-visible` outlines (including when switches are ON or OFF).

## 2. Dashboard (Monitoring OFF & Recovery Banner)
- [ ] On fresh launch, Monitoring defaults strictly to **OFF**.
- [ ] Consolidated status card shows `"Activity monitoring is off"`, `Chrome` and `Checkpoints` meta chips, primary `"Enable monitoring"` button, and `"Activity Timeline →"`.
- [ ] `New checkpoint` button and checkpoint Edit buttons remain visibly disabled when Monitoring is OFF, while existing checkpoints can still be viewed in detail and deleted.
- [ ] Toggling monitoring **ON** immediately updates live context cards (`Active Desktop Application`, `Active Browser Tab (Chrome)`), and the elapsed duration timer ticks smoothly every second without flickering other cards.
- [ ] Returning from idle/lock (`InactivityThreshold` or `Win+L`) displays the Stitch `"Welcome back — context ready"` card with `Away` duration pill, `"No activity recorded during absence"`, `"Reconstructed Work Session"` strip, 2-column Desktop/Browser context cards, full-width associated checkpoints card, and functional Reopen / Copy / Exclude / Dismiss controls.

## 3. Checkpoints & Modals
- [ ] Checkpoints grid displays cards with a single-line bold derived heading from the first line of text (or neutral media description when note is empty), without truncating body details in View modal.
- [ ] Search bar filters checkpoints cleanly and displays the `×` clear button without text overlapping the icon.
- [ ] Clicking `"New Checkpoint"` opens `Create Context Checkpoint` with focus inside `<textarea>`; `Tab` / `Shift+Tab` stays trapped inside the open dialog; `Ctrl+Enter` submits when valid; `Escape` closes and returns focus to the triggering button.
- [ ] `"Record Voice Note"` records microphone audio and plays back smoothly inside `AudioPlayer` with accessible range scrubber.
- [ ] `"Capture Screenshot"` opens `SourcePickerModal`; `Entire Screen`, `App Window`, displays, and `Escape` keyboard navigation work properly; custom region selection coordinates remain accurate.
- [ ] Clicking any screenshot thumbnail opens `ScreenshotLightbox` with Fit / 100% / + / − zoom, pan, and `Escape` close.
- [ ] Clicking Delete opens `DeleteConfirmModal` (`role="alertdialog"`) with initial focus safely on `Cancel`.

## 4. Activity Timeline, Work Sessions & Recovery History
- [ ] Switch tabs cleanly between `Activity Log`, `Work Sessions`, and `Recovery History` using both mouse click and keyboard `Tab` / `Enter`.
- [ ] Search box accepts text cleanly, shows `×` clear button without overlapping typed characters, and filters desktop/browser rows.
- [ ] Clicking `"Interruption & Away History"` header button toggles the accordion smoothly with accurate `aria-expanded` state.
- [ ] Recovery History pagination bar aligns cleanly and opens inline `RecoveryBanner` inspection rows.

## 5. Settings & Privacy
- [ ] Two-column layout (`7fr` left / `5fr` right) displays cleanly at `1120 × 780` and stacks to 1 column cleanly below `1040px` (`940 × 650`).
- [ ] Inactivity threshold dropdown, desktop return notification toggle, and close-to-tray toggle save immediately and retain values across page switches.
- [ ] Global shortcut preview keycaps match the configured accelerator and Apply / Reset Default update live hotkey registration.
- [ ] Clicking Copy next to Extension ID (`mckmebgbfmfijinodnhamikhjcmgogdf`), Native Host ID (`com.resumecue.native_host`), or Named Pipe (`\\.\pipe\resumecue-native-messaging`) copies the exact string to the Windows clipboard and briefly displays `"Copied"`.
- [ ] `.rcbackup` Export & Restore buttons remain intact and functional against a non-production test archive.

## 6. Analytics & Reports
- [ ] KPI strip accurately shows Today-scoped Active Time, Context Switches, Away Periods, and Avg Away Duration.
- [ ] `"Daily Recorded Activity (Rolling 7 Days)"` renders 7 vertical bars from local SQLite aggregates with the highest-activity day highlighted in `#FFB000`.
- [ ] `"Top Desktop Applications (All-Time)"` and `"Top Browser Domains (All-Time)"` display accurate percentages and durations.
- [ ] Table column alignment in `"7-Day Activity & Interruption Breakdown"` is clean and tabular.

