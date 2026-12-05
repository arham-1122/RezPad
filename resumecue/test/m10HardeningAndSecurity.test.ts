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
  const setPath = vi.fn()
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
  const overlayInstances: Array<{
    listeners: Record<string, Array<() => void>>
    closedCount: number
    emitClosed: () => void
  }> = []
  return {
    showOpenDialog,
    showSaveDialog,
    showMessageBoxSync,
    getPath,
    setPath,
    fromWebContents,
    getAllDisplays,
    getPrimaryDisplay,
    getSources,
    powerMonitor,
    overlayInstances
  }
})

vi.mock('electron', () => {
  class MockBrowserWindow {
    public static fromWebContents = electronMocks.fromWebContents
    public listeners: Record<string, Array<() => void>> = {}
    public closedCount = 0
    private _destroyed = false
    public webContents = {
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      isDestroyed: () => false,
      send: vi.fn()
    }
    constructor() {
      electronMocks.overlayInstances.push(this)
    }
    on(ev: string, fn: () => void): void {
      if (!this.listeners[ev]) this.listeners[ev] = []
      this.listeners[ev].push(fn)
    }
    removeAllListeners(ev: string): void {
      delete this.listeners[ev]
    }
    loadURL = vi.fn()
    loadFile = vi.fn()
    show = vi.fn()
    focus = vi.fn()
    isDestroyed = (): boolean => this._destroyed
    close = vi.fn(() => {
      this._destroyed = true
      this.closedCount++
    })
    emitClosed(): void {
      this._destroyed = true
      for (const fn of this.listeners['closed'] || []) {
        fn()
      }
    }
  }
  return {
    app: { getPath: electronMocks.getPath, setPath: electronMocks.setPath },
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
    BrowserWindow: MockBrowserWindow,
    powerMonitor: electronMocks.powerMonitor
  }
})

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
import {
  pinLegacyUserDataPath,
  resolveUserDataDir,
  LEGACY_COMPAT_APP_DIR
} from '../src/main/utils/appPaths'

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

describe('RezPad Security, Data Integrity & IPC Hardening', () => {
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
    electronMocks.overlayInstances.length = 0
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

    it('purges owned session on OS overlay closed event without disturbing newer captures, and skips restore on shutdown', async () => {
      const mockMainWin = {
        isDestroyed: vi.fn(() => false),
        isVisible: vi.fn(() => true),
        hide: vi.fn(),
        show: vi.fn(),
        focus: vi.fn(),
        webContents: {
          isDestroyed: vi.fn(() => false),
          send: vi.fn()
        }
      }
      const screenshot = new ScreenshotService(
        monitoring,
        () => mockMainWin as unknown as Electron.BrowserWindow,
        inactivity
      )
      monitoring.startMonitoring()

      // 1) Start capture #1 (opens overlay #1) and trigger OS-level close
      const s1 = await screenshot.startRegionCapture('1')
      expect(electronMocks.overlayInstances).toHaveLength(1)
      const overlay1 = electronMocks.overlayInstances[0]
      overlay1.emitClosed()

      await expect(
        screenshot.cropRegion(s1.sessionId, { x: 10, y: 10, width: 50, height: 50 })
      ).rejects.toThrow(/expired or was discarded/i)

      // 2) Start capture #2 (opens overlay #2); firing stale overlay #1 closed event again must NOT erase #2
      mockMainWin.show.mockClear()
      mockMainWin.focus.mockClear()
      const s2 = await screenshot.startRegionCapture('1')
      expect(electronMocks.overlayInstances).toHaveLength(2)
      overlay1.emitClosed()
      expect(screenshot.getActiveRegionSession()?.sessionId).toBe(s2.sessionId)

      // 3) App shutdown cleanup clears all sessions and does NOT restore/flash main window
      screenshot.clearAllRegionSessions(true)
      expect(mockMainWin.show).not.toHaveBeenCalled()
      expect(mockMainWin.focus).not.toHaveBeenCalled()
      await expect(
        screenshot.cropRegion(s2.sessionId, { x: 10, y: 10, width: 50, height: 50 })
      ).rejects.toThrow(/expired or was discarded/i)
    })
  })

  describe('AttachmentService Full 9-MIME Magic Bytes & Checkpoint Atomic Update Validation', () => {
    it('enforces real binary signatures via validateAttachment() across all 9 supported MIME types without test bypass', () => {
      const attRepo = new AttachmentRepository(db)
      const attService = new AttachmentService(join(tempRoot, 'attachments'), attRepo, monitoring)

      const validPayloads: Array<{ type: 'image' | 'audio'; mimeType: string; bytes: Buffer; ext: string }> = [
        { type: 'image', mimeType: 'image/png', bytes: VALID_PNG_BYTES, ext: '.png' },
        { type: 'image', mimeType: 'image/jpeg', bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), ext: '.jpg' },
        { type: 'image', mimeType: 'image/webp', bytes: VALID_WEBP_BYTES, ext: '.webp' },
        { type: 'audio', mimeType: 'audio/webm', bytes: Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42]), ext: '.webm' },
        { type: 'audio', mimeType: 'audio/wav', bytes: Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt '), ext: '.wav' },
        { type: 'audio', mimeType: 'audio/ogg', bytes: Buffer.from('OggS\x00\x02\x00\x00'), ext: '.ogg' },
        { type: 'audio', mimeType: 'audio/mp4', bytes: Buffer.from('\x00\x00\x00\x18ftypisom\x00\x00\x02\x00'), ext: '.mp4' },
        { type: 'audio', mimeType: 'audio/aac', bytes: Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x02, 0x1f, 0xfc]), ext: '.aac' },
        { type: 'audio', mimeType: 'audio/aac', bytes: Buffer.from('ADIF\x00\x01\x02\x03'), ext: '.aac' },
        { type: 'audio', mimeType: 'audio/mpeg', bytes: Buffer.from('ID3\x03\x00\x00\x00\x00'), ext: '.mp3' },
        { type: 'audio', mimeType: 'audio/mpeg', bytes: Buffer.from([0xff, 0xfb, 0x90, 0x64]), ext: '.mp3' }
      ]

      for (const sample of validPayloads) {
        const res = attService.validateAttachment({
          type: sample.type,
          mimeType: sample.mimeType,
          dataBase64: sample.bytes.toString('base64')
        })
        expect(res.ext).toBe(sample.ext)
      }

      const invalidPayloads: Array<{ type: 'image' | 'audio'; mimeType: string; bytes: Buffer }> = [
        // Undersized / truncated 1-3 byte stubs (including 2-byte MZ executable stub)
        { type: 'image', mimeType: 'image/png', bytes: Buffer.from('MZ') },
        { type: 'audio', mimeType: 'audio/webm', bytes: Buffer.from([0x01]) },
        { type: 'image', mimeType: 'image/jpeg', bytes: Buffer.from([0xff, 0xd8]) },
        { type: 'image', mimeType: 'image/webp', bytes: Buffer.from('RIFF\x10\x00\x00\x00WEBP'.slice(0, 10)) },
        // Mismatched container bytes
        { type: 'image', mimeType: 'image/png', bytes: Buffer.from('NOT_A_PNG_HEADER') },
        { type: 'image', mimeType: 'image/jpeg', bytes: VALID_PNG_BYTES },
        { type: 'image', mimeType: 'image/webp', bytes: VALID_PNG_BYTES },
        { type: 'audio', mimeType: 'audio/webm', bytes: Buffer.from('#!/bin/sh\necho pwned') },
        { type: 'audio', mimeType: 'audio/wav', bytes: VALID_WEBP_BYTES }, // RIFF....WEBP rejected as audio/wav
        { type: 'audio', mimeType: 'audio/ogg', bytes: Buffer.from('RIFF\x24\x00\x00\x00WAVE') },
        { type: 'audio', mimeType: 'audio/mp4', bytes: Buffer.from('OggS\x00\x02\x00\x00') },
        { type: 'audio', mimeType: 'audio/aac', bytes: Buffer.from([0xff, 0xfb, 0x90, 0x64]) }, // MP3 frame rejected as AAC
        { type: 'audio', mimeType: 'audio/aac', bytes: Buffer.from('\x00\x00\x00\x18ftypisom') }, // MP4 ftyp rejected as ADTS/ADIF AAC
        { type: 'audio', mimeType: 'audio/mpeg', bytes: Buffer.from([0xff, 0xf1, 0x50, 0x80]) } // AAC ADTS (layer 00) rejected as MPEG
      ]

      for (const bad of invalidPayloads) {
        expect(() =>
          attService.validateAttachment({
            type: bad.type,
            mimeType: bad.mimeType,
            dataBase64: bad.bytes.toString('base64')
          })
        ).toThrow(/signature|header|Invalid/i)
      }

      // Malformed / invalid base64 payload must fail
      expect(() =>
        attService.validateAttachment({
          type: 'image',
          mimeType: 'image/png',
          dataBase64: '!!!not-valid-base64!!!'
        })
      ).toThrow(/Invalid base64/i)
    })

    it('pre-validates addAttachments in createCheckpoint & updateCheckpoint before mutating DB or deleting attachments', async () => {
      monitoring.startMonitoring()
      const cpRepo = new CheckpointRepository(db)
      const attRepo = new AttachmentRepository(db)
      const attService = new AttachmentService(join(tempRoot, 'attachments'), attRepo, monitoring)
      const cpService = new CheckpointService(cpRepo, monitoring, attService)

      // createCheckpoint rejects bad magic bytes cleanly with 0 DB rows created
      await expect(
        cpService.createCheckpoint('Should not persist', [
          {
            type: 'image',
            mimeType: 'image/png',
            dataBase64: Buffer.from('MZ-stub-not-png').toString('base64')
          }
        ])
      ).rejects.toThrow(/signature/i)
      expect(await cpService.getCheckpoints()).toHaveLength(0)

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
              mimeType: 'image/webp',
              dataBase64: Buffer.from('MZ').toString('base64')
            }
          ],
          [originalAttId]
        )
      ).rejects.toThrow(/signature/i)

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
          appName: 'RezPad',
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
    }, 15000)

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
    }, 15000)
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

  describe('Legacy userData path pinning (appPaths)', () => {
    it('pins Electron userData to %APPDATA%\\ResumeCue and resolves app.getPath(userData)', () => {
      const fakeAppData = join(tmpdir(), 'reflow-fake-appdata')
      const fakeUserData = join(fakeAppData, LEGACY_COMPAT_APP_DIR)

      electronMocks.getPath.mockImplementation((name: string) =>
        name === 'appData' ? fakeAppData : fakeUserData
      )
      electronMocks.setPath.mockClear()

      const pinned = pinLegacyUserDataPath()
      expect(pinned).toBe(fakeUserData)
      expect(electronMocks.setPath).toHaveBeenCalledWith('userData', fakeUserData)
      expect(resolveUserDataDir()).toBe(fakeUserData)

      // Restore default mock implementation
      electronMocks.getPath.mockImplementation(() => tmpdir())
    })
  })

  describe('Checkpoint Attachment Ownership Isolation', () => {
    it('ignores foreign removeAttachmentIds in updateCheckpoint so another checkpoint attachment cannot be deleted', async () => {
      monitoring.startMonitoring()
      const checkpointRepo = new CheckpointRepository(db)
      const attachmentRepo = new AttachmentRepository(db)
      const attachmentsDir = join(tempRoot, 'attachments-isolation')
      const attachmentService = new AttachmentService(attachmentsDir, attachmentRepo, monitoring)
      const checkpointService = new CheckpointService(checkpointRepo, monitoring, attachmentService)

      const cpA = await checkpointService.createCheckpoint('Checkpoint A', [
        { type: 'image', mimeType: 'image/png', dataBase64: VALID_PNG_BYTES.toString('base64') }
      ])
      const cpB = await checkpointService.createCheckpoint('Checkpoint B', [
        { type: 'image', mimeType: 'image/png', dataBase64: VALID_PNG_BYTES.toString('base64') }
      ])

      const attA = cpA.attachments![0]
      const attB = cpB.attachments![0]

      // Attempt to delete Checkpoint B's attachment via Checkpoint A's updateCheckpoint call
      const updatedA = await checkpointService.updateCheckpoint(
        cpA.id,
        'Checkpoint A Updated',
        undefined,
        [attB.id]
      )

      expect(updatedA.attachments).toHaveLength(1)
      expect(updatedA.attachments![0].id).toBe(attA.id)

      const verifiedB = await checkpointService.getCheckpointById(cpB.id)
      expect(verifiedB?.attachments).toHaveLength(1)
      expect(verifiedB?.attachments![0].id).toBe(attB.id)
      expect(attachmentService.getAttachmentData(attB.id)).not.toBeNull()
    })
  })
})

