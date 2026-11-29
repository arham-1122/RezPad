import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock Electron desktopCapturer, screen, globalShortcut, and BrowserWindow
vi.mock('electron', () => {
  const registeredShortcuts = new Set<string>()

  const mockDisplay = {
    id: 0,
    bounds: { x: 0, y: 0, width: 2560, height: 1440 },
    scaleFactor: 1.25
  }

  return {
    screen: {
      getPrimaryDisplay: vi.fn(() => mockDisplay),
      getAllDisplays: vi.fn(() => [mockDisplay])
    },
    desktopCapturer: {
      getSources: vi.fn(async () => [
        {
          id: 'screen:0:0',
          name: 'Primary Display (2560x1440)',
          display_id: '0',
          thumbnail: {
            toDataURL: () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
          }
        },
        {
          id: 'window:1234:0',
          name: 'Visual Studio Code',
          thumbnail: {
            toDataURL: () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
          }
        }
      ])
    },
    globalShortcut: {
      register: vi.fn((accelerator: string) => {
        if (accelerator === 'InvalidKeyCombo' || accelerator === 'Conflict+Key') {
          return false
        }
        registeredShortcuts.add(accelerator)
        return true
      }),
      unregister: vi.fn((accelerator: string) => {
        registeredShortcuts.delete(accelerator)
      }),
      unregisterAll: vi.fn(() => {
        registeredShortcuts.clear()
      }),
      isRegistered: vi.fn((accelerator: string) => registeredShortcuts.has(accelerator))
    },
    BrowserWindow: vi.fn(),
    powerMonitor: {
      on: vi.fn(),
      removeListener: vi.fn(),
      getSystemIdleTime: vi.fn(() => 0),
      getSystemIdleState: vi.fn(() => 'active')
    }
  }
})

import { MonitoringService, PrivacyGateError } from '../src/main/services/monitoringService'
import { InactivityService } from '../src/main/services/inactivityService'
import { ScreenshotService } from '../src/main/services/screenshotService'
import { ShortcutService, DEFAULT_ACCELERATOR } from '../src/main/services/shortcutService'

describe('Milestone 4: Media Capture & Global Shortcut Services', () => {
  let monitoring: MonitoringService
  let screenshotService: ScreenshotService

  beforeEach(() => {
    monitoring = new MonitoringService()
    screenshotService = new ScreenshotService(monitoring)
  })

  describe('Desktop Screenshot Service', () => {
    it('1. Rejects screenshot source querying when monitoring is OFF (Privacy Gate)', async () => {
      expect(monitoring.isMonitoringActive()).toBe(false)
      await expect(screenshotService.getSources()).rejects.toThrow(PrivacyGateError)
    })

    it('2. Retrieves screen and window sources when monitoring is ON', async () => {
      monitoring.startMonitoring()
      const sources = await screenshotService.getSources()

      expect(sources).toHaveLength(2)
      expect(sources[0].id).toBe('screen:0:0')
      expect(sources[0].name).toContain('Primary Display')
      expect(sources[0].thumbnailDataUrl).toContain('data:image/png;base64,')

      expect(sources[1].id).toBe('window:1234:0')
      expect(sources[1].name).toBe('Visual Studio Code')
    })
  })

  describe('Global Shortcut Service', () => {
    it('3. Initializes with default accelerator Ctrl+Alt+Shift+S', () => {
      const mockWin = {
        isMinimized: vi.fn(() => false),
        isVisible: vi.fn(() => true),
        restore: vi.fn(),
        show: vi.fn(),
        focus: vi.fn(),
        isDestroyed: vi.fn(() => false),
        webContents: {
          send: vi.fn()
        }
      }

      const shortcutService = new ShortcutService(() => mockWin as unknown as Electron.BrowserWindow)
      const config = shortcutService.getConfig()
      expect(config.accelerator).toBe(DEFAULT_ACCELERATOR)
      expect(config.isRegistered).toBe(false)
    })

    it('4. Successfully registers global shortcut and updates state', () => {
      const mockWin = {
        isMinimized: vi.fn(() => false),
        isVisible: vi.fn(() => true),
        restore: vi.fn(),
        show: vi.fn(),
        focus: vi.fn(),
        isDestroyed: vi.fn(() => false),
        webContents: { send: vi.fn() }
      }

      const shortcutService = new ShortcutService(() => mockWin as unknown as Electron.BrowserWindow)
      const result = shortcutService.register()

      expect(result.isRegistered).toBe(true)
      expect(result.conflictError).toBeNull()
      expect(result.accelerator).toBe(DEFAULT_ACCELERATOR)
    })

    it('5. Detects conflict when shortcut registration fails', () => {
      const mockWin = {
        isMinimized: vi.fn(() => false),
        isVisible: vi.fn(() => true),
        restore: vi.fn(),
        show: vi.fn(),
        focus: vi.fn(),
        isDestroyed: vi.fn(() => false),
        webContents: { send: vi.fn() }
      }

      const shortcutService = new ShortcutService(() => mockWin as unknown as Electron.BrowserWindow)
      const result = shortcutService.register('Conflict+Key')

      expect(result.isRegistered).toBe(false)
      expect(result.conflictError).toContain('could not be registered')
    })

    it('6. Triggers window focus and sends quick checkpoint event', () => {
      const mockWin = {
        isMinimized: vi.fn(() => true),
        isVisible: vi.fn(() => false),
        restore: vi.fn(),
        show: vi.fn(),
        focus: vi.fn(),
        isDestroyed: vi.fn(() => false),
        webContents: { send: vi.fn() }
      }

      const shortcutService = new ShortcutService(() => mockWin as unknown as Electron.BrowserWindow)
      shortcutService.triggerQuickCheckpoint()

      expect(mockWin.restore).toHaveBeenCalledTimes(1)
      expect(mockWin.show).toHaveBeenCalledTimes(1)
      expect(mockWin.focus).toHaveBeenCalledTimes(1)
      expect(mockWin.webContents.send).toHaveBeenCalledWith('resumecue:trigger-quick-checkpoint')
    })

    it('7. Safely unregisters all shortcuts on application shutdown', () => {
      const mockWin = { isDestroyed: vi.fn(() => false) }
      const shortcutService = new ShortcutService(() => mockWin as unknown as Electron.BrowserWindow)
      shortcutService.register()
      expect(shortcutService.getConfig().isRegistered).toBe(true)

      shortcutService.unregisterAll()
      expect(shortcutService.getConfig().isRegistered).toBe(false)
    })

    it('8. Suppresses quick checkpoint shortcut while idle, locked, or suspended', () => {
      const mockWin = {
        isMinimized: vi.fn(() => true),
        isVisible: vi.fn(() => false),
        restore: vi.fn(),
        show: vi.fn(),
        focus: vi.fn(),
        isDestroyed: vi.fn(() => false),
        webContents: { send: vi.fn() }
      }
      const inactivity = new InactivityService(monitoring, 300)
      const shortcutService = new ShortcutService(
        () => mockWin as unknown as Electron.BrowserWindow,
        inactivity
      )

      monitoring.startMonitoring()
      ;(inactivity as unknown as { handleLockScreen: () => void }).handleLockScreen()
      expect(inactivity.isAway()).toBe(true)

      // Suppressed while locked/away
      shortcutService.triggerQuickCheckpoint()
      expect(mockWin.restore).not.toHaveBeenCalled()
      expect(mockWin.show).not.toHaveBeenCalled()
      expect(mockWin.focus).not.toHaveBeenCalled()
      expect(mockWin.webContents.send).not.toHaveBeenCalled()

      // Resumes when active
      ;(inactivity as unknown as { handleUnlockScreen: () => void }).handleUnlockScreen()
      expect(inactivity.isAway()).toBe(false)
      shortcutService.triggerQuickCheckpoint()
      expect(mockWin.webContents.send).toHaveBeenCalledWith('resumecue:trigger-quick-checkpoint')

      inactivity.destroy()
      monitoring.stopMonitoring()
    })
  })
})

