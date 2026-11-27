import * as net from 'net'
import { IMonitoringService, monitoringService } from './monitoringService'
import { ActivityService, activityService } from './activityService'
import { InactivityService, inactivityService } from './inactivityService'

const PIPE_NAME = '\\\\.\\pipe\\resumecue-native-messaging'
const MAX_NATIVE_MESSAGE_BYTES = 1024 * 1024 // 1 MB max per JSON frame
const MAX_PENDING_PIPE_BUFFER_BYTES = 2 * 1024 * 1024 // 2 MB pending buffer cap

export interface NativeHostMessage {
  type: string
  [key: string]: unknown
}

/**
 * Strips URL query strings and hash fragments to prevent storing sensitive web tokens/params.
 * e.g., "https://example.com/item?token=secret#section" -> "https://example.com/item"
 */
export function sanitizeUrl(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') return ''

  if (
    rawUrl.startsWith('chrome://') ||
    rawUrl.startsWith('chrome-extension://') ||
    rawUrl.startsWith('devtools://')
  ) {
    return 'chrome://internal'
  }

  try {
    const parsed = new URL(rawUrl)
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`
  } catch {
    return rawUrl.split('?')[0].split('#')[0]
  }
}

export function getSafeDomain(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    return parsed.host
  } catch {
    return rawUrl ? rawUrl.split('/')[0] : 'unknown'
  }
}

/**
 * NativeHostBridge manages the Windows Named Pipe server communicating with
 * the Chrome extension via the standalone C# native messaging host executable.
 */
export class NativeHostBridge {
  private _server: net.Server | null = null
  private _clients: Set<net.Socket> = new Set()
  private _monitoring: IMonitoringService
  private _activityService: ActivityService
  private _inactivityService: InactivityService | null = null
  private _unsubscribeMonitoring: (() => void) | null = null

  constructor(
    monitoring?: IMonitoringService,
    activity?: ActivityService,
    inactivity?: InactivityService
  ) {
    this._monitoring = monitoring || monitoringService
    this._activityService = activity || activityService
    this._inactivityService = inactivity || null
  }

  public get isConnected(): boolean {
    return this._clients.size > 0
  }

  public get clientCount(): number {
    return this._clients.size
  }

  /**
   * Starts listening on the Windows Named Pipe.
   */
  public start(pipeName: string = PIPE_NAME): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this._server) {
        return resolve()
      }

      let settled = false
      const server = net.createServer((socket) => {
        this.handleClientConnected(socket)
      })
      this._server = server

      const cleanupFailedStart = (): void => {
        if (this._unsubscribeMonitoring) {
          this._unsubscribeMonitoring()
          this._unsubscribeMonitoring = null
        }
        if (this._server === server) {
          this._server = null
        }
        try {
          server.close()
        } catch {
          // ignore
        }
      }

      server.on('error', (err) => {
        console.error('ResumeCue Native Host Bridge pipe error:', err)
        if (!settled) {
          settled = true
          cleanupFailedStart()
          reject(err)
        }
      })

      // Subscribe to monitoring changes to notify extension immediately
      this._unsubscribeMonitoring = this._monitoring.onStatusChange((status) => {
        const isStandby = this.getStandbyState()
        this.broadcast(this.createMonitoringStateMessage(status.enabled, isStandby))
      })

      try {
        server.listen(pipeName, () => {
          if (!settled) {
            settled = true
            resolve()
          }
        })
      } catch (err) {
        if (!settled) {
          settled = true
          cleanupFailedStart()
          reject(err)
        }
      }
    })
  }

  /**
   * Stops the Named Pipe server and disconnects any connected clients.
   */
  public stop(): Promise<void> {
    return new Promise((resolve) => {
      if (this._unsubscribeMonitoring) {
        this._unsubscribeMonitoring()
        this._unsubscribeMonitoring = null
      }

      for (const client of this._clients) {
        try {
          client.destroy()
        } catch {
          // ignore
        }
      }
      this._clients.clear()
      this._activityService.setExtensionConnected(false)

      if (this._server) {
        this._server.close(() => {
          this._server = null
          resolve()
        })
      } else {
        resolve()
      }
    })
  }

  /**
   * Handles a new connection from resumecue-host.exe.
   */
  private handleClientConnected(socket: net.Socket): void {
    this._clients.add(socket)
    this._activityService.setExtensionConnected(true)

    // Send current monitoring state immediately to ensure extension is in sync
    const isMonitoring = this._monitoring.isMonitoringActive()
    const isStandby = this.getStandbyState()
    this.send(socket, this.createMonitoringStateMessage(isMonitoring, isStandby))

    let buffer = Buffer.alloc(0)

    socket.on('data', (chunk) => {
      if (buffer.length + chunk.length > MAX_PENDING_PIPE_BUFFER_BYTES) {
        console.warn('[ResumeCue Bridge] Native host pipe buffer limit exceeded; disconnecting client')
        buffer = Buffer.alloc(0)
        socket.destroy()
        return
      }
      buffer = Buffer.concat([buffer, chunk])

      while (buffer.length >= 4) {
        const msgLen = buffer.readInt32LE(0)
        // Guard against invalid framing / excessive memory allocation
        if (msgLen <= 0 || msgLen > MAX_NATIVE_MESSAGE_BYTES) {
          socket.destroy()
          buffer = Buffer.alloc(0)
          return
        }

        if (buffer.length < 4 + msgLen) {
          // Need more chunks
          break
        }

        const msgBuffer = buffer.subarray(4, 4 + msgLen)
        buffer = buffer.subarray(4 + msgLen)

        try {
          const parsed = JSON.parse(msgBuffer.toString('utf8'))
          this.handleMessage(socket, parsed)
        } catch (err) {
          console.error('Failed to parse incoming native host message:', err)
        }
      }
    })

    const handleDisconnect = (): void => {
      this._clients.delete(socket)
      if (this._clients.size === 0) {
        this._activityService.setExtensionConnected(false)
      }
    }

    socket.on('close', handleDisconnect)
    socket.on('end', handleDisconnect)
    socket.on('error', handleDisconnect)
  }

  /**
   * Processes validated messages from the Chrome extension.
   */
  public handleMessage(socket: net.Socket, message: NativeHostMessage): void {
    if (!message || typeof message !== 'object' || typeof message.type !== 'string') return

    console.log(`[ResumeCue Bridge] Received message from native host: type=${message.type}`)

    switch (message.type) {
      case 'GET_STATE': {
        const isMonitoring = this._monitoring.isMonitoringActive()
        const isStandby = this.getStandbyState()
        console.log(`[ResumeCue Bridge] Responding to GET_STATE: enabled=${isMonitoring}, standby=${isStandby}`)
        this.send(socket, this.createMonitoringStateMessage(isMonitoring, isStandby))
        break
      }

      case 'TAB_ACTIVITY': {
        // Strict Privacy Gate: If monitoring is OFF or system is in standby, reject incoming browser data immediately
        const isMonitoring = this._monitoring.isMonitoringActive()
        const isStandby = this.getStandbyState()

        if (!isMonitoring || isStandby) {
          console.log(`[ResumeCue Bridge] Privacy gate rejected TAB_ACTIVITY: monitoring=${isMonitoring}, standby=${isStandby}`)
          this.send(socket, this.createMonitoringStateMessage(isMonitoring, isStandby))
          return
        }

        // Schema validation and defensive string truncation
        const tabTitle = typeof message.tabTitle === 'string' ? message.tabTitle.substring(0, 500) : 'New Tab'
        const rawUrl = typeof message.url === 'string' ? message.url.substring(0, 2048) : ''
        const cleanUrl = sanitizeUrl(rawUrl)
        const browserName = typeof message.browserName === 'string' ? message.browserName.substring(0, 100) : 'Google Chrome'
        const timestamp = typeof message.timestamp === 'string' ? message.timestamp.substring(0, 64) : undefined

        console.log(
          `[ResumeCue Bridge] TAB_ACTIVITY accepted: app=${browserName}, domain=${getSafeDomain(cleanUrl)}, title="${tabTitle.substring(0, 30)}"`
        )

        try {
          this._activityService.recordBrowserActivity({
            browserName,
            tabTitle,
            url: cleanUrl,
            timestamp
          })
        } catch (err) {
          console.error('[ResumeCue Bridge] Failed to record browser activity in service:', err)
        }
        break
      }

      case 'PING': {
        this.send(socket, {
          type: 'PONG',
          timestamp: new Date().toISOString()
        })
        break
      }

      default:
        // Ignore unrecognized messages
        break
    }
  }

  /**
   * Helper to resolve standby state from injected or singleton inactivity service.
   */
  private getStandbyState(): boolean {
    const inact = this._inactivityService || inactivityService
    return inact ? inact.isAway() : false
  }

  /**
   * Helper to format MONITORING_STATE payload preserving backwards compatibility.
   */
  private createMonitoringStateMessage(
    enabled: boolean,
    isStandby: boolean
  ): { type: string; enabled: boolean; standby?: boolean } {
    const payload: { type: string; enabled: boolean; standby?: boolean } = {
      type: 'MONITORING_STATE',
      enabled
    }
    if (isStandby) {
      payload.standby = true
    }
    return payload
  }

  /**
   * Broadcasts standby status update to Chrome extension.
   */
  public broadcastStandby(standby: boolean): void {
    this.broadcast({
      type: 'MONITORING_STANDBY',
      standby,
      enabled: this._monitoring.isMonitoringActive()
    })
  }

  /**
   * Sends a 4-byte length-prefixed JSON message to a client socket.
   */
  public send(socket: net.Socket, message: unknown): void {
    if (!socket || socket.destroyed) return
    try {
      const jsonStr = JSON.stringify(message)
      const dataBuf = Buffer.from(jsonStr, 'utf8')
      const lenBuf = Buffer.alloc(4)
      lenBuf.writeInt32LE(dataBuf.length, 0)
      socket.write(Buffer.concat([lenBuf, dataBuf]))
    } catch (err) {
      console.error('Failed to send message over native host pipe:', err)
    }
  }

  /**
   * Broadcasts a message to all connected native host clients.
   */
  public broadcast(message: unknown): void {
    for (const client of this._clients) {
      this.send(client, message)
    }
  }
}

// Singleton instance
export const nativeHostBridge = new NativeHostBridge()

