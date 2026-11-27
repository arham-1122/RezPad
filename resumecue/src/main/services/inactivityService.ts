import { powerMonitor } from 'electron'
import { PresenceState } from '../../shared/types'
import { IMonitoringService, monitoringService } from './monitoringService'

export interface AwayEvent {
  reason: 'idle' | 'locked' | 'suspend'
  startedAt: string
}

export interface AwayEscalateEvent {
  reason: 'locked' | 'suspend'
}

export interface ReturnEvent {
  returnTime: string
}

const REASON_HIERARCHY: Record<'idle' | 'locked' | 'suspend', number> = {
  idle: 1,
  locked: 2,
  suspend: 3
}

export class InactivityService {
  private _monitoring: IMonitoringService
  private _thresholdSeconds: number = 300 // Default 5 minutes
  private _pollingIntervalMs: number = 3000 // 3 seconds
  private _timer: NodeJS.Timeout | null = null
  private _presenceState: PresenceState = 'monitoring-off'
  private _awayStartTime: number | null = null
  private _awayEpoch: number | null = null
  private _lastObservedIdleTime: number = 0
  private _hasSuspended: boolean = false
  private _currentAwayReason: 'idle' | 'locked' | 'suspend' | null = null

  private _presenceListeners: Set<(presence: PresenceState) => void> = new Set()
  private _awayListeners: Set<(event: AwayEvent) => void> = new Set()
  private _escalateAwayListeners: Set<(event: AwayEscalateEvent) => void> = new Set()
  private _returnListeners: Set<(event: ReturnEvent) => void> = new Set()
  private _cancelAwayListeners: Set<() => void> = new Set()

  private _boundOnLockScreen: () => void
  private _boundOnUnlockScreen: () => void
  private _boundOnSuspend: () => void
  private _boundOnResume: () => void
  private _unsubscribeMonitoring: (() => void) | null = null

  constructor(monitoring?: IMonitoringService, thresholdSeconds: number = 300) {
    this._monitoring = monitoring || monitoringService
    this._thresholdSeconds = thresholdSeconds

    this._boundOnLockScreen = this.handleLockScreen.bind(this)
    this._boundOnUnlockScreen = this.handleUnlockScreen.bind(this)
    this._boundOnSuspend = this.handleSuspend.bind(this)
    this._boundOnResume = this.handleResume.bind(this)

    // Listen to master monitoring state changes
    this._unsubscribeMonitoring = this._monitoring.onStatusChange((status) => {
      if (status.enabled) {
        this.handleMonitoringStarted()
      } else {
        this.handleMonitoringStopped()
      }
    })

    this.attachPowerMonitorListeners()
  }

  public get presenceState(): PresenceState {
    return this._presenceState
  }

  public get awayStartTime(): number | null {
    return this._awayStartTime
  }

  public get hasSuspended(): boolean {
    return this._hasSuspended
  }

  public get currentAwayReason(): 'idle' | 'locked' | 'suspend' | null {
    return this._currentAwayReason
  }

  public getMonitoringService(): IMonitoringService {
    return this._monitoring
  }

  public getPresenceState(): PresenceState {
    return this._presenceState
  }

  public checkInactivity(): void {
    this.pollIdleState()
  }

  public get thresholdSeconds(): number {
    return this._thresholdSeconds
  }

  public setThresholdSeconds(seconds: number): void {
    if (typeof seconds === 'number' && seconds > 0) {
      this._thresholdSeconds = Math.round(seconds)
    }
  }

  public isAway(): boolean {
    return (
      this._presenceState === 'idle' ||
      this._presenceState === 'locked' ||
      this._presenceState === 'suspended'
    )
  }

  public onPresenceChange(listener: (presence: PresenceState) => void): () => void {
    this._presenceListeners.add(listener)
    return () => this._presenceListeners.delete(listener)
  }

  public onPresenceChanged(listener: (presence: PresenceState) => void): () => void {
    return this.onPresenceChange(listener)
  }

  public onAway(listener: (event: AwayEvent) => void): () => void {
    this._awayListeners.add(listener)
    return () => this._awayListeners.delete(listener)
  }

  public onEscalateAway(listener: (event: AwayEscalateEvent) => void): () => void {
    this._escalateAwayListeners.add(listener)
    return () => this._escalateAwayListeners.delete(listener)
  }

  public onReturn(listener: (event: ReturnEvent) => void): () => void {
    this._returnListeners.add(listener)
    return () => this._returnListeners.delete(listener)
  }

  public onCancelAway(listener: () => void): () => void {
    this._cancelAwayListeners.add(listener)
    return () => this._cancelAwayListeners.delete(listener)
  }

  private notifyEscalateAway(event: AwayEscalateEvent): void {
    for (const listener of this._escalateAwayListeners) {
      try {
        listener(event)
      } catch (err) {
        console.error('Error in escalate away listener:', err)
      }
    }
  }

  private canEscalateReason(targetReason: 'locked' | 'suspend'): boolean {
    if (!this._currentAwayReason) return true
    return REASON_HIERARCHY[targetReason] > REASON_HIERARCHY[this._currentAwayReason]
  }

  /**
   * Starts the inactivity detection polling loop if monitoring is ON.
   */
  public start(): void {
    if (!this._monitoring.isMonitoringActive()) {
      this.setPresence('monitoring-off')
      return
    }

    if (this._timer) return

    this.setPresence('active')
    this._timer = setInterval(() => {
      this.pollIdleState()
    }, this._pollingIntervalMs)
  }

  /**
   * Stops the inactivity detection polling loop.
   */
  public stop(): void {
    if (this._timer) {
      clearInterval(this._timer)
      this._timer = null
    }
  }

  /**
   * Cleans up powerMonitor event listeners.
   */
  public destroy(): void {
    this.stop()
    this.detachPowerMonitorListeners()
    if (this._unsubscribeMonitoring) {
      this._unsubscribeMonitoring()
      this._unsubscribeMonitoring = null
    }
    this._presenceListeners.clear()
    this._awayListeners.clear()
    this._escalateAwayListeners.clear()
    this._returnListeners.clear()
    this._cancelAwayListeners.clear()
  }

  /**
   * Periodic idle polling tick.
   * Gated: Executes ONLY while monitoring is ON.
   */
  public pollIdleState(): void {
    if (!this._monitoring.isMonitoringActive()) {
      this.handleMonitoringStopped()
      return
    }

    // While locked or suspended, do not poll system idle time
    if (this._presenceState === 'locked' || this._presenceState === 'suspended') {
      return
    }

    let idleTime = 0
    try {
      if (powerMonitor && typeof powerMonitor.getSystemIdleTime === 'function') {
        idleTime = powerMonitor.getSystemIdleTime()
      }
    } catch (err) {
      console.warn('[ResumeCue InactivityService] Failed to get system idle time:', err)
      return
    }

    const previousIdle = this._lastObservedIdleTime
    this._lastObservedIdleTime = idleTime

    // 1. Transition Active -> Idle
    if (this._presenceState === 'active') {
      if (idleTime >= this._thresholdSeconds) {
        this.transitionToAway('idle')
      }
      return
    }

    // 2. Transition Idle -> Active (User resumed activity)
    if (this._presenceState === 'idle') {
      // User interacted with mouse/keyboard: idle time dropped near 0 or fell cleanly below idle threshold
      if (
        idleTime < 5 ||
        (idleTime < previousIdle && idleTime < Math.min(30, this._thresholdSeconds))
      ) {
        this.transitionToReturn()
      }
    }
  }

  private handleMonitoringStarted(): void {
    this.setPresence('active')
    this._awayStartTime = null
    this._awayEpoch = this._monitoring.getEpoch()
    this._hasSuspended = false
    this._currentAwayReason = null
    this.start()
  }

  private handleMonitoringStopped(): void {
    this.stop()
    if (this.isAway()) {
      this.notifyCancelAway()
    }
    this._awayStartTime = null
    this._awayEpoch = null
    this._hasSuspended = false
    this._currentAwayReason = null
    this.setPresence('monitoring-off')
  }

  private handleLockScreen(): void {
    if (!this._monitoring.isMonitoringActive()) return
    const prevState = this._presenceState

    if (prevState === 'active') {
      this.transitionToAway('locked')
    } else if (prevState === 'idle') {
      // Escalated to locked without double-triggering away period
      this.setPresence('locked')
      if (this.canEscalateReason('locked')) {
        this._currentAwayReason = 'locked'
        this.notifyEscalateAway({ reason: 'locked' })
      }
    } else if (prevState === 'suspended' || this._hasSuspended) {
      // Preserve suspend awareness; suspend has higher hierarchy than locked
    }
  }

  private handleUnlockScreen(): void {
    if (!this._monitoring.isMonitoringActive()) return

    if (this._presenceState === 'locked' || this.isAway()) {
      this.transitionToReturn()
    }
  }

  private handleSuspend(): void {
    if (!this._monitoring.isMonitoringActive()) return
    const prevState = this._presenceState

    this._hasSuspended = true

    if (prevState === 'active') {
      this.transitionToAway('suspend')
    } else if (this.isAway()) {
      this.setPresence('suspended')
      if (this.canEscalateReason('suspend')) {
        this._currentAwayReason = 'suspend'
        this.notifyEscalateAway({ reason: 'suspend' })
      }
    } else {
      this.setPresence('suspended')
    }
  }

  private handleResume(): void {
    if (!this._monitoring.isMonitoringActive()) return

    // Critical Requirement: Do NOT falsely trigger return if laptop resumed while screen is locked
    let isLocked = false
    try {
      if (powerMonitor && typeof powerMonitor.getSystemIdleState === 'function') {
        const state = powerMonitor.getSystemIdleState(1)
        if (state === 'locked') {
          isLocked = true
        }
      }
    } catch {
      // ignore
    }

    if (isLocked) {
      // System resumed from sleep, but screen remains locked at login/PIN prompt.
      // Transition presence to 'locked' so unlock will subsequently trigger return,
      // but crucially preserve _hasSuspended and _currentAwayReason ('suspend').
      this.setPresence('locked')
    } else if (this._presenceState === 'suspended' || this._hasSuspended) {
      // If unlocked and active, return
      this.transitionToReturn()
    }
  }

  private transitionToAway(reason: 'idle' | 'locked' | 'suspend'): void {
    if (!this._monitoring.isMonitoringActive() || this.isAway()) return

    const now = Date.now()
    this._awayStartTime = now
    this._awayEpoch = this._monitoring.getEpoch()
    this._currentAwayReason = reason
    this._hasSuspended = reason === 'suspend'
    const startedAtIso = new Date(now).toISOString()

    this.setPresence(reason === 'suspend' ? 'suspended' : reason)
    this.notifyAway({ reason, startedAt: startedAtIso })
  }

  private transitionToReturn(): void {
    if (!this.isAway()) return
    if (
      !this._monitoring.isMonitoringActive() ||
      (this._awayEpoch !== null && this._monitoring.getEpoch() !== this._awayEpoch)
    ) {
      this.notifyCancelAway()
      this._awayStartTime = null
      this._awayEpoch = null
      this._hasSuspended = false
      this._currentAwayReason = null
      return
    }

    const now = Date.now()
    const returnTimeIso = new Date(now).toISOString()

    this._awayStartTime = null
    this._awayEpoch = null
    this._hasSuspended = false
    this._currentAwayReason = null
    this.setPresence('active')
    this.notifyReturn({ returnTime: returnTimeIso })
  }

  private setPresence(newState: PresenceState): void {
    if (this._presenceState !== newState) {
      this._presenceState = newState
      for (const listener of this._presenceListeners) {
        try {
          listener(newState)
        } catch (err) {
          console.error('Error in presence listener:', err)
        }
      }
    }
  }

  private notifyAway(event: AwayEvent): void {
    for (const listener of this._awayListeners) {
      try {
        listener(event)
      } catch (err) {
        console.error('Error in away listener:', err)
      }
    }
  }

  private notifyReturn(event: ReturnEvent): void {
    for (const listener of this._returnListeners) {
      try {
        listener(event)
      } catch (err) {
        console.error('Error in return listener:', err)
      }
    }
  }

  private notifyCancelAway(): void {
    for (const listener of this._cancelAwayListeners) {
      try {
        listener()
      } catch (err) {
        console.error('Error in cancel away listener:', err)
      }
    }
  }

  private attachPowerMonitorListeners(): void {
    try {
      if (powerMonitor && typeof powerMonitor.on === 'function') {
        powerMonitor.on('lock-screen', this._boundOnLockScreen)
        powerMonitor.on('unlock-screen', this._boundOnUnlockScreen)
        powerMonitor.on('suspend', this._boundOnSuspend)
        powerMonitor.on('resume', this._boundOnResume)
      }
    } catch (err) {
      console.warn('[ResumeCue InactivityService] PowerMonitor listener attach warning:', err)
    }
  }

  private detachPowerMonitorListeners(): void {
    try {
      if (powerMonitor && typeof powerMonitor.removeListener === 'function') {
        powerMonitor.removeListener('lock-screen', this._boundOnLockScreen)
        powerMonitor.removeListener('unlock-screen', this._boundOnUnlockScreen)
        powerMonitor.removeListener('suspend', this._boundOnSuspend)
        powerMonitor.removeListener('resume', this._boundOnResume)
      }
    } catch (err) {
      console.warn('[ResumeCue InactivityService] PowerMonitor listener detach warning:', err)
    }
  }
}

// Singleton inactivity service instance
export const inactivityService = new InactivityService()
