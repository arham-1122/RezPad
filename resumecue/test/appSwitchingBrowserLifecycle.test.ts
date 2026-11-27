import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import { join } from 'path'
import { tmpdir } from 'os'
import { unlinkSync, existsSync, mkdirSync } from 'fs'
import { randomUUID } from 'crypto'
import { ActivityRepository } from '../src/main/database/activityRepository'
import { runMigrations } from '../src/main/database/migrations'
import {
  ActivityService,
  isChromeProcess,
  MAX_FUTURE_CLOCK_SKEW_MS
} from '../src/main/services/activityService'
import { MonitoringService } from '../src/main/services/monitoringService'
import { InactivityService } from '../src/main/services/inactivityService'
import { WindowsTrackerService } from '../src/main/services/windowsTrackerService'
import {
  ActiveWindowInfo,
  IActiveWindowProvider,
  MockActiveWindowProvider
} from '../src/main/services/activeWindowProvider'
import { SessionReconstructionService } from '../src/main/services/sessionReconstructionService'

describe('Reflow M10: Application Switching & Browser Lifecycle Verification', () => {
  let tempDbPath: string
  let db: Database.Database
  let repository: ActivityRepository
  let monitoring: MonitoringService
  let activityService: ActivityService
  let mockProvider: MockActiveWindowProvider
  let tracker: WindowsTrackerService
  let reconstructionService: SessionReconstructionService

  beforeEach(() => {
    const tempDir = join(tmpdir(), 'resumecue-m10-lifecycle-test')
    mkdirSync(tempDir, { recursive: true })
    tempDbPath = join(tempDir, `test-m10-${randomUUID()}.db`)

    db = new Database(tempDbPath)
    runMigrations(db)
    repository = new ActivityRepository(db)
    monitoring = new MonitoringService()
    activityService = new ActivityService(repository, monitoring)
    mockProvider = new MockActiveWindowProvider()
    tracker = new WindowsTrackerService(mockProvider, activityService, monitoring, 100)
    reconstructionService = new SessionReconstructionService()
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

  it('1. Chrome -> Windows Terminal finalizes the active browser session', async () => {
    monitoring.startMonitoring()
    activityService.setExtensionConnected(true)

    const t0 = '2026-11-22T10:00:00.000Z'
    // 1. User starts in Chrome
    mockProvider.setWindow({
      applicationName: 'Google Chrome',
      processName: 'chrome.exe',
      processId: 4120,
      executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      windowTitle: 'Google Search - Google Chrome'
    })
    activityService.recordDesktopActivity({
      applicationName: 'Google Chrome',
      processName: 'chrome.exe',
      processId: 4120,
      executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      windowTitle: 'Google Search - Google Chrome',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t0
    })

    const browserSession = activityService.recordBrowserActivity({
      browserName: 'Google Chrome',
      tabTitle: 'Google Search',
      url: 'https://www.google.com',
      timestamp: t0
    })

    expect(activityService.currentDesktopSession).not.toBeNull()
    expect(activityService.currentBrowserSession).not.toBeNull()
    expect(activityService.currentBrowserSession?.id).toBe(browserSession.id)
    expect(activityService.isChromeForeground()).toBe(true)

    // 2. User switches to Windows Terminal
    const t1 = '2026-11-22T10:05:00.000Z'
    activityService.recordDesktopActivity({
      applicationName: 'Windows Terminal',
      processName: 'WindowsTerminal.exe',
      processId: 8812,
      executablePath: 'C:\\Windows\\System32\\wt.exe',
      windowTitle: 'PowerShell',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t1
    })

    // Active browser session in memory MUST be cleared
    expect(activityService.currentBrowserSession).toBeNull()
    expect(activityService.isChromeForeground()).toBe(false)

    // Browser session in SQLite MUST be finalized
    const closed = repository.findById(browserSession.id)
    expect(closed).not.toBeNull()
    expect(closed?.endedAt).not.toBeNull()
    expect(closed?.endedAt).toBe(t1)
  })

  it('2. Browser ended_at matches the exact foreground transition timestamp', async () => {
    monitoring.startMonitoring()
    activityService.setExtensionConnected(true)

    const t0 = '2026-11-22T14:00:00.000Z'
    activityService.recordDesktopActivity({
      applicationName: 'Google Chrome',
      processName: 'chrome.exe',
      processId: 5500,
      executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      windowTitle: 'GitHub - Google Chrome',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t0
    })

    const browserSession = activityService.recordBrowserActivity({
      browserName: 'Google Chrome',
      tabTitle: 'ResumeCue Repository',
      url: 'https://github.com/resumecue/resumecue',
      timestamp: t0
    })

    const exactTransitionTime = '2026-11-22T14:12:34.567Z'
    activityService.recordDesktopActivity({
      applicationName: 'Visual Studio Code',
      processName: 'Code.exe',
      processId: 1024,
      executablePath: 'C:\\Program Files\\VSCode\\Code.exe',
      windowTitle: 'activityService.ts - ResumeCue',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: exactTransitionTime
    })

    const record = repository.findById(browserSession.id)
    expect(record).not.toBeNull()
    expect(record?.endedAt).toBe(exactTransitionTime)
    expect(record?.lastSeenAt).toBe(exactTransitionTime)
    expect(record?.endedReason).toBe('defocused')
  })

  it('3. Browser last_seen_at does not advance while another application is foreground', async () => {
    monitoring.startMonitoring()
    activityService.setExtensionConnected(true)

    const t0 = '2026-11-22T09:00:00.000Z'
    activityService.recordDesktopActivity({
      applicationName: 'Google Chrome',
      processName: 'chrome.exe',
      processId: 4000,
      executablePath: 'C:\\chrome.exe',
      windowTitle: 'Docs',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t0
    })
    const browser = activityService.recordBrowserActivity({
      browserName: 'Google Chrome',
      tabTitle: 'Documentation',
      url: 'https://docs.google.com',
      timestamp: t0
    })

    const t1 = '2026-11-22T09:10:00.000Z'
    // Switch to Windows Terminal
    activityService.recordDesktopActivity({
      applicationName: 'Windows Terminal',
      processName: 'WindowsTerminal.exe',
      processId: 9000,
      executablePath: 'C:\\wt.exe',
      windowTitle: 'Terminal',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t1
    })

    // Confirm browser is closed at t1
    const atT1 = repository.findById(browser.id)
    expect(atT1?.lastSeenAt).toBe(t1)
    expect(atT1?.endedAt).toBe(t1)

    // Now desktop polling ticks every second for another 5 minutes in Windows Terminal
    const t2 = '2026-11-22T09:15:00.000Z'
    activityService.updateLastSeen(t2, false)

    // Terminal desktop session should advance to t2
    expect(activityService.currentDesktopSession?.lastSeenAt).toBe(t2)

    // Browser session in SQLite MUST NOT advance
    const atT2 = repository.findById(browser.id)
    expect(atT2?.lastSeenAt).toBe(t1)
    expect(atT2?.endedAt).toBe(t1)
  })

  it('4. Chrome -> Chrome window switching does not prematurely finalize browser activity', async () => {
    monitoring.startMonitoring()
    activityService.setExtensionConnected(true)

    const t0 = '2026-11-22T11:00:00.000Z'
    activityService.recordDesktopActivity({
      applicationName: 'Google Chrome',
      processName: 'chrome.exe',
      processId: 3001,
      executablePath: 'C:\\chrome.exe',
      windowTitle: 'Window 1 - Google Chrome',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t0
    })
    const browser = activityService.recordBrowserActivity({
      browserName: 'Google Chrome',
      tabTitle: 'Window 1 Tab',
      url: 'https://app.local/dash',
      timestamp: t0
    })

    // User switches to Chrome Window 2
    const t1 = '2026-11-22T11:03:00.000Z'
    activityService.recordDesktopActivity({
      applicationName: 'Google Chrome',
      processName: 'chrome.exe',
      processId: 3002,
      executablePath: 'C:\\chrome.exe',
      windowTitle: 'Window 2 - Google Chrome',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t1
    })

    // Browser session MUST still be open and referenced
    expect(activityService.currentBrowserSession).not.toBeNull()
    expect(activityService.currentBrowserSession?.id).toBe(browser.id)
    expect(activityService.isChromeForeground()).toBe(true)

    const dbRecord = repository.findById(browser.id)
    expect(dbRecord?.endedAt).toBeNull()
  })

  it('5. Returning to Chrome correctly records the new active tab context', async () => {
    monitoring.startMonitoring()
    tracker.stopTracking()
    activityService.setExtensionConnected(true)

    const t0 = '2026-11-22T12:00:00.000Z'
    activityService.recordDesktopActivity({
      applicationName: 'Google Chrome',
      processName: 'chrome.exe',
      processId: 4000,
      executablePath: 'C:\\chrome.exe',
      windowTitle: 'First Visit',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t0
    })
    const firstTab = activityService.recordBrowserActivity({
      browserName: 'Google Chrome',
      tabTitle: 'Tab One',
      url: 'https://example.com/one',
      timestamp: t0
    })

    // Switch to Terminal at t1
    const t1 = '2026-11-22T12:05:00.000Z'
    activityService.recordDesktopActivity({
      applicationName: 'Windows Terminal',
      processName: 'WindowsTerminal.exe',
      processId: 9000,
      executablePath: 'C:\\wt.exe',
      windowTitle: 'PowerShell',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t1
    })
    expect(activityService.currentBrowserSession).toBeNull()

    // Switch back to Chrome at t2
    const t2 = '2026-11-22T12:10:00.000Z'
    activityService.recordDesktopActivity({
      applicationName: 'Google Chrome',
      processName: 'chrome.exe',
      processId: 4000,
      executablePath: 'C:\\chrome.exe',
      windowTitle: 'Second Visit',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t2
    })
    expect(activityService.isChromeForeground()).toBe(true)

    // Chrome companion reports tab at t2
    const secondTab = activityService.recordBrowserActivity({
      browserName: 'Google Chrome',
      tabTitle: 'Tab Two',
      url: 'https://example.com/two',
      timestamp: t2
    })

    expect(activityService.currentBrowserSession?.id).toBe(secondTab.id)
    expect(secondTab.id).not.toBe(firstTab.id)

    const allBrowserSessions = (await activityService.getActivitySessions()).filter(
      (s) => s.sourceType === 'browser'
    )
    expect(allBrowserSessions.length).toBe(2)

    const savedFirst = repository.findById(firstTab.id)
    const savedSecond = repository.findById(secondTab.id)
    expect(savedFirst?.endedAt).toBe(t1)
    expect(savedSecond?.endedAt).toBeNull()
  })

  it('6. Repeated defocus signals do not cause duplicate finalization or errors', async () => {
    monitoring.startMonitoring()
    activityService.setExtensionConnected(true)

    const t0 = '2026-11-22T13:00:00.000Z'
    activityService.recordDesktopActivity({
      applicationName: 'Google Chrome',
      processName: 'chrome.exe',
      processId: 4000,
      executablePath: 'C:\\chrome.exe',
      windowTitle: 'Chrome Window',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t0
    })
    const tab = activityService.recordBrowserActivity({
      browserName: 'Google Chrome',
      tabTitle: 'Chrome Tab',
      url: 'https://google.com',
      timestamp: t0
    })

    const t1 = '2026-11-22T13:05:00.000Z'
    // First defocus: transition to Windows Terminal
    activityService.recordDesktopActivity({
      applicationName: 'Windows Terminal',
      processName: 'WindowsTerminal.exe',
      processId: 9000,
      executablePath: 'C:\\wt.exe',
      windowTitle: 'Terminal 1',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t1
    })

    expect(activityService.currentBrowserSession).toBeNull()
    const record1 = repository.findById(tab.id)
    expect(record1?.endedAt).toBe(t1)

    // Second non-Chrome transition: switch to VS Code at t2
    const t2 = '2026-11-22T13:10:00.000Z'
    expect(() => {
      activityService.recordDesktopActivity({
        applicationName: 'Visual Studio Code',
        processName: 'Code.exe',
        processId: 10452,
        executablePath: 'C:\\Code.exe',
        windowTitle: 'editor.ts',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: t2
      })
    }).not.toThrow()

    // Third manual call to finalizeBrowserSession
    expect(() => {
      activityService.finalizeBrowserSession(t2, 'defocused')
    }).not.toThrow()

    // Original finalized browser session remains unmodified
    const record2 = repository.findById(tab.id)
    expect(record2?.endedAt).toBe(t1)
    expect(record2?.lastSeenAt).toBe(t1)
  })

  it('7. Browser duration is not inflated in reconstructed Work Sessions', async () => {
    monitoring.startMonitoring()
    activityService.setExtensionConnected(true)

    // 10:00 - 10:05 (5 mins) in Chrome
    const t0 = '2026-11-22T10:00:00.000Z'
    activityService.recordDesktopActivity({
      applicationName: 'Google Chrome',
      processName: 'chrome.exe',
      processId: 4000,
      executablePath: 'C:\\chrome.exe',
      windowTitle: 'Issue 42 - GitHub - Google Chrome',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t0
    })
    activityService.recordBrowserActivity({
      browserName: 'Google Chrome',
      tabTitle: 'Issue 42 · Pull Request',
      url: 'https://github.com/resumecue/issues/42',
      timestamp: t0
    })

    // 10:05 - 10:30 (25 mins) in VS Code
    const t1 = '2026-11-22T10:05:00.000Z'
    activityService.recordDesktopActivity({
      applicationName: 'Visual Studio Code',
      processName: 'Code.exe',
      processId: 10452,
      executablePath: 'C:\\Code.exe',
      windowTitle: 'app.ts - Project',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t1
    })

    const t2 = '2026-11-22T10:30:00.000Z'
    activityService.finalizeDesktopSession(t2)

    // Fetch all sessions and reconstruct work sessions
    const sessions = await activityService.getActivitySessions()
    const bundles = reconstructionService.reconstructWorkSessions(sessions, [])

    expect(bundles.length).toBe(1)
    const ws = bundles[0].workSession

    // Verify browser tab summary duration is ~5 minutes (300,000 ms), NOT 30 minutes (1,800,000 ms)
    expect(ws.browserTabs.length).toBe(1)
    const githubTab = ws.browserTabs[0]
    expect(githubTab.durationMs).toBe(5 * 60 * 1000)

    // Verify VS Code duration is 25 minutes (1,500,000 ms)
    const vscodeApp = ws.appsUsed.find((a) => a.processName?.toLowerCase() === 'code.exe')
    expect(vscodeApp).toBeDefined()
    expect(vscodeApp?.durationMs).toBe(25 * 60 * 1000)
  })

  it('8. Desktop activity continues to be tracked correctly across transitions', async () => {
    monitoring.startMonitoring()

    const t0 = '2026-11-22T15:00:00.000Z'
    const t1 = '2026-11-22T15:10:00.000Z'
    const t2 = '2026-11-22T15:20:00.000Z'
    const t3 = '2026-11-22T15:30:00.000Z'
    const t4 = '2026-11-22T15:40:00.000Z'

    // Sequence: VS Code -> Google Chrome -> Windows Terminal -> VS Code
    // 1. VS Code
    activityService.recordDesktopActivity({
      applicationName: 'Visual Studio Code',
      processName: 'Code.exe',
      processId: 100,
      executablePath: 'C:\\Code.exe',
      windowTitle: 'first.ts',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t0
    })

    // 2. Google Chrome
    activityService.recordDesktopActivity({
      applicationName: 'Google Chrome',
      processName: 'chrome.exe',
      processId: 200,
      executablePath: 'C:\\chrome.exe',
      windowTitle: 'Search',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t1
    })

    // 3. Windows Terminal
    activityService.recordDesktopActivity({
      applicationName: 'Windows Terminal',
      processName: 'WindowsTerminal.exe',
      processId: 300,
      executablePath: 'C:\\wt.exe',
      windowTitle: 'Bash',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t2
    })

    // 4. Return to VS Code
    activityService.recordDesktopActivity({
      applicationName: 'Visual Studio Code',
      processName: 'Code.exe',
      processId: 100,
      executablePath: 'C:\\Code.exe',
      windowTitle: 'second.ts',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: t3
    })

    activityService.finalizeDesktopSession(t4)

    const allSessions = (await activityService.getActivitySessions()).sort((a, b) =>
      a.startedAt.localeCompare(b.startedAt)
    )
    expect(allSessions.length).toBe(4)

    // Check chronological order and closed bounds
    expect(allSessions[0].startedAt).toBe(t0)
    expect(allSessions[0].endedAt).toBe(t1)
    expect(allSessions[0].processName).toBe('Code.exe')

    expect(allSessions[1].startedAt).toBe(t1)
    expect(allSessions[1].endedAt).toBe(t2)
    expect(allSessions[1].processName).toBe('chrome.exe')

    expect(allSessions[2].startedAt).toBe(t2)
    expect(allSessions[2].endedAt).toBe(t3)
    expect(allSessions[2].processName).toBe('WindowsTerminal.exe')

    expect(allSessions[3].startedAt).toBe(t3)
    expect(allSessions[3].endedAt).toBe(t4)
    expect(allSessions[3].processName).toBe('Code.exe')
  })

  it('9. Background extension connectivity does not imply foreground browser activity', async () => {
    monitoring.startMonitoring()

    // 1. Extension connects while user is working in VS Code
    activityService.recordDesktopActivity({
      applicationName: 'Visual Studio Code',
      processName: 'Code.exe',
      processId: 10452,
      executablePath: 'C:\\Code.exe',
      windowTitle: 'index.ts',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: '2026-11-22T16:00:00.000Z'
    })

    activityService.setExtensionConnected(true)

    // Status assertions
    const status = activityService.getStatus()
    expect(status.isExtensionConnected).toBe(true)
    expect(status.currentBrowserSession).toBeNull()
    expect(activityService.isChromeForeground()).toBe(false)

    // Calling updateLastSeen updates desktop session, but does NOT create or update browser session
    const tickTime = '2026-11-22T16:01:00.000Z'
    activityService.updateLastSeen(tickTime)

    expect(activityService.currentDesktopSession?.lastSeenAt).toBe(tickTime)
    expect(activityService.currentBrowserSession).toBeNull()

    const allSessions = await activityService.getActivitySessions()
    expect(allSessions.length).toBe(1)
    expect(allSessions[0].sourceType).toBe('desktop')
  })

  it('10. isChromeProcess helper accurately recognizes Chrome variants and rejects other apps', () => {
    expect(isChromeProcess('chrome.exe', 'Google Chrome')).toBe(true)
    expect(isChromeProcess('Chrome.EXE', null)).toBe(true)
    expect(isChromeProcess('chrome', '')).toBe(true)
    expect(isChromeProcess(null, 'Google Chrome')).toBe(true)
    expect(isChromeProcess(null, 'Chromium')).toBe(true)
    expect(isChromeProcess('google-chrome', null)).toBe(true)

    expect(isChromeProcess('WindowsTerminal.exe', 'Windows Terminal')).toBe(false)
    expect(isChromeProcess('Code.exe', 'Visual Studio Code')).toBe(false)
    expect(isChromeProcess('slack.exe', 'Slack')).toBe(false)
    expect(isChromeProcess(null, null)).toBe(false)
  })

  describe('Phase A.1: Background Chrome Event Suppression & Transition Race Resolution', () => {
    it('11. Background tab completion does not create a browser session while non-Chrome is foreground', async () => {
      monitoring.startMonitoring()
      activityService.setExtensionConnected(true)

      const t0 = '2026-11-22T17:00:00.000Z'
      // User starts in Chrome with active tab
      activityService.recordDesktopActivity({
        applicationName: 'Google Chrome',
        processName: 'chrome.exe',
        processId: 4000,
        executablePath: 'C:\\chrome.exe',
        windowTitle: 'Active Page',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: t0
      })
      const initialTab = activityService.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Foreground Tab',
        url: 'https://example.com/fg',
        timestamp: t0
      })
      expect(activityService.currentBrowserSession?.id).toBe(initialTab?.id)

      // User switches to Windows Terminal at t1
      const t1 = '2026-11-22T17:05:00.000Z'
      activityService.recordDesktopActivity({
        applicationName: 'Windows Terminal',
        processName: 'WindowsTerminal.exe',
        processId: 9000,
        executablePath: 'C:\\wt.exe',
        windowTitle: 'PowerShell',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: t1
      })
      expect(activityService.currentBrowserSession).toBeNull()

      // Chrome asynchronously emits TAB_ACTIVITY because a background tab finished loading
      const t2 = '2026-11-22T17:06:00.000Z'
      const bgResult = activityService.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Background Heavy Page (Loaded)',
        url: 'https://heavy.site/dashboard',
        timestamp: t2
      })

      // MUST be rejected from creating active session
      expect(bgResult).toBeNull()
      expect(activityService.currentBrowserSession).toBeNull()

      // SQLite MUST only contain the single finalized browser session
      const allBrowser = (await activityService.getActivitySessions()).filter(
        (s) => s.sourceType === 'browser'
      )
      expect(allBrowser.length).toBe(1)
      expect(allBrowser[0].id).toBe(initialTab?.id)
    })

    it('12. Background tab updates do not modify or corrupt a finalized browser session', async () => {
      monitoring.startMonitoring()
      activityService.setExtensionConnected(true)

      const t0 = '2026-11-22T18:00:00.000Z'
      activityService.recordDesktopActivity({
        applicationName: 'Google Chrome',
        processName: 'chrome.exe',
        processId: 4000,
        executablePath: 'C:\\chrome.exe',
        windowTitle: 'Doc',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: t0
      })
      const initialTab = activityService.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Important Document',
        url: 'https://docs.local/doc42',
        timestamp: t0
      })

      const t1 = '2026-11-22T18:05:00.000Z'
      activityService.recordDesktopActivity({
        applicationName: 'Visual Studio Code',
        processName: 'Code.exe',
        processId: 10452,
        executablePath: 'C:\\Code.exe',
        windowTitle: 'main.ts',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: t1
      })

      // Emit background tab update from Chrome
      activityService.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Updated Background Title',
        url: 'https://docs.local/other',
        timestamp: '2026-11-22T18:07:00.000Z'
      })

      // The finalized session in SQLite MUST NOT be touched
      const finalized = repository.findById(initialTab!.id)
      expect(finalized?.endedAt).toBe(t1)
      expect(finalized?.lastSeenAt).toBe(t1)
      expect(finalized?.tabTitle).toBe('Important Document')
      expect(finalized?.url).toBe('https://docs.local/doc42')
    })

    it('13. Active Chrome tab events still create browser sessions normally when Chrome is foreground', async () => {
      monitoring.startMonitoring()
      activityService.setExtensionConnected(true)

      const t0 = '2026-11-22T19:00:00.000Z'
      activityService.recordDesktopActivity({
        applicationName: 'Google Chrome',
        processName: 'chrome.exe',
        processId: 4000,
        executablePath: 'C:\\chrome.exe',
        windowTitle: 'Search',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: t0
      })

      const session = activityService.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Active Tab While Foreground',
        url: 'https://search.local/query',
        timestamp: t0
      })

      expect(session).not.toBeNull()
      expect(session?.id).toBeDefined()
      expect(activityService.currentBrowserSession?.id).toBe(session?.id)
      expect(activityService.currentBrowserSession?.endedAt).toBeNull()

      const saved = repository.findById(session!.id)
      expect(saved).not.toBeNull()
      expect(saved?.tabTitle).toBe('Active Tab While Foreground')
    })

    it('14. Returning to Chrome does not lose the first active tab context due to polling delay', async () => {
      monitoring.startMonitoring()
      activityService.setExtensionConnected(true)

      // 1. User working in Windows Terminal
      mockProvider.setWindow({
        applicationName: 'Windows Terminal',
        processName: 'WindowsTerminal.exe',
        processId: 9000,
        executablePath: 'C:\\wt.exe',
        windowTitle: 'Terminal'
      })
      await tracker.pollActiveWindow()
      expect(activityService.isChromeForeground()).toBe(false)

      // 2. User clicks Chrome window, but tracker timer has NOT ticked yet
      mockProvider.setWindow({
        applicationName: 'Google Chrome',
        processName: 'chrome.exe',
        processId: 4000,
        executablePath: 'C:\\chrome.exe',
        windowTitle: 'PR Review - Google Chrome'
      })

      // Chrome extension immediately sends TAB_ACTIVITY before polling tick
      const raceTabTime = '2026-11-22T20:05:00.000Z'
      activityService.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'PR Review #42 · Reflow',
        url: 'https://github.com/resumecue/pull/42',
        timestamp: raceTabTime
      })

      // Now tracker ticks (e.g. up to 1000ms later or via on-demand trigger)
      await tracker.pollActiveWindow()

      // The staged tab context MUST be committed cleanly without data loss!
      expect(activityService.isChromeForeground()).toBe(true)
      expect(activityService.currentBrowserSession).not.toBeNull()
      expect(activityService.currentBrowserSession?.tabTitle).toBe('PR Review #42 · Reflow')
      expect(activityService.currentBrowserSession?.url).toBe('https://github.com/resumecue/pull/42')

      const saved = repository.findById(activityService.currentBrowserSession!.id)
      expect(saved).not.toBeNull()
      expect(saved?.tabTitle).toBe('PR Review #42 · Reflow')
      expect(saved?.endedAt).toBeNull()
    })

    it('15. Chrome-to-Chrome window switching continues working without staging delays', async () => {
      monitoring.startMonitoring()
      activityService.setExtensionConnected(true)

      const t0 = '2026-11-22T21:00:00.000Z'
      activityService.recordDesktopActivity({
        applicationName: 'Google Chrome',
        processName: 'chrome.exe',
        processId: 3001,
        executablePath: 'C:\\chrome.exe',
        windowTitle: 'Window 1 - Chrome',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: t0
      })
      const tab1 = activityService.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Tab in Window 1',
        url: 'https://example.com/win1',
        timestamp: t0
      })
      expect(activityService.currentBrowserSession?.id).toBe(tab1?.id)

      // User switches to Chrome Window 2
      const t1 = '2026-11-22T21:03:00.000Z'
      activityService.recordDesktopActivity({
        applicationName: 'Google Chrome',
        processName: 'chrome.exe',
        processId: 3002,
        executablePath: 'C:\\chrome.exe',
        windowTitle: 'Window 2 - Chrome',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: t1
      })

      // Extension sends Window 2 tab
      const tab2 = activityService.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Tab in Window 2',
        url: 'https://example.com/win2',
        timestamp: t1
      })

      expect(tab2).not.toBeNull()
      expect(activityService.currentBrowserSession?.id).toBe(tab2?.id)
      expect(activityService.currentBrowserSession?.tabTitle).toBe('Tab in Window 2')

      const savedTab1 = repository.findById(tab1!.id)
      const savedTab2 = repository.findById(tab2!.id)
      expect(savedTab1?.endedAt).toBe(t1)
      expect(savedTab2?.endedAt).toBeNull()
    })

    it('16. Repeated background events do not create duplicate sessions in SQLite', async () => {
      monitoring.startMonitoring()
      activityService.setExtensionConnected(true)

      // Desktop is Windows Terminal
      activityService.recordDesktopActivity({
        applicationName: 'Windows Terminal',
        processName: 'WindowsTerminal.exe',
        processId: 8812,
        executablePath: 'C:\\wt.exe',
        windowTitle: 'Terminal',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: '2026-11-22T22:00:00.000Z'
      })

      // 5 consecutive background tab events arrive
      for (let i = 1; i <= 5; i++) {
        const res = activityService.recordBrowserActivity({
          browserName: 'Google Chrome',
          tabTitle: `Background Tab #${i}`,
          url: `https://bg.local/tab-${i}`,
          timestamp: `2026-11-22T22:0${i}:00.000Z`
        })
        expect(res).toBeNull()
      }

      expect(activityService.currentBrowserSession).toBeNull()

      const all = await activityService.getActivitySessions()
      const browserSessions = all.filter((s) => s.sourceType === 'browser')
      expect(browserSessions.length).toBe(0)
    })
  })

  describe('M10 Phase A.1 Foreground Authorization & Single-Flight Coordinator', () => {
    interface PendingRequest {
      resolve: (win: ActiveWindowInfo | null) => void
      reject: (err: unknown) => void
    }

    class DeferredActiveWindowProvider implements IActiveWindowProvider {
      public callCount = 0
      public requests: PendingRequest[] = []
      public nextResult: ActiveWindowInfo | null = null
      public autoResolve = false
      public syncThrowError: Error | null = null

      public setNext(win: ActiveWindowInfo | null, autoResolve = false): void {
        this.nextResult = win
        this.autoResolve = autoResolve
        this.syncThrowError = null
      }

      public getActiveWindow(): Promise<ActiveWindowInfo | null> {
        this.callCount++
        if (this.syncThrowError) {
          const err = this.syncThrowError
          this.syncThrowError = null
          throw err
        }
        if (this.autoResolve) {
          return Promise.resolve(this.nextResult)
        }
        return new Promise<ActiveWindowInfo | null>((resolve, reject) => {
          this.requests.push({ resolve, reject })
        })
      }
    }

    const CHROME_WIN: ActiveWindowInfo = {
      applicationName: 'Google Chrome',
      processName: 'chrome.exe',
      processId: 4001,
      executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      windowTitle: 'Reflow Docs - Google Chrome'
    }

    const CODE_WIN: ActiveWindowInfo = {
      applicationName: 'Visual Studio Code',
      processName: 'Code.exe',
      processId: 4002,
      executablePath: 'C:\\Users\\Test\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
      windowTitle: 'activityService.ts - Visual Studio Code'
    }

    const REFLOW_WIN: ActiveWindowInfo = {
      applicationName: 'Reflow',
      processName: 'reflow.exe',
      processId: 4003,
      executablePath: 'C:\\Program Files\\ResumeCue\\ResumeCue.exe',
      windowTitle: 'Reflow'
    }

    const flushMicrotasks = async (rounds = 6): Promise<void> => {
      for (let i = 0; i < rounds; i++) {
        await Promise.resolve()
      }
    }

    let localMonitoring: MonitoringService
    let inactivity: InactivityService
    let phaseActivity: ActivityService
    let phaseTracker: WindowsTrackerService | null
    let phaseProvider: DeferredActiveWindowProvider

    const initTracker = (intervalMs = 60_000): WindowsTrackerService => {
      if (phaseTracker) {
        phaseTracker.destroy()
      }
      phaseTracker = new WindowsTrackerService(
        phaseProvider,
        phaseActivity,
        localMonitoring,
        intervalMs,
        inactivity
      )
      return phaseTracker
    }

    beforeEach(() => {
      localMonitoring = new MonitoringService()
      inactivity = new InactivityService(localMonitoring, 300)
      phaseActivity = new ActivityService(repository, localMonitoring, inactivity)
      phaseProvider = new DeferredActiveWindowProvider()
      phaseTracker = null
    })

    afterEach(() => {
      if (phaseTracker) {
        phaseTracker.destroy()
        phaseTracker = null
      }
      phaseActivity.destroy()
      inactivity.destroy()
      localMonitoring.stopMonitoring()
    })

    it('A1.1 Initial UNKNOWN foreground state stages browser activity instead of committing', async () => {
      localMonitoring.startMonitoring()
      expect(phaseActivity.foregroundAuth).toBe('UNKNOWN')

      const res = phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Initial Tab',
        url: 'https://example.com/start'
      })

      expect(res).toBeNull()
      expect(phaseActivity.foregroundAuth).toBe('UNKNOWN')
      expect(phaseActivity.stagedBrowserActivity).not.toBeNull()
      expect(phaseActivity.stagedBrowserActivity?.tabTitle).toBe('Initial Tab')

      const all = await phaseActivity.getActivitySessions()
      expect(all.filter((s) => s.sourceType === 'browser')).toHaveLength(0)
    })

    it('A1.2 CHROME -> NON_CHROME closes open desktop & browser sessions as defocused and discards staged events', async () => {
      localMonitoring.startMonitoring()
      const t1 = '2026-11-27T10:00:00.000Z'
      const t2 = '2026-11-27T10:00:15.000Z'

      const chromeDesk = phaseActivity.recordDesktopActivity({
        ...CHROME_WIN,
        startedAt: t1
      })
      const tabSess = phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'API Reference',
        url: 'https://example.com/api',
        timestamp: '2026-11-27T10:00:02.000Z'
      })
      expect(tabSess).not.toBeNull()
      expect(phaseActivity.foregroundAuth).toBe('CHROME')

      const codeDesk = phaseActivity.recordDesktopActivity({
        ...CODE_WIN,
        startedAt: t2
      })

      expect(phaseActivity.foregroundAuth).toBe('NON_CHROME')
      expect(phaseActivity.currentBrowserSession).toBeNull()
      expect(phaseActivity.currentDesktopSession?.id).toBe(codeDesk.id)
      expect(phaseActivity.stagedBrowserActivity).toBeNull()

      const rows = db
        .prepare('SELECT id, source_type, ended_at, ended_reason FROM activity_sessions WHERE id IN (?, ?)')
        .all(chromeDesk.id, tabSess!.id) as Array<{
        id: string
        source_type: string
        ended_at: string | null
        ended_reason: string | null
      }>

      const closedChrome = rows.find((r) => r.id === chromeDesk.id)
      const closedTab = rows.find((r) => r.id === tabSess!.id)
      expect(closedChrome?.ended_at).toBe(t2)
      expect(closedTab?.ended_at).toBe(t2)
      expect(closedTab?.ended_reason).toBe('defocused')
    })

    it('A1.3 CHROME -> UNKNOWN closes desktop & browser sessions at lastSeenAt || startedAt and preserves staged event', async () => {
      localMonitoring.startMonitoring()
      const trackerInst = initTracker()
      const tStart = '2026-11-27T10:05:00.000Z'
      const tLastSeen = '2026-11-27T10:05:20.000Z'

      const chromeDesk = phaseActivity.recordDesktopActivity({
        ...CHROME_WIN,
        startedAt: tStart
      })
      const tabSess = phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Docs Page',
        url: 'https://example.com/docs',
        timestamp: '2026-11-27T10:05:05.000Z'
      })!
      phaseActivity.updateLastSeen(tLastSeen, true)

      phaseActivity.handleUnknownForeground('foreground_unknown')

      expect(phaseActivity.foregroundAuth).toBe('UNKNOWN')
      expect(phaseActivity.currentDesktopSession).toBeNull()
      expect(phaseActivity.currentBrowserSession).toBeNull()

      const stagedRes = phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Queued While Unknown',
        url: 'https://example.com/queued'
      })
      expect(stagedRes).toBeNull()
      expect(phaseActivity.stagedBrowserActivity?.tabTitle).toBe('Queued While Unknown')

      // Re-invoking null poll while staged retains the staged event
      phaseProvider.setNext(null, true)
      await trackerInst.pollActiveWindow()
      expect(phaseActivity.stagedBrowserActivity?.tabTitle).toBe('Queued While Unknown')

      const closedRows = db
        .prepare('SELECT id, ended_at, ended_reason FROM activity_sessions WHERE id IN (?, ?)')
        .all(chromeDesk.id, tabSess.id) as Array<{
        id: string
        ended_at: string | null
        ended_reason: string | null
      }>

      expect(closedRows.find((r) => r.id === chromeDesk.id)).toEqual({
        id: chromeDesk.id,
        ended_at: tLastSeen,
        ended_reason: 'foreground_unknown'
      })
      expect(closedRows.find((r) => r.id === tabSess.id)).toEqual({
        id: tabSess.id,
        ended_at: tLastSeen,
        ended_reason: 'foreground_unknown'
      })
    })

    it('A1.4 NON_CHROME -> UNKNOWN closes desktop session at lastSeenAt || startedAt and preserves staged activity', async () => {
      localMonitoring.startMonitoring()
      const trackerInst = initTracker()
      const tStart = '2026-11-27T10:10:00.000Z'
      const codeDesk = phaseActivity.recordDesktopActivity({
        ...CODE_WIN,
        startedAt: tStart
      })
      expect(phaseActivity.foregroundAuth).toBe('NON_CHROME')

      // Browser event arrives while non-Chrome -> stages and awaits verification
      phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Pending Verification',
        url: 'https://example.com/pending'
      })
      expect(phaseActivity.stagedBrowserActivity?.tabTitle).toBe('Pending Verification')

      // Simulate provider returning null (e.g. brief shell transition)
      phaseProvider.setNext(null, true)
      await trackerInst.pollActiveWindow()

      expect(phaseActivity.foregroundAuth).toBe('UNKNOWN')
      expect(phaseActivity.currentDesktopSession).toBeNull()
      expect(phaseActivity.stagedBrowserActivity?.tabTitle).toBe('Pending Verification')

      const row = db
        .prepare('SELECT ended_at, ended_reason FROM activity_sessions WHERE id = ?')
        .get(codeDesk.id) as { ended_at: string | null; ended_reason: string | null }
      expect(row).toEqual({
        ended_at: tStart,
        ended_reason: 'foreground_unknown'
      })
    })

    it('A1.5 UNKNOWN -> CHROME verifies Chrome and commits staged browser activity into SQLite', async () => {
      localMonitoring.startMonitoring()
      const trackerInst = initTracker()
      expect(phaseActivity.foregroundAuth).toBe('UNKNOWN')

      phaseProvider.setNext(CHROME_WIN, false)
      phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Recovered Tab',
        url: 'https://example.com/recovered'
      })
      expect(phaseActivity.stagedBrowserActivity?.tabTitle).toBe('Recovered Tab')

      const pollPromise = trackerInst.pollActiveWindow()
      await flushMicrotasks()
      expect(phaseProvider.requests).toHaveLength(1)
      phaseProvider.requests[0].resolve(CHROME_WIN)
      await pollPromise

      expect(phaseActivity.foregroundAuth).toBe('CHROME')
      expect(phaseActivity.stagedBrowserActivity).toBeNull()
      expect(phaseActivity.currentBrowserSession?.tabTitle).toBe('Recovered Tab')

      const all = await phaseActivity.getActivitySessions()
      const browserRows = all.filter((s) => s.sourceType === 'browser')
      expect(browserRows).toHaveLength(1)
      expect(browserRows[0].url).toBe('https://example.com/recovered')
    })

    it('A1.6 UNKNOWN -> NON_CHROME verifies non-Chrome and discards staged browser activity', async () => {
      localMonitoring.startMonitoring()
      const trackerInst = initTracker()

      phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Stale Background Tab',
        url: 'https://example.com/bg'
      })
      expect(phaseActivity.stagedBrowserActivity).not.toBeNull()

      phaseProvider.setNext(CODE_WIN, true)
      await trackerInst.pollActiveWindow()

      expect(phaseActivity.foregroundAuth).toBe('NON_CHROME')
      expect(phaseActivity.stagedBrowserActivity).toBeNull()
      expect(phaseActivity.currentDesktopSession?.processName).toBe('Code.exe')

      const all = await phaseActivity.getActivitySessions()
      expect(all.filter((s) => s.sourceType === 'browser')).toHaveLength(0)
    })

    it('A1.7 Switching Chrome -> VS Code discards stale Chrome event staged before transition', async () => {
      localMonitoring.startMonitoring()
      const trackerInst = initTracker()
      phaseActivity.recordDesktopActivity({
        ...CHROME_WIN,
        startedAt: '2026-11-27T10:20:00.000Z'
      })
      phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'First Tab',
        url: 'https://example.com/one'
      })

      // Move to UNKNOWN edge where an extension event gets staged right before VS Code poll settles
      phaseActivity.handleUnknownForeground('foreground_unknown')
      phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Stale Switching Tab',
        url: 'https://example.com/stale-switch'
      })
      const pollPromise = trackerInst.pollActiveWindow()
      await flushMicrotasks()
      phaseProvider.requests[0].resolve(CODE_WIN)
      await pollPromise

      expect(phaseActivity.foregroundAuth).toBe('NON_CHROME')
      expect(phaseActivity.stagedBrowserActivity).toBeNull()
      const all = await phaseActivity.getActivitySessions()
      expect(all.some((s) => s.tabTitle === 'Stale Switching Tab')).toBe(false)
    })

    it('A1.8 Generation-aware polling coordinator prevents gen-1 cleanup from losing gen-2 initial poll', async () => {
      localMonitoring.startMonitoring()
      const trackerInst = initTracker()

      // Gen 1 starts and fires an unresolved provider request
      trackerInst.startTracking()
      await flushMicrotasks()
      expect(phaseProvider.callCount).toBe(1)
      expect(phaseProvider.requests).toHaveLength(1)

      // Stop invalidates gen 1; start creates gen 2 and requests its initial poll while gen 1 is still in flight
      trackerInst.stopTracking()
      trackerInst.startTracking()
      await flushMicrotasks()
      expect(phaseProvider.callCount).toBe(1) // Single-flight: only 1 active provider call

      // Gen 1 resolves with stale Chrome window -> MUST NOT persist, MUST trigger gen 2 poll
      phaseProvider.requests[0].resolve(CHROME_WIN)
      await flushMicrotasks(10)

      expect(phaseProvider.callCount).toBe(2)
      expect(phaseProvider.requests).toHaveLength(2)
      // Stale gen-1 Chrome window did NOT authorize or create any SQLite rows
      expect(phaseActivity.foregroundAuth).toBe('UNKNOWN')
      expect(await phaseActivity.getActivityCount()).toBe(0)

      // Now gen 2 resolves with VS Code -> MUST persist gen 2 window
      phaseProvider.requests[1].resolve(CODE_WIN)
      await flushMicrotasks(10)

      expect(phaseActivity.foregroundAuth).toBe('NON_CHROME')
      expect(phaseActivity.currentDesktopSession?.processName).toBe('Code.exe')
      const all = await phaseActivity.getActivitySessions()
      expect(all).toHaveLength(1)
      expect(all[0].applicationName).toBe('Visual Studio Code')
    })

    it('A1.9 Single-flight coalescing executes at most one follow-up provider call for concurrent triggers', async () => {
      localMonitoring.startMonitoring()
      const trackerInst = initTracker()
      trackerInst.startTracking()
      await flushMicrotasks()
      expect(phaseProvider.callCount).toBe(1)

      // Trigger 5 concurrent polls within the same generation while call #1 is pending
      const p1 = trackerInst.pollActiveWindow()
      const p2 = trackerInst.pollActiveWindow()
      const p3 = trackerInst.pollActiveWindow()
      const p4 = trackerInst.pollActiveWindow()
      const p5 = trackerInst.pollActiveWindow()

      expect(phaseProvider.callCount).toBe(1)
      phaseProvider.requests[0].resolve(CODE_WIN)
      await flushMicrotasks(8)

      // Exactly 1 coalesced follow-up poll starts
      expect(phaseProvider.callCount).toBe(2)
      phaseProvider.requests[1].resolve(CODE_WIN)
      await Promise.all([p1, p2, p3, p4, p5])
      expect(phaseProvider.callCount).toBe(2)
    })

    it('A1.10 Provider sync throw and async rejection set UNKNOWN, close open sessions at lastSeenAt, and throttle error logs', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        localMonitoring.startMonitoring()
        const trackerInst = initTracker()
        const tDesk = '2026-11-27T10:30:00.000Z'
        const tLastSeen = '2026-11-27T10:30:10.000Z'

        const desk = phaseActivity.recordDesktopActivity({
          ...CHROME_WIN,
          startedAt: tDesk
        })
        const tab = phaseActivity.recordBrowserActivity({
          browserName: 'Google Chrome',
          tabTitle: 'Before Error',
          url: 'https://example.com/err',
          timestamp: '2026-11-27T10:30:02.000Z'
        })!
        phaseActivity.updateLastSeen(tLastSeen, true)

        // 1) Synchronous throw from provider
        phaseProvider.syncThrowError = new Error('Sync native failure')
        await trackerInst.pollActiveWindow()

        expect(phaseActivity.foregroundAuth).toBe('UNKNOWN')
        expect(phaseActivity.currentDesktopSession).toBeNull()
        expect(phaseActivity.currentBrowserSession).toBeNull()
        expect(errorSpy).toHaveBeenCalledTimes(1)

        const closedAfterSync = db
          .prepare('SELECT id, ended_at, ended_reason FROM activity_sessions WHERE id IN (?, ?)')
          .all(desk.id, tab.id) as Array<{
          id: string
          ended_at: string | null
          ended_reason: string | null
        }>
        expect(
          closedAfterSync.every((r) => r.ended_at === tLastSeen && r.ended_reason === 'provider_error')
        ).toBe(true)

        // Re-open sessions, then test 2) Asynchronous rejection within throttle window
        const desk2 = phaseActivity.recordDesktopActivity({
          ...CODE_WIN,
          startedAt: '2026-11-27T10:31:00.000Z'
        })
        const rejectPoll = trackerInst.pollActiveWindow()
        await flushMicrotasks()
        phaseProvider.requests[0].reject(new Error('Async native rejection'))
        await rejectPoll

        expect(phaseActivity.foregroundAuth).toBe('UNKNOWN')
        expect(phaseActivity.currentDesktopSession).toBeNull()
        // Consecutive error within 60s throttle does not log a second console.error
        expect(errorSpy).toHaveBeenCalledTimes(1)

        const closedAfterAsync = db
          .prepare('SELECT ended_at, ended_reason FROM activity_sessions WHERE id = ?')
          .get(desk2.id) as { ended_at: string | null; ended_reason: string | null }
        expect(closedAfterAsync).toEqual({
          ended_at: '2026-11-27T10:31:00.000Z',
          ended_reason: 'provider_error'
        })
      } finally {
        errorSpy.mockRestore()
      }
    })

    it('A1.11 Reflow self-window revokes Chrome auth to UNKNOWN, closes sessions, creates no Reflow session, and blocks direct extension commit', async () => {
      localMonitoring.startMonitoring()
      const trackerInst = initTracker()
      const chromeDesk = phaseActivity.recordDesktopActivity({
        ...CHROME_WIN,
        startedAt: '2026-11-27T10:35:00.000Z'
      })
      const chromeTab = phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Pre-Reflow Tab',
        url: 'https://example.com/pre-reflow',
        timestamp: '2026-11-27T10:35:02.000Z'
      })!

      phaseProvider.setNext(REFLOW_WIN, true)
      await trackerInst.pollActiveWindow()

      expect(phaseActivity.foregroundAuth).toBe('UNKNOWN')
      expect(phaseActivity.currentDesktopSession).toBeNull()
      expect(phaseActivity.currentBrowserSession).toBeNull()

      const all = await phaseActivity.getActivitySessions()
      expect(all.some((s) => (s.processName || '').toLowerCase().includes('reflow'))).toBe(false)

      const closed = db
        .prepare('SELECT id, ended_at, ended_reason FROM activity_sessions WHERE id IN (?, ?)')
        .all(chromeDesk.id, chromeTab.id) as Array<{
        id: string
        ended_at: string | null
        ended_reason: string | null
      }>
      expect(closed.every((r) => r.ended_at !== null && r.ended_reason === 'defocused')).toBe(true)

      // Subsequent browser event while Reflow window is focused must stage, not commit directly
      const laterRes = phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'During Reflow Focus',
        url: 'https://example.com/during-reflow'
      })
      expect(laterRes).toBeNull()
      expect(phaseActivity.stagedBrowserActivity?.tabTitle).toBe('During Reflow Focus')
    })

    it('A1.12 isSameContext on NON_CHROME clears staged event only matching poll-start revision', async () => {
      localMonitoring.startMonitoring()
      const trackerInst = initTracker()
      phaseProvider.setNext(CODE_WIN, true)
      await trackerInst.pollActiveWindow()
      expect(phaseActivity.foregroundAuth).toBe('NON_CHROME')

      // 1) Staged event present BEFORE poll starts -> matching revision gets cleared by isSameContext
      phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Old Staged Event',
        url: 'https://example.com/old'
      })
      expect(phaseActivity.stagedBrowserActivity).not.toBeNull()
      await trackerInst.pollActiveWindow()
      expect(phaseActivity.stagedBrowserActivity).toBeNull()

      // 2) Staged event arrives MID-POLL -> newer revision MUST NOT be erased when in-flight poll resolves
      phaseProvider.setNext(CODE_WIN, false)
      const inFlight = trackerInst.pollActiveWindow()
      await flushMicrotasks()
      expect(phaseProvider.requests).toHaveLength(1)

      phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Mid-Poll Fresh Tab',
        url: 'https://example.com/mid-poll'
      })
      const midPollRevision = phaseActivity.getStagedRevision()
      phaseProvider.requests[0].resolve(CODE_WIN)
      await inFlight

      expect(phaseActivity.stagedBrowserActivity?.tabTitle).toBe('Mid-Poll Fresh Tab')
      expect(phaseActivity.getStagedRevision()).toBe(midPollRevision)
    })

    it('A1.13 No 2500ms staging expiry: staged event persists until causality resolves (Chrome commit)', async () => {
      localMonitoring.startMonitoring()
      const staged = phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Long-Staged Tab',
        url: 'https://example.com/long-staged',
        timestamp: new Date(Date.now() - 10_000).toISOString()
      })
      expect(staged).toBeNull()
      expect(phaseActivity.stagedBrowserActivity).not.toBeNull()

      // Even if internal receivedAtMs is > 10s old, staged activity is NOT expired by a 2500ms wall-clock cutoff
      phaseActivity.stagedBrowserActivity!.receivedAtMs = Date.now() - 10_000
      phaseActivity.recordDesktopActivity({
        ...CHROME_WIN,
        startedAt: new Date().toISOString()
      })

      expect(phaseActivity.stagedBrowserActivity).toBeNull()
      expect(phaseActivity.currentBrowserSession?.tabTitle).toBe('Long-Staged Tab')
    })

    it('A1.14 Browser timestamp validation rejects unparseable/future-skewed timestamps and clamps pre-transition timestamps', async () => {
      localMonitoring.startMonitoring()
      const transitionIso = new Date(Date.now() - 1000).toISOString()
      const earlierIso = new Date(Date.now() - 60_000).toISOString()
      const validLaterIso = new Date(Date.now() - 200).toISOString()
      const futureSkewedIso = new Date(Date.now() + MAX_FUTURE_CLOCK_SKEW_MS + 30_000).toISOString()

      phaseActivity.recordDesktopActivity({
        ...CHROME_WIN,
        startedAt: transitionIso
      })

      // Earlier timestamp clamps up to verified Chrome transition boundary
      const sEarlier = phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Earlier Clamped',
        url: 'https://example.com/1',
        timestamp: earlierIso
      })!
      expect(sEarlier.startedAt).toBe(transitionIso)

      // Valid later timestamp within skew window is preserved verbatim
      const sValid = phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Valid Later',
        url: 'https://example.com/2',
        timestamp: validLaterIso
      })!
      expect(sValid.startedAt).toBe(validLaterIso)

      // Unparseable timestamp falls back safely to a valid ISO >= previous browser start
      const sBad = phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Unparseable',
        url: 'https://example.com/3',
        timestamp: 'not-a-valid-date'
      })!
      expect(Number.isFinite(Date.parse(sBad.startedAt))).toBe(true)
      expect(Date.parse(sBad.startedAt)).toBeGreaterThanOrEqual(Date.parse(validLaterIso))

      // Implausibly future-skewed timestamp is rejected/clamped and not stored in the far future
      const nowBeforeFuture = Date.now()
      const sFuture = phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Future Skewed',
        url: 'https://example.com/4',
        timestamp: futureSkewedIso
      })!
      expect(Date.parse(sFuture.startedAt)).toBeLessThanOrEqual(
        nowBeforeFuture + MAX_FUTURE_CLOCK_SKEW_MS
      )
    })

    it('A1.15 Extension disconnect clears staged activity, resets receipt flag, and finalizes open browser session', async () => {
      localMonitoring.startMonitoring()
      phaseActivity.setExtensionConnected(true)
      phaseActivity.recordDesktopActivity({
        ...CHROME_WIN,
        startedAt: '2026-11-27T10:40:00.000Z'
      })
      const tab = phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Connected Tab',
        url: 'https://example.com/conn'
      })!
      expect(phaseActivity.getStatus().hasReceivedBrowserActivity).toBe(true)

      phaseActivity.setExtensionConnected(false)

      expect(phaseActivity.isExtensionConnected).toBe(false)
      expect(phaseActivity.currentBrowserSession).toBeNull()
      expect(phaseActivity.getStatus().hasReceivedBrowserActivity).toBe(false)

      const row = db
        .prepare('SELECT ended_at FROM activity_sessions WHERE id = ?')
        .get(tab.id) as { ended_at: string | null }
      expect(row.ended_at).not.toBeNull()
    })

    it('A1.16 Away/Lock/Suspend revokes auth to UNKNOWN, clears staged events, finalizes sessions, and suppresses polls', async () => {
      localMonitoring.startMonitoring()
      const trackerInst = initTracker()
      const desk = phaseActivity.recordDesktopActivity({
        ...CHROME_WIN,
        startedAt: '2026-11-27T10:45:00.000Z'
      })
      const tab = phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Active Before Lock',
        url: 'https://example.com/lock'
      })!

      // Simulate Windows lock screen transition via InactivityService
      ;(inactivity as unknown as { handleLockScreen: () => void }).handleLockScreen()

      expect(inactivity.isAway()).toBe(true)
      expect(phaseActivity.foregroundAuth).toBe('UNKNOWN')
      expect(phaseActivity.currentDesktopSession).toBeNull()
      expect(phaseActivity.currentBrowserSession).toBeNull()
      expect(phaseActivity.stagedBrowserActivity).toBeNull()

      // Subsequent poll while away must not invoke provider or create sessions
      phaseProvider.setNext(CHROME_WIN, true)
      await trackerInst.pollActiveWindow()
      expect(phaseProvider.callCount).toBe(0)

      const closed = db
        .prepare('SELECT id, ended_at FROM activity_sessions WHERE id IN (?, ?)')
        .all(desk.id, tab.id) as Array<{ id: string; ended_at: string | null }>
      expect(closed.every((r) => r.ended_at !== null)).toBe(true)
    })

    it('A1.17 Monitoring disabled revokes auth to UNKNOWN, clears staged activity, stops tracker, and finalizes sessions', async () => {
      phaseProvider.setNext(CHROME_WIN, true)
      const trackerInst = initTracker()
      localMonitoring.startMonitoring()
      await trackerInst.pollActiveWindow()
      expect(trackerInst.isRunning).toBe(true)
      expect(phaseActivity.foregroundAuth).toBe('CHROME')

      const tab = phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Active Before Stop',
        url: 'https://example.com/stop'
      })!

      localMonitoring.stopMonitoring()

      expect(trackerInst.isRunning).toBe(false)
      expect(phaseActivity.foregroundAuth).toBe('UNKNOWN')
      expect(phaseActivity.currentDesktopSession).toBeNull()
      expect(phaseActivity.currentBrowserSession).toBeNull()
      expect(phaseActivity.stagedBrowserActivity).toBeNull()

      const row = db
        .prepare('SELECT ended_at FROM activity_sessions WHERE id = ?')
        .get(tab.id) as { ended_at: string | null }
      expect(row.ended_at).not.toBeNull()
    })

    it('A1.18 setIntervalMs updates polling cadence cleanly without fragmenting active sessions', async () => {
      phaseProvider.setNext(CHROME_WIN, true)
      const trackerInst = initTracker()
      localMonitoring.startMonitoring()
      await trackerInst.pollActiveWindow()

      const tab = phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Continuous Session Tab',
        url: 'https://example.com/continuous'
      })!
      const initialDesktopId = phaseActivity.currentDesktopSession!.id

      trackerInst.setIntervalMs(5000)
      await trackerInst.pollActiveWindow()

      expect(trackerInst.intervalMs).toBe(5000)
      expect(trackerInst.isRunning).toBe(true)
      expect(phaseActivity.currentDesktopSession?.id).toBe(initialDesktopId)
      expect(phaseActivity.currentBrowserSession?.id).toBe(tab.id)
      const count = await phaseActivity.getActivityCount()
      expect(count).toBe(2) // 1 desktop + 1 browser, zero fragmentation
    })

    it('A1.19 Teardown is idempotent and poll-trigger unregistration respects ownership tokens', async () => {
      localMonitoring.startMonitoring()
      const monitoringInternal = localMonitoring as unknown as { _listeners: Set<unknown> }

      const p1 = new DeferredActiveWindowProvider()
      p1.setNext(CHROME_WIN, true)
      const p2 = new DeferredActiveWindowProvider()
      p2.setNext(CODE_WIN, true)

      const t1 = new WindowsTrackerService(p1, phaseActivity, localMonitoring, 60_000, inactivity)
      const t2 = new WindowsTrackerService(p2, phaseActivity, localMonitoring, 60_000, inactivity)
      const listenersWithBothTrackers = monitoringInternal._listeners.size
      t2.startTracking()
      await t2.pollActiveWindow()
      p2.callCount = 0

      // Destroying older tracker t1 must NOT remove t2's poll trigger
      t1.destroy()
      t1.destroy() // idempotent
      expect(t1.isDestroyed).toBe(true)
      expect(monitoringInternal._listeners.size).toBe(listenersWithBothTrackers - 1)

      phaseActivity.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Trigger Test',
        url: 'https://example.com/trigger'
      })
      await t2.pollActiveWindow()
      expect(p2.callCount).toBeGreaterThanOrEqual(1)

      t2.destroy()
      phaseActivity.destroy()
      phaseActivity.destroy() // idempotent
      inactivity.destroy()
      expect(phaseActivity.isDestroyed).toBe(true)
      expect(monitoringInternal._listeners.size).toBe(0)
    })
  })
})
