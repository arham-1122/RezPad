import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { join } from 'path'
import { tmpdir } from 'os'
import { unlinkSync, existsSync, mkdirSync } from 'fs'
import { randomUUID } from 'crypto'
import { ActivityRepository } from '../src/main/database/activityRepository'
import { runMigrations } from '../src/main/database/migrations'
import { ActivityService } from '../src/main/services/activityService'
import {
  MonitoringService,
  PrivacyGateError
} from '../src/main/services/monitoringService'
import {
  NativeHostBridge,
  sanitizeUrl
} from '../src/main/services/nativeHostBridge'
import * as net from 'net'

describe('Milestone 3: Chrome Extension Privacy & Native Host Protocol', () => {
  let tempDbPath: string
  let db: Database.Database
  let repository: ActivityRepository
  let monitoring: MonitoringService
  let activityService: ActivityService
  let bridge: NativeHostBridge

  beforeEach(() => {
    const tempDir = join(tmpdir(), 'resumecue-ext-test')
    mkdirSync(tempDir, { recursive: true })
    tempDbPath = join(tempDir, `test-ext-${randomUUID()}.db`)

    db = new Database(tempDbPath)
    runMigrations(db)
    repository = new ActivityRepository(db)
    monitoring = new MonitoringService()
    activityService = new ActivityService(repository, monitoring)
    bridge = new NativeHostBridge(monitoring, activityService)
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

  describe('1. URL Sanitization for Privacy', () => {
    it('strips query parameters from standard URLs', () => {
      const raw = 'https://github.com/org/repo/pull/123?tab=files&author=alice'
      expect(sanitizeUrl(raw)).toBe('https://github.com/org/repo/pull/123')
    })

    it('strips hash fragments from standard URLs', () => {
      const raw = 'https://docs.google.com/document/d/xyz#heading=h.123'
      expect(sanitizeUrl(raw)).toBe('https://docs.google.com/document/d/xyz')
    })

    it('strips both query parameters and hash fragments', () => {
      const raw = 'https://example.com/path?key=secret_token&user=42#overview'
      expect(sanitizeUrl(raw)).toBe('https://example.com/path')
    })

    it('masks internal Chrome URLs to prevent exposing user local extension IDs', () => {
      expect(sanitizeUrl('chrome://extensions/?id=abc')).toBe('chrome://internal')
      expect(sanitizeUrl('chrome-extension://mckmebgbfmfijinodnhamikhjcmgogdf/popup.html')).toBe(
        'chrome://internal'
      )
    })

    it('handles empty or malformed strings safely without throwing', () => {
      expect(sanitizeUrl('')).toBe('')
      // @ts-expect-error Intentional invalid null input test
      expect(sanitizeUrl(null)).toBe('')
    })
  })

  describe('2. Hard Privacy Gatekeeper for Browser Activity', () => {
    it('direct service call throws PrivacyGateError when monitoring is OFF', () => {
      expect(monitoring.isMonitoringActive()).toBe(false)

      expect(() => {
        activityService.recordBrowserActivity({
          browserName: 'Google Chrome',
          tabTitle: 'Internal Company Dashboard',
          url: 'https://internal.corp'
        })
      }).toThrowError(PrivacyGateError)

      // Verify no records were saved
      const all = repository.findAll()
      expect(all.length).toBe(0)
    })

    it('native bridge rejects TAB_ACTIVITY and saves zero records when monitoring is OFF', () => {
      expect(monitoring.isMonitoringActive()).toBe(false)

      const sentMessages: unknown[] = []
      const fakeSocket = {
        destroyed: false,
        write: (buf: Buffer) => {
          // Parse length-prefixed payload
          const jsonLen = buf.readInt32LE(0)
          const jsonStr = buf.subarray(4, 4 + jsonLen).toString('utf8')
          sentMessages.push(JSON.parse(jsonStr))
          return true
        }
      } as unknown as net.Socket

      // Simulate incoming message from Chrome Extension
      bridge.handleMessage(fakeSocket, {
        type: 'TAB_ACTIVITY',
        tabTitle: 'Secret Web App',
        url: 'https://secret.com/page?token=private',
        browserName: 'Google Chrome',
        timestamp: new Date().toISOString()
      })

      // Zero activity stored
      const all = repository.findAll()
      expect(all.length).toBe(0)
      expect(activityService.currentBrowserSession).toBeNull()

      // Should have sent MONITORING_STATE enabled: false back
      expect(sentMessages.length).toBe(1)
      expect(sentMessages[0]).toEqual({
        type: 'MONITORING_STATE',
        enabled: false
      })
    })
  })

  describe('3. Browser Activity Tracking when Monitoring is Enabled', () => {
    it('stages browser activity when foreground authorization is UNKNOWN', () => {
      monitoring.startMonitoring()
      expect(activityService.foregroundAuth).toBe('UNKNOWN')

      const session = activityService.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Unverified Tab',
        url: 'https://vite.dev/guide'
      })

      expect(session).toBeNull()
      expect(activityService.currentBrowserSession).toBeNull()
      expect(repository.findAll({ sourceType: 'browser' }).length).toBe(0)
    })

    it('records sanitized browser activity when monitoring is ON and Chrome is foreground', () => {
      monitoring.startMonitoring()
      expect(monitoring.isMonitoringActive()).toBe(true)
      authorizeChromeForeground()

      const session = activityService.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Vite Documentation',
        url: 'https://vite.dev/guide'
      })

      expect(session).not.toBeNull()
      expect(session!.id).toBeDefined()
      expect(session!.sourceType).toBe('browser')
      expect(session!.browserName).toBe('Google Chrome')
      expect(session!.tabTitle).toBe('Vite Documentation')
      expect(session!.url).toBe('https://vite.dev/guide')
      expect(session!.endedAt).toBeNull()

      expect(activityService.currentBrowserSession?.id).toBe(session!.id)
    })

    it('navigating to a new tab closes the previous browser session in SQLite', () => {
      monitoring.startMonitoring()
      authorizeChromeForeground()

      const first = activityService.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'First Tab',
        url: 'https://site1.com'
      })

      const second = activityService.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Second Tab',
        url: 'https://site2.com'
      })

      expect(first).not.toBeNull()
      expect(second).not.toBeNull()
      expect(second!.id).not.toBe(first!.id)
      expect(activityService.currentBrowserSession?.id).toBe(second!.id)

      const savedFirst = repository.findById(first!.id)
      expect(savedFirst?.endedAt).not.toBeNull()
    })
  })

  describe('4. Fail-Closed & Disconnect Cleanup', () => {
    it('disconnecting extension finalizes the active browser session immediately', () => {
      monitoring.startMonitoring()
      authorizeChromeForeground()

      activityService.setExtensionConnected(true)
      const session = activityService.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Active Tab',
        url: 'https://active.org'
      })

      expect(session).not.toBeNull()
      expect(activityService.currentBrowserSession).not.toBeNull()

      // Simulate extension disconnect
      activityService.setExtensionConnected(false)

      expect(activityService.currentBrowserSession).toBeNull()
      const saved = repository.findById(session!.id)
      expect(saved?.endedAt).not.toBeNull()
    })

    it('toggling monitoring OFF immediately finalizes browser session and clears in-memory state', () => {
      monitoring.startMonitoring()
      authorizeChromeForeground()

      const session = activityService.recordBrowserActivity({
        browserName: 'Google Chrome',
        tabTitle: 'Deep Research Tab',
        url: 'https://research.net'
      })

      expect(session).not.toBeNull()
      expect(activityService.currentBrowserSession).not.toBeNull()

      // User switches monitoring OFF
      monitoring.stopMonitoring()

      expect(activityService.currentBrowserSession).toBeNull()
      const saved = repository.findById(session!.id)
      expect(saved?.endedAt).not.toBeNull()
    })
  })
})

