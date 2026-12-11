import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import { join, resolve } from 'path'
import { tmpdir } from 'os'
import { unlinkSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'fs'
import { randomUUID, createHash } from 'crypto'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

interface CapturedNotification {
  title: string
  body: string
  silent: boolean
}

interface CapturedMenuItem {
  label?: string
  type?: string
  enabled?: boolean
}

const {
  ipcHandlers,
  capturedNotifications,
  mockTrayState,
  mockDialog,
  mockPowerMonitor,
  MockTray,
  MockNotification,
  mockIpcMain,
  mockBrowserWindow,
  mockApp,
  mockMenu,
  mockNativeImage,
  mockShell
} = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const notifications: CapturedNotification[] = []
  const trayState: {
    tooltips: string[]
    menuTemplates: CapturedMenuItem[][]
  } = {
    tooltips: [],
    menuTemplates: []
  }

  const powerMonitorListeners = new Map<string, Array<() => void>>()
  let currentIdleState: 'active' | 'idle' | 'locked' | 'unknown' = 'active'
  let currentIdleTime = 0

  const powerMonitor = {
    getSystemIdleState: vi.fn(() => currentIdleState),
    getSystemIdleTime: vi.fn(() => currentIdleTime),
    on: vi.fn((event: string, listener: () => void) => {
      const list = powerMonitorListeners.get(event) || []
      list.push(listener)
      powerMonitorListeners.set(event, list)
    }),
    removeListener: vi.fn((event: string, listener: () => void) => {
      const list = powerMonitorListeners.get(event) || []
      powerMonitorListeners.set(
        event,
        list.filter((fn) => fn !== listener)
      )
    }),
    trigger(event: string): void {
      const list = powerMonitorListeners.get(event) || []
      for (const fn of list) {
        fn()
      }
    },
    setIdleState(state: 'active' | 'idle' | 'locked' | 'unknown'): void {
      currentIdleState = state
    },
    setIdleTime(seconds: number): void {
      currentIdleTime = seconds
    },
    reset(): void {
      powerMonitorListeners.clear()
      currentIdleState = 'active'
      currentIdleTime = 0
    }
  }

  class TrayClass {
    public setToolTip = vi.fn((tooltip: string) => {
      trayState.tooltips.push(tooltip)
    })
    public setContextMenu = vi.fn((menu: CapturedMenuItem[]) => {
      trayState.menuTemplates.push(menu)
    })
    public on = vi.fn()
    public destroy = vi.fn()
  }

  class NotificationClass {
    public static isSupported = vi.fn(() => true)
    public title: string
    public body: string
    public silent: boolean
    public on = vi.fn()
    public show = vi.fn(() => {
      notifications.push({
        title: this.title,
        body: this.body,
        silent: this.silent
      })
    })

    constructor(options: { title: string; body: string; silent?: boolean }) {
      this.title = options.title
      this.body = options.body
      this.silent = Boolean(options.silent)
    }
  }

  const dialog = {
    showMessageBox: vi.fn(async () => ({ response: 0 })),
    showMessageBoxSync: vi.fn(() => 0),
    showSaveDialog: vi.fn(async () => ({ canceled: true })),
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] }))
  }

  const ipcMain = {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    }),
    removeHandler: vi.fn((channel: string) => {
      handlers.delete(channel)
    })
  }

  const browserWindow = {
    getAllWindows: vi.fn(() => [])
  }

  const app = {
    getVersion: vi.fn(() => '1.0.0'),
    getName: vi.fn(() => 'RezPad'),
    getPath: vi.fn((name: string) => join(tmpdir(), 'reflow-m8-test-userdata', name)),
    isPackaged: false,
    quit: vi.fn()
  }

  const menu = {
    buildFromTemplate: vi.fn((template: CapturedMenuItem[]) => template)
  }

  const nativeImage = {
    createFromPath: vi.fn(() => ({ isEmpty: () => false })),
    createEmpty: vi.fn(() => ({}))
  }

  const shell = {
    openExternal: vi.fn(async () => undefined)
  }

  return {
    ipcHandlers: handlers,
    capturedNotifications: notifications,
    mockTrayState: trayState,
    mockDialog: dialog,
    mockPowerMonitor: powerMonitor,
    MockTray: TrayClass,
    MockNotification: NotificationClass,
    mockIpcMain: ipcMain,
    mockBrowserWindow: browserWindow,
    mockApp: app,
    mockMenu: menu,
    mockNativeImage: nativeImage,
    mockShell: shell
  }
})

vi.mock('electron', () => ({
  ipcMain: mockIpcMain,
  BrowserWindow: mockBrowserWindow,
  app: mockApp,
  Tray: MockTray,
  Menu: mockMenu,
  nativeImage: mockNativeImage,
  dialog: mockDialog,
  Notification: MockNotification,
  powerMonitor: mockPowerMonitor,
  shell: mockShell
}))

import { runMigrations } from '../src/main/database/migrations'
import { ActivityRepository } from '../src/main/database/activityRepository'
import { CheckpointRepository } from '../src/main/database/checkpointRepository'
import { InterruptionRepository } from '../src/main/database/interruptionRepository'
import { PreferencesRepository } from '../src/main/database/preferencesRepository'
import { ActivityService, activityService } from '../src/main/services/activityService'
import { MonitoringService, monitoringService as singletonMonitoring } from '../src/main/services/monitoringService'
import { MockActiveWindowProvider } from '../src/main/services/activeWindowProvider'
import { WindowsTrackerService } from '../src/main/services/windowsTrackerService'
import { TrayService } from '../src/main/services/trayService'
import { InactivityService, inactivityService as singletonInactivity } from '../src/main/services/inactivityService'
import { ContextRecoveryService } from '../src/main/services/contextRecoveryService'
import { NativeHostBridge } from '../src/main/services/nativeHostBridge'
import { BackupService } from '../src/main/services/backupService'
import { validateActivityFilter, registerActivityIpc } from '../src/main/ipc/activityIpc'
import {
  validateInterruptionsLimit,
  validateUserSettingsPayload,
  initRecoveryServices,
  registerRecoveryIpc
} from '../src/main/ipc/recoveryIpc'
import { registerMonitoringIpc } from '../src/main/ipc/monitoringIpc'
import { IPC_CHANNELS } from '../src/shared/types'

import App from '../src/renderer/src/App'
import { MasterSwitch } from '../src/renderer/src/components/MasterSwitch'
import { DashboardView } from '../src/renderer/src/components/DashboardView'
import { CheckpointsView } from '../src/renderer/src/components/CheckpointsView'
import { SettingsView } from '../src/renderer/src/components/SettingsView'
import { DeleteConfirmModal } from '../src/renderer/src/components/DeleteConfirmModal'
import { CheckpointModal } from '../src/renderer/src/components/CheckpointModal'
import { ViewCheckpointModal } from '../src/renderer/src/components/ViewCheckpointModal'
import { SourcePickerModal } from '../src/renderer/src/components/SourcePickerModal'
import { AudioPlayer } from '../src/renderer/src/components/AudioPlayer'
import { RecoveryBanner } from '../src/renderer/src/components/RecoveryBanner'
import { AnalyticsView } from '../src/renderer/src/components/AnalyticsView'
import { ScreenshotLightbox } from '../src/renderer/src/components/ScreenshotLightbox'

function formatLocalDateKey(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function localTimeIso(dayOffset: number, hour: number, minute: number, second = 0): string {
  const now = new Date()
  const dt = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + dayOffset,
    hour,
    minute,
    second,
    0
  )
  return dt.toISOString()
}

describe('Milestone 8 Remediation Verification Suite', () => {
  let tempDbPath: string
  let db: Database.Database
  let activityRepo: ActivityRepository
  let checkpointRepo: CheckpointRepository
  let interruptionRepo: InterruptionRepository
  let preferencesRepo: PreferencesRepository
  let monitoringService: MonitoringService

  beforeEach(() => {
    ipcHandlers.clear()
    capturedNotifications.length = 0
    mockTrayState.tooltips.length = 0
    mockTrayState.menuTemplates.length = 0
    mockDialog.showMessageBox.mockClear()
    mockDialog.showMessageBoxSync.mockClear()
    mockPowerMonitor.reset()

    const tempDir = join(tmpdir(), 'reflow-m8-remediation-test')
    mkdirSync(tempDir, { recursive: true })
    tempDbPath = join(tempDir, `test-m8-${randomUUID()}.db`)

    db = new Database(tempDbPath)
    runMigrations(db, tempDbPath)
    activityRepo = new ActivityRepository(db)
    checkpointRepo = new CheckpointRepository(db)
    interruptionRepo = new InterruptionRepository(db)
    preferencesRepo = new PreferencesRepository(db)
    monitoringService = new MonitoringService()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    if (db && db.open) {
      db.close()
    }
    if (existsSync(tempDbPath)) {
      try {
        unlinkSync(tempDbPath)
      } catch {
        // Ignore transient Windows lock during cleanup
      }
    }
  })

  describe('1. Analytics SQL Aggregation, Open-Session Bounds & Local Calendar Split', () => {
    it('aggregates topApplications, topDomains, and percentages accurately via SQL', () => {
      // 60s VS Code + 40s Firefox today + 30s github.com + 10s localhost:3000
      activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'Visual Studio Code',
        processName: 'Code.exe',
        processId: 1001,
        executablePath: null,
        windowTitle: 'activityRepository.ts',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: localTimeIso(0, 9, 0, 0),
        endedAt: localTimeIso(0, 9, 1, 0)
      })

      activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'Mozilla Firefox',
        processName: 'firefox.exe',
        processId: 1002,
        executablePath: null,
        windowTitle: 'SQLite Docs',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: localTimeIso(0, 9, 2, 0),
        endedAt: localTimeIso(0, 9, 2, 40)
      })

      activityRepo.createSession({
        sourceType: 'browser',
        applicationName: 'Google Chrome',
        processName: 'chrome.exe',
        processId: null,
        executablePath: null,
        windowTitle: 'PR 1',
        browserName: 'Google Chrome',
        tabTitle: 'PR 1',
        url: 'https://www.github.com/org/repo/pull/1',
        startedAt: localTimeIso(0, 10, 0, 0),
        endedAt: localTimeIso(0, 10, 0, 20)
      })

      activityRepo.createSession({
        sourceType: 'browser',
        applicationName: 'Google Chrome',
        processName: 'chrome.exe',
        processId: null,
        executablePath: null,
        windowTitle: 'PR 2',
        browserName: 'Google Chrome',
        tabTitle: 'PR 2',
        url: 'https://github.com/org/repo/issues/2',
        startedAt: localTimeIso(0, 10, 1, 0),
        endedAt: localTimeIso(0, 10, 1, 10)
      })

      activityRepo.createSession({
        sourceType: 'browser',
        applicationName: 'Google Chrome',
        processName: 'chrome.exe',
        processId: null,
        executablePath: null,
        windowTitle: 'Localhost',
        browserName: 'Google Chrome',
        tabTitle: 'Localhost',
        url: 'http://localhost:3000/analytics',
        startedAt: localTimeIso(0, 10, 2, 0),
        endedAt: localTimeIso(0, 10, 2, 10)
      })

      const summary = activityRepo.getAnalyticsSummary()

      expect(summary.todayActiveMs).toBe(140000)
      expect(summary.todaySessionsCount).toBe(5)
      expect(summary.topApplications.length).toBe(2)
      expect(summary.topApplications[0].applicationName).toBe('Visual Studio Code')
      expect(summary.topApplications[0].totalDurationMs).toBe(60000)
      expect(summary.topApplications[0].percentage).toBe(60)
      expect(summary.topApplications[1].applicationName).toBe('Mozilla Firefox')
      expect(summary.topApplications[1].totalDurationMs).toBe(40000)
      expect(summary.topApplications[1].percentage).toBe(40)

      expect(summary.topDomains[0].domain).toBe('github.com')
      expect(summary.topDomains[0].totalDurationMs).toBe(30000)
      expect(summary.topDomains[0].sessionCount).toBe(2)
      expect(summary.topDomains[0].percentage).toBe(75)
      expect(summary.topDomains[1].domain).toBe('localhost')
      expect(summary.topDomains[1].totalDurationMs).toBe(10000)
      expect(summary.topDomains[1].percentage).toBe(25)
    })

    it('bounds unclosed historical sessions using COALESCE(ended_at, last_seen_at, started_at)', () => {
      // Unclosed session 2 days ago updated for 5 minutes via updateLastSeen
      const twoDaysAgoStart = localTimeIso(-2, 14, 0, 0)
      const twoDaysAgoLastSeen = localTimeIso(-2, 14, 5, 0)
      const openWithHeartbeat = activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'Terminal',
        processName: 'wt.exe',
        processId: 2001,
        executablePath: null,
        windowTitle: 'PowerShell',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: twoDaysAgoStart,
        endedAt: null
      })
      activityRepo.updateLastSeen(openWithHeartbeat.id, twoDaysAgoLastSeen)

      // Truly orphaned unclosed session 3 days ago with no last_seen_at update
      activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'OrphanApp',
        processName: 'orphan.exe',
        processId: 2002,
        executablePath: null,
        windowTitle: 'Orphan',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: localTimeIso(-3, 8, 0, 0),
        endedAt: null
      })

      const summary = activityRepo.getAnalyticsSummary()

      // Bounded to exact 5m = 300,000ms (never ~48 hours to Date.now())
      const terminalEntry = summary.topApplications.find((a) => a.applicationName === 'Terminal')
      expect(terminalEntry).toBeDefined()
      expect(terminalEntry?.totalDurationMs).toBe(300000)

      // No last_seen_at -> 0ms -> excluded from zero-duration topApplications
      const orphanEntry = summary.topApplications.find((a) => a.applicationName === 'OrphanApp')
      expect(orphanEntry).toBeUndefined()
    })

    it('splits cross-midnight sessions across local calendar day buckets accurately', () => {
      const now = new Date()
      const yesterdayStart = localTimeIso(-1, 23, 50, 0)
      const todayEnd = localTimeIso(0, 0, 15, 0)

      activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'Late Night Editor',
        processName: 'Code.exe',
        processId: 3001,
        executablePath: null,
        windowTitle: 'midnight.ts',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: yesterdayStart,
        endedAt: todayEnd
      })

      // Checkpoints & interruptions today vs out-of-window (9 days ago)
      checkpointRepo.create('Today checkpoint note')
      const oldCp = checkpointRepo.create('Old checkpoint note')
      db.prepare('UPDATE checkpoints SET created_at = ? WHERE id = ?').run(
        localTimeIso(-9, 12, 0, 0),
        oldCp.id
      )

      const inter = interruptionRepo.createPeriod('idle')
      interruptionRepo.closePeriod(inter.id, new Date(Date.now() + 60000).toISOString(), 60000)

      const summary = activityRepo.getAnalyticsSummary()
      expect(summary.dailyStats.length).toBe(7)

      const todayKey = formatLocalDateKey(now)
      const yesterdayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
      const yesterdayKey = formatLocalDateKey(yesterdayDate)

      const todayStat = summary.dailyStats.find((d) => d.date === todayKey)
      const yesterdayStat = summary.dailyStats.find((d) => d.date === yesterdayKey)

      expect(yesterdayStat?.activeMs).toBe(10 * 60 * 1000)
      expect(todayStat?.activeMs).toBe(15 * 60 * 1000)
      expect(summary.todayActiveMs).toBe(15 * 60 * 1000)

      expect(summary.todaySessionsCount).toBe(1)
      expect(summary.todayInterruptionCount).toBe(1)
      expect(summary.averageAwayDurationMs).toBe(60000)
      expect(todayStat?.checkpointCount).toBe(1)
      expect(todayStat?.interruptionCount).toBe(1)
      expect(yesterdayStat?.checkpointCount).toBe(0)
    })

    it('deduplicates concurrent desktop and browser intervals via interval union while preserving per-stream top breakdowns', () => {
      // Concurrent desktop (10:00-10:30 = 30m) + browser (10:15-10:45 = 30m) = 45m wall-clock union
      activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'Visual Studio Code',
        processName: 'Code.exe',
        processId: 3001,
        executablePath: null,
        windowTitle: 'editor.ts',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: localTimeIso(0, 10, 0, 0),
        endedAt: localTimeIso(0, 10, 30, 0)
      })

      activityRepo.createSession({
        sourceType: 'browser',
        applicationName: 'Google Chrome',
        processName: 'chrome.exe',
        processId: null,
        executablePath: null,
        windowTitle: 'Docs',
        browserName: 'Google Chrome',
        tabTitle: 'Docs',
        url: 'https://github.com/org/repo',
        startedAt: localTimeIso(0, 10, 15, 0),
        endedAt: localTimeIso(0, 10, 45, 0)
      })

      // Disjoint desktop session (11:00-11:10 = 10m)
      activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'Terminal',
        processName: 'wt.exe',
        processId: 3002,
        executablePath: null,
        windowTitle: 'PowerShell',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: localTimeIso(0, 11, 0, 0),
        endedAt: localTimeIso(0, 11, 10, 0)
      })

      const summary = activityRepo.getAnalyticsSummary()

      // Union = 45m + 10m = 55m (not 70m double-counted)
      expect(summary.todayActiveMs).toBe(55 * 60 * 1000)

      // Per-stream focus charts remain separated cleanly so shares stay uncontaminated
      expect(summary.topApplications[0].applicationName).toBe('Visual Studio Code')
      expect(summary.topApplications[0].totalDurationMs).toBe(30 * 60 * 1000)
      expect(summary.topApplications[0].percentage).toBe(75)
      expect(summary.topApplications[1].applicationName).toBe('Terminal')
      expect(summary.topApplications[1].totalDurationMs).toBe(10 * 60 * 1000)
      expect(summary.topApplications[1].percentage).toBe(25)

      expect(summary.topDomains[0].domain).toBe('github.com')
      expect(summary.topDomains[0].totalDurationMs).toBe(30 * 60 * 1000)
      expect(summary.topDomains[0].percentage).toBe(100)
    })

    it('scopes averageAwayDurationMs strictly to today without falling back to historical interruptions', () => {
      // Insert a closed historical interruption 2 days ago (120s)
      const oldInter = interruptionRepo.createPeriod('idle')
      db.prepare(
        'UPDATE interruption_periods SET started_at = ?, ended_at = ?, duration_ms = ? WHERE id = ?'
      ).run(localTimeIso(-2, 12, 0, 0), localTimeIso(-2, 12, 2, 0), 120000, oldInter.id)

      const beforeTodaySummary = activityRepo.getAnalyticsSummary()
      expect(beforeTodaySummary.todayInterruptionCount).toBe(0)
      expect(beforeTodaySummary.averageAwayDurationMs).toBe(0)

      // Add an open (unclosed) away period today -> still 0 completed away average
      const openToday = interruptionRepo.createPeriod('locked')
      db.prepare('UPDATE interruption_periods SET started_at = ? WHERE id = ?').run(
        localTimeIso(0, 8, 30, 0),
        openToday.id
      )
      const openOnlySummary = activityRepo.getAnalyticsSummary()
      expect(openOnlySummary.todayInterruptionCount).toBe(1)
      expect(openOnlySummary.averageAwayDurationMs).toBe(0)

      // Add two completed today interruptions (30s and 90s) -> average is 60s (excluding history)
      const todayOne = interruptionRepo.createPeriod('idle')
      db.prepare(
        'UPDATE interruption_periods SET started_at = ?, ended_at = ?, duration_ms = ? WHERE id = ?'
      ).run(localTimeIso(0, 9, 0, 0), localTimeIso(0, 9, 0, 30), 30000, todayOne.id)

      const todayTwo = interruptionRepo.createPeriod('idle')
      db.prepare(
        'UPDATE interruption_periods SET started_at = ?, ended_at = ?, duration_ms = ? WHERE id = ?'
      ).run(localTimeIso(0, 10, 0, 0), localTimeIso(0, 10, 1, 30), 90000, todayTwo.id)

      const withTodaySummary = activityRepo.getAnalyticsSummary()
      expect(withTodaySummary.todayInterruptionCount).toBe(3)
      expect(withTodaySummary.averageAwayDurationMs).toBe(60000)
    })

    it('supports count(), searchQuery, dateFilter (today/yesterday), and pagination offsets', () => {
      activityRepo.createSession({
        sourceType: 'browser',
        applicationName: 'Google Chrome',
        processName: 'chrome.exe',
        processId: null,
        executablePath: null,
        windowTitle: 'GitHub Repository',
        browserName: 'Google Chrome',
        tabTitle: 'GitHub Repository',
        url: 'https://github.com/org/reflow',
        startedAt: localTimeIso(0, 11, 0, 0),
        endedAt: localTimeIso(0, 11, 5, 0)
      })
      activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'Notes',
        processName: 'notepad.exe',
        processId: 4001,
        executablePath: null,
        windowTitle: 'Today scratchpad',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: localTimeIso(0, 11, 10, 0),
        endedAt: localTimeIso(0, 11, 15, 0)
      })
      activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'Notes',
        processName: 'notepad.exe',
        processId: 4002,
        executablePath: null,
        windowTitle: 'Yesterday review',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: localTimeIso(-1, 15, 0, 0),
        endedAt: localTimeIso(-1, 15, 5, 0)
      })
      activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'ArchiveTool',
        processName: 'archive.exe',
        processId: 4003,
        executablePath: null,
        windowTitle: 'Four days ago',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: localTimeIso(-4, 15, 0, 0),
        endedAt: localTimeIso(-4, 15, 5, 0)
      })

      expect(activityRepo.count()).toBe(4)
      expect(activityRepo.count({ searchQuery: 'github.com' })).toBe(1)
      expect(activityRepo.findAll({ searchQuery: 'github.com' }).length).toBe(1)

      expect(activityRepo.count({ dateFilter: 'today' })).toBe(2)
      expect(activityRepo.count({ dateFilter: 'yesterday' })).toBe(1)

      const page1 = activityRepo.findAll({ limit: 2, offset: 0 })
      const page2 = activityRepo.findAll({ limit: 2, offset: 2 })
      expect(page1.length).toBe(2)
      expect(page2.length).toBe(2)
      expect(page1[0].id).not.toBe(page2[0].id)
    })
  })

  describe('2. IPC Input Validation, Registration & Error Handling', () => {
    it('validates dateFilter allowlist, limit cap, and searchQuery bounds', () => {
      expect(validateActivityFilter({ dateFilter: 'today' })?.dateFilter).toBe('today')
      expect(validateActivityFilter({ dateFilter: 'yesterday' })?.dateFilter).toBe('yesterday')
      expect(validateActivityFilter({ limit: 500, offset: 20 })).toEqual({
        limit: 500,
        offset: 20
      })

      expect(() => validateActivityFilter({ dateFilter: 'last-week' })).toThrow(TypeError)
      expect(() => validateActivityFilter({ dateFilter: 123 })).toThrow(TypeError)
      expect(() => validateActivityFilter({ limit: 1001 })).toThrow(TypeError)
      expect(() => validateActivityFilter({ searchQuery: 'a'.repeat(501) })).toThrow(TypeError)
    })

    it('validates GET_INTERRUPTIONS limit and SET_USER_SETTINGS bounds strictly', () => {
      expect(validateInterruptionsLimit(undefined)).toBe(50)
      expect(validateInterruptionsLimit(120)).toBe(120)
      expect(() => validateInterruptionsLimit(0)).toThrow(TypeError)
      expect(() => validateInterruptionsLimit(501)).toThrow(TypeError)
      expect(() => validateInterruptionsLimit(12.5)).toThrow(TypeError)
      expect(() => validateInterruptionsLimit('50')).toThrow(TypeError)

      expect(
        validateUserSettingsPayload({
          inactivityThresholdMs: 300000,
          notificationsEnabled: false,
          closeToTray: true
        })
      ).toEqual({
        inactivityThresholdMs: 300000,
        notificationsEnabled: false,
        closeToTray: true
      })

      expect(() => validateUserSettingsPayload({ inactivityThresholdMs: 999 })).toThrow(TypeError)
      expect(() => validateUserSettingsPayload({ inactivityThresholdMs: 86400001 })).toThrow(
        TypeError
      )
      expect(() => validateUserSettingsPayload({ notificationsEnabled: 'true' })).toThrow(TypeError)
      expect(() => validateUserSettingsPayload({ closeToTray: 'yes' })).toThrow(TypeError)
      expect(() => validateUserSettingsPayload(null)).toThrow(TypeError)
    })

    it('registers and executes activity, recovery, and monitoring IPC handlers safely', async () => {
      vi.spyOn(activityService, 'getActivityCount').mockResolvedValue(42)
      const mockAnalytics = {
        todayActiveMs: 5000,
        todaySessionsCount: 3,
        todayInterruptionCount: 1,
        averageAwayDurationMs: 120000,
        topApplications: [],
        topDomains: [],
        dailyStats: []
      }
      vi.spyOn(activityService, 'getAnalyticsSummary').mockResolvedValue(mockAnalytics)
      vi.spyOn(console, 'error').mockImplementation(() => undefined)

      const mockNativeBridge = new NativeHostBridge(activityService, monitoringService)
      const tracker = new WindowsTrackerService(
        new MockActiveWindowProvider(),
        activityService,
        monitoringService,
        100
      )
      const inactivity = new InactivityService(monitoringService)
      const recoveryService = new ContextRecoveryService({
        getWindow: () => null,
        inactivity,
        windowsTracker: tracker,
        activity: activityService,
        nativeBridge: mockNativeBridge,
        interruptionRepo,
        activityRepo,
        checkpointRepo,
        preferencesRepo
      })
      const backupService = new BackupService()

      initRecoveryServices(recoveryService, backupService)
      registerActivityIpc()
      registerRecoveryIpc()
      registerMonitoringIpc()

      const countHandler = ipcHandlers.get(IPC_CHANNELS.GET_ACTIVITY_COUNT)
      const analyticsHandler = ipcHandlers.get(IPC_CHANNELS.GET_ANALYTICS_SUMMARY)
      const interruptionsHandler = ipcHandlers.get(IPC_CHANNELS.GET_INTERRUPTIONS)
      const settingsHandler = ipcHandlers.get(IPC_CHANNELS.SET_USER_SETTINGS)
      const appInfoHandler = ipcHandlers.get(IPC_CHANNELS.GET_APP_INFO)

      expect(countHandler).toBeDefined()
      expect(analyticsHandler).toBeDefined()
      expect(interruptionsHandler).toBeDefined()
      expect(settingsHandler).toBeDefined()
      expect(appInfoHandler).toBeDefined()

      expect(await countHandler!(null, { dateFilter: 'today' })).toBe(42)
      await expect(countHandler!(null, { dateFilter: 'invalid-date' })).rejects.toThrow(TypeError)
      expect(await analyticsHandler!(null)).toEqual(mockAnalytics)
      await expect(interruptionsHandler!(null, 9999)).rejects.toThrow(TypeError)
      await expect(settingsHandler!(null, { inactivityThresholdMs: 100 })).rejects.toThrow(
        TypeError
      )

      const appInfo = (await appInfoHandler!(null)) as { name: string }
      expect(appInfo.name).toBe('RezPad')
    })
  })

  describe('3. User-Facing Rebranding & Compatibility Identifier Invariants', () => {
    it('rebrands renderer title, tray UI, notifications, and self-tracking exclusion to RezPad', async () => {
      const htmlContent = readFileSync(resolve(__dirname, '../src/renderer/index.html'), 'utf8')
      expect(htmlContent).toContain('<title>RezPad - Local Context Recovery</title>')
      expect(htmlContent).not.toContain('<title>ResumeCue')
      expect(htmlContent).not.toContain('<title>Reflow')

      // TrayService rebranding
      const stubWin = {
        isDestroyed: () => false,
        hide: vi.fn(),
        show: vi.fn(),
        focus: vi.fn()
      } as unknown as Electron.BrowserWindow

      const trayService = new TrayService(() => stubWin, monitoringService, preferencesRepo)
      trayService.initialize()
      expect(mockTrayState.tooltips.some((t) => t.startsWith('RezPad'))).toBe(true)
      const labels = mockTrayState.menuTemplates[0].map((m) => m.label).filter(Boolean)
      expect(labels).toContain('Open RezPad')
      expect(labels).toContain('Quit RezPad')

      monitoringService.startMonitoring()
      let prevented = false
      const fakeEvent = {
        preventDefault: () => {
          prevented = true
        }
      } as unknown as Electron.Event
      trayService.handleWindowClose(fakeEvent, stubWin)
      expect(prevented).toBe(true)
      expect(mockDialog.showMessageBoxSync).toHaveBeenCalledTimes(1)
      const firstCallArgs = mockDialog.showMessageBoxSync.mock.calls[0] as unknown as Array<{
        title?: string
        message?: string
        detail?: string
      }>
      const dialogOpts = firstCallArgs[1]
      expect(dialogOpts.title).toContain('RezPad')
      expect(dialogOpts.detail).toContain('RezPad')

      // WindowsTrackerService skips RezPad, Reflow, and ResumeCue processes
      const mockProvider = new MockActiveWindowProvider()
      const trackerActivity = new ActivityService(activityRepo, monitoringService)
      const tracker = new WindowsTrackerService(
        mockProvider,
        trackerActivity,
        monitoringService,
        100
      )

      mockProvider.setWindow({
        applicationName: 'RezPad',
        processName: 'RezPad.exe',
        processId: 99991,
        executablePath: 'C:\\Program Files\\RezPad\\resumecue.exe',
        windowTitle: 'RezPad - Local Context Recovery'
      })
      await tracker.pollActiveWindow()
      expect(activityRepo.count()).toBe(0)

      mockProvider.setWindow({
        applicationName: 'Electron',
        processName: 'electron.exe',
        processId: 99992,
        executablePath: null,
        windowTitle: 'RezPad - Dashboard'
      })
      await tracker.pollActiveWindow()
      expect(activityRepo.count()).toBe(0)

      mockProvider.setWindow({
        applicationName: 'Visual Studio Code',
        processName: 'Code.exe',
        processId: 99993,
        executablePath: null,
        windowTitle: 'index.ts'
      })
      await tracker.pollActiveWindow()
      expect(activityRepo.count()).toBe(1)

      // ContextRecoveryService notification title
      const inactivity = new InactivityService(monitoringService)
      const nativeBridge = new NativeHostBridge(trackerActivity, monitoringService)
      const recoveryService = new ContextRecoveryService({
        getWindow: () => null,
        inactivity,
        windowsTracker: tracker,
        activity: trackerActivity,
        nativeBridge,
        interruptionRepo,
        activityRepo,
        checkpointRepo,
        preferencesRepo
      })
      inactivity.start()
      mockPowerMonitor.setIdleState('locked')
      mockPowerMonitor.trigger('lock-screen')
      mockPowerMonitor.setIdleState('active')
      mockPowerMonitor.setIdleTime(0)
      mockPowerMonitor.trigger('unlock-screen')
      inactivity.stop()
      tracker.stopTracking()
      expect(recoveryService.getPendingRecoveryContext()).not.toBeNull()
      expect(capturedNotifications.some((n) => n.title === 'RezPad — Welcome Back')).toBe(true)
    })

    it('preserves compatibility IPC channel prefix and packaged appId identifiers', () => {
      expect(IPC_CHANNELS.GET_ACTIVITY_COUNT).toBe('resumecue:get-activity-count')
      const builderYaml = readFileSync(resolve(__dirname, '../electron-builder.yml'), 'utf8')
      expect(builderYaml).toContain('appId: com.resumecue.app')
    })

    it('broadcasts monitoring and presence changes once per transition and unsubscribes tray on destroy', () => {
      const sentMessages: Array<{ channel: string; payload: unknown }> = []
      const mockWin = {
        isDestroyed: () => false,
        webContents: {
          isDestroyed: () => false,
          send: vi.fn((channel: string, payload: unknown) => {
            sentMessages.push({ channel, payload })
          })
        }
      }
      mockBrowserWindow.getAllWindows.mockReturnValue([mockWin] as unknown as never[])

      try {
        // Re-registering IPC handlers must replace prior listeners rather than duplicating broadcasts
        registerMonitoringIpc()
        registerMonitoringIpc()
        registerRecoveryIpc()
        registerRecoveryIpc()

        singletonMonitoring.stopMonitoring()
        sentMessages.length = 0

        singletonMonitoring.startMonitoring()
        const monitoringStarts = sentMessages.filter(
          (m) => m.channel === IPC_CHANNELS.ON_MONITORING_STATUS_CHANGED
        )
        const presenceActive = sentMessages.filter(
          (m) => m.channel === IPC_CHANNELS.ON_PRESENCE_STATE_CHANGED
        )
        expect(monitoringStarts).toHaveLength(1)
        expect((monitoringStarts[0].payload as { enabled: boolean }).enabled).toBe(true)
        expect(presenceActive.some((p) => p.payload === 'active')).toBe(true)

        sentMessages.length = 0
        singletonMonitoring.stopMonitoring()
        const monitoringStops = sentMessages.filter(
          (m) => m.channel === IPC_CHANNELS.ON_MONITORING_STATUS_CHANGED
        )
        const presenceOff = sentMessages.filter(
          (m) => m.channel === IPC_CHANNELS.ON_PRESENCE_STATE_CHANGED
        )
        expect(monitoringStops).toHaveLength(1)
        expect((monitoringStops[0].payload as { enabled: boolean }).enabled).toBe(false)
        expect(presenceOff.some((p) => p.payload === 'monitoring-off')).toBe(true)

        // TrayService.destroy() unsubscribes monitoring updates cleanly
        const localMonitoring = new MonitoringService()
        const tray = new TrayService(() => null, localMonitoring, preferencesRepo)
        tray.initialize()
        const initialTooltipCount = mockTrayState.tooltips.length
        localMonitoring.startMonitoring()
        expect(mockTrayState.tooltips.length).toBeGreaterThan(initialTooltipCount)
        tray.destroy()
        const countAfterDestroy = mockTrayState.tooltips.length
        localMonitoring.stopMonitoring()
        expect(mockTrayState.tooltips.length).toBe(countAfterDestroy)
      } finally {
        singletonInactivity.stop()
        singletonMonitoring.stopMonitoring()
        mockBrowserWindow.getAllWindows.mockReturnValue([])
      }
    })
  })

  describe('4. CSS Token/Selector Parity & React Component Rendering', () => {
    it('defines every CSS variable and static component class used across renderer TSX files', () => {
      const baseCss = readFileSync(
        resolve(__dirname, '../src/renderer/src/assets/base.css'),
        'utf8'
      )
      const mainCss = readFileSync(
        resolve(__dirname, '../src/renderer/src/assets/main.css'),
        'utf8'
      )
      const combinedCss = `${baseCss}\n${mainCss}`

      const definedVars = new Set(
        Array.from(combinedCss.matchAll(/--([a-zA-Z0-9_-]+)\s*:/g)).map((m) => `--${m[1]}`)
      )
      const referencedVars = new Set(
        Array.from(mainCss.matchAll(/var\((--[a-zA-Z0-9_-]+)\)/g)).map((m) => m[1])
      )
      const missingVars = Array.from(referencedVars).filter((v) => !definedVars.has(v))
      expect(missingVars).toEqual([])

      const definedClasses = new Set(
        Array.from(combinedCss.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)).map((m) => m[1])
      )

      const componentsDir = resolve(__dirname, '../src/renderer/src/components')
      const tsxFiles = [
        resolve(__dirname, '../src/renderer/src/App.tsx'),
        ...readdirSync(componentsDir)
          .filter((f) => f.endsWith('.tsx'))
          .map((f) => join(componentsDir, f))
      ]

      const missingStaticClasses: string[] = []
      for (const file of tsxFiles) {
        const content = readFileSync(file, 'utf8')
        expect(content).not.toContain('🎙️')
        expect(content.toLowerCase()).not.toContain('#6366f1')
        expect(content).not.toContain('Privacy Rule 5')
        expect(content).not.toContain('(default 3m)')

        for (const match of content.matchAll(/className="([^"]+)"/g)) {
          for (const cls of match[1].split(/\s+/)) {
            if (cls && !definedClasses.has(cls)) {
              missingStaticClasses.push(`${file}:${cls}`)
            }
          }
        }
      }
      expect(missingStaticClasses).toEqual([])

      const activityViewSrc = readFileSync(join(componentsDir, 'ActivityView.tsx'), 'utf8')
      expect(activityViewSrc).toContain('content-scrollable')
      expect(activityViewSrc).toContain('(default 5m)')
      expect(activityViewSrc).toContain('void loadSessionsRef.current()')
      expect(activityViewSrc).toMatch(/unsubExt\(\)\s*\n\s*\}\s*\n\s*\}, \[\]\)/)

      expect(mainCss).toContain('.lightbox-tool-btn.active')
      expect(mainCss).toContain('.modal-header-danger .modal-title-with-icon')
    })

    it('renders Milled Graphite React views and modals without runtime errors', () => {
      const sampleCheckpoint = checkpointRepo.create('Fix analytics cross-midnight boundary')
      const inter = interruptionRepo.createPeriod('idle')
      interruptionRepo.closePeriod(inter.id, new Date(Date.now() + 300000).toISOString(), 300000)

      const recoveryService = new ContextRecoveryService({
        interruptionRepo,
        activityRepo,
        checkpointRepo,
        preferencesRepo
      })
      const context = recoveryService.assembleRecoveryContext(interruptionRepo.findLatest()!)

      const analyticsHtml = renderToStaticMarkup(React.createElement(AnalyticsView))
      expect(analyticsHtml).toContain('Productivity &amp; Interruption Analytics')

      const deleteHtml = renderToStaticMarkup(
        React.createElement(DeleteConfirmModal, {
          isOpen: true,
          checkpoint: sampleCheckpoint,
          onClose: () => undefined,
          onConfirm: async () => undefined
        })
      )
      expect(deleteHtml).not.toContain('Privacy Rule 5')
      expect(deleteHtml).toContain('Delete Checkpoint')
      expect(deleteHtml).toContain('modal-header modal-header-danger')
      expect(deleteHtml).toContain('modal-title-with-icon')

      const lightboxHtml = renderToStaticMarkup(
        React.createElement(ScreenshotLightbox, {
          isOpen: true,
          onClose: () => undefined,
          imageSrc: 'resumecue-media://attachment/sample',
          title: 'Capture Preview'
        })
      )
      expect(lightboxHtml).toContain('lightbox-tool-btn active')

      const audioHtml = renderToStaticMarkup(
        React.createElement(AudioPlayer, {
          src: 'resumecue-media://attachment/sample',
          durationMs: 4000,
          title: 'Voice Note'
        })
      )
      expect(audioHtml).toContain('<svg')
      expect(audioHtml).not.toContain('🎙️')

      const cpModalHtml = renderToStaticMarkup(
        React.createElement(CheckpointModal, {
          isOpen: true,
          onClose: () => undefined,
          onSave: async () => undefined,
          initialCheckpoint: sampleCheckpoint,
          isMonitoringActive: true
        })
      )
      expect(cpModalHtml).toContain('Edit Context Checkpoint')

      const viewModalHtml = renderToStaticMarkup(
        React.createElement(ViewCheckpointModal, {
          isOpen: true,
          checkpoint: sampleCheckpoint,
          onClose: () => undefined,
          onEdit: () => undefined,
          onDelete: () => undefined,
          isMonitoringActive: true
        })
      )
      expect(viewModalHtml).toContain(sampleCheckpoint.content)

      const pickerHtml = renderToStaticMarkup(
        React.createElement(SourcePickerModal, {
          isOpen: true,
          onClose: () => undefined,
          onSelectSource: () => undefined,
          isMonitoringActive: true
        })
      )
      expect(pickerHtml).toContain('Select Area')

      const bannerHtml = renderToStaticMarkup(
        React.createElement(RecoveryBanner, {
          context,
          onDismiss: () => undefined,
          onViewCheckpoint: () => undefined,
          onNavigateToActivity: () => undefined
        })
      )
      expect(bannerHtml).toContain(sampleCheckpoint.content)
    })

    it('enforces Milled Graphite design tokens, reduced-motion support, and redesigned RezPad views across OFF/ON/empty/populated states', () => {
      const baseCss = readFileSync(
        resolve(__dirname, '../src/renderer/src/assets/base.css'),
        'utf8'
      )
      const mainCss = readFileSync(
        resolve(__dirname, '../src/renderer/src/assets/main.css'),
        'utf8'
      )
      const lowerMain = mainCss.toLowerCase()
      expect(baseCss.toLowerCase()).toContain('#15161a')
      expect(baseCss.toLowerCase()).toContain('#f0f0ed')
      expect(lowerMain).toContain('--deep-black: #101114')
      expect(lowerMain).toContain('--bg-app: #15161a')
      expect(lowerMain).toContain('--surface-main: #1b1c21')
      expect(lowerMain).toContain('--surface-card: #22242a')
      expect(lowerMain).toContain('--surface-raised: #2b2e35')
      expect(lowerMain).toContain('--accent-amber: #ffb000')
      expect(lowerMain).toContain('--text-primary: #f0f0ed')
      expect(lowerMain).toContain('@media (prefers-reduced-motion: reduce)')

      const appHtml = renderToStaticMarkup(React.createElement(App))
      expect(appHtml).toContain('RezPad')
      expect(appHtml).toContain('Pick up where you left off.')
      expect(appHtml).toContain('aria-current="page"')
      expect(appHtml).toContain('OFF')

      const switchOffHtml = renderToStaticMarkup(
        React.createElement(MasterSwitch, {
          status: { enabled: false, updatedAt: 0, sessionStartTime: null },
          onToggle: async () => undefined,
          isUpdating: false
        })
      )
      expect(switchOffHtml).toContain('OFF')
      expect(switchOffHtml).not.toContain('monitoring-on')

      const switchOnHtml = renderToStaticMarkup(
        React.createElement(MasterSwitch, {
          status: { enabled: true, updatedAt: Date.now(), sessionStartTime: Date.now() },
          onToggle: async () => undefined,
          isUpdating: false
        })
      )
      expect(switchOnHtml).toContain('ON')
      expect(switchOnHtml).toContain('monitoring-on')

      const sampleCp = checkpointRepo.create('Milled Graphite UI verification note')
      const dashOffHtml = renderToStaticMarkup(
        React.createElement(DashboardView, {
          status: { enabled: false, updatedAt: 0, sessionStartTime: null },
          checkpoints: [],
          onOpenCreate: () => undefined,
          onView: () => undefined,
          onEdit: () => undefined,
          onDelete: () => undefined,
          onNavigateToCheckpoints: () => undefined,
          onNavigateToActivity: () => undefined
        })
      )
      expect(dashOffHtml).toContain('Activity monitoring is off')
      expect(dashOffHtml).toContain('dashboard-status-card')
      expect(dashOffHtml).toContain('No checkpoints recorded yet')

      const dashOnHtml = renderToStaticMarkup(
        React.createElement(DashboardView, {
          status: { enabled: true, updatedAt: Date.now(), sessionStartTime: Date.now() },
          checkpoints: [sampleCp],
          onOpenCreate: () => undefined,
          onView: () => undefined,
          onEdit: () => undefined,
          onDelete: () => undefined,
          onNavigateToCheckpoints: () => undefined,
          onNavigateToActivity: () => undefined
        })
      )
      expect(dashOnHtml).toContain('Session monitoring is active')
      expect(dashOnHtml).toContain(sampleCp.content)

      const cpEmptyHtml = renderToStaticMarkup(
        React.createElement(CheckpointsView, {
          checkpoints: [],
          onOpenCreate: () => undefined,
          onView: () => undefined,
          onEdit: () => undefined,
          onDelete: () => undefined,
          isMonitoringActive: false
        })
      )
      expect(cpEmptyHtml).toContain('No checkpoints saved yet')

      const settingsHtml = renderToStaticMarkup(React.createElement(SettingsView))
      expect(settingsHtml).toContain('Restore Safety Guarantee:')
      expect(settingsHtml).toContain('Export Full Backup (.rcbackup)')
      expect(settingsHtml).toContain('Restore from Backup...')
      expect(settingsHtml).toContain('mckmebgbfmfijinodnhamikhjcmgogdf')
      expect(settingsHtml).toContain('com.resumecue.native_host')
      expect(settingsHtml).toContain('\\\\.\\pipe\\resumecue-native-messaging')
      expect(appHtml).toContain('class="rezpad-brand-img"')
      expect(appHtml).not.toContain('points="5 3 19 12 5 21 5 3"')
      expect(settingsHtml).toContain('class="rezpad-brand-img"')
    })

    it('synchronizes official RezPad PNG, Windows ICO, Tray, Renderer, and Chrome extension brand assets (M23.1)', () => {
      const readPngDimensions = (filePath: string): [number, number] => {
        const buf = readFileSync(filePath)
        expect(buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true)
        return [buf.readUInt32BE(16), buf.readUInt32BE(20)]
      }

      const sourcePath = resolve(__dirname, '../resources/rezpad-logo-source.png')
      expect(existsSync(sourcePath)).toBe(true)
      expect(readPngDimensions(sourcePath)).toEqual([2000, 2000])
      expect(createHash('sha256').update(readFileSync(sourcePath)).digest('hex')).toBe(
        'd2008400996ff33515596e2da35e24b45ffcf201c503d5a19ee50d7c98491e0b'
      )

      const requiredSizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024]
      for (const sz of requiredSizes) {
        const sqPng = resolve(__dirname, `../build/brand-assets/png/rezpad-logo-${sz}.png`)
        expect(existsSync(sqPng)).toBe(true)
        expect(readPngDimensions(sqPng)).toEqual([sz, sz])
      }

      expect(readPngDimensions(resolve(__dirname, '../resources/icon.png'))).toEqual([512, 512])
      expect(readPngDimensions(resolve(__dirname, '../build/icon.png'))).toEqual([512, 512])
      expect(readPngDimensions(resolve(__dirname, '../resources/tray-icon.png'))).toEqual([16, 16])
      expect(readPngDimensions(resolve(__dirname, '../resources/tray-icon@2x.png'))).toEqual([32, 32])
      expect(
        readPngDimensions(
          resolve(__dirname, '../build/brand-assets/rezpad-mark-transparent-1024.png')
        )
      ).toEqual([1024, 1024])
      expect(readPngDimensions(resolve(__dirname, '../src/renderer/src/assets/rezpad-logo.png'))).toEqual([
        256,
        256
      ])
      expect(readPngDimensions(resolve(__dirname, '../src/renderer/src/assets/rezpad-mark.png'))).toEqual([
        256,
        256
      ])
      expect(existsSync(resolve(__dirname, '../src/renderer/src/assets/electron.svg'))).toBe(false)
      expect(existsSync(resolve(__dirname, '../src/renderer/src/assets/wavy-lines.svg'))).toBe(false)

      const icoBuf = readFileSync(resolve(__dirname, '../build/icon.ico'))
      expect(icoBuf.readUInt16LE(0)).toBe(0)
      expect(icoBuf.readUInt16LE(2)).toBe(1)
      const count = icoBuf.readUInt16LE(4)
      const icoSizes: number[] = []
      for (let i = 0; i < count; i++) {
        const rawW = icoBuf.readUInt8(6 + i * 16)
        icoSizes.push(rawW === 0 ? 256 : rawW)
      }
      expect(icoSizes).toEqual([16, 24, 32, 48, 64, 128, 256])

      const builderYml = readFileSync(resolve(__dirname, '../electron-builder.yml'), 'utf8')
      expect(builderYml).toContain('appId: com.resumecue.app')
      expect(builderYml).toContain('executableName: resumecue')
      expect(builderYml).toContain('icon: build/icon.ico')
      expect(builderYml).toContain('installerIcon: build/icon.ico')
      expect(builderYml).toContain('uninstallerIcon: build/icon.ico')

      const resourcesIco = resolve(__dirname, '../resources/icon.ico')
      expect(existsSync(resourcesIco)).toBe(true)
      expect(
        createHash('sha256').update(readFileSync(resourcesIco)).digest('hex')
      ).toBe(
        createHash('sha256')
          .update(readFileSync(resolve(__dirname, '../build/icon.ico')))
          .digest('hex')
      )

      const mainEntry = readFileSync(resolve(__dirname, '../src/main/index.ts'), 'utf8')
      expect(mainEntry).toContain('resolveWindowIconPath')
      expect(mainEntry).toContain("join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'icon.ico')")
      expect(mainEntry).toContain("process.platform !== 'darwin' && windowIcon ? { icon: windowIcon }")
      expect(mainEntry).toContain('mainWindow.setIcon(windowIcon)')
      expect(mainEntry).toContain(
        "app.setAppUserModelId(app.isPackaged ? 'com.resumecue.app' : 'com.resumecue.app.dev')"
      )
      expect(mainEntry).not.toContain('electronApp.setAppUserModelId')

      const chromeDir = resolve(__dirname, '../../extensions/chrome')
      const manifest = JSON.parse(readFileSync(join(chromeDir, 'manifest.json'), 'utf8')) as {
        name: string
        key: string
        icons: Record<string, string>
        action: { default_icon: Record<string, string> }
      }
      expect(manifest.name).toBe('RezPad Companion')
      expect(manifest.key.startsWith('MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A')).toBe(true)
      for (const sz of [16, 32, 48, 128]) {
        const rel = manifest.icons[String(sz)]
        expect(rel).toBe(`icons/icon-${sz}.png`)
        expect(manifest.action.default_icon[String(sz)]).toBe(rel)
        expect(readPngDimensions(join(chromeDir, rel))).toEqual([sz, sz])
      }
    })
  })
})
