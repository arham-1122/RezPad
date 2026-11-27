export interface ActiveWindowInfo {
  applicationName: string
  processName: string
  processId: number
  executablePath: string
  windowTitle: string
}

export interface IActiveWindowProvider {
  getActiveWindow(): Promise<ActiveWindowInfo | null>
}

/**
 * Production Active Window Provider using the get-windows package.
 * Gracefully handles unavailable window metadata without crashing.
 */
export class GetWindowsProvider implements IActiveWindowProvider {
  private _getWindowsModule: typeof import('get-windows') | null = null

  private async getModule(): Promise<typeof import('get-windows')> {
    if (!this._getWindowsModule) {
      this._getWindowsModule = await import('get-windows')
    }
    return this._getWindowsModule
  }

  public async getActiveWindow(): Promise<ActiveWindowInfo | null> {
    try {
      const getWindows = await this.getModule()
      const win = await getWindows.activeWindow()

      if (!win) {
        return null
      }

      const processName = win.owner?.name || 'Unknown'
      const applicationName = win.owner?.name
        ? win.owner.name.replace(/\.exe$/i, '')
        : 'Unknown'
      const processId = win.owner?.processId || 0
      const executablePath = win.owner?.path || ''
      const windowTitle = win.title || applicationName

      return {
        applicationName,
        processName,
        processId,
        executablePath,
        windowTitle
      }
    } catch {
      // Gracefully handle unavailable window information without crashing
      return null
    }
  }
}

/**
 * Mock Active Window Provider for automated tests.
 * Allows deterministic active-window simulation without invoking real OS APIs.
 */
export class MockActiveWindowProvider implements IActiveWindowProvider {
  private _currentWindow: ActiveWindowInfo | null = null

  public setMockWindow(window: ActiveWindowInfo | null): void {
    this._currentWindow = window
  }

  public setWindow(window: ActiveWindowInfo | null): void {
    this._currentWindow = window
  }

  public async getActiveWindow(): Promise<ActiveWindowInfo | null> {
    return this._currentWindow
  }
}
