import { ipcMain, BrowserWindow } from 'electron'
import {
  IPC_CHANNELS,
  ScreenshotSourceInfo,
  ShortcutConfig,
  AttachmentDataResponse,
  DisplayInfo,
  RegionCaptureSessionInfo,
  CroppedRegionResult,
  CropRegionInput
} from '../../shared/types'
import { screenshotService } from '../services/screenshotService'
import { attachmentService } from '../services/attachmentService'
import { getShortcutService } from '../services/shortcutService'
import { assertTrustedIpcSender } from './ipcSecurity'

/**
 * Validates string ID parameter defensively.
 */
function validateStringId(id: unknown, fieldName: string): string {
  if (typeof id !== 'string' || !id.trim()) {
    throw new TypeError(`Invalid IPC payload: "${fieldName}" must be a non-empty string`)
  }
  return id.trim()
}

/**
 * Validates optional string ID parameter defensively.
 */
function validateOptionalStringId(id: unknown, fieldName: string): string | undefined {
  if (id === undefined || id === null) {
    return undefined
  }
  if (typeof id !== 'string') {
    throw new TypeError(`Invalid IPC payload: "${fieldName}" must be a string if provided`)
  }
  return id.trim() || undefined
}

/**
 * Validates crop region input payload defensively.
 */
function validateCropRegionInput(payload: unknown): CropRegionInput {
  if (!payload || typeof payload !== 'object') {
    throw new TypeError('Invalid IPC payload: crop input must be an object')
  }
  const p = payload as Record<string, unknown>
  const sessionId = validateStringId(p.sessionId, 'sessionId')
  if (!p.rect || typeof p.rect !== 'object') {
    throw new TypeError('Invalid IPC payload: "rect" must be an object')
  }
  const rect = p.rect as Record<string, unknown>
  if (
    typeof rect.x !== 'number' ||
    typeof rect.y !== 'number' ||
    typeof rect.width !== 'number' ||
    typeof rect.height !== 'number'
  ) {
    throw new TypeError('Invalid IPC payload: rect x, y, width, and height must be numbers')
  }
  return {
    sessionId,
    rect: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height
    }
  }
}

/**
 * Validates accelerator string parameter defensively.
 */
function validateAccelerator(accelerator: unknown): string {
  if (typeof accelerator !== 'string' || !accelerator.trim()) {
    throw new TypeError('Invalid IPC payload: "accelerator" must be a non-empty string')
  }
  return accelerator.trim()
}

/**
 * Registers all secure IPC handlers for Media Capture, Attachment Retrieval,
 * Global Shortcut configuration, and Custom Region Area Selection.
 */
export function registerMediaIpc(getMainWindow?: () => BrowserWindow | null): void {
  if (getMainWindow) {
    screenshotService.setMainWindowGetter(getMainWindow)
  }

  // 1. Get screenshot sources (Screens & Windows)
  ipcMain.handle(
    IPC_CHANNELS.GET_SCREENSHOT_SOURCES,
    async (event): Promise<ScreenshotSourceInfo[]> => {
      assertTrustedIpcSender(event)
      return await screenshotService.getSources()
    }
  )

  // 2. Controlled attachment retrieval by attachment ID
  ipcMain.handle(
    IPC_CHANNELS.GET_ATTACHMENT_DATA,
    async (event, idPayload: unknown): Promise<AttachmentDataResponse | null> => {
      assertTrustedIpcSender(event)
      const validId = validateStringId(idPayload, 'attachmentId')
      return attachmentService.getAttachmentData(validId)
    }
  )

  // 3. Delete single attachment by ID
  ipcMain.handle(
    IPC_CHANNELS.DELETE_ATTACHMENT,
    async (event, idPayload: unknown): Promise<boolean> => {
      assertTrustedIpcSender(event)
      const validId = validateStringId(idPayload, 'attachmentId')
      return attachmentService.deleteAttachment(validId)
    }
  )

  // 4. Get Global Shortcut Config
  ipcMain.handle(
    IPC_CHANNELS.GET_SHORTCUT_CONFIG,
    async (event): Promise<ShortcutConfig> => {
      assertTrustedIpcSender(event)
      return getShortcutService().getConfig()
    }
  )

  // 5. Set Global Shortcut Config
  ipcMain.handle(
    IPC_CHANNELS.SET_SHORTCUT_CONFIG,
    async (event, acceleratorPayload: unknown): Promise<ShortcutConfig> => {
      assertTrustedIpcSender(event)
      const validAccelerator = validateAccelerator(acceleratorPayload)
      return getShortcutService().register(validAccelerator)
    }
  )

  // 6. Get connected displays for custom region capture
  ipcMain.handle(
    IPC_CHANNELS.GET_DISPLAYS,
    async (event): Promise<DisplayInfo[]> => {
      assertTrustedIpcSender(event)
      return screenshotService.getDisplays()
    }
  )

  // 7. Start in-memory region capture session for specified display
  ipcMain.handle(
    IPC_CHANNELS.START_REGION_CAPTURE,
    async (event, displayIdPayload: unknown): Promise<RegionCaptureSessionInfo> => {
      assertTrustedIpcSender(event)
      const validDisplayId = validateOptionalStringId(displayIdPayload, 'displayId')
      return await screenshotService.startRegionCapture(validDisplayId)
    }
  )

  // 8. Crop exact region from in-memory session using NativeImage.crop
  ipcMain.handle(
    IPC_CHANNELS.CROP_REGION_SCREENSHOT,
    async (event, cropInputPayload: unknown): Promise<CroppedRegionResult> => {
      assertTrustedIpcSender(event)
      const validCrop = validateCropRegionInput(cropInputPayload)
      return await screenshotService.cropRegion(validCrop.sessionId, validCrop.rect)
    }
  )

  // 9. Discard temporary region session from memory
  ipcMain.handle(
    IPC_CHANNELS.DISCARD_REGION_SESSION,
    async (event, sessionIdPayload: unknown): Promise<boolean> => {
      assertTrustedIpcSender(event)
      const validSessionId = validateStringId(sessionIdPayload, 'sessionId')
      return screenshotService.discardRegionSession(validSessionId)
    }
  )

  // 10. Get active in-memory region session for transparent overlay window
  ipcMain.handle(
    IPC_CHANNELS.GET_ACTIVE_REGION_SESSION,
    async (event): Promise<RegionCaptureSessionInfo | null> => {
      assertTrustedIpcSender(event)
      return screenshotService.getActiveRegionSession()
    }
  )
}
