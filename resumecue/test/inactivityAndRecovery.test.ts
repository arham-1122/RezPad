import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { join } from 'path'
import { tmpdir } from 'os'
import { unlinkSync, existsSync, mkdirSync, writeFileSync } from 'fs'
import { randomUUID } from 'crypto'
import { runMigrations } from '../src/main/database/migrations'
import { InterruptionRepository } from '../src/main/database/interruptionRepository'
import { PreferencesRepository } from '../src/main/database/preferencesRepository'
import { ActivityRepository } from '../src/main/database/activityRepository'
import { CheckpointRepository } from '../src/main/database/checkpointRepository'
import { MonitoringService } from '../src/main/services/monitoringService'
import { InactivityService } from '../src/main/services/inactivityService'
import { ContextRecoveryService } from '../src/main/services/contextRecoveryService'
import { BackupService } from '../src/main/services/backupService'

// Use vi.hoisted to ensure all mock references are available during vi.mock hoisting
const { mockPowerMonitor, mockShell, mockDialog, MockNotification } = vi.hoisted(() => {
  let listeners: Record<string, Array<() => void>> = {}
  let idleTime = 0
  let idleState = 'active'

  const powerMonitor = {
    getSystemIdleTime: vi.fn(() => idleTime),
    getSystemIdleState: vi.fn(() => idleState),
    on: vi.fn((event: string, handler: () => void) => {
      if (!listeners[event]) listeners[event] = []
      listeners[event].push(handler)
      return powerMonitor
    }),
    removeListener: vi.fn((event: string, handler: () => void) => {
      if (listeners[event]) {
        listeners[event] = listeners[event].filter((h) => h !== handler)
      }
      return powerMonitor
    }),
    trigger: (event: string) => {
      if (listeners[event]) {
        const handlers = [...listeners[event]]
        handlers.forEach((fn) => fn())
      }
    },
    setIdleTime: (t: number) => {
      idleTime = t
    },
    setIdleState: (s: string) => {
      idleState = s
    },
    reset: () => {
      listeners = {}
      idleTime = 0
      idleState = 'active'
      powerMonitor.getSystemIdleTime.mockClear()
      powerMonitor.getSystemIdleState.mockClear()
      powerMonitor.on.mockClear()
      powerMonitor.removeListener.mockClear()
    }
  }

  const shell = {
    openExternal: vi.fn(async () => {})
  }

  const dialog = {
    showSaveDialog: vi.fn(),
    showOpenDialog: vi.fn(),
    showMessageBox: vi.fn()
  }

  class NotificationClass {
    title: string
    body: string
    show = vi.fn()
    on = vi.fn()
    constructor(options: { title: string; body: string }) {
      this.title = options.title
      this.body = options.body
    }
  }

  return {
    mockPowerMonitor: powerMonitor,
    mockShell: shell,
    mockDialog: dialog,
    MockNotification: NotificationClass
  }
})

vi.mock('electron', () => {
  return {
    app: {
      getPath: vi.fn((name: string) => join(tmpdir(), 'resumecue-test-userdata', name)),
      isPackaged: false,
      getVersion: () => '1.0.0',
      getName: () => 'ResumeCue'
    },
    powerMonitor: mockPowerMonitor,
    shell: mockShell,
    dialog: mockDialog,
    Notification: MockNotification
  }
})

describe('Milestone 5: Context Recovery, Interruption Detection & Production Features', () => {
  let tempDbPath: string
  let db: Database.Database
  let interruptionRepo: InterruptionRepository
  let preferencesRepo: PreferencesRepository
  let activityRepo: ActivityRepository
  let checkpointRepo: CheckpointRepository
  let monitoringService: MonitoringService

  beforeEach(() => {
    mockPowerMonitor.reset()
    mockShell.openExternal.mockClear()
    mockDialog.showSaveDialog.mockReset()
    mockDialog.showOpenDialog.mockReset()

    const tempDir = join(tmpdir(), 'resumecue-m5-test')
    mkdirSync(tempDir, { recursive: true })
    tempDbPath = join(tempDir, `test-m5-${randomUUID()}.db`)

    db = new Database(tempDbPath)
    runMigrations(db, tempDbPath)
    interruptionRepo = new InterruptionRepository(db)
    preferencesRepo = new PreferencesRepository(db)
    activityRepo = new ActivityRepository(db)
    checkpointRepo = new CheckpointRepository(db)
    monitoringService = new MonitoringService()
  })

  afterEach(() => {
    if (db && db.open) {
      db.close()
    }
    if (existsSync(tempDbPath)) {
      try {
        unlinkSync(tempDbPath)
      } catch {
        // Windows file lock ignore
      }
    }
  })

  describe('1. Database Migration 4 & Schema', () => {
    it('applies Migration 4 and creates interruption_periods and user_preferences tables', () => {
      const versionRow = db.prepare('PRAGMA user_version').get() as { user_version: number }
      expect(versionRow.user_version).toBeGreaterThanOrEqual(4)

      const interruptionTable = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='interruption_periods'"
        )
        .get()
      expect(interruptionTable).toBeDefined()

      const preferencesTable = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='user_preferences'")
        .get()
      expect(preferencesTable).toBeDefined()

      // Verify columns in activity_sessions
      const sessionCols = db.prepare('PRAGMA table_info(activity_sessions)').all() as Array<{
        name: string
      }>
      const colNames = sessionCols.map((c) => c.name)
      expect(colNames).toContain('last_seen_at')
      expect(colNames).toContain('ended_reason')
    })

    it('recovers orphaned sessions from ungraceful shutdown', () => {
      const now = new Date().toISOString()
      const past = new Date(Date.now() - 60000).toISOString()

      // Insert an unclosed session with last_seen_at and created_at
      db.prepare(
        `
        INSERT INTO activity_sessions (
          id, source_type, application_name, process_name, started_at, last_seen_at, ended_at, created_at
        ) VALUES (
          'orphaned-session-1', 'desktop', 'Notepad', 'notepad.exe', ?, ?, NULL, ?
        )
      `
      ).run(past, now, past)

      const recoveredCount = activityRepo.recoverOrphanedSessions()
      expect(recoveredCount).toBeGreaterThanOrEqual(1)

      const recovered = activityRepo.findById('orphaned-session-1')
      expect(recovered?.endedAt).toBe(now)
      expect(recovered?.endedReason).toBe('crash_recovery')
    })
  })

  describe('2. User Preferences Repository', () => {
    it('sets and gets user preferences with typed defaults', () => {
      // Default when not found
      const defaultVal = preferencesRepo.getPreference('inactivityThresholdMs', '300000')
      expect(defaultVal).toBe('300000')

      // Set and retrieve
      preferencesRepo.setPreference('inactivityThresholdMs', '60000')
      const updated = preferencesRepo.getPreference('inactivityThresholdMs', '300000')
      expect(updated).toBe('60000')

      preferencesRepo.setPreference('notificationsEnabled', 'false')
      expect(preferencesRepo.getPreference('notificationsEnabled', 'true')).toBe('false')

      preferencesRepo.setPreference('closeToTray', 'false')
      expect(preferencesRepo.getPreference('closeToTray', 'true')).toBe('false')
    })
  })

  describe('3. Interruption Periods Repository', () => {
    it('creates, closes, and retrieves interruption periods with duration', () => {
      const period = interruptionRepo.createPeriod('idle')
      expect(period.id).toBeDefined()
      expect(period.reason).toBe('idle')
      expect(period.startedAt).toBeDefined()
      expect(period.endedAt).toBeNull()

      // Find open period
      const open = interruptionRepo.findOpenPeriod()
      expect(open).not.toBeNull()
      expect(open?.id).toBe(period.id)

      // Close period
      const endIso = new Date(Date.now() + 120000).toISOString()
      const closed = interruptionRepo.closePeriod(period.id, endIso)
      expect(closed).toBe(true)

      const latest = interruptionRepo.findLatest()
      expect(latest).not.toBeNull()
      expect(latest?.id).toBe(period.id)
      expect(latest?.endedAt).toBe(endIso)
      expect(latest?.durationMs).toBeGreaterThan(0)
    })
  })

  describe('4. InactivityService State Machine & Privacy Gate', () => {
    it('stays in monitoring-off when monitoring is disabled (Zero Collection)', () => {
      const inactivityService = new InactivityService(monitoringService)
      expect(inactivityService.getPresenceState()).toBe('monitoring-off')

      // Tick should not change presence when monitoring is OFF
      inactivityService.checkInactivity()
      expect(inactivityService.getPresenceState()).toBe('monitoring-off')
    })

    it('transitions to active when monitoring is turned ON', () => {
      const inactivityService = new InactivityService(monitoringService)
      monitoringService.startMonitoring()
      inactivityService.start()

      expect(inactivityService.getPresenceState()).toBe('active')
      inactivityService.stop()
    })

    it('handles screen lock and unlock events correctly', () => {
      const inactivityService = new InactivityService(monitoringService)
      monitoringService.startMonitoring()
      inactivityService.start()

      const presenceStates: string[] = []
      inactivityService.onPresenceChanged((p) => presenceStates.push(p))

      // Simulate lock-screen
      mockPowerMonitor.setIdleState('locked')
      mockPowerMonitor.trigger('lock-screen')

      expect(inactivityService.getPresenceState()).toBe('locked')

      // Simulate unlock-screen
      mockPowerMonitor.setIdleState('active')
      mockPowerMonitor.setIdleTime(0)
      mockPowerMonitor.trigger('unlock-screen')

      expect(inactivityService.getPresenceState()).toBe('active')
      expect(presenceStates).toContain('locked')
      expect(presenceStates).toContain('active')

      inactivityService.stop()
    })

    it('handles wake-while-locked without falsely triggering return', () => {
      const inactivityService = new InactivityService(monitoringService)
      monitoringService.startMonitoring()
      inactivityService.start()

      // Transition to locked
      mockPowerMonitor.setIdleState('locked')
      mockPowerMonitor.trigger('lock-screen')
      expect(inactivityService.getPresenceState()).toBe('locked')

      // Resume fires while screen is still locked (common on laptops opening lid)
      mockPowerMonitor.trigger('resume')
      // Presence MUST remain locked and NOT return to active until unlocked
      expect(inactivityService.getPresenceState()).toBe('locked')

      // Finally user unlocks
      mockPowerMonitor.setIdleState('active')
      mockPowerMonitor.setIdleTime(0)
      mockPowerMonitor.trigger('unlock-screen')
      expect(inactivityService.getPresenceState()).toBe('active')

      inactivityService.stop()
    })
  })

  describe('5. ContextRecoveryService (Zero AI, Deterministic Context Retrieval)', () => {
    it('assembles recovery context without any AI model or external API', () => {
      // 1. Create a checkpoint
      const cp = checkpointRepo.create('Working on database schema migration in migration.ts')

      // 2. Create desktop session
      const desktop = activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'VS Code',
        processName: 'Code.exe',
        processId: 4412,
        executablePath: 'C:\\Users\\Admin\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
        windowTitle: 'migrations.ts - ResumeCue',
        startedAt: new Date(Date.now() - 300000).toISOString()
      })
      activityRepo.closeSession(desktop.id, new Date().toISOString(), 'idle')

      // 3. Create browser session
      const browser = activityRepo.createSession({
        sourceType: 'browser',
        browserName: 'Google Chrome',
        tabTitle: 'SQLite Documentation - PRAGMA Statements',
        url: 'https://sqlite.org/pragma.html',
        startedAt: new Date(Date.now() - 300000).toISOString()
      })
      activityRepo.closeSession(browser.id, new Date().toISOString(), 'idle')

      // 4. Create interruption period
      const inter = interruptionRepo.createPeriod('idle')
      const end = new Date(Date.now() + 180000).toISOString()
      interruptionRepo.closePeriod(inter.id, end)

      const recoveryService = new ContextRecoveryService({
        monitoringService,
        activityRepo,
        checkpointRepo,
        interruptionRepo,
        preferencesRepo
      })

      const closedInter = interruptionRepo.findLatest()!
      const ctx = recoveryService.assembleRecoveryContext(closedInter)

      expect(ctx.checkpoint).not.toBeNull()
      expect(ctx.checkpoint?.content).toBe(cp.content)
      expect(ctx.lastDesktop?.applicationName).toBe('VS Code')
      expect(ctx.lastDesktop?.windowTitle).toBe('migrations.ts - ResumeCue')
      expect(ctx.lastBrowser?.tabTitle).toBe('SQLite Documentation - PRAGMA Statements')
      expect(ctx.lastBrowser?.url).toBe('https://sqlite.org/pragma.html')
      expect(ctx.formattedDuration).toContain('m')
    })

    it('safely opens valid external URLs and rejects dangerous protocols', async () => {
      mockShell.openExternal.mockClear()

      const recoveryService = new ContextRecoveryService({
        monitoringService,
        activityRepo,
        checkpointRepo,
        interruptionRepo,
        preferencesRepo
      })

      // Safe https URL
      const ok = await recoveryService.openSafeUrl('https://github.com/resumecue/resumecue')
      expect(ok).toBe(true)
      expect(mockShell.openExternal).toHaveBeenCalledWith('https://github.com/resumecue/resumecue')

      // Unsafe javascript: URL rejected
      const dangerousJs = await recoveryService.openSafeUrl('javascript:alert(1)')
      expect(dangerousJs).toBe(false)

      // Unsafe file: URL rejected
      const dangerousFile = await recoveryService.openSafeUrl('file:///C:/Windows/System32/cmd.exe')
      expect(dangerousFile).toBe(false)

      // Unsafe data: URL rejected
      const dangerousData = await recoveryService.openSafeUrl(
        'data:text/html,<script>alert(1)</script>'
      )
      expect(dangerousData).toBe(false)
    })
  })

  describe('6. BackupService Export & Import Integrity', () => {
    it('creates and verifies a .rcbackup archive', async () => {
      const backupService = new BackupService(db, tempDbPath)

      // Seed data
      checkpointRepo.create('Test checkpoint for backup archive')
      activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'TestApp',
        processName: 'test.exe',
        windowTitle: 'Test Window',
        startedAt: new Date().toISOString()
      })

      const tempDir = join(tmpdir(), 'resumecue-backup-test')
      mkdirSync(tempDir, { recursive: true })
      const backupFile = join(tempDir, `test-export-${randomUUID()}.rcbackup`)

      mockDialog.showSaveDialog.mockResolvedValueOnce({
        canceled: false,
        filePath: backupFile
      })

      const exportResult = await backupService.exportBackup()
      expect(exportResult.success).toBe(true)
      expect(exportResult.filePath).toBe(backupFile)
      expect(existsSync(backupFile)).toBe(true)

      // Clean up
      if (existsSync(backupFile)) {
        try {
          unlinkSync(backupFile)
        } catch {
          // ignore
        }
      }
    })

    it('rejects corrupt backup file without damaging current database', async () => {
      const backupService = new BackupService(db, tempDbPath)
      const tempDir = join(tmpdir(), 'resumecue-backup-corrupt-test')
      mkdirSync(tempDir, { recursive: true })
      const corruptFile = join(tempDir, `corrupt-${randomUUID()}.rcbackup`)

      writeFileSync(corruptFile, 'NOT_A_VALID_GZIP_OR_JSON_CONTENT')

      mockDialog.showOpenDialog.mockResolvedValueOnce({
        canceled: false,
        filePaths: [corruptFile]
      })

      const importResult = await backupService.importBackup()
      expect(importResult.success).toBe(false)
      expect(importResult.error).toBeDefined()

      // Database should still be completely valid and queryable
      const count = db.prepare('SELECT count(*) as cnt FROM checkpoints').get() as { cnt: number }
      expect(count.cnt).toBeGreaterThanOrEqual(0)

      if (existsSync(corruptFile)) {
        try {
          unlinkSync(corruptFile)
        } catch {
          // ignore
        }
      }
    })
  })

  describe('7. Windows Sleep vs Screen Lock Escalation & Interruption Reason Lifecycle', () => {
    it('1. Lock -> Suspend -> Resume -> Unlock escalates final reason to suspend', () => {
      const inactivityService = new InactivityService(monitoringService)
      const recoveryService = new ContextRecoveryService({
        monitoringService,
        inactivity: inactivityService,
        activityRepo,
        checkpointRepo,
        interruptionRepo,
        preferencesRepo
      })
      monitoringService.startMonitoring()
      inactivityService.start()

      // 1. Lock screen arrives first (Windows session lock)
      mockPowerMonitor.setIdleState('locked')
      mockPowerMonitor.trigger('lock-screen')
      expect(inactivityService.getPresenceState()).toBe('locked')
      expect(inactivityService.currentAwayReason).toBe('locked')
      const openAfterLock = interruptionRepo.findOpenPeriod()
      expect(openAfterLock).not.toBeNull()
      expect(openAfterLock?.reason).toBe('locked')

      // 2. Suspend arrives milliseconds later
      mockPowerMonitor.trigger('suspend')
      expect(inactivityService.getPresenceState()).toBe('suspended')
      expect(inactivityService.hasSuspended).toBe(true)
      expect(inactivityService.currentAwayReason).toBe('suspend')
      const openAfterSuspend = interruptionRepo.findOpenPeriod()
      expect(openAfterSuspend?.reason).toBe('suspend')

      // 3. Resume fires while screen is still locked at login prompt
      mockPowerMonitor.setIdleState('locked')
      mockPowerMonitor.trigger('resume')
      expect(inactivityService.getPresenceState()).toBe('locked')
      expect(inactivityService.hasSuspended).toBe(true)
      expect(recoveryService.getPendingRecoveryContext()).toBeNull()

      // 4. User unlocks screen
      mockPowerMonitor.setIdleState('active')
      mockPowerMonitor.setIdleTime(0)
      mockPowerMonitor.trigger('unlock-screen')
      expect(inactivityService.getPresenceState()).toBe('active')
      expect(inactivityService.hasSuspended).toBe(false)

      const recovery = recoveryService.getPendingRecoveryContext()
      expect(recovery).not.toBeNull()
      expect(recovery?.interruption.reason).toBe('suspend')

      const closed = interruptionRepo.findById(openAfterLock!.id)
      expect(closed?.endedAt).not.toBeNull()
      expect(closed?.reason).toBe('suspend')
      expect(closed?.endedReason).toBe('returned')

      inactivityService.destroy()
    })

    it('2. Idle -> Lock -> Suspend -> Resume -> Unlock escalates final reason to suspend', () => {
      const inactivityService = new InactivityService(monitoringService, 300)
      const recoveryService = new ContextRecoveryService({
        monitoringService,
        inactivity: inactivityService,
        activityRepo,
        checkpointRepo,
        interruptionRepo,
        preferencesRepo
      })
      monitoringService.startMonitoring()
      inactivityService.start()

      // 1. User idle > 300s
      mockPowerMonitor.setIdleTime(310)
      inactivityService.pollIdleState()
      expect(inactivityService.getPresenceState()).toBe('idle')
      expect(inactivityService.currentAwayReason).toBe('idle')
      expect(interruptionRepo.findOpenPeriod()?.reason).toBe('idle')

      // 2. Windows screen lock fires
      mockPowerMonitor.setIdleState('locked')
      mockPowerMonitor.trigger('lock-screen')
      expect(inactivityService.getPresenceState()).toBe('locked')
      expect(inactivityService.currentAwayReason).toBe('locked')
      expect(interruptionRepo.findOpenPeriod()?.reason).toBe('locked')

      // 3. Windows sleep / suspend fires
      mockPowerMonitor.trigger('suspend')
      expect(inactivityService.getPresenceState()).toBe('suspended')
      expect(inactivityService.currentAwayReason).toBe('suspend')
      expect(interruptionRepo.findOpenPeriod()?.reason).toBe('suspend')

      // 4. System wakes while locked
      mockPowerMonitor.setIdleState('locked')
      mockPowerMonitor.trigger('resume')
      expect(inactivityService.getPresenceState()).toBe('locked')
      expect(recoveryService.getPendingRecoveryContext()).toBeNull()

      // 5. User unlocks
      mockPowerMonitor.setIdleState('active')
      mockPowerMonitor.setIdleTime(0)
      mockPowerMonitor.trigger('unlock-screen')
      expect(inactivityService.getPresenceState()).toBe('active')

      const recovery = recoveryService.getPendingRecoveryContext()
      expect(recovery?.interruption.reason).toBe('suspend')
      expect(interruptionRepo.findLatest()?.reason).toBe('suspend')

      inactivityService.destroy()
    })

    it('3. Lock -> Unlock without Sleep preserves locked reason', () => {
      const inactivityService = new InactivityService(monitoringService)
      const recoveryService = new ContextRecoveryService({
        monitoringService,
        inactivity: inactivityService,
        activityRepo,
        checkpointRepo,
        interruptionRepo,
        preferencesRepo
      })
      monitoringService.startMonitoring()
      inactivityService.start()

      // Lock only
      mockPowerMonitor.setIdleState('locked')
      mockPowerMonitor.trigger('lock-screen')
      expect(inactivityService.getPresenceState()).toBe('locked')
      expect(inactivityService.hasSuspended).toBe(false)
      expect(interruptionRepo.findOpenPeriod()?.reason).toBe('locked')

      // Unlock
      mockPowerMonitor.setIdleState('active')
      mockPowerMonitor.setIdleTime(0)
      mockPowerMonitor.trigger('unlock-screen')
      expect(inactivityService.getPresenceState()).toBe('active')

      const recovery = recoveryService.getPendingRecoveryContext()
      expect(recovery?.interruption.reason).toBe('locked')
      expect(interruptionRepo.findLatest()?.reason).toBe('locked')

      inactivityService.destroy()
    })

    it('4. Direct Suspend -> Resume without password correctly closes the interruption', () => {
      const inactivityService = new InactivityService(monitoringService)
      const recoveryService = new ContextRecoveryService({
        monitoringService,
        inactivity: inactivityService,
        activityRepo,
        checkpointRepo,
        interruptionRepo,
        preferencesRepo
      })
      monitoringService.startMonitoring()
      inactivityService.start()

      // Direct suspend from active (e.g. no password required on wake)
      mockPowerMonitor.trigger('suspend')
      expect(inactivityService.getPresenceState()).toBe('suspended')
      expect(inactivityService.hasSuspended).toBe(true)
      const open = interruptionRepo.findOpenPeriod()
      expect(open?.reason).toBe('suspend')

      // Resume with screen active (not locked)
      mockPowerMonitor.setIdleState('active')
      mockPowerMonitor.setIdleTime(0)
      mockPowerMonitor.trigger('resume')

      // Should immediately return and close interruption without needing unlock-screen
      expect(inactivityService.getPresenceState()).toBe('active')
      expect(inactivityService.hasSuspended).toBe(false)

      const recovery = recoveryService.getPendingRecoveryContext()
      expect(recovery).not.toBeNull()
      expect(recovery?.interruption.reason).toBe('suspend')
      expect(interruptionRepo.findById(open!.id)?.endedAt).not.toBeNull()

      inactivityService.destroy()
    })

    it('5. Repeated suspend and resume events are idempotent without duplicate interruptions', () => {
      const inactivityService = new InactivityService(monitoringService)
      const recoveryService = new ContextRecoveryService({
        monitoringService,
        inactivity: inactivityService,
        activityRepo,
        checkpointRepo,
        interruptionRepo,
        preferencesRepo
      })
      monitoringService.startMonitoring()
      inactivityService.start()

      mockPowerMonitor.setIdleState('locked')
      mockPowerMonitor.trigger('lock-screen')

      // Repeated suspend calls
      mockPowerMonitor.trigger('suspend')
      mockPowerMonitor.trigger('suspend')
      mockPowerMonitor.trigger('suspend')

      // Only 1 open interruption in DB
      expect(interruptionRepo.findAll(10).length).toBe(1)
      expect(interruptionRepo.findOpenPeriod()?.reason).toBe('suspend')

      // Repeated resume calls while locked
      mockPowerMonitor.trigger('resume')
      mockPowerMonitor.trigger('resume')
      expect(inactivityService.getPresenceState()).toBe('locked')
      expect(recoveryService.getPendingRecoveryContext()).toBeNull()

      // Unlock
      mockPowerMonitor.setIdleState('active')
      mockPowerMonitor.setIdleTime(0)
      mockPowerMonitor.trigger('unlock-screen')
      mockPowerMonitor.trigger('unlock-screen') // Duplicate unlock

      expect(inactivityService.getPresenceState()).toBe('active')
      expect(interruptionRepo.findAll(10).length).toBe(1)

      inactivityService.destroy()
    })

    it('6. updateReason on a closed interruption returns false and does not mutate history', () => {
      // Create and close an interruption
      const period = interruptionRepo.createPeriod({
        reason: 'locked',
        startedAt: new Date(Date.now() - 60000).toISOString()
      })
      const closed = interruptionRepo.closePeriod(
        period.id,
        new Date().toISOString(),
        60000,
        'returned'
      )
      expect(closed).toBe(true)

      // Attempting to update a closed record must fail and return false
      const updated = interruptionRepo.updateReason(period.id, 'suspend')
      expect(updated).toBe(false)

      // Verified record remains locked
      const reRead = interruptionRepo.findById(period.id)!
      expect(reRead.reason).toBe('locked')
    })

    it('7. Sleep escalation updates existing open idle interruption without closing it prematurely', () => {
      const inactivityService = new InactivityService(monitoringService, 300)
      new ContextRecoveryService({
        monitoringService,
        inactivity: inactivityService,
        activityRepo,
        checkpointRepo,
        interruptionRepo,
        preferencesRepo
      })
      monitoringService.startMonitoring()
      inactivityService.start()

      // Trigger idle
      mockPowerMonitor.setIdleTime(305)
      inactivityService.pollIdleState()
      const openIdle = interruptionRepo.findOpenPeriod()!
      expect(openIdle.reason).toBe('idle')
      expect(openIdle.endedAt).toBeNull()

      // Suspend while idle
      mockPowerMonitor.trigger('suspend')
      const openSuspended = interruptionRepo.findOpenPeriod()!
      expect(openSuspended.id).toBe(openIdle.id)
      expect(openSuspended.reason).toBe('suspend')
      expect(openSuspended.endedAt).toBeNull() // Still open!

      inactivityService.destroy()
    })

    it('8. Existing idle detection and return recovery remains fully functional', () => {
      const inactivityService = new InactivityService(monitoringService, 300)
      const recoveryService = new ContextRecoveryService({
        monitoringService,
        inactivity: inactivityService,
        activityRepo,
        checkpointRepo,
        interruptionRepo,
        preferencesRepo
      })
      monitoringService.startMonitoring()
      inactivityService.start()

      // Idle threshold exceeded
      mockPowerMonitor.setIdleTime(350)
      inactivityService.pollIdleState()
      expect(inactivityService.getPresenceState()).toBe('idle')

      // User interacts (idle time drops to 0)
      mockPowerMonitor.setIdleTime(0)
      inactivityService.pollIdleState()
      expect(inactivityService.getPresenceState()).toBe('active')

      const recovery = recoveryService.getPendingRecoveryContext()
      expect(recovery).not.toBeNull()
      expect(recovery?.interruption.reason).toBe('idle')
      expect(interruptionRepo.findLatest()?.reason).toBe('idle')

      inactivityService.destroy()
    })
  })
})
