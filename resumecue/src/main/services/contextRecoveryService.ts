import type Database from 'better-sqlite3'
import { Notification, shell, BrowserWindow } from 'electron'
import {
  RecoveryContext,
  InterruptionPeriod,
  Checkpoint,
  AssociatedCheckpoint,
  RecoveryDesktopStep,
  RecoveryBrowserTabItem,
  RecoveryTimelineEvent,
  RecoveryEvidenceQuality,
  RecoveryEvidenceLevel,
  WorkSession,
  WorkSessionFilter,
  RecoveryHistoryEntry,
  RecoveryHistoryFilter,
  RecoveryHistoryPage
} from '../../shared/types'
import { getDatabaseManager } from '../database/db'
import { InterruptionRepository } from '../database/interruptionRepository'
import { ActivityRepository } from '../database/activityRepository'
import { CheckpointRepository } from '../database/checkpointRepository'
import { InactivityService, inactivityService } from './inactivityService'
import { WindowsTrackerService, windowsTrackerService } from './windowsTrackerService'
import { ActivityService, activityService } from './activityService'
import { NativeHostBridge, nativeHostBridge } from './nativeHostBridge'
import { PreferencesRepository } from '../database/preferencesRepository'
import { IMonitoringService, monitoringService } from './monitoringService'
import {
  sessionReconstructionService,
  ReconstructedWorkSessionBundle,
  NormalizedActivityStep,
  WORK_SESSION_LOOKUP_POLICY,
  SESSION_RECONSTRUCTION_THRESHOLDS,
  summarizeWorkSessionSteps,
  isGenuineInterruption
} from './sessionReconstructionService'
import { validateSafeHttpUrl } from '../utils/urlSafety'

/**
 * Checkpoint-to-session and pre-interruption association bounds:
 * - Active/recovery session lookback (`12h`, `300` rows) matches so multi-hour continuous
 *   sessions produce identical `WorkSession.id` hashes at save time and recovery time.
 * - Nearby checkpoint lead-in window (`30m` before session start) captures notes written right
 *   before beginning a reconstructed session without pulling unrelated earlier sessions.
 * - Zero-activity fallback (`24h`) applies only when zero desktop/browser activity was recorded
 *   inside the 12h reconstruction window, and never crosses an earlier genuine interruption.
 */
const PRE_INTERRUPTION_LOOKBACK_MS = WORK_SESSION_LOOKUP_POLICY.SESSION_LOOKBACK_MS
const STALE_ACTIVITY_AGE_MS = 2 * 60 * 60 * 1000 // 2 hours staleness threshold
const NEARBY_CHECKPOINT_BEFORE_SESSION_MS = 30 * 60 * 1000 // 30 minutes before session start
const CHECKPOINT_NO_ACTIVITY_LOOKBACK_MS = 24 * 60 * 60 * 1000 // 24h fallback when zero activity captured
const CHECKPOINT_POST_START_TOLERANCE_MS = 5 * 1000 // 5s tolerance for concurrent save/interrupt tick

export function formatDurationMinutes(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60

  if (minutes === 0) {
    return `${seconds} second${seconds === 1 ? '' : 's'}`
  }
  if (minutes < 60) {
    return `${minutes} minute${minutes === 1 ? '' : 's'}`
  }
  const hours = Math.floor(minutes / 60)
  const remMinutes = minutes % 60
  return `${hours} hr${hours === 1 ? '' : 's'} ${remMinutes} min`
}

export interface ContextRecoveryServiceOptions {
  getWindow?: () => BrowserWindow | null
  monitoring?: IMonitoringService
  inactivity?: InactivityService
  windowsTracker?: WindowsTrackerService
  activity?: ActivityService
  nativeBridge?: NativeHostBridge
  interruptionRepo?: InterruptionRepository
  activityRepo?: ActivityRepository
  checkpointRepo?: CheckpointRepository
  preferencesRepo?: PreferencesRepository
}

export class ContextRecoveryService {
  private _inactivity: InactivityService
  private _monitoring: IMonitoringService | null
  private _windowsTracker: WindowsTrackerService
  private _activityService: ActivityService
  private _nativeBridge: NativeHostBridge
  private _getWindow: () => BrowserWindow | null

  private _interruptionRepo: InterruptionRepository | null = null
  private _activityRepo: ActivityRepository | null = null
  private _checkpointRepo: CheckpointRepository | null = null
  private _preferencesRepo: PreferencesRepository | null = null
  private _hasCustomInterruptionRepo: boolean = false
  private _hasCustomActivityRepo: boolean = false
  private _hasCustomCheckpointRepo: boolean = false
  private _hasCustomPreferencesRepo: boolean = false
  private _cachedReposDb: Database.Database | null = null

  private _currentAwayId: string | null = null
  private _awayEpoch: number | null = null
  private _lastRecoveredInterruptionId: string | null = null
  private _pendingRecoveryContext: RecoveryContext | null = null

  constructor(
    getWindowOrOptions?: (() => BrowserWindow | null) | ContextRecoveryServiceOptions,
    inactivity?: InactivityService,
    windowsTracker?: WindowsTrackerService,
    activity?: ActivityService,
    nativeBridge?: NativeHostBridge
  ) {
    if (typeof getWindowOrOptions === 'object' && getWindowOrOptions !== null) {
      this._getWindow = getWindowOrOptions.getWindow || (() => null)
      this._inactivity = getWindowOrOptions.inactivity || inactivityService
      this._windowsTracker = getWindowOrOptions.windowsTracker || windowsTrackerService
      this._activityService = getWindowOrOptions.activity || activityService
      this._nativeBridge = getWindowOrOptions.nativeBridge || nativeHostBridge
      this._interruptionRepo = getWindowOrOptions.interruptionRepo || null
      this._activityRepo = getWindowOrOptions.activityRepo || null
      this._checkpointRepo = getWindowOrOptions.checkpointRepo || null
      this._preferencesRepo = getWindowOrOptions.preferencesRepo || null
      this._hasCustomInterruptionRepo = Boolean(getWindowOrOptions.interruptionRepo)
      this._hasCustomActivityRepo = Boolean(getWindowOrOptions.activityRepo)
      this._hasCustomCheckpointRepo = Boolean(getWindowOrOptions.checkpointRepo)
      this._hasCustomPreferencesRepo = Boolean(getWindowOrOptions.preferencesRepo)
      this._monitoring =
        getWindowOrOptions.monitoring ||
        (typeof this._inactivity.getMonitoringService === 'function'
          ? this._inactivity.getMonitoringService()
          : monitoringService)
    } else {
      this._getWindow = getWindowOrOptions || (() => null)
      this._inactivity = inactivity || inactivityService
      this._windowsTracker = windowsTracker || windowsTrackerService
      this._activityService = activity || activityService
      this._nativeBridge = nativeBridge || nativeHostBridge
      this._monitoring =
        typeof this._inactivity.getMonitoringService === 'function'
          ? this._inactivity.getMonitoringService()
          : monitoringService
    }

    // Attach inactivity, escalation, and return event hooks
    this._inactivity.onAway((event) => this.handleAway(event))
    this._inactivity.onEscalateAway((event) => this.handleEscalateAway(event))
    this._inactivity.onReturn((event) => this.handleReturn(event))
    this._inactivity.onCancelAway(() => this.handleCancelAway())
  }

  private ensureFreshDefaultRepos(): Database.Database {
    const db = getDatabaseManager().getDatabase()
    if (this._cachedReposDb !== db) {
      this._cachedReposDb = db
      if (!this._hasCustomInterruptionRepo) this._interruptionRepo = null
      if (!this._hasCustomActivityRepo) this._activityRepo = null
      if (!this._hasCustomCheckpointRepo) this._checkpointRepo = null
      if (!this._hasCustomPreferencesRepo) this._preferencesRepo = null
    }
    return db
  }

  private get interruptionRepo(): InterruptionRepository {
    if (this._hasCustomInterruptionRepo && this._interruptionRepo) {
      return this._interruptionRepo
    }
    const db = this.ensureFreshDefaultRepos()
    if (!this._interruptionRepo) {
      this._interruptionRepo = new InterruptionRepository(db)
    }
    return this._interruptionRepo
  }

  private get activityRepo(): ActivityRepository {
    if (this._hasCustomActivityRepo && this._activityRepo) {
      return this._activityRepo
    }
    const db = this.ensureFreshDefaultRepos()
    if (!this._activityRepo) {
      this._activityRepo = new ActivityRepository(db)
    }
    return this._activityRepo
  }

  private get checkpointRepo(): CheckpointRepository {
    if (this._hasCustomCheckpointRepo && this._checkpointRepo) {
      return this._checkpointRepo
    }
    const db = this.ensureFreshDefaultRepos()
    if (!this._checkpointRepo) {
      this._checkpointRepo = new CheckpointRepository(db)
    }
    return this._checkpointRepo
  }

  private get preferencesRepo(): PreferencesRepository {
    if (this._hasCustomPreferencesRepo && this._preferencesRepo) {
      return this._preferencesRepo
    }
    const db = this.ensureFreshDefaultRepos()
    if (!this._preferencesRepo) {
      this._preferencesRepo = new PreferencesRepository(db)
    }
    return this._preferencesRepo
  }

  public getPendingRecoveryContext(): RecoveryContext | null {
    if (this._pendingRecoveryContext?.dismissedAt) {
      return null
    }
    return this._pendingRecoveryContext
  }

  /**
   * Persists recovery dismissal locally without altering or deleting any activity/checkpoint history.
   */
  public dismissRecovery(interruptionId?: string): boolean {
    const targetId = interruptionId || this._pendingRecoveryContext?.interruption.id
    if (targetId && targetId !== 'interruption-fallback') {
      try {
        this.interruptionRepo.dismissPeriod(targetId)
      } catch (err) {
        console.warn('[RezPad Recovery] Failed to persist dismissal:', err)
      }
    }

    if (!interruptionId || this._pendingRecoveryContext?.interruption.id === targetId) {
      this._pendingRecoveryContext = null
    }

    return true
  }

  /**
   * Allows a user to remove/exclude an inaccurate recovery item from a specific recovery
   * context without destroying underlying SQLite activity or checkpoint rows.
   */
  public excludeRecoveryItem(interruptionId: string, itemKey: string): RecoveryContext | null {
    if (!interruptionId || !itemKey) return null
    const updated = this.interruptionRepo.excludeRecoveryItem(interruptionId, itemKey)
    if (!updated) return null

    const rebuilt = this.assembleRecoveryContext(updated)
    if (this._pendingRecoveryContext?.interruption.id === interruptionId) {
      this._pendingRecoveryContext = updated.dismissedAt ? null : rebuilt
    }
    return rebuilt
  }

  /**
   * Finalizes any open away period cleanly when shutting down RezPad so app exit
   * downtime is never miscounted as active away duration on next boot.
   */
  public shutdown(): void {
    if (this._currentAwayId) {
      try {
        this.interruptionRepo.closePeriod(
          this._currentAwayId,
          new Date().toISOString(),
          0,
          'app_shutdown'
        )
      } catch (err) {
        console.warn('[RezPad Recovery] Shutdown cleanup warning:', err)
      }
      this._currentAwayId = null
    }
    this._awayEpoch = null
  }

  /**
   * Safely opens an external website URL using the default system browser.
   * STRICT SECURITY: Validates URL begins with http:// or https://. Never executes arbitrary protocols.
   */
  public async openSafeUrl(rawUrl: string): Promise<boolean> {
    const check = validateSafeHttpUrl(rawUrl)
    if (!check.isSafe || !check.normalizedUrl) {
      return false
    }
    try {
      await shell.openExternal(check.normalizedUrl)
      return true
    } catch (err) {
      console.warn('[RezPad Recovery] Failed to open external URL:', err)
      return false
    }
  }

  /**
   * Reconstructs deterministic work sessions inside a bounded time window.
   */
  public getWorkSessions(filter?: WorkSessionFilter): WorkSession[] {
    const endIso = filter?.endIso || new Date().toISOString()
    const endMs = Number.isNaN(Date.parse(endIso)) ? Date.now() : Date.parse(endIso)
    const defaultStartMs = endMs - 7 * 24 * 60 * 60 * 1000
    const startIso = filter?.startIso || new Date(defaultStartMs).toISOString()
    const limit = Math.min(Math.max(filter?.limit ?? 30, 1), 100)

    const rawSessions = this.activityRepo.findSessionsInWindow(startIso, endIso, 1000)
    const interruptions = this.interruptionRepo.findInWindow(startIso, endIso, 200)

    return sessionReconstructionService
      .reconstructWorkSessions(rawSessions, interruptions, {
        newestFirst: true,
        limit
      })
      .map((bundle) => bundle.workSession)
  }

  /**
   * Returns paginated recovery history entries ordered newest first without full-table scans.
   */
  public getRecoveryHistory(filter?: RecoveryHistoryFilter): RecoveryHistoryPage {
    const { items, totalCount } = this.interruptionRepo.findCompletedHistory(filter)
    const entries: RecoveryHistoryEntry[] = items.map((inter) =>
      this.summarizeInterruptionForHistory(inter)
    )
    return { entries, totalCount }
  }

  /**
   * Reconstructs the full context recovery view and timeline for a persisted interruption ID.
   */
  public getRecoveryForInterruption(interruptionId: string): RecoveryContext | null {
    if (!interruptionId || typeof interruptionId !== 'string') return null
    const period = this.interruptionRepo.findById(interruptionId)
    if (!period) return null
    return this.assembleRecoveryContext(period)
  }

  /**
   * Returns the active work session ID if monitoring is ON and activity exists within the
   * 10-minute active-idle threshold over the shared 12h / 300-row reconstruction window.
   */
  public getActiveWorkSessionId(referenceIso?: string): string | null {
    if (this._monitoring && !this._monitoring.isMonitoringActive()) {
      return null
    }
    return sessionReconstructionService.findActiveWorkSessionId(
      this.activityRepo,
      this.interruptionRepo,
      referenceIso
    )
  }

  /**
   * Handles user reaching inactivity threshold or screen lock / suspend.
   */
  private handleAway(event: { reason: 'idle' | 'locked' | 'suspend'; startedAt: string }): void {
    if (this._monitoring && !this._monitoring.isMonitoringActive()) return
    if (this._currentAwayId) return

    this._awayEpoch = this._monitoring ? this._monitoring.getEpoch() : null

    // Clean any abandoned open period before recording the new away period
    try {
      this.interruptionRepo.recoverOrphanedPeriods('superseded')
    } catch {
      // Ignore if test mock does not implement recoverOrphanedPeriods
    }

    const period = this.interruptionRepo.createPeriod(event)
    this._currentAwayId = period.id

    this._activityService.finalizeDesktopSession(event.startedAt)
    this._activityService.finalizeBrowserSession(event.startedAt)

    this._windowsTracker.stopTracking()

    this._nativeBridge.broadcast({
      type: 'MONITORING_STANDBY',
      standby: true,
      enabled: false
    })

    console.log(`[RezPad Recovery] User away (${event.reason}) at ${event.startedAt}`)
  }

  /**
   * Handles user away reason escalation (e.g. idle -> locked -> suspend).
   * Updates only the currently active open interruption period in SQLite.
   * Guarantees completed interruptions are never modified.
   */
  private handleEscalateAway(event: { reason: 'locked' | 'suspend' }): void {
    if (this._monitoring && !this._monitoring.isMonitoringActive()) return
    const awayId = this._currentAwayId
    if (!awayId) return

    try {
      const updated = this.interruptionRepo.updateReason(awayId, event.reason)
      if (updated) {
        console.log(
          `[RezPad Recovery] User away reason escalated to ${event.reason} for period ${awayId}`
        )
      }
    } catch (err) {
      console.warn('[RezPad Recovery] Failed to escalate interruption reason:', err)
    }
  }

  /**
   * Handles user returning and resuming activity.
   */
  private handleReturn(event: { returnTime: string }): void {
    // Reject return transitions if monitoring turned off or session epoch rotated
    if (
      this._monitoring &&
      (!this._monitoring.isMonitoringActive() ||
        (this._awayEpoch !== null && this._monitoring.getEpoch() !== this._awayEpoch))
    ) {
      this.handleCancelAway()
      return
    }

    const awayId = this._currentAwayId
    if (!awayId) {
      return
    }

    // Clear active away ID immediately to prevent duplicate concurrent recovery execution
    this._currentAwayId = null
    this._awayEpoch = null

    if (this._lastRecoveredInterruptionId === awayId) {
      return
    }
    this._lastRecoveredInterruptionId = awayId

    const returnTimestamp = new Date(event.returnTime).getTime()
    const openPeriod =
      this.interruptionRepo.findById(awayId) || this.interruptionRepo.findOpenPeriod()

    let interruption: InterruptionPeriod
    if (openPeriod) {
      const startedTime = new Date(openPeriod.startedAt).getTime()
      const durationMs = Math.max(0, returnTimestamp - startedTime)
      this.interruptionRepo.closePeriod(openPeriod.id, event.returnTime, durationMs, 'returned')
      interruption = {
        ...openPeriod,
        endedAt: event.returnTime,
        durationMs,
        endedReason: 'returned'
      }
    } else {
      interruption = {
        id: awayId,
        reason: 'idle',
        startedAt: event.returnTime,
        endedAt: event.returnTime,
        durationMs: 0,
        createdAt: event.returnTime,
        endedReason: 'returned',
        dismissedAt: null,
        excludedItemKeys: []
      }
    }

    // Resume desktop & browser tracking
    this._windowsTracker.startTracking()
    this._nativeBridge.broadcast({
      type: 'MONITORING_STATE',
      enabled: true,
      standby: false
    })

    // Reconstruct deterministic pre-interruption context
    const context = this.assembleRecoveryContext(interruption)
    if (context.workSession) {
      context.interruption = {
        ...context.interruption,
        workSessionId: context.workSession.id
      }
      try {
        this.interruptionRepo.setWorkSessionId(interruption.id, context.workSession.id)
      } catch {
        // Ignore if lightweight test mock repo
      }
    }

    this._pendingRecoveryContext = context

    this.dispatchNotification(context)

    const win = this._getWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send('resumecue:recovery-triggered', context)
    }

    console.log(
      `[RezPad Recovery] Return detected! Duration: ${context.formattedDuration}. Triggered context recovery.`
    )
  }

  private handleCancelAway(): void {
    if (this._currentAwayId) {
      try {
        this.interruptionRepo.closePeriod(
          this._currentAwayId,
          new Date().toISOString(),
          0,
          'monitoring_stopped'
        )
      } catch {
        // Ignore if already finalized or mock repo
      }
      this._currentAwayId = null
    }
    this._awayEpoch = null
    this._pendingRecoveryContext = null
  }

  private summarizeInterruptionForHistory(inter: InterruptionPeriod): RecoveryHistoryEntry {
    const ctx = this.assembleRecoveryContext(inter)
    const ws = ctx.workSession
    return {
      interruption: ctx.interruption,
      formattedDuration: ctx.formattedDuration,
      dismissedAt: ctx.dismissedAt ?? null,
      endedReason: ctx.interruption.endedReason ?? null,
      workSessionSummary: ws
        ? {
            id: ws.id,
            startedAt: ws.startedAt,
            endedAt: ws.endedAt,
            activeDurationMs: ws.activeDurationMs,
            dominantAppName: ws.dominantApp?.applicationName ?? null,
            dominantWindowTitle: ws.dominantApp?.windowTitle ?? null,
            dominantTabTitle: ws.dominantBrowserTab?.tabTitle ?? null,
            dominantTabUrl: ws.dominantBrowserTab?.url ?? null
          }
        : null,
      associatedCheckpointsCount: ctx.associatedCheckpoints?.length ?? 0,
      topCheckpointPreview: ctx.checkpoint?.content || null,
      evidenceLevel: ctx.evidenceQuality?.level ?? 'empty'
    }
  }

  private buildAssociatedCheckpoints(
    interruption: InterruptionPeriod,
    cutoffMs: number,
    bundle: ReconstructedWorkSessionBundle | null,
    excludedSet: Set<string>,
    priorInterruptions: InterruptionPeriod[] = []
  ): AssociatedCheckpoint[] {
    const endMs = interruption.endedAt ? Date.parse(interruption.endedAt) : NaN
    const cpUpperMs =
      !Number.isNaN(endMs) && endMs > cutoffMs + CHECKPOINT_POST_START_TOLERANCE_MS
        ? Math.min(cutoffMs + CHECKPOINT_POST_START_TOLERANCE_MS, endMs - 1)
        : cutoffMs + CHECKPOINT_POST_START_TOLERANCE_MS

    const cpLowerMs = bundle
      ? Date.parse(bundle.workSession.startedAt) - NEARBY_CHECKPOINT_BEFORE_SESSION_MS
      : cutoffMs - CHECKPOINT_NO_ACTIVITY_LOOKBACK_MS

    const candidatesMap = new Map<string, Checkpoint>()

    if (bundle) {
      for (const cp of this.checkpointRepo.findByWorkSessionId(bundle.workSession.id, 30)) {
        candidatesMap.set(cp.id, cp)
      }
    }

    const windowCheckpoints = this.checkpointRepo.findInWindow(
      new Date(cpLowerMs).toISOString(),
      new Date(cpUpperMs).toISOString(),
      50
    )
    for (const cp of windowCheckpoints) {
      candidatesMap.set(cp.id, cp)
    }

    // Track the latest genuine completed interruption prior to this one so unlinked checkpoints
    // from an earlier episode do not leak across interruption boundaries as "nearby".
    let latestPriorInterruptionStartMs: number | null = null
    for (const prior of priorInterruptions) {
      if (prior.id === interruption.id || !isGenuineInterruption(prior)) continue
      const priorStartMs = Date.parse(prior.startedAt)
      if (
        !Number.isNaN(priorStartMs) &&
        priorStartMs < cutoffMs - CHECKPOINT_POST_START_TOLERANCE_MS &&
        (latestPriorInterruptionStartMs === null || priorStartMs > latestPriorInterruptionStartMs)
      ) {
        latestPriorInterruptionStartMs = priorStartMs
      }
    }

    const sessionStartMs = bundle ? Date.parse(bundle.workSession.startedAt) : null
    const sessionEndMs = bundle ? Date.parse(bundle.workSession.endedAt) : null
    const associated: AssociatedCheckpoint[] = []

    for (const cp of candidatesMap.values()) {
      const itemKey = `checkpoint:${cp.id}`
      if (excludedSet.has(itemKey)) continue

      const cpMs = Date.parse(cp.createdAt)
      if (Number.isNaN(cpMs)) continue

      const isExplicitMatch = Boolean(bundle && cp.workSessionId === bundle.workSession.id)

      // Never exceed post-return tolerance, even for explicit links
      if (cpMs > cpUpperMs) continue

      if (!isExplicitMatch) {
        // Explicit link to a different/unrelated session must never bleed into another session
        if (cp.workSessionId) continue
        if (cpMs < cpLowerMs) continue
        if (latestPriorInterruptionStartMs !== null && cpMs <= latestPriorInterruptionStartMs) {
          continue
        }
      }

      // Direct session match applies strictly inside [sessionStart - 60s, min(cpUpper, sessionEnd + 10m)]
      // so stale hours-old sessions never mislabel brand-new checkpoints as "direct".
      const directUpperMs =
        sessionEndMs !== null
          ? Math.min(
              cpUpperMs,
              sessionEndMs + SESSION_RECONSTRUCTION_THRESHOLDS.MAX_ACTIVITY_GAP_MS
            )
          : cpUpperMs
      const isInsideSession = Boolean(
        sessionStartMs !== null && cpMs >= sessionStartMs - 60 * 1000 && cpMs <= directUpperMs
      )

      const relationship: 'direct' | 'nearby' =
        isExplicitMatch || isInsideSession ? 'direct' : 'nearby'

      const diffMin = Math.round(Math.abs(cutoffMs - cpMs) / 60000)
      let reason: string
      if (isExplicitMatch) {
        reason = 'Directly linked to pre-interruption work session'
      } else if (isInsideSession) {
        reason =
          diffMin <= 1
            ? 'Created right before this interruption'
            : `Created during this work session (${diffMin}m before interruption)`
      } else if (bundle) {
        reason = `Nearby checkpoint created ${diffMin}m before interruption`
      } else {
        reason =
          diffMin <= 1
            ? 'Recent checkpoint recorded right before interruption'
            : `Nearby checkpoint (${diffMin}m before interruption; no prior activity recorded)`
      }

      associated.push({
        itemKey,
        checkpoint: cp,
        relationship,
        reason,
        offsetFromInterruptionMs: cpMs - cutoffMs
      })
    }

    // Deterministic ranking:
    // 1. Direct session association > Nearby temporal association
    // 2. Closest timestamp to interruption start
    // 3. Richer attachment/text tie-breaker
    associated.sort((a, b) => {
      if (a.relationship !== b.relationship) {
        return a.relationship === 'direct' ? -1 : 1
      }
      const distDiff = Math.abs(a.offsetFromInterruptionMs) - Math.abs(b.offsetFromInterruptionMs)
      if (distDiff !== 0) return distDiff

      const attDiff =
        (b.checkpoint.attachments?.length || 0) - (a.checkpoint.attachments?.length || 0)
      if (attDiff !== 0) return attDiff

      return b.checkpoint.createdAt.localeCompare(a.checkpoint.createdAt)
    })

    return associated.slice(0, 6)
  }

  private buildTimeline(
    interruption: InterruptionPeriod,
    bundle: ReconstructedWorkSessionBundle | null,
    filteredWorkSession: WorkSession | null,
    nonExcludedSteps: NormalizedActivityStep[],
    associatedCheckpoints: AssociatedCheckpoint[],
    excludedSet: Set<string>
  ): RecoveryTimelineEvent[] {
    const events: RecoveryTimelineEvent[] = []

    if (bundle && filteredWorkSession && !excludedSet.has(`session:${bundle.workSession.id}`)) {
      let sessionSubtitle = 'Foreground session reconstructed'
      if (filteredWorkSession.dominantApp) {
        sessionSubtitle = `Primary focus: ${filteredWorkSession.dominantApp.applicationName}`
      } else if (filteredWorkSession.dominantBrowserTab) {
        sessionSubtitle = `Primary browser focus: ${filteredWorkSession.dominantBrowserTab.tabTitle}`
      } else if (nonExcludedSteps.length === 0) {
        sessionSubtitle = 'Session activity hidden from recovery view'
      }

      events.push({
        id: `tl-session-${bundle.workSession.id}`,
        itemKey: `session:${bundle.workSession.id}`,
        timestamp: bundle.workSession.startedAt,
        kind: 'session_started',
        title: 'Work session started',
        subtitle: sessionSubtitle,
        sourceType: 'session',
        durationMs: filteredWorkSession.activeDurationMs
      })

      // Keep bounded latest 25 non-excluded steps inside the reconstructed session for clean UI clarity
      const visibleSteps = nonExcludedSteps.slice(-25)
      for (const step of visibleSteps) {
        if (step.sourceType === 'desktop') {
          events.push({
            id: `tl-step-${step.sessionId}`,
            itemKey: `desktop:${step.sessionId}`,
            timestamp: step.startedAt,
            kind: 'app_active',
            title: step.applicationName || step.processName || 'Desktop Application',
            subtitle: step.windowTitle || step.processName || null,
            sourceType: 'desktop',
            durationMs: step.durationMs
          })
        } else {
          const tabTitle = step.tabTitle || step.url || 'Browser Tab'
          events.push({
            id: `tl-step-${step.sessionId}`,
            itemKey: `browser:${step.sessionId}`,
            timestamp: step.startedAt,
            kind: 'browser_tab',
            title: tabTitle,
            subtitle:
              step.isSafeUrl && step.url ? step.url : step.unavailableReason || step.browserName,
            sourceType: 'browser',
            url: step.url,
            isSafeUrl: step.isSafeUrl,
            durationMs: step.durationMs
          })
        }
      }
    }

    for (const assoc of associatedCheckpoints) {
      const cp = assoc.checkpoint
      if (excludedSet.has(assoc.itemKey)) continue

      events.push({
        id: `tl-cp-${cp.id}`,
        itemKey: assoc.itemKey,
        timestamp: cp.createdAt,
        kind: 'checkpoint',
        title: cp.content
          ? `Checkpoint: ${cp.content.slice(0, 72)}${cp.content.length > 72 ? '...' : ''}`
          : 'Media Context Checkpoint',
        subtitle: assoc.reason,
        sourceType: 'checkpoint',
        checkpointId: cp.id
      })

      for (const att of cp.attachments || []) {
        const kind = att.type === 'audio' ? 'voice_note' : 'screenshot'
        const attKey = `${kind}:${att.id}`
        if (excludedSet.has(attKey)) continue

        events.push({
          id: `tl-att-${att.id}`,
          itemKey: attKey,
          timestamp: att.createdAt || cp.createdAt,
          kind,
          title: att.type === 'audio' ? 'Recorded Voice Note' : 'Captured Screenshot',
          subtitle:
            att.type === 'audio' && att.durationMs
              ? `Duration: ${formatDurationMinutes(att.durationMs)}`
              : att.mimeType,
          sourceType: 'checkpoint',
          checkpointId: cp.id,
          attachmentId: att.id,
          durationMs: att.durationMs
        })
      }
    }

    events.push({
      id: `tl-int-start-${interruption.id}`,
      itemKey: `interruption-start:${interruption.id}`,
      timestamp: interruption.startedAt,
      kind: 'interruption_started',
      title:
        interruption.reason === 'locked'
          ? 'Screen locked (Away started)'
          : interruption.reason === 'suspend'
            ? 'System sleep / suspend'
            : 'Idle threshold reached (Away started)',
      subtitle: 'Tracking paused until activity resumed',
      sourceType: 'interruption'
    })

    if (interruption.endedAt) {
      events.push({
        id: `tl-int-end-${interruption.id}`,
        itemKey: `interruption-end:${interruption.id}`,
        timestamp: interruption.endedAt,
        kind: 'interruption_ended',
        title: 'Returned to workspace',
        subtitle: `Away duration: ${formatDurationMinutes(interruption.durationMs || 0)}`,
        sourceType: 'interruption',
        durationMs: interruption.durationMs
      })
    }

    events.sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    return events
  }

  /**
   * Assembles deterministic, explainable context directly from local SQLite records (Zero AI).
   */
  public assembleRecoveryContext(interruption: InterruptionPeriod): RecoveryContext {
    const freshInterruption =
      interruption.id && interruption.id !== 'interruption-fallback'
        ? (this.interruptionRepo.findById(interruption.id) ?? interruption)
        : interruption

    const formattedDuration = formatDurationMinutes(freshInterruption.durationMs || 0)
    const cutoffIso = freshInterruption.startedAt
    const parsedCutoff = Date.parse(cutoffIso)
    const cutoffMs = Number.isNaN(parsedCutoff) ? Date.now() : parsedCutoff
    const excludedKeys = freshInterruption.excludedItemKeys || []
    const excludedSet = new Set(excludedKeys)

    // 1. Bounded pre-interruption activity lookup + session reconstruction
    const recentSessions = this.activityRepo.findRecentSessionsBefore(
      cutoffIso,
      PRE_INTERRUPTION_LOOKBACK_MS,
      300
    )
    const lookbackStartIso = new Date(cutoffMs - PRE_INTERRUPTION_LOOKBACK_MS).toISOString()
    const priorInterruptions = this.interruptionRepo.findInWindow(lookbackStartIso, cutoffIso, 50)

    const bundle = sessionReconstructionService.reconstructSessionBefore(
      recentSessions,
      cutoffIso,
      priorInterruptions
    )

    // 2. Extract non-excluded desktop sequence, browser tabs, and synchronized work session summary
    let desktopSequence: RecoveryDesktopStep[] = []
    let browserTabs: RecoveryBrowserTabItem[] = []
    let filteredWorkSession: WorkSession | null = null
    let nonExcludedSteps: NormalizedActivityStep[] = []

    if (bundle) {
      const sessionExcluded = excludedSet.has(`session:${bundle.workSession.id}`)
      nonExcludedSteps = bundle.steps.filter((step) => {
        if (sessionExcluded) return false
        if (step.sourceType === 'desktop') {
          const procKey = `app:${(step.processName || step.applicationName || '').toLowerCase()}`
          return !excludedSet.has(`desktop:${step.sessionId}`) && !excludedSet.has(procKey)
        }
        const tabTitle = step.tabTitle || step.url || 'Browser Tab'
        const tabKey =
          step.isSafeUrl && step.url
            ? `tab:${step.url.toLowerCase()}`
            : `tab:${(step.url || '').toLowerCase()}|${tabTitle.toLowerCase()}`
        return !excludedSet.has(`browser:${step.sessionId}`) && !excludedSet.has(tabKey)
      })

      const filteredBreakdown = summarizeWorkSessionSteps(nonExcludedSteps)
      const nonExcludedDesktopSteps = nonExcludedSteps.filter((s) => s.sourceType === 'desktop')
      const nonExcludedBrowserSteps = nonExcludedSteps.filter((s) => s.sourceType === 'browser')

      desktopSequence = nonExcludedDesktopSteps.slice(-12).map((step) => ({
        itemKey: `desktop:${step.sessionId}`,
        sessionId: step.sessionId,
        applicationName: step.applicationName || step.processName || 'Unknown Application',
        processName: step.processName,
        windowTitle: step.windowTitle,
        startedAt: step.startedAt,
        endedAt: step.endedAt,
        durationMs: step.durationMs
      }))

      const tabStepIdByKey = new Map<string, string>()
      for (const s of nonExcludedBrowserSteps) {
        const key =
          s.isSafeUrl && s.url
            ? `tab:${s.url.toLowerCase()}`
            : `tab:${(s.url || '').toLowerCase()}|${(s.tabTitle || s.url || 'Browser Tab').toLowerCase()}`
        tabStepIdByKey.set(key, s.sessionId)
      }

      browserTabs = filteredBreakdown.browserTabs.slice(0, 8).map((tab) => ({
        itemKey: tab.itemKey,
        sessionId: tabStepIdByKey.get(tab.itemKey) || bundle.workSession.id,
        browserName: tab.browserName,
        tabTitle: tab.tabTitle,
        url: tab.url,
        isSafeUrl: tab.isSafeUrl,
        unavailableReason: tab.unavailableReason,
        startedAt: bundle.workSession.startedAt,
        endedAt: tab.lastSeenAt,
        durationMs: tab.durationMs
      }))

      filteredWorkSession = {
        ...bundle.workSession,
        activeDurationMs: filteredBreakdown.activeDurationMs,
        activityCount: filteredBreakdown.activityCount,
        desktopCount: filteredBreakdown.desktopCount,
        browserCount: filteredBreakdown.browserCount,
        appsUsed: filteredBreakdown.appsUsed,
        browserTabs: filteredBreakdown.browserTabs,
        dominantApp: filteredBreakdown.dominantApp,
        dominantBrowserTab: filteredBreakdown.dominantBrowserTab
      }
    }

    // 3. Backward-compatible lastDesktop & lastBrowser derived strictly from pre-interruption non-excluded context
    const latestDesktopStep =
      desktopSequence.length > 0 ? desktopSequence[desktopSequence.length - 1] : null
    const lastDesktop: RecoveryContext['lastDesktop'] = latestDesktopStep
      ? {
          applicationName: latestDesktopStep.applicationName,
          processName: latestDesktopStep.processName,
          windowTitle: latestDesktopStep.windowTitle,
          endedAt: latestDesktopStep.endedAt
        }
      : null

    // Most recently active non-excluded browser tab
    const latestBrowserStep =
      [...nonExcludedSteps].reverse().find((s) => s.sourceType === 'browser') ?? null

    const lastBrowser: RecoveryContext['lastBrowser'] = latestBrowserStep
      ? {
          browserName: latestBrowserStep.browserName,
          tabTitle: latestBrowserStep.tabTitle,
          url: latestBrowserStep.url,
          endedAt: latestBrowserStep.endedAt
        }
      : null

    // 4. Deterministic Checkpoint Association (Direct vs Nearby, excluding unrelated old/cross-interruption checkpoints)
    const checkpointInterruptions = bundle
      ? priorInterruptions
      : this.interruptionRepo.findInWindow(
          new Date(cutoffMs - CHECKPOINT_NO_ACTIVITY_LOOKBACK_MS).toISOString(),
          cutoffIso,
          50
        )
    const associatedCheckpoints = this.buildAssociatedCheckpoints(
      freshInterruption,
      cutoffMs,
      bundle,
      excludedSet,
      checkpointInterruptions
    )
    const latestCheckpoint: Checkpoint | null = associatedCheckpoints[0]?.checkpoint ?? null

    // 5. Chronological Recovery Timeline
    const timeline = this.buildTimeline(
      freshInterruption,
      bundle,
      filteredWorkSession,
      nonExcludedSteps,
      associatedCheckpoints,
      excludedSet
    )

    // 6. Honest Evidence Completeness & Staleness Metadata
    const lastActivityAgeBeforeInterruptionMs = bundle
      ? Math.max(0, cutoffMs - Date.parse(bundle.workSession.endedAt))
      : null
    const isStale =
      lastActivityAgeBeforeInterruptionMs !== null &&
      lastActivityAgeBeforeInterruptionMs > STALE_ACTIVITY_AGE_MS

    const hasDesktopContext = lastDesktop !== null
    const hasBrowserContext = lastBrowser !== null
    const hasCheckpointContext = associatedCheckpoints.length > 0

    const warnings: string[] = []
    if (!hasDesktopContext) {
      warnings.push(
        'No recent Windows foreground application activity was recorded before this interruption.'
      )
    }
    if (!hasBrowserContext) {
      warnings.push(
        'No Chrome companion tab activity was captured in this pre-interruption session.'
      )
    }
    if (isStale && lastActivityAgeBeforeInterruptionMs !== null) {
      warnings.push(
        `Last captured activity ended ${formatDurationMinutes(lastActivityAgeBeforeInterruptionMs)} before this interruption.`
      )
    }
    if (browserTabs.some((t) => !t.isSafeUrl)) {
      warnings.push(
        'One or more captured tabs used an internal or non-HTTP scheme and cannot be reopened automatically.'
      )
    }

    let level: RecoveryEvidenceLevel
    let summary: string
    const hasDirectCheckpoint = associatedCheckpoints.some((c) => c.relationship === 'direct')

    if (!hasDesktopContext && !hasBrowserContext && !hasCheckpointContext) {
      level = 'empty'
      summary =
        'No desktop, browser, or checkpoint context was captured prior to this interruption.'
    } else if (
      !isStale &&
      (hasDesktopContext || hasBrowserContext) &&
      (hasDirectCheckpoint || (hasDesktopContext && hasBrowserContext))
    ) {
      level = 'strong'
      summary =
        'Complete context reconstructed from pre-interruption activity and session evidence.'
    } else if (hasDesktopContext || hasBrowserContext || hasDirectCheckpoint) {
      level = 'partial'
      summary = isStale
        ? 'Partial context available; last recorded activity ended over 2 hours before the break.'
        : 'Partial context recovered from available pre-interruption records.'
    } else {
      level = 'minimal'
      summary = 'Only nearby checkpoint context was available for this interruption.'
    }

    const evidenceQuality: RecoveryEvidenceQuality = {
      level,
      summary,
      warnings,
      isStale,
      lastActivityAgeBeforeInterruptionMs,
      hasDesktopContext,
      hasBrowserContext,
      hasCheckpointContext
    }

    return {
      interruption: freshInterruption,
      formattedDuration,
      checkpoint: latestCheckpoint,
      lastDesktop,
      lastBrowser,
      workSession: filteredWorkSession,
      associatedCheckpoints,
      desktopSequence,
      browserTabs,
      timeline,
      evidenceQuality,
      dismissedAt: freshInterruption.dismissedAt ?? null,
      excludedItemKeys: excludedKeys,
      reconstructedAt: new Date().toISOString()
    }
  }

  /**
   * Dispatches a native Windows notification if enabled and window is not focused.
   */
  private dispatchNotification(context: RecoveryContext): void {
    const notificationsEnabled = this.preferencesRepo.getPreference<boolean>(
      'notificationsEnabled',
      true
    )
    if (!notificationsEnabled) return

    const win = this._getWindow()
    const isWindowActive = win && !win.isDestroyed() && win.isVisible() && win.isFocused()

    // If RezPad is already focused and visible, in-app banner is sufficient
    if (isWindowActive) return

    try {
      if (Notification.isSupported()) {
        const focusHint = context.workSession?.dominantApp?.applicationName
          ? ` Last focus: ${context.workSession.dominantApp.applicationName}.`
          : ''
        const notif = new Notification({
          title: 'RezPad — Welcome Back',
          body: `You were away for ${context.formattedDuration}.${focusHint} Click to restore your work context.`,
          silent: false
        })

        notif.on('click', () => {
          const targetWin = this._getWindow()
          if (targetWin && !targetWin.isDestroyed()) {
            if (targetWin.isMinimized()) targetWin.restore()
            targetWin.show()
            targetWin.focus()
          }
        })

        notif.show()
      }
    } catch (err) {
      console.warn('[RezPad Recovery] Native notification error:', err)
    }
  }
}
