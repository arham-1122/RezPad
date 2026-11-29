import { globalShortcut, BrowserWindow } from 'electron'
import { IPC_CHANNELS, ShortcutConfig } from '../../shared/types'
import { InactivityService, inactivityService } from './inactivityService'

export const DEFAULT_ACCELERATOR = 'CommandOrControl+Alt+Shift+S'

export class ShortcutService {
  private _accelerator: string = DEFAULT_ACCELERATOR
  private _isRegistered: boolean = false
  private _conflictError: string | null = null
  private _getMainWindow: () => BrowserWindow | null
  private _inactivity: InactivityService

  constructor(getMainWindow: () => BrowserWindow | null, inactivity?: InactivityService) {
    this._getMainWindow = getMainWindow
    this._inactivity = inactivity || inactivityService
  }

  public getConfig(): ShortcutConfig {
    return {
      accelerator: this._accelerator,
      isRegistered: this._isRegistered,
      conflictError: this._conflictError
    }
  }

  /**
   * Registers or updates the global shortcut with conflict detection.
   */
  public register(newAccelerator?: string): ShortcutConfig {
    const target = (newAccelerator || this._accelerator).trim()

    // Unregister existing shortcut if registered
    if (this._isRegistered) {
      try {
        globalShortcut.unregister(this._accelerator)
      } catch (err) {
        console.warn(`Failed to unregister previous accelerator "${this._accelerator}":`, err)
      }
      this._isRegistered = false
      this._conflictError = null
    }

    this._accelerator = target

    try {
      // Check if accelerator syntax is valid and whether registration succeeds
      const success = globalShortcut.register(target, () => {
        this.triggerQuickCheckpoint()
      })

      if (!success) {
        this._isRegistered = false
        this._conflictError = `Shortcut "${target}" could not be registered. It may already be in use by another application or Windows.`
        console.warn(this._conflictError)
      } else {
        this._isRegistered = true
        this._conflictError = null
      }
    } catch (err: unknown) {
      this._isRegistered = false
      const msg = err instanceof Error ? err.message : String(err)
      this._conflictError = `Invalid shortcut accelerator "${target}": ${msg}`
      console.error(this._conflictError)
    }

    return this.getConfig()
  }

  /**
   * Brings RezPad into focus and signals renderer to open CheckpointModal.
   * Suppressed while idle/locked/suspended so background shortcuts never wake or steal focus.
   * Does NOT start recording or take screenshots automatically.
   */
  public triggerQuickCheckpoint(): void {
    if (this._inactivity && this._inactivity.isAway()) {
      return
    }

    const win = this._getMainWindow()
    if (!win || win.isDestroyed()) return

    if (win.isMinimized()) {
      win.restore()
    }
    if (!win.isVisible()) {
      win.show()
    }
    win.focus()

    win.webContents.send(IPC_CHANNELS.ON_TRIGGER_QUICK_CHECKPOINT)
  }

  /**
   * Unregisters shortcuts safely upon application exit.
   */
  public unregisterAll(): void {
    try {
      globalShortcut.unregisterAll()
      this._isRegistered = false
    } catch (err) {
      console.warn('Error during globalShortcut unregisterAll:', err)
    }
  }
}

let defaultShortcutService: ShortcutService | null = null

export function getShortcutService(getMainWindow?: () => BrowserWindow | null): ShortcutService {
  if (!defaultShortcutService) {
    defaultShortcutService = new ShortcutService(getMainWindow || (() => null))
  }
  return defaultShortcutService
}

