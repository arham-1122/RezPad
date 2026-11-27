import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { join } from 'path'
import { tmpdir } from 'os'
import { unlinkSync, existsSync, mkdirSync } from 'fs'
import { randomUUID } from 'crypto'
import { ActivityRepository } from '../src/main/database/activityRepository'
import { runMigrations } from '../src/main/database/migrations'
import { ActivityService } from '../src/main/services/activityService'
import { MonitoringService } from '../src/main/services/monitoringService'
import { WindowsTrackerService } from '../src/main/services/windowsTrackerService'
import { MockActiveWindowProvider } from '../src/main/services/activeWindowProvider'

describe('Milestone 3: Windows Foreground Activity Tracker', () => {
  let tempDbPath: string
  let db: Database.Database
  let repository: ActivityRepository
  let monitoring: MonitoringService
  let activityService: ActivityService
  let mockProvider: MockActiveWindowProvider
  let tracker: WindowsTrackerService

  beforeEach(() => {
    const tempDir = join(tmpdir(), 'resumecue-tracker-test')
    mkdirSync(tempDir, { recursive: true })
    tempDbPath = join(tempDir, `test-tracker-${randomUUID()}.db`)

    db = new Database(tempDbPath)
    runMigrations(db)
    repository = new ActivityRepository(db)
    monitoring = new MonitoringService()
    activityService = new ActivityService(repository, monitoring)
    mockProvider = new MockActiveWindowProvider()
    tracker = new WindowsTrackerService(mockProvider, activityService, monitoring, 100)
  })

  afterEach(() => {
    tracker.destroy()
    activityService.destroy()
    if (db && db.open) {
      db.close()
    }
    if (existsSync(tempDbPath)) {
      try {
        unlinkSync(tempDbPath)
      } catch {
        // Ignore file cleanup locks on Windows
      }
    }
  })

  it('1. Tracker refuses to start when master monitoring is OFF', () => {
    expect(monitoring.isMonitoringActive()).toBe(false)
    tracker.startTracking()

    expect(tracker.isRunning).toBe(false)
    expect(activityService.currentDesktopSession).toBeNull()
  })

  it('2. Tracker starts when monitoring is enabled and records active window', async () => {
    mockProvider.setWindow({
      applicationName: 'Visual Studio Code',
      processName: 'Code.exe',
      processId: 10452,
      executablePath: 'C:\\Program Files\\VSCode\\Code.exe',
      windowTitle: 'windowsTrackerService.ts - ResumeCue'
    })

    monitoring.startMonitoring()
    // startMonitoring triggers tracker.startTracking() via subscription
    expect(tracker.isRunning).toBe(true)

    // Poll active window
    await tracker.pollActiveWindow()

    const current = activityService.currentDesktopSession
    expect(current).not.toBeNull()
    expect(current?.applicationName).toBe('Visual Studio Code')
    expect(current?.windowTitle).toBe('windowsTrackerService.ts - ResumeCue')
    expect(current?.processId).toBe(10452)

    const all = await activityService.getActivitySessions()
    expect(all.length).toBe(1)
  })

  it('3. Detecting context change finalizes previous session and starts new session', async () => {
    mockProvider.setWindow({
      applicationName: 'Visual Studio Code',
      processName: 'Code.exe',
      processId: 10452,
      executablePath: 'C:\\Program Files\\VSCode\\Code.exe',
      windowTitle: 'first.ts'
    })

    monitoring.startMonitoring()
    await tracker.pollActiveWindow()

    const firstSessionId = activityService.currentDesktopSession?.id
    expect(firstSessionId).toBeDefined()

    // Switch context to Windows Terminal
    mockProvider.setWindow({
      applicationName: 'Windows Terminal',
      processName: 'WindowsTerminal.exe',
      processId: 8812,
      executablePath: 'C:\\Windows\\System32\\wt.exe',
      windowTitle: 'PowerShell'
    })

    await tracker.pollActiveWindow()

    const secondSession = activityService.currentDesktopSession
    expect(secondSession?.id).not.toBe(firstSessionId)
    expect(secondSession?.applicationName).toBe('Windows Terminal')

    // Verify first session was closed in database
    const savedFirst = repository.findById(firstSessionId!)
    expect(savedFirst?.endedAt).not.toBeNull()

    const all = await activityService.getActivitySessions()
    expect(all.length).toBe(2)
  })

  it('4. Repeated polling on unchanged context does not create duplicate sessions', async () => {
    mockProvider.setWindow({
      applicationName: 'Slack',
      processName: 'slack.exe',
      processId: 3340,
      executablePath: null,
      windowTitle: '#general - Workspace'
    })

    monitoring.startMonitoring()
    await tracker.pollActiveWindow()
    await tracker.pollActiveWindow()
    await tracker.pollActiveWindow()

    const all = await activityService.getActivitySessions()
    expect(all.length).toBe(1)
    expect(all[0].applicationName).toBe('Slack')
  })

  it('5. Handles unavailable window info (null) gracefully without errors', async () => {
    mockProvider.setWindow(null)

    monitoring.startMonitoring()
    await expect(tracker.pollActiveWindow()).resolves.not.toThrow()
    expect(activityService.currentDesktopSession).toBeNull()
  })

  it('6. Switching monitoring OFF immediately stops tracker and finalizes active desktop session', async () => {
    mockProvider.setWindow({
      applicationName: 'Figma',
      processName: 'figma.exe',
      processId: 6720,
      executablePath: null,
      windowTitle: 'Design System'
    })

    monitoring.startMonitoring()
    await tracker.pollActiveWindow()

    const activeId = activityService.currentDesktopSession?.id
    expect(activeId).toBeDefined()

    // Switch monitoring OFF
    monitoring.stopMonitoring()

    expect(tracker.isRunning).toBe(false)
    expect(activityService.currentDesktopSession).toBeNull()

    // Verify session in SQLite is closed with an endedAt timestamp
    const finalized = repository.findById(activeId!)
    expect(finalized?.endedAt).not.toBeNull()
  })
})

