import type Database from 'better-sqlite3'
import { ActivitySession, ActivityFilter, ActivityStatus, AnalyticsSummary } from '../../shared/types'
import { ActivityRepository } from '../database/activityRepository'
import { getDatabaseManager } from '../database/db'
import { IMonitoringService, monitoringService } from './monitoringService'
import { InactivityService, inactivityService } from './inactivityService'

export type ForegroundAuthState = 'UNKNOWN' | 'CHROME' | 'NON_CHROME'

export const MAX_FUTURE_CLOCK_SKEW_MS = 5000

export interface StagedBrowserActivity {
  browserName: string
  tabTitle: string
  url: string
  timestamp?: string
  receivedAtMs: number
  revision: number
}

/**
 * Helper to determine whether a given process or application name represents Google Chrome.
 */
export function isChromeProcess(
  processName?: string | null,
  applicationName?: string | null
): boolean {
  const proc = (processName || '').trim().toLowerCase().replace(/\.exe$/, '')
  const app = (applicationName || '').trim().toLowerCase().replace(/\.exe$/, '')
  return (
    proc === 'chrome' ||
    proc === 'google-chrome' ||
    proc === 'google chrome' ||
    proc === 'chromium' ||
    app === 'chrome' ||
    app === 'google-chrome' ||
    app === 'google chrome' ||
    app === 'chromium'
  )
}

/**
 * ActivityService coordinates business logic, database persistence,
 * and Privacy Gatekeeper enforcement for all desktop & browser activity records.
 */
export class ActivityService {
  private _repository: ActivityRepository | null = null
  private _hasCustomRepository: boolean = false
  private _cachedDb: Database.Database | null = null
  private _monitoring: IMonitoringService
  private _inactivity: InactivityService

  private _foregroundAuth: ForegroundAuthState = 'UNKNOWN'
  private _currentDesktopSession: ActivitySession | null = null
  private _currentBrowserSession: ActivitySession | null = null
  private _stagedBrowserActivity: StagedBrowserActivity | null = null
  private _stagedRevision: number = 0
  private _pollTrigger: (() => Promise<void> | void) | null = null
  private _pollTriggerToken: symbol | null = null
  private _isExtensionConnected: boolean = false
  private _hasReceivedBrowserActivity: boolean = false
  private _listeners: Set<(status: ActivityStatus) => void> = new Set()
  private _unsubscribeMonitoring: (() => void) | null = null
  private _unsubscribePresence: (() => void) | null = null
  private _unsubscribeAway: (() => void) | null = null
  private _isDestroyed: boolean = false

  constructor(
    repository?: ActivityRepository,
    monitoring?: IMonitoringService,
    inactivity?: InactivityService
  ) {
    if (repository) {
      this._repository = repository
      this._hasCustomRepository = true
    }
    this._monitoring = monitoring || monitoringService
    this._inactivity = inactivity || inactivityService

    // Subscribe to monitoring state transitions to guarantee instant cleanup
    this._unsubscribeMonitoring = this._monitoring.onStatusChange((status) => {
      if (!status.enabled) {
        this.handleMonitoringDisabled()
      }
    })

    // Immediately revoke authorization, discard staged events, and finalize open sessions on away
    this._unsubscribeAway = this._inactivity.onAway((event) => {
      this.handleAwayTransition(event.startedAt)
    })

    // Listen to presence changes to broadcast status updates to dashboard
    this._unsubscribePresence = this._inactivity.onPresenceChange((presence) => {
      if (presence === 'idle' || presence === 'locked' || presence === 'suspended') {
        this._foregroundAuth = 'UNKNOWN'
        this.clearStagedState()
      }
      this.notifyListeners()
    })
  }

  private get repository(): ActivityRepository {
    if (this._hasCustomRepository && this._repository) {
      return this._repository
    }
    const db = getDatabaseManager().getDatabase()
    if (!this._repository || this._cachedDb !== db) {
      this._cachedDb = db
      this._repository = new ActivityRepository(db)
    }
    return this._repository
  }

  public get foregroundAuth(): ForegroundAuthState {
    return this._foregroundAuth
  }

  public get currentDesktopSession(): ActivitySession | null {
    return this._currentDesktopSession
  }

  public get currentBrowserSession(): ActivitySession | null {
    return this._currentBrowserSession
  }

  public get isExtensionConnected(): boolean {
    return this._isExtensionConnected
  }

  public get stagedBrowserActivity(): StagedBrowserActivity | null {
    return this._stagedBrowserActivity
  }

  public get isDestroyed(): boolean {
    return this._isDestroyed
  }

  public getStagedRevision(): number {
    return this._stagedRevision
  }

  public clearStagedIfRevision(expectedRevision: number): void {
    if (this._stagedBrowserActivity !== null && this._stagedRevision === expectedRevision) {
      this._stagedBrowserActivity = null
      this._stagedRevision++
    }
  }

  private clearStagedState(): void {
    if (this._stagedBrowserActivity !== null) {
      this._stagedBrowserActivity = null
    }
    this._stagedRevision++
  }

  /**
   * Registers an active-window poll trigger with ownership tracking.
   * Returns an unregister function that clears only its own registration.
   */
  public registerPollTrigger(trigger: () => Promise<void> | void): () => void {
    const token = Symbol('pollTrigger')
    this._pollTrigger = trigger
    this._pollTriggerToken = token

    return () => {
      if (this._pollTriggerToken === token) {
        this._pollTrigger = null
        this._pollTriggerToken = null
      }
    }
  }

  public setPollTrigger(trigger: (() => Promise<void> | void) | null): void {
    if (trigger === null) {
      this._pollTrigger = null
      this._pollTriggerToken = null
      return
    }
    this.registerPollTrigger(trigger)
  }

  /**
   * Releases ActivityService's own subscriptions and listeners idempotently.
   * Does not clear triggers owned by another tracker, close shared DBs, or destroy global InactivityService.
   */
  public destroy(): void {
    if (this._isDestroyed) return
    this._isDestroyed = true

    if (this._unsubscribeMonitoring) {
      this._unsubscribeMonitoring()
      this._unsubscribeMonitoring = null
    }
    if (this._unsubscribePresence) {
      this._unsubscribePresence()
      this._unsubscribePresence = null
    }
    if (this._unsubscribeAway) {
      this._unsubscribeAway()
      this._unsubscribeAway = null
    }

    this._listeners.clear()
    this.clearStagedState()
    this._foregroundAuth = 'UNKNOWN'
  }

  /**
   * Returns true if a verified non-Chrome desktop application is in the foreground.
   */
  public isNonChromeForeground(): boolean {
    return this._foregroundAuth === 'NON_CHROME'
  }

  public setExtensionConnected(connected: boolean): void {
    if (this._isExtensionConnected !== connected) {
      this._isExtensionConnected = connected
      console.log(`[RezPad ActivityService] Extension transport status changed: connected=${connected}`)
      if (!connected) {
        this.clearStagedState()
        this._hasReceivedBrowserActivity = false
        if (this._currentBrowserSession) {
          // If extension disconnects, finalize active browser session immediately
          this.finalizeBrowserSession(new Date().toISOString())
        }
      }
      this.notifyListeners()
    }
  }

  public getStatus(): ActivityStatus {
    return {
      isMonitoringActive: this._monitoring.isMonitoringActive(),
      presenceState: this._inactivity.presenceState,
      isExtensionConnected: this._isExtensionConnected,
      currentDesktopSession: this._currentDesktopSession,
      currentBrowserSession: this._currentBrowserSession,
      hasReceivedBrowserActivity: this._hasReceivedBrowserActivity
    }
  }

  public onStatusChange(listener: (status: ActivityStatus) => void): () => void {
    this._listeners.add(listener)
    return () => {
      this._listeners.delete(listener)
    }
  }

  /**
   * Transitions foreground state to UNKNOWN when the provider returns null or fails.
   * Finalizes any open desktop/browser sessions at their last verified observation timestamp
   * (lastSeenAt || startedAt) without inventing a transition timestamp, and preserves staged activity.
   */
  public handleUnknownForeground(endedReason: string = 'foreground_unknown'): void {
    let changed = this._foregroundAuth !== 'UNKNOWN'
    this._foregroundAuth = 'UNKNOWN'

    if (this._currentDesktopSession) {
      const verifiedEnd =
        this._currentDesktopSession.lastSeenAt || this._currentDesktopSession.startedAt
      this.repository.closeSession(this._currentDesktopSession.id, verifiedEnd, endedReason)
      this._currentDesktopSession = null
      changed = true
    }

    if (this._currentBrowserSession) {
      const verifiedEnd =
        this._currentBrowserSession.lastSeenAt || this._currentBrowserSession.startedAt
      this.repository.closeSession(this._currentBrowserSession.id, verifiedEnd, endedReason)
      this._currentBrowserSession = null
      changed = true
    }

    if (changed) {
      this.notifyListeners()
    }
  }

  /**
   * Handles RezPad's own application window coming into foreground:
   * - Revokes Chrome authorization and sets foregroundAuth to UNKNOWN.
   * - Does not create a desktop session for RezPad itself.
   * - Finalizes any open desktop & browser sessions at the verified poll timestamp.
   * - Discards staged browser activity only if it matches the captured poll-start revision.
   */
  public handleReflowSelfWindow(
    transitionTimeIso: string,
    capturedStagedRevision?: number
  ): void {
    let changed = this._foregroundAuth !== 'UNKNOWN'
    this._foregroundAuth = 'UNKNOWN'

    if (this._currentDesktopSession) {
      this.repository.closeSession(this._currentDesktopSession.id, transitionTimeIso, 'defocused')
      this._currentDesktopSession = null
      changed = true
    }

    if (this._currentBrowserSession) {
      this.repository.closeSession(this._currentBrowserSession.id, transitionTimeIso, 'defocused')
      this._currentBrowserSession = null
      changed = true
    }

    if (capturedStagedRevision !== undefined) {
      this.clearStagedIfRevision(capturedStagedRevision)
    }

    if (changed) {
      this.notifyListeners()
    }
  }

  /**
   * Cleans up foreground authorization, staged events, and open sessions when WindowsTrackerService stops.
   */
  public handleTrackerStopped(endedAtIso?: string): void {
    const closeTime = endedAtIso || new Date().toISOString()
    this._foregroundAuth = 'UNKNOWN'
    this.clearStagedState()
    this.finalizeDesktopSession(closeTime)
    this.finalizeBrowserSession(closeTime)
  }

  /**
   * Starts a new desktop activity session.
   * Gated by active monitoring session.
   */
  public recordDesktopActivity(
    data: Omit<ActivitySession, 'id' | 'sourceType' | 'createdAt' | 'endedAt'>,
    capturedStagedRevision?: number
  ): ActivitySession {
    this._monitoring.assertMonitoringGate('recordDesktopActivity')

    const nowIso = new Date().toISOString()
    const transitionTime = data.startedAt || nowIso

    // Finalize previous desktop session if open
    if (this._currentDesktopSession) {
      this.repository.closeSession(this._currentDesktopSession.id, transitionTime)
    }

    // Finalize active browser session and enforce foreground authorization
    const isNewContextChrome = isChromeProcess(data.processName, data.applicationName)
    if (!isNewContextChrome) {
      this._foregroundAuth = 'NON_CHROME'
      if (this._currentBrowserSession) {
        this.finalizeBrowserSession(transitionTime, 'defocused')
      }
      if (capturedStagedRevision !== undefined) {
        this.clearStagedIfRevision(capturedStagedRevision)
      } else {
        this.clearStagedState()
      }
    } else {
      this._foregroundAuth = 'CHROME'
    }

    const session = this.repository.createSession({
      sourceType: 'desktop',
      applicationName: data.applicationName,
      processName: data.processName,
      processId: data.processId,
      executablePath: data.executablePath,
      windowTitle: data.windowTitle,
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: transitionTime,
      endedAt: null
    })

    this._currentDesktopSession = session

    // If entering Chrome context and browser activity was staged, commit it with validated/clamped timestamp
    if (isNewContextChrome && this._stagedBrowserActivity) {
      const staged = this._stagedBrowserActivity
      this.clearStagedState()
      this.commitBrowserSession(staged, transitionTime)
    }

    this.notifyListeners()
    return session
  }

  /**
   * Returns true if Chrome is currently verified as the foreground desktop window.
   */
  public isChromeForeground(): boolean {
    return (
      this._foregroundAuth === 'CHROME' &&
      this._currentDesktopSession !== null &&
      isChromeProcess(
        this._currentDesktopSession.processName,
        this._currentDesktopSession.applicationName
      )
    )
  }

  /**
   * Updates last_seen_at for open desktop session and open browser session.
   * Browser session last_seen_at is ONLY updated if Chrome is genuinely in the foreground.
   */
  public updateLastSeen(lastSeenAt: string, isBrowserForeground?: boolean): void {
    if (this._currentDesktopSession) {
      this._currentDesktopSession.lastSeenAt = lastSeenAt
      this.repository.updateLastSeen(this._currentDesktopSession.id, lastSeenAt)
    }
    const allowBrowserUpdate =
      isBrowserForeground !== undefined ? isBrowserForeground : this.isChromeForeground()
    if (this._currentBrowserSession && allowBrowserUpdate) {
      this._currentBrowserSession.lastSeenAt = lastSeenAt
      this.repository.updateLastSeen(this._currentBrowserSession.id, lastSeenAt)
    }
  }

  /**
   * Finalizes the active desktop session.
   */
  public finalizeDesktopSession(endedAt?: string, endedReason: string = 'normal'): void {
    if (this._currentDesktopSession) {
      const closeTime = endedAt || new Date().toISOString()
      this.repository.closeSession(this._currentDesktopSession.id, closeTime, endedReason)
      this._currentDesktopSession = null
      this.notifyListeners()
    }
  }

  /**
   * Records a new browser tab activity session.
   * Fail-closed: commits directly ONLY when foregroundAuth === 'CHROME'.
   * Both NON_CHROME and UNKNOWN stage the single latest event and trigger verification.
   */
  public recordBrowserActivity(data: {
    browserName: string
    tabTitle: string
    url: string
    timestamp?: string
  }): ActivitySession | null {
    this._monitoring.assertMonitoringGate('recordBrowserActivity')

    const receivedAtMs = Date.now()

    if (this._foregroundAuth !== 'CHROME') {
      this._stagedRevision++
      this._stagedBrowserActivity = {
        browserName: data.browserName,
        tabTitle: data.tabTitle,
        url: data.url,
        timestamp: data.timestamp,
        receivedAtMs,
        revision: this._stagedRevision
      }
      console.log(
        `[RezPad ActivityService] Staged browser event (auth=${this._foregroundAuth}): "${(data.tabTitle || '').substring(0, 30)}"`
      )

      if (this._pollTrigger) {
        try {
          Promise.resolve(this._pollTrigger()).catch(() => {
            // Provider errors are handled by the polling coordinator
          })
        } catch {
          // Ignore synchronous trigger errors
        }
      }
      return null
    }

    this.clearStagedState()
    return this.commitBrowserSession({ ...data, receivedAtMs })
  }

  /**
   * Validates and resolves a browser session start timestamp:
   * - Rejects unparseable or implausibly future-dated (> receivedAtMs + 5000ms) timestamps.
   * - Clamps valid timestamps earlier than the verified Chrome transition boundary (and any open tab start).
   * - Preserves valid timestamps later than the verified transition.
   */
  private resolveBrowserSessionStartTime(
    rawTimestamp: string | undefined,
    receivedAtMs: number,
    verifiedChromeTransitionIso?: string
  ): string {
    const transitionIso =
      verifiedChromeTransitionIso ||
      this._currentDesktopSession?.startedAt ||
      new Date(receivedAtMs).toISOString()
    const parsedTransitionMs = Date.parse(transitionIso)
    const safeTransitionMs = Number.isFinite(parsedTransitionMs) ? parsedTransitionMs : receivedAtMs

    const prevBrowserStartMs = this._currentBrowserSession
      ? Date.parse(this._currentBrowserSession.startedAt)
      : NaN
    const lowerBoundMs = Number.isFinite(prevBrowserStartMs)
      ? Math.max(safeTransitionMs, prevBrowserStartMs)
      : safeTransitionMs

    const invalidFallbackMs = this._currentBrowserSession
      ? Math.max(lowerBoundMs, receivedAtMs)
      : lowerBoundMs

    if (rawTimestamp === undefined) {
      return new Date(Math.max(receivedAtMs, lowerBoundMs)).toISOString()
    }

    if (typeof rawTimestamp !== 'string' || rawTimestamp.trim().length === 0) {
      return new Date(invalidFallbackMs).toISOString()
    }

    const parsedMs = Date.parse(rawTimestamp)
    if (!Number.isFinite(parsedMs) || parsedMs > receivedAtMs + MAX_FUTURE_CLOCK_SKEW_MS) {
      return new Date(invalidFallbackMs).toISOString()
    }

    return new Date(Math.max(parsedMs, lowerBoundMs)).toISOString()
  }

  /**
   * Commits an active browser tab session to SQLite.
   */
  public commitBrowserSession(
    data: {
      browserName: string
      tabTitle: string
      url: string
      timestamp?: string
      receivedAtMs?: number
    },
    verifiedChromeTransitionIso?: string
  ): ActivitySession {
    const receivedAtMs = data.receivedAtMs ?? Date.now()
    const sessionStartTime = this.resolveBrowserSessionStartTime(
      data.timestamp,
      receivedAtMs,
      verifiedChromeTransitionIso
    )

    // Finalize previous browser session if open
    if (this._currentBrowserSession) {
      this.repository.closeSession(this._currentBrowserSession.id, sessionStartTime)
    }

    const session = this.repository.createSession({
      sourceType: 'browser',
      applicationName: data.browserName,
      processName: 'chrome.exe',
      processId: null,
      executablePath: null,
      windowTitle: data.tabTitle,
      browserName: data.browserName,
      tabTitle: data.tabTitle,
      url: data.url,
      startedAt: sessionStartTime,
      endedAt: null
    })

    this._hasReceivedBrowserActivity = true
    this._currentBrowserSession = session
    console.log(
      `[RezPad ActivityService] Saved browser session to SQLite: id=${session.id}, title="${(session.tabTitle || '').substring(0, 30)}"`
    )
    this.notifyListeners()
    return session
  }

  /**
   * Finalizes the active browser tab session.
   */
  public finalizeBrowserSession(endedAt?: string, endedReason: string = 'normal'): void {
    if (this._currentBrowserSession) {
      const closeTime = endedAt || new Date().toISOString()
      this.repository.closeSession(this._currentBrowserSession.id, closeTime, endedReason)
      this._currentBrowserSession = null
      this.notifyListeners()
    }
  }

  /**
   * Retrieves historical activity sessions.
   * Allowed when monitoring is OFF (viewing past sessions).
   */
  public async getActivitySessions(filter?: ActivityFilter): Promise<ActivitySession[]> {
    return this.repository.findAll(filter)
  }

  /**
   * Retrieves analytics summary across active time, applications, domains, and interruptions.
   */
  public async getAnalyticsSummary(): Promise<AnalyticsSummary> {
    return this.repository.getAnalyticsSummary()
  }

  /**
   * Retrieves count of activity sessions.
   */
  public async getActivityCount(filter?: ActivityFilter): Promise<number> {
    return this.repository.count(filter)
  }

  private handleAwayTransition(awayStartedAtIso: string): void {
    this._foregroundAuth = 'UNKNOWN'
    this.clearStagedState()
    this.finalizeDesktopSession(awayStartedAtIso)
    this.finalizeBrowserSession(awayStartedAtIso)
  }

  /**
   * Privacy Gate enforcement triggered whenever monitoring is switched OFF:
   * 1. Revokes authorization and clears staged browser events.
   * 2. Finalizes active sessions in SQLite.
   * 3. Clears in-memory session tracking.
   */
  private handleMonitoringDisabled(): void {
    const nowIso = new Date().toISOString()
    this._foregroundAuth = 'UNKNOWN'
    this.clearStagedState()
    this.finalizeDesktopSession(nowIso)
    this.finalizeBrowserSession(nowIso)
    this._hasReceivedBrowserActivity = false
    this.notifyListeners()
  }

  private notifyListeners(): void {
    const status = this.getStatus()
    for (const listener of this._listeners) {
      try {
        listener(status)
      } catch (err) {
        console.error('Error notifying activity listener:', err)
      }
    }
  }
}

// Singleton instance
export const activityService = new ActivityService()

