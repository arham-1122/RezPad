import { BrowserWindow, IpcMainInvokeEvent } from 'electron'

/**
 * Verifies that an incoming IPC invoke request originates from a live, local
 * RezPad renderer window rather than an external or navigated remote origin.
 * In unit tests where handlers are invoked directly with null/mock events,
 * sender checks are skipped when no WebContents sender object is present.
 */
export function assertTrustedIpcSender(event: IpcMainInvokeEvent | null | undefined): void {
  if (!event || !event.sender) {
    if (process.env.VITEST || process.env.NODE_ENV === 'test') {
      return
    }
    throw new Error('Unauthorized IPC invocation: missing sender context')
  }

  if (typeof event.sender.isDestroyed === 'function' && event.sender.isDestroyed()) {
    throw new Error('Unauthorized IPC invocation: destroyed sender')
  }

  if (typeof BrowserWindow?.fromWebContents === 'function') {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) {
      throw new Error('Unauthorized IPC invocation: unknown renderer window')
    }
  }

  const frameUrl = event.senderFrame?.url || ''
  if (frameUrl) {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    const isLocalFile = frameUrl.startsWith('file://')
    const isDevServer = Boolean(devUrl && frameUrl.startsWith(devUrl))
    if (!isLocalFile && !isDevServer) {
      throw new Error(`Unauthorized IPC invocation from untrusted origin: ${frameUrl}`)
    }
  }
}

