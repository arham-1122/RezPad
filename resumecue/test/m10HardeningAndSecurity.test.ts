import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import { join } from 'path'
import { tmpdir } from 'os'
import { mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'fs'
import { randomUUID, createHash } from 'crypto'
import { gzipSync } from 'zlib'
import * as net from 'net'

const electronMocks = vi.hoisted(() => {
  const showOpenDialog = vi.fn()
  const showSaveDialog = vi.fn()
  const showMessageBoxSync = vi.fn()
  const getPath = vi.fn(() => tmpdir())
  const fromWebContents = vi.fn()
  const getAllDisplays = vi.fn(() => [
    {
      id: 1,
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      scaleFactor: 1
    }
  ])
  const getPrimaryDisplay = vi.fn(() => ({
    id: 1,
    bounds: { x: 0, y: 0, width: 1280, height: 720 },
    scaleFactor: 1
  }))
  const getSources = vi.fn(async () => [
    {
      id: 'screen:1:0',
      display_id: '1',
      name: 'Display 1',
      thumbnail: {
        getSize: () => ({ width: 1280, height: 720 }),
        toDataURL: () => 'data:image/png;base64,iVBORw0KGgo=',
        crop: () => ({
          getSize: () => ({ width: 100, height: 100 }),
          toDataURL: () => 'data:image/png;base64,iVBORw0KGgo='
        })
      }
    }
  ])
  const powerMonitor = {
    on: vi.fn(),
    removeListener: vi.fn(),
    getSystemIdleTime: vi.fn(() => 0),
    getSystemIdleState: vi.fn(() => 'active')
  }
  return {
    showOpenDialog,
    showSaveDialog,
    showMessageBoxSync,
    getPath,
    fromWebContents,
    getAllDisplays,
    getPrimaryDisplay,
    getSources,
    powerMonitor
  }
})

vi.mock('electron', () => ({
  app: { getPath: electronMocks.getPath },
  dialog: {
    showOpenDialog: electronMocks.showOpenDialog,
    showSaveDialog: electronMocks.showSaveDialog,
    showMessageBoxSync: electronMocks.showMessageBoxSync
  },
  desktopCapturer: {
    getSources: electronMocks.getSources
  },
  screen: {
    getAllDisplays: electronMocks.getAllDisplays,
    getPrimaryDisplay: electronMocks.getPrimaryDisplay
  },
  BrowserWindow: {
    fromWebContents: electronMocks.fromWebContents
  },
  powerMonitor: electronMocks.powerMonitor
}))

import { runMigrations } from '../src/main/database/migrations'
import { CheckpointRepository } from '../src/main/database/checkpointRepository'
import { AttachmentRepository } from '../src/main/database/attachmentRepository'
import { MonitoringService, PrivacyGateError } from '../src/main/services/monitoringService'
import { InactivityService } from '../src/main/services/inactivityService'
import { ScreenshotService } from '../src/main/services/screenshotService'
import { AttachmentService } from '../src/main/services/attachmentService'
import { CheckpointService } from '../src/main/services/checkpointService'
import { BackupService, BackupPayload } from '../src/main/services/backupService'
import { NativeHostBridge, sanitizeUrl } from '../src/main/services/nativeHostBridge'
import { ActivityService } from '../src/main/services/activityService'
import { ActivityRepository } from '../src/main/database/activityRepository'
import { assertTrustedIpcSender } from '../src/main/ipc/ipcSecurity'

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d
])
const VALID_WEBP_BYTES = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x24, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from('VP8 ', 'ascii'),
  Buffer.from([0x00, 0x00, 0x00, 0x00])
])

describe('Reflow Security, Data Integrity & IPC Hardening', () => {
  let tempRoot: string
  let dbPath: string
  let db: Database.Database
  let monitoring: MonitoringService
  let inactivity: InactivityService

  beforeEach(() => {
    tempRoot = join(tmpdir(), `reflow-hardening-${randomUUID()}`)
    mkdirSync(tempRoot, { recursive: true })
    electronMocks.getPath.mockReturnValue(tempRoot)

    dbPath = join(tempRoot, 'resumecue.db')
    db = new Database(dbPath)
    runMigrations(db)

    monitoring = new MonitoringService()
    inactivity = new InactivityService(monitoring, 300)
  })

  afterEach(() => {
    inactivity.destroy()
    monitoring.stopMonitoring()
    if (db && db.open) {
      db.close()
    }
    try {
      rmSync(tempRoot, { recursive: true, force: true })
    } catch {
      // Ignore Windows temp cleanup lock
    }
    vi.clearAllMocks()
  })

  describe('ScreenshotService away-gating and frame cleanup', () => {
    it('blocks getSources, getDisplays, startRegionCapture, and cropRegion while away/locked', async () => {
      const screenshot = new ScreenshotService(monitoring, undefined, inactivity)
      monitoring.startMonitoring()

      // Capture a session first while active
      const session = await screenshot.startRegionCapture('1')
      expect(session.sessionId).toBeTruthy()

      // Transition to locked/away: must immediately purge staged session and block capture APIs
      ;(inactivity as unknown as { handleLockScreen: () => void }).handleLockScreen()
      expect(inactivity.isAway()).toBe(true)

      await expect(screenshot.getSources()).rejects.toBeInstanceOf(PrivacyGateError)
      expect(() => screenshot.getDisplays()).toThrowError(PrivacyGateError)
      await expect(screenshot.startRegionCapture('1')).rejects.toBeInstanceOf(PrivacyGateError)
      await expect(
        screenshot.cropRegion(session.sessionId, { x: 0, y: 0, width: 100, height: 100 })
      ).rejects.toBeInstanceOf(PrivacyGateError)

      // Returning from lock does NOT resurrect purged region capture session
      ;(inactivity as unknown as { handleUnlockScreen: () => void }).handleUnlockScreen()
      expect(inactivity.isAway()).toBe(false)
      await expect(
        screenshot.cropRegion(session.sessionId, { x: 0, y: 0, width: 100, height: 100 })
      ).rejects.toThrow(/expired or was discarded/i)
    })

    it('releases region capture frame from _regionSessions immediately upon cropRegion()', async () => {
      const screenshot = new ScreenshotService(monitoring, undefined, inactivity)
      monitoring.startMonitoring()

      const session = await screenshot.startRegionCapture('1')
      const crop = await screenshot.cropRegion(session.sessionId, {
        x: 10,
        y: 10,
        width: 100,
        height: 100
      })
      expect(crop.width).toBe(100)
      expect(crop.height).toBe(100)

      // Session entry was released immediately and cannot be reused
      await expect(
        screenshot.cropRegion(session.sessionId, { x: 10, y: 10, width: 100, height: 100 })
      ).rejects.toThrow(/expired or was discarded/i)
    })
  })

  describe('AttachmentService WebP magic bytes & CheckpointService atomic update validation', () => {
    it('validates RIFF....WEBP header on image/webp and rejects mismatched binary bytes', () => {
      const attRepo = new AttachmentRepository(db)
      const attService = new AttachmentService(join(tempRoot, 'attachments'), attRepo, monitoring)

      const valid = attService.validateAttachment({
        type: 'image',
        mimeType: 'image/webp',
        dataBase64: VALID_WEBP_BYTES.toString('base64')
      })
      expect(valid.ext).toBe('.webp')
      expect(() => attService.validateMagicBytes(valid.buffer, valid.baseMime, true)).not.toThrow()

      // PNG signature masquerading as image/webp must be rejected when forceCheck is enabled
      expect(() => attService.validateMagicBytes(VALID_PNG_BYTES, 'image/webp', true)).toThrow(
        /signature|WebP|Invalid/i
      )
    })

    it('pre-validates addAttachments in updateCheckpoint before mutating DB text or deleting attachments', async () => {
      monitoring.startMonitoring()
      const cpRepo = new CheckpointRepository(db)
      const attRepo = new AttachmentRepository(db)
      const attService = new AttachmentService(join(tempRoot, 'attachments'), attRepo, monitoring)
      const cpService = new CheckpointService(cpRepo, monitoring, attService)

      const created = await cpService.createCheckpoint('Original note text', [
        {
          type: 'image',
          mimeType: 'image/png',
          dataBase64: VALID_PNG_BYTES.toString('base64')
        }
      ])
      expect(created.attachments).toHaveLength(1)
      const originalAttId = created.attachments![0].id

      await expect(
        cpService.updateCheckpoint(
          created.id,
          'Mutated text that should NOT be saved',
          [
            {
              type: 'image',
              mimeType: 'image/svg+xml' as 'image/png',
              dataBase64: Buffer.from('<svg></svg>').toString('base64')
            }
          ],
          [originalAttId]
        )
      ).rejects.toThrow(/Unsupported image format/i)

      const reloaded = await cpService.getCheckpointById(created.id)
      expect(reloaded?.content).toBe('Original note text')
      expect(reloaded?.attachments).toHaveLength(1)
      expect(reloaded?.attachments?.[0].id).toBe(originalAttId)
    })
  })

  describe('BackupService atomic attachment replacement cleanup', () => {
    it('removes pre-restore orphaned attachment files on disk during importBackup', async () => {
      const cpRepo = new CheckpointRepository(db)
      monitoring.startMonitoring()
      cpRepo.create('Restored checkpoint')
      monitoring.stopMonitoring()
      db.pragma('wal_checkpoint(TRUNCATE)')

      const restoredImagePath = 'screenshots/restored-shot.png'
      const restoredImageSha = createHash('sha256').update(VALID_PNG_BYTES).digest('hex')
      const dbBuffer = readFileSync(dbPath)
      const dbSha = createHash('sha256').update(dbBuffer).digest('hex')

      const payload: BackupPayload = {
        manifest: {
          appName: 'Reflow',
          appVersion: '1.0.0',
          schemaVersion: 5,
          exportedAt: new Date().toISOString(),
          dbSha256: dbSha,
          checkpointsCount: 1,
          activitiesCount: 0,
          attachmentsCount: 1
        },
        databaseBase64: dbBuffer.toString('base64'),
        attachments: [
          {
            relativePath: restoredImagePath,
            dataBase64: VALID_PNG_BYTES.toString('base64'),
            sha256: restoredImageSha,
            sizeBytes: VALID_PNG_BYTES.length
          }
        ]
      }

      const backupPath = join(tempRoot, 'test.rcbackup')
      writeFileSync(backupPath, gzipSync(Buffer.from(JSON.stringify(payload), 'utf-8')))

      // Create an orphaned pre-restore attachment file on disk that is NOT in the backup archive
      const screenshotsDir = join(tempRoot, 'attachments', 'screenshots')
      mkdirSync(screenshotsDir, { recursive: true })
      const staleFile = join(screenshotsDir, 'stale-orphan.png')
      writeFileSync(staleFile, VALID_PNG_BYTES)
      expect(existsSync(staleFile)).toBe(true)

      electronMocks.showOpenDialog.mockResolvedValue({
        canceled: false,
        filePaths: [backupPath]
      })
      electronMocks.showMessageBoxSync.mockReturnValue(1)

      const backupService = new BackupService(db, dbPath)
      const result = await backupService.importBackup()

      expect(result.success).toBe(true)
      expect(result.attachmentsRestored).toBe(1)
      expect(existsSync(join(screenshotsDir, 'restored-shot.png'))).toBe(true)
      expect(existsSync(staleFile)).toBe(false)
    })
  })

  describe('NativeHostBridge error cleanup, devtools masking & pipe buffer cap', () => {
    it('sanitizes devtools:// URLs to chrome://internal', () => {
      expect(sanitizeUrl('devtools://devtools/bundled/inspector.html?remoteBase=secret')).toBe(
        'chrome://internal'
      )
    })

    it('cleans up server & subscription if initial pipe listen fails', async () => {
      const actRepo = new ActivityRepository(db)
      const actService = new ActivityService(actRepo, monitoring, inactivity)
      const bridge = new NativeHostBridge(monitoring, actService, inactivity)
      const monitoringInternal = monitoring as unknown as { _listeners: Set<unknown> }
      const listenersBefore = monitoringInternal._listeners.size

      try {
        // Invalid empty pipe path causes listen() error immediately
        await expect(bridge.start('')).rejects.toThrow()
        expect((bridge as unknown as { _server: unknown })._server).toBeNull()
        expect(monitoringInternal._listeners.size).toBe(listenersBefore)
      } finally {
        bridge.stop()
        actService.destroy()
      }
    })

    it('disconnects client socket that exceeds MAX_PENDING_PIPE_BUFFER_BYTES without full frame', async () => {
      const actRepo = new ActivityRepository(db)
      const actService = new ActivityService(actRepo, monitoring, inactivity)
      const bridge = new NativeHostBridge(monitoring, actService, inactivity)
      const pipeName = `\\\\.\\pipe\\reflow-test-pipe-${randomUUID()}`

      try {
        await bridge.start(pipeName)

        const closedByServer = await new Promise<boolean>((resolve, reject) => {
          const client = net.connect(pipeName, () => {
            // Send > 2 MB single payload without a complete frame header so pipe buffer cap closes it
            const payload = Buffer.alloc(2 * 1024 * 1024 + 1024, 0x41)
            payload.writeUInt32LE(500_000, 0)
            client.write(payload)
          })

          const timeout = setTimeout(() => {
            client.destroy()
            reject(new Error('Timed out waiting for oversized pipe disconnect'))
          }, 5000)

          client.on('close', () => {
            clearTimeout(timeout)
            resolve(true)
          })
          client.on('error', () => {
            // Connection reset by peer upon server socket.destroy() is expected on Windows named pipes
          })
        })

        expect(closedByServer).toBe(true)
      } finally {
        bridge.stop()
        actService.destroy()
      }
    })
  })

  describe('IPC sender origin verification (assertTrustedIpcSender)', () => {
    it('accepts local file:// frame from a live BrowserWindow and rejects remote/unknown origins', () => {
      const mockSender = {
        isDestroyed: () => false
      }
      const mockLiveWindow = {
        isDestroyed: () => false
      }

      electronMocks.fromWebContents.mockReturnValue(mockLiveWindow)

      expect(() =>
        assertTrustedIpcSender({
          sender: mockSender,
          senderFrame: { url: 'file:///C:/Program%20Files/ResumeCue/resources/app.asar/out/renderer/index.html' }
        } as unknown as Electron.IpcMainInvokeEvent)
      ).not.toThrow()

      expect(() =>
        assertTrustedIpcSender({
          sender: mockSender,
          senderFrame: { url: 'https://untrusted.example/attack.html' }
        } as unknown as Electron.IpcMainInvokeEvent)
      ).toThrow(/untrusted origin/i)

      electronMocks.fromWebContents.mockReturnValue(null)
      expect(() =>
        assertTrustedIpcSender({
          sender: mockSender,
          senderFrame: { url: 'file:///C:/app/index.html' }
        } as unknown as Electron.IpcMainInvokeEvent)
      ).toThrow(/unknown renderer window/i)
    })
  })
})

