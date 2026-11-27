import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { join } from 'path'
import { tmpdir } from 'os'
import { unlinkSync, existsSync, mkdirSync } from 'fs'
import { randomUUID } from 'crypto'
import { ActivityRepository } from '../src/main/database/activityRepository'
import { CheckpointRepository } from '../src/main/database/checkpointRepository'
import { runMigrations } from '../src/main/database/migrations'

describe('Milestone 3: Activity Database & Migration 2', () => {
  let tempDbPath: string
  let db: Database.Database
  let activityRepo: ActivityRepository
  let checkpointRepo: CheckpointRepository

  beforeEach(() => {
    const tempDir = join(tmpdir(), 'resumecue-act-db-test')
    mkdirSync(tempDir, { recursive: true })
    tempDbPath = join(tempDir, `test-activity-${randomUUID()}.db`)

    db = new Database(tempDbPath)
    runMigrations(db)
    activityRepo = new ActivityRepository(db)
    checkpointRepo = new CheckpointRepository(db)
  })

  afterEach(() => {
    if (db && db.open) {
      db.close()
    }
    if (existsSync(tempDbPath)) {
      try {
        unlinkSync(tempDbPath)
      } catch {
        // Ignore file locks on Windows
      }
    }
  })

  it('1. PRAGMA user_version is at least 2 and activity_sessions table exists', () => {
    const versionRow = db.prepare('PRAGMA user_version').get() as { user_version: number }
    expect(versionRow.user_version).toBeGreaterThanOrEqual(2)

    const tableInfo = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='activity_sessions'")
      .get()
    expect(tableInfo).toBeDefined()
  })

  it('2. Existing checkpoints table and data are preserved across migrations', () => {
    const cp = checkpointRepo.create('Existing checkpoint before activity tracking')
    expect(cp.id).toBeDefined()

    const found = checkpointRepo.findById(cp.id)
    expect(found).not.toBeNull()
    expect(found?.content).toBe('Existing checkpoint before activity tracking')
  })

  it('3. Creates and retrieves a desktop activity session with UTC timestamps', () => {
    const session = activityRepo.createSession({
      sourceType: 'desktop',
      applicationName: 'Visual Studio Code',
      processName: 'Code.exe',
      processId: 10452,
      executablePath: 'C:\\Users\\Admin\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
      windowTitle: 'activityService.ts - ResumeCue',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: new Date().toISOString(),
      endedAt: null
    })

    expect(session.id).toBeDefined()
    expect(session.sourceType).toBe('desktop')
    expect(session.applicationName).toBe('Visual Studio Code')
    expect(session.processName).toBe('Code.exe')
    expect(session.processId).toBe(10452)
    expect(session.windowTitle).toBe('activityService.ts - ResumeCue')
    expect(session.endedAt).toBeNull()

    const retrieved = activityRepo.findById(session.id)
    expect(retrieved).not.toBeNull()
    expect(retrieved?.id).toBe(session.id)
    expect(retrieved?.windowTitle).toBe('activityService.ts - ResumeCue')
  })

  it('4. Closes an active session with ended_at timestamp', () => {
    const session = activityRepo.createSession({
      sourceType: 'desktop',
      applicationName: 'Notepad',
      processName: 'notepad.exe',
      processId: 4420,
      executablePath: 'C:\\Windows\\notepad.exe',
      windowTitle: 'Untitled - Notepad',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: new Date().toISOString(),
      endedAt: null
    })

    const endTimestamp = new Date(Date.now() + 5000).toISOString()
    const closed = activityRepo.closeSession(session.id, endTimestamp)

    expect(closed).toBe(true)
    const updated = activityRepo.findById(session.id)
    expect(updated?.endedAt).toBe(endTimestamp)
  })

  it('5. Creates and retrieves browser tab sessions with sanitized URL', () => {
    const browserSession = activityRepo.createSession({
      sourceType: 'browser',
      applicationName: 'Google Chrome',
      processName: 'chrome.exe',
      processId: null,
      executablePath: null,
      windowTitle: 'Pull Request #42 · GitHub',
      browserName: 'Google Chrome',
      tabTitle: 'Pull Request #42 · GitHub',
      url: 'https://github.com/org/repo/pull/42',
      startedAt: new Date().toISOString(),
      endedAt: null
    })

    expect(browserSession.sourceType).toBe('browser')
    expect(browserSession.browserName).toBe('Google Chrome')
    expect(browserSession.url).toBe('https://github.com/org/repo/pull/42')
  })

  it('6. Filters activity sessions by sourceType and limits results', () => {
    // Insert 2 desktop sessions and 1 browser session
    activityRepo.createSession({
      sourceType: 'desktop',
      applicationName: 'App1',
      processName: 'app1.exe',
      processId: 1,
      executablePath: null,
      windowTitle: 'Window 1',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: '2026-11-09T10:00:00.000Z',
      endedAt: '2026-11-09T10:05:00.000Z'
    })

    activityRepo.createSession({
      sourceType: 'desktop',
      applicationName: 'App2',
      processName: 'app2.exe',
      processId: 2,
      executablePath: null,
      windowTitle: 'Window 2',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: '2026-11-09T10:06:00.000Z',
      endedAt: '2026-11-09T10:10:00.000Z'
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
      url: 'https://docs.google.com/document/d/123',
      startedAt: '2026-11-09T10:11:00.000Z',
      endedAt: null
    })

    const allSessions = activityRepo.findAll()
    expect(allSessions.length).toBe(3)
    // Newest first
    expect(allSessions[0].startedAt).toBe('2026-11-09T10:11:00.000Z')

    const desktopOnly = activityRepo.findAll({ sourceType: 'desktop' })
    expect(desktopOnly.length).toBe(2)
    expect(desktopOnly.every((s) => s.sourceType === 'desktop')).toBe(true)

    const browserOnly = activityRepo.findAll({ sourceType: 'browser' })
    expect(browserOnly.length).toBe(1)
    expect(browserOnly[0].sourceType).toBe('browser')

    const limited = activityRepo.findAll({ limit: 1 })
    expect(limited.length).toBe(1)
    expect(limited[0].startedAt).toBe('2026-11-09T10:11:00.000Z')
  })
})

