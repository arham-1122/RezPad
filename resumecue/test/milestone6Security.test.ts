import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { join } from 'path'
import { tmpdir } from 'os'
import { mkdirSync, writeFileSync, readFileSync } from 'fs'
import { gzipSync } from 'zlib'
import { createHash } from 'crypto'
import { runMigrations } from '../src/main/database/migrations'
import { CheckpointRepository } from '../src/main/database/checkpointRepository'
import { ActivityRepository } from '../src/main/database/activityRepository'
import { PreferencesRepository } from '../src/main/database/preferencesRepository'
import { AttachmentRepository } from '../src/main/database/attachmentRepository'
import { MonitoringService } from '../src/main/services/monitoringService'
import { AttachmentService } from '../src/main/services/attachmentService'
import { BackupService } from '../src/main/services/backupService'
import { InactivityService } from '../src/main/services/inactivityService'
import { NativeHostBridge } from '../src/main/services/nativeHostBridge'
import { ActivityService } from '../src/main/services/activityService'
import { TrayService } from '../src/main/services/trayService'

const { mockApp, mockDialog, mockPowerMonitor } = vi.hoisted(() => {
  let listeners: Record<string, Array<() => void>> = {}
  let idleTime = 0
  let idleState = 'active'

  const powerMonitor = {
    getSystemIdleTime: vi.fn(() => idleTime),
    getSystemIdleState: vi.fn(() => idleState),
    on: vi.fn((event: string, handler: () => void) => {
      if (!listeners[event]) listeners[event] = []
      listeners[event].push(handler)
      return powerMonitor
    }),
    removeListener: vi.fn((event: string, handler: () => void) => {
      if (listeners[event]) {
        listeners[event] = listeners[event].filter((h) => h !== handler)
      }
      return powerMonitor
    }),
    trigger: (event: string) => {
      if (listeners[event]) {
        const handlers = [...listeners[event]]
        handlers.forEach((fn) => fn())
      }
    },
    setIdleTime: (t: number) => {
      idleTime = t
    },
    setIdleState: (s: string) => {
      idleState = s
    },
    reset: () => {
      listeners = {}
      idleTime = 0
      idleState = 'active'
      powerMonitor.getSystemIdleTime.mockClear()
      powerMonitor.getSystemIdleState.mockClear()
      powerMonitor.on.mockClear()
      powerMonitor.removeListener.mockClear()
    }
  }

  const app = {
    getPath: vi.fn((name: string) => join(tmpdir(), 'reflow-m6-test-userdata', name)),
    isPackaged: false,
    getVersion: () => '1.0.0',
    getName: () => 'RezPad',
    quit: vi.fn()
  }

  const dialog = {
    showSaveDialog: vi.fn(),
    showOpenDialog: vi.fn(),
    showMessageBox: vi.fn(),
    showMessageBoxSync: vi.fn()
  }

  return { mockApp: app, mockDialog: dialog, mockPowerMonitor: powerMonitor }
})

vi.mock('electron', () => {
  return {
    app: mockApp,
    dialog: mockDialog,
    powerMonitor: mockPowerMonitor,
    Tray: vi.fn().mockImplementation(() => ({
      setToolTip: vi.fn(),
      setContextMenu: vi.fn(),
      on: vi.fn(),
      destroy: vi.fn()
    })),
    Menu: {
      buildFromTemplate: vi.fn((template) => template)
    },
    nativeImage: {
      createFromPath: vi.fn(() => ({})),
      createEmpty: vi.fn(() => ({}))
    }
  }
})

describe('Milestone 6: Security, Backend Reliability & 100-User Hardening Suite', () => {
  let tempDbPath: string
  let db: Database.Database
  let testTempDir: string
  let monitoring: MonitoringService
  let checkpointRepo: CheckpointRepository
  let activityRepo: ActivityRepository
  let prefsRepo: PreferencesRepository
  let attachmentRepo: AttachmentRepository
  let attachmentService: AttachmentService

  beforeEach(() => {
    testTempDir = join(tmpdir(), `reflow-m6-test-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`)
    mkdirSync(testTempDir, { recursive: true })
    tempDbPath = join(testTempDir, 'test.db')

    db = new Database(tempDbPath)
    db.pragma('busy_timeout = 5000')
    runMigrations(db)

    checkpointRepo = new CheckpointRepository(db)
    activityRepo = new ActivityRepository(db)
    prefsRepo = new PreferencesRepository(db)
    attachmentRepo = new AttachmentRepository(db)
    monitoring = new MonitoringService()

    attachmentService = new AttachmentService(testTempDir, attachmentRepo, monitoring)
    mockPowerMonitor.reset()
    mockDialog.showSaveDialog.mockReset()
    mockDialog.showOpenDialog.mockReset()
    mockDialog.showMessageBoxSync.mockReset()
  })

  afterEach(() => {
    monitoring.stopMonitoring()
    try {
      db.close()
    } catch {
      // Ignore already-closed test database
    }
  })

  describe('1. Master Privacy Gate & Session Epoch Invalidation', () => {
    it('initializes with monitoring strictly OFF and valid epoch counters', () => {
      expect(monitoring.isMonitoringActive()).toBe(false)
      expect(monitoring.canCollect()).toBe(false)
      const epoch0 = monitoring.getEpoch()
      expect(typeof epoch0).toBe('number')
      // While monitoring is OFF, no epoch is valid for collection
      expect(monitoring.isEpochValid(epoch0)).toBe(false)
      expect(monitoring.isEpochValid(epoch0 + 999)).toBe(false)
    })

    it('increments epoch on start and stop, invalidating in-flight async operations', async () => {
      const epochBefore = monitoring.getEpoch()

      // Start monitoring
      monitoring.startMonitoring()
      expect(monitoring.isMonitoringActive()).toBe(true)
      expect(monitoring.canCollect()).toBe(true)
      const activeEpoch = monitoring.getEpoch()
      expect(activeEpoch).toBeGreaterThan(epochBefore)
      expect(monitoring.isEpochValid(activeEpoch)).toBe(true)
      expect(monitoring.isEpochValid(epochBefore)).toBe(false)

      // Simulate an async operation that captured activeEpoch
      let asyncWorkCompleted = false
      let asyncWorkRejected = false

      const inFlightWorker = async (): Promise<void> => {
        const capturedEpoch = monitoring.getEpoch()
        // Simulate async delay across IPC / process boundary
        await new Promise((r) => setTimeout(r, 50))

        // Check gate and epoch before committing
        if (!monitoring.canCollect() || !monitoring.isEpochValid(capturedEpoch)) {
          asyncWorkRejected = true
          return
        }
        asyncWorkCompleted = true
      }

      const promise = inFlightWorker()

      // Stop monitoring immediately while worker is mid-flight
      monitoring.stopMonitoring()
      expect(monitoring.canCollect()).toBe(false)

      await promise

      expect(asyncWorkCompleted).toBe(false)
      expect(asyncWorkRejected).toBe(true)
    })
  })

  describe('2. AttachmentService Path Traversal & Magic Byte Security', () => {
    it('strictly rejects relative path traversal attempts in resolveSecurePath', () => {
      const traversalPaths = [
        '../secrets.json',
        '../../windows/system32/calc.exe',
        'audio/../../cmd.exe',
        '..\\..\\malicious.bat',
        'screenshots/../../../boot.ini'
      ]

      for (const p of traversalPaths) {
        expect(() => attachmentService.resolveSecurePath(p)).toThrow(/traversal/i)
      }
    })

    it('strictly rejects absolute paths in resolveSecurePath', () => {
      const absolutePaths = [
        'C:\\Windows\\System32\\cmd.exe',
        'D:\\Sensitive\\doc.pdf',
        '\\\\unc-share\\payload.exe',
        '/etc/passwd'
      ]

      for (const p of absolutePaths) {
        expect(() => attachmentService.resolveSecurePath(p)).toThrow(/traversal|outside/i)
      }
    })

    it('strictly rejects null bytes in resolveSecurePath', () => {
      expect(() => attachmentService.resolveSecurePath('audio/test\0.png')).toThrow(/traversal/i)
    })

    it('strictly validates PNG magic bytes when forceCheck is enabled', () => {
      const validPngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
      expect(() => attachmentService.validateMagicBytes(validPngHeader, 'image/png', true)).not.toThrow()

      // MZ executable header disguised as PNG
      const fakePng = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00])
      expect(() => attachmentService.validateMagicBytes(fakePng, 'image/png', true)).toThrow(/signature/i)
    })

    it('strictly validates WebM EBML magic bytes when forceCheck is enabled', () => {
      const validWebmHeader = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81])
      expect(() => attachmentService.validateMagicBytes(validWebmHeader, 'audio/webm', true)).not.toThrow()

      // Plain text or shell script disguised as audio/webm
      const fakeWebm = Buffer.from('#!/bin/bash\nrm -rf /')
      expect(() => attachmentService.validateMagicBytes(fakeWebm, 'audio/webm', true)).toThrow(/signature/i)
    })

    it('strictly validates JPEG and WAV signatures when forceCheck is enabled', () => {
      const validJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
      expect(() => attachmentService.validateMagicBytes(validJpeg, 'image/jpeg', true)).not.toThrow()

      const fakeJpeg = Buffer.from([0x00, 0x00, 0x00, 0x00])
      expect(() => attachmentService.validateMagicBytes(fakeJpeg, 'image/jpeg', true)).toThrow(/signature/i)

      const validWav = Buffer.concat([
        Buffer.from('RIFF'),
        Buffer.from([0x24, 0x00, 0x00, 0x00]),
        Buffer.from('WAVEfmt ')
      ])
      expect(() => attachmentService.validateMagicBytes(validWav, 'audio/wav', true)).not.toThrow()

      const fakeWav = Buffer.from('FAKE$WAVEfmt ')
      expect(() => attachmentService.validateMagicBytes(fakeWav, 'audio/wav', true)).toThrow(/signature/i)
    })
  })

  describe('3. BackupService Security Limits, Checksums & Backward Compatibility', () => {
    it('strictly rejects backup files exceeding compressed size limits', async () => {
      const backupService = new BackupService(db, tempDbPath)
      backupService.maxCompressedBytes = 20
      const oversizedPath = join(testTempDir, 'huge.rcbackup')
      // Create a 50-byte mock file which exceeds the 20-byte configured limit
      writeFileSync(oversizedPath, Buffer.alloc(50))

      mockDialog.showOpenDialog.mockResolvedValueOnce({
        canceled: false,
        filePaths: [oversizedPath]
      })

      const result = await backupService.importBackup()
      expect(result.success).toBe(false)
      expect(result.error).toContain('exceeds maximum allowable file size')
    })

    it('verifies SHA-256 database checksum and rolls back on mismatch', async () => {
      const backupService = new BackupService(db, tempDbPath)
      const testBackupPath = join(testTempDir, 'corrupt-checksum.rcbackup')

      const originalDbBytes = readFileSync(tempDbPath)
      const payload = {
        manifest: {
          appName: 'RezPad',
          appVersion: '1.0.0',
          schemaVersion: 4,
          exportedAt: new Date().toISOString(),
          checkpointsCount: 1,
          activitiesCount: 0,
          attachmentsCount: 0,
          dbSha256: '0000000000000000000000000000000000000000000000000000000000000000' // Deliberately wrong
        },
        databaseBase64: originalDbBytes.toString('base64'),
        attachments: []
      }

      writeFileSync(testBackupPath, gzipSync(Buffer.from(JSON.stringify(payload))))

      mockDialog.showOpenDialog.mockResolvedValueOnce({
        canceled: false,
        filePaths: [testBackupPath]
      })
      mockDialog.showMessageBoxSync.mockReturnValueOnce(1)

      const result = await backupService.importBackup()
      expect(result.success).toBe(false)
      expect(result.error).toContain('checksum mismatch')
    })

    it('seamlessly supports RezPad and legacy Reflow / ResumeCue appName manifests', async () => {
      const backupService = new BackupService(db, tempDbPath)
      db.pragma('wal_checkpoint(TRUNCATE)')
      const validDbBytes = readFileSync(tempDbPath)
      const validHash = createHash('sha256').update(validDbBytes).digest('hex')

      for (const appName of ['RezPad', 'Reflow', 'ResumeCue']) {
        const testPath = join(testTempDir, `${appName}-test.rcbackup`)
        const payload = {
          manifest: {
            appName,
            appVersion: '1.0.0',
            schemaVersion: 4,
            exportedAt: new Date().toISOString(),
            checkpointsCount: 0,
            activitiesCount: 0,
            attachmentsCount: 0,
            dbSha256: validHash
          },
          databaseBase64: validDbBytes.toString('base64'),
          attachments: []
        }

        writeFileSync(testPath, gzipSync(Buffer.from(JSON.stringify(payload))))

        mockDialog.showOpenDialog.mockResolvedValueOnce({
          canceled: false,
          filePaths: [testPath]
        })
        mockDialog.showMessageBoxSync.mockReturnValueOnce(1)

        const result = await backupService.importBackup()
        expect(result.success).toBe(true)
      }
    })
  })

  describe('4. Chrome Extension Standby & Tab Activity Gate', () => {
    it('rejects TAB_ACTIVITY while system is in standby even if monitoring is ON', () => {
      monitoring.startMonitoring()
      expect(monitoring.isMonitoringActive()).toBe(true)

      const inactivityService = new InactivityService(monitoring, db)
      inactivityService.start()

      const bridge = new NativeHostBridge(
        monitoring,
        new ActivityService(activityRepo, monitoring),
        inactivityService
      )
      const mockSocket = {
        write: vi.fn(),
        destroyed: false
      }

      // Simulate lock-screen / standby
      mockPowerMonitor.trigger('lock-screen')
      expect(inactivityService.isAway()).toBe(true)

      // Send TAB_ACTIVITY through bridge while in standby
      ;(
        bridge as unknown as {
          handleMessage: (
            socket: typeof mockSocket,
            message: Record<string, unknown>
          ) => void
        }
      ).handleMessage(mockSocket, {
        type: 'TAB_ACTIVITY',
        tabTitle: 'Standby Secret Page',
        url: 'https://example.com/standby',
        browserName: 'Google Chrome',
        timestamp: new Date().toISOString()
      })

      // Zero sessions saved because of standby gate
      expect(activityRepo.findAll({ sourceType: 'browser' }).length).toBe(0)
      expect(mockSocket.write).toHaveBeenCalled()

      inactivityService.stop()
    })
  })

  describe('5. SQLite Busy Timeout & Optimized Pagination', () => {
    it('verifies PRAGMA busy_timeout is set to 5000ms', () => {
      const busyTimeout = db.pragma('busy_timeout', { simple: true })
      expect(busyTimeout).toBe(5000)
    })

    it('paginates checkpoints and counts total rows correctly', () => {
      for (let i = 1; i <= 10; i++) {
        checkpointRepo.create(`Checkpoint ${i}`)
      }

      expect(checkpointRepo.count()).toBe(10)

      const page1 = checkpointRepo.findAll({ limit: 4, offset: 0 })
      expect(page1.length).toBe(4)
      expect(page1[0].content).toBe('Checkpoint 10')
      expect(page1[3].content).toBe('Checkpoint 7')

      const page2 = checkpointRepo.findAll({ limit: 4, offset: 4 })
      expect(page2.length).toBe(4)
      expect(page2[0].content).toBe('Checkpoint 6')
      expect(page2[3].content).toBe('Checkpoint 3')

      const page3 = checkpointRepo.findAll({ limit: 4, offset: 8 })
      expect(page3.length).toBe(2)
      expect(page3[0].content).toBe('Checkpoint 2')
      expect(page3[1].content).toBe('Checkpoint 1')
    })

    it('paginates activity sessions and counts total rows correctly', () => {
      for (let i = 1; i <= 15; i++) {
        activityRepo.createSession({
          sourceType: 'desktop',
          applicationName: `App_${i}`,
          startedAt: new Date(Date.now() + i * 1000).toISOString()
        })
      }

      expect(activityRepo.count()).toBe(15)

      const page1 = activityRepo.findAll({ limit: 5, offset: 0 })
      expect(page1.length).toBe(5)
      expect(page1[0].applicationName).toBe('App_15')

      const page2 = activityRepo.findAll({ limit: 5, offset: 5 })
      expect(page2.length).toBe(5)
      expect(page2[0].applicationName).toBe('App_10')

      const page3 = activityRepo.findAll({ limit: 5, offset: 10 })
      expect(page3.length).toBe(5)
      expect(page3[0].applicationName).toBe('App_5')
    })
  })

  describe('6. System Tray & Window Close Lifecycle with User Preference', () => {
    it('respects closeToTray=false by allowing window close and quit', () => {
      prefsRepo.setPreference('closeToTray', false)

      const mockEvent = {
        preventDefault: vi.fn()
      } as unknown as Electron.Event

      const mockWin = {
        hide: vi.fn()
      } as unknown as Electron.BrowserWindow

      const trayService = new TrayService(() => mockWin, monitoring, prefsRepo)

      // Monitoring is OFF, closeToTray is false
      const result = trayService.handleWindowClose(mockEvent, mockWin)

      // Event should NOT be prevented, window should NOT be hidden, returns false to allow close
      expect(mockEvent.preventDefault).not.toHaveBeenCalled()
      expect(mockWin.hide).not.toHaveBeenCalled()
      expect(result).toBe(false)
    })

    it('respects closeToTray=true by hiding window to system tray smoothly', () => {
      prefsRepo.setPreference('closeToTray', true)

      const mockEvent = {
        preventDefault: vi.fn()
      } as unknown as Electron.Event

      const mockWin = {
        hide: vi.fn()
      } as unknown as Electron.BrowserWindow

      const trayService = new TrayService(() => mockWin, monitoring, prefsRepo)

      // Monitoring is OFF, closeToTray is true
      const result = trayService.handleWindowClose(mockEvent, mockWin)

      // Event should be prevented, window hidden to tray, returns true
      expect(mockEvent.preventDefault).toHaveBeenCalled()
      expect(mockWin.hide).toHaveBeenCalled()
      expect(result).toBe(true)
    })
  })
})
