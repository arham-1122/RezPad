import {
  ActiveWindowInfo,
  IActiveWindowProvider,
  GetWindowsProvider
} from './activeWindowProvider'
import { ActivityService, activityService, isChromeProcess } from './activityService'
import { IMonitoringService, monitoringService } from './monitoringService'
import { InactivityService, inactivityService } from './inactivityService'

const PROVIDER_ERROR_LOG_THROTTLE_MS = 60_000

export class WindowsTrackerService {
  private _provider: IActiveWindowProvider
  private _activityService: ActivityService
  private _monitoring: IMonitoringService
  private _inactivity: InactivityService
  private _intervalMs: number
  private _timer: NodeJS.Timeout | null = null
  private _isRunning: boolean = false
  private _isPolling: boolean = false
  private _lastWindow: ActiveWindowInfo | null = null

  private _trackerGeneration: number = 0
  private _pendingPollGeneration: number | null = null
  private _activePollPromise: Promise<void> | null = null
  private _isDestroyed: boolean = false
  private _unregisterPollTrigger: (() => void) | null = null
  private _unsubscribeMonitoring: (() => void) | null = null
  private _consecutiveProviderErrors: number = 0
  private _lastErrorLogMonotonicMs: number = 0

  constructor(
    provider?: IActiveWindowProvider,
    activity?: ActivityService,
    monitoring?: IMonitoringService,
    intervalMs: number = 1000,
    inactivity?: InactivityService
  ) {
    this._provider = provider || new GetWindowsProvider()
    this._activityService = activity || activityService
    this._monitoring = monitoring || monitoringService
    this._intervalMs = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : 1000
    this._inactivity = inactivity || inactivityService

    // Wire ownership-aware on-demand active window verification
    this._unregisterPollTrigger = this._activityService.registerPollTrigger(() => {
      if (!this._isRunning || this._isDestroyed) return
      return this.pollActiveWindow()
    })

    // Listen to master monitoring state changes
    this._unsubscribeMonitoring = this._monitoring.onStatusChange((status) => {
      if (this._isDestroyed) return
      if (status.enabled) {
        this.startTracking()
      } else {
        this.stopTracking()
      }
    })
  }

  public get isRunning(): boolean {
    return this._isRunning
  }

  public get isPolling(): boolean {
    return this._isPolling
  }

  public get intervalMs(): number {
    return this._intervalMs
  }

  public get isDestroyed(): boolean {
    return this._isDestroyed
  }

  public setIntervalMs(ms: number): void {
    if (this._isDestroyed || !Number.isFinite(ms) || ms <= 0) return
    this._intervalMs = ms
    if (this._isRunning) {
      if (this._timer) {
        clearInterval(this._timer)
        this._timer = null
      }
      this._trackerGeneration++
      this._pendingPollGeneration = null
      this._timer = setInterval(() => {
        void this.pollActiveWindow()
      }, this._intervalMs)
      void this.pollActiveWindow()
    }
  }

  /**
   * Starts periodic polling for active foreground window changes.
   * Can only run if monitoring is ON and tracker has not been destroyed.
   */
  public startTracking(): void {
    if (this._isDestroyed || this._isRunning) return

    if (!this._monitoring.isMonitoringActive()) {
      return
    }

    this._isRunning = true
    this._lastWindow = null
    this._consecutiveProviderErrors = 0
    this._trackerGeneration++
    this._pendingPollGeneration = null

    this._timer = setInterval(() => {
      void this.pollActiveWindow()
    }, this._intervalMs)

    // Execute first tick immediately
    void this.pollActiveWindow()
  }

  /**
   * Immediately stops tracking, invalidates unresolved polling, and finalizes open sessions.
   */
  public stopTracking(): void {
    const wasRunning = this._isRunning
    if (this._timer) {
      clearInterval(this._timer)
      this._timer = null
    }

    this._isRunning = false
    this._trackerGeneration++
    this._pendingPollGeneration = null
    this._lastWindow = null
    this._consecutiveProviderErrors = 0

    if (
      wasRunning ||
      this._activityService.currentDesktopSession ||
      this._activityService.currentBrowserSession ||
      this._activityService.stagedBrowserActivity ||
      this._activityService.foregroundAuth !== 'UNKNOWN'
    ) {
      this._activityService.handleTrackerStopped(new Date().toISOString())
    }
  }

  /**
   * Idempotently destroys the tracker, invalidates unresolved polling,
   * and releases its own monitoring subscription and poll-trigger registration.
   */
  public destroy(): void {
    if (this._isDestroyed) return
    this._isDestroyed = true

    this.stopTracking()

    if (this._unsubscribeMonitoring) {
      this._unsubscribeMonitoring()
      this._unsubscribeMonitoring = null
    }
    if (this._unregisterPollTrigger) {
      this._unregisterPollTrigger()
      this._unregisterPollTrigger = null
    }
  }

  /**
   * Requests an active window poll for the current tracker generation.
   * Single-flight: only one provider request executes at a time; concurrent triggers
   * within a generation coalesce, and pending work is associated with its requesting generation.
   */
  public pollActiveWindow(): Promise<void> {
    if (this._isDestroyed || !this._monitoring.isMonitoringActive()) {
      if (this._isRunning) {
        this.stopTracking()
      }
      return Promise.resolve()
    }

    if (this._inactivity && this._inactivity.isAway()) {
      return Promise.resolve()
    }

    this._pendingPollGeneration = this._trackerGeneration

    if (this._activePollPromise) {
      return this._activePollPromise
    }

    this._activePollPromise = this.drainPendingPolls().finally(() => {
      this._activePollPromise = null
    })
    return this._activePollPromise
  }

  private async drainPendingPolls(): Promise<void> {
    this._isPolling = true
    try {
      while (this._pendingPollGeneration !== null) {
        const targetGen = this._pendingPollGeneration

        if (this._isDestroyed || targetGen !== this._trackerGeneration) {
          this._pendingPollGeneration = null
          break
        }

        // Consume pending request before awaiting provider; any new request during await
        // sets _pendingPollGeneration again and will be executed on the next iteration.
        this._pendingPollGeneration = null
        await this.executeSinglePoll(targetGen)
      }
    } finally {
      this._isPolling = false
    }
  }

  private async executeSinglePoll(generation: number): Promise<void> {
    try {
      if (this._isDestroyed || generation !== this._trackerGeneration) {
        return
      }
      if (!this._monitoring.isMonitoringActive()) {
        return
      }
      if (this._inactivity && this._inactivity.isAway()) {
        return
      }

      const epoch = this._monitoring.getEpoch()
      const capturedStagedRevision = this._activityService.getStagedRevision()
      const windowInfo = await this._provider.getActiveWindow()

      // Re-assert tracker generation, privacy epoch, and presence after async provider call
      if (
        this._isDestroyed ||
        generation !== this._trackerGeneration ||
        !this._monitoring.isEpochValid(epoch) ||
        (this._inactivity && this._inactivity.isAway())
      ) {
        return
      }

      this._consecutiveProviderErrors = 0

      if (!windowInfo) {
        // Active window unavailable (e.g. lock screen / UAC / transition): revoke auth to UNKNOWN
        this._lastWindow = null
        this._activityService.handleUnknownForeground('foreground_unknown')
        return
      }

      const nowIso = new Date().toISOString()

      // Requirement 11: Exclude RezPad self-tracking and revoke Chrome authorization to UNKNOWN
      if (this.isResumeCueWindow(windowInfo)) {
        this._lastWindow = null
        this._activityService.handleReflowSelfWindow(nowIso, capturedStagedRevision)
        return
      }

      const isChrome = isChromeProcess(windowInfo.processName, windowInfo.applicationName)

      // Check if context actually changed
      if (this.isSameContext(this._lastWindow, windowInfo)) {
        if (!isChrome) {
          this._activityService.clearStagedIfRevision(capturedStagedRevision)
        }
        this._activityService.updateLastSeen(nowIso, isChrome)
        return
      }

      // Context changed: record new session
      this._lastWindow = windowInfo
      this._activityService.recordDesktopActivity(
        {
          applicationName: windowInfo.applicationName,
          processName: windowInfo.processName,
          processId: windowInfo.processId,
          executablePath: windowInfo.executablePath,
          windowTitle: windowInfo.windowTitle,
          browserName: null,
          tabTitle: null,
          url: null,
          startedAt: nowIso
        },
        capturedStagedRevision
      )
    } catch (err) {
      if (
        this._isDestroyed ||
        generation !== this._trackerGeneration ||
        !this._monitoring.isMonitoringActive() ||
        (this._inactivity && this._inactivity.isAway())
      ) {
        return
      }

      this._lastWindow = null
      this._activityService.handleUnknownForeground('provider_error')
      this.logThrottledProviderError(err)
    }
  }

  private logThrottledProviderError(err: unknown): void {
    this._consecutiveProviderErrors += 1
    const nowMono = performance.now()
    if (
      this._consecutiveProviderErrors === 1 ||
      nowMono - this._lastErrorLogMonotonicMs >= PROVIDER_ERROR_LOG_THROTTLE_MS
    ) {
      this._lastErrorLogMonotonicMs = nowMono
      console.error(
        `[WindowsTrackerService] Error during active window polling (consecutive=${this._consecutiveProviderErrors}):`,
        err
      )
    }
  }

  private isSameContext(
    prev: ActiveWindowInfo | null,
    next: ActiveWindowInfo
  ): boolean {
    if (!prev) return false
    return (
      prev.processId === next.processId &&
      prev.processName === next.processName &&
      prev.windowTitle === next.windowTitle
    )
  }

  /**
   * Identifies whether the active foreground window belongs to RezPad (formerly Reflow / ResumeCue) itself.
   */
  private isResumeCueWindow(info: ActiveWindowInfo): boolean {
    if (typeof process !== 'undefined' && info.processId === process.pid) {
      return true
    }
    const proc = (info.processName || '').toLowerCase()
    const title = (info.windowTitle || '').toLowerCase()

    if (
      proc === 'resumecue.exe' ||
      proc === 'resumecue' ||
      proc === 'rezpad.exe' ||
      proc === 'rezpad' ||
      proc === 'reflow.exe' ||
      proc === 'reflow'
    ) {
      return true
    }
    if (
      proc === 'electron.exe' &&
      (title.includes('rezpad') || title.includes('resumecue') || title.includes('reflow'))
    ) {
      return true
    }
    return false
  }
}

// Singleton instance for the Electron main process
export const windowsTrackerService = new WindowsTrackerService()
