import { ipcMain, BrowserWindow, app } from 'electron'
import { IPC_CHANNELS, AppInfo, MonitoringStatus } from '../../shared/types'
import { monitoringService } from '../services/monitoringService'
import { assertTrustedIpcSender } from './ipcSecurity'

/**
 * Validates incoming IPC payloads defensively to prevent arbitrary code execution or invalid state.
 */
export function validateBooleanPayload(payload: unknown): boolean {
  if (typeof payload !== 'boolean') {
    throw new TypeError(
      `Invalid IPC payload: Expected boolean for monitoring status, received ${typeof payload}`
    )
  }
  return payload
}

let unsubscribeMonitoringStatus: (() => void) | null = null

/**
 * Registers all secure IPC handlers for the main process.
 */
export function registerMonitoringIpc(): void {
  // Ensure tray/backup/lifecycle monitoring transitions sync to all renderer windows
  if (unsubscribeMonitoringStatus) {
    unsubscribeMonitoringStatus()
  }
  unsubscribeMonitoringStatus = monitoringService.onStatusChange((status) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
        window.webContents.send(IPC_CHANNELS.ON_MONITORING_STATUS_CHANGED, status)
      }
    }
  })

  // Query current monitoring status
  ipcMain.handle(
    IPC_CHANNELS.GET_MONITORING_STATUS,
    (event): MonitoringStatus => {
      assertTrustedIpcSender(event)
      return monitoringService.getStatus()
    }
  )

  // Toggle or set monitoring status
  ipcMain.handle(
    IPC_CHANNELS.SET_MONITORING_STATUS,
    (event, payload: unknown): MonitoringStatus => {
      assertTrustedIpcSender(event)
      const enabled = validateBooleanPayload(payload)
      return enabled ? monitoringService.startMonitoring() : monitoringService.stopMonitoring()
    }
  )

  // Get application and environment info safely
  ipcMain.handle(
    IPC_CHANNELS.GET_APP_INFO,
    (event): AppInfo => {
      assertTrustedIpcSender(event)
      return {
        name: 'RezPad',
        version: app.getVersion() || '1.0.0',
        electronVersion: process.versions.electron || 'unknown',
        chromeVersion: process.versions.chrome || 'unknown',
        nodeVersion: process.versions.node || 'unknown',
        platform: process.platform
      }
    }
  )
}

