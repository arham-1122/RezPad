import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { join, resolve } from 'path'
import { tmpdir } from 'os'
import { unlinkSync, existsSync, mkdirSync, writeFileSync, readFileSync } from 'fs'
import { randomUUID } from 'crypto'
import { gzipSync } from 'zlib'
import { runMigrations } from '../src/main/database/migrations'
import { ActivityRepository } from '../src/main/database/activityRepository'
import { CheckpointRepository } from '../src/main/database/checkpointRepository'
import { AttachmentRepository } from '../src/main/database/attachmentRepository'
import { MonitoringService } from '../src/main/services/monitoringService'
import { AttachmentService } from '../src/main/services/attachmentService'
import { BackupService } from '../src/main/services/backupService'
import { TrayService } from '../src/main/services/trayService'

// Setup hoisted mocks for Electron dialog, Tray, Menu, app, etc.
const { mockDialog, mockApp, mockMenu, mockTrayInstances } = vi.hoisted(() => {
  const dialog = {
    showSaveDialog: vi.fn(),
    showOpenDialog: vi.fn(),
    showMessageBoxSync: vi.fn()
  }

  const app = {
    getPath: vi.fn((name: string) => {
      return join(tmpdir(), `resumecue_test_userdata_${name}`)
    }),
    getVersion: vi.fn(() => '1.0.0'),
    quit: vi.fn()
  }

  const menu = {
    buildFromTemplate: vi.fn((template) => ({ template }))
  }

  interface MockMenuItem {
    label?: string
  }

  interface MockTrayInstance {
    tooltip: string
    contextMenu: { template: MockMenuItem[] } | null
    listeners: Record<string, Array<() => void>>
  }

  const trayInstances: MockTrayInstance[] = []

  return { mockDialog: dialog, mockApp: app, mockMenu: menu, mockTrayInstances: trayInstances }
})

vi.mock('electron', () => {
  class MockTray {
    public tooltip: string = ''
    public contextMenu: { template: Array<{ label?: string }> } | null = null
    public listeners: Record<string, Array<() => void>> = {}

    constructor() {
      mockTrayInstances.push(this)
    }

    setToolTip(tip: string): void {
      this.tooltip = tip
    }

    setContextMenu(menu: { template: Array<{ label?: string }> }): void {
      this.contextMenu = menu
    }

    on(event: string, handler: () => void): this {
      if (!this.listeners[event]) this.listeners[event] = []
      this.listeners[event].push(handler)
      return this
    }

    destroy(): void {
      this.listeners = {}
    }
  }

  return {
    dialog: mockDialog,
    app: mockApp,
    Menu: mockMenu,
    Tray: MockTray,
    nativeImage: {
      createEmpty: vi.fn(() => ({})),
      createFromPath: vi.fn(() => ({
        resize: vi.fn(() => ({}))
      }))
    },
    BrowserWindow: vi.fn()
  }
})

describe('ResumeCue Production QA Verification Suite', () => {
  let db: Database.Database
  let dbPath: string
  let testTempDir: string
  let monitoring: MonitoringService
  let activityRepo: ActivityRepository
  let checkpointRepo: CheckpointRepository
  let attachmentRepo: AttachmentRepository
  let attachmentService: AttachmentService

  beforeEach(() => {
    testTempDir = join(tmpdir(), `resumecue_qa_${randomUUID()}`)
    mkdirSync(testTempDir, { recursive: true })
    dbPath = join(testTempDir, 'resumecue_qa.db')

    db = new Database(dbPath)
    runMigrations(db)

    monitoring = new MonitoringService()
    activityRepo = new ActivityRepository(db)
    checkpointRepo = new CheckpointRepository(db)
    attachmentRepo = new AttachmentRepository(db)
    attachmentService = new AttachmentService(testTempDir, attachmentRepo, monitoring)

    vi.clearAllMocks()
    mockTrayInstances.length = 0
  })

  afterEach(() => {
    try {
      db.close()
    } catch {
      // Ignore already-closed test DB
    }
    try {
      if (existsSync(dbPath)) unlinkSync(dbPath)
    } catch {
      // Ignore Windows temp DB unlink locks
    }
  })

  describe('1. Windows Installer & Registry Configuration Audit', () => {
    it('electron-builder.yml has correct NSIS, packaging, and data preservation config', () => {
      const configPath = resolve(__dirname, '../electron-builder.yml')
      expect(existsSync(configPath)).toBe(true)
      const content = readFileSync(configPath, 'utf-8')

      // App identity & display branding
      expect(content).toContain('appId: com.resumecue.app')
      expect(content).toContain('productName: RezPad')
      expect(content).toContain('shortcutName: RezPad')
      expect(content).toContain('uninstallDisplayName: RezPad')
      expect(content).toContain('artifactName: RezPad-${version}-setup.${ext}')
      expect(content).toContain('executableName: resumecue')

      // NSIS packaging
      expect(content).toContain('target: nsis')
      expect(content).toContain('oneClick: false')
      expect(content).toContain('allowToChangeInstallationDirectory: true')

      // User data preservation
      expect(content).toContain('deleteAppDataOnUninstall: false')

      // Pinned userData compatibility check & single-instance lock in main entrypoint
      const mainIndexContent = readFileSync(resolve(__dirname, '../src/main/index.ts'), 'utf-8')
      const lines = mainIndexContent.split(/\r?\n/)
      expect(lines[0]).toContain("./utils/appPaths")
      expect(mainIndexContent).toContain('requestSingleInstanceLock')
      expect(mainIndexContent).toContain("second-instance")
      expect(mainIndexContent).not.toContain("'Access-Control-Allow-Origin': '*'")

      // Chrome Extension manifest branding & preserved key
      const chromeManifest = JSON.parse(
        readFileSync(resolve(__dirname, '../../extensions/chrome/manifest.json'), 'utf-8')
      ) as { name?: string; action?: { default_title?: string }; key?: string }
      expect(chromeManifest.name).toBe('RezPad Companion')
      expect(chromeManifest.action?.default_title).toBe('RezPad Companion')
      expect(typeof chromeManifest.key).toBe('string')
      expect(chromeManifest.key!.length).toBeGreaterThan(100)

      // Extra resources
      expect(content).toContain('from: native-host')
      expect(content).toContain('to: native-host')
      expect(content).toContain('from: ../extensions')
      expect(content).toContain('to: extensions')
    })

    it('build/installer.nsh cleanly registers and unregisters only ResumeCue keys', () => {
      const nshPath = resolve(__dirname, '../build/installer.nsh')
      expect(existsSync(nshPath)).toBe(true)
      const content = readFileSync(nshPath, 'utf-8')

      // Custom install writes HKCU NativeMessagingHosts key
      expect(content).toContain('WriteRegStr HKCU "Software\\Google\\Chrome\\NativeMessagingHosts\\com.resumecue.native_host"')
      expect(content).toContain('$INSTDIR\\resources\\native-host\\com.resumecue.native_host.json')

      // Custom uninstall deletes only the ResumeCue subkey, preserving all other Chrome keys
      expect(content).toContain('DeleteRegKey HKCU "Software\\Google\\Chrome\\NativeMessagingHosts\\com.resumecue.native_host"')
      expect(content).not.toContain('DeleteRegKey HKCU "Software\\Google\\Chrome\\NativeMessagingHosts"')
    })

    it('com.resumecue.native_host.json uses portable template and valid extension origin', () => {
      const manifestPath = resolve(__dirname, '../native-host/com.resumecue.native_host.json')
      expect(existsSync(manifestPath)).toBe(true)
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8').replace(/^\uFEFF/, ''))

      expect(manifest.name).toBe('com.resumecue.native_host')
      expect(manifest.type).toBe('stdio')
      expect(manifest.path).toBe('resumecue-host.exe')
      expect(existsSync(resolve(__dirname, '../native-host/resumecue-host.exe'))).toBe(true)
      expect(manifest.allowed_origins).toContain(
        'chrome-extension://mckmebgbfmfijinodnhamikhjcmgogdf/'
      )
    })

    it('named pipe name is consistent across C# host, Electron bridge and documentation', () => {
      const csPath = resolve(__dirname, '../native-host/Program.cs')
      expect(existsSync(csPath)).toBe(true)
      const csCode = readFileSync(csPath, 'utf-8')
      expect(csCode).toContain('private const string DefaultPipeName = "resumecue-native-messaging";')

      const bridgePath = resolve(__dirname, '../src/main/services/nativeHostBridge.ts')
      expect(existsSync(bridgePath)).toBe(true)
      const bridgeCode = readFileSync(bridgePath, 'utf-8')
      expect(bridgeCode).toContain("const PIPE_NAME = '\\\\\\\\.\\\\pipe\\\\resumecue-native-messaging'")
    })

    it('default global shortcut is Ctrl+Alt+Shift+S across implementation, settings and docs', () => {
      const shortcutServicePath = resolve(__dirname, '../src/main/services/shortcutService.ts')
      const shortcutCode = readFileSync(shortcutServicePath, 'utf-8')
      expect(shortcutCode).toContain("DEFAULT_ACCELERATOR = 'CommandOrControl+Alt+Shift+S'")

      const settingsPath = resolve(__dirname, '../src/renderer/src/components/SettingsView.tsx')
      const settingsCode = readFileSync(settingsPath, 'utf-8')
      expect(settingsCode).toContain('CommandOrControl+Alt+Shift+S')
      expect(settingsCode).toContain('Ctrl+Alt+Shift+S')

      const rootReadme = readFileSync(resolve(__dirname, '../../README.md'), 'utf-8')
      expect(rootReadme).toContain('Ctrl + Alt + Shift + S')

      const appReadme = readFileSync(resolve(__dirname, '../README.md'), 'utf-8')
      expect(appReadme).toContain('Ctrl + Alt + Shift + S')
    })
  })

  describe('2. Crash Recovery & Session Finalization', () => {
    it('detects and recovers unended sessions from prior crashes on startup', () => {
      // Simulate an unclosed session from an unexpected application crash
      const pastTime = new Date(Date.now() - 30 * 60 * 1000).toISOString()
      const lastSeen = new Date(Date.now() - 25 * 60 * 1000).toISOString()

      const created = activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'VS Code',
        processName: 'Code.exe',
        processId: 1234,
        executablePath: 'C:\\Program Files\\VSCode\\Code.exe',
        windowTitle: 'index.ts - ResumeCue',
        startedAt: pastTime,
        lastSeenAt: lastSeen
      })

      // Verify it is currently unended
      const before = activityRepo.findById(created.id)
      expect(before?.endedAt).toBeNull()
      expect(before?.endedReason).toBeNull()

      // Run crash recovery
      const recoveredCount = activityRepo.recoverOrphanedSessions()
      expect(recoveredCount).toBe(1)

      // Verify the session is now cleanly closed
      const after = activityRepo.findById(created.id)
      expect(after?.endedAt).toBe(lastSeen)
      expect(after?.endedReason).toBe('crash_recovery')
    })

    it('preserves clean exit sessions without modifying them', () => {
      const pastTime = new Date(Date.now() - 10 * 60 * 1000).toISOString()
      const endTime = new Date(Date.now() - 5 * 60 * 1000).toISOString()

      const created = activityRepo.createSession({
        sourceType: 'desktop',
        applicationName: 'Figma',
        startedAt: pastTime,
        endedAt: endTime,
        endedReason: 'clean_exit'
      })

      const recoveredCount = activityRepo.recoverOrphanedSessions()
      expect(recoveredCount).toBe(0)

      const checked = activityRepo.findById(created.id)
      expect(checked?.endedAt).toBe(endTime)
      expect(checked?.endedReason).toBe('clean_exit')
    })
  })

  describe('3. Backup Service Export, Integrity Verification & Restore', () => {
    it('exports database and attachments into valid .rcbackup archive', async () => {
      // Create sample checkpoint
      checkpointRepo.create('Release QA Checkpoint: Testing backup and restore flow')

      const backupService = new BackupService(db, dbPath)

      const exportDest = join(testTempDir, 'export-test.rcbackup')
      mockDialog.showSaveDialog.mockResolvedValueOnce({
        canceled: false,
        filePath: exportDest
      })

      const result = await backupService.exportBackup()
      expect(result.success).toBe(true)
      expect(result.filePath).toBe(exportDest)
      expect(existsSync(exportDest)).toBe(true)
    })

    it('creates pre-restore safety copy and restores valid backup archive', async () => {
      // Create initial checkpoint
      checkpointRepo.create('Checkpoint Before Export: Original data')

      const backupService = new BackupService(db, dbPath)
      const exportDest = join(testTempDir, 'restore-test.rcbackup')

      mockDialog.showSaveDialog.mockResolvedValueOnce({
        canceled: false,
        filePath: exportDest
      })
      await backupService.exportBackup()

      // Modify database after backup
      checkpointRepo.create('Checkpoint After Export: New data')
      expect(checkpointRepo.findAll().length).toBe(2)

      // Now restore from backup
      mockDialog.showOpenDialog.mockResolvedValueOnce({
        canceled: false,
        filePaths: [exportDest]
      })
      mockDialog.showMessageBoxSync.mockReturnValueOnce(1) // Confirm restore

      const restoreResult = await backupService.importBackup()
      expect(restoreResult.success).toBe(true)

      // Verify safety backup was created
      expect(existsSync(`${dbPath}.pre-restore-bak`)).toBe(true)

      // Verify restored content matches pre-export state
      const reloadedDb = new Database(dbPath)
      const restoredRepo = new CheckpointRepository(reloadedDb)
      const restoredCheckpoints = restoredRepo.findAll()
      expect(restoredCheckpoints.length).toBe(1)
      expect(restoredCheckpoints[0].content).toBe('Checkpoint Before Export: Original data')
      reloadedDb.close()
    })

    it('rejects backup with corrupted payload and protects database', async () => {
      const corruptDest = join(testTempDir, 'corrupt.rcbackup')
      writeFileSync(corruptDest, Buffer.from('NOT_A_VALID_GZIP_FILE'))

      const backupService = new BackupService(db, dbPath)
      mockDialog.showOpenDialog.mockResolvedValueOnce({
        canceled: false,
        filePaths: [corruptDest]
      })

      const result = await backupService.importBackup()
      expect(result.success).toBe(false)
      expect(result.error).toBeDefined()
    })

    it('strictly blocks path traversal in restored backup attachments', async () => {
      // Create a malicious backup payload with ../../ traversal in attachments
      const maliciousPayload = {
        manifest: {
          appName: 'ResumeCue',
          appVersion: '1.0.0',
          schemaVersion: 4,
          exportedAt: new Date().toISOString(),
          checkpointsCount: 0,
          activitiesCount: 0,
          attachmentsCount: 1
        },
        databaseBase64: readFileSync(dbPath).toString('base64'),
        attachments: [
          {
            relativePath: '../../evil_script.bat',
            dataBase64: Buffer.from('echo malicious').toString('base64')
          }
        ]
      }

      const compressed = gzipSync(Buffer.from(JSON.stringify(maliciousPayload), 'utf-8'))
      const maliciousDest = join(testTempDir, 'malicious.rcbackup')
      writeFileSync(maliciousDest, compressed)

      const backupService = new BackupService(db, dbPath)
      mockDialog.showOpenDialog.mockResolvedValueOnce({
        canceled: false,
        filePaths: [maliciousDest]
      })
      mockDialog.showMessageBoxSync.mockReturnValueOnce(1)

      const result = await backupService.importBackup()
      expect(result.success).toBe(false)
      expect(result.errorCode).toBe('INVALID_ATTACHMENT_PATH')

      // Verify that the file was NOT created outside userData attachments
      const maliciousTarget = join(mockApp.getPath('userData'), 'evil_script.bat')
      expect(existsSync(maliciousTarget)).toBe(false)
    })
  })

  describe('4. System Tray Lifecycle & Close-to-Tray Confirmation', () => {
    let mockWin: Electron.BrowserWindow

    beforeEach(() => {
      mockWin = {
        isDestroyed: vi.fn(() => false),
        isMinimized: vi.fn(() => false),
        restore: vi.fn(),
        show: vi.fn(),
        focus: vi.fn(),
        hide: vi.fn()
      }
    })

    it('initializes with Monitoring OFF status and menu', () => {
      const trayService = new TrayService(() => mockWin, monitoring)
      trayService.initialize()

      expect(mockTrayInstances.length).toBe(1)
      const tray = mockTrayInstances[0]
      expect(tray.tooltip).toContain('Monitoring: OFF')

      // Verify menu structure
      expect(tray.contextMenu).toBeDefined()
      const labels = tray.contextMenu?.template.map((i: { label?: string }) => i.label) ?? []
      expect(labels).toContain('Open RezPad')
      expect(labels).toContain('Monitoring: OFF')
      expect(labels).toContain('Start Monitoring')
      expect(labels).toContain('Quit RezPad')
    })

    it('updates tray tooltip and menu when monitoring status changes', () => {
      const trayService = new TrayService(() => mockWin, monitoring)
      trayService.initialize()
      const tray = mockTrayInstances[0]

      // Start monitoring
      monitoring.startMonitoring()
      expect(tray.tooltip).toContain('Monitoring: ACTIVE')
      const labels = tray.contextMenu?.template.map((i: { label?: string }) => i.label) ?? []
      expect(labels).toContain('Pause Monitoring')

      // Stop monitoring
      monitoring.stopMonitoring()
      expect(tray.tooltip).toContain('Monitoring: OFF')
    })

    it('shows confirmation dialog when closing window while monitoring is active', () => {
      const trayService = new TrayService(() => mockWin, monitoring)
      trayService.initialize()
      monitoring.startMonitoring()

      const mockEvent = { preventDefault: vi.fn() }

      // Choice 0: Keep in System Tray
      mockDialog.showMessageBoxSync.mockReturnValueOnce(0)
      const prevented1 = trayService.handleWindowClose(mockEvent as unknown as Electron.Event, mockWin)
      expect(prevented1).toBe(true)
      expect(mockEvent.preventDefault).toHaveBeenCalled()
      expect(mockWin.hide).toHaveBeenCalled()

      // Choice 1: Stop Monitoring & Quit
      mockDialog.showMessageBoxSync.mockReturnValueOnce(1)
      const prevented2 = trayService.handleWindowClose(mockEvent as unknown as Electron.Event, mockWin)
      expect(prevented2).toBe(false)
      expect(monitoring.isMonitoringActive()).toBe(false)
      expect(mockApp.quit).toHaveBeenCalled()

      // Choice 2: Cancel (keep window open)
      trayService.setQuitting(false)
      monitoring.startMonitoring()
      mockDialog.showMessageBoxSync.mockReturnValueOnce(2)
      const prevented3 = trayService.handleWindowClose(mockEvent as unknown as Electron.Event, mockWin)
      expect(prevented3).toBe(true)
    })

    it('hides window to system tray smoothly without prompt when monitoring is OFF', () => {
      const trayService = new TrayService(() => mockWin, monitoring)
      trayService.initialize()
      expect(monitoring.isMonitoringActive()).toBe(false)

      const mockEvent = { preventDefault: vi.fn() }
      const prevented = trayService.handleWindowClose(mockEvent as unknown as Electron.Event, mockWin)

      expect(prevented).toBe(true)
      expect(mockEvent.preventDefault).toHaveBeenCalled()
      expect(mockWin.hide).toHaveBeenCalled()
      expect(mockDialog.showMessageBoxSync).not.toHaveBeenCalled()
    })

    it('shows and focuses window on tray click/double-click', () => {
      const trayService = new TrayService(() => mockWin, monitoring)
      trayService.initialize()
      const tray = mockTrayInstances[0]

      // Trigger click
      tray.listeners['click'][0]()
      expect(mockWin.show).toHaveBeenCalled()
      expect(mockWin.focus).toHaveBeenCalled()
    })
  })

  describe('5. Security, Privacy & Zero-Cloud Hard Invariants', () => {
    it('monitoring strictly starts OFF by default on every app launch', () => {
      const freshMonitoring = new MonitoringService()
      expect(freshMonitoring.isMonitoringActive()).toBe(false)
      expect(freshMonitoring.getStatus().enabled).toBe(false)
    })

    it('blocks all activity persistence and throws when monitoring is OFF', () => {
      expect(monitoring.isMonitoringActive()).toBe(false)

      expect(() => {
        monitoring.assertMonitoringGate('createActivity')
      }).toThrow(/Privacy gate blocked "createActivity": Monitoring is OFF/)
    })

    it('AttachmentService strictly prevents path traversal attacks', () => {
      expect(() => {
        attachmentService.resolveSecurePath('../../Windows/System32/calc.exe')
      }).toThrow(/Path traversal attack detected/)

      expect(() => {
        attachmentService.resolveSecurePath('..\\..\\Windows\\win.ini')
      }).toThrow(/Path traversal attack detected/)

      // Safe relative paths within base directory must succeed
      const safePath = attachmentService.resolveSecurePath('audio/test.webm')
      expect(safePath.startsWith(resolve(testTempDir))).toBe(true)
    })

    it('codebase contains zero cloud LLM or AI network endpoints', () => {
      const mainIndex = readFileSync(resolve(__dirname, '../src/main/index.ts'), 'utf-8')
      const recService = readFileSync(
        resolve(__dirname, '../src/main/services/contextRecoveryService.ts'),
        'utf-8'
      )

      // Zero AI check
      expect(mainIndex).not.toContain('openai')
      expect(mainIndex).not.toContain('anthropic')
      expect(mainIndex).not.toContain('google.generative')
      expect(recService).not.toContain('chat/completions')
      expect(recService).not.toContain('apiKey')
    })
  })
})
