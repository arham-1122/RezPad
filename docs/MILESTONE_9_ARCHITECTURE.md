# REFLOW — MILESTONE 9: CONTEXT RECOVERY ARCHITECTURE

**Version**: Schema v5  
**Workspace**: `c:\Users\Admin\Desktop\ResumeCue\resumecue`  
**Principles**: Deterministic local computation, bounded SQLite range queries, strict privacy gating, non-destructive migrations, Milled Graphite compact UI.

---

## 1. End-to-End Recovery Data Flow

```mermaid
flowchart LR
  A["WindowsTrackerService / NativeHostBridge"] --> B["ActivityRepository (SQLite activity_sessions)"]
  C["CheckpointService"] -->|links active work_session_id| D["CheckpointRepository (SQLite checkpoints + attachments)"]
  E["InactivityService (powerMonitor + epoch check)"] -->|away / return| F["ContextRecoveryService"]
  B -->|bounded indexed lookback <= cutoffIso| G["SessionReconstructionService"]
  F --> G
  G -->|reconstructed WorkSession| F
  D -->|explicit + bounded window| F
  F -->|RecoveryContext + Timeline + EvidenceQuality| H["recoveryIpc (validated IPC)"]
  H --> I["RecoveryBanner & ActivityView (Work Sessions / Recovery History)"]
```

---

## 2. Database Schema Evolution (Migration 5)

Implemented in [migrations.ts](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/src/main/database/migrations.ts):

- **Pre-Migration Backup**: `runMigrations` updates version guard to `currentVersion > 0 && currentVersion < 5 && dbFilePath`, preserving automatic `.bak` backup (`${dbPath}.bak` via `backupDatabaseFile`) before upgrading existing v1–v4 databases.
- **Transactional Additive Schema Changes (`PRAGMA user_version = 5`)**:
  - `interruption_periods` gains nullable columns via idempotent `columnExists` guards:
    - `ended_reason TEXT` (`'returned'`, `'app_restart'`, `'app_shutdown'`, `'monitoring_stopped'`, `'superseded'`)
    - `dismissed_at TEXT`
    - `work_session_id TEXT`
    - `excluded_items_json TEXT`
  - `checkpoints` gains nullable column:
    - `work_session_id TEXT`
- **Performance Indexes Added in Migration 5**:
  - `idx_activity_sessions_source_started` on `activity_sessions (source_type, started_at DESC)`
  - `idx_activity_sessions_started_asc` on `activity_sessions (started_at ASC)`
  - `idx_checkpoints_created_asc` on `checkpoints (created_at ASC)`
  - `idx_checkpoints_work_session` on `checkpoints (work_session_id)`
  - `idx_interruption_periods_ended_at` on `interruption_periods (ended_at)`
- **Backup Compatibility (`BackupService`)**:
  - Exports `manifest.schemaVersion = 5`.
  - Accepts importing `schemaVersion <= 5` (seamlessly supporting v4 and older `.rcbackup` archives while rejecting `> 5`).
  - Automatically runs `runMigrations` on restored database files so restored legacy archives are immediately v5-ready.

---

## 3. Deterministic Session Reconstruction Rules (`SessionReconstructionService`)

Defined in [sessionReconstructionService.ts](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/src/main/services/sessionReconstructionService.ts):

| Constant / Policy | Value | Deterministic Behavior |
|---|---|---|
| `MAX_ACTIVITY_GAP_MS` | `600,000 ms` (10 min) | Breaks a work session when gap from previous cluster max-end exceeds 10 minutes. |
| `MICRO_SWITCH_THRESHOLD_MS` | `10,000 ms` (10 sec) | Brief switches shorter than 10 seconds remain grouped in the continuous work session rather than creating fragments. |
| `DUPLICATE_EVENT_WINDOW_MS` | `2,000 ms` (2 sec) | Identical consecutive desktop (`processName\|windowTitle`) or browser (`url\|tabTitle`) events within 2s inside the same cluster (and never across genuine interruptions) are coalesced into one span and attributed per cluster (`deduplicatedEventsCount`). |
| `INTERRUPTION_BOUNDARY_TOLERANCE_MS` | `5,000 ms` (5 sec) | Splits clusters cleanly across genuine `interruption_periods` (ignoring `app_restart`, `app_shutdown`, `monitoring_stopped`, `superseded`). |
| `WORK_SESSION_LOOKUP_POLICY` | `12h` lookback / `300` rows / `50` interruptions / `10m` max idle gap | Shared policy used identically by `CheckpointService.createCheckpoint` and `ContextRecoveryService.getActiveWorkSessionId` (via `findActiveWorkSessionId`) so long continuous sessions (> 60m) match pre-interruption `assembleRecoveryContext` bounds without drift. |

- **No Double Counting**: `mergeOverlappingIntervalsMs` merges all `[startMs, endMs]` activity intervals inside a work session so concurrent desktop + browser tracking reports true wall-clock active focus duration (`activeDurationMs`), while `summarizeWorkSessionSteps` derives synchronized breakdowns from filtered steps.
- **Per-Cluster Deduplication Attribution**: Each `NormalizedActivityStep` tracks `coalescedCount`, attributing `deduplicatedEventsCount` and `reconstructionNotes` strictly to the cluster where duplicate events occurred.
- **Midnight Safety**: Uses UTC ISO 8601 epoch comparison for continuous clustering while detecting local calendar date crossings transparently in `reconstructionNotes`.
- **Cutoff Clamping**: When reconstructing pre-interruption context via `reconstructSessionBefore(rawSessions, cutoffIso, interruptions)`, events starting after `cutoffIso` are ignored and ongoing sessions spanning `cutoffIso` are clamped to `cutoffIso` so post-return activity never leaks backward.

---

## 4. Interruption Lifecycle & Epoch Guarantees

```mermaid
stateDiagram-v2
  [*] --> monitoring_off: App Boot (Default OFF)
  monitoring_off --> active: User Enables Monitoring (epoch++)
  active --> idle: idleTime >= thresholdSeconds
  active --> locked: lock-screen
  active --> suspended: suspend
  idle --> locked: lock-screen (no duplicate period)
  idle --> suspended: suspend
  suspended --> locked: resume while locked
  idle --> active: user activity resumed -> Recovery triggered once
  locked --> active: unlock-screen -> Recovery triggered once
  suspended --> active: resume unlocked -> Recovery triggered once
  active --> monitoring_off: Stop Monitoring
  idle --> monitoring_off: Cancel Away (ended_reason = monitoring_stopped)
  locked --> monitoring_off: Cancel Away (ended_reason = monitoring_stopped)
```

- **Startup Crash Safety**: On app boot ([index.ts](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/src/main/index.ts)), `interruptionRepo.recoverOrphanedPeriods('app_restart')` closes any unclosed periods (`ended_at = started_at`, `duration_ms = 0`, `ended_reason = 'app_restart'`). These periods are excluded from `findCompletedHistory` and `findSplittingInterruption`, ensuring restart downtime is never falsely presented as an interruption.
- **Shutdown Safety**: `app.on('before-quit')` calls `recoveryServiceInstance?.shutdown()`, closing open away periods with `durationMs = 0` and `endedReason = 'app_shutdown'`.
- **Duplicate & Epoch Guards**: `InactivityService` records `_awayEpoch = _monitoring.getEpoch()` when transitioning away and cancels instead of emitting return if monitoring turned OFF or epoch changed; `ContextRecoveryService.handleReturn` clears `_currentAwayId` atomically before recovery assembly and checks `_lastRecoveredInterruptionId` so duplicate unlock/wake signals never double-notify or fall back to stale interruptions.

---

## 5. Checkpoint Association & Relevance Precedence

Implemented in `ContextRecoveryService.buildAssociatedCheckpoints`:

1. **Candidate Collection & Boundary Isolation**:
   - **Shared Save/Recovery Consistency**: Both `CheckpointService.createCheckpoint` and `ContextRecoveryService.getActiveWorkSessionId` call `sessionReconstructionService.findActiveWorkSessionId` with `WORK_SESSION_LOOKUP_POLICY` (`12h` / `300` rows, `10m` max idle gap), matching `ContextRecoveryService.assembleRecoveryContext`.
   - **Explicit Session Match**: `checkpointRepository.findByWorkSessionId` fetches checkpoints explicitly linked to `bundle.workSession.id`.
   - **Bounded Temporal Scan** (`checkpointRepository.findInWindow`):
     - With reconstructed work session: `[session.startedAt - 30 min, min(interruption.startedAt + 5s, interruption.endedAt - 1ms)]`.
     - Without recent activity in 12h lookback: `[interruption.startedAt - 24h, interruption.startedAt + 5s]`, bounded above any prior genuine interruption (`latestPriorInterruptionStartMs`) found across the 24h window so checkpoints from earlier interruption cycles never leak across boundaries.
   - **Cross-Session Exclusion**: Checkpoints carrying an explicit `workSessionId` pointing to a different session (`cp.workSessionId && cp.workSessionId !== bundle.workSession.id`) are excluded, as are unlinked checkpoints created at or before `latestPriorInterruptionStartMs`.
2. **Classification & Ranking**:
   - `'direct'`: explicitly tagged with `workSessionId === session.id`, OR unlinked and created inside `[session.startedAt - 60s, min(upperCutoff, session.endedAt + MAX_ACTIVITY_GAP_MS)]`.
   - `'nearby'`: unlinked lead-in checkpoints up to 30m before session start, checkpoints saved long after a stale session ended (beyond `session.endedAt + MAX_ACTIVITY_GAP_MS`), or 24h no-activity fallback candidates created after prior genuine interruptions.
   - Ranked deterministically: `direct` > `nearby`, smallest `|createdAt - interruption.startedAt|`, attachment count, newest `createdAt` (capped at top 6).
3. **Synchronized Exclusion Without Deletion**: Items whose `itemKey` (`checkpoint:<id>`, `app:<key>`, `desktop:<id>`, `browser:<id>`, `tab:<url|title>`, `voice_note:<id>`, `screenshot:<id>`) appears in `interruption.excludedItemKeys` filter underlying reconstructed steps through `summarizeWorkSessionSteps`, synchronously updating `lastDesktop`, `desktopSequence`, `filteredWorkSession` (`dominantApp`, `appsUsed`, `desktopCount`, `browserCount`, `activityCount`, `activeDurationMs`), `timeline` `session_started` subtitles, and `Recovery History` row summaries without altering `activity_sessions` or `checkpoints` SQLite rows.

---

## 6. IPC & Preload Contract Additions

Registered in [recoveryIpc.ts](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/src/main/ipc/recoveryIpc.ts) and exposed via [preload/index.ts](file:///c:/Users/Admin/Desktop/ResumeCue/resumecue/src/preload/index.ts):

- `IPC_CHANNELS.DISMISS_RECOVERY` (`resumecue:dismiss-recovery`): Accepts optional validated `interruptionId` string; persists `dismissed_at`.
- `IPC_CHANNELS.GET_WORK_SESSIONS` (`resumecue:get-work-sessions`): Validates bounded `{ startIso?, endIso?, limit? }` (1..100).
- `IPC_CHANNELS.GET_RECOVERY_HISTORY` (`resumecue:get-recovery-history`): Validates bounded `{ limit?, offset?, includeDismissed? }`.
- `IPC_CHANNELS.GET_RECOVERY_FOR_INTERRUPTION` (`resumecue:get-recovery-for-interruption`): Validates non-empty `interruptionId`.
- `IPC_CHANNELS.EXCLUDE_RECOVERY_ITEM` (`resumecue:exclude-recovery-item`): Validates `{ interruptionId, itemKey }` (`itemKey <= 512` chars).

---

## 7. Performance Model (100k-Row SQLite & Reconstruction Budget)

- **Indexed SQLite Scans**: `findSessionsInWindow`, `findRecentSessionsBefore`, `findCompletedHistory`, and `checkpointRepository.findInWindow` avoid full-table scans via Migration 5 indexes, executing in sub-20ms pure SQL time (`0.47–19.16 ms` measured over 100,000 activity rows).
- **JS Reconstruction & End-to-End Budget**: End-to-end service calls (`assemble`, `workSessions`, `history`) combine indexed SQLite queries with deterministic JavaScript interval merging, clustering, and URL/attachment hydration, consistently completing well under the `< 200 ms` Vitest performance SLA (`~46–67 ms` observed for 1000-row `workSessions` reconstruction and `< 25 ms` for recovery assembly/history).

