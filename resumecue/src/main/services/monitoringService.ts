import { MonitoringStatus } from '../../shared/types'

/**
 * Custom error thrown when any capture or monitoring action is attempted
 * while the monitoring master switch is OFF.
 */
export class PrivacyGateError extends Error {
  public readonly operationName: string

  constructor(operationName: string, message?: string) {
    super(
      message ||
        `Privacy gate blocked "${operationName}": Monitoring is OFF. No desktop activity, browser data, screenshots, or audio may be collected or stored.`
    )
    this.name = 'PrivacyGateError'
    this.operationName = operationName
    Object.setPrototypeOf(this, PrivacyGateError.prototype)
  }
}

/**
 * Interface contract for the central monitoring service.
 * Enforces that all future activity collectors and recording mechanisms
 * can only operate through an enabled monitoring gate.
 */
export interface IMonitoringService {
  isMonitoringActive(): boolean
  getStatus(): MonitoringStatus
  startMonitoring(): MonitoringStatus
  stopMonitoring(): MonitoringStatus
  onStatusChange(listener: (status: MonitoringStatus) => void): () => void
  assertMonitoringGate(operationName: string, expectedEpoch?: number): void
  executeWithGate<T>(operationName: string, action: (epoch: number) => Promise<T> | T): Promise<T>
  reset(): void
  getEpoch(): number
  isEpochValid(epoch: number): boolean
  canCollect(): boolean
}

/**
 * MonitoringService is the single source of truth for the application's
 * monitoring state.
 *
 * Privacy Guarantees:
 * - Always initializes with monitoring disabled (`enabled: false`).
 * - Monitoring state is strictly in-memory: it is never written to disk or config.
 * - Every application restart resets monitoring to OFF.
 * - The gate methods (assertMonitoringGate, executeWithGate) guarantee that
 *   no future collectors can collect or persist data unless explicitly enabled.
 * - Session epoch token invalidates in-flight asynchronous operations immediately
 *   when monitoring is toggled OFF.
 */
export class MonitoringService implements IMonitoringService {
  private _enabled: boolean = false
  private _sessionStartTime: number | null = null
  private _updatedAt: number = Date.now()
  private _epoch: number = 0
  private _listeners: Set<(status: MonitoringStatus) => void> = new Set()

  /**
   * Returns whether monitoring is currently enabled.
   */
  public isMonitoringActive(): boolean {
    return this._enabled
  }

  /**
   * Centralized privacy check for data collection.
   */
  public canCollect(): boolean {
    return this._enabled
  }

  /**
   * Returns current session epoch generation.
   */
  public getEpoch(): number {
    return this._epoch
  }

  /**
   * Checks whether a specific session epoch remains active.
   */
  public isEpochValid(epoch: number): boolean {
    return this._enabled && this._epoch === epoch
  }

  /**
   * Returns a snapshot of the current monitoring status.
   */
  public getStatus(): MonitoringStatus {
    return {
      enabled: this._enabled,
      updatedAt: this._updatedAt,
      sessionStartTime: this._sessionStartTime
    }
  }

  /**
   * Enables monitoring for the current session.
   */
  public startMonitoring(): MonitoringStatus {
    if (!this._enabled) {
      this._enabled = true
      this._epoch++
      this._sessionStartTime = Date.now()
      this._updatedAt = Date.now()
      this.notifyListeners()
    }
    return this.getStatus()
  }

  /**
   * Immediately stops monitoring.
   * Cancels any active session tracking and invalidates in-flight session epochs.
   */
  public stopMonitoring(): MonitoringStatus {
    if (this._enabled) {
      this._enabled = false
      this._epoch++
      this._sessionStartTime = null
      this._updatedAt = Date.now()
      this.notifyListeners()
    }
    return this.getStatus()
  }

  /**
   * Subscribes a listener to status change events.
   * Returns an unsubscribe function.
   */
  public onStatusChange(listener: (status: MonitoringStatus) => void): () => void {
    this._listeners.add(listener)
    return () => {
      this._listeners.delete(listener)
    }
  }

  /**
   * Privacy Gatekeeper assertion.
   * Throws PrivacyGateError if monitoring is OFF or if the session epoch was invalidated.
   */
  public assertMonitoringGate(operationName: string, expectedEpoch?: number): void {
    if (!this._enabled) {
      throw new PrivacyGateError(operationName)
    }
    if (expectedEpoch !== undefined && this._epoch !== expectedEpoch) {
      throw new PrivacyGateError(
        operationName,
        `Privacy gate blocked "${operationName}": Monitoring session was invalidated during asynchronous operation.`
      )
    }
  }

  /**
   * Executes a capture or recording operation through the privacy gate.
   * Rejects immediately if monitoring is OFF, and re-validates the session epoch
   * upon completion to guarantee that stale operations cannot persist data.
   */
  public async executeWithGate<T>(
    operationName: string,
    action: (epoch: number) => Promise<T> | T
  ): Promise<T> {
    this.assertMonitoringGate(operationName)
    const epoch = this.getEpoch()
    const result = await action(epoch)
    this.assertMonitoringGate(operationName, epoch)
    return result
  }

  /**
   * Resets the monitoring state to initial OFF state.
   */
  public reset(): void {
    this.stopMonitoring()
  }

  private notifyListeners(): void {
    const status = this.getStatus()
    for (const listener of this._listeners) {
      try {
        listener(status)
      } catch (err) {
        console.error('Error in monitoring status change listener:', err)
      }
    }
  }
}

// Singleton instance for the Electron main process
export const monitoringService = new MonitoringService()

