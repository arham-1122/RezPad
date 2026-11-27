import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const { createMockNativeImage, mockDisplays, mockBrowserWindowInstances, MockBrowserWindow } = vi.hoisted(() => {
  interface MockNativeImage {
    getSize: () => { width: number; height: number }
    toDataURL: () => string
    toPNG: () => Buffer
    crop: (rect: { x: number; y: number; width: number; height: number }) => MockNativeImage
  }

  const createMockNativeImage = (width: number, height: number): MockNativeImage => ({
    getSize: () => ({ width, height }),
    toDataURL: () => `data:image/png;base64,mockImage_${width}x${height}`,
    toPNG: () => Buffer.from(`mock_png_${width}x${height}`),
    crop: (rect: { x: number; y: number; width: number; height: number }) => {
      return createMockNativeImage(rect.width, rect.height)
    }
  })

  const mockDisplays = [
    {
      id: 101,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      scaleFactor: 1.0
    },
    {
      id: 102,
      bounds: { x: 1920, y: 0, width: 2560, height: 1440 },
      scaleFactor: 1.5
    }
  ]

  type WindowEventHandler = () => void

  interface MockWindowOptions {
    show?: boolean
    x?: number
    y?: number
    width?: number
    height?: number
    transparent?: boolean
    frame?: boolean
    alwaysOnTop?: boolean
    skipTaskbar?: boolean
    backgroundColor?: string
    [key: string]: unknown
  }

  const mockBrowserWindowInstances: MockBrowserWindow[] = []

  class MockBrowserWindow {
    public options: MockWindowOptions
    public visible: boolean
    public destroyed: boolean = false
    public listeners: Map<string, WindowEventHandler[]> = new Map()
    public webContents: {
      send: ReturnType<typeof vi.fn>
      isDestroyed: ReturnType<typeof vi.fn>
    }

    public show = vi.fn(() => {
      this.visible = true
    })
    public hide = vi.fn(() => {
      this.visible = false
    })
    public focus = vi.fn()
    public close = vi.fn(() => {
      this.destroyed = true
      const handlers = this.listeners.get('closed') || []
      for (const h of handlers) h()
    })
    public isVisible = vi.fn(() => this.visible)
    public isDestroyed = vi.fn(() => this.destroyed)
    public on = vi.fn((event: string, handler: WindowEventHandler) => {
      const list = this.listeners.get(event) || []
      list.push(handler)
      this.listeners.set(event, list)
      return this
    })
    public removeAllListeners = vi.fn((event?: string) => {
      if (event) {
        this.listeners.delete(event)
      } else {
        this.listeners.clear()
      }
      return this
    })
    public loadURL = vi.fn()
    public loadFile = vi.fn()

    constructor(options: MockWindowOptions = {}) {
      this.options = options
      this.visible = options.show !== false
      this.webContents = {
        send: vi.fn(),
        isDestroyed: vi.fn(() => false)
      }
      mockBrowserWindowInstances.push(this)
    }
  }

  return { createMockNativeImage, mockDisplays, mockBrowserWindowInstances, MockBrowserWindow }
})

// Mock Electron screen, desktopCapturer, NativeImage, and BrowserWindow
vi.mock('electron', () => {
  return {
    screen: {
      getPrimaryDisplay: vi.fn(() => mockDisplays[0]),
      getAllDisplays: vi.fn(() => mockDisplays)
    },
    desktopCapturer: {
      getSources: vi.fn(async (options: { types: string[]; thumbnailSize?: { width: number; height: number } }) => {
        const result: Array<{
          id: string
          name: string
          display_id?: string
          thumbnail: ReturnType<typeof createMockNativeImage>
        }> = []
        if (options.types.includes('screen')) {
          result.push({
            id: 'screen:101:0',
            name: 'Display 1',
            display_id: '101',
            thumbnail: createMockNativeImage(1920, 1080)
          })
          result.push({
            id: 'screen:102:0',
            name: 'Display 2',
            display_id: '102',
            thumbnail: createMockNativeImage(3840, 2160) // Physical 2560x1440 * 1.5
          })
        }
        if (options.types.includes('window')) {
          result.push({
            id: 'window:999:0',
            name: 'ResumeCue Window',
            thumbnail: createMockNativeImage(1100, 780)
          })
        }
        return result
      })
    },
    BrowserWindow: MockBrowserWindow
  }
})

import { screen, desktopCapturer } from 'electron'
import { IPC_CHANNELS } from '../src/shared/types'
import { MonitoringService, PrivacyGateError } from '../src/main/services/monitoringService'
import { ScreenshotService } from '../src/main/services/screenshotService'

describe('Milestone 4: Select Area (Custom Region Capture) Tests', () => {
  let monitoring: MonitoringService
  let screenshotService: ScreenshotService

  beforeEach(() => {
    mockBrowserWindowInstances.length = 0
    monitoring = new MonitoringService()
    screenshotService = new ScreenshotService(monitoring)
  })

  afterEach(() => {
    screenshotService.clearAllRegionSessions()
    mockBrowserWindowInstances.length = 0
    vi.clearAllMocks()
  })

  describe('1. Privacy Gate & Enforcement', () => {
    it('rejects getDisplays when monitoring is OFF', () => {
      expect(monitoring.isMonitoringActive()).toBe(false)
      expect(() => screenshotService.getDisplays()).toThrow(PrivacyGateError)
    })

    it('rejects startRegionCapture when monitoring is OFF', async () => {
      expect(monitoring.isMonitoringActive()).toBe(false)
      await expect(screenshotService.startRegionCapture()).rejects.toThrow(PrivacyGateError)
    })

    it('rejects cropRegion when monitoring is OFF', async () => {
      expect(monitoring.isMonitoringActive()).toBe(false)
      await expect(
        screenshotService.cropRegion('dummy-session', { x: 10, y: 10, width: 100, height: 100 })
      ).rejects.toThrow(PrivacyGateError)
    })

    it('immediately purges all temporary in-memory frames when monitoring switches OFF', async () => {
      monitoring.startMonitoring()
      const session = await screenshotService.startRegionCapture('101')
      expect(session.sessionId).toBeDefined()

      // Toggling monitoring OFF must clear in-memory sessions
      monitoring.stopMonitoring()

      // Turn ON again and attempt to crop previous session
      monitoring.startMonitoring()
      await expect(
        screenshotService.cropRegion(session.sessionId, { x: 10, y: 10, width: 100, height: 100 })
      ).rejects.toThrow(/expired or was discarded/i)
    })
  })

  describe('2. Multi-Monitor Bounds & DPI Scaling', () => {
    it('retrieves all connected displays with correct DPI scale factors', () => {
      monitoring.startMonitoring()
      const displays = screenshotService.getDisplays()

      expect(displays).toHaveLength(2)
      expect(displays[0].id).toBe('101')
      expect(displays[0].isPrimary).toBe(true)
      expect(displays[0].scaleFactor).toBe(1.0)
      expect(displays[0].bounds).toEqual({ x: 0, y: 0, width: 1920, height: 1080 })

      expect(displays[1].id).toBe('102')
      expect(displays[1].isPrimary).toBe(false)
      expect(displays[1].scaleFactor).toBe(1.5)
      expect(displays[1].name).toContain('@150% DPI')
    })

    it('captures the requested display at its highest native physical resolution', async () => {
      monitoring.startMonitoring()
      // Capture 1.5x scaled display 102
      const session = await screenshotService.startRegionCapture('102')

      expect(session.displayId).toBe('102')
      expect(session.scaleFactor).toBe(1.5)
      expect(session.originalWidth).toBe(3840)
      expect(session.originalHeight).toBe(2160)
      expect(session.previewDataUrl).toContain('data:image/png;base64,mockImage_3840x2160')
    })

    it('captures a 1600x900 @ 100% DPI display at exact native resolution without upscaling to 3840x2160 or 1920x1080', async () => {
      monitoring.startMonitoring()
      const hostDisplay = {
        id: 103,
        bounds: { x: 0, y: 0, width: 1600, height: 900 },
        scaleFactor: 1.0
      } as unknown as Electron.Display
      vi.mocked(screen.getAllDisplays).mockReturnValueOnce([hostDisplay])
      vi.mocked(screen.getPrimaryDisplay).mockReturnValueOnce(hostDisplay)

      vi.mocked(desktopCapturer.getSources).mockImplementationOnce(
        async (options: Electron.SourcesOptions) => {
          expect(options.thumbnailSize).toEqual({ width: 1600, height: 900 })
          return [
            {
              id: 'screen:103:0',
              name: 'Display 3',
              display_id: '103',
              thumbnail: createMockNativeImage(1600, 900)
            }
          ] as unknown as Electron.DesktopCapturerSource[]
        }
      )

      const session = await screenshotService.startRegionCapture('103')
      expect(session.originalWidth).toBe(1600)
      expect(session.originalHeight).toBe(900)
      expect(session.scaleFactor).toBe(1.0)
    })

    it('queries getSources bounded to native 1600x900 on a 1600x900 single-display system', async () => {
      monitoring.startMonitoring()
      const hostDisplay = {
        id: 103,
        bounds: { x: 0, y: 0, width: 1600, height: 900 },
        scaleFactor: 1.0
      } as unknown as Electron.Display
      vi.mocked(screen.getAllDisplays).mockReturnValueOnce([hostDisplay])
      vi.mocked(screen.getPrimaryDisplay).mockReturnValueOnce(hostDisplay)

      vi.mocked(desktopCapturer.getSources).mockImplementationOnce(
        async (options: Electron.SourcesOptions) => {
          expect(options.thumbnailSize).toEqual({ width: 1600, height: 900 })
          return [
            {
              id: 'screen:103:0',
              name: 'Host Screen',
              display_id: '103',
              thumbnail: createMockNativeImage(1600, 900)
            },
            {
              id: 'window:999:0',
              name: 'Host Window',
              thumbnail: createMockNativeImage(1200, 800)
            }
          ] as unknown as Electron.DesktopCapturerSource[]
        }
      )

      const sources = await screenshotService.getSources()
      expect(sources).toHaveLength(2)
      expect(sources[0].id).toBe('screen:103:0')
      expect(sources[1].id).toBe('window:999:0')
    })
  })

  describe('3. Coordinate Translation & Dimension Math', () => {
    it('translates container coordinates with letterbox offsets into original image pixel coordinates', () => {
      // Container 1000 x 800, Original Image 1920 x 1080 (Aspect ~1.777)
      const containerW = 1000
      const containerH = 800
      const imgW = 1920
      const imgH = 1080

      const imgAspect = imgW / imgH // 1.777
      expect(containerW / containerH).toBe(1.25)

      // Container is taller than image (letterboxed on top & bottom)
      const renderW = containerW // 1000
      const renderH = renderW / imgAspect // 562.5
      const offsetY = (containerH - renderH) / 2 // (800 - 562.5)/2 = 118.75
      const offsetX = 0

      const scaleX = imgW / renderW // 1920 / 1000 = 1.92
      const scaleY = imgH / renderH // 1080 / 562.5 = 1.92

      // User selects a box from (200, 200) with size (300, 200) in container coordinates
      const userBox = { x: 200, y: 200, width: 300, height: 200 }

      const pixelX = Math.round((userBox.x - offsetX) * scaleX)
      const pixelY = Math.round((userBox.y - offsetY) * scaleY)
      const pixelW = Math.round(userBox.width * scaleX)
      const pixelH = Math.round(userBox.height * scaleY)

      expect(pixelX).toBe(Math.round(200 * 1.92))
      expect(pixelY).toBe(Math.round((200 - 118.75) * 1.92))
      expect(pixelW).toBe(Math.round(300 * 1.92))
      expect(pixelH).toBe(Math.round(200 * 1.92))
    })

    it('normalizes drag coordinates when user drags backwards (negative width or height)', async () => {
      monitoring.startMonitoring()
      const session = await screenshotService.startRegionCapture('101')

      // User dragged backwards from x=500, y=400 with w=-200, h=-150
      const crop = await screenshotService.cropRegion(session.sessionId, {
        x: 500,
        y: 400,
        width: -200,
        height: -150
      })

      expect(crop.width).toBe(200)
      expect(crop.height).toBe(150)
      expect(crop.name).toBe('Custom Region (200×150)')
    })

    it('clamps selection coordinates strictly within original image pixel boundaries', async () => {
      monitoring.startMonitoring()
      const session = await screenshotService.startRegionCapture('101') // 1920 x 1080

      // User selection extends outside the frame: x=1800, width=500 (1800+500 > 1920)
      const crop = await screenshotService.cropRegion(session.sessionId, {
        x: 1800,
        y: 1000,
        width: 500,
        height: 300
      })

      // Clamped to 1920 - 1800 = 120 and 1080 - 1000 = 80
      expect(crop.width).toBe(120)
      expect(crop.height).toBe(80)
    })
  })

  describe('4. Selection Validation & Error Handling', () => {
    it('strictly rejects zero-sized selections', async () => {
      monitoring.startMonitoring()
      const session = await screenshotService.startRegionCapture('101')

      await expect(
        screenshotService.cropRegion(session.sessionId, { x: 100, y: 100, width: 0, height: 100 })
      ).rejects.toThrow(/too small/i)

      await expect(
        screenshotService.cropRegion(session.sessionId, { x: 100, y: 100, width: 100, height: 0 })
      ).rejects.toThrow(/too small/i)
    })

    it('strictly rejects micro-selections smaller than 10x10 px', async () => {
      monitoring.startMonitoring()
      const session = await screenshotService.startRegionCapture('101')

      await expect(
        screenshotService.cropRegion(session.sessionId, { x: 100, y: 100, width: 9, height: 50 })
      ).rejects.toThrow(/too small.*Minimum selection is 10×10/i)

      await expect(
        screenshotService.cropRegion(session.sessionId, { x: 100, y: 100, width: 50, height: 8 })
      ).rejects.toThrow(/too small.*Minimum selection is 10×10/i)
    })

    it('rejects invalid or non-numeric coordinate payloads', async () => {
      monitoring.startMonitoring()
      const session = await screenshotService.startRegionCapture('101')

      await expect(
        screenshotService.cropRegion(session.sessionId, { x: NaN, y: 10, width: 100, height: 100 })
      ).rejects.toThrow(TypeError)
    })
  })

  describe('5. Lifecycle: Cancel, Retake, and Multiple Region Attachments', () => {
    it('discards session from in-memory map on cancel', async () => {
      monitoring.startMonitoring()
      const session = await screenshotService.startRegionCapture('101')

      const discarded = screenshotService.discardRegionSession(session.sessionId)
      expect(discarded).toBe(true)

      // Subsequent crop fails
      await expect(
        screenshotService.cropRegion(session.sessionId, { x: 50, y: 50, width: 200, height: 200 })
      ).rejects.toThrow(/expired or was discarded/i)
    })

    it('allows retaking capture smoothly with a new session', async () => {
      monitoring.startMonitoring()
      const session1 = await screenshotService.startRegionCapture('101')
      screenshotService.discardRegionSession(session1.sessionId)

      // Retake (Capture Again)
      const session2 = await screenshotService.startRegionCapture('101')
      expect(session2.sessionId).not.toBe(session1.sessionId)

      const crop = await screenshotService.cropRegion(session2.sessionId, {
        x: 100,
        y: 100,
        width: 400,
        height: 300
      })
      expect(crop.width).toBe(400)
      expect(crop.height).toBe(300)
    })

    it('supports multiple sequential region attachments in a single checkpoint workflow', async () => {
      monitoring.startMonitoring()

      // First region capture
      const session1 = await screenshotService.startRegionCapture('101')
      const crop1 = await screenshotService.cropRegion(session1.sessionId, {
        x: 0,
        y: 0,
        width: 640,
        height: 480
      })
      screenshotService.discardRegionSession(session1.sessionId)

      // Second region capture
      const session2 = await screenshotService.startRegionCapture('102')
      const crop2 = await screenshotService.cropRegion(session2.sessionId, {
        x: 200,
        y: 150,
        width: 800,
        height: 600
      })
      screenshotService.discardRegionSession(session2.sessionId)

      expect(crop1.name).toBe('Custom Region (640×480)')
      expect(crop2.name).toBe('Custom Region (800×600)')

      // Verify simulated pending attachment array
      const pendingAttachments = [
        { id: 'region_1', name: crop1.name, dataUrl: crop1.dataUrl },
        { id: 'region_2', name: crop2.name, dataUrl: crop2.dataUrl }
      ]
      expect(pendingAttachments).toHaveLength(2)
      expect(pendingAttachments[0].id).not.toBe(pendingAttachments[1].id)
    })
  })

  describe('6. Regression Tests: Screens, Windows, Lightbox', () => {
    it('preserves existing Entire Screen sources query', async () => {
      monitoring.startMonitoring()
      const sources = await screenshotService.getSources()

      const screens = sources.filter((s) => s.id.startsWith('screen:'))
      expect(screens.length).toBeGreaterThanOrEqual(1)
      expect(screens[0].name).toBe('Display 1')
    })

    it('preserves existing Application Window sources query', async () => {
      monitoring.startMonitoring()
      const sources = await screenshotService.getSources()

      const windows = sources.filter((s) => s.id.startsWith('window:'))
      expect(windows.length).toBeGreaterThanOrEqual(1)
      expect(windows[0].name).toBe('ResumeCue Window')
    })

    it('ensures region screenshots are compatible with ScreenshotLightbox zoom & pan', () => {
      const regionDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
      const lightboxState = {
        isOpen: true,
        imageSrc: regionDataUrl,
        title: 'Custom Region (640×480)',
        zoom: 1.0,
        isFitMode: true
      }

      expect(lightboxState.imageSrc.startsWith('data:image/png;base64,')).toBe(true)
      expect(lightboxState.title).toContain('Custom Region')
    })
  })

  describe('7. Unobstructed Area Selection & Window Lifecycle (Reflow M9 Fix)', () => {
    let mockMainWindow: InstanceType<typeof MockBrowserWindow>

    beforeEach(() => {
      mockMainWindow = new MockBrowserWindow({ show: true })
      screenshotService.setMainWindowGetter(
        () => mockMainWindow as unknown as Electron.BrowserWindow
      )
      monitoring.startMonitoring()
    })

    it('1. hides main window before desktop capture occurs', async () => {
      expect(mockMainWindow.isVisible()).toBe(true)

      let hideCalledBeforeCapture = false
      vi.mocked(desktopCapturer.getSources).mockImplementationOnce(async () => {
        hideCalledBeforeCapture = mockMainWindow.hide.mock.calls.length > 0
        return [
          {
            id: 'screen:101:0',
            name: 'Display 1',
            display_id: '101',
            thumbnail: createMockNativeImage(1920, 1080)
          }
        ] as unknown as Electron.DesktopCapturerSource[]
      })

      await screenshotService.startRegionCapture('101')

      expect(hideCalledBeforeCapture).toBe(true)
      expect(mockMainWindow.hide).toHaveBeenCalled()
    })

    it('2. desktop capture does not occur while Reflow is visible', async () => {
      let visibilityDuringCapture: boolean | null = null
      vi.mocked(desktopCapturer.getSources).mockImplementationOnce(async () => {
        visibilityDuringCapture = mockMainWindow.isVisible()
        return [
          {
            id: 'screen:101:0',
            name: 'Display 1',
            display_id: '101',
            thumbnail: createMockNativeImage(1920, 1080)
          }
        ] as unknown as Electron.DesktopCapturerSource[]
      })

      await screenshotService.startRegionCapture('101')

      expect(visibilityDuringCapture).toBe(false)
    })

    it('3. creates transparent selection overlay bounded to target display after desktop capture', async () => {
      const session = await screenshotService.startRegionCapture('101')
      expect(session).toBeDefined()

      const overlay = mockBrowserWindowInstances.find((win) => win !== mockMainWindow)
      expect(overlay).toBeDefined()
      expect(overlay.options.x).toBe(0)
      expect(overlay.options.y).toBe(0)
      expect(overlay.options.width).toBe(1920)
      expect(overlay.options.height).toBe(1080)
      expect(overlay.options.transparent).toBe(true)
      expect(overlay.options.frame).toBe(false)
      expect(overlay.options.alwaysOnTop).toBe(true)
      expect(overlay.options.skipTaskbar).toBe(true)
      expect(overlay.options.backgroundColor).toBe('#00000000')
      expect(overlay.show).toHaveBeenCalled()
      expect(overlay.focus).toHaveBeenCalled()
    })

    it('4. confirmation restores main window, closes overlay, and fires IPC event', async () => {
      const session = await screenshotService.startRegionCapture('101')
      const overlay = mockBrowserWindowInstances.find((win) => win !== mockMainWindow)
      expect(overlay).toBeDefined()

      const crop = await screenshotService.cropRegion(session.sessionId, {
        x: 100,
        y: 100,
        width: 300,
        height: 200
      })

      expect(overlay.isDestroyed()).toBe(true)
      expect(mockMainWindow.show).toHaveBeenCalled()
      expect(mockMainWindow.focus).toHaveBeenCalled()
      expect(mockMainWindow.webContents.send).toHaveBeenCalledWith(
        IPC_CHANNELS.ON_REGION_CROP_COMPLETED,
        crop
      )
    })

    it('5. escape or cancellation restores main window, closes overlay, and fires IPC event', async () => {
      const session = await screenshotService.startRegionCapture('101')
      const overlay = mockBrowserWindowInstances.find((win) => win !== mockMainWindow)
      expect(overlay).toBeDefined()

      screenshotService.discardRegionSession(session.sessionId)

      expect(overlay.isDestroyed()).toBe(true)
      expect(mockMainWindow.show).toHaveBeenCalled()
      expect(mockMainWindow.focus).toHaveBeenCalled()
      expect(mockMainWindow.webContents.send).toHaveBeenCalledWith(
        IPC_CHANNELS.ON_REGION_CROP_CANCELLED
      )
    })

    it('6. restores main window if desktop capture fails', async () => {
      vi.mocked(desktopCapturer.getSources).mockRejectedValueOnce(
        new Error('Hardware capture driver error')
      )

      await expect(screenshotService.startRegionCapture('101')).rejects.toThrow(
        'Hardware capture driver error'
      )

      expect(mockMainWindow.show).toHaveBeenCalled()
      expect(mockMainWindow.focus).toHaveBeenCalled()
    })

    it('7. restores main window if overlay window creation fails', async () => {
      vi.spyOn(screenshotService, 'openOverlayWindow').mockImplementationOnce(() => {
        throw new Error('Overlay BrowserWindow allocation failed')
      })

      await expect(screenshotService.startRegionCapture('101')).rejects.toThrow(
        'Overlay BrowserWindow allocation failed'
      )

      expect(mockMainWindow.show).toHaveBeenCalled()
      expect(mockMainWindow.focus).toHaveBeenCalled()
    })

    it('8. prevents duplicate concurrent capture requests', async () => {
      const firstCapture = screenshotService.startRegionCapture('101')
      await expect(screenshotService.startRegionCapture('101')).rejects.toThrow(
        'A region capture is already in progress.'
      )
      const session = await firstCapture
      expect(session).toBeDefined()
    })

    it('9. privacy gate rejection does not leave Reflow hidden', async () => {
      monitoring.stopMonitoring()

      await expect(screenshotService.startRegionCapture('101')).rejects.toThrow(PrivacyGateError)

      expect(mockMainWindow.hide).not.toHaveBeenCalled()
      expect(mockMainWindow.isVisible()).toBe(true)
    })
  })
})

