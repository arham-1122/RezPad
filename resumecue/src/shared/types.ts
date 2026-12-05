/**
 * Shared types and IPC contracts for ResumeCue.
 * Used across Main, Preload, and Renderer processes.
 */

export interface MonitoringStatus {
  enabled: boolean
  updatedAt: number
  sessionStartTime: number | null
}

export interface AppInfo {
  name: string
  version: string
  electronVersion: string
  chromeVersion: string
  nodeVersion: string
  platform: string
}

// Milestone 2 & 4: Checkpoint & Attachment Types
export type AttachmentType = 'audio' | 'image'

export interface CheckpointAttachment {
  id: string
  checkpointId: string
  type: AttachmentType
  mimeType: string
  relativePath: string
  fileSizeBytes: number
  durationMs: number | null
  createdAt: string // ISO 8601 UTC timestamp
}

export interface Checkpoint {
  id: string
  content: string
  createdAt: string // ISO 8601 UTC timestamp
  updatedAt: string // ISO 8601 UTC timestamp
  workSessionId?: string | null
  attachments?: CheckpointAttachment[]
}

export interface CreateAttachmentInput {
  type: AttachmentType
  mimeType: string
  dataBase64: string
  durationMs?: number | null
}

export interface CreateCheckpointInput {
  content: string
  attachments?: CreateAttachmentInput[]
}

export interface UpdateCheckpointInput {
  id: string
  content: string
  addAttachments?: CreateAttachmentInput[]
  removeAttachmentIds?: string[]
}

// Milestone 4: Media Capture & Global Shortcut Types
export interface ScreenshotSourceInfo {
  id: string
  name: string
  thumbnailDataUrl: string
  displayId?: string
}

// Custom Region Capture Types
export interface DisplayInfo {
  id: string
  name: string
  isPrimary: boolean
  bounds: {
    x: number
    y: number
    width: number
    height: number
  }
  scaleFactor: number
}

export interface RegionCaptureSessionInfo {
  sessionId: string
  displayId: string
  displayName: string
  previewDataUrl: string
  originalWidth: number
  originalHeight: number
  scaleFactor: number
  bounds: {
    x: number
    y: number
    width: number
    height: number
  }
}

export interface CropRegionInput {
  sessionId: string
  rect: {
    x: number
    y: number
    width: number
    height: number
  }
}

export interface CroppedRegionResult {
  name: string
  dataUrl: string
  width: number
  height: number
}

export interface ShortcutConfig {
  accelerator: string
  isRegistered: boolean
  conflictError?: string | null
}

export interface AttachmentDataResponse {
  mimeType: string
  dataBase64: string
}

// Milestone 3: Activity Tracking Types
export type ActivitySourceType = 'desktop' | 'browser'

export interface ActivitySession {
  id: string
  sourceType: ActivitySourceType
  applicationName: string | null
  processName: string | null
  processId: number | null
  executablePath: string | null
  windowTitle: string | null
  browserName: string | null
  tabTitle: string | null
  url: string | null
  startedAt: string // ISO 8601 UTC timestamp
  endedAt: string | null // ISO 8601 UTC timestamp
  createdAt: string // ISO 8601 UTC timestamp
  lastSeenAt?: string | null
  endedReason?: string | null // 'normal', 'idle_away', 'crash_recovery', 'app_quit'
}

// Milestone 5: Inactivity, Presence & Context Recovery Types
export type PresenceState = 'monitoring-off' | 'active' | 'idle' | 'locked' | 'suspended'

export interface InterruptionPeriod {
  id: string
  reason: 'idle' | 'locked' | 'suspend'
  startedAt: string
  endedAt: string | null
  durationMs: number | null
  createdAt: string
  endedReason?: string | null
  dismissedAt?: string | null
  workSessionId?: string | null
  excludedItemKeys?: string[]
}

export type RecoveryEvidenceLevel = 'strong' | 'partial' | 'minimal' | 'empty'

export interface WorkSessionAppSummary {
  itemKey: string
  applicationName: string
  processName: string | null
  windowTitle: string | null
  durationMs: number
  switchCount: number
  lastSeenAt: string
}

export interface WorkSessionTabSummary {
  itemKey: string
  browserName: string
  tabTitle: string
  url: string | null
  isSafeUrl: boolean
  unavailableReason: string | null
  durationMs: number
  visitCount: number
  lastSeenAt: string
}

export interface WorkSession {
  id: string
  startedAt: string
  endedAt: string
  isActive: boolean
  wallDurationMs: number
  activeDurationMs: number
  activityCount: number
  desktopCount: number
  browserCount: number
  deduplicatedEventsCount?: number
  dominantApp: {
    applicationName: string | null
    processName: string | null
    windowTitle: string | null
    durationMs: number
  } | null
  dominantBrowserTab: {
    browserName: string | null
    tabTitle: string | null
    url: string | null
    isSafeUrl: boolean
    durationMs: number
  } | null
  appsUsed: WorkSessionAppSummary[]
  browserTabs: WorkSessionTabSummary[]
  interruptionId: string | null
  reconstructionNotes: string[]
}

export interface AssociatedCheckpoint {
  itemKey: string
  checkpoint: Checkpoint
  relationship: 'direct' | 'nearby'
  reason: string
  offsetFromInterruptionMs: number
}

export interface RecoveryDesktopStep {
  itemKey: string
  sessionId: string
  applicationName: string
  processName: string | null
  windowTitle: string | null
  startedAt: string
  endedAt: string
  durationMs: number
}

export interface RecoveryBrowserTabItem {
  itemKey: string
  sessionId: string
  browserName: string
  tabTitle: string
  url: string | null
  isSafeUrl: boolean
  unavailableReason: string | null
  startedAt: string
  endedAt: string
  durationMs: number
}

export interface RecoveryTimelineEvent {
  id: string
  itemKey: string
  timestamp: string
  kind:
    | 'session_started'
    | 'app_active'
    | 'browser_tab'
    | 'checkpoint'
    | 'voice_note'
    | 'screenshot'
    | 'interruption_started'
    | 'interruption_ended'
  title: string
  subtitle: string | null
  sourceType: 'desktop' | 'browser' | 'checkpoint' | 'interruption' | 'session'
  url?: string | null
  isSafeUrl?: boolean
  checkpointId?: string
  attachmentId?: string
  durationMs?: number | null
}

export interface RecoveryEvidenceQuality {
  level: RecoveryEvidenceLevel
  summary: string
  warnings: string[]
  isStale: boolean
  lastActivityAgeBeforeInterruptionMs: number | null
  hasDesktopContext: boolean
  hasBrowserContext: boolean
  hasCheckpointContext: boolean
}

export interface RecoveryContext {
  interruption: InterruptionPeriod
  formattedDuration: string
  checkpoint: Checkpoint | null
  lastDesktop: {
    applicationName: string | null
    processName: string | null
    windowTitle: string | null
    endedAt: string | null
  } | null
  lastBrowser: {
    browserName: string | null
    tabTitle: string | null
    url: string | null
    endedAt: string | null
  } | null
  workSession?: WorkSession | null
  associatedCheckpoints?: AssociatedCheckpoint[]
  desktopSequence?: RecoveryDesktopStep[]
  browserTabs?: RecoveryBrowserTabItem[]
  timeline?: RecoveryTimelineEvent[]
  evidenceQuality?: RecoveryEvidenceQuality
  dismissedAt?: string | null
  excludedItemKeys?: string[]
  reconstructedAt?: string
}

export interface RecoveryHistoryEntry {
  interruption: InterruptionPeriod
  formattedDuration: string
  dismissedAt: string | null
  endedReason: string | null
  workSessionSummary: {
    id: string
    startedAt: string
    endedAt: string
    activeDurationMs: number
    dominantAppName: string | null
    dominantWindowTitle: string | null
    dominantTabTitle: string | null
    dominantTabUrl: string | null
  } | null
  associatedCheckpointsCount: number
  topCheckpointPreview: string | null
  evidenceLevel: RecoveryEvidenceLevel
}

export interface RecoveryHistoryFilter {
  limit?: number
  offset?: number
  includeDismissed?: boolean
}

export interface RecoveryHistoryPage {
  entries: RecoveryHistoryEntry[]
  totalCount: number
}

export interface WorkSessionFilter {
  startIso?: string
  endIso?: string
  limit?: number
}

export interface ExcludeRecoveryItemPayload {
  interruptionId: string
  itemKey: string
}

export interface UserSettings {
  inactivityThresholdMs: number
  notificationsEnabled: boolean
  closeToTray: boolean
}

export interface BackupExportResult {
  success: boolean
  filePath?: string
  error?: string
  errorCode?: string
}

export interface BackupRestoreResult {
  success: boolean
  checkpointsRestored: number
  activitiesRestored: number
  attachmentsRestored: number
  error?: string
  errorCode?: string
  rolledBack?: boolean
  partialRecovery?: boolean
}

export interface ActivityStatus {
  isMonitoringActive: boolean
  presenceState: PresenceState
  isExtensionConnected: boolean
  currentDesktopSession: ActivitySession | null
  currentBrowserSession: ActivitySession | null
  hasReceivedBrowserActivity?: boolean
  lastAwayDurationMs?: number | null
}

export interface ActivityFilter {
  sourceType?: ActivitySourceType
  limit?: number
  offset?: number
  searchQuery?: string
  dateFilter?: 'today' | 'yesterday'
}

export interface AppUsageStat {
  applicationName: string
  totalDurationMs: number
  sessionCount: number
  percentage: number
}

export interface DomainUsageStat {
  domain: string
  totalDurationMs: number
  sessionCount: number
  percentage: number
}

export interface DailyActivityStat {
  date: string
  activeMs: number
  checkpointCount: number
  interruptionCount: number
}

export interface AnalyticsSummary {
  todayActiveMs: number
  todaySessionsCount: number
  todayInterruptionCount: number
  averageAwayDurationMs: number
  topApplications: AppUsageStat[]
  topDomains: DomainUsageStat[]
  dailyStats: DailyActivityStat[]
}

export const IPC_CHANNELS = {
  GET_MONITORING_STATUS: 'resumecue:get-monitoring-status',
  SET_MONITORING_STATUS: 'resumecue:set-monitoring-status',
  ON_MONITORING_STATUS_CHANGED: 'resumecue:monitoring-status-changed',
  GET_APP_INFO: 'resumecue:get-app-info',

  // Milestone 2: Checkpoint IPC Channels
  CREATE_CHECKPOINT: 'resumecue:create-checkpoint',
  GET_CHECKPOINTS: 'resumecue:get-checkpoints',
  GET_CHECKPOINT_BY_ID: 'resumecue:get-checkpoint-by-id',
  UPDATE_CHECKPOINT: 'resumecue:update-checkpoint',
  DELETE_CHECKPOINT: 'resumecue:delete-checkpoint',

  // Milestone 3: Activity IPC Channels
  GET_ACTIVITY_SESSIONS: 'resumecue:get-activity-sessions',
  GET_ACTIVITY_COUNT: 'resumecue:get-activity-count',
  GET_CURRENT_ACTIVITY: 'resumecue:get-current-activity',
  GET_EXTENSION_STATUS: 'resumecue:get-extension-status',
  ON_ACTIVITY_UPDATED: 'resumecue:activity-updated',
  ON_EXTENSION_STATUS_CHANGED: 'resumecue:extension-status-changed',

  // Milestone 4: Media & Shortcut IPC Channels
  GET_SCREENSHOT_SOURCES: 'resumecue:get-screenshot-sources',
  GET_ATTACHMENT_DATA: 'resumecue:get-attachment-data',
  DELETE_ATTACHMENT: 'resumecue:delete-attachment',
  GET_SHORTCUT_CONFIG: 'resumecue:get-shortcut-config',
  SET_SHORTCUT_CONFIG: 'resumecue:set-shortcut-config',
  ON_TRIGGER_QUICK_CHECKPOINT: 'resumecue:trigger-quick-checkpoint',

  // Custom Region Capture IPC Channels
  GET_DISPLAYS: 'resumecue:get-displays',
  START_REGION_CAPTURE: 'resumecue:start-region-capture',
  CROP_REGION_SCREENSHOT: 'resumecue:crop-region-screenshot',
  DISCARD_REGION_SESSION: 'resumecue:discard-region-session',
  GET_ACTIVE_REGION_SESSION: 'resumecue:get-active-region-session',
  ON_REGION_CROP_COMPLETED: 'resumecue:on-region-crop-completed',
  ON_REGION_CROP_CANCELLED: 'resumecue:on-region-crop-cancelled',

  // Milestone 5: Interruption, Recovery, Settings & Backup IPC Channels
  GET_PRESENCE_STATE: 'resumecue:get-presence-state',
  ON_PRESENCE_STATE_CHANGED: 'resumecue:presence-state-changed',
  GET_RECOVERY_CONTEXT: 'resumecue:get-recovery-context',
  DISMISS_RECOVERY: 'resumecue:dismiss-recovery',
  ON_RECOVERY_TRIGGERED: 'resumecue:recovery-triggered',
  GET_USER_SETTINGS: 'resumecue:get-user-settings',
  SET_USER_SETTINGS: 'resumecue:set-user-settings',
  OPEN_SAFE_URL: 'resumecue:open-safe-url',
  EXPORT_BACKUP: 'resumecue:export-backup',
  IMPORT_BACKUP: 'resumecue:import-backup',
  GET_INTERRUPTIONS: 'resumecue:get-interruptions',
  GET_ANALYTICS_SUMMARY: 'resumecue:get-analytics-summary',

  // Milestone 9: Work Sessions, Context Reconstruction & Recovery History IPC Channels
  GET_WORK_SESSIONS: 'resumecue:get-work-sessions',
  GET_RECOVERY_HISTORY: 'resumecue:get-recovery-history',
  GET_RECOVERY_FOR_INTERRUPTION: 'resumecue:get-recovery-for-interruption',
  EXCLUDE_RECOVERY_ITEM: 'resumecue:exclude-recovery-item'
} as const

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS]

export interface ResumeCueAPI {
  getMonitoringStatus: () => Promise<MonitoringStatus>
  setMonitoringStatus: (enabled: boolean) => Promise<MonitoringStatus>
  onMonitoringStatusChanged: (callback: (status: MonitoringStatus) => void) => () => void
  getAppInfo: () => Promise<AppInfo>

  // Milestone 2 & 4 Checkpoint methods
  createCheckpoint: (content: string, attachments?: CreateAttachmentInput[]) => Promise<Checkpoint>
  getCheckpoints: () => Promise<Checkpoint[]>
  getCheckpointById: (id: string) => Promise<Checkpoint | null>
  updateCheckpoint: (
    id: string,
    content: string,
    addAttachments?: CreateAttachmentInput[],
    removeAttachmentIds?: string[]
  ) => Promise<Checkpoint>
  deleteCheckpoint: (id: string) => Promise<boolean>

  // Milestone 3 methods
  getActivitySessions: (filter?: ActivityFilter) => Promise<ActivitySession[]>
  getActivityCount: (filter?: ActivityFilter) => Promise<number>
  getCurrentActivity: () => Promise<ActivityStatus>
  onActivityUpdated: (callback: (status: ActivityStatus) => void) => () => void
  onExtensionStatusChanged: (callback: (connected: boolean) => void) => () => void

  // Milestone 4 methods
  getScreenshotSources: () => Promise<ScreenshotSourceInfo[]>
  getAttachmentData: (attachmentId: string) => Promise<AttachmentDataResponse | null>
  deleteAttachment: (attachmentId: string) => Promise<boolean>
  getShortcutConfig: () => Promise<ShortcutConfig>
  setShortcutConfig: (accelerator: string) => Promise<ShortcutConfig>
  onTriggerQuickCheckpoint: (callback: () => void) => () => void

  // Custom Region Capture methods
  getDisplays: () => Promise<DisplayInfo[]>
  startRegionCapture: (displayId?: string) => Promise<RegionCaptureSessionInfo>
  cropRegionScreenshot: (input: CropRegionInput) => Promise<CroppedRegionResult>
  discardRegionSession: (sessionId: string) => Promise<boolean>
  getActiveRegionSession: () => Promise<RegionCaptureSessionInfo | null>
  onRegionCropCompleted: (callback: (result: CroppedRegionResult) => void) => () => void
  onRegionCropCancelled: (callback: () => void) => () => void

  // Milestone 5: Recovery, Settings, Backup methods
  getPresenceState: () => Promise<PresenceState>
  onPresenceStateChanged: (callback: (presence: PresenceState) => void) => () => void
  getRecoveryContext: () => Promise<RecoveryContext | null>
  dismissRecovery: (interruptionId?: string) => Promise<boolean>
  onRecoveryTriggered: (callback: (context: RecoveryContext) => void) => () => void
  getUserSettings: () => Promise<UserSettings>
  setUserSettings: (settings: Partial<UserSettings>) => Promise<UserSettings>
  openSafeUrl: (url: string) => Promise<boolean>
  exportBackup: () => Promise<BackupExportResult>
  importBackup: () => Promise<BackupRestoreResult>
  getInterruptions: (limit?: number) => Promise<InterruptionPeriod[]>
  getAnalyticsSummary: () => Promise<AnalyticsSummary>

  // Milestone 9: Work Sessions, Recovery History & User Feedback methods
  getWorkSessions: (filter?: WorkSessionFilter) => Promise<WorkSession[]>
  getRecoveryHistory: (filter?: RecoveryHistoryFilter) => Promise<RecoveryHistoryPage>
  getRecoveryForInterruption: (interruptionId: string) => Promise<RecoveryContext | null>
  excludeRecoveryItem: (interruptionId: string, itemKey: string) => Promise<RecoveryContext | null>
}
