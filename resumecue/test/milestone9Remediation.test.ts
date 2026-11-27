import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import { join } from 'path'
import { tmpdir } from 'os'
import { existsSync, mkdirSync, rmSync } from 'fs'
import { randomUUID } from 'crypto'
import React, { act } from 'react'
import { createRoot, Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'

const {
  mockPowerMonitor,
  MockNotification,
  mockIpcMain,
  mockBrowserWindow,
  mockApp,
  mockDialog,
  mockShell
} = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const powerMonitor = {
    getSystemIdleState: vi.fn(() => 'active' as const),
    getSystemIdleTime: vi.fn(() => 0),
    on: vi.fn(),
    removeListener: vi.fn()
  }

  class NotificationClass {
    public static isSupported = vi.fn(() => true)
    public title: string
    public body: string
    public silent: boolean
    public on = vi.fn()
    public show = vi.fn()

    constructor(options: { title: string; body: string; silent?: boolean }) {
      this.title = options.title
      this.body = options.body
      this.silent = Boolean(options.silent)
    }
  }

  return {
    mockPowerMonitor: powerMonitor,
    MockNotification: NotificationClass,
    mockIpcMain: {
      handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
        handlers.set(channel, handler)
      }),
      removeHandler: vi.fn((channel: string) => {
        handlers.delete(channel)
      })
    },
    mockBrowserWindow: {
      getAllWindows: vi.fn(() => [])
    },
    mockApp: {
      getVersion: vi.fn(() => '1.0.0'),
      getName: vi.fn(() => 'Reflow'),
      getPath: vi.fn((name: string) => join(tmpdir(), 'reflow-m9-remediation-userdata', name)),
      isPackaged: false,
      quit: vi.fn()
    },
    mockDialog: {
      showMessageBox: vi.fn(async () => ({ response: 0 })),
      showMessageBoxSync: vi.fn(() => 0),
      showSaveDialog: vi.fn(async () => ({ canceled: true })),
      showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] }))
    },
    mockShell: {
      openExternal: vi.fn(async () => undefined)
    }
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
import { ContextRecoveryService } from '../src/main/services/contextRecoveryService'
import { CheckpointService } from '../src/main/services/checkpointService'
import { AttachmentService } from '../src/main/services/attachmentService'
import {
  SessionReconstructionService,
  WORK_SESSION_LOOKUP_POLICY
} from '../src/main/services/sessionReconstructionService'
import {
  formatDuration,
  formatDurationMs
} from '../src/renderer/src/utils/dateFormat'
import { RecoveryBanner } from '../src/renderer/src/components/RecoveryBanner'
import { ActivityView } from '../src/renderer/src/components/ActivityView'
import {
  ActivitySession,
  RecoveryContext,
  RecoveryHistoryEntry,
  WorkSession
} from '../src/shared/types'

function isoAt(baseMs: number, offsetMs: number): string {
  return new Date(baseMs + offsetMs).toISOString()
}

function insertHistoricalCheckpoint(
  db: Database.Database,
  options: {
    id?: string
    content: string
    createdAt: string
    workSessionId?: string | null
  }
): string {
  const id = options.id || `cp-${randomUUID()}`
  db.prepare(
    `INSERT INTO checkpoints (id, content, created_at, updated_at, work_session_id)
     VALUES (?, ?, ?, ?, ?)`
  ).run(id, options.content, options.createdAt, options.createdAt, options.workSessionId ?? null)
  return id
}

function createDeferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (err: Error) => void
} {
  let resolve!: (value: T) => void
  let reject!: (err: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/**
 * Lightweight, isolated DOM harness allowing React 19 createRoot + act + click events
 * to execute inside the Node Vitest environment without adding npm test dependencies.
 */
interface ListenerEntry {
  fn: (ev: MiniEvent) => void
  capture: boolean
}

class MiniEvent {
  public type: string
  public bubbles: boolean
  public cancelable: boolean
  public defaultPrevented = false
  public propagationStopped = false
  public target: MiniNode | null = null
  public currentTarget: MiniNode | null = null

  constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean }) {
    this.type = type
    this.bubbles = Boolean(init?.bubbles)
    this.cancelable = Boolean(init?.cancelable)
  }

  public preventDefault(): void {
    if (this.cancelable) this.defaultPrevented = true
  }

  public stopPropagation(): void {
    this.propagationStopped = true
  }
}

class MiniNode {
  public nodeType: number
  public nodeName: string
  public ownerDocument: MiniDocument
  public parentNode: MiniNode | null = null
  public childNodes: MiniNode[] = []
  public listeners = new Map<string, ListenerEntry[]>()

  constructor(nodeType: number, nodeName: string, ownerDocument: MiniDocument) {
    this.nodeType = nodeType
    this.nodeName = nodeName
    this.ownerDocument = ownerDocument
  }

  public get parentElement(): MiniElement | null {
    return this.parentNode instanceof MiniElement ? this.parentNode : null
  }

  public get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null
  }

  public get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null
  }

  public get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null
  }

  public get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null
  }

  public get children(): MiniElement[] {
    return this.childNodes.filter((n): n is MiniElement => n instanceof MiniElement)
  }

  public get textContent(): string {
    return this.childNodes.map((n) => n.textContent).join('')
  }

  public set textContent(val: string) {
    for (const child of [...this.childNodes]) {
      this.removeChild(child)
    }
    if (val !== '' && val !== null && val !== undefined) {
      this.appendChild(new MiniText(String(val), this.ownerDocument))
    }
  }

  public appendChild(child: MiniNode): MiniNode {
    return this.insertBefore(child, null)
  }

  public insertBefore(child: MiniNode, ref: MiniNode | null): MiniNode {
    if (child.nodeType === 11) {
      for (const fragChild of [...child.childNodes]) {
        this.insertBefore(fragChild, ref)
      }
      return child
    }
    if (child.parentNode) {
      child.parentNode.removeChild(child)
    }
    child.parentNode = this
    if (ref === null) {
      this.childNodes.push(child)
    } else {
      const idx = this.childNodes.indexOf(ref)
      if (idx >= 0) this.childNodes.splice(idx, 0, child)
      else this.childNodes.push(child)
    }
    return child
  }

  public removeChild(child: MiniNode): MiniNode {
    const idx = this.childNodes.indexOf(child)
    if (idx >= 0) {
      this.childNodes.splice(idx, 1)
      child.parentNode = null
    }
    return child
  }

  public contains(other: MiniNode | null): boolean {
    let cur = other
    while (cur) {
      if (cur === this) return true
      cur = cur.parentNode
    }
    return false
  }

  public addEventListener(
    type: string,
    fn: (ev: MiniEvent) => void,
    options?: boolean | { capture?: boolean }
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const list = this.listeners.get(type) || []
    list.push({ fn, capture })
    this.listeners.set(type, list)
  }

  public removeEventListener(
    type: string,
    fn: (ev: MiniEvent) => void,
    options?: boolean | { capture?: boolean }
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const list = this.listeners.get(type) || []
    this.listeners.set(
      type,
      list.filter((entry) => entry.fn !== fn || entry.capture !== capture)
    )
  }

  public dispatchEvent(event: MiniEvent): boolean {
    event.target = this
    const chain: MiniNode[] = [this]
    let cur: MiniNode | null = this.parentNode
    while (cur) {
      chain.push(cur)
      cur = cur.parentNode
    }

    for (let i = chain.length - 1; i >= 0; i--) {
      if (event.propagationStopped) break
      const node = chain[i]
      event.currentTarget = node
      const entries = [...(node.listeners.get(event.type) || [])]
      for (const entry of entries) {
        if (entry.capture) entry.fn.call(node, event)
      }
    }

    if (event.bubbles) {
      for (let i = 0; i < chain.length; i++) {
        if (event.propagationStopped) break
        const node = chain[i]
        event.currentTarget = node
        const entries = [...(node.listeners.get(event.type) || [])]
        for (const entry of entries) {
          if (!entry.capture) entry.fn.call(node, event)
        }
      }
    }

    return !event.defaultPrevented
  }
}

class MiniText extends MiniNode {
  public data: string
  constructor(data: string, ownerDocument: MiniDocument) {
    super(3, '#text', ownerDocument)
    this.data = data
  }
  public get nodeValue(): string {
    return this.data
  }
  public set nodeValue(val: string) {
    this.data = String(val ?? '')
  }
  public override get textContent(): string {
    return this.data
  }
  public override set textContent(val: string) {
    this.data = String(val ?? '')
  }
}

class MiniComment extends MiniNode {
  public data: string
  constructor(data: string, ownerDocument: MiniDocument) {
    super(8, '#comment', ownerDocument)
    this.data = data
  }
}

class MiniDocumentFragment extends MiniNode {
  constructor(ownerDocument: MiniDocument) {
    super(11, '#document-fragment', ownerDocument)
  }
}

class MiniElement extends MiniNode {
  public tagName: string
  public namespaceURI: string | null = 'http://www.w3.org/1999/xhtml'
  public attributes = new Map<string, string>()
  public style: Record<string, string> = {}
  public dataset: Record<string, string> = {}
  public value = ''
  public disabled = false
  public checked = false
  public type = ''

  constructor(tagName: string, ownerDocument: MiniDocument) {
    super(1, tagName.toUpperCase(), ownerDocument)
    this.tagName = tagName.toUpperCase()
  }

  public get className(): string {
    return this.attributes.get('class') || ''
  }

  public set className(val: string) {
    this.attributes.set('class', val)
  }

  public setAttribute(name: string, val: string): void {
    const str = String(val)
    this.attributes.set(name, str)
    if (name === 'disabled') this.disabled = true
    if (name === 'value') this.value = str
    if (name === 'type') this.type = str
  }

  public setAttributeNS(_ns: string | null, name: string, val: string): void {
    this.setAttribute(name, val)
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name)
    if (name === 'disabled') this.disabled = false
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  public hasAttribute(name: string): boolean {
    return this.attributes.has(name)
  }

  public set innerHTML(val: string) {
    if (val === '') {
      for (const c of [...this.childNodes]) {
        this.removeChild(c)
      }
    }
  }

  public get innerHTML(): string {
    return this.textContent
  }

  public click(): void {
    if (this.disabled) return
    this.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }))
  }

  public focus(): void {
    // no-op for headless tests
  }

  public queryAll(predicate: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = []
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        if (predicate(child)) out.push(child)
        out.push(...child.queryAll(predicate))
      }
    }
    return out
  }
}

class MiniDocument extends MiniNode {
  public documentElement: MiniElement
  public body: MiniElement
  public head: MiniElement
  public defaultView: unknown = null
  public activeElement: MiniElement | null = null

  constructor() {
    super(9, '#document', null as unknown as MiniDocument)
    this.ownerDocument = this
    this.documentElement = new MiniElement('html', this)
    this.head = new MiniElement('head', this)
    this.body = new MiniElement('body', this)
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)
    this.appendChild(this.documentElement)
  }

  public createElement(tag: string): MiniElement {
    return new MiniElement(tag, this)
  }

  public createElementNS(_ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this)
  }

  public createTextNode(text: string): MiniText {
    return new MiniText(text, this)
  }

  public createComment(text: string): MiniComment {
    return new MiniComment(text, this)
  }

  public createDocumentFragment(): MiniDocumentFragment {
    return new MiniDocumentFragment(this)
  }
}

function findButtonByText(container: MiniElement, label: string): MiniElement | undefined {
  return container
    .queryAll((el) => el.tagName === 'BUTTON' && el.textContent.trim() === label)
    .at(0)
}

function findElementsByClass(container: MiniElement, className: string): MiniElement[] {
  return container.queryAll((el) => el.className.split(/\s+/).includes(className))
}

describe('Milestone 9 Final Remediation Verification Suite', () => {
  describe('1. Shared Duration Formatter & Banner / ActivityView Consistency', () => {
    it('formats sub-minute, minute, hour, zero, negative, null, and invalid inputs accurately', () => {
      expect(formatDurationMs(0)).toBe('0s')
      expect(formatDurationMs(400)).toBe('0s')
      expect(formatDurationMs(12_000)).toBe('12s')
      expect(formatDurationMs(59_999)).toBe('59s')
      expect(formatDurationMs(60_000)).toBe('1m')
      expect(formatDurationMs(2_700_000)).toBe('45m')
      expect(formatDurationMs(2_705_000)).toBe('45m 5s')
      expect(formatDurationMs(3_600_000)).toBe('1h')
      expect(formatDurationMs(5_400_000)).toBe('1h 30m')

      expect(formatDurationMs(-5_000)).toBe('0s')
      expect(formatDurationMs(null)).toBe('0s')
      expect(formatDurationMs(undefined)).toBe('0s')
      expect(formatDurationMs(Number.NaN)).toBe('0s')
      expect(formatDurationMs(Number.POSITIVE_INFINITY)).toBe('0s')

      expect(formatDuration('not-a-date', '2026-11-11T10:00:00.000Z')).toBe('0s')
      expect(formatDuration('2026-11-11T10:05:00.000Z', '2026-11-11T10:00:00.000Z')).toBe('0s')
      expect(formatDuration('2026-11-11T10:00:00.000Z', '2026-11-11T10:45:00.000Z')).toBe('45m')
    })

    it('renders 45m instead of 2700s and 0s instead of 1s inside RecoveryBanner', () => {
      const ctxZero: RecoveryContext = {
        interruption: {
          id: 'int-1',
          reason: 'idle',
          startedAt: '2026-11-11T10:00:00.000Z',
          endedAt: '2026-11-11T10:05:00.000Z',
          durationMs: 300_000,
          createdAt: '2026-11-11T10:00:00.000Z',
          endedReason: 'returned'
        },
        formattedDuration: '5 minutes',
        checkpoint: null,
        lastDesktop: null,
        lastBrowser: {
          id: 'b-1',
          sourceType: 'browser',
          applicationName: 'Chrome',
          processName: 'chrome.exe',
          processId: 100,
          executablePath: null,
          windowTitle: null,
          browserName: 'Chrome',
          tabTitle: 'Docs',
          url: 'HTTPS://example.com/docs',
          startedAt: '2026-11-11T09:50:00.000Z',
          endedAt: '2026-11-11T09:55:00.000Z',
          createdAt: '2026-11-11T09:50:00.000Z',
          lastSeenAt: '2026-11-11T09:55:00.000Z'
        },
        workSession: {
          id: 'ws-45m',
          startedAt: '2026-11-11T09:15:00.000Z',
          endedAt: '2026-11-11T10:00:00.000Z',
          activeDurationMs: 2_700_000,
          activityCount: 4,
          desktopCount: 4,
          browserCount: 0,
          dominantApp: null,
          dominantBrowserTab: null,
          appsUsed: [],
          browserTabs: [],
          reconstructionNotes: []
        },
        reconstructedAt: '2026-11-11T10:05:01.000Z'
      }

      const html45m = renderToStaticMarkup(
        React.createElement(RecoveryBanner, {
          context: ctxZero,
          onDismiss: () => undefined,
          onViewCheckpoint: () => undefined,
          onNavigateToActivity: () => undefined
        })
      )
      expect(html45m).toContain('Active focus: <strong>45m</strong>')
      expect(html45m).not.toContain('2700s')
      expect(html45m).toContain('Reopen')

      const html0s = renderToStaticMarkup(
        React.createElement(RecoveryBanner, {
          context: {
            ...ctxZero,
            workSession: { ...ctxZero.workSession!, activeDurationMs: 0 }
          },
          onDismiss: () => undefined,
          onViewCheckpoint: () => undefined,
          onNavigateToActivity: () => undefined
        })
      )
      expect(html0s).toContain('Active focus: <strong>0s</strong>')
      expect(html0s).not.toContain('1s')
    })
  })

  describe('2. Interactive ActivityView Loading, Error, Empty, Retry, Race & Pagination Tests', () => {
    let savedGlobals: Record<string, unknown>
    let doc: MiniDocument
    let container: MiniElement
    let root: Root | null = null

    beforeEach(() => {
      savedGlobals = {
        window: (globalThis as Record<string, unknown>).window,
        document: (globalThis as Record<string, unknown>).document,
        Node: (globalThis as Record<string, unknown>).Node,
        Element: (globalThis as Record<string, unknown>).Element,
        HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
        Text: (globalThis as Record<string, unknown>).Text,
        Comment: (globalThis as Record<string, unknown>).Comment,
        Event: (globalThis as Record<string, unknown>).Event,
        IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT
      }

      doc = new MiniDocument()
      container = doc.createElement('div')
      doc.body.appendChild(container)

      const mockWin = {
        document: doc,
        Event: MiniEvent,
        HTMLIFrameElement: class MockIFrameElement extends MiniElement {},
        location: { href: 'http://localhost/' },
        resumeCue: undefined as unknown,
        addEventListener: () => undefined,
        removeEventListener: () => undefined
      }

      doc.defaultView = mockWin
      Object.assign(globalThis, {
        window: mockWin,
        document: doc,
        Node: MiniNode,
        Element: MiniElement,
        HTMLElement: MiniElement,
        Text: MiniText,
        Comment: MiniComment,
        Event: MiniEvent,
        IS_REACT_ACT_ENVIRONMENT: true
      })
    })

    afterEach(async () => {
      if (root) {
        await act(async () => {
          root!.unmount()
        })
        root = null
      }
      for (const [key, val] of Object.entries(savedGlobals)) {
        if (val === undefined) {
          delete (globalThis as Record<string, unknown>)[key]
        } else {
          (globalThis as Record<string, unknown>)[key] = val
        }
      }
    })

    function setupResumeCueMock(overrides?: Record<string, unknown>): Record<string, ReturnType<typeof vi.fn>> {
      const api = {
        getCurrentActivity: vi.fn(async () => ({
          isMonitoringActive: false,
          presenceState: 'monitoring-off',
          isExtensionConnected: false,
          currentDesktopSession: null,
          currentBrowserSession: null
        })),
        getInterruptions: vi.fn(async () => [
          {
            id: 'int-zero',
            reason: 'idle',
            startedAt: '2026-11-11T09:00:00.000Z',
            endedAt: '2026-11-11T09:00:00.000Z',
            durationMs: 0,
            createdAt: '2026-11-11T09:00:00.000Z',
            endedReason: 'returned'
          }
        ]),
        getActivitySessions: vi.fn(async () => [] as ActivitySession[]),
        getActivityCount: vi.fn(async () => 0),
        getWorkSessions: vi.fn(async () => [] as WorkSession[]),
        getRecoveryHistory: vi.fn(async () => ({ entries: [] as RecoveryHistoryEntry[], totalCount: 0 })),
        getRecoveryForInterruption: vi.fn(async () => null),
        dismissRecovery: vi.fn(async () => true),
        openSafeUrl: vi.fn(async () => true),
        onActivityUpdated: vi.fn(() => () => undefined),
        onExtensionStatusChanged: vi.fn(() => () => undefined),
        ...overrides
      }
      ;((globalThis as Record<string, unknown>).window as Record<string, unknown>).resumeCue = api
      return api
    }

    it('renders loading, formatted duration success, IPC error with Retry, and empty state separately for Work Sessions & Recovery History', async () => {
      const wsDeferred1 = createDeferred<WorkSession[]>()
      const wsDeferred2 = createDeferred<WorkSession[]>()
      let wsCall = 0
      const recDeferred = createDeferred<{ entries: RecoveryHistoryEntry[]; totalCount: number }>()

      const api = setupResumeCueMock({
        getWorkSessions: vi.fn(() => {
          wsCall++
          return wsCall === 1 ? wsDeferred1.promise : wsDeferred2.promise
        }),
        getRecoveryHistory: vi.fn(() => recDeferred.promise)
      })

      root = createRoot(container as unknown as Element)
      await act(async () => {
        root!.render(React.createElement(ActivityView, { isMonitoringActive: false }))
      })

      // Also expand Away History accordion to confirm 0s formatting instead of 1s
      const showHistoryBtn = container
        .queryAll((el) => el.tagName === 'BUTTON' && el.textContent.includes('Show History'))
        .at(0)
      expect(showHistoryBtn).toBeDefined()
      await act(async () => {
        showHistoryBtn!.click()
      })
      expect(container.textContent).toContain('0s')
      expect(container.textContent).not.toContain('1s')

      // Click Work Sessions tab -> Loading spinner visible while IPC is pending
      const workSessionsTab = findButtonByText(container, 'Work Sessions')!
      await act(async () => {
        workSessionsTab.click()
      })
      expect(container.textContent).toContain('Reconstructing recent work sessions...')
      expect(findElementsByClass(container, 'loading-spinner').length).toBe(1)
      expect(container.textContent).not.toContain('No Reconstructed Work Sessions')

      // Reject Work Sessions IPC -> shows alert-box.error + Retry (distinct from empty state)
      await act(async () => {
        wsDeferred1.reject(new Error('SQLite read timeout'))
      })
      expect(findElementsByClass(container, 'error').length).toBe(1)
      expect(container.textContent).toContain('Failed to load work sessions:')
      expect(container.textContent).toContain('SQLite read timeout')
      expect(container.textContent).not.toContain('No Reconstructed Work Sessions')

      // Click Retry -> clears error and shows returned 45m session
      const retryBtn = findButtonByText(container, 'Retry')!
      expect(retryBtn).toBeDefined()
      await act(async () => {
        retryBtn.click()
      })
      await act(async () => {
        wsDeferred2.resolve([
          {
            id: 'ws-45m-1',
            startedAt: '2026-11-11T09:00:00.000Z',
            endedAt: '2026-11-11T09:45:00.000Z',
            activeDurationMs: 2_700_000,
            activityCount: 3,
            desktopCount: 3,
            browserCount: 0,
            dominantApp: {
              applicationName: 'Visual Studio Code',
              processName: 'Code.exe',
              windowTitle: 'Reflow',
              durationMs: 2_700_000
            },
            dominantBrowserTab: null,
            appsUsed: [],
            browserTabs: [],
            reconstructionNotes: []
          }
        ])
      })
      expect(api.getWorkSessions).toHaveBeenCalledTimes(2)
      expect(findElementsByClass(container, 'error').length).toBe(0)
      expect(container.textContent).toContain('Visual Studio Code')
      expect(container.textContent).toContain('45m')
      expect(container.textContent).not.toContain('2700s')

      // Empty Work Sessions response -> empty state without error banner
      api.getWorkSessions.mockResolvedValueOnce([])
      const refreshBtn = container.queryAll((el) => el.getAttribute('title') === 'Refresh view').at(0)!
      await act(async () => {
        refreshBtn.click()
      })
      expect(findElementsByClass(container, 'error').length).toBe(0)
      expect(container.textContent).toContain('No Reconstructed Work Sessions')

      // Switch to Recovery History tab -> loading, then error, then retry pagination success
      await act(async () => {
        findButtonByText(container, 'Recovery History')!.click()
      })
      expect(container.textContent).toContain('Loading recovery history...')
      await act(async () => {
        recDeferred.reject(new Error('History IPC error'))
      })
      expect(container.textContent).toContain('Failed to load recovery history:')
      expect(container.textContent).toContain('History IPC error')

      const sampleEntry: RecoveryHistoryEntry = {
        interruption: {
          id: 'rec-page-1',
          reason: 'locked',
          startedAt: '2026-11-11T08:00:00.000Z',
          endedAt: '2026-11-11T08:10:00.000Z',
          durationMs: 600_000,
          createdAt: '2026-11-11T08:00:00.000Z',
          endedReason: 'returned'
        },
        formattedDuration: '10 minutes',
        dismissedAt: null,
        endedReason: 'returned',
        workSessionSummary: null,
        associatedCheckpointsCount: 0,
        topCheckpointPreview: null,
        evidenceLevel: 'empty'
      }

      api.getRecoveryHistory.mockResolvedValue({ entries: [sampleEntry], totalCount: 20 })
      await act(async () => {
        findButtonByText(container, 'Retry')!.click()
      })
      expect(container.textContent).toContain('Away 10 minutes')
      const nextBtn = findButtonByText(container, 'Next')!
      await act(async () => {
        nextBtn.click()
      })
      expect(api.getRecoveryHistory).toHaveBeenLastCalledWith({
        limit: 15,
        offset: 15,
        includeDismissed: true
      })
    })

    it('surfaces Activity Log IPC errors distinctly and drops stale out-of-order async responses on rapid tab/filter switches', async () => {
      const slowLogFilterAll = createDeferred<ActivitySession[]>()
      const fastLogFilterDesktop = createDeferred<ActivitySession[]>()
      const slowWsDeferred = createDeferred<WorkSession[]>()
      let logCall = 0

      const api = setupResumeCueMock({
        getActivitySessions: vi.fn((filter?: { sourceType?: string }) => {
          logCall++
          if (filter?.sourceType === 'desktop') {
            return fastLogFilterDesktop.promise
          }
          if (logCall === 1) {
            return Promise.reject(new Error('Log DB read failed'))
          }
          return slowLogFilterAll.promise
        }),
        getWorkSessions: vi.fn(() => slowWsDeferred.promise),
        getRecoveryHistory: vi.fn(async () => ({
          entries: [
            {
              interruption: {
                id: 'rec-fast',
                reason: 'idle',
                startedAt: '2026-11-11T09:00:00.000Z',
                endedAt: '2026-11-11T09:05:00.000Z',
                durationMs: 300_000,
                createdAt: '2026-11-11T09:00:00.000Z',
                endedReason: 'returned'
              },
              formattedDuration: '5 minutes',
              dismissedAt: null,
              endedReason: 'returned',
              workSessionSummary: null,
              associatedCheckpointsCount: 0,
              topCheckpointPreview: null,
              evidenceLevel: 'empty'
            }
          ],
          totalCount: 1
        }))
      })

      root = createRoot(container as unknown as Element)
      await act(async () => {
        root!.render(React.createElement(ActivityView, { isMonitoringActive: true }))
      })

      // First load fails -> shows Activity Log error alert + Retry button, not empty state
      expect(container.textContent).toContain('Unable to load activity sessions:')
      expect(container.textContent).toContain('Log DB read failed')
      expect(container.textContent).not.toContain('No Activity Recorded Yet')

      // Trigger Retry (starts slowLogFilterAll), then immediately click Desktop filter (starts fastLogFilterDesktop)
      await act(async () => {
        findButtonByText(container, 'Retry')!.click()
      })
      await act(async () => {
        findButtonByText(container, 'Desktop')!.click()
      })

      // Newer filter resolves empty first
      await act(async () => {
        fastLogFilterDesktop.resolve([])
      })
      expect(container.textContent).toContain('No Activity Recorded Yet')

      // Older slow "All" request resolves later with a row -> MUST be dropped as stale
      await act(async () => {
        slowLogFilterAll.resolve([
          {
            id: 'stale-row',
            sourceType: 'browser',
            applicationName: 'Chrome',
            processName: 'chrome.exe',
            processId: 9,
            executablePath: null,
            windowTitle: null,
            browserName: 'Chrome',
            tabTitle: 'Should Be Ignored',
            url: 'https://stale.invalid',
            startedAt: '2026-11-11T09:00:00.000Z',
            endedAt: '2026-11-11T09:02:00.000Z',
            createdAt: '2026-11-11T09:00:00.000Z',
            lastSeenAt: '2026-11-11T09:02:00.000Z'
          }
        ])
      })
      expect(container.textContent).not.toContain('Should Be Ignored')

      // Rapid tab switch: Work Sessions (slow reject) -> immediately Recovery History (resolves fast)
      await act(async () => {
        findButtonByText(container, 'Work Sessions')!.click()
      })
      await act(async () => {
        findButtonByText(container, 'Recovery History')!.click()
      })
      expect(container.textContent).toContain('Away 5 minutes')

      // Late rejection of Work Sessions must NOT pollute Recovery History tab
      await act(async () => {
        slowWsDeferred.reject(new Error('Stale tab failure'))
      })
      expect(container.textContent).not.toContain('Stale tab failure')
      expect(container.textContent).toContain('Away 5 minutes')
      expect(api.getRecoveryHistory).toHaveBeenCalledTimes(1)
    })
  })

  describe('3. Desktop Item Exclusion Synchronization in ContextRecoveryService', () => {
    let testDir: string
    let db: Database.Database
    let activityRepo: ActivityRepository
    let checkpointRepo: CheckpointRepository
    let interruptionRepo: InterruptionRepository
    let preferencesRepo: PreferencesRepository
    let monitoringService: MonitoringService
    let recoveryService: ContextRecoveryService

    beforeEach(() => {
      testDir = join(tmpdir(), `reflow-m9-remed-excl-${randomUUID()}`)
      mkdirSync(testDir, { recursive: true })
      const dbPath = join(testDir, 'remed.db')
      db = new Database(dbPath)
      runMigrations(db, dbPath)

      activityRepo = new ActivityRepository(db)
      checkpointRepo = new CheckpointRepository(db)
      interruptionRepo = new InterruptionRepository(db)
      preferencesRepo = new PreferencesRepository(db)
      monitoringService = new MonitoringService()
      monitoringService.reset()

      recoveryService = new ContextRecoveryService({
        interruptionRepo,
        activityRepo,
        checkpointRepo,
        preferencesRepo,
        monitoring: monitoringService
      })
    })

    afterEach(() => {
      if (db?.open) db.close()
      if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true })
    })

    it('clears sole desktop evidence everywhere (lastDesktop, workSession, timeline, history) without deleting SQLite rows', () => {
      const base = Date.UTC(2026, 10, 11, 10, 0, 0)
      const vsCode = activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'Visual Studio Code',
        processName: 'Code.exe',
        processId: 101,
        executablePath: null,
        windowTitle: 'Sensitive Project',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: isoAt(base, 0),
        endedAt: isoAt(base, 15 * 60_000)
      })

      const inter = interruptionRepo.createPeriod({
        reason: 'locked',
        startedAt: isoAt(base, 15 * 60_000)
      })
      interruptionRepo.closePeriod(inter.id, isoAt(base, 25 * 60_000), 10 * 60_000, 'returned')

      const before = recoveryService.getRecoveryForInterruption(inter.id)!
      expect(before.lastDesktop?.applicationName).toBe('Visual Studio Code')
      expect(before.desktopSequence?.map((d) => d.sessionId)).toEqual([vsCode.id])
      expect(before.workSession?.dominantApp?.applicationName).toBe('Visual Studio Code')

      const updated = recoveryService.excludeRecoveryItem(inter.id, `desktop:${vsCode.id}`)!
      expect(updated.lastDesktop).toBeNull()
      expect(updated.desktopSequence).toEqual([])
      expect(updated.workSession?.dominantApp).toBeNull()
      expect(updated.workSession?.appsUsed).toEqual([])
      expect(updated.workSession?.desktopCount).toBe(0)
      expect(updated.workSession?.activityCount).toBe(0)

      const sessionTl = updated.timeline?.find((t) => t.kind === 'session_started')
      expect(sessionTl?.subtitle).toBe('Session activity hidden from recovery view')
      expect(sessionTl?.subtitle).not.toContain('Visual Studio Code')

      // Recovery History summary matches updated exclusion
      const history = recoveryService.getRecoveryHistory({ limit: 10, offset: 0 })
      expect(history.entries[0].workSessionSummary?.dominantAppName).toBeNull()

      // SQLite record preserved and exclusion persists on fresh load
      expect(activityRepo.count()).toBe(1)
      expect(recoveryService.getRecoveryForInterruption(inter.id)?.lastDesktop).toBeNull()
    })

    it('shifts dominantApp and lastDesktop to next desktop app and preserves browser/checkpoint context in mixed sessions', () => {
      const base = Date.UTC(2026, 10, 11, 11, 0, 0)
      const vsCode = activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'Visual Studio Code',
        processName: 'Code.exe',
        processId: 201,
        executablePath: null,
        windowTitle: 'main.ts',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: isoAt(base, 0),
        endedAt: isoAt(base, 10 * 60_000)
      })
      const terminal = activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'Windows Terminal',
        processName: 'WindowsTerminal.exe',
        processId: 202,
        executablePath: null,
        windowTitle: 'pwsh',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: isoAt(base, 10 * 60_000),
        endedAt: isoAt(base, 14 * 60_000)
      })
      const browser = activityRepo.createSession({
        sourceType: 'browser',
        applicationName: 'Google Chrome',
        processName: 'chrome.exe',
        processId: 203,
        executablePath: null,
        windowTitle: 'GitHub',
        browserName: 'Chrome',
        tabTitle: 'Reflow PR #12',
        url: 'https://github.com/org/reflow/pull/12',
        startedAt: isoAt(base, 11 * 60_000),
        endedAt: isoAt(base, 14 * 60_000)
      })

      insertHistoricalCheckpoint(db, {
        content: 'Before lock checkpoint',
        createdAt: isoAt(base, 13 * 60_000)
      })

      const inter = interruptionRepo.createPeriod({
        reason: 'idle',
        startedAt: isoAt(base, 15 * 60_000)
      })
      interruptionRepo.closePeriod(inter.id, isoAt(base, 20 * 60_000), 5 * 60_000, 'returned')

      // Exclude VS Code -> shifts dominantApp to Windows Terminal, keeps browser + checkpoint
      const step1 = recoveryService.excludeRecoveryItem(inter.id, `desktop:${vsCode.id}`)!
      expect(step1.lastDesktop?.applicationName).toBe('Windows Terminal')
      expect(step1.lastDesktop?.windowTitle).toBe('pwsh')
      expect(step1.desktopSequence?.map((d) => d.sessionId)).toEqual([terminal.id])
      expect(step1.workSession?.dominantApp?.applicationName).toBe('Windows Terminal')
      expect(step1.workSession?.desktopCount).toBe(1)
      expect(step1.lastBrowser?.url).toBe(browser.url)
      expect(step1.browserTabs?.length).toBe(1)
      expect(step1.associatedCheckpoints?.length).toBe(1)
      expect(step1.timeline?.find((t) => t.kind === 'session_started')?.subtitle).toBe(
        'Primary focus: Windows Terminal'
      )

      // Also exclude Terminal -> desktop cleared while browser tab & checkpoint remain
      const step2 = recoveryService.excludeRecoveryItem(inter.id, `desktop:${terminal.id}`)!
      expect(step2.lastDesktop).toBeNull()
      expect(step2.desktopSequence).toEqual([])
      expect(step2.workSession?.dominantApp).toBeNull()
      expect(step2.workSession?.dominantBrowserTab?.tabTitle).toBe('Reflow PR #12')
      expect(step2.lastBrowser?.url).toBe(browser.url)
      expect(step2.associatedCheckpoints?.length).toBe(1)
      expect(step2.timeline?.find((t) => t.kind === 'session_started')?.subtitle).toBe(
        'Primary browser focus: Reflow PR #12'
      )
      expect(activityRepo.count()).toBe(3)
      expect(checkpointRepo.findAll().length).toBe(1)
    })
  })

  describe('4. Per-Cluster Deduplication Attribution in SessionReconstructionService', () => {
    it('attributes duplicate counts strictly per cluster across multi-cluster histories', () => {
      const svc = new SessionReconstructionService()
      const base = Date.UTC(2026, 10, 11, 8, 0, 0)

      const makeDesktop = (
        id: string,
        app: string,
        title: string,
        startOffsetMs: number,
        endOffsetMs: number
      ): ActivitySession => ({
        id,
        sourceType: 'desktop',
        applicationName: app,
        processName: `${app}.exe`,
        processId: 500,
        executablePath: null,
        windowTitle: title,
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: isoAt(base, startOffsetMs),
        endedAt: isoAt(base, endOffsetMs),
        createdAt: isoAt(base, startOffsetMs),
        lastSeenAt: isoAt(base, endOffsetMs)
      })

      const rawSessions: ActivitySession[] = [
        // Cluster 0 (oldest): base app + 2 rapid duplicates within 2000ms -> 2 deduped
        makeDesktop('c0-1', 'Code', 'fileA.ts', 0, 120_000),
        makeDesktop('c0-2', 'Code', 'fileA.ts', 120_500, 180_000),
        makeDesktop('c0-3', 'Code', 'fileA.ts', 181_000, 240_000),

        // > 20 minute idle gap before Cluster 1
        // Cluster 1 (middle): 1 duplicate -> 1 deduped
        makeDesktop('c1-1', 'Figma', 'Mockup', 30 * 60_000, 35 * 60_000),
        makeDesktop('c1-2', 'Figma', 'Mockup', 35 * 60_000 + 800, 40 * 60_000),

        // > 20 minute idle gap before Cluster 2
        // Cluster 2 (newest): clean distinct events -> 0 deduped
        makeDesktop('c2-1', 'Terminal', 'vitest', 65 * 60_000, 70 * 60_000),
        makeDesktop('c2-2', 'Notepad', 'Notes.txt', 71 * 60_000, 75 * 60_000)
      ]

      const newestFirst = svc.reconstructWorkSessions(rawSessions, [], { newestFirst: true })
      expect(newestFirst).toHaveLength(3)

      const [c2, c1, c0] = newestFirst.map((b) => b.workSession)
      expect(c2.deduplicatedEventsCount).toBe(0)
      expect(c2.reconstructionNotes.some((n) => n.includes('duplicate') || n.includes('coalesced'))).toBe(
        false
      )

      expect(c1.deduplicatedEventsCount).toBe(1)
      expect(c1.reconstructionNotes.some((n) => n.includes('1 '))).toBe(true)

      expect(c0.deduplicatedEventsCount).toBe(2)
      expect(c0.reconstructionNotes.some((n) => n.includes('2 '))).toBe(true)
    })
  })

  describe('5. Unified Checkpoint Lookback & Cross-Session / Cross-Interruption Isolation', () => {
    let testDir: string
    let db: Database.Database
    let activityRepo: ActivityRepository
    let checkpointRepo: CheckpointRepository
    let interruptionRepo: InterruptionRepository
    let preferencesRepo: PreferencesRepository
    let monitoringService: MonitoringService
    let checkpointService: CheckpointService
    let recoveryService: ContextRecoveryService

    beforeEach(() => {
      testDir = join(tmpdir(), `reflow-m9-remed-cp-${randomUUID()}`)
      mkdirSync(testDir, { recursive: true })
      const dbPath = join(testDir, 'cp-policy.db')
      db = new Database(dbPath)
      runMigrations(db, dbPath)

      activityRepo = new ActivityRepository(db)
      checkpointRepo = new CheckpointRepository(db)
      interruptionRepo = new InterruptionRepository(db)
      preferencesRepo = new PreferencesRepository(db)
      monitoringService = new MonitoringService()
      monitoringService.reset()

      checkpointService = new CheckpointService(
        checkpointRepo,
        monitoringService,
        new AttachmentService()
      )
      recoveryService = new ContextRecoveryService({
        interruptionRepo,
        activityRepo,
        checkpointRepo,
        preferencesRepo,
        monitoring: monitoringService
      })
    })

    afterEach(() => {
      vi.useRealTimers()
      if (db?.open) db.close()
      if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true })
    })

    it('derives identical workSessionId across >60m continuous sessions and honors the 10m idle boundary', async () => {
      vi.useFakeTimers()
      const nowMs = Date.UTC(2026, 10, 11, 14, 0, 0)
      vi.setSystemTime(nowMs)
      monitoringService.startMonitoring()

      // Build a continuous 95-minute work session (beyond legacy 60m lookback) ending at -2m
      for (let i = 0; i < 10; i++) {
        const startOffset = -95 * 60_000 + i * 9 * 60_000
        const endOffset = i === 9 ? -2 * 60_000 : startOffset + 8 * 60_000
        activityRepo.createSession({
          sourceType: 'desktop',
          applicationName: 'Code',
          processName: 'Code.exe',
          processId: 700,
          executablePath: null,
          windowTitle: `Task ${i}`,
          browserName: null,
          tabTitle: null,
          url: null,
          startedAt: isoAt(nowMs, startOffset),
          endedAt: isoAt(nowMs, endOffset)
        })
      }

      const activeIdAtSave = recoveryService.getActiveWorkSessionId(new Date(nowMs).toISOString())
      const cp = await checkpointService.createCheckpoint('Working across >60m continuous session')
      expect(activeIdAtSave).toBeTruthy()
      expect(cp.workSessionId).toBe(activeIdAtSave)

      const inter = interruptionRepo.createPeriod({
        reason: 'idle',
        startedAt: new Date(nowMs).toISOString()
      })
      interruptionRepo.closePeriod(inter.id, isoAt(nowMs, 5 * 60_000), 5 * 60_000, 'returned')
      const ctx = recoveryService.getRecoveryForInterruption(inter.id)!
      expect(ctx.workSession?.id).toBe(cp.workSessionId)
      expect(ctx.associatedCheckpoints?.find((c) => c.checkpoint.id === cp.id)?.relationship).toBe(
        'direct'
      )

      // Exact 10m boundary test
      const almostExpiredIso = isoAt(
        nowMs,
        -2 * 60_000 + WORK_SESSION_LOOKUP_POLICY.ACTIVE_SESSION_MAX_IDLE_GAP_MS - 1_000
      )
      expect(recoveryService.getActiveWorkSessionId(almostExpiredIso)).toBe(activeIdAtSave)

      const expiredMs =
        nowMs - 2 * 60_000 + WORK_SESSION_LOOKUP_POLICY.ACTIVE_SESSION_MAX_IDLE_GAP_MS + 1_000
      vi.setSystemTime(expiredMs)
      expect(recoveryService.getActiveWorkSessionId(new Date(expiredMs).toISOString())).toBeNull()
      const cpAfterIdle = await checkpointService.createCheckpoint('Saved after 10m1s idle gap')
      expect(cpAfterIdle.workSessionId).toBeNull()
    })

    it('prevents cross-session and cross-interruption false linking, preserves explicit links, and distinguishes stale nearby vs no-activity 24h fallback', () => {
      const base = Date.UTC(2026, 10, 11, 16, 0, 0)

      // 1. Interruption 1 occurred at base - 90m; cpBeforeInt1 was saved at base - 100m
      const int1 = interruptionRepo.createPeriod({
        reason: 'locked',
        startedAt: isoAt(base, -90 * 60_000)
      })
      interruptionRepo.closePeriod(int1.id, isoAt(base, -85 * 60_000), 5 * 60_000, 'returned')

      const cpBeforeInt1 = insertHistoricalCheckpoint(db, {
        content: 'Belongs before interruption 1',
        createdAt: isoAt(base, -100 * 60_000)
      })
      const cpBetweenInt1AndInt2 = insertHistoricalCheckpoint(db, {
        content: 'Created after int1 with no activity recorded yet',
        createdAt: isoAt(base, -20 * 60_000)
      })

      // Later interruption 2 has NO activity rows recorded since int1 -> 24h fallback must still isolate int1
      const int2 = interruptionRepo.createPeriod({
        reason: 'idle',
        startedAt: isoAt(base, 0)
      })
      interruptionRepo.closePeriod(int2.id, isoAt(base, 5 * 60_000), 5 * 60_000, 'returned')

      const int2Ctx = recoveryService.getRecoveryForInterruption(int2.id)!
      const int2Ids = int2Ctx.associatedCheckpoints?.map((c) => c.checkpoint.id) || []
      expect(int2Ids).not.toContain(cpBeforeInt1)
      expect(int2Ids).toContain(cpBetweenInt1AndInt2)
      expect(
        int2Ctx.associatedCheckpoints?.find((c) => c.checkpoint.id === cpBetweenInt1AndInt2)
          ?.relationship
      ).toBe('nearby')

      // 2. Stale activity session 3h before int3 (>2h stale) + checkpoints testing explicit / other / stale nearby
      const staleBase = Date.UTC(2026, 10, 11, 22, 0, 0)
      activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'Code',
        processName: 'Code.exe',
        processId: 888,
        executablePath: null,
        windowTitle: 'Old Session',
        browserName: null,
        tabTitle: null,
        url: null,
        startedAt: isoAt(staleBase, -200 * 60_000),
        endedAt: isoAt(staleBase, -180 * 60_000)
      })
      const int3 = interruptionRepo.createPeriod({
        reason: 'suspend',
        startedAt: isoAt(staleBase, 0)
      })
      interruptionRepo.closePeriod(int3.id, isoAt(staleBase, 10 * 60_000), 10 * 60_000, 'returned')

      const expectedBundleId = recoveryService.getRecoveryForInterruption(int3.id)!.workSession!.id

      // Explicit match (kept as direct), mismatched explicit work_session_id (excluded), and unlinked 5m-ago checkpoint (nearby, NOT false direct)
      const cpExplicitMatch = insertHistoricalCheckpoint(db, {
        content: 'Explicit session match',
        createdAt: isoAt(staleBase, -190 * 60_000),
        workSessionId: expectedBundleId
      })
      const cpOtherSession = insertHistoricalCheckpoint(db, {
        content: 'Explicitly tied to another session',
        createdAt: isoAt(staleBase, -185 * 60_000),
        workSessionId: 'ws-completely-different'
      })
      const cpStaleNearby = insertHistoricalCheckpoint(db, {
        content: 'Saved long after stale session ended',
        createdAt: isoAt(staleBase, -5 * 60_000),
        workSessionId: null
      })

      const int3Ctx = recoveryService.getRecoveryForInterruption(int3.id)!
      const assocMap = new Map(
        (int3Ctx.associatedCheckpoints || []).map((a) => [a.checkpoint.id, a.relationship])
      )
      expect(assocMap.get(cpExplicitMatch)).toBe('direct')
      expect(assocMap.has(cpOtherSession)).toBe(false)
      expect(assocMap.get(cpStaleNearby)).toBe('nearby')
    })
  })
})

