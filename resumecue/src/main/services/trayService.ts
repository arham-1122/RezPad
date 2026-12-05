import { Tray, Menu, BrowserWindow, nativeImage, app, dialog } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'
import { IMonitoringService, monitoringService } from './monitoringService'
import { PreferencesRepository } from '../database/preferencesRepository'
import { getDatabaseManager } from '../database/db'

export class TrayService {
  private _tray: Tray | null = null
  private _getWindow: () => BrowserWindow | null
  private _monitoring: IMonitoringService
  private _isQuitting: boolean = false
  private _customPrefsRepo: PreferencesRepository | null = null
  private _unsubscribeMonitoring: (() => void) | null = null

  constructor(
    getWindow: () => BrowserWindow | null,
    monitoring?: IMonitoringService,
    customPrefsRepo?: PreferencesRepository
  ) {
    this._getWindow = getWindow
    this._monitoring = monitoring || monitoringService
    this._customPrefsRepo = customPrefsRepo || null

    // Update tray menu and tooltip whenever monitoring status changes
    this._unsubscribeMonitoring = this._monitoring.onStatusChange(() => {
      this.updateTray()
    })
  }

  public get isQuitting(): boolean {
    return this._isQuitting
  }

  public setQuitting(quitting: boolean): void {
    this._isQuitting = quitting
  }

  /**
   * Initializes the system tray icon and context menu.
   */
  public initialize(): void {
    if (this._tray) return

    // Create a 16x16 default system tray icon
    const icon = this.createTrayIcon()
    this._tray = new Tray(icon)

    this._tray.setToolTip('RezPad — Context Recovery (Monitoring: OFF)')

    this._tray.on('double-click', () => {
      this.showMainWindow()
    })

    this._tray.on('click', () => {
      this.showMainWindow()
    })

    this.updateTray()
  }

  /**
   * Updates the tray context menu and tooltip to reflect current monitoring state.
   */
  public updateTray(): void {
    if (!this._tray) return

    const isMonitoring = this._monitoring.isMonitoringActive()
    const statusText = isMonitoring ? 'Monitoring: ACTIVE' : 'Monitoring: OFF'

    this._tray.setToolTip(`RezPad — Context Recovery (${statusText})`)

    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'Open RezPad',
        click: () => this.showMainWindow()
      },
      { type: 'separator' },
      {
        label: statusText,
        enabled: false
      },
      {
        label: isMonitoring ? 'Pause Monitoring' : 'Start Monitoring',
        click: () => {
          if (isMonitoring) {
            this._monitoring.stopMonitoring()
          } else {
            this._monitoring.startMonitoring()
          }
        }
      },
      { type: 'separator' },
      {
        label: 'Quit RezPad',
        click: () => {
          this._isQuitting = true
          this._monitoring.stopMonitoring()
          app.quit()
        }
      }
    ])

    this._tray.setContextMenu(contextMenu)
  }

  /**
   * Handles main window close event with confirmation when monitoring is active,
   * respecting the user's closeToTray preference setting.
   */
  public handleWindowClose(event: Electron.Event, win: BrowserWindow): boolean {
    if (this._isQuitting) {
      return false
    }

    const isMonitoring = this._monitoring.isMonitoringActive()
    let closeToTray: boolean
    try {
      const prefsRepo =
        this._customPrefsRepo || new PreferencesRepository(getDatabaseManager().getDatabase())
      closeToTray = prefsRepo.getPreference<boolean>('closeToTray', true)
    } catch {
      closeToTray = true
    }

    if (isMonitoring) {
      event.preventDefault()
      const choice = dialog.showMessageBoxSync(win, {
        type: 'question',
        buttons: ['Keep in System Tray', 'Stop Monitoring & Quit', 'Cancel'],
        defaultId: closeToTray ? 0 : 1,
        cancelId: 2,
        title: 'RezPad Monitoring Active',
        message: 'Monitoring is currently active.',
        detail:
          'Would you like to keep RezPad running in the background system tray, or stop monitoring and quit the application?'
      })

      if (choice === 0) {
        // Keep running in system tray
        win.hide()
        return true
      } else if (choice === 1) {
        // Stop monitoring and quit
        this._isQuitting = true
        this._monitoring.stopMonitoring()
        app.quit()
        return false
      } else {
        // Cancel: keep window open
        return true
      }
    } else {
      if (closeToTray) {
        // Monitoring is OFF and closeToTray is enabled: hide window to system tray smoothly
        event.preventDefault()
        win.hide()
        return true
      } else {
        // User disabled close-to-tray: allow standard window close and application quit
        this._isQuitting = true
        return false
      }
    }
  }

  public showMainWindow(): void {
    const win = this._getWindow()
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    }
  }

  public destroy(): void {
    if (this._unsubscribeMonitoring) {
      this._unsubscribeMonitoring()
      this._unsubscribeMonitoring = null
    }
    if (this._tray) {
      this._tray.destroy()
      this._tray = null
    }
  }

  private createTrayIcon(): Electron.NativeImage {
    // Load pre-scaled 16x16 / @2x 32x32 official tray PNG for crisp dark/light taskbar rendering
    try {
      const trayAssetPath = join(__dirname, '../../resources/tray-icon.png')
      if (existsSync(trayAssetPath)) {
        return nativeImage.createFromPath(trayAssetPath)
      }
      const assetPath = join(__dirname, '../../resources/icon.png')
      const img = nativeImage.createFromPath(assetPath)
      return typeof img.resize === 'function' ? img.resize({ width: 16, height: 16 }) : img
    } catch {
      // Fallback empty icon
      return nativeImage.createEmpty()
    }
  }
}

