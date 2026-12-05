import './utils/appPaths'
import { app, shell, BrowserWindow, protocol, dialog } from 'electron'
import { join } from 'path'
import { existsSync, readFileSync } from 'fs'
import { optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset&asarUnpack'
import winIcon from '../../resources/icon.ico?asset&asarUnpack'
import { registerMonitoringIpc } from './ipc/monitoringIpc'
import { registerCheckpointIpc } from './ipc/checkpointIpc'
import { registerActivityIpc } from './ipc/activityIpc'
import { registerMediaIpc } from './ipc/mediaIpc'
import { registerRecoveryIpc, initRecoveryServices } from './ipc/recoveryIpc'
import { monitoringService } from './services/monitoringService'
import { activityService } from './services/activityService'
import { windowsTrackerService } from './services/windowsTrackerService'
import { nativeHostBridge } from './services/nativeHostBridge'
import { attachmentService } from './services/attachmentService'
import { screenshotService } from './services/screenshotService'
import { getShortcutService } from './services/shortcutService'
import { inactivityService } from './services/inactivityService'
import { ContextRecoveryService } from './services/contextRecoveryService'
import { BackupService } from './services/backupService'
import { recoverInterruptedRestore } from './services/backupJournal'
import { resolveUserDataDir } from './utils/appPaths'
import { validateSafeHttpUrl } from './utils/urlSafety'
import { TrayService } from './services/trayService'
import { getDatabaseManager } from './database/db'
import { ActivityRepository } from './database/activityRepository'
import { InterruptionRepository } from './database/interruptionRepository'
import { PreferencesRepository } from './database/preferencesRepository'

// Register privileged custom scheme for secure local media streaming
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'resumecue-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
      bypassCSP: false
    }
  }
])

let mainWindowInstance: BrowserWindow | null = null
let trayServiceInstance: TrayService | null = null
let recoveryServiceInstance: ContextRecoveryService | null = null

// Enforce single running desktop instance so tray restores focus instead of colliding on SQLite/Named Pipe
const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindowInstance && !mainWindowInstance.isDestroyed()) {
      if (mainWindowInstance.isMinimized()) {
        mainWindowInstance.restore()
      }
      if (!mainWindowInstance.isVisible()) {
        mainWindowInstance.show()
      }
      mainWindowInstance.focus()
    } else if (app.isReady()) {
      createWindow()
    }
  })
}

function resolveWindowIconPath(): string | undefined {
  const candidates =
    process.platform === 'win32'
      ? [
          process.resourcesPath
            ? join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'icon.ico')
            : '',
          join(__dirname, '../../resources/icon.ico').replace('app.asar', 'app.asar.unpacked'),
          winIcon,
          process.resourcesPath
            ? join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'icon.png')
            : '',
          icon
        ]
      : [
          process.resourcesPath
            ? join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'icon.png')
            : '',
          icon
        ]

  for (const candidate of candidates) {
    if (candidate && !candidate.includes('app.asar\\') && !candidate.includes('app.asar/')) {
      if (existsSync(candidate)) {
        return candidate
      }
    }
  }

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      return candidate
    }
  }
  return undefined
}

function createWindow(): BrowserWindow {
  const windowIcon = resolveWindowIconPath()
  const mainWindow = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 940,
    minHeight: 650,
    show: false,
    title: 'RezPad',
    backgroundColor: '#17191F',
    autoHideMenuBar: true,
    ...(process.platform !== 'darwin' && windowIcon ? { icon: windowIcon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false
    }
  })

  if (process.platform === 'win32' && windowIcon) {
    mainWindow.setIcon(windowIcon)
  }

  mainWindowInstance = mainWindow

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  // Handle window close confirmation / close-to-tray
  mainWindow.on('close', (event) => {
    if (trayServiceInstance) {
      trayServiceInstance.handleWindowClose(event, mainWindow)
    }
  })

  mainWindow.on('closed', () => {
    mainWindowInstance = null
  })

  // Prevent opening child browser windows; open validated external HTTP/HTTPS links safely in system default browser
  mainWindow.webContents.setWindowOpenHandler((details) => {
    const urlCheck = validateSafeHttpUrl(details.url)
    if (urlCheck.isSafe && urlCheck.normalizedUrl) {
      shell.openExternal(urlCheck.normalizedUrl)
    }
    return { action: 'deny' }
  })

  // Security: Prevent navigation away from the local app
  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    try {
      if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
        if (!navigationUrl.startsWith(process.env['ELECTRON_RENDERER_URL'])) {
          event.preventDefault()
        }
      } else {
        const allowedOrigin = new URL(`file://${join(__dirname, '../renderer/index.html')}`).origin
        const targetOrigin = new URL(navigationUrl).origin
        if (targetOrigin !== allowedOrigin) {
          event.preventDefault()
        }
      }
    } catch {
      event.preventDefault()
    }
  })

  // Load the remote URL in development or the local html file for production
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return mainWindow
}

// App lifecycle
if (hasSingleInstanceLock) {
  app.whenReady().then(() => {
  // Set Windows AppUserModelID: packaged builds preserve com.resumecue.app; dev builds avoid
  // @electron-toolkit/utils falling back to electron.exe (process.execPath) & its atom taskbar icon.
  if (process.platform === 'win32') {
    app.setAppUserModelId(app.isPackaged ? 'com.resumecue.app' : 'com.resumecue.app.dev')
  }

  // Register development shortcuts and window optimizations
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // Handle custom protocol for media playback and image viewing
  protocol.handle('resumecue-media', async (request) => {
    try {
      // Robust attachment ID extraction (handles resumecue-media://attachment/<id>, resumecue-media:///<id>, etc.)
      const idMatch = request.url.match(
        /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
      )
      const attachmentId = idMatch ? idMatch[1] : null
      if (!attachmentId) {
        return new Response('Attachment ID not specified or invalid format', { status: 400 })
      }

      const fileInfo = attachmentService.getAttachmentFilePath(attachmentId)
      if (!fileInfo || !existsSync(fileInfo.fullPath)) {
        return new Response('Attachment file not found', { status: 404 })
      }

      // Security check: re-verify relativePath containment strictly within attachments directory
      const verifiedPath = attachmentService.resolveSecurePath(fileInfo.relativePath)
      if (verifiedPath !== fileInfo.fullPath) {
        return new Response('Forbidden', { status: 403 })
      }

      // Directly read buffer and return with verified Content-Type and nosniff header
      const fileBuffer = readFileSync(verifiedPath)
      return new Response(fileBuffer, {
        status: 200,
        headers: {
          'Content-Type': fileInfo.mimeType,
          'Content-Length': fileBuffer.length.toString(),
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'public, max-age=31536000, immutable'
        }
      })
    } catch (err) {
      console.error('Error serving resumecue-media request:', err)
      return new Response('Internal error', { status: 500 })
    }
  })

  // Recover any interrupted restore transaction BEFORE opening DatabaseManager or pruning attachments
  const startupRecovery = recoverInterruptedRestore(resolveUserDataDir())
  if (!startupRecovery.recovered) {
    console.error('[RezPad Lifecycle] Fatal interrupted restore recovery error:', startupRecovery.fatalError)
    dialog.showErrorBox(
      'RezPad Restore Recovery Error',
      `RezPad detected an interrupted backup restore that could not be safely recovered automatically.\n\n${startupRecovery.fatalError || 'Recovery files have been preserved in your RezPad data folder.'}`
    )
    app.quit()
    return
  }
  if (startupRecovery.action !== 'none') {
    console.warn(`[RezPad Lifecycle] Startup restore recovery action completed: ${startupRecovery.action}`)
  }

  // Initialize SQLite database in userData
  const db = getDatabaseManager().initialize()

  // Load User Preferences on Startup
  try {
    const prefsRepo = new PreferencesRepository(db)
    const savedThresholdMs = prefsRepo.getPreference<number>('inactivityThresholdMs', 300000)
    inactivityService.setThresholdSeconds(savedThresholdMs / 1000)
  } catch (err) {
    console.warn('[RezPad Lifecycle] Failed to load startup preferences:', err)
  }

  // Crash Recovery: Finalize any orphaned open sessions or away periods from an unexpected previous shutdown
  try {
    const actRepo = new ActivityRepository(db)
    const recovered = actRepo.recoverOrphanedSessions()
    if (recovered > 0) {
      console.log(`[RezPad Lifecycle] Crash recovery finalized ${recovered} orphaned session(s).`)
    }
    const intRepo = new InterruptionRepository(db)
    const recoveredInterruptions = intRepo.recoverOrphanedPeriods('app_restart')
    if (recoveredInterruptions > 0) {
      console.log(
        `[RezPad Lifecycle] Crash recovery closed ${recoveredInterruptions} orphaned interruption(s).`
      )
    }
  } catch (err) {
    console.warn('[RezPad Lifecycle] Crash recovery check warning:', err)
  }

  // Orphaned attachment cleanup on startup
  try {
    const cleaned = attachmentService.cleanupOrphanedAttachments()
    if (cleaned.deletedDiskFiles > 0 || cleaned.deletedDbRecords > 0) {
      console.log(`[RezPad Lifecycle] Cleaned ${cleaned.deletedDiskFiles} unindexed files, ${cleaned.deletedDbRecords} orphaned DB rows.`)
    }
  } catch (err) {
    console.warn('[RezPad Lifecycle] Orphaned attachment cleanup warning:', err)
  }

  // Ensure monitoring starts strictly OFF on every launch
  monitoringService.reset()

  // Initialize Services
  const trayService = new TrayService(() => mainWindowInstance)
  trayService.initialize()
  trayServiceInstance = trayService

  const recoveryService = new ContextRecoveryService(() => mainWindowInstance)
  recoveryServiceInstance = recoveryService
  const backupService = new BackupService(() => mainWindowInstance)
  initRecoveryServices(recoveryService, backupService)

  // Register secure IPC handlers
  registerMonitoringIpc()
  registerCheckpointIpc()
  registerActivityIpc()
  registerMediaIpc(() => mainWindowInstance)
  registerRecoveryIpc()

  // Start native messaging host pipe listener
  nativeHostBridge.start().catch((err) => {
    console.error('Failed to start native host bridge:', err)
  })

  // Create main window and initialize global shortcut
  createWindow()
  const shortcutService = getShortcutService(() => mainWindowInstance)
  shortcutService.register()

    app.on('activate', function () {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow()
      } else if (mainWindowInstance) {
        mainWindowInstance.show()
        mainWindowInstance.focus()
      }
    })
  })
}

// Prevent standard exit if window is hidden in tray and closeToTray is enabled
app.on('window-all-closed', () => {
  if (trayServiceInstance && !trayServiceInstance.isQuitting) {
    try {
      const prefsRepo = new PreferencesRepository(getDatabaseManager().getDatabase())
      const closeToTray = prefsRepo.getPreference<boolean>('closeToTray', true)
      if (closeToTray) {
        return
      }
    } catch {
      return
    }
  }
  monitoringService.stopMonitoring()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', () => {
  if (trayServiceInstance) {
    trayServiceInstance.setQuitting(true)
    trayServiceInstance.destroy()
  }
  recoveryServiceInstance?.shutdown()
  monitoringService.stopMonitoring()
  screenshotService.clearAllRegionSessions(true)
  windowsTrackerService.destroy()
  activityService.destroy()
  inactivityService.destroy()
  nativeHostBridge.stop().catch(() => {})
  getShortcutService().unregisterAll()
  getDatabaseManager().close()
})
