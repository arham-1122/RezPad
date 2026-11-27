import { contextBridge, ipcRenderer } from 'electron'
import {
  IPC_CHANNELS,
  MonitoringStatus,
  ResumeCueAPI,
  AppInfo,
  Checkpoint,
  CreateAttachmentInput,
  ActivityFilter,
  ActivitySession,
  ActivityStatus,
  ScreenshotSourceInfo,
  AttachmentDataResponse,
  ShortcutConfig,
  DisplayInfo,
  RegionCaptureSessionInfo,
  CroppedRegionResult,
  CropRegionInput,
  PresenceState,
  RecoveryContext,
  UserSettings,
  BackupExportResult,
  BackupRestoreResult,
  InterruptionPeriod,
  AnalyticsSummary,
  WorkSession,
  WorkSessionFilter,
  RecoveryHistoryFilter,
  RecoveryHistoryPage
} from '../shared/types'

/**
 * Preload API implementation.
 * Exposes ONLY safe, typed methods to the renderer process through contextBridge.
 * No raw ipcRenderer or Node.js primitives are leaked to the window object.
 */
const resumeCueAPI: ResumeCueAPI = {
  getMonitoringStatus: async (): Promise<MonitoringStatus> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_MONITORING_STATUS)
  },

  setMonitoringStatus: async (enabled: boolean): Promise<MonitoringStatus> => {
    if (typeof enabled !== 'boolean') {
      throw new TypeError('Preload validation failed: "enabled" must be a boolean')
    }
    return await ipcRenderer.invoke(IPC_CHANNELS.SET_MONITORING_STATUS, enabled)
  },

  onMonitoringStatusChanged: (callback: (status: MonitoringStatus) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: MonitoringStatus): void => {
      callback(status)
    }
    ipcRenderer.on(IPC_CHANNELS.ON_MONITORING_STATUS_CHANGED, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.ON_MONITORING_STATUS_CHANGED, listener)
    }
  },

  getAppInfo: async (): Promise<AppInfo> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_APP_INFO)
  },

  // Milestone 2 & 4 Checkpoint methods
  createCheckpoint: async (
    content: string,
    attachments?: CreateAttachmentInput[]
  ): Promise<Checkpoint> => {
    if (typeof content !== 'string') {
      throw new TypeError('Preload validation failed: "content" must be a string')
    }
    return await ipcRenderer.invoke(IPC_CHANNELS.CREATE_CHECKPOINT, content, attachments)
  },

  getCheckpoints: async (): Promise<Checkpoint[]> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_CHECKPOINTS)
  },

  getCheckpointById: async (id: string): Promise<Checkpoint | null> => {
    if (typeof id !== 'string') {
      throw new TypeError('Preload validation failed: "id" must be a string')
    }
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_CHECKPOINT_BY_ID, id)
  },

  updateCheckpoint: async (
    id: string,
    content: string,
    addAttachments?: CreateAttachmentInput[],
    removeAttachmentIds?: string[]
  ): Promise<Checkpoint> => {
    if (typeof id !== 'string' || typeof content !== 'string') {
      throw new TypeError('Preload validation failed: "id" and "content" must be strings')
    }
    return await ipcRenderer.invoke(IPC_CHANNELS.UPDATE_CHECKPOINT, {
      id,
      content,
      addAttachments,
      removeAttachmentIds
    })
  },

  deleteCheckpoint: async (id: string): Promise<boolean> => {
    if (typeof id !== 'string') {
      throw new TypeError('Preload validation failed: "id" must be a string')
    }
    return await ipcRenderer.invoke(IPC_CHANNELS.DELETE_CHECKPOINT, id)
  },

  // Milestone 3 methods
  getActivitySessions: async (filter?: ActivityFilter): Promise<ActivitySession[]> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_ACTIVITY_SESSIONS, filter)
  },

  getActivityCount: async (filter?: ActivityFilter): Promise<number> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_ACTIVITY_COUNT, filter)
  },

  getCurrentActivity: async (): Promise<ActivityStatus> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_CURRENT_ACTIVITY)
  },

  onActivityUpdated: (callback: (status: ActivityStatus) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: ActivityStatus): void => {
      callback(status)
    }
    ipcRenderer.on(IPC_CHANNELS.ON_ACTIVITY_UPDATED, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.ON_ACTIVITY_UPDATED, listener)
    }
  },

  onExtensionStatusChanged: (callback: (connected: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, connected: boolean): void => {
      callback(connected)
    }
    ipcRenderer.on(IPC_CHANNELS.ON_EXTENSION_STATUS_CHANGED, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.ON_EXTENSION_STATUS_CHANGED, listener)
    }
  },

  // Milestone 4 methods
  getScreenshotSources: async (): Promise<ScreenshotSourceInfo[]> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_SCREENSHOT_SOURCES)
  },

  getAttachmentData: async (attachmentId: string): Promise<AttachmentDataResponse | null> => {
    if (typeof attachmentId !== 'string') {
      throw new TypeError('Preload validation failed: "attachmentId" must be a string')
    }
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_ATTACHMENT_DATA, attachmentId)
  },

  deleteAttachment: async (attachmentId: string): Promise<boolean> => {
    if (typeof attachmentId !== 'string') {
      throw new TypeError('Preload validation failed: "attachmentId" must be a string')
    }
    return await ipcRenderer.invoke(IPC_CHANNELS.DELETE_ATTACHMENT, attachmentId)
  },

  getShortcutConfig: async (): Promise<ShortcutConfig> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_SHORTCUT_CONFIG)
  },

  setShortcutConfig: async (accelerator: string): Promise<ShortcutConfig> => {
    if (typeof accelerator !== 'string') {
      throw new TypeError('Preload validation failed: "accelerator" must be a string')
    }
    return await ipcRenderer.invoke(IPC_CHANNELS.SET_SHORTCUT_CONFIG, accelerator)
  },

  onTriggerQuickCheckpoint: (callback: () => void): (() => void) => {
    const listener = (): void => {
      callback()
    }
    ipcRenderer.on(IPC_CHANNELS.ON_TRIGGER_QUICK_CHECKPOINT, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.ON_TRIGGER_QUICK_CHECKPOINT, listener)
    }
  },

  // Custom Region Capture methods
  getDisplays: async (): Promise<DisplayInfo[]> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_DISPLAYS)
  },

  startRegionCapture: async (displayId?: string): Promise<RegionCaptureSessionInfo> => {
    if (displayId !== undefined && typeof displayId !== 'string') {
      throw new TypeError('Preload validation failed: "displayId" must be a string if provided')
    }
    return await ipcRenderer.invoke(IPC_CHANNELS.START_REGION_CAPTURE, displayId)
  },

  cropRegionScreenshot: async (input: CropRegionInput): Promise<CroppedRegionResult> => {
    if (!input || typeof input !== 'object') {
      throw new TypeError('Preload validation failed: input must be an object')
    }
    if (typeof input.sessionId !== 'string') {
      throw new TypeError('Preload validation failed: "sessionId" must be a string')
    }
    if (!input.rect || typeof input.rect !== 'object') {
      throw new TypeError('Preload validation failed: "rect" must be an object')
    }
    return await ipcRenderer.invoke(IPC_CHANNELS.CROP_REGION_SCREENSHOT, input)
  },

  discardRegionSession: async (sessionId: string): Promise<boolean> => {
    if (typeof sessionId !== 'string') {
      throw new TypeError('Preload validation failed: "sessionId" must be a string')
    }
    return await ipcRenderer.invoke(IPC_CHANNELS.DISCARD_REGION_SESSION, sessionId)
  },

  getActiveRegionSession: async (): Promise<RegionCaptureSessionInfo | null> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_ACTIVE_REGION_SESSION)
  },

  onRegionCropCompleted: (callback: (result: CroppedRegionResult) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, result: CroppedRegionResult): void => {
      callback(result)
    }
    ipcRenderer.on(IPC_CHANNELS.ON_REGION_CROP_COMPLETED, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.ON_REGION_CROP_COMPLETED, listener)
    }
  },

  onRegionCropCancelled: (callback: () => void): (() => void) => {
    const listener = (): void => {
      callback()
    }
    ipcRenderer.on(IPC_CHANNELS.ON_REGION_CROP_CANCELLED, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.ON_REGION_CROP_CANCELLED, listener)
    }
  },

  // Milestone 5: Recovery, Settings, Backup methods
  getPresenceState: async (): Promise<PresenceState> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_PRESENCE_STATE)
  },

  onPresenceStateChanged: (callback: (presence: PresenceState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, presence: PresenceState): void => {
      callback(presence)
    }
    ipcRenderer.on(IPC_CHANNELS.ON_PRESENCE_STATE_CHANGED, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.ON_PRESENCE_STATE_CHANGED, listener)
    }
  },

  getRecoveryContext: async (): Promise<RecoveryContext | null> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_RECOVERY_CONTEXT)
  },

  dismissRecovery: async (interruptionId?: string): Promise<boolean> => {
    if (interruptionId !== undefined && typeof interruptionId !== 'string') {
      throw new TypeError('Preload validation failed: interruptionId must be a string')
    }
    return await ipcRenderer.invoke(IPC_CHANNELS.DISMISS_RECOVERY, interruptionId)
  },

  onRecoveryTriggered: (callback: (context: RecoveryContext) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, context: RecoveryContext): void => {
      callback(context)
    }
    ipcRenderer.on(IPC_CHANNELS.ON_RECOVERY_TRIGGERED, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.ON_RECOVERY_TRIGGERED, listener)
    }
  },

  getUserSettings: async (): Promise<UserSettings> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_USER_SETTINGS)
  },

  setUserSettings: async (settings: Partial<UserSettings>): Promise<UserSettings> => {
    if (!settings || typeof settings !== 'object') {
      throw new TypeError('Preload validation failed: settings must be an object')
    }
    return await ipcRenderer.invoke(IPC_CHANNELS.SET_USER_SETTINGS, settings)
  },

  openSafeUrl: async (url: string): Promise<boolean> => {
    if (typeof url !== 'string') {
      throw new TypeError('Preload validation failed: url must be a string')
    }
    return await ipcRenderer.invoke(IPC_CHANNELS.OPEN_SAFE_URL, url)
  },

  exportBackup: async (): Promise<BackupExportResult> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.EXPORT_BACKUP)
  },

  importBackup: async (): Promise<BackupRestoreResult> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.IMPORT_BACKUP)
  },

  getInterruptions: async (limit?: number): Promise<InterruptionPeriod[]> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_INTERRUPTIONS, limit)
  },

  getAnalyticsSummary: async (): Promise<AnalyticsSummary> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_ANALYTICS_SUMMARY)
  },

  // Milestone 9: Work Sessions, Recovery History & Item Controls
  getWorkSessions: async (filter?: WorkSessionFilter): Promise<WorkSession[]> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_WORK_SESSIONS, filter)
  },

  getRecoveryHistory: async (filter?: RecoveryHistoryFilter): Promise<RecoveryHistoryPage> => {
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_RECOVERY_HISTORY, filter)
  },

  getRecoveryForInterruption: async (interruptionId: string): Promise<RecoveryContext | null> => {
    if (typeof interruptionId !== 'string' || !interruptionId.trim()) {
      throw new TypeError('Preload validation failed: interruptionId must be a non-empty string')
    }
    return await ipcRenderer.invoke(IPC_CHANNELS.GET_RECOVERY_FOR_INTERRUPTION, interruptionId)
  },

  excludeRecoveryItem: async (
    interruptionId: string,
    itemKey: string
  ): Promise<RecoveryContext | null> => {
    if (typeof interruptionId !== 'string' || !interruptionId.trim()) {
      throw new TypeError('Preload validation failed: interruptionId must be a non-empty string')
    }
    if (typeof itemKey !== 'string' || !itemKey.trim()) {
      throw new TypeError('Preload validation failed: itemKey must be a non-empty string')
    }
    return await ipcRenderer.invoke(IPC_CHANNELS.EXCLUDE_RECOVERY_ITEM, {
      interruptionId,
      itemKey
    })
  }
}

// Expose safe API via contextBridge
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('resumeCue', resumeCueAPI)
    // Alias to api for backwards compatibility with starter template
    contextBridge.exposeInMainWorld('api', resumeCueAPI)
  } catch (error) {
    console.error('Failed to expose preload API via contextBridge:', error)
  }
} else {
  // Fallback for non-isolated contexts (safety safeguard, though contextIsolation is enforced)
  // @ts-ignore (renderer typing)
  window.resumeCue = resumeCueAPI
  // @ts-ignore (renderer typing)
  window.api = resumeCueAPI
}
