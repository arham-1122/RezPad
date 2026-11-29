import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import { join, resolve } from 'path'
import { tmpdir } from 'os'
import { unlinkSync, existsSync, mkdirSync, readFileSync } from 'fs'
import vm from 'vm'
import { randomUUID } from 'crypto'
import { ActivityRepository } from '../src/main/database/activityRepository'
import { runMigrations } from '../src/main/database/migrations'
import { ActivityService } from '../src/main/services/activityService'
import { MonitoringService } from '../src/main/services/monitoringService'
import {
  NativeHostBridge,
  sanitizeUrl
} from '../src/main/services/nativeHostBridge'
import * as net from 'net'

interface MockExtensionTab {
  id: number
  url: string
  title: string
  active: boolean
  windowId: number
}

interface MockExtensionMessage {
  type: string
  tabTitle?: string
  url?: string
  browserName?: string
  timestamp?: string
  enabled?: boolean
}

/**
 * Mock Chrome Runtime and Tabs environment to simulate extensions/chrome/background.js logic
 */
class MockChromeExtensionEnvironment {
  public isMonitoringActive = false
  public lastReportedTabId: number | null = null
  public lastReportedUrl: string | null = null
  public lastReportedTitle: string | null = null
  public sentMessages: MockExtensionMessage[] = []

  // Simulated tabs state
  public tabs: Map<number, MockExtensionTab> = new Map()
  public activeTabId: number | null = null
  public focusedWindowId: number = 1

  // Event listeners
  public onActivatedListeners: ((info: { tabId: number; windowId: number }) => void)[] = []
  public onUpdatedListeners: ((tabId: number, changeInfo: Partial<MockExtensionTab>, tab: MockExtensionTab) => void)[] = []
  public onFocusChangedListeners: ((windowId: number) => void)[] = []

  constructor() {
    // Setup event mocks
    this.onActivatedListeners = []
    this.onUpdatedListeners = []
    this.onFocusChangedListeners = []
  }

  public setTab(
    id: number,
    url: string,
    title: string,
    active: boolean,
    windowId: number = 1
  ): MockExtensionTab {
    const tab = { id, url, title, active, windowId }
    this.tabs.set(id, tab)
    if (active) {
      this.activeTabId = id
      this.focusedWindowId = windowId
    }
    return tab
  }

  // Simulation of background.js methods
  public async queryAndSendActiveTab(triggerReason: string): Promise<void> {
    if (!this.isMonitoringActive) return

    let activeTab: MockExtensionTab | null = null
    for (const t of this.tabs.values()) {
      if (t.active && t.windowId === this.focusedWindowId) {
        activeTab = t
        break
      }
    }
    if (!activeTab && this.activeTabId && this.tabs.has(this.activeTabId)) {
      activeTab = this.tabs.get(this.activeTabId) || null
    }

    if (activeTab) {
      this.processAndSendTab(activeTab, triggerReason)
    }
  }

  public processAndSendTab(tab: MockExtensionTab | null, _triggerReason: string): void {
    if (!this.isMonitoringActive || !tab) return
    void _triggerReason

    const cleanUrl = sanitizeUrl(tab.url || '')
    const title = tab.title || 'New Tab'

    // Duplicate event prevention
    if (
      tab.id === this.lastReportedTabId &&
      cleanUrl === this.lastReportedUrl &&
      title === this.lastReportedTitle
    ) {
      return // skipped duplicate
    }

    this.lastReportedTabId = tab.id
    this.lastReportedUrl = cleanUrl
    this.lastReportedTitle = title

    const payload: MockExtensionMessage = {
      type: 'TAB_ACTIVITY',
      tabTitle: title,
      url: cleanUrl,
      browserName: 'Google Chrome',
      timestamp: new Date().toISOString()
    }

    this.sentMessages.push(payload)
  }

  public handleDesktopMessage(message: MockExtensionMessage | null | undefined): void {
    if (!message) return
    if (message.type === 'MONITORING_STATE') {
      this.isMonitoringActive = Boolean(message.enabled)
      if (this.isMonitoringActive) {
        this.queryAndSendActiveTab('monitoring_enabled')
      } else {
        this.lastReportedTabId = null
        this.lastReportedUrl = null
        this.lastReportedTitle = null
      }
    }
  }

  // Trigger events
  public async triggerTabSwitch(newTabId: number): Promise<void> {
    const tab = this.tabs.get(newTabId)
    if (tab) {
      for (const t of this.tabs.values()) {
        t.active = t.id === newTabId
      }
      this.activeTabId = newTabId
      if (this.isMonitoringActive) {
        this.processAndSendTab(tab, 'onActivated')
      }
    }
  }

  public async triggerTabUpdate(
    tabId: number,
    changeInfo: { status?: string; url?: string; title?: string }
  ): Promise<void> {
    const tab = this.tabs.get(tabId)
    if (tab) {
      if (changeInfo.url) tab.url = changeInfo.url
      if (changeInfo.title) tab.title = changeInfo.title
      if (this.isMonitoringActive && tab.active) {
        this.processAndSendTab(tab, 'onUpdated')
      }
    }
  }

  public async triggerWindowFocus(windowId: number): Promise<void> {
    this.focusedWindowId = windowId
    if (this.isMonitoringActive && windowId !== -1) {
      await this.queryAndSendActiveTab('onFocusChanged')
    }
  }
}

describe('Milestone 3: Chrome Extension Events & End-to-End Pipeline', () => {
  let tempDbPath: string
  let db: Database.Database
  let repository: ActivityRepository
  let monitoring: MonitoringService
  let activityService: ActivityService
  let bridge: NativeHostBridge
  let extEnv: MockChromeExtensionEnvironment

  beforeEach(() => {
    const tempDir = join(tmpdir(), 'resumecue-ext-events')
    mkdirSync(tempDir, { recursive: true })
    tempDbPath = join(tempDir, `test-events-${randomUUID()}.db`)

    db = new Database(tempDbPath)
    runMigrations(db)
    repository = new ActivityRepository(db)
    monitoring = new MonitoringService()
    activityService = new ActivityService(repository, monitoring)
    bridge = new NativeHostBridge(monitoring, activityService)
    extEnv = new MockChromeExtensionEnvironment()
  })

  afterEach(() => {
    activityService.destroy()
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

  function authorizeChromeForeground(): void {
    activityService.recordDesktopActivity({
      applicationName: 'Google Chrome',
      processName: 'chrome.exe',
      processId: 4000,
      executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      windowTitle: 'Google Chrome',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: new Date(Date.now() - 1000).toISOString()
    })
  }

  it('1. Captures already-active Chrome tab immediately when monitoring becomes ON and Chrome is foreground', async () => {
    // Setup tab in Chrome while monitoring is OFF
    extEnv.setTab(101, 'https://github.com/microsoft/vscode?query=123#readme', 'microsoft/vscode', true)

    expect(extEnv.sentMessages.length).toBe(0)

    // User enables monitoring and Chrome foreground is verified
    monitoring.startMonitoring()
    authorizeChromeForeground()
    extEnv.handleDesktopMessage({ type: 'MONITORING_STATE', enabled: true })

    expect(extEnv.sentMessages.length).toBe(1)
    const msg = extEnv.sentMessages[0]
    expect(msg.type).toBe('TAB_ACTIVITY')
    expect(msg.tabTitle).toBe('microsoft/vscode')
    // Sanitized URL: query and hash stripped
    expect(msg.url).toBe('https://github.com/microsoft/vscode')

    // Feed message through Electron bridge to SQLite
    const fakeSocket = { destroyed: false, write: () => true } as unknown as net.Socket
    bridge.handleMessage(fakeSocket, msg)

    const saved = repository.findAll({ sourceType: 'browser' })
    expect(saved.length).toBe(1)
    expect(saved[0].sourceType).toBe('browser')
    expect(saved[0].tabTitle).toBe('microsoft/vscode')
    expect(saved[0].url).toBe('https://github.com/microsoft/vscode')
  })

  it('2. Captures tab switches and creates distinct browser activity records', async () => {
    monitoring.startMonitoring()
    authorizeChromeForeground()
    extEnv.handleDesktopMessage({ type: 'MONITORING_STATE', enabled: true })

    extEnv.setTab(1, 'https://react.dev', 'React Documentation', true)
    await extEnv.queryAndSendActiveTab('init')

    extEnv.setTab(2, 'https://typescriptlang.org', 'TypeScript Language', false)
    extEnv.setTab(3, 'https://vite.dev', 'Vite Next Generation Frontend Tooling', false)

    // Switch to tab 2
    await extEnv.triggerTabSwitch(2)
    // Switch to tab 3
    await extEnv.triggerTabSwitch(3)

    expect(extEnv.sentMessages.length).toBe(3)

    // Process all through Electron bridge
    const fakeSocket = { destroyed: false, write: () => true } as unknown as net.Socket
    for (const m of extEnv.sentMessages) {
      bridge.handleMessage(fakeSocket, m)
    }

    const saved = repository.findAll({ sourceType: 'browser' })
    expect(saved.length).toBe(3)
    // Ordered newest first
    expect(saved[0].tabTitle).toBe('Vite Next Generation Frontend Tooling')
    expect(saved[1].tabTitle).toBe('TypeScript Language')
    expect(saved[2].tabTitle).toBe('React Documentation')

    // First two sessions should have ended_at timestamps
    expect(saved[1].endedAt).not.toBeNull()
    expect(saved[2].endedAt).not.toBeNull()
    // Current active session has ended_at as null
    expect(saved[0].endedAt).toBeNull()
  })

  it('3. Captures URL navigation changes on the active tab', async () => {
    monitoring.startMonitoring()
    extEnv.handleDesktopMessage({ type: 'MONITORING_STATE', enabled: true })

    extEnv.setTab(10, 'https://news.ycombinator.com', 'Hacker News', true)
    await extEnv.queryAndSendActiveTab('init')

    // User clicks link navigating to article
    await extEnv.triggerTabUpdate(10, {
      url: 'https://news.ycombinator.com/item?id=99999#comments',
      title: 'Show HN: ResumeCue'
    })

    expect(extEnv.sentMessages.length).toBe(2)
    expect(extEnv.sentMessages[1].url).toBe('https://news.ycombinator.com/item')
    expect(extEnv.sentMessages[1].tabTitle).toBe('Show HN: ResumeCue')
  })

  it('4. Captures active tab when Chrome window gains focus', async () => {
    monitoring.startMonitoring()
    extEnv.handleDesktopMessage({ type: 'MONITORING_STATE', enabled: true })

    extEnv.setTab(20, 'https://stackoverflow.com/questions/123', 'Stack Overflow Question', true, 2)

    // Focus window 2
    await extEnv.triggerWindowFocus(2)

    expect(extEnv.sentMessages.length).toBe(1)
    expect(extEnv.sentMessages[0].tabTitle).toBe('Stack Overflow Question')
    expect(extEnv.sentMessages[0].url).toBe('https://stackoverflow.com/questions/123')
  })

  it('5. Prevents duplicate browser sessions for identical tab events', async () => {
    monitoring.startMonitoring()
    extEnv.handleDesktopMessage({ type: 'MONITORING_STATE', enabled: true })

    extEnv.setTab(30, 'https://electronjs.org', 'Electron Framework', true)
    await extEnv.queryAndSendActiveTab('init')

    // Simulate multiple events fired for the same tab (e.g. status loading, status complete)
    await extEnv.triggerTabUpdate(30, { status: 'complete' })
    await extEnv.triggerTabUpdate(30, { title: 'Electron Framework' })
    await extEnv.queryAndSendActiveTab('focus')

    // Only one message should have been transmitted
    expect(extEnv.sentMessages.length).toBe(1)
  })

  it('6. Rejects all browser activity while master monitoring is OFF', async () => {
    expect(monitoring.isMonitoringActive()).toBe(false)
    extEnv.handleDesktopMessage({ type: 'MONITORING_STATE', enabled: false })

    extEnv.setTab(40, 'https://sensitive-company-intranet.local', 'Confidential Project', true)

    // Trigger tab switch
    await extEnv.triggerTabSwitch(40)
    expect(extEnv.sentMessages.length).toBe(0)

    // Even if an external rogue payload arrives at the bridge
    const fakeSocket = {
      destroyed: false,
      write: vi.fn()
    } as unknown as net.Socket

    bridge.handleMessage(fakeSocket, {
      type: 'TAB_ACTIVITY',
      tabTitle: 'Confidential Project',
      url: 'https://sensitive-company-intranet.local',
      browserName: 'Google Chrome',
      timestamp: new Date().toISOString()
    })

    // Verify zero records were saved
    const saved = repository.findAll()
    expect(saved.length).toBe(0)
    expect(activityService.currentBrowserSession).toBeNull()

    // Verify rejection response was sent back to client
    expect(fakeSocket.write).toHaveBeenCalled()
  })

  it('7. Finalizes active browser session when extension disconnects', () => {
    monitoring.startMonitoring()
    authorizeChromeForeground()

    activityService.setExtensionConnected(true)
    const session = activityService.recordBrowserActivity({
      browserName: 'Google Chrome',
      tabTitle: 'Working Doc',
      url: 'https://docs.google.com/doc1'
    })

    expect(session).not.toBeNull()
    expect(activityService.currentBrowserSession).not.toBeNull()

    // Extension disconnects
    activityService.setExtensionConnected(false)

    expect(activityService.currentBrowserSession).toBeNull()
    const closed = repository.findById(session!.id)
    expect(closed?.endedAt).not.toBeNull()
  })

  it('8. Successfully filters browser records in SQLite repository', () => {
    // Insert mixed sessions
    repository.createSession({
      sourceType: 'desktop',
      applicationName: 'VS Code',
      processName: 'Code.exe',
      processId: 100,
      executablePath: null,
      windowTitle: 'editor.ts',
      browserName: null,
      tabTitle: null,
      url: null,
      startedAt: '2026-11-09T12:00:00Z',
      endedAt: '2026-11-09T12:10:00Z'
    })

    repository.createSession({
      sourceType: 'browser',
      applicationName: 'Google Chrome',
      processName: 'chrome.exe',
      processId: null,
      executablePath: null,
      windowTitle: 'Vite Guide',
      browserName: 'Google Chrome',
      tabTitle: 'Vite Guide',
      url: 'https://vite.dev',
      startedAt: '2026-11-09T12:10:00Z',
      endedAt: null
    })

    const all = repository.findAll()
    expect(all.length).toBe(2)

    const browserOnly = repository.findAll({ sourceType: 'browser' })
    expect(browserOnly.length).toBe(1)
    expect(browserOnly[0].sourceType).toBe('browser')
    expect(browserOnly[0].url).toBe('https://vite.dev')

    const desktopOnly = repository.findAll({ sourceType: 'desktop' })
    expect(desktopOnly.length).toBe(1)
    expect(desktopOnly[0].sourceType).toBe('desktop')
  })
})

describe('RezPad Companion MV3 background.js Real Script Tests', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('9. Reconnects cleanly on MV3 wake while preserving Monitoring OFF and query-string stripping', async () => {
    vi.useFakeTimers()
    const bgPath = resolve(__dirname, '../../extensions/chrome/background.js')
    const bgSource = readFileSync(bgPath, 'utf8')

    type Listener = (...args: unknown[]) => unknown
    const listeners = {
      activated: [] as Listener[],
      updated: [] as Listener[],
      focusChanged: [] as Listener[],
      startup: [] as Listener[]
    }

    const ports: Array<{
      sent: Array<Record<string, unknown>>
      onMessageListeners: Listener[]
      onDisconnectListeners: Listener[]
    }> = []

    const sandbox = {
      console: { log: vi.fn(), error: vi.fn(), warn: vi.fn() },
      Date,
      URL,
      setTimeout,
      clearTimeout,
      chrome: {
        tabs: {
          onActivated: { addListener: (fn: Listener) => listeners.activated.push(fn) },
          onUpdated: { addListener: (fn: Listener) => listeners.updated.push(fn) },
          query: vi.fn(async () => [
            {
              id: 7,
              active: true,
              url: 'https://docs.example.com/guide?token=secret#section',
              title: 'Engineering Guide'
            }
          ]),
          get: vi.fn(async () => ({
            id: 7,
            active: true,
            url: 'https://docs.example.com/guide?token=secret#section',
            title: 'Engineering Guide'
          }))
        },
        windows: {
          WINDOW_ID_NONE: -1,
          onFocusChanged: { addListener: (fn: Listener) => listeners.focusChanged.push(fn) }
        },
        runtime: {
          lastError: null as { message: string } | null,
          onStartup: { addListener: (fn: Listener) => listeners.startup.push(fn) },
          onInstalled: { addListener: vi.fn() },
          connectNative: vi.fn(() => {
            const port = {
              sent: [] as Array<Record<string, unknown>>,
              onMessageListeners: [] as Listener[],
              onDisconnectListeners: [] as Listener[],
              postMessage: (msg: Record<string, unknown>) => {
                port.sent.push(msg)
              },
              onMessage: {
                addListener: (fn: Listener) => port.onMessageListeners.push(fn)
              },
              onDisconnect: {
                addListener: (fn: Listener) => port.onDisconnectListeners.push(fn)
              }
            }
            ports.push(port)
            return port
          })
        }
      }
    }

    vm.runInNewContext(bgSource, sandbox)

    expect(sandbox.chrome.runtime.connectNative).toHaveBeenCalledTimes(1)
    expect(ports[0].sent).toEqual([{ type: 'GET_STATE' }])

    // Simulate desktop disconnected immediately after initial startup attempt
    ports[0].onDisconnectListeners.forEach((fn) => fn())

    // Simulate MV3 wake >2s later when user activates a tab while monitoring is still OFF
    vi.advanceTimersByTime(2500)
    await listeners.activated[0]({ tabId: 7, windowId: 1 })

    // Should reconnect lazily and ask GET_STATE, without leaking any TAB_ACTIVITY
    expect(sandbox.chrome.runtime.connectNative).toHaveBeenCalledTimes(2)
    expect(sandbox.chrome.tabs.get).not.toHaveBeenCalled()
    expect(ports[1].sent).toEqual([{ type: 'GET_STATE' }])

    // Now desktop turns monitoring ON -> background queries active tab and strips ?token & #section
    ports[1].onMessageListeners.forEach((fn) =>
      fn({ type: 'MONITORING_STATE', enabled: true, standby: false })
    )
    for (let i = 0; i < 10; i++) {
      await Promise.resolve()
    }

    const tabMsgs = ports[1].sent.filter((m) => m.type === 'TAB_ACTIVITY')
    expect(tabMsgs).toHaveLength(1)
    expect(tabMsgs[0].url).toBe('https://docs.example.com/guide')
    expect(tabMsgs[0].tabTitle).toBe('Engineering Guide')

    // Entering standby suppresses tab reporting immediately
    ports[1].onMessageListeners.forEach((fn) => fn({ type: 'MONITORING_STANDBY', standby: true }))
    await listeners.activated[0]({ tabId: 7, windowId: 1 })
    expect(sandbox.chrome.tabs.get).not.toHaveBeenCalled()
  })
})

