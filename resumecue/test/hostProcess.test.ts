import { describe, it, expect } from 'vitest'
import * as net from 'net'
import * as child_process from 'child_process'
import * as path from 'path'
import * as fs from 'fs'
import { randomUUID } from 'crypto'

function hasCompleteNativeFrame(chunks: Buffer[]): boolean {
  if (chunks.length === 0) return false
  const buf = Buffer.concat(chunks)
  if (buf.length < 4) return false
  const payloadLen = buf.readInt32LE(0)
  return payloadLen >= 0 && buf.length >= 4 + payloadLen
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs: number,
  shouldAbort?: () => boolean
): Promise<boolean> {
  const start = Date.now()
  while (!predicate() && Date.now() - start < timeoutMs) {
    if (shouldAbort?.()) return false
    await new Promise((r) => setTimeout(r, 25))
  }
  return predicate()
}

describe('Native Host Binary Full-Duplex Test', () => {
  // Single-file .NET native host startup can take ~2s+ under full-suite I/O load
  it('bridges stdin to named pipe and named pipe to stdout without deadlock', async () => {
    const pipeSimpleName = `resumecue-test-${randomUUID()}`
    const pipeFullName = `\\\\.\\pipe\\${pipeSimpleName}`
    const exePath = path.resolve(__dirname, '../native-host/resumecue-host.exe')

    let serverSocket: net.Socket | null = null
    const pipeDataReceived: Buffer[] = []
    const stdoutChunks: Buffer[] = []
    const stderrLogs: string[] = []
    let proc: child_process.ChildProcessWithoutNullStreams | null = null
    let procExited = false
    let procError: Error | null = null

    const server = net.createServer((socket) => {
      serverSocket = socket
      socket.on('data', (data: Buffer) => {
        pipeDataReceived.push(data)
      })
    })

    await new Promise<void>((resolve) => server.listen(pipeFullName, resolve))

    try {
      // Spawn resumecue-host.exe with the custom pipe name argument
      proc = child_process.spawn(exePath, [pipeSimpleName], {
        stdio: ['pipe', 'pipe', 'pipe']
      })

      proc.on('error', (err) => {
        procError = err
      })
      proc.on('exit', () => {
        procExited = true
      })

      proc.stderr.on('data', (d: Buffer) => {
        const text = d.toString()
        stderrLogs.push(text)
        console.log('[PROC STDERR]', text)
      })

      proc.stdout.on('data', (d: Buffer) => {
        stdoutChunks.push(d)
        console.log('[PROC STDOUT]', d.length, 'bytes')
      })

      // Wait for process to connect to pipe (allow headroom under full-suite I/O load)
      const connected = await waitForCondition(
        () => serverSocket !== null,
        8000,
        () => procExited || procError !== null
      )

      if (!connected || !serverSocket) {
        console.log('STDERR DUMP:', stderrLogs.join(''))
        console.log('STDOUT DUMP:', Buffer.concat(stdoutChunks).toString())
        if (procError) throw procError
      }
      expect(serverSocket).not.toBeNull()

      // 1. Send message from Electron (named pipe) -> resumecue-host -> stdout
      const testMsgFromElectron = { type: 'MONITORING_STATE', enabled: true }
      const jsonStr1 = JSON.stringify(testMsgFromElectron)
      const buf1 = Buffer.from(jsonStr1, 'utf8')
      const header1 = Buffer.alloc(4)
      header1.writeInt32LE(buf1.length, 0)
      serverSocket!.write(Buffer.concat([header1, buf1]))

      const gotStdoutFrame = await waitForCondition(
        () => hasCompleteNativeFrame(stdoutChunks),
        4000,
        () => procExited || procError !== null
      )
      expect(gotStdoutFrame).toBe(true)
      const totalStdout = Buffer.concat(stdoutChunks)
      const outLen = totalStdout.readInt32LE(0)
      expect(totalStdout.length).toBe(4 + outLen)
      const outJson = JSON.parse(totalStdout.subarray(4, 4 + outLen).toString('utf8'))
      expect(outJson).toEqual(testMsgFromElectron)

      // 2. Send message from Chrome (stdin) -> resumecue-host -> named pipe
      // This tests the exact deadlock scenario: reading from pipe while writing to pipe!
      const testMsgFromChrome = {
        type: 'TAB_ACTIVITY',
        tabTitle: 'GitHub - ResumeCue',
        url: 'https://github.com',
        browserName: 'Google Chrome',
        timestamp: new Date().toISOString()
      }
      const jsonStr2 = JSON.stringify(testMsgFromChrome)
      const buf2 = Buffer.from(jsonStr2, 'utf8')
      const header2 = Buffer.alloc(4)
      header2.writeInt32LE(buf2.length, 0)
      proc.stdin.write(Buffer.concat([header2, buf2]))

      const gotPipeFrame = await waitForCondition(
        () => hasCompleteNativeFrame(pipeDataReceived),
        4000,
        () => procExited || procError !== null
      )

      expect(gotPipeFrame).toBe(true)
      const totalPipe = Buffer.concat(pipeDataReceived)
      const pipeLen = totalPipe.readInt32LE(0)
      expect(totalPipe.length).toBe(4 + pipeLen)
      const pipeJson = JSON.parse(totalPipe.subarray(4, 4 + pipeLen).toString('utf8'))
      expect(pipeJson.type).toBe('TAB_ACTIVITY')
      expect(pipeJson.tabTitle).toBe('GitHub - ResumeCue')

      // Verify stderr contains diagnostic logs
      expect(stderrLogs.some((log) => log.includes('[ResumeCue Host'))).toBe(true)
    } finally {
      if (proc && !proc.stdin.destroyed) {
        proc.stdin.end()
      }
      if (serverSocket && !serverSocket.destroyed) {
        serverSocket.destroy()
      }
      if (proc && proc.exitCode === null && !proc.killed) {
        proc.kill()
      }
      if (proc && proc.exitCode === null) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2000)
          proc!.once('close', () => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 15000)
})

describe('Native Host Manifest & Configuration Validation', () => {
  const manifestPath = path.resolve(__dirname, '../native-host/com.resumecue.native_host.json')
  const exePath = path.resolve(__dirname, '../native-host/resumecue-host.exe')

  it('manifest exists, is valid JSON, and does not contain a UTF-8 BOM', () => {
    expect(fs.existsSync(manifestPath)).toBe(true)

    const rawBuffer = fs.readFileSync(manifestPath)
    // Confirm no UTF-8 Byte Order Mark (0xEF, 0xBB, 0xBF)
    const hasBom = rawBuffer[0] === 0xef && rawBuffer[1] === 0xbb && rawBuffer[2] === 0xbf
    expect(hasBom).toBe(false)

    // Confirm parseable JSON
    const manifestText = rawBuffer.toString('utf8')
    let parsed: Record<string, unknown> | null = null
    expect(() => {
      parsed = JSON.parse(manifestText)
    }).not.toThrow()

    expect(parsed).not.toBeNull()
    expect(parsed!.name).toBe('com.resumecue.native_host')
    expect(parsed!.type).toBe('stdio')
    expect(typeof parsed!.description).toBe('string')
  })

  it('manifest specifies an absolute path that resolves to the actual native host executable', () => {
    const rawBuffer = fs.readFileSync(manifestPath)
    const parsed = JSON.parse(rawBuffer.toString('utf8'))

    expect(typeof parsed.path).toBe('string')
    expect(path.isAbsolute(parsed.path)).toBe(true)

    // Resolves to an existing file in the test environment
    expect(fs.existsSync(parsed.path)).toBe(true)
    // Normalized comparison to expected executable location
    expect(path.normalize(parsed.path).toLowerCase()).toBe(path.normalize(exePath).toLowerCase())
  })

  it('manifest allows the expected Chrome extension origin ID', () => {
    const rawBuffer = fs.readFileSync(manifestPath)
    const parsed = JSON.parse(rawBuffer.toString('utf8'))

    expect(Array.isArray(parsed.allowed_origins)).toBe(true)
    expect(parsed.allowed_origins).toContain('chrome-extension://mckmebgbfmfijinodnhamikhjcmgogdf/')
  })
})
