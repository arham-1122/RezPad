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

/**
 * Registers all secure IPC handlers for the main process.
 */
export function registerMonitoringIpc(): void {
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
      const newStatus = enabled
        ? monitoringService.startMonitoring()
        : monitoringService.stopMonitoring()

      // Broadcast the state change to all active renderer windows
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(IPC_CHANNELS.ON_MONITORING_STATUS_CHANGED, newStatus)
        }
      }

      return newStatus
    }
  )

  // Get application and environment info safely
  ipcMain.handle(
    IPC_CHANNELS.GET_APP_INFO,
    (event): AppInfo => {
      assertTrustedIpcSender(event)
      return {
        name: 'Reflow',
        version: app.getVersion() || '1.0.0',
        electronVersion: process.versions.electron || 'unknown',
        chromeVersion: process.versions.chrome || 'unknown',
        nodeVersion: process.versions.node || 'unknown',
        platform: process.platform
      }
    }
  )
}

