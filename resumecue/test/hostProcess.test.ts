import { describe, it, expect } from 'vitest'
import * as net from 'net'
import * as child_process from 'child_process'
import * as path from 'path'
import * as fs from 'fs'
import * as os from 'os'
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

  it('manifest template is portable without machine-specific paths and binary exists alongside it', () => {
    const rawBuffer = fs.readFileSync(manifestPath)
    const parsed = JSON.parse(rawBuffer.toString('utf8'))

    expect(typeof parsed.path).toBe('string')
    expect(path.isAbsolute(parsed.path)).toBe(false)
    expect(parsed.path).toBe('resumecue-host.exe')
    expect(JSON.stringify(parsed)).not.toMatch(/Users[\\/]/i)
    expect(fs.existsSync(exePath)).toBe(true)
  })

  it('install-host.ps1 generates an absolute BOM-free manifest outside the tracked tree', () => {
    const installScript = path.resolve(__dirname, '../../extensions/scripts/install-host.ps1')
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rezpad-install-host-test-'))
    const generatedManifest = path.join(tempDir, 'com.resumecue.native_host.json')
    const testRegPath = 'HKCU:\\Software\\RezPadTest_NonExistent_DryCheck\\NativeMessagingHosts\\com.resumecue.native_host'
    try {
      const psScript = `
        $ErrorActionPreference = 'Stop'
        & '${installScript.replace(/'/g, "''")}' -ManifestOutputPath '${generatedManifest.replace(/'/g, "''")}' -RegistryPath '${testRegPath}' | Out-Null
        Remove-Item -Path 'HKCU:\\Software\\RezPadTest_NonExistent_DryCheck' -Recurse -Force -ErrorAction SilentlyContinue
      `
      const res = child_process.spawnSync(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
        { encoding: 'utf8' }
      )
      expect(res.status).toBe(0)
      const rawBuf = fs.readFileSync(generatedManifest)
      expect(rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf).toBe(false)
      const parsed = JSON.parse(rawBuf.toString('utf8'))
      expect(path.isAbsolute(parsed.path)).toBe(true)
      expect(path.normalize(parsed.path).toLowerCase()).toBe(path.normalize(exePath).toLowerCase())
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  }, 30000)

  it('manifest allows the expected Chrome extension origin ID', () => {
    const rawBuffer = fs.readFileSync(manifestPath)
    const parsed = JSON.parse(rawBuffer.toString('utf8'))

    expect(Array.isArray(parsed.allowed_origins)).toBe(true)
    expect(parsed.allowed_origins).toContain('chrome-extension://mckmebgbfmfijinodnhamikhjcmgogdf/')
  })
})

describe('NSIS Installer Manifest Configuration Helper (configure-manifest.ps1)', () => {
  const helperScript = path.resolve(__dirname, '../native-host/configure-manifest.ps1')
  const sourceManifestPath = path.resolve(__dirname, '../native-host/com.resumecue.native_host.json')
  const nshPath = path.resolve(__dirname, '../build/installer.nsh')

  const runConfigureHelper = (
    envOverride: Record<string, string | undefined>
  ): { status: number | null; stdout: string; stderr: string } => {
    const cleanEnv = { ...process.env }
    for (const [k, v] of Object.entries(envOverride)) {
      if (v === undefined) {
        delete cleanEnv[k]
      } else {
        cleanEnv[k] = v
      }
    }
    const res = child_process.spawnSync(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helperScript],
      {
        env: cleanEnv,
        encoding: 'utf8'
      }
    )
    return {
      status: res.status,
      stdout: res.stdout || '',
      stderr: res.stderr || ''
    }
  }

  it('configures manifest path without BOM across spaces, &, parentheses, apostrophes, and trailing separators', () => {
    const tempBase = fs.mkdtempSync(path.join(os.tmpdir(), 'reflow-nsh-test-'))
    const complexInstDir = path.join(tempBase, "Reflow (x86) & 'Beta' Install")
    const nativeDir = path.join(complexInstDir, 'resources', 'native-host')
    fs.mkdirSync(nativeDir, { recursive: true })

    const targetExe = path.join(nativeDir, 'resumecue-host.exe')
    const targetManifest = path.join(nativeDir, 'com.resumecue.native_host.json')
    fs.writeFileSync(targetExe, 'MZ-dummy-exe')
    // Seed with UTF-8 BOM and legacy description to verify BOM stripping and field preservation
    const originalManifest = fs.readFileSync(sourceManifestPath, 'utf8').replace(/^\uFEFF/, '')
    fs.writeFileSync(targetManifest, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(originalManifest, 'utf8')]))

    try {
      // Include trailing separator to verify trimming & exact path normalization
      const result = runConfigureHelper({ REFLOW_INSTDIR: `${complexInstDir}\\` })
      expect(result.status).toBe(0)

      const rawWritten = fs.readFileSync(targetManifest)
      // Must be strictly UTF-8 without BOM
      expect(rawWritten[0] === 0xef && rawWritten[1] === 0xbb && rawWritten[2] === 0xbf).toBe(false)

      const parsed = JSON.parse(rawWritten.toString('utf8'))
      expect(parsed.name).toBe('com.resumecue.native_host')
      expect(parsed.type).toBe('stdio')
      expect(parsed.description).toBe('RezPad Native Messaging Host for Chrome')
      expect(parsed.allowed_origins).toEqual([
        'chrome-extension://mckmebgbfmfijinodnhamikhjcmgogdf/'
      ])
      expect(parsed.path).toBe(path.resolve(targetExe))
    } finally {
      fs.rmSync(tempBase, { recursive: true, force: true })
    }
  }, 30000)

  it('normalizes drive-root REFLOW_INSTDIR cleanly without turning C:\\ into relative C:', () => {
    // Expect exit 13 (missing C:\resources\native-host\resumecue-host.exe), NOT path escape 11/12
    const result = runConfigureHelper({ REFLOW_INSTDIR: 'C:\\' })
    expect(result.status).toBe(13)
    expect(result.stderr).toContain('C:\\resources\\native-host\\resumecue-host.exe')
  }, 30000)

  it('fails non-zero when REFLOW_INSTDIR is unset, exe is missing, manifest is missing, or manifest is malformed', () => {
    const tempBase = fs.mkdtempSync(path.join(os.tmpdir(), 'reflow-nsh-neg-'))
    try {
      const caseExeMissing = path.join(tempBase, 'case-exe-missing')
      const dir1 = path.join(caseExeMissing, 'resources', 'native-host')
      fs.mkdirSync(dir1, { recursive: true })
      const manifest1 = path.join(dir1, 'com.resumecue.native_host.json')
      fs.copyFileSync(sourceManifestPath, manifest1)
      const originalContent = fs.readFileSync(manifest1, 'utf8')

      const caseManifestMissing = path.join(tempBase, 'case-manifest-missing')
      const dir2 = path.join(caseManifestMissing, 'resources', 'native-host')
      fs.mkdirSync(dir2, { recursive: true })
      fs.writeFileSync(path.join(dir2, 'resumecue-host.exe'), 'MZ-dummy')

      const caseBadManifest = path.join(tempBase, 'case-bad-manifest')
      const dir3 = path.join(caseBadManifest, 'resources', 'native-host')
      fs.mkdirSync(dir3, { recursive: true })
      fs.writeFileSync(path.join(dir3, 'resumecue-host.exe'), 'MZ-dummy')
      fs.writeFileSync(
        path.join(dir3, 'com.resumecue.native_host.json'),
        JSON.stringify({ name: 'wrong.host', type: 'stdio', allowed_origins: [] })
      )

      // Execute all 5 negative cases inside one PowerShell session to avoid 5x cold-start overhead
      const batchScript = `
        $ErrorActionPreference = 'Continue'
        $h = '${helperScript.replace(/'/g, "''")}'
        $results = @()
        Remove-Item Env:REFLOW_INSTDIR -ErrorAction SilentlyContinue
        & powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $h 2>$null | Out-Null
        $results += $LASTEXITCODE
        $env:REFLOW_INSTDIR = '   '
        & $h 2>$null | Out-Null
        $results += $LASTEXITCODE
        $env:REFLOW_INSTDIR = '${caseExeMissing.replace(/'/g, "''")}'
        & $h 2>$null | Out-Null
        $results += $LASTEXITCODE
        $env:REFLOW_INSTDIR = '${caseManifestMissing.replace(/'/g, "''")}'
        & $h 2>$null | Out-Null
        $results += $LASTEXITCODE
        $env:REFLOW_INSTDIR = '${caseBadManifest.replace(/'/g, "''")}'
        & $h 2>$null | Out-Null
        $results += $LASTEXITCODE
        Write-Output ($results -join ',')
      `
      const res = child_process.spawnSync(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', batchScript],
        { encoding: 'utf8' }
      )
      expect(res.status).toBe(0)
      expect(res.stdout.trim()).toBe('10,10,13,14,15')
      expect(fs.readFileSync(manifest1, 'utf8')).toBe(originalContent)
    } finally {
      fs.rmSync(tempBase, { recursive: true, force: true })
    }
  }, 45000)

  it('build/installer.nsh uses System::Call, nsExec::ExecToStack, env cleanup, and Abort on failure', () => {
    const nshContent = fs.readFileSync(nshPath, 'utf8')
    expect(nshContent).toContain('System::Call \'Kernel32::SetEnvironmentVariable(t "REFLOW_INSTDIR", t "$INSTDIR")')
    expect(nshContent).toContain('nsExec::ExecToStack')
    expect(nshContent).toContain('configure-manifest.ps1')
    expect(nshContent).toContain('System::Call \'Kernel32::SetEnvironmentVariable(t "REFLOW_INSTDIR", n)')
    expect(nshContent).toContain('Abort ')
    expect(nshContent).not.toContain('cmd.exe')
  })
})
