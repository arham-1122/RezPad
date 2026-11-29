import { ipcMain, BrowserWindow } from 'electron'
import {
  IPC_CHANNELS,
  PresenceState,
  RecoveryContext,
  UserSettings,
  BackupExportResult,
  BackupRestoreResult,
  InterruptionPeriod,
  WorkSession,
  WorkSessionFilter,
  RecoveryHistoryFilter,
  RecoveryHistoryPage
} from '../../shared/types'
import { inactivityService } from '../services/inactivityService'
import { ContextRecoveryService } from '../services/contextRecoveryService'
import { BackupService } from '../services/backupService'
import { PreferencesRepository } from '../database/preferencesRepository'
import { InterruptionRepository } from '../database/interruptionRepository'
import { getDatabaseManager } from '../database/db'
import { assertTrustedIpcSender } from './ipcSecurity'

let recoveryServiceInstance: ContextRecoveryService | null = null
let backupServiceInstance: BackupService | null = null
let unsubscribePresenceState: (() => void) | null = null

export function initRecoveryServices(
  recoveryService: ContextRecoveryService,
  backupService: BackupService
): void {
  recoveryServiceInstance = recoveryService
  backupServiceInstance = backupService
}

export function validateInterruptionsLimit(limitPayload: unknown): number {
  if (limitPayload === undefined || limitPayload === null) {
    return 50
  }
  if (
    typeof limitPayload !== 'number' ||
    !Number.isInteger(limitPayload) ||
    limitPayload <= 0 ||
    limitPayload > 500
  ) {
    throw new TypeError(
      'Invalid IPC payload: "limit" must be a positive integer between 1 and 500'
    )
  }
  return limitPayload
}

export function validateUserSettingsPayload(newSettingsPayload: unknown): {
  inactivityThresholdMs?: number
  notificationsEnabled?: boolean
  closeToTray?: boolean
} {
  if (!newSettingsPayload || typeof newSettingsPayload !== 'object' || Array.isArray(newSettingsPayload)) {
    throw new TypeError('Invalid payload: settings must be an object')
  }
  const p = newSettingsPayload as Record<string, unknown>
  const validated: {
    inactivityThresholdMs?: number
    notificationsEnabled?: boolean
    closeToTray?: boolean
  } = {}

  if ('inactivityThresholdMs' in p && p.inactivityThresholdMs !== undefined) {
    if (
      typeof p.inactivityThresholdMs !== 'number' ||
      !Number.isFinite(p.inactivityThresholdMs) ||
      p.inactivityThresholdMs < 1000 ||
      p.inactivityThresholdMs > 24 * 60 * 60 * 1000
    ) {
      throw new TypeError(
        'Invalid payload: inactivityThresholdMs must be between 1000 and 86400000 ms'
      )
    }
    validated.inactivityThresholdMs = Math.round(p.inactivityThresholdMs)
  }

  if ('notificationsEnabled' in p && p.notificationsEnabled !== undefined) {
    if (typeof p.notificationsEnabled !== 'boolean') {
      throw new TypeError('Invalid payload: notificationsEnabled must be a boolean')
    }
    validated.notificationsEnabled = p.notificationsEnabled
  }

  if ('closeToTray' in p && p.closeToTray !== undefined) {
    if (typeof p.closeToTray !== 'boolean') {
      throw new TypeError('Invalid payload: closeToTray must be a boolean')
    }
    validated.closeToTray = p.closeToTray
  }

  return validated
}

export function validateWorkSessionFilter(rawFilter: unknown): WorkSessionFilter | undefined {
  if (rawFilter === undefined || rawFilter === null) return undefined
  if (typeof rawFilter !== 'object' || Array.isArray(rawFilter)) {
    throw new TypeError('Invalid IPC payload: work session filter must be an object')
  }
  const f = rawFilter as Record<string, unknown>
  const validated: WorkSessionFilter = {}

  if ('limit' in f && f.limit !== undefined) {
    if (typeof f.limit !== 'number' || !Number.isInteger(f.limit) || f.limit < 1 || f.limit > 100) {
      throw new TypeError('Invalid IPC payload: limit must be an integer between 1 and 100')
    }
    validated.limit = f.limit
  }

  if ('startIso' in f && f.startIso !== undefined) {
    if (typeof f.startIso !== 'string' || Number.isNaN(Date.parse(f.startIso))) {
      throw new TypeError('Invalid IPC payload: startIso must be a valid ISO date string')
    }
    validated.startIso = f.startIso
  }

  if ('endIso' in f && f.endIso !== undefined) {
    if (typeof f.endIso !== 'string' || Number.isNaN(Date.parse(f.endIso))) {
      throw new TypeError('Invalid IPC payload: endIso must be a valid ISO date string')
    }
    validated.endIso = f.endIso
  }

  return validated
}

export function validateRecoveryHistoryFilter(rawFilter: unknown): RecoveryHistoryFilter | undefined {
  if (rawFilter === undefined || rawFilter === null) return undefined
  if (typeof rawFilter !== 'object' || Array.isArray(rawFilter)) {
    throw new TypeError('Invalid IPC payload: recovery history filter must be an object')
  }
  const f = rawFilter as Record<string, unknown>
  const validated: RecoveryHistoryFilter = {}

  if ('limit' in f && f.limit !== undefined) {
    if (typeof f.limit !== 'number' || !Number.isInteger(f.limit) || f.limit < 1 || f.limit > 100) {
      throw new TypeError('Invalid IPC payload: limit must be an integer between 1 and 100')
    }
    validated.limit = f.limit
  }

  if ('offset' in f && f.offset !== undefined) {
    if (typeof f.offset !== 'number' || !Number.isInteger(f.offset) || f.offset < 0 || f.offset > 1000000) {
      throw new TypeError('Invalid IPC payload: offset must be a non-negative integer')
    }
    validated.offset = f.offset
  }

  if ('includeDismissed' in f && f.includeDismissed !== undefined) {
    if (typeof f.includeDismissed !== 'boolean') {
      throw new TypeError('Invalid IPC payload: includeDismissed must be a boolean')
    }
    validated.includeDismissed = f.includeDismissed
  }

  return validated
}

export function validateRecoveryId(idPayload: unknown, fieldName: string = 'interruptionId'): string {
  if (typeof idPayload !== 'string' || !idPayload.trim() || idPayload.length > 256) {
    throw new TypeError(`Invalid IPC payload: "${fieldName}" must be a non-empty string`)
  }
  return idPayload.trim()
}

export function validateExcludeRecoveryItemPayload(rawPayload: unknown): {
  interruptionId: string
  itemKey: string
} {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    throw new TypeError('Invalid IPC payload: expected object for excludeRecoveryItem')
  }
  const p = rawPayload as Record<string, unknown>
  const interruptionId = validateRecoveryId(p.interruptionId, 'interruptionId')
  if (typeof p.itemKey !== 'string' || !p.itemKey.trim() || p.itemKey.length > 512) {
    throw new TypeError('Invalid IPC payload: "itemKey" must be a non-empty string under 512 chars')
  }
  return {
    interruptionId,
    itemKey: p.itemKey.trim()
  }
}

export function registerRecoveryIpc(): void {
  if (unsubscribePresenceState) {
    unsubscribePresenceState()
  }
  unsubscribePresenceState = inactivityService.onPresenceChange((presence) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(IPC_CHANNELS.ON_PRESENCE_STATE_CHANGED, presence)
      }
    }
  })

  const getPrefsRepo = (): PreferencesRepository => {
    return new PreferencesRepository(getDatabaseManager().getDatabase())
  }

  const getInterruptionRepo = (): InterruptionRepository => {
    return new InterruptionRepository(getDatabaseManager().getDatabase())
  }

  // 1. Get presence state
  ipcMain.handle(
    IPC_CHANNELS.GET_PRESENCE_STATE,
    async (event): Promise<PresenceState> => {
      try {
        assertTrustedIpcSender(event)
        return inactivityService.presenceState
      } catch (err) {
        console.error('[RecoveryIPC] GET_PRESENCE_STATE error:', err)
        throw err
      }
    }
  )

  // 2. Get pending recovery context
  ipcMain.handle(
    IPC_CHANNELS.GET_RECOVERY_CONTEXT,
    async (event): Promise<RecoveryContext | null> => {
      try {
        assertTrustedIpcSender(event)
        return recoveryServiceInstance ? recoveryServiceInstance.getPendingRecoveryContext() : null
      } catch (err) {
        console.error('[RecoveryIPC] GET_RECOVERY_CONTEXT error:', err)
        throw err
      }
    }
  )

  // 3. Dismiss active or specific historical recovery card
  ipcMain.handle(
    IPC_CHANNELS.DISMISS_RECOVERY,
    async (event, interruptionIdPayload?: unknown): Promise<boolean> => {
      try {
        assertTrustedIpcSender(event)
        if (!recoveryServiceInstance) return true
        if (interruptionIdPayload !== undefined && interruptionIdPayload !== null) {
          const validId = validateRecoveryId(interruptionIdPayload, 'interruptionId')
          return recoveryServiceInstance.dismissRecovery(validId)
        }
        return recoveryServiceInstance.dismissRecovery()
      } catch (err) {
        console.error('[RecoveryIPC] DISMISS_RECOVERY error:', err)
        throw err
      }
    }
  )

  // 4. Get User Settings
  ipcMain.handle(
    IPC_CHANNELS.GET_USER_SETTINGS,
    async (event): Promise<UserSettings> => {
      try {
        assertTrustedIpcSender(event)
        const prefs = getPrefsRepo()
        return {
          inactivityThresholdMs: prefs.getPreference('inactivityThresholdMs', 300000),
          notificationsEnabled: prefs.getPreference('notificationsEnabled', true),
          closeToTray: prefs.getPreference('closeToTray', true)
        }
      } catch (err) {
        console.error('[RecoveryIPC] GET_USER_SETTINGS error:', err)
        throw err
      }
    }
  )

  // 5. Set User Settings
  ipcMain.handle(
    IPC_CHANNELS.SET_USER_SETTINGS,
    async (event, newSettingsPayload: unknown): Promise<UserSettings> => {
      try {
        assertTrustedIpcSender(event)
        const validated = validateUserSettingsPayload(newSettingsPayload)
        const prefs = getPrefsRepo()

        if (validated.inactivityThresholdMs !== undefined) {
          prefs.setPreference('inactivityThresholdMs', validated.inactivityThresholdMs)
          inactivityService.setThresholdSeconds(validated.inactivityThresholdMs / 1000)
        }

        if (validated.notificationsEnabled !== undefined) {
          prefs.setPreference('notificationsEnabled', validated.notificationsEnabled)
        }

        if (validated.closeToTray !== undefined) {
          prefs.setPreference('closeToTray', validated.closeToTray)
        }

        return {
          inactivityThresholdMs: prefs.getPreference('inactivityThresholdMs', 300000),
          notificationsEnabled: prefs.getPreference('notificationsEnabled', true),
          closeToTray: prefs.getPreference('closeToTray', true)
        }
      } catch (err) {
        console.error('[RecoveryIPC] SET_USER_SETTINGS error:', err)
        throw err
      }
    }
  )

  // 6. Open Safe Website URL
  ipcMain.handle(
    IPC_CHANNELS.OPEN_SAFE_URL,
    async (event, urlPayload: unknown): Promise<boolean> => {
      assertTrustedIpcSender(event)
      if (typeof urlPayload !== 'string') {
        throw new TypeError('Invalid payload: url must be a string')
      }
      return recoveryServiceInstance
        ? await recoveryServiceInstance.openSafeUrl(urlPayload)
        : false
    }
  )

  // 7. Export Backup
  ipcMain.handle(
    IPC_CHANNELS.EXPORT_BACKUP,
    async (event): Promise<BackupExportResult> => {
      assertTrustedIpcSender(event)
      return backupServiceInstance
        ? await backupServiceInstance.exportBackup()
        : { success: false, error: 'Backup service not initialized' }
    }
  )

  // 8. Import Backup
  ipcMain.handle(
    IPC_CHANNELS.IMPORT_BACKUP,
    async (event): Promise<BackupRestoreResult> => {
      assertTrustedIpcSender(event)
      return backupServiceInstance
        ? await backupServiceInstance.importBackup()
        : {
            success: false,
            checkpointsRestored: 0,
            activitiesRestored: 0,
            attachmentsRestored: 0,
            error: 'Backup service not initialized'
          }
    }
  )

  // 9. Get historical interruptions
  ipcMain.handle(
    IPC_CHANNELS.GET_INTERRUPTIONS,
    async (event, limitPayload: unknown): Promise<InterruptionPeriod[]> => {
      try {
        assertTrustedIpcSender(event)
        const limit = validateInterruptionsLimit(limitPayload)
        return getInterruptionRepo().findAll(limit)
      } catch (err) {
        console.error('[RecoveryIPC] GET_INTERRUPTIONS error:', err)
        throw err
      }
    }
  )

  // 10. Get reconstructed work sessions
  ipcMain.handle(
    IPC_CHANNELS.GET_WORK_SESSIONS,
    async (event, filterPayload: unknown): Promise<WorkSession[]> => {
      try {
        assertTrustedIpcSender(event)
        const filter = validateWorkSessionFilter(filterPayload)
        if (!recoveryServiceInstance) {
          throw new Error('Recovery service is not initialized')
        }
        return recoveryServiceInstance.getWorkSessions(filter)
      } catch (err) {
        console.error('[RecoveryIPC] GET_WORK_SESSIONS error:', err)
        throw err
      }
    }
  )

  // 11. Get paginated recovery history
  ipcMain.handle(
    IPC_CHANNELS.GET_RECOVERY_HISTORY,
    async (event, filterPayload: unknown): Promise<RecoveryHistoryPage> => {
      try {
        assertTrustedIpcSender(event)
        const filter = validateRecoveryHistoryFilter(filterPayload)
        if (!recoveryServiceInstance) {
          throw new Error('Recovery service is not initialized')
        }
        return recoveryServiceInstance.getRecoveryHistory(filter)
      } catch (err) {
        console.error('[RecoveryIPC] GET_RECOVERY_HISTORY error:', err)
        throw err
      }
    }
  )

  // 12. Get full recovery context and timeline for a historical interruption
  ipcMain.handle(
    IPC_CHANNELS.GET_RECOVERY_FOR_INTERRUPTION,
    async (event, interruptionIdPayload: unknown): Promise<RecoveryContext | null> => {
      try {
        assertTrustedIpcSender(event)
        const validId = validateRecoveryId(interruptionIdPayload, 'interruptionId')
        if (!recoveryServiceInstance) {
          throw new Error('Recovery service is not initialized')
        }
        return recoveryServiceInstance.getRecoveryForInterruption(validId)
      } catch (err) {
        console.error('[RecoveryIPC] GET_RECOVERY_FOR_INTERRUPTION error:', err)
        throw err
      }
    }
  )

  // 13. Exclude/hide a recovery item without mutating activity history
  ipcMain.handle(
    IPC_CHANNELS.EXCLUDE_RECOVERY_ITEM,
    async (event, rawPayload: unknown): Promise<RecoveryContext | null> => {
      try {
        assertTrustedIpcSender(event)
        const { interruptionId, itemKey } = validateExcludeRecoveryItemPayload(rawPayload)
        if (!recoveryServiceInstance) {
          throw new Error('Recovery service is not initialized')
        }
        return recoveryServiceInstance.excludeRecoveryItem(interruptionId, itemKey)
      } catch (err) {
        console.error('[RecoveryIPC] EXCLUDE_RECOVERY_ITEM error:', err)
        throw err
      }
    }
  )
}

