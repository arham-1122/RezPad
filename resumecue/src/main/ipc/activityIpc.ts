import { ipcMain, BrowserWindow } from 'electron'
import {
  IPC_CHANNELS,
  ActivityFilter,
  ActivitySession,
  ActivityStatus,
  AnalyticsSummary
} from '../../shared/types'
import { activityService } from '../services/activityService'
import { assertTrustedIpcSender } from './ipcSecurity'

/**
 * Defensively validates activity filter parameters.
 */
export function validateActivityFilter(payload: unknown): ActivityFilter | undefined {
  if (payload === undefined || payload === null) {
    return undefined
  }
  if (typeof payload !== 'object') {
    throw new TypeError('Invalid IPC payload: "filter" must be an object')
  }

  const obj = payload as Record<string, unknown>
  const filter: ActivityFilter = {}

  if ('sourceType' in obj && obj.sourceType !== undefined) {
    if (obj.sourceType === 'desktop' || obj.sourceType === 'browser') {
      filter.sourceType = obj.sourceType
    } else {
      throw new TypeError('Invalid IPC payload: "sourceType" must be "desktop" or "browser"')
    }
  }

  if ('limit' in obj && obj.limit !== undefined) {
    if (
      typeof obj.limit === 'number' &&
      Number.isInteger(obj.limit) &&
      obj.limit > 0 &&
      obj.limit <= 1000
    ) {
      filter.limit = obj.limit
    } else {
      throw new TypeError(
        'Invalid IPC payload: "limit" must be a positive integer between 1 and 1000'
      )
    }
  }

  if ('offset' in obj && obj.offset !== undefined) {
    if (
      typeof obj.offset === 'number' &&
      Number.isInteger(obj.offset) &&
      obj.offset >= 0 &&
      obj.offset <= 1_000_000
    ) {
      filter.offset = obj.offset
    } else {
      throw new TypeError('Invalid IPC payload: "offset" must be a non-negative integer')
    }
  }

  if ('searchQuery' in obj && obj.searchQuery !== undefined) {
    if (typeof obj.searchQuery === 'string' && obj.searchQuery.length <= 500) {
      filter.searchQuery = obj.searchQuery
    } else {
      throw new TypeError(
        'Invalid IPC payload: "searchQuery" must be a string (max 500 characters)'
      )
    }
  }

  if ('dateFilter' in obj && obj.dateFilter !== undefined) {
    if (obj.dateFilter === 'today' || obj.dateFilter === 'yesterday') {
      filter.dateFilter = obj.dateFilter
    } else {
      throw new TypeError('Invalid IPC payload: "dateFilter" must be "today" or "yesterday"')
    }
  }

  return filter
}

/**
 * Validates and normalizes payload for GET_ACTIVITY_SESSIONS / GET_ACTIVITY_COUNT.
 */
export { validateActivityFilter as validateActivityQuery }

let unsubscribeActivityStatus: (() => void) | null = null

/**
 * Registers all IPC handlers for Windows Activity Monitoring and Chrome Extension sessions.
 */
export function registerActivityIpc(): void {
  // Query historical activity sessions
  ipcMain.handle(
    IPC_CHANNELS.GET_ACTIVITY_SESSIONS,
    async (event, filterPayload: unknown): Promise<ActivitySession[]> => {
      try {
        assertTrustedIpcSender(event)
        const validFilter = validateActivityFilter(filterPayload)
        return await activityService.getActivitySessions(validFilter)
      } catch (err) {
        console.error('[ActivityIPC] GET_ACTIVITY_SESSIONS error:', err)
        throw err
      }
    }
  )

  // Query total count of matching activity sessions for pagination
  ipcMain.handle(
    IPC_CHANNELS.GET_ACTIVITY_COUNT,
    async (event, filterPayload: unknown): Promise<number> => {
      try {
        assertTrustedIpcSender(event)
        const validFilter = validateActivityFilter(filterPayload)
        return await activityService.getActivityCount(validFilter)
      } catch (err) {
        console.error('[ActivityIPC] GET_ACTIVITY_COUNT error:', err)
        throw err
      }
    }
  )

  // Query current live activity status
  ipcMain.handle(
    IPC_CHANNELS.GET_CURRENT_ACTIVITY,
    (event): ActivityStatus => {
      try {
        assertTrustedIpcSender(event)
        return activityService.getStatus()
      } catch (err) {
        console.error('[ActivityIPC] GET_CURRENT_ACTIVITY error:', err)
        throw err
      }
    }
  )

  // Query extension connection status
  ipcMain.handle(
    IPC_CHANNELS.GET_EXTENSION_STATUS,
    (event): boolean => {
      try {
        assertTrustedIpcSender(event)
        return activityService.isExtensionConnected
      } catch (err) {
        console.error('[ActivityIPC] GET_EXTENSION_STATUS error:', err)
        throw err
      }
    }
  )

  // Query aggregated productivity analytics summary
  ipcMain.handle(
    IPC_CHANNELS.GET_ANALYTICS_SUMMARY,
    async (event): Promise<AnalyticsSummary> => {
      try {
        assertTrustedIpcSender(event)
        return await activityService.getAnalyticsSummary()
      } catch (err) {
        console.error('[ActivityIPC] GET_ANALYTICS_SUMMARY error:', err)
        throw err
      }
    }
  )

  // Broadcast activity status updates to all active Electron windows (idempotent listener)
  if (unsubscribeActivityStatus) {
    unsubscribeActivityStatus()
  }
  unsubscribeActivityStatus = activityService.onStatusChange((status: ActivityStatus) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(IPC_CHANNELS.ON_ACTIVITY_UPDATED, status)
        win.webContents.send(IPC_CHANNELS.ON_EXTENSION_STATUS_CHANGED, status.isExtensionConnected)
      }
    }
  })
}

