import { desktopCapturer, screen, BrowserWindow } from 'electron'
import { join } from 'path'
import { randomUUID } from 'crypto'
import {
  ScreenshotSourceInfo,
  DisplayInfo,
  RegionCaptureSessionInfo,
  CroppedRegionResult,
  IPC_CHANNELS
} from '../../shared/types'
import { IMonitoringService, PrivacyGateError, monitoringService } from './monitoringService'
import { InactivityService, inactivityService } from './inactivityService'

export interface RegionCaptureSession {
  sessionId: string
  sourceImage: Electron.NativeImage
  displayId: string
  displayName: string
  originalWidth: number
  originalHeight: number
  scaleFactor: number
  bounds: {
    x: number
    y: number
    width: number
    height: number
  }
  createdAt: number
}

export class ScreenshotService {
  private _monitoring: IMonitoringService
  private _inactivity: InactivityService
  private _getMainWindow?: () => BrowserWindow | null
  private _regionSessions: Map<string, RegionCaptureSession> = new Map()
  private _activeSessionInfo: RegionCaptureSessionInfo | null = null
  private _overlayWindow: BrowserWindow | null = null
  private _isCapturingRegion: boolean = false

  constructor(
    monitoring?: IMonitoringService,
    getMainWindow?: () => BrowserWindow | null,
    inactivity?: InactivityService
  ) {
    this._monitoring = monitoring || monitoringService
    this._getMainWindow = getMainWindow
    this._inactivity = inactivity || inactivityService

    // Privacy Guarantee: Clear all in-memory temporary captures immediately when monitoring switches OFF
    this._monitoring.onStatusChange((status) => {
      if (!status.enabled) {
        this.clearAllRegionSessions()
        this.closeOverlayWindow()
      }
    })

    // Privacy Guarantee: Purge uncommitted screen frames if user goes away, locks screen, or suspends
    this._inactivity.onPresenceChange((presence) => {
      if (presence === 'idle' || presence === 'locked' || presence === 'suspended') {
        this.clearAllRegionSessions()
        this.closeOverlayWindow()
      }
    })
  }

  private assertCaptureAllowed(operationName: string, expectedEpoch?: number): void {
    this._monitoring.assertMonitoringGate(operationName, expectedEpoch)
    if (this._inactivity && this._inactivity.isAway()) {
      throw new PrivacyGateError(
        operationName,
        `Privacy gate blocked "${operationName}": Screen capture is prohibited while away, locked, or suspended.`
      )
    }
  }

  public setMainWindowGetter(getMainWindow: () => BrowserWindow | null): void {
    this._getMainWindow = getMainWindow
  }

  public getActiveRegionSession(): RegionCaptureSessionInfo | null {
    return this._activeSessionInfo
  }

  private async waitForCompositor(delayMs: number = 100): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, delayMs))
  }

  private restoreMainWindow(): void {
    const mainWindow = this._getMainWindow ? this._getMainWindow() : null
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (!mainWindow.isVisible()) {
        mainWindow.show()
      }
      mainWindow.focus()
    }
  }

  public openOverlayWindow(targetDisplay: Electron.Display, sessionId?: string): BrowserWindow {
    if (this._overlayWindow && !this._overlayWindow.isDestroyed()) {
      this._overlayWindow.removeAllListeners('closed')
      this._overlayWindow.close()
      this._overlayWindow = null
    }

    const overlay = new BrowserWindow({
      x: targetDisplay.bounds.x,
      y: targetDisplay.bounds.y,
      width: targetDisplay.bounds.width,
      height: targetDisplay.bounds.height,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      hasShadow: false,
      enableLargerThanScreen: true,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false
      }
    })

    const ownedOverlay = overlay
    const ownedSessionId = sessionId ?? null
    this._overlayWindow = overlay

    overlay.on('closed', () => {
      // Ownership guard: closing an older overlay must never clear a newer capture session
      if (this._overlayWindow !== ownedOverlay) {
        return
      }
      if (ownedSessionId) {
        this._regionSessions.delete(ownedSessionId)
      }
      this._overlayWindow = null
      this._isCapturingRegion = false
      this._activeSessionInfo = null
      this.restoreMainWindow()
      const mainWindow = this._getMainWindow ? this._getMainWindow() : null
      if (
        mainWindow &&
        !mainWindow.isDestroyed() &&
        mainWindow.webContents &&
        !mainWindow.webContents.isDestroyed()
      ) {
        mainWindow.webContents.send(IPC_CHANNELS.ON_REGION_CROP_CANCELLED)
      }
    })

    if (overlay.webContents) {
      if (typeof overlay.webContents.setWindowOpenHandler === 'function') {
        overlay.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      }
      if (typeof overlay.webContents.on === 'function') {
        overlay.webContents.on('will-navigate', (event, navigationUrl) => {
          try {
            if (process.env['ELECTRON_RENDERER_URL']) {
              if (!navigationUrl.startsWith(process.env['ELECTRON_RENDERER_URL'])) {
                event.preventDefault()
              }
            } else {
              const allowedOrigin = new URL(`file://${join(__dirname, '../renderer/index.html')}`).origin
              if (new URL(navigationUrl).origin !== allowedOrigin) {
                event.preventDefault()
              }
            }
          } catch {
            event.preventDefault()
          }
        })
      }
    }

    if (process.env['ELECTRON_RENDERER_URL']) {
      overlay.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#region-overlay`)
    } else {
      overlay.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'region-overlay' })
    }

    overlay.show()
    overlay.focus()
    return overlay
  }

  public closeOverlayWindow(): void {
    if (this._overlayWindow && !this._overlayWindow.isDestroyed()) {
      this._overlayWindow.removeAllListeners('closed')
      this._overlayWindow.close()
      this._overlayWindow = null
    }
    this._isCapturingRegion = false
    this._activeSessionInfo = null
  }

  /**
   * Retrieves available screen and window sources using Electron's desktopCapturer.
   *
   * PRIVACY RULE: Requires active monitoring. Double-checked across async boundary.
   * Screen captures preserve each display's native physical resolution to eliminate
   * artificial interpolation or scaling blur. Window captures are bounded by the maximum
   * active display dimensions.
   */
  public async getSources(): Promise<ScreenshotSourceInfo[]> {
    this.assertCaptureAllowed('getScreenshotSources')
    return this._monitoring.executeWithGate('getScreenshotSources', async (epoch) => {
      const allDisplays = screen.getAllDisplays()
      const maxDisplayWidth =
        allDisplays.length > 0
          ? Math.max(
              ...allDisplays.map((d) =>
                Math.max(1, Math.round(d.bounds.width * (d.scaleFactor || 1)))
              )
            )
          : 1920
      const maxDisplayHeight =
        allDisplays.length > 0
          ? Math.max(
              ...allDisplays.map((d) =>
                Math.max(1, Math.round(d.bounds.height * (d.scaleFactor || 1)))
              )
            )
          : 1080

      let sources: Electron.DesktopCapturerSource[]

      if (allDisplays.length <= 1) {
        // Single display: capture screen and windows bounded by the display's native physical resolution
        sources = await desktopCapturer.getSources({
          types: ['screen', 'window'],
          thumbnailSize: { width: maxDisplayWidth, height: maxDisplayHeight },
          fetchWindowIcons: false
        })
      } else {
        // Multi-monitor: capture each screen at its exact physical resolution, and windows bounded by max display bounds
        const screenSources: Electron.DesktopCapturerSource[] = []
        for (const disp of allDisplays) {
          const width = Math.max(1, Math.round(disp.bounds.width * (disp.scaleFactor || 1)))
          const height = Math.max(1, Math.round(disp.bounds.height * (disp.scaleFactor || 1)))
          const rawScreens = await desktopCapturer.getSources({
            types: ['screen'],
            thumbnailSize: { width, height },
            fetchWindowIcons: false
          })
          const match =
            rawScreens.find((s) => s.display_id === disp.id.toString()) ||
            rawScreens.find((s) => s.id.startsWith('screen:')) ||
            rawScreens[0]
          if (match && !screenSources.some((s) => s.id === match.id)) {
            screenSources.push(match)
          }
        }

        const rawWindows = await desktopCapturer.getSources({
          types: ['window'],
          thumbnailSize: { width: maxDisplayWidth, height: maxDisplayHeight },
          fetchWindowIcons: false
        })
        const windowSources = rawWindows.filter((s) => !s.id.startsWith('screen:'))

        sources = [...screenSources, ...windowSources]
      }

      // Privacy re-check across async boundary
      this.assertCaptureAllowed('getScreenshotSources', epoch)

      return sources.map((source) => ({
        id: source.id,
        name: source.name || 'Untitled Source',
        thumbnailDataUrl: source.thumbnail.toDataURL(),
        displayId: source.display_id
      }))
    })
  }

  /**
   * Retrieves all connected physical displays and their DPI scale factors.
   *
   * PRIVACY RULE: Requires active monitoring.
   */
  public getDisplays(): DisplayInfo[] {
    this.assertCaptureAllowed('getDisplays')

    const primaryDisplay = screen.getPrimaryDisplay()
    const allDisplays = screen.getAllDisplays()

    return allDisplays.map((disp, idx) => ({
      id: disp.id.toString(),
      name: `Display ${idx + 1} (${disp.bounds.width}×${disp.bounds.height}${
        disp.scaleFactor !== 1 ? ` @${Math.round(disp.scaleFactor * 100)}% DPI` : ''
      })`,
      isPrimary: disp.id === primaryDisplay.id,
      bounds: { ...disp.bounds },
      scaleFactor: disp.scaleFactor
    }))
  }

  /**
   * Captures a high-resolution frame of the requested display into temporary in-memory storage.
   * Returns session metadata and preview data URL to the renderer for region drawing.
   *
   * PRIVACY RULE:
   * - Requires active monitoring.
   * - Held strictly in memory.
   * - Re-asserts gate and session token immediately after async desktopCapturer call.
   */
  public async startRegionCapture(displayId?: string): Promise<RegionCaptureSessionInfo> {
    this.assertCaptureAllowed('startRegionCapture')
    return this._monitoring.executeWithGate('startRegionCapture', async (epoch) => {
      // Prevent duplicate concurrent area captures
      if (this._isCapturingRegion) {
        throw new Error('A region capture is already in progress.')
      }
      this._isCapturingRegion = true

      const mainWindow = this._getMainWindow ? this._getMainWindow() : null
      let mainWindowWasVisible = false
      let createdSessionId: string | null = null

      try {
        // Hide the main application window so the desktop and underlying applications are completely unobstructed
        if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
          mainWindowWasVisible = true
          mainWindow.hide()
          // Allow desktop compositor (DWM) to finish frame presentation
          await this.waitForCompositor()
        }

        // Clean up any stale sessions (> 10 minutes)
        this.cleanStaleSessions()

        const allDisplays = screen.getAllDisplays()
        if (allDisplays.length === 0) {
          throw new Error('No active displays detected on the system.')
        }

        const targetDisplay =
          (displayId && allDisplays.find((d) => d.id.toString() === displayId)) ||
          screen.getPrimaryDisplay() ||
          allDisplays[0]

        // Calculate native physical pixel resolution to preserve full image fidelity without artificial upscaling
        const targetScale = targetDisplay.scaleFactor || 1
        const nativeWidth = Math.max(1, Math.round(targetDisplay.bounds.width * targetScale))
        const nativeHeight = Math.max(1, Math.round(targetDisplay.bounds.height * targetScale))

        const sources = await desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: { width: nativeWidth, height: nativeHeight },
          fetchWindowIcons: false
        })

        // Privacy re-check across async boundary: prevent storing frame if monitoring toggled OFF or away
        this.assertCaptureAllowed('startRegionCapture', epoch)

        const matchingSource =
          sources.find((s) => s.display_id === targetDisplay.id.toString()) || sources[0]

        if (!matchingSource) {
          throw new Error(`Failed to capture display ${targetDisplay.id}: source frame unavailable.`)
        }

        // Inspect actual image dimensions without assuming requested thumbnail size
        const actualSize = matchingSource.thumbnail.getSize()
        if (actualSize.width === 0 || actualSize.height === 0) {
          throw new Error('Desktop screen capture produced an empty or invalid image frame.')
        }

        const sessionId = randomUUID()
        createdSessionId = sessionId
        const session: RegionCaptureSession = {
          sessionId,
          sourceImage: matchingSource.thumbnail,
          displayId: targetDisplay.id.toString(),
          displayName: `Display ${targetDisplay.id} (${actualSize.width}×${actualSize.height})`,
          originalWidth: actualSize.width,
          originalHeight: actualSize.height,
          scaleFactor: targetScale,
          bounds: { ...targetDisplay.bounds },
          createdAt: Date.now()
        }

        this._regionSessions.set(sessionId, session)

        const sessionInfo: RegionCaptureSessionInfo = {
          sessionId,
          displayId: session.displayId,
          displayName: session.displayName,
          previewDataUrl: matchingSource.thumbnail.toDataURL(),
          originalWidth: actualSize.width,
          originalHeight: actualSize.height,
          scaleFactor: targetScale,
          bounds: session.bounds
        }

        this._activeSessionInfo = sessionInfo

        // Open transparent full-screen selection overlay window if window getter is available
        if (this._getMainWindow && typeof BrowserWindow === 'function') {
          this.openOverlayWindow(targetDisplay, sessionId)
        }

        return sessionInfo
      } catch (err) {
        if (createdSessionId) {
          this._regionSessions.delete(createdSessionId)
        }
        // Guarantee RezPad is never left hidden on capture, compositor, or overlay creation failure
        if (
          mainWindowWasVisible ||
          (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible())
        ) {
          this.restoreMainWindow()
        }
        this.closeOverlayWindow()
        this._isCapturingRegion = false
        this._activeSessionInfo = null
        throw err
      }
    })
  }

  /**
   * Crops the exact user-specified rectangular region from the in-memory source image.
   * Uses Electron NativeImage.crop() for lossless, zero-artifact cropping.
   */
  public async cropRegion(
    sessionId: string,
    rect: { x: number; y: number; width: number; height: number }
  ): Promise<CroppedRegionResult> {
    this.assertCaptureAllowed('cropRegion')
    return this._monitoring.executeWithGate('cropRegion', () => {
      const session = this._regionSessions.get(sessionId)
      if (!session) {
        throw new Error(
          'Region capture session has expired or was discarded. Please select an area again.'
        )
      }

      if (
        typeof rect.x !== 'number' ||
        typeof rect.y !== 'number' ||
        typeof rect.width !== 'number' ||
        typeof rect.height !== 'number' ||
        Number.isNaN(rect.x) ||
        Number.isNaN(rect.y) ||
        Number.isNaN(rect.width) ||
        Number.isNaN(rect.height)
      ) {
        throw new TypeError(
          'Invalid crop coordinates: x, y, width, and height must be valid numbers.'
        )
      }

      // Normalize rectangle in case user dragged backwards (negative width or height)
      let rx = rect.x
      let ry = rect.y
      let rw = rect.width
      let rh = rect.height

      if (rw < 0) {
        rx += rw
        rw = Math.abs(rw)
      }
      if (rh < 0) {
        ry += rh
        rh = Math.abs(rh)
      }

      // Check actual image bounds directly from sourceImage
      const imageSize = session.sourceImage.getSize()
      const boundWidth = imageSize.width > 0 ? imageSize.width : session.originalWidth
      const boundHeight = imageSize.height > 0 ? imageSize.height : session.originalHeight

      // Clamp coordinates safely within the original image pixel boundaries
      const clampedX = Math.max(0, Math.min(boundWidth - 1, Math.round(rx)))
      const clampedY = Math.max(0, Math.min(boundHeight - 1, Math.round(ry)))
      const clampedWidth = Math.max(1, Math.min(boundWidth - clampedX, Math.round(rw)))
      const clampedHeight = Math.max(1, Math.min(boundHeight - clampedY, Math.round(rh)))

      // Enforce minimum dimension requirement (prevent zero-sized or micro-selection artifacts)
      if (clampedWidth < 10 || clampedHeight < 10) {
        throw new Error(
          `Selected region is too small (${clampedWidth}×${clampedHeight} px). Minimum selection is 10×10 px.`
        )
      }

      // Perform exact crop on native image (guaranteed free of any UI/cursor overlays)
      const croppedImage = session.sourceImage.crop({
        x: clampedX,
        y: clampedY,
        width: clampedWidth,
        height: clampedHeight
      })

      const finalSize = croppedImage.getSize()
      const dataUrl = croppedImage.toDataURL()

      const result: CroppedRegionResult = {
        name: `Custom Region (${finalSize.width}×${finalSize.height})`,
        dataUrl,
        width: finalSize.width,
        height: finalSize.height
      }

      // Release source frame from memory immediately after cropping, close overlay, and restore main window
      this._regionSessions.delete(sessionId)
      this.closeOverlayWindow()
      this.restoreMainWindow()

      const mainWindow = this._getMainWindow ? this._getMainWindow() : null
      if (
        mainWindow &&
        !mainWindow.isDestroyed() &&
        mainWindow.webContents &&
        !mainWindow.webContents.isDestroyed()
      ) {
        mainWindow.webContents.send(IPC_CHANNELS.ON_REGION_CROP_COMPLETED, result)
      }

      return result
    })
  }

  /**
   * Discards a temporary in-memory session.
   */
  public discardRegionSession(sessionId: string): boolean {
    const result = this._regionSessions.delete(sessionId)
    this.closeOverlayWindow()
    this.restoreMainWindow()

    const mainWindow = this._getMainWindow ? this._getMainWindow() : null
    if (
      mainWindow &&
      !mainWindow.isDestroyed() &&
      mainWindow.webContents &&
      !mainWindow.webContents.isDestroyed()
    ) {
      mainWindow.webContents.send(IPC_CHANNELS.ON_REGION_CROP_CANCELLED)
    }

    return result
  }

  /**
   * Cleans up all active in-memory region sessions immediately.
   * Pass skipRestore=true during app shutdown so the main window is not shown during quit.
   */
  public clearAllRegionSessions(skipRestore: boolean = false): void {
    this._regionSessions.clear()
    this.closeOverlayWindow()
    if (!skipRestore) {
      this.restoreMainWindow()
    }
  }

  /**
   * Helper to clean up sessions older than 10 minutes.
   */
  private cleanStaleSessions(): void {
    const threshold = Date.now() - 10 * 60 * 1000
    for (const [id, session] of this._regionSessions.entries()) {
      if (session.createdAt < threshold) {
        this._regionSessions.delete(id)
      }
    }
  }
}

// Singleton screenshot service instance
export const screenshotService = new ScreenshotService()
