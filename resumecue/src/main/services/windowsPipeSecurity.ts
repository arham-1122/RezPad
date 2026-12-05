import { execFile, spawn, ChildProcessWithoutNullStreams } from 'child_process'
import { createHash } from 'crypto'
import { EventEmitter } from 'events'
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

export interface PipeDaclHardeningResult {
  applied: boolean
  sddl?: string
  reason?: string
}

export interface HardenedPipeSocket {
  destroyed: boolean
  write(data: Buffer | string): boolean
  end(): void
  destroy(): void
  on(event: 'data', listener: (chunk: Buffer) => void): this
  on(event: 'close' | 'end', listener: () => void): this
  on(event: 'error', listener: (err: Error) => void): this
}

export interface HardenedPipeServer {
  readonly sddl: string
  close(cb?: () => void): void
}

const VALID_WINDOWS_PIPE_RX = /^\\\\\.\\pipe\\[a-zA-Z0-9._-]+$/
const CSC_PATH = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'

const OP_READY = 0x01
const OP_CONNECT = 0x02
const OP_DATA = 0x03
const OP_CLOSE = 0x04

const PIPE_HELPER_CS = `
using System;
using System.Collections.Concurrent;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public static class RezPadPipeSecurity {
  private const uint PIPE_ACCESS_DUPLEX = 0x00000003u;
  private const uint FILE_FLAG_OVERLAPPED = 0x40000000u;
  private const uint FILE_FLAG_FIRST_PIPE_INSTANCE = 0x00080000u;
  private const uint PIPE_TYPE_BYTE = 0x00000000u;
  private const uint PIPE_READMODE_BYTE = 0x00000000u;
  private const uint PIPE_WAIT = 0x00000000u;

  [StructLayout(LayoutKind.Sequential)]
  struct SECURITY_ATTRIBUTES {
    public int nLength;
    public IntPtr lpSecurityDescriptor;
    public int bInheritHandle;
  }

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern SafeFileHandle CreateFile(string lpFileName, uint dwDesiredAccess, uint dwShareMode, IntPtr lpSecurityAttributes, uint dwCreationDisposition, uint dwFlagsAndAttributes, IntPtr hTemplateFile);

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern SafePipeHandle CreateNamedPipe(
    string lpName,
    uint dwOpenMode,
    uint dwPipeMode,
    uint nMaxInstances,
    uint nOutBufferSize,
    uint nInBufferSize,
    uint nDefaultTimeOut,
    ref SECURITY_ATTRIBUTES lpSecurityAttributes
  );

  [DllImport("advapi32.dll", SetLastError = true)]
  static extern uint GetSecurityInfo(SafeHandle handle, int ObjectType, uint SecurityInfo, out IntPtr pSidOwner, out IntPtr pSidGroup, out IntPtr pDacl, out IntPtr pSacl, out IntPtr pSecurityDescriptor);

  [DllImport("advapi32.dll", SetLastError = true)]
  static extern uint SetSecurityInfo(SafeHandle handle, int ObjectType, uint SecurityInfo, IntPtr psidOwner, IntPtr psidGroup, byte[] pDacl, IntPtr pSacl);

  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool ConvertSecurityDescriptorToStringSecurityDescriptor(IntPtr SecurityDescriptor, uint RequestedStringSDRevision, uint SecurityInformation, out IntPtr StringSecurityDescriptor, out uint StringSecurityDescriptorLen);

  [DllImport("kernel32.dll")]
  static extern IntPtr LocalFree(IntPtr hMem);

  private static PipeSecurity BuildStrictPipeSecurity(out string expectedUserSid) {
    var currentUser = WindowsIdentity.GetCurrent().User;
    expectedUserSid = currentUser.Value;
    var ps = new PipeSecurity();
    ps.SetAccessRuleProtection(true, false);
    ps.AddAccessRule(new PipeAccessRule(currentUser, PipeAccessRights.FullControl, AccessControlType.Allow));
    ps.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
    return ps;
  }

  private static void VerifyStrictSddl(string sddl, string expectedUserSid) {
    if (string.IsNullOrEmpty(sddl) || !sddl.Contains("D:P")) {
      throw new InvalidOperationException("Pipe descriptor is missing Protected DACL (D:P): " + sddl);
    }
    if (sddl.Contains(";;;WD") || sddl.Contains(";;;AN") || sddl.Contains(";;;AU") || sddl.Contains(";;;BU") || sddl.Contains(";;;BA")) {
      throw new InvalidOperationException("Pipe descriptor contains disallowed broad principal ACE: " + sddl);
    }
    int dIdx = sddl.IndexOf("D:P", StringComparison.Ordinal);
    string daclPart = sddl.Substring(dIdx);
    int aceCount = 0;
    bool hasSy = false;
    bool hasUser = false;
    int pos = 0;
    while ((pos = daclPart.IndexOf('(', pos)) >= 0) {
      int end = daclPart.IndexOf(')', pos);
      if (end < 0) break;
      string ace = daclPart.Substring(pos + 1, end - pos - 1);
      pos = end + 1;
      string[] parts = ace.Split(';');
      if (parts.Length < 6 || parts[0] != "A") {
        throw new InvalidOperationException("Unexpected non-allow ACE in pipe DACL: " + ace);
      }
      aceCount++;
      if (parts[5] == "SY") hasSy = true;
      else if (parts[5] == expectedUserSid) hasUser = true;
      else throw new InvalidOperationException("Unauthorized SID in pipe DACL: " + parts[5]);
    }
    if (aceCount != 2 || !hasSy || !hasUser) {
      throw new InvalidOperationException("Pipe DACL allowlist check failed: " + sddl);
    }
  }

  public static string LockToCurrentUser(string pipePath) {
    using (var h = CreateFile(pipePath, 0x60000u, 3u, IntPtr.Zero, 3u, 0u, IntPtr.Zero)) {
      if (h.IsInvalid) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
      var currentUser = WindowsIdentity.GetCurrent().User;
      var dacl = new DiscretionaryAcl(false, false, 2);
      dacl.AddAccess(AccessControlType.Allow, currentUser, 0x1f01ff, InheritanceFlags.None, PropagationFlags.None);
      dacl.AddAccess(AccessControlType.Allow, new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), 0x1f01ff, InheritanceFlags.None, PropagationFlags.None);
      byte[] daclBytes = new byte[dacl.BinaryLength];
      dacl.GetBinaryForm(daclBytes, 0);
      uint rc = SetSecurityInfo(h, 6, 0x80000004u, IntPtr.Zero, IntPtr.Zero, daclBytes, IntPtr.Zero);
      if (rc != 0) throw new System.ComponentModel.Win32Exception((int)rc);
      return ReadSddlFromHandle(h);
    }
  }

  public static string InspectSddl(string pipePath) {
    int lastErr = 0;
    for (int attempt = 0; attempt < 20; attempt++) {
      using (var h = CreateFile(pipePath, 0x20000u, 3u, IntPtr.Zero, 3u, 0u, IntPtr.Zero)) {
        if (!h.IsInvalid) {
          return ReadSddlFromHandle(h);
        }
        lastErr = Marshal.GetLastWin32Error();
        if (lastErr != 231) break; // Retry briefly only on ERROR_PIPE_BUSY
      }
      Thread.Sleep(15);
    }
    throw new System.ComponentModel.Win32Exception(lastErr);
  }

  static string ReadSddlFromHandle(SafeHandle h) {
    IntPtr o, g, d, s, readSd;
    uint rc = GetSecurityInfo(h, 6, 5, out o, out g, out d, out s, out readSd);
    if (rc != 0) throw new System.ComponentModel.Win32Exception((int)rc);
    try {
      IntPtr strPtr; uint strLen;
      if (ConvertSecurityDescriptorToStringSecurityDescriptor(readSd, 1, 5, out strPtr, out strLen)) {
        try {
          return Marshal.PtrToStringUni(strPtr);
        } finally {
          LocalFree(strPtr);
        }
      }
      return "D:P";
    } finally {
      LocalFree(readSd);
    }
  }

  private static NamedPipeServerStream CreateHardenedPipeInstance(string shortName, PipeSecurity ps, string expectedUserSid, bool firstInstance, out string verifiedSddl) {
    byte[] sdBytes = ps.GetSecurityDescriptorBinaryForm();
    IntPtr sdPtr = Marshal.AllocHGlobal(sdBytes.Length);
    try {
      Marshal.Copy(sdBytes, 0, sdPtr, sdBytes.Length);
      var sa = new SECURITY_ATTRIBUTES {
        nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)),
        lpSecurityDescriptor = sdPtr,
        bInheritHandle = 0
      };
      uint openMode = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | (firstInstance ? FILE_FLAG_FIRST_PIPE_INSTANCE : 0u);
      SafePipeHandle handle = CreateNamedPipe(
        "\\\\\\\\.\\\\pipe\\\\" + shortName,
        openMode,
        PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
        255,
        65536,
        65536,
        0,
        ref sa
      );
      if (handle.IsInvalid) {
        int err = Marshal.GetLastWin32Error();
        handle.Dispose();
        throw new System.ComponentModel.Win32Exception(err, "CreateNamedPipeW failed with Win32 error " + err);
      }
      try {
        verifiedSddl = ReadSddlFromHandle(handle);
        VerifyStrictSddl(verifiedSddl, expectedUserSid);
        return new NamedPipeServerStream(PipeDirection.InOut, true, false, handle);
      } catch {
        handle.Dispose();
        throw;
      }
    } finally {
      Marshal.FreeHGlobal(sdPtr);
    }
  }

  public static int RunBroker(string pipePath) {
    if (string.IsNullOrEmpty(pipePath) || !pipePath.StartsWith("\\\\\\\\.\\\\pipe\\\\", StringComparison.OrdinalIgnoreCase)) {
      Console.Error.WriteLine("Invalid pipe path for broker: " + pipePath);
      return 2;
    }
    string shortName = pipePath.Substring("\\\\\\\\.\\\\pipe\\\\".Length);
    string expectedUserSid;
    PipeSecurity ps = BuildStrictPipeSecurity(out expectedUserSid);

    string firstSddl;
    NamedPipeServerStream firstServer;
    try {
      firstServer = CreateHardenedPipeInstance(shortName, ps, expectedUserSid, true, out firstSddl);
    } catch (Exception ex) {
      Console.Error.WriteLine("DACL/Pipe creation failed before listening: " + ex.Message);
      return 3;
    }

    Stream stdout = Console.OpenStandardOutput();
    Stream stdin = Console.OpenStandardInput();
    object stdoutLock = new object();
    var clients = new ConcurrentDictionary<uint, NamedPipeServerStream>();
    var idleListeners = new ConcurrentDictionary<NamedPipeServerStream, byte>();
    long nextConnId = 0;
    int stoppingFlag = 0;

    Action<byte, uint, byte[]> sendFrame = (op, connId, payload) => {
      int len = payload == null ? 0 : payload.Length;
      byte[] hdr = new byte[9];
      hdr[0] = op;
      Buffer.BlockCopy(BitConverter.GetBytes(connId), 0, hdr, 1, 4);
      Buffer.BlockCopy(BitConverter.GetBytes(len), 0, hdr, 5, 4);
      lock (stdoutLock) {
        if (Thread.VolatileRead(ref stoppingFlag) != 0) return;
        try {
          stdout.Write(hdr, 0, 9);
          if (len > 0) stdout.Write(payload, 0, len);
          stdout.Flush();
        } catch {
          Thread.VolatileWrite(ref stoppingFlag, 1);
        }
      }
    };

    Action<NamedPipeServerStream> armListener = null;
    armListener = (listener) => {
      if (listener == null || Thread.VolatileRead(ref stoppingFlag) != 0) {
        if (listener != null) { try { listener.Dispose(); } catch {} }
        return;
      }
      idleListeners[listener] = 1;
      try {
        listener.BeginWaitForConnection((ar) => {
          byte dummy;
          idleListeners.TryRemove(listener, out dummy);
          if (Thread.VolatileRead(ref stoppingFlag) != 0) {
            try { listener.Dispose(); } catch {}
            return;
          }
          try {
            listener.EndWaitForConnection(ar);
          } catch {
            try { listener.Dispose(); } catch {}
            return;
          }

          // Immediately spawn replacement hardened listener so a ConnectNamedPipe slot is always waiting
          try {
            string sddl;
            var rep = CreateHardenedPipeInstance(shortName, ps, expectedUserSid, false, out sddl);
            armListener(rep);
          } catch (Exception repEx) {
            Console.Error.WriteLine("Failed to allocate replacement hardened pipe instance: " + repEx.Message);
          }

          uint connId = (uint)Interlocked.Increment(ref nextConnId);
          clients[connId] = listener;
          sendFrame(0x02, connId, null);

          Thread clientReader = new Thread(() => {
            byte[] buf = new byte[65536];
            try {
              while (Thread.VolatileRead(ref stoppingFlag) == 0 && listener.IsConnected) {
                int n = listener.Read(buf, 0, buf.Length);
                if (n <= 0) break;
                byte[] chunk = new byte[n];
                Buffer.BlockCopy(buf, 0, chunk, 0, n);
                sendFrame(0x03, connId, chunk);
              }
            } catch {
            } finally {
              NamedPipeServerStream removed;
              if (clients.TryRemove(connId, out removed)) {
                try { removed.Dispose(); } catch {}
              }
              sendFrame(0x04, connId, null);
            }
          });
          clientReader.IsBackground = true;
          clientReader.Start();
        }, null);
      } catch {
        byte dummy;
        idleListeners.TryRemove(listener, out dummy);
        try { listener.Dispose(); } catch {}
      }
    };

    // Pre-arm 4 hardened listening instances BEFORE signaling READY so rapid inspect/connect never hits ENOENT
    var initialPool = new NamedPipeServerStream[4];
    initialPool[0] = firstServer;
    for (int i = 1; i < initialPool.Length; i++) {
      try {
        string extraSddl;
        initialPool[i] = CreateHardenedPipeInstance(shortName, ps, expectedUserSid, false, out extraSddl);
      } catch (Exception ex) {
        Console.Error.WriteLine("DACL/Pipe pre-arm failed before listening: " + ex.Message);
        for (int j = 0; j < i; j++) {
          try { if (initialPool[j] != null) initialPool[j].Dispose(); } catch {}
        }
        return 3;
      }
    }
    for (int i = 0; i < initialPool.Length; i++) {
      armListener(initialPool[i]);
    }

    // Signal READY strictly after all initial hardened CreateNamedPipeW handles + SDDL checks succeed
    sendFrame(0x01, 0, Encoding.UTF8.GetBytes(firstSddl));

    try {
      byte[] hdr = new byte[9];
      while (Thread.VolatileRead(ref stoppingFlag) == 0) {
        if (!ReadExact(stdin, hdr, 9)) break;
        byte op = hdr[0];
        uint connId = BitConverter.ToUInt32(hdr, 1);
        int len = BitConverter.ToInt32(hdr, 5);
        if (len < 0 || len > 16 * 1024 * 1024) break;
        byte[] payload = len > 0 ? new byte[len] : new byte[0];
        if (len > 0 && !ReadExact(stdin, payload, len)) break;

        NamedPipeServerStream target;
        if (op == 0x03) {
          if (clients.TryGetValue(connId, out target)) {
            try {
              lock (target) {
                if (target.IsConnected) {
                  target.Write(payload, 0, len);
                  target.Flush();
                }
              }
            } catch {
              NamedPipeServerStream removed;
              if (clients.TryRemove(connId, out removed)) {
                try { removed.Dispose(); } catch {}
                sendFrame(0x04, connId, null);
              }
            }
          }
        } else if (op == 0x04) {
          if (clients.TryRemove(connId, out target)) {
            try { target.Dispose(); } catch {}
          }
        }
      }
    } catch {
    } finally {
      Thread.VolatileWrite(ref stoppingFlag, 1);
      foreach (var kv in idleListeners) {
        try { kv.Key.Dispose(); } catch {}
      }
      foreach (var kv in clients) {
        try { kv.Value.Dispose(); } catch {}
      }
    }
    return 0;
  }

  private static bool ReadExact(Stream s, byte[] buf, int count) {
    int off = 0;
    while (off < count) {
      int n = s.Read(buf, off, count - off);
      if (n <= 0) return false;
      off += n;
    }
    return true;
  }

  public static int Main(string[] args) {
    if (args == null || args.Length < 2) return 1;
    string mode = args[0];
    string pipePath = args[1];
    if (mode == "broker") return RunBroker(pipePath);
    if (mode == "inspect") {
      Console.WriteLine(InspectSddl(pipePath));
      return 0;
    }
    if (mode == "lock") {
      Console.WriteLine(LockToCurrentUser(pipePath));
      return 0;
    }
    return 1;
  }
}
`

export interface PipeHelperCacheOptions {
  cacheDir?: string
  cscPath?: string
  disablePowerShellFallback?: boolean
}

const HELPER_SOURCE_HASH = createHash('sha256').update(PIPE_HELPER_CS).digest('hex')
const HELPER_VERSION_TAG = HELPER_SOURCE_HASH.slice(0, 12)
const ensureHelperPromises = new Map<string, Promise<string>>()
let cachedCurrentUserSid: string | null = null

async function getCurrentWindowsUserSid(): Promise<string> {
  if (cachedCurrentUserSid) return cachedCurrentUserSid
  const { stdout } = await execFileAsync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], {
    timeout: 5000,
    windowsHide: true
  })
  const match = stdout.match(/(S-1-[0-9-]+)/)
  if (!match) {
    throw new Error('Unable to resolve current Windows user SID for pipe cache directory ACL.')
  }
  cachedCurrentUserSid = match[1]
  return cachedCurrentUserSid
}

async function hardenPipeCacheDirectoryAcl(cacheDir: string): Promise<void> {
  const userSid = await getCurrentWindowsUserSid()
  await execFileAsync(
    'icacls.exe',
    [cacheDir, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', `*${userSid}:(OI)(CI)F`],
    { timeout: 5000, windowsHide: true }
  )
}

function hasValidPeHeader(filePath: string): boolean {
  const fd = openSync(filePath, 'r')
  try {
    const hdr = Buffer.alloc(2)
    const n = readSync(fd, hdr, 0, 2, 0)
    return n === 2 && hdr[0] === 0x4d && hdr[1] === 0x5a
  } finally {
    closeSync(fd)
  }
}

function computeFileSha256(filePath: string): string {
  const hash = createHash('sha256')
  const fd = openSync(filePath, 'r')
  const buf = Buffer.allocUnsafe(64 * 1024)
  try {
    let n = 0
    while ((n = readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, n))
    }
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}

export function verifyCachedHelperBinary(
  exePath: string,
  metaPath: string = `${exePath}.sha256`
): boolean {
  if (!existsSync(exePath)) {
    return false
  }
  const exeStat = lstatSync(exePath)
  if (exeStat.isSymbolicLink() || !exeStat.isFile()) {
    throw new Error('Unsafe cached pipe helper executable: symbolic link or non-regular file.')
  }
  if (exeStat.size < 4096 || !existsSync(metaPath)) {
    return false
  }
  const metaStat = lstatSync(metaPath)
  if (metaStat.isSymbolicLink() || !metaStat.isFile()) {
    throw new Error('Unsafe cached pipe helper metadata: symbolic link or non-regular file.')
  }
  if (!hasValidPeHeader(exePath)) {
    return false
  }
  let parsed: { sourceHash?: unknown; exeSha256?: unknown }
  try {
    parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as {
      sourceHash?: unknown
      exeSha256?: unknown
    }
  } catch {
    return false
  }
  if (
    parsed.sourceHash !== HELPER_SOURCE_HASH ||
    typeof parsed.exeSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(parsed.exeSha256)
  ) {
    return false
  }
  return computeFileSha256(exePath) === parsed.exeSha256
}

export async function ensurePipeSecurityHelperExe(
  options: PipeHelperCacheOptions = {}
): Promise<string> {
  if (process.platform !== 'win32') {
    throw new Error('Windows named pipe helper is only supported on win32.')
  }
  const cacheDir = options.cacheDir || join(tmpdir(), 'RezPadPipeSecCache')
  const cscPath = options.cscPath !== undefined ? options.cscPath : CSC_PATH
  const exePath = join(cacheDir, `RezPadPipeHelper_${HELPER_VERSION_TAG}.exe`)
  const metaPath = `${exePath}.sha256`

  if (existsSync(cacheDir)) {
    const dirStat = lstatSync(cacheDir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new Error('Unsafe pipe helper cache directory: symbolic link or non-directory detected.')
    }
  } else {
    mkdirSync(cacheDir, { recursive: true })
    const dirStat = lstatSync(cacheDir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new Error('Unsafe pipe helper cache directory: symbolic link or non-directory detected.')
    }
  }

  await hardenPipeCacheDirectoryAcl(cacheDir)

  if (verifyCachedHelperBinary(exePath, metaPath)) {
    return exePath
  }

  const inflight = ensureHelperPromises.get(cacheDir)
  if (inflight) {
    return await inflight
  }

  const compilePromise = (async () => {
    if (verifyCachedHelperBinary(exePath, metaPath)) {
      return exePath
    }

    // Purge corrupt/tampered unverified cache entries before recompiling
    for (const stale of [exePath, metaPath]) {
      if (existsSync(stale)) {
        const st = lstatSync(stale)
        if (st.isSymbolicLink()) {
          throw new Error(`Refusing to overwrite symbolic link in pipe helper cache: ${stale}`)
        }
        rmSync(stale, { force: true })
      }
    }

    const stamp = `${process.pid}_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`
    const tmpCs = join(cacheDir, `RezPadPipeHelper_${stamp}.cs`)
    const tmpExe = join(cacheDir, `RezPadPipeHelper_${stamp}.exe`)
    const tmpMeta = join(cacheDir, `RezPadPipeHelper_${stamp}.sha256`)
    writeFileSync(tmpCs, PIPE_HELPER_CS, 'utf8')
    try {
      if (cscPath && existsSync(cscPath)) {
        await execFileAsync(
          cscPath,
          ['/nologo', '/optimize+', '/target:exe', `/out:${tmpExe}`, tmpCs],
          { timeout: 30000, windowsHide: true }
        )
      } else if (options.disablePowerShellFallback) {
        throw new Error(
          `C# compiler unavailable at "${cscPath || '<empty>'}" and PowerShell fallback is disabled.`
        )
      } else {
        const escapedCs = PIPE_HELPER_CS.replace(/"/g, '""')
        const escapedOut = tmpExe.replace(/'/g, "''")
        const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
${escapedCs}
"@ -OutputAssembly '${escapedOut}' -OutputType ConsoleApplication
`
        const encoded = Buffer.from(psScript, 'utf16le').toString('base64')
        await execFileAsync(
          'powershell.exe',
          ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
          { timeout: 45000, windowsHide: true }
        )
      }
      if (!existsSync(tmpExe) || lstatSync(tmpExe).isSymbolicLink() || !hasValidPeHeader(tmpExe)) {
        throw new Error('Compiled pipe security helper failed PE executable verification.')
      }

      const exeSha256 = computeFileSha256(tmpExe)
      writeFileSync(
        tmpMeta,
        JSON.stringify({ sourceHash: HELPER_SOURCE_HASH, exeSha256 }),
        'utf8'
      )

      if (!verifyCachedHelperBinary(exePath, metaPath)) {
        try {
          if (existsSync(metaPath)) rmSync(metaPath, { force: true })
          if (existsSync(exePath)) rmSync(exePath, { force: true })
          renameSync(tmpExe, exePath)
          renameSync(tmpMeta, metaPath)
        } catch {
          if (!verifyCachedHelperBinary(exePath, metaPath)) {
            throw new Error('Failed to atomically commit verified pipe security helper executable.')
          }
        }
      }

      if (!verifyCachedHelperBinary(exePath, metaPath)) {
        throw new Error('Cached pipe security helper failed post-commit SHA-256 verification.')
      }
      return exePath
    } finally {
      for (const tempFile of [tmpCs, tmpExe, tmpMeta]) {
        try {
          if (existsSync(tempFile)) rmSync(tempFile, { force: true })
        } catch {
          // ignore
        }
      }
    }
  })()

  ensureHelperPromises.set(cacheDir, compilePromise)
  try {
    return await compilePromise
  } finally {
    ensureHelperPromises.delete(cacheDir)
  }
}

class BrokeredPipeSocket extends EventEmitter implements HardenedPipeSocket {
  public destroyed: boolean = false
  private _connId: number
  private _sendFrame: (op: number, connId: number, payload: Buffer | null) => void

  constructor(
    connId: number,
    sendFrame: (op: number, connId: number, payload: Buffer | null) => void
  ) {
    super()
    this._connId = connId
    this._sendFrame = sendFrame
  }

  public write(data: Buffer | string): boolean {
    if (this.destroyed) return false
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
    this._sendFrame(OP_DATA, this._connId, buf)
    return true
  }

  public end(): void {
    this.destroy()
  }

  public destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this._sendFrame(OP_CLOSE, this._connId, null)
    this.emit('close')
  }

  public handleRemoteData(chunk: Buffer): void {
    if (!this.destroyed) {
      this.emit('data', chunk)
    }
  }

  public handleRemoteClose(): void {
    if (!this.destroyed) {
      this.destroyed = true
      this.emit('close')
    }
  }
}

function buildMuxFrame(op: number, connId: number, payload: Buffer | null): Buffer {
  const len = payload ? payload.length : 0
  const frame = Buffer.allocUnsafe(9 + len)
  frame.writeUInt8(op, 0)
  frame.writeUInt32LE(connId >>> 0, 1)
  frame.writeUInt32LE(len >>> 0, 5)
  if (payload && len > 0) {
    payload.copy(frame, 9)
  }
  return frame
}

/**
 * Starts a hardened Windows Named Pipe server where CreateNamedPipeW applies a Protected DACL
 * (NT AUTHORITY\SYSTEM + current user SID only) atomically at creation time BEFORE any client can connect.
 */
export async function startHardenedWindowsNamedPipeServer(
  pipeName: string,
  onClientConnected: (socket: HardenedPipeSocket) => void,
  onFatalError?: (err: Error) => void
): Promise<HardenedPipeServer> {
  if (process.platform !== 'win32') {
    throw new Error('Windows hardened named pipe server is only supported on win32.')
  }
  if (!VALID_WINDOWS_PIPE_RX.test(pipeName)) {
    throw new Error(`Refusing to bind Windows pipe with unsafe pipe path: ${pipeName}`)
  }

  const helperExe = await ensurePipeSecurityHelperExe()

  return await new Promise<HardenedPipeServer>((resolve, reject) => {
    let settled = false
    let closing = false
    let proc: ChildProcessWithoutNullStreams | null = null
    const sockets = new Map<number, BrokeredPipeSocket>()
    const stderrChunks: string[] = []
    let stdoutBuf = Buffer.alloc(0)

    const sendMuxFrame = (op: number, connId: number, payload: Buffer | null): void => {
      if (!proc || proc.killed || proc.stdin.destroyed || !proc.stdin.writable) return
      try {
        proc.stdin.write(buildMuxFrame(op, connId, payload))
      } catch {
        // ignore broken pipe on teardown
      }
    }

    const cleanupResources = (): void => {
      if (closing && !proc) return
      closing = true
      // Mark sockets closed locally without writing OP_CLOSE storms during process teardown
      for (const sock of sockets.values()) {
        sock.destroyed = true
        sock.emit('close')
      }
      sockets.clear()
      const targetProc = proc
      proc = null
      if (targetProc) {
        try {
          if (!targetProc.stdin.destroyed) targetProc.stdin.end()
        } catch {
          // ignore
        }
        try {
          if (targetProc.exitCode === null && !targetProc.killed) targetProc.kill()
        } catch {
          // ignore
        }
      }
    }

    const startupTimer = setTimeout(() => {
      if (!settled) {
        settled = true
        cleanupResources()
        reject(new Error('Timed out waiting for hardened Windows named pipe DACL initialization.'))
      }
    }, 30000)

    proc = spawn(helperExe, ['broker', pipeName], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })

    // Prevent unhandled stream EPIPE errors if child exits mid-write during teardown
    proc.stdin.on('error', () => {})
    proc.stdout.on('error', () => {})
    proc.stderr.on('error', () => {})

    proc.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk.toString('utf8'))
    })

    proc.on('error', (err) => {
      clearTimeout(startupTimer)
      cleanupResources()
      if (!settled) {
        settled = true
        reject(err)
      } else if (!closing) {
        onFatalError?.(err)
      }
    })

    proc.on('exit', (code, signal) => {
      clearTimeout(startupTimer)
      const diag = stderrChunks.join('').trim()
      const errMsg = diag || `Pipe broker exited unexpectedly (code=${code}, signal=${signal})`
      cleanupResources()
      if (!settled) {
        settled = true
        reject(new Error(`Named pipe DACL initialization failed: ${errMsg}`))
      } else if (!closing && code !== 0) {
        onFatalError?.(new Error(errMsg))
      }
    })

    proc.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf = Buffer.concat([stdoutBuf, chunk])
      while (stdoutBuf.length >= 9) {
        const op = stdoutBuf.readUInt8(0)
        const connId = stdoutBuf.readUInt32LE(1)
        const len = stdoutBuf.readUInt32LE(5)
        if (len < 0 || len > 16 * 1024 * 1024) {
          const fatal = new Error(`Invalid mux frame length from pipe broker: ${len}`)
          cleanupResources()
          if (!settled) {
            clearTimeout(startupTimer)
            settled = true
            reject(fatal)
          } else {
            onFatalError?.(fatal)
          }
          return
        }
        if (stdoutBuf.length < 9 + len) {
          break
        }
        const payload = stdoutBuf.subarray(9, 9 + len)
        stdoutBuf = stdoutBuf.subarray(9 + len)

        if (op === OP_READY && !settled) {
          clearTimeout(startupTimer)
          settled = true
          const verifiedSddl = payload.toString('utf8').trim()
          const serverHandle: HardenedPipeServer = {
            sddl: verifiedSddl,
            close: (cb?: () => void): void => {
              closing = true
              cleanupResources()
              cb?.()
            }
          }
          resolve(serverHandle)
        } else if (op === OP_CONNECT) {
          const sock = new BrokeredPipeSocket(connId, sendMuxFrame)
          sockets.set(connId, sock)
          onClientConnected(sock)
        } else if (op === OP_DATA) {
          const sock = sockets.get(connId)
          if (sock) {
            sock.handleRemoteData(Buffer.from(payload))
          }
        } else if (op === OP_CLOSE) {
          const sock = sockets.get(connId)
          if (sock) {
            sockets.delete(connId)
            sock.handleRemoteClose()
          }
        }
      }
    })
  })
}

/**
 * Applies a Protected DACL (D:P) on an already-open Windows Named Pipe handle granting access
 * strictly to NT AUTHORITY\SYSTEM and the current Windows user SID.
 */
export async function hardenWindowsNamedPipeDacl(pipeName: string): Promise<PipeDaclHardeningResult> {
  if (process.platform !== 'win32') {
    return { applied: false, reason: 'non-win32' }
  }
  if (!VALID_WINDOWS_PIPE_RX.test(pipeName)) {
    throw new Error(`Refusing to apply Windows pipe ACL to unsafe pipe path: ${pipeName}`)
  }
  const helperExe = await ensurePipeSecurityHelperExe()
  const { stdout } = await execFileAsync(helperExe, ['lock', pipeName], {
    timeout: 15000,
    windowsHide: true
  })
  return { applied: true, sddl: (stdout || '').trim() }
}

/**
 * Reads the Windows Security Descriptor SDDL of an active Named Pipe for verification tests.
 */
export async function inspectWindowsNamedPipeDacl(pipeName: string): Promise<string> {
  if (process.platform !== 'win32') return ''
  if (!VALID_WINDOWS_PIPE_RX.test(pipeName)) {
    throw new Error(`Invalid pipe name: ${pipeName}`)
  }
  const helperExe = await ensurePipeSecurityHelperExe()
  const { stdout } = await execFileAsync(helperExe, ['inspect', pipeName], {
    timeout: 15000,
    windowsHide: true
  })
  return (stdout || '').trim()
}
