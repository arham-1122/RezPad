import { app } from 'electron'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

export const LEGACY_COMPAT_APP_DIR = 'ResumeCue'

/**
 * Pins Electron's userData directory to the legacy "ResumeCue" folder inside AppData
 * BEFORE any service module initializes storage paths, guaranteeing upgrade data continuity
 * (%APPDATA%\ResumeCue\resumecue.db & attachments\) even while productName displays "RezPad".
 */
export function pinLegacyUserDataPath(): string | null {
  try {
    if (
      app &&
      typeof app.getPath === 'function' &&
      typeof app.setPath === 'function'
    ) {
      const appDataDir = app.getPath('appData')
      if (appDataDir) {
        const pinnedDir = join(appDataDir, LEGACY_COMPAT_APP_DIR)
        app.setPath('userData', pinnedDir)
        return pinnedDir
      }
    }
  } catch {
    // Ignore in partial test mocks where getPath('appData') is not stubbed
  }
  return null
}

/**
 * Resolves the local RezPad storage root cleanly across Electron and headless Node/Vitest runs.
 */
export function resolveUserDataDir(): string {
  if (app && typeof app.getPath === 'function') {
    return app.getPath('userData')
  }

  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
    return join(appData, LEGACY_COMPAT_APP_DIR)
  }

  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', LEGACY_COMPAT_APP_DIR)
  }

  const legacyHiddenDir = join(homedir(), '.resumecue')
  if (existsSync(legacyHiddenDir)) {
    return legacyHiddenDir
  }

  const xdgConfig = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return join(xdgConfig, LEGACY_COMPAT_APP_DIR)
}

// Execute immediately at module load when imported first in Electron main entrypoint
pinLegacyUserDataPath()

