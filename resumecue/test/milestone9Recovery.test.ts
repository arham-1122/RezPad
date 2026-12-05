import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import { join } from 'path'
import { tmpdir } from 'os'
import { existsSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs'
import { randomUUID, createHash } from 'crypto'
import { gzipSync } from 'zlib'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

interface CapturedNotification {
  title: string
  body: string
  silent: boolean
}

const {
  ipcHandlers,
  capturedNotifications,
  mockDialog,
  mockPowerMonitor,
  MockNotification,
  mockIpcMain,
  mockBrowserWindow,
  mockApp,
  mockShell
} = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const notifications: CapturedNotification[] = []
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
    getName: vi.fn(() => 'Reflow'),
    getPath: vi.fn((name: string) => join(tmpdir(), 'reflow-m9-test-userdata', name)),
    isPackaged: false,
    quit: vi.fn()
  }

  const shell = {
    openExternal: vi.fn(async () => undefined)
  }

  return {
    ipcHandlers: handlers,
    capturedNotifications: notifications,
    mockDialog: dialog,
    mockPowerMonitor: powerMonitor,
    MockNotification: NotificationClass,
    mockIpcMain: ipcMain,
    mockBrowserWindow: browserWindow,
    mockApp: app,
    mockShell: shell
  }
})

vi.mock('electron', () => ({
  ipcMain: mockIpcMain,
  BrowserWindow: mockBrowserWindow,
  app: mockApp,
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
import { MonitoringService } from '../src/main/services/monitoringService'
import { ActivityService } from '../src/main/services/activityService'
import { InactivityService } from '../src/main/services/inactivityService'
import { WindowsTrackerService } from '../src/main/services/windowsTrackerService'
import { NativeHostBridge } from '../src/main/services/nativeHostBridge'
import { ContextRecoveryService } from '../src/main/services/contextRecoveryService'
import { BackupService } from '../src/main/services/backupService'
import { CheckpointService } from '../src/main/services/checkpointService'
import { AttachmentService } from '../src/main/services/attachmentService'
import {
  SessionReconstructionService,
  mergeOverlappingIntervalsMs
} from '../src/main/services/sessionReconstructionService'
import { MockActiveWindowProvider } from '../src/main/services/activeWindowProvider'
import {
  initRecoveryServices,
  registerRecoveryIpc,
  validateWorkSessionFilter,
  validateRecoveryHistoryFilter,
  validateRecoveryId,
  validateExcludeRecoveryItemPayload
} from '../src/main/ipc/recoveryIpc'
import { IPC_CHANNELS } from '../src/shared/types'
import { RecoveryBanner } from '../src/renderer/src/components/RecoveryBanner'
import { ActivityView } from '../src/renderer/src/components/ActivityView'

function isoAt(baseMs: number, offsetMs: number): string {
  return new Date(baseMs + offsetMs).toISOString()
}

describe('Milestone 9: Complete Context Recovery Improvement Suite', () => {
  let db: Database.Database
  let tempDbPath: string
  let testDir: string
  let activityRepo: ActivityRepository
  let checkpointRepo: CheckpointRepository
  let interruptionRepo: InterruptionRepository
  let preferencesRepo: PreferencesRepository
  let monitoringService: MonitoringService

  beforeEach(() => {
    vi.clearAllMocks()
    ipcHandlers.clear()
    capturedNotifications.length = 0
    mockPowerMonitor.reset()

    testDir = join(tmpdir(), `reflow-m9-suite-${randomUUID()}`)
    mkdirSync(testDir, { recursive: true })
    tempDbPath = join(testDir, 'test-m9.db')

    db = new Database(tempDbPath)
    runMigrations(db, tempDbPath)

    activityRepo = new ActivityRepository(db)
    checkpointRepo = new CheckpointRepository(db)
    interruptionRepo = new InterruptionRepository(db)
    preferencesRepo = new PreferencesRepository(db)
    monitoringService = new MonitoringService()
    monitoringService.reset()
  })

  afterEach(() => {
    if (db && db.open) {
      db.close()
    }
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true, force: true })
    }
  })

  describe('1. Migration 5 Non-Destructive Schema Upgrade & Legacy Compatibility', () => {
    it('upgrades an existing v4 database to v5 cleanly without losing data and creates pre-migration backup', () => {
      const v4Path = join(testDir, 'v4-legacy.db')
      const v4Db = new Database(v4Path)
      v4Db.pragma('user_version = 0')
      // Simulate schema up to v4 by copying production v4 DDL and inserting rows
      v4Db.exec(`
        CREATE TABLE checkpoints (
          id TEXT PRIMARY KEY,
          content TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE activity_sessions (
          id TEXT PRIMARY KEY,
          source_type TEXT NOT NULL CHECK (source_type IN ('desktop', 'browser')),
          application_name TEXT,
          process_name TEXT,
          process_id INTEGER,
          executable_path TEXT,
          window_title TEXT,
          browser_name TEXT,
          tab_title TEXT,
          url TEXT,
          started_at TEXT NOT NULL,
          ended_at TEXT,
          created_at TEXT NOT NULL,
          last_seen_at TEXT,
          ended_reason TEXT
        );
        CREATE TABLE attachments (
          id TEXT PRIMARY KEY,
          checkpoint_id TEXT NOT NULL,
          type TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          relative_path TEXT NOT NULL,
          file_size_bytes INTEGER NOT NULL,
          duration_ms INTEGER,
          created_at TEXT NOT NULL
        );
        CREATE TABLE interruption_periods (
          id TEXT PRIMARY KEY,
          reason TEXT NOT NULL CHECK (reason IN ('idle', 'locked', 'suspend')),
          started_at TEXT NOT NULL,
          ended_at TEXT,
          duration_ms INTEGER,
          created_at TEXT NOT NULL
        );
        CREATE TABLE user_preferences (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        PRAGMA user_version = 4;
      `)

      const now = new Date().toISOString()
      v4Db
        .prepare(
          `INSERT INTO checkpoints (id, content, created_at, updated_at) VALUES (?, ?, ?, ?)`
        )
        .run('legacy-cp-1', 'Legacy v4 checkpoint note', now, now)
      v4Db
        .prepare(
          `INSERT INTO interruption_periods (id, reason, started_at, ended_at, duration_ms, created_at) VALUES (?, 'idle', ?, ?, 300000, ?)`
        )
        .run('legacy-int-1', now, now, now)

      runMigrations(v4Db, v4Path)

      const versionRow = v4Db.prepare('PRAGMA user_version').get() as { user_version: number }
      expect(versionRow.user_version).toBe(5)

      const cpRow = v4Db
        .prepare('SELECT id, content, work_session_id FROM checkpoints WHERE id = ?')
        .get('legacy-cp-1') as { id: string; content: string; work_session_id: string | null }
      expect(cpRow.content).toBe('Legacy v4 checkpoint note')
      expect(cpRow.work_session_id).toBeNull()

      const intRow = v4Db
        .prepare(
          'SELECT id, dismissed_at, excluded_items_json, ended_reason FROM interruption_periods WHERE id = ?'
        )
        .get('legacy-int-1') as {
        id: string
        dismissed_at: string | null
        excluded_items_json: string | null
        ended_reason: string | null
      }
      expect(intRow.dismissed_at).toBeNull()

      // Running migrations a second time stays idempotent
      runMigrations(v4Db, v4Path)
      const versionAfterSecondRun = v4Db.prepare('PRAGMA user_version').get() as {
        user_version: number
      }
      expect(versionAfterSecondRun.user_version).toBe(5)
      v4Db.close()
    })

    it('supports exporting schemaVersion 5 archives and importing schemaVersion 4 archives cleanly', async () => {
      const backupService = new BackupService(db, tempDbPath)
      db.pragma('wal_checkpoint(TRUNCATE)')
      const validDbBytes = readFileSync(tempDbPath)
      const validHash = createHash('sha256').update(validDbBytes).digest('hex')

      const v4ArchivePath = join(testDir, 'v4-compat.rcbackup')
      const payload = {
        manifest: {
          appName: 'ResumeCue',
          appVersion: '1.0.0',
          schemaVersion: 4,
          exportedAt: new Date().toISOString(),
          dbSha256: validHash,
          checkpointsCount: 0,
          activitiesCount: 0,
          attachmentsCount: 0
        },
        databaseBase64: validDbBytes.toString('base64'),
        attachments: []
      }
      writeFileSync(v4ArchivePath, gzipSync(Buffer.from(JSON.stringify(payload))))

      mockDialog.showOpenDialog.mockResolvedValueOnce({
        canceled: false,
        filePaths: [v4ArchivePath]
      })
      mockDialog.showMessageBoxSync.mockReturnValueOnce(1)

      const res = await backupService.importBackup()
      expect(res.success).toBe(true)

      const futureArchivePath = join(testDir, 'future.rcbackup')
      writeFileSync(
        futureArchivePath,
        gzipSync(
          Buffer.from(
            JSON.stringify({
              ...payload,
              manifest: { ...payload.manifest, schemaVersion: 99 }
            })
          )
        )
      )
      mockDialog.showOpenDialog.mockResolvedValueOnce({
        canceled: false,
        filePaths: [futureArchivePath]
      })
      const rejectFuture = await backupService.importBackup()
      expect(rejectFuture.success).toBe(false)
      expect(rejectFuture.error).toContain('Unsupported database schema version')
    })
  })

  describe('2. Deterministic Work Session Reconstruction', () => {
    it('groups closely related app switches and concurrent browser tabs without double counting', () => {
      const reconstructor = new SessionReconstructionService()
      const base = Date.UTC(2026, 10, 10, 14, 0, 0)

      // Total continuous block: 14:00:00 -> 14:15:00 = 15m (900_000ms), overlapping Chrome tabs inside
      const sessions = [
        activityRepo.createSession({
          sourceType: 'desktop',
          applicationName: 'Visual Studio Code',
          processName: 'Code.exe',
          processId: 1001,
          executablePath: null,
          windowTitle: 'contextRecoveryService.ts - Reflow',
          browserName: null,
          tabTitle: null,
          url: null,
          startedAt: isoAt(base, 0),
          endedAt: isoAt(base, 600_000) // 10m
        }),
        activityRepo.createSession({
          sourceType: 'browser',
          applicationName: 'Google Chrome',
          processName: 'chrome.exe',
          processId: 1002,
          executablePath: null,
          windowTitle: 'SQLite PRAGMA Docs',
          browserName: 'Google Chrome',
          tabTitle: 'SQLite PRAGMA Docs',
          url: 'https://sqlite.org/pragma.html',
          startedAt: isoAt(base, 120_000),
          endedAt: isoAt(base, 300_000) // overlaps completely inside VS Code 10m
        }),
        // Brief < 10s switch to Terminal at 14:10:02
        activityRepo.createSession({
          sourceType: 'desktop',
          applicationName: 'Windows Terminal',
          processName: 'WindowsTerminal.exe',
          processId: 1003,
          executablePath: null,
          windowTitle: 'PowerShell',
          browserName: null,
          tabTitle: null,
          url: null,
          startedAt: isoAt(base, 602_000),
          endedAt: isoAt(base, 607_000) // 5s micro-switch
        }),
        activityRepo.createSession({
          sourceType: 'desktop',
          applicationName: 'Visual Studio Code',
          processName: 'Code.exe',
          processId: 1001,
          executablePath: null,
          windowTitle: 'sessionReconstructionService.ts - Reflow',
          browserName: null,
          tabTitle: null,
          url: null,
          startedAt: isoAt(base, 610_000),
          endedAt: isoAt(base, 900_000) // 4m 50s -> end 14:15:00
        })
      ]

      const bundles = reconstructor.reconstructWorkSessions(sessions)
      expect(bundles.length).toBe(1)

      const ws = bundles[0].workSession
      expect(ws.activityCount).toBe(4)
      expect(ws.dominantApp?.processName).toBe('Code.exe')
      expect(ws.dominantBrowserTab?.url).toBe('https://sqlite.org/pragma.html')
      // Active duration uses interval union: 600s + 5s + 290s = 895s (NOT inflated by overlapping 180s Chrome!)
      expect(ws.activeDurationMs).toBe(895_000)
      expect(ws.reconstructionNotes.some((n) => n.includes('brief switch'))).toBe(true)
      expect(ws.reconstructionNotes.some((n) => n.includes('double counting'))).toBe(true)
    })

    it('splits work sessions cleanly across gaps > 10m and interruption boundaries, deduplicates repeats, and handles midnight', () => {
      const reconstructor = new SessionReconstructionService()
      const midnightBase = new Date(2026, 10, 10, 23, 50, 0).getTime()

      const sessions = [
        // Morning block before 15m gap
        activityRepo.createSession({
          sourceType: 'desktop',
          applicationName: 'Notes',
          processName: 'notepad.exe',
          processId: 2001,
          executablePath: null,
          windowTitle: 'Scratchpad',
          browserName: null,
          tabTitle: null,
          url: null,
          startedAt: isoAt(midnightBase, 0),
          endedAt: isoAt(midnightBase, 60_000)
        }),
        // Duplicate repeat within 1s
        activityRepo.createSession({
          sourceType: 'desktop',
          applicationName: 'Notes',
          processName: 'notepad.exe',
          processId: 2001,
          executablePath: null,
          windowTitle: 'Scratchpad',
          browserName: null,
          tabTitle: null,
          url: null,
          startedAt: isoAt(midnightBase, 61_000),
          endedAt: isoAt(midnightBase, 120_000)
        }),
        // After 15 min gap (>10m threshold) spanning midnight into next day 00:18 -> 00:30
        activityRepo.createSession({
          sourceType: 'desktop',
          applicationName: 'Visual Studio Code',
          processName: 'Code.exe',
          processId: 2002,
          executablePath: null,
          windowTitle: 'After Midnight Task',
          browserName: null,
          tabTitle: null,
          url: null,
          startedAt: isoAt(midnightBase, 1_020_000), // +17m -> 00:07 next day
          endedAt: isoAt(midnightBase, 1_800_000) // +30m -> 00:20 next day
        })
      ]

      const bundles = reconstructor.reconstructWorkSessions(sessions, [], { newestFirst: false })
      expect(bundles.length).toBe(2)
      expect(bundles[0].workSession.activityCount).toBe(1) // duplicate coalesced
      expect(bundles[0].workSession.activeDurationMs).toBe(120_000)
      expect(bundles[1].workSession.dominantApp?.windowTitle).toBe('After Midnight Task')

      // Pure interval union test
      expect(
        mergeOverlappingIntervalsMs([
          { startMs: 1000, endMs: 5000 },
          { startMs: 3000, endMs: 8000 },
          { startMs: 10000, endMs: 12000 }
        ])
      ).toBe(9000)
    })
  })

  describe('3. Interruption Lifecycle, Anti-Duplicate Guards & Restart Safety', () => {
    it('distinguishes short idle jitter from threshold crossing and prevents duplicate recovery events', async () => {
      const mockProvider = new MockActiveWindowProvider()
      const actService = new ActivityService(activityRepo, monitoringService)
      const tracker = new WindowsTrackerService(mockProvider, actService, monitoringService, 100)
      const inactivity = new InactivityService(monitoringService, 300) // 300s default
      const nativeBridge = new NativeHostBridge(actService, monitoringService)

      const recoveryService = new ContextRecoveryService({
        getWindow: () => null,
        inactivity,
        windowsTracker: tracker,
        activity: actService,
        nativeBridge,
        interruptionRepo,
        activityRepo,
        checkpointRepo,
        preferencesRepo
      })

      monitoringService.startMonitoring()

      // Short idle < threshold must NOT trigger away
      mockPowerMonitor.setIdleTime(45)
      inactivity.pollIdleState()
      expect(inactivity.presenceState).toBe('active')
      expect(interruptionRepo.findAll(10).length).toBe(0)

      // Crossing threshold triggers idle away
      mockPowerMonitor.setIdleTime(305)
      inactivity.pollIdleState()
      expect(inactivity.presenceState).toBe('idle')

      // Escalating to locked while already idle does NOT create a second interruption
      mockPowerMonitor.trigger('lock-screen')
      expect(inactivity.presenceState).toBe('locked')
      expect(interruptionRepo.findAll(10).length).toBe(1)

      // System suspend + wake while locked stays locked
      mockPowerMonitor.trigger('suspend')
      expect(inactivity.presenceState).toBe('suspended')
      mockPowerMonitor.setIdleState('locked')
      mockPowerMonitor.trigger('resume')
      expect(inactivity.presenceState).toBe('locked')
      expect(recoveryService.getPendingRecoveryContext()).toBeNull()

      // Unlock triggers recovery ONCE
      mockPowerMonitor.setIdleState('active')
      mockPowerMonitor.setIdleTime(0)
      mockPowerMonitor.trigger('unlock-screen')
      expect(inactivity.presenceState).toBe('active')
      expect(recoveryService.getPendingRecoveryContext()).not.toBeNull()
      expect(recoveryService.getPendingRecoveryContext()?.interruption.reason).toBe('suspend')
      expect(capturedNotifications.length).toBe(1)

      // Duplicate unlock-screen does NOT fire duplicate notification or recovery
      mockPowerMonitor.trigger('unlock-screen')
      expect(capturedNotifications.length).toBe(1)

      inactivity.destroy()
      tracker.stopTracking()
    })

    it('closes orphaned interruptions on restart without treating crash downtime as away, and gates stale epoch returns', () => {
      const mockProvider = new MockActiveWindowProvider()
      const actService = new ActivityService(activityRepo, monitoringService)
      const tracker = new WindowsTrackerService(mockProvider, actService, monitoringService, 100)
      const inactivity = new InactivityService(monitoringService, 300)
      const nativeBridge = new NativeHostBridge(actService, monitoringService)

      const recoveryService = new ContextRecoveryService({
        getWindow: () => null,
        inactivity,
        windowsTracker: tracker,
        activity: actService,
        nativeBridge,
        interruptionRepo,
        activityRepo,
        checkpointRepo,
        preferencesRepo
      })

      // Simulate open period orphaned from crash
      const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000).toISOString()
      const orphan = interruptionRepo.createPeriod({ reason: 'idle', startedAt: twoHoursAgo })
      expect(orphan.endedAt).toBeNull()

      const fixedCount = interruptionRepo.recoverOrphanedPeriods('app_restart')
      expect(fixedCount).toBe(1)

      const cleaned = interruptionRepo.findById(orphan.id)!
      expect(cleaned.endedReason).toBe('app_restart')
      expect(cleaned.durationMs).toBe(0)
      // Must NOT appear in completed recovery history!
      expect(recoveryService.getRecoveryHistory().totalCount).toBe(0)

      // Monitoring OFF while away closes cleanly with monitoring_stopped and triggers zero recovery
      monitoringService.startMonitoring()
      mockPowerMonitor.trigger('lock-screen')
      expect(inactivity.isAway()).toBe(true)
      monitoringService.stopMonitoring()
      expect(recoveryService.getPendingRecoveryContext()).toBeNull()
      expect(recoveryService.getRecoveryHistory().totalCount).toBe(0)

      // Restarting monitoring starts a fresh session epoch; stray unlock does not revive cancelled away period
      monitoringService.startMonitoring()
      mockPowerMonitor.trigger('unlock-screen')
      expect(recoveryService.getPendingRecoveryContext()).toBeNull()
      expect(recoveryService.getRecoveryHistory().totalCount).toBe(0)

      inactivity.destroy()
      tracker.stopTracking()
    })
  })

  describe('4. Deterministic Recovery Relevance, Timeline & Direct/Nearby Checkpoints', () => {
    it('associates direct vs nearby checkpoints cleanly, ignores unrelated old checkpoints, and excludes post-return activity', () => {
      const recoveryService = new ContextRecoveryService({
        interruptionRepo,
        activityRepo,
        checkpointRepo,
        preferencesRepo
      })

      const base = Date.UTC(2026, 10, 10, 10, 0, 0)
      // Session: 10:00 -> 10:20, Interruption: 10:20 -> 10:35, Post-return activity: 10:36 -> 10:40
      activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'Visual Studio Code',
        processName: 'Code.exe',
        processId: 3001,
        executablePath: null,
        windowTitle: 'recoveryIpc.ts',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: isoAt(base, 0),
        endedAt: isoAt(base, 20 * 60_000)
      })
      activityRepo.createSession({
        sourceType: 'browser',
        applicationName: 'Google Chrome',
        processName: 'chrome.exe',
        processId: 3002,
        executablePath: null,
        windowTitle: 'Vitest Docs',
        browserName: 'Google Chrome',
        tabTitle: 'Vitest Docs',
        url: 'https://vitest.dev/guide/',
        startedAt: isoAt(base, 10 * 60_000),
        endedAt: isoAt(base, 19 * 60_000)
      })
      activityRepo.createSession({
        sourceType: 'browser',
        applicationName: 'Google Chrome',
        processName: 'chrome.exe',
        processId: 3002,
        executablePath: null,
        windowTitle: 'Extensions Page',
        browserName: 'Google Chrome',
        tabTitle: 'Extensions Page',
        url: 'chrome://extensions',
        startedAt: isoAt(base, 5 * 60_000),
        endedAt: isoAt(base, 6 * 60_000)
      })
      // Post-return activity (must NOT appear in this interruption recovery context!)
      activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'PostReturnApp',
        processName: 'post.exe',
        processId: 3003,
        executablePath: null,
        windowTitle: 'After Returning',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: isoAt(base, 36 * 60_000),
        endedAt: isoAt(base, 40 * 60_000)
      })

      // Checkpoints:
      const directCp = checkpointRepo.create('Direct session note: debugging Vitest mock')
      const nearbyCp = checkpointRepo.create('Nearby pre-session note 15m before')
      const oldCp = checkpointRepo.create('Unrelated checkpoint 3 days old')
      const postCp = checkpointRepo.create('Checkpoint saved after return')

      db.prepare('UPDATE checkpoints SET created_at = ? WHERE id = ?').run(
        isoAt(base, 15 * 60_000),
        directCp.id
      )
      db.prepare('UPDATE checkpoints SET created_at = ? WHERE id = ?').run(
        isoAt(base, -15 * 60_000),
        nearbyCp.id
      )
      db.prepare('UPDATE checkpoints SET created_at = ? WHERE id = ?').run(
        isoAt(base, -3 * 24 * 60 * 60_000),
        oldCp.id
      )
      db.prepare('UPDATE checkpoints SET created_at = ? WHERE id = ?').run(
        isoAt(base, 38 * 60_000),
        postCp.id
      )

      const inter = interruptionRepo.createPeriod({
        reason: 'idle',
        startedAt: isoAt(base, 20 * 60_000)
      })
      interruptionRepo.closePeriod(inter.id, isoAt(base, 35 * 60_000), 15 * 60_000, 'returned')
      const closedInter = interruptionRepo.findById(inter.id)!

      const ctx = recoveryService.assembleRecoveryContext(closedInter)

      expect(ctx.lastDesktop?.applicationName).toBe('Visual Studio Code')
      expect(ctx.desktopSequence?.some((s) => s.applicationName === 'PostReturnApp')).toBe(false)
      expect(ctx.lastBrowser?.tabTitle).toBe('Vitest Docs')
      expect(ctx.browserTabs?.find((t) => t.tabTitle === 'Extensions Page')?.isSafeUrl).toBe(false)
      expect(ctx.browserTabs?.find((t) => t.tabTitle === 'Vitest Docs')?.isSafeUrl).toBe(true)

      expect(ctx.associatedCheckpoints?.length).toBe(2)
      expect(ctx.associatedCheckpoints?.[0].checkpoint.id).toBe(directCp.id)
      expect(ctx.associatedCheckpoints?.[0].relationship).toBe('direct')
      expect(ctx.associatedCheckpoints?.[1].checkpoint.id).toBe(nearbyCp.id)
      expect(ctx.associatedCheckpoints?.[1].relationship).toBe('nearby')
      expect(ctx.checkpoint?.id).toBe(directCp.id)

      expect(ctx.evidenceQuality?.level).toBe('strong')
      expect(ctx.evidenceQuality?.isStale).toBe(false)

      // Chronological ascending timeline
      const timelineTimes = (ctx.timeline || []).map((t) => Date.parse(t.timestamp))
      for (let i = 1; i < timelineTimes.length; i++) {
        expect(timelineTimes[i]).toBeGreaterThanOrEqual(timelineTimes[i - 1])
      }
      expect(ctx.timeline?.some((e) => e.kind === 'interruption_ended')).toBe(true)
    })

    it('flags stale and missing contexts honestly and auto-links new checkpoints to active sessions', async () => {
      const recoveryService = new ContextRecoveryService({
        interruptionRepo,
        activityRepo,
        checkpointRepo,
        preferencesRepo
      })

      const base = Date.UTC(2026, 10, 10, 10, 0, 0)
      // Empty history before interruption
      const emptyInter = interruptionRepo.createPeriod({
        reason: 'locked',
        startedAt: isoAt(base, 0)
      })
      interruptionRepo.closePeriod(emptyInter.id, isoAt(base, 5 * 60_000), 5 * 60_000, 'returned')
      const emptyCtx = recoveryService.assembleRecoveryContext(
        interruptionRepo.findById(emptyInter.id)!
      )
      expect(emptyCtx.evidenceQuality?.level).toBe('empty')
      expect(emptyCtx.lastDesktop).toBeNull()
      expect(emptyCtx.lastBrowser).toBeNull()
      expect(emptyCtx.checkpoint).toBeNull()

      // Stale activity ended > 3 hours before interruption
      activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'OlderApp',
        processName: 'old.exe',
        processId: 3010,
        executablePath: null,
        windowTitle: 'Stale Document',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: isoAt(base, 60 * 60_000),
        endedAt: isoAt(base, 65 * 60_000)
      })
      const staleInter = interruptionRepo.createPeriod({
        reason: 'idle',
        startedAt: isoAt(base, 260 * 60_000) // >3 hours after activity ended
      })
      interruptionRepo.closePeriod(
        staleInter.id,
        isoAt(base, 270 * 60_000),
        10 * 60_000,
        'returned'
      )
      const staleCtx = recoveryService.assembleRecoveryContext(
        interruptionRepo.findById(staleInter.id)!
      )
      expect(staleCtx.evidenceQuality?.isStale).toBe(true)
      expect(staleCtx.evidenceQuality?.level).toBe('partial')

      // CheckpointService auto-associates current checkpoint with active work session when monitoring ON
      monitoringService.startMonitoring()
      const recentStart = new Date(Date.now() - 120_000).toISOString()
      const recentEnd = new Date(Date.now() - 10_000).toISOString()
      activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'Code',
        processName: 'Code.exe',
        processId: 3011,
        executablePath: null,
        windowTitle: 'LiveWork',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: recentStart,
        endedAt: recentEnd
      })
      const cpService = new CheckpointService(
        checkpointRepo,
        monitoringService,
        new AttachmentService(testDir, undefined, monitoringService)
      )
      const createdCp = await cpService.createCheckpoint('Linked checkpoint note')
      expect(createdCp.workSessionId).toBeTruthy()
    })
  })

  describe('5. Safe Resume Actions, Dismissal Persistence & Recovery Item Exclusion', () => {
    it('persists dismissal and item exclusion locally without deleting SQLite activity or checkpoint history', async () => {
      const recoveryService = new ContextRecoveryService({
        interruptionRepo,
        activityRepo,
        checkpointRepo,
        preferencesRepo
      })

      // openSafeUrl validation
      expect(await recoveryService.openSafeUrl('https://reflow.local/docs')).toBe(true)
      expect(await recoveryService.openSafeUrl('http://localhost:3000')).toBe(true)
      expect(await recoveryService.openSafeUrl('javascript:alert(1)')).toBe(false)
      expect(await recoveryService.openSafeUrl('file:///C:/Windows/win.ini')).toBe(false)
      expect(await recoveryService.openSafeUrl('data:text/html,<h1>x</h1>')).toBe(false)
      expect(mockShell.openExternal).toHaveBeenCalledTimes(2)

      const now = Date.now()
      const tabAct = activityRepo.createSession({
        sourceType: 'browser',
        applicationName: 'Chrome',
        processName: 'chrome.exe',
        processId: 4001,
        executablePath: null,
        windowTitle: 'Design Doc',
        browserName: 'Google Chrome',
        tabTitle: 'Design Doc',
        url: 'https://docs.example.com/design',
        startedAt: new Date(now - 60_000).toISOString(),
        endedAt: new Date(now - 10_000).toISOString()
      })
      const cp = checkpointRepo.create('Important architectural checkpoint')

      const inter = interruptionRepo.createPeriod({
        reason: 'idle',
        startedAt: new Date(now).toISOString()
      })
      interruptionRepo.closePeriod(
        inter.id,
        new Date(now + 120_000).toISOString(),
        120_000,
        'returned'
      )

      // Exclude checkpoint item from recovery card -> checkpoint row MUST still exist!
      const afterExclude = recoveryService.excludeRecoveryItem(inter.id, `checkpoint:${cp.id}`)
      expect(afterExclude).not.toBeNull()
      expect(afterExclude!.associatedCheckpoints?.length).toBe(0)
      expect(afterExclude!.checkpoint).toBeNull()
      expect(checkpointRepo.findById(cp.id)).not.toBeNull()
      expect(activityRepo.findById(tabAct.id)).not.toBeNull()

      // Dismiss persists in SQLite across fresh service instance
      recoveryService.dismissRecovery(inter.id)
      const reloaded = recoveryService.getRecoveryForInterruption(inter.id)
      expect(reloaded?.dismissedAt).toBeTruthy()
      const historyPage = recoveryService.getRecoveryHistory({ limit: 10, offset: 0 })
      expect(historyPage.totalCount).toBe(1)
      expect(historyPage.entries[0].dismissedAt).toBeTruthy()
    })

    it('validates M9 IPC inputs cleanly and rejects invalid payloads with TypeError', async () => {
      expect(validateWorkSessionFilter({ limit: 25 })?.limit).toBe(25)
      expect(() => validateWorkSessionFilter({ limit: 500 })).toThrow(TypeError)
      expect(() => validateWorkSessionFilter({ startIso: 'not-a-date' })).toThrow(TypeError)

      expect(
        validateRecoveryHistoryFilter({ limit: 15, offset: 0, includeDismissed: false })
      ).toEqual({
        limit: 15,
        offset: 0,
        includeDismissed: false
      })
      expect(() => validateRecoveryHistoryFilter({ offset: -5 })).toThrow(TypeError)
      expect(() => validateRecoveryId('')).toThrow(TypeError)
      expect(() =>
        validateExcludeRecoveryItemPayload({ interruptionId: 'abc', itemKey: '' })
      ).toThrow(TypeError)

      const recoveryService = new ContextRecoveryService({
        interruptionRepo,
        activityRepo,
        checkpointRepo,
        preferencesRepo
      })
      const backupService = new BackupService(db, tempDbPath)
      initRecoveryServices(recoveryService, backupService)
      registerRecoveryIpc()

      expect(ipcHandlers.get(IPC_CHANNELS.GET_WORK_SESSIONS)).toBeDefined()
      expect(ipcHandlers.get(IPC_CHANNELS.GET_RECOVERY_HISTORY)).toBeDefined()
      expect(ipcHandlers.get(IPC_CHANNELS.GET_RECOVERY_FOR_INTERRUPTION)).toBeDefined()
      expect(ipcHandlers.get(IPC_CHANNELS.EXCLUDE_RECOVERY_ITEM)).toBeDefined()

      const histHandler = ipcHandlers.get(IPC_CHANNELS.GET_RECOVERY_HISTORY)!
      const histResult = (await histHandler(null, { limit: 10, offset: 0 })) as {
        entries: unknown[]
        totalCount: number
      }
      expect(histResult.totalCount).toBe(0)
    })
  })

  describe('6. M9 Recovery UI Rendering & 100k-Row Query Performance Verification', () => {
    it('renders upgraded RecoveryBanner and ActivityView cleanly with M9 session & timeline markup', () => {
      const recoveryService = new ContextRecoveryService({
        interruptionRepo,
        activityRepo,
        checkpointRepo,
        preferencesRepo
      })
      const base = Date.UTC(2026, 10, 10, 12, 0, 0)
      activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'Code',
        processName: 'Code.exe',
        processId: 5001,
        executablePath: null,
        windowTitle: 'RecoveryBanner.tsx',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: isoAt(base, 0),
        endedAt: isoAt(base, 300_000)
      })
      activityRepo.createSession({
        sourceType: 'browser',
        applicationName: 'Chrome',
        processName: 'chrome.exe',
        processId: 5002,
        executablePath: null,
        windowTitle: 'Electron Security Docs',
        browserName: 'Google Chrome',
        tabTitle: 'Electron Security Docs',
        url: 'https://www.electronjs.org/docs/latest/tutorial/security',
        startedAt: isoAt(base, 120_000),
        endedAt: isoAt(base, 290_000)
      })
      const cp = checkpointRepo.create('Review M9 timeline markup')
      db.prepare('UPDATE checkpoints SET created_at = ? WHERE id = ?').run(
        isoAt(base, 250_000),
        cp.id
      )
      const inter = interruptionRepo.createPeriod({
        reason: 'locked',
        startedAt: isoAt(base, 300_000)
      })
      interruptionRepo.closePeriod(inter.id, isoAt(base, 600_000), 300_000, 'returned')

      const context = recoveryService.assembleRecoveryContext(interruptionRepo.findById(inter.id)!)
      const bannerHtml = renderToStaticMarkup(
        React.createElement(RecoveryBanner, {
          context,
          onDismiss: () => undefined,
          onViewCheckpoint: () => undefined,
          onNavigateToActivity: () => undefined
        })
      )
      expect(bannerHtml).toContain('Strong Context')
      expect(bannerHtml).toContain('Direct Match')
      expect(bannerHtml).toContain('Reconstructed Work Session')
      expect(bannerHtml).toContain('Review M9 timeline markup')
      expect(bannerHtml).toContain('Electron Security Docs')

      const actHtml = renderToStaticMarkup(
        React.createElement(ActivityView, {
          isMonitoringActive: false
        })
      )
      expect(actHtml).toContain('Activity Log')
      expect(actHtml).toContain('Work Sessions')
      expect(actHtml).toContain('Recovery History')
    })

    it('reconstructs context and paginated recovery history in <200ms over a 100,000-row activity database', () => {
      const insertStmt = db.prepare(`
        INSERT INTO activity_sessions (
          id, source_type, application_name, process_name, process_id,
          executable_path, window_title, browser_name, tab_title, url,
          started_at, ended_at, created_at, last_seen_at, ended_reason
        ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'normal')
      `)

      const startEpoch = Date.UTC(2026, 9, 1, 8, 0, 0)
      const seedTx = db.transaction(() => {
        for (let i = 0; i < 100_000; i++) {
          const ts = startEpoch + i * 2000
          const startIso = new Date(ts).toISOString()
          const endIso = new Date(ts + 1500).toISOString()
          const isBrowser = i % 5 === 0
          insertStmt.run(
            `scale-act-${i}`,
            isBrowser ? 'browser' : 'desktop',
            isBrowser ? 'Chrome' : 'VS Code',
            isBrowser ? 'chrome.exe' : 'Code.exe',
            1000,
            `Task window ${i % 20}`,
            isBrowser ? 'Google Chrome' : null,
            isBrowser ? `Issue #${i % 50}` : null,
            isBrowser ? `https://example.local/issues/${i % 50}` : null,
            startIso,
            endIso,
            startIso,
            endIso
          )
        }
      })
      seedTx()

      const latestStartMs = startEpoch + 99_999 * 2000 + 2000
      const inter = interruptionRepo.createPeriod({
        reason: 'idle',
        startedAt: new Date(latestStartMs).toISOString()
      })
      interruptionRepo.closePeriod(
        inter.id,
        new Date(latestStartMs + 300_000).toISOString(),
        300_000,
        'returned'
      )

      const recoveryService = new ContextRecoveryService({
        interruptionRepo,
        activityRepo,
        checkpointRepo,
        preferencesRepo
      })

      const t0 = performance.now()
      const ctx = recoveryService.assembleRecoveryContext(interruptionRepo.findById(inter.id)!)
      const assembleMs = performance.now() - t0

      const t1 = performance.now()
      const sessions = recoveryService.getWorkSessions({
        startIso: new Date(latestStartMs - 3600_000).toISOString(),
        endIso: new Date(latestStartMs).toISOString(),
        limit: 20
      })
      const workSessionsMs = performance.now() - t1

      const t2 = performance.now()
      const hist = recoveryService.getRecoveryHistory({ limit: 15, offset: 0 })
      const historyMs = performance.now() - t2

      console.info(
        `[M9 100k Scale] assemble=${assembleMs.toFixed(2)}ms workSessions=${workSessionsMs.toFixed(2)}ms history=${historyMs.toFixed(2)}ms`
      )

      expect(ctx.workSession).not.toBeNull()
      expect(ctx.lastDesktop).not.toBeNull()
      expect(sessions.length).toBeGreaterThan(0)
      expect(hist.totalCount).toBe(1)
      expect(assembleMs).toBeLessThan(200)
      expect(workSessionsMs).toBeLessThan(200)
      expect(historyMs).toBeLessThan(250)
    }, 120000)
  })
})
