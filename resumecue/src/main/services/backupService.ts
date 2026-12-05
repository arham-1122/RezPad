import { dialog, BrowserWindow, app } from 'electron'
import { join, dirname, resolve, relative, isAbsolute, normalize } from 'path'
import { constants as bufferConstants } from 'buffer'
import {
  createReadStream,
  createWriteStream,
  readFileSync,
  existsSync,
  readdirSync,
  mkdirSync,
  copyFileSync,
  unlinkSync,
  rmSync,
  statSync,
  lstatSync,
  realpathSync,
  renameSync,
  openSync,
  readSync,
  fsyncSync,
  closeSync
} from 'fs'
import { createGunzip, createGzip } from 'zlib'
import { createHash, randomUUID } from 'crypto'
import Database from 'better-sqlite3'
import { BackupExportResult, BackupRestoreResult } from '../../shared/types'
import { getDatabaseManager } from '../database/db'
import { runMigrations } from '../database/migrations'
import { PreferencesRepository } from '../database/preferencesRepository'
import { resolveUserDataDir } from '../utils/appPaths'
import { monitoringService } from './monitoringService'
import { inactivityService } from './inactivityService'
import {
  RestoreJournal,
  RestoreJournalStage,
  getRestoreJournalPath,
  getRestoreTxRoot,
  writeFileSyncDurable,
  writeRestoreJournalDurable,
  retryWindowsFileOp,
  verifySqliteIntegrity,
  removeWalSidecars,
  executeJournalRollback
} from './backupJournal'

export const MAX_BACKUP_COMPRESSED_BYTES = 400 * 1024 * 1024 // 400 MB
export const MAX_BACKUP_UNCOMPRESSED_BYTES = 500 * 1024 * 1024 // 500 MB (safely below V8 MAX_STRING_LENGTH 536,870,888 bytes)
export const MAX_ATTACHMENT_COUNT = 25000
export const MAX_SINGLE_ATTACHMENT_BYTES = 50 * 1024 * 1024 // 50 MB
export const MAX_TOTAL_ATTACHMENTS_BYTES = 350 * 1024 * 1024 // 350 MB raw (~467 MB Base64 fits inside 500 MB JSON limit)

const REQUIRED_TABLES = [
  'checkpoints',
  'activity_sessions',
  'attachments',
  'interruption_periods',
  'user_preferences'
] as const

const RESERVED_WINDOWS_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9'
])

export class BackupOperationError extends Error {
  public readonly code: string
  public readonly userMessage: string

  constructor(code: string, userMessage: string, technicalDetail?: string) {
    super(technicalDetail || userMessage)
    this.name = 'BackupOperationError'
    this.code = code
    this.userMessage = userMessage
  }
}

export interface BackupAttachmentEntry {
  relativePath: string
  dataBase64: string
  sha256?: string
  sizeBytes?: number
}

export interface BackupManifest {
  appName: string
  appVersion: string
  schemaVersion: number
  exportedAt: string
  dbSha256?: string
  checkpointsCount: number
  activitiesCount: number
  attachmentsCount: number
  totalUncompressedBytes?: number
}

export interface BackupPayload {
  manifest: BackupManifest
  databaseBase64: string
  attachments: BackupAttachmentEntry[]
}

export type WalCheckpointRow = { busy: number; log: number; checkpointed: number }

export interface BackupIoOverrides {
  walCheckpoint?: (db: Database.Database) => WalCheckpointRow[]
  renameSync?: (oldPath: string, newPath: string) => void
  copyFileSync?: (src: string, dst: string) => void
  onRestoreStage?: (stage: RestoreJournalStage | 'before_staging' | 'during_finalization' | 'during_journal_cleanup' | 'during_rollback') => void
}

// Process-wide single-flight lock preventing concurrent exports or restores
let activeBackupOperation: 'export' | 'import' | null = null

export function getActiveBackupOperation(): 'export' | 'import' | null {
  return activeBackupOperation
}

const BLOCKED_ARCHIVE_EXTENSIONS = new Set([
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.ps1',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.msi',
  '.msp',
  '.scr',
  '.hta',
  '.com',
  '.pif',
  '.lnk'
])

/**
 * Streams a file SHA-256 digest in 64 KB chunks so large databases are never loaded twice in full into RAM.
 */
function hashFileSha256Sync(filePath: string): string {
  const hash = createHash('sha256')
  const fd = openSync(filePath, 'r')
  const buf = Buffer.allocUnsafe(64 * 1024)
  try {
    let bytesRead = 0
    while ((bytesRead = readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead))
    }
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}

/**
 * Validates and canonicalizes an archive attachment relative path strictly, rejecting
 * drive letters, UNC paths, alternate data streams, reserved Windows device names,
 * traversal segments, unsafe separators/chars, and directory escape.
 */
export function validateArchiveRelativePath(relPath: string, baseDir: string): string {
  if (!relPath || typeof relPath !== 'string') {
    throw new BackupOperationError(
      'INVALID_ATTACHMENT_PATH',
      'Backup archive contains an invalid empty attachment path.'
    )
  }

  if (relPath.includes('\0')) {
    throw new BackupOperationError(
      'INVALID_ATTACHMENT_PATH',
      'Path traversal attack detected: null byte in archive path.'
    )
  }

  // Reject Windows drive letters (C:...), UNC paths (\\...), and Alternate Data Streams (foo:stream)
  if (/^[a-zA-Z]:/.test(relPath) || relPath.startsWith('\\\\') || relPath.startsWith('//') || relPath.includes(':')) {
    throw new BackupOperationError(
      'INVALID_ATTACHMENT_PATH',
      `Path traversal attack detected: drive, UNC, or ADS path "${relPath}" is not permitted.`
    )
  }

  if (relPath.includes('\\')) {
    throw new BackupOperationError(
      'INVALID_ATTACHMENT_PATH',
      `Invalid path separator in archive attachment path "${relPath}".`
    )
  }

  if (isAbsolute(relPath) || relPath.startsWith('/')) {
    throw new BackupOperationError(
      'INVALID_ATTACHMENT_PATH',
      `Path traversal attack detected: absolute path "${relPath}" is not permitted.`
    )
  }

  if (!/^[a-zA-Z0-9_\-./]+$/.test(relPath)) {
    throw new BackupOperationError(
      'INVALID_ATTACHMENT_PATH',
      `Path traversal attack detected: invalid characters in archive path "${relPath}".`
    )
  }

  const lastDotIdx = relPath.lastIndexOf('.')
  if (lastDotIdx >= 0) {
    const extLower = relPath.slice(lastDotIdx).toLowerCase()
    if (BLOCKED_ARCHIVE_EXTENSIONS.has(extLower)) {
      throw new BackupOperationError(
        'INVALID_ATTACHMENT_PATH',
        `Unsupported executable or script attachment extension "${extLower}" in archive.`
      )
    }
  }

  const segments = relPath.split('/')
  if (segments.length < 2) {
    throw new BackupOperationError(
      'INVALID_ATTACHMENT_PATH',
      `Invalid archive attachment path "${relPath}": must reside inside an attachment subdirectory.`
    )
  }

  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg !== seg.trim() || seg.endsWith('.')) {
      throw new BackupOperationError(
        'INVALID_ATTACHMENT_PATH',
        `Path traversal attack detected: invalid path segment in "${relPath}".`
      )
    }
    const basePart = seg.split('.')[0].toUpperCase()
    if (RESERVED_WINDOWS_NAMES.has(basePart)) {
      throw new BackupOperationError(
        'INVALID_ATTACHMENT_PATH',
        `Invalid archive attachment path "${relPath}": reserved Windows filename.`
      )
    }
  }

  const normalized = normalize(relPath).replace(/\\/g, '/')
  const baseNormalized = resolve(baseDir)
  const resolved = resolve(baseNormalized, normalized)

  const rel = relative(baseNormalized, resolved)
  if (rel.startsWith('..') || isAbsolute(rel) || rel === '') {
    throw new BackupOperationError(
      'INVALID_ATTACHMENT_PATH',
      `Path traversal attack detected: archive path "${relPath}" escapes target directory.`
    )
  }

  return resolved
}

/**
 * Ensures target directory and any existing ancestor inside baseDir contain no symlinks/junctions
 * and resolve strictly inside realpathSync(baseDir).
 */
function assertNoSymlinkEscape(targetPath: string, baseDir: string): void {
  const realBase = realpathSync(baseDir)
  const rel = relative(resolve(baseDir), resolve(targetPath))
  const parts = rel.split(/[\\/]/).filter(Boolean)
  let cursor = resolve(baseDir)
  for (let i = 0; i < parts.length; i++) {
    cursor = join(cursor, parts[i])
    if (existsSync(cursor)) {
      const st = lstatSync(cursor)
      if (st.isSymbolicLink()) {
        throw new BackupOperationError(
          'INVALID_ATTACHMENT_PATH',
          'Path traversal attack detected: symbolic link or junction is not permitted.'
        )
      }
      const realCursor = realpathSync(cursor)
      const checkRel = relative(realBase, realCursor)
      if (checkRel.startsWith('..') || isAbsolute(checkRel)) {
        throw new BackupOperationError(
          'INVALID_ATTACHMENT_PATH',
          'Path traversal attack detected: resolved path escapes staging directory.'
        )
      }
    }
  }
}

const V8_MAX_STRING_LENGTH =
  typeof bufferConstants?.MAX_STRING_LENGTH === 'number' && bufferConstants.MAX_STRING_LENGTH > 0
    ? bufferConstants.MAX_STRING_LENGTH
    : 536870888

/**
 * Streams and decompresses a gzipped backup archive while enforcing maxCompressedBytes and
 * maxUncompressedBytes BEFORE allocating excessive memory for decompression bombs.
 * Clamps against V8 MAX_STRING_LENGTH and releases chunk arrays immediately during assembly.
 */
async function parseArchivePayloadWithinLimits(
  filePath: string,
  maxCompressedBytes: number,
  maxUncompressedBytes: number
): Promise<BackupPayload> {
  const effectiveMaxUncompressed = Math.min(maxUncompressedBytes, V8_MAX_STRING_LENGTH)
  const stat = statSync(filePath)
  if (!stat.isFile()) {
    throw new BackupOperationError('INVALID_ARCHIVE', 'Selected backup path is not a regular file.')
  }
  if (stat.size === 0) {
    throw new BackupOperationError('INVALID_GZIP', 'Backup file is empty.')
  }
  if (stat.size > maxCompressedBytes) {
    throw new BackupOperationError(
      'ARCHIVE_TOO_LARGE',
      `Backup archive exceeds maximum allowable file size of ${Math.round(maxCompressedBytes / (1024 * 1024))}MB.`
    )
  }

  let decompressedBuffer: Buffer | null = await new Promise<Buffer>((resolveBuf, rejectBuf) => {
    const readStream = createReadStream(filePath, { highWaterMark: 64 * 1024 })
    const gunzip = createGunzip()
    const chunks: Buffer[] = []
    let totalBytes = 0
    let settled = false

    const fail = (err: Error): void => {
      if (settled) return
      settled = true
      chunks.length = 0
      readStream.destroy()
      gunzip.destroy()
      rejectBuf(err)
    }

    readStream.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EACCES' || err.code === 'EPERM') {
        fail(new BackupOperationError('PERMISSION_DENIED', 'Permission denied while reading backup file.'))
      } else {
        fail(new BackupOperationError('ARCHIVE_READ_ERROR', `Failed to read backup file (${err.code || 'IO_ERROR'}).`))
      }
    })

    gunzip.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length
      if (totalBytes > effectiveMaxUncompressed) {
        fail(
          new BackupOperationError(
            'DECOMPRESSED_TOO_LARGE',
            `Backup archive uncompressed payload exceeds limit of ${Math.round(effectiveMaxUncompressed / (1024 * 1024))}MB.`
          )
        )
        return
      }
      chunks.push(chunk)
    })

    gunzip.on('error', () => {
      fail(new BackupOperationError('INVALID_GZIP', 'Backup archive is corrupted or not a valid .rcbackup gzip file.'))
    })

    gunzip.on('end', () => {
      if (settled) return
      settled = true
      const combined = Buffer.allocUnsafe(totalBytes)
      let offset = 0
      for (let i = 0; i < chunks.length; i++) {
        chunks[i].copy(combined, offset)
        offset += chunks[i].length
        // Drop chunk reference immediately as we assemble so GC can reclaim chunks eagerly
        chunks[i] = Buffer.alloc(0)
      }
      chunks.length = 0
      resolveBuf(combined)
    })

    readStream.pipe(gunzip)
  })

  try {
    const jsonText = decompressedBuffer.toString('utf-8')
    decompressedBuffer = null
    return JSON.parse(jsonText) as BackupPayload
  } catch (err: unknown) {
    if (err instanceof BackupOperationError) throw err
    throw new BackupOperationError(
      'INVALID_JSON',
      'Backup archive contains invalid or truncated JSON data.'
    )
  }
}

async function writeStreamChunk(stream: NodeJS.WritableStream, chunk: string | Buffer): Promise<void> {
  if (!stream.write(chunk)) {
    await new Promise<void>((resolve, reject) => {
      const onDrain = (): void => {
        stream.removeListener('error', onError)
        resolve()
      }
      const onError = (err: Error): void => {
        stream.removeListener('drain', onDrain)
        reject(err)
      }
      stream.once('drain', onDrain)
      stream.once('error', onError)
    })
  }
}

function mapFsErrorToBackupError(err: unknown, context: string): BackupOperationError {
  if (err instanceof BackupOperationError) return err
  const errno = err as NodeJS.ErrnoException | undefined
  if (errno?.code === 'ENOSPC') {
    return new BackupOperationError(
      'INSUFFICIENT_DISK_SPACE',
      `Insufficient disk space during ${context}. Your previous data has been preserved.`
    )
  }
  if (errno?.code === 'EACCES' || errno?.code === 'EPERM' || errno?.code === 'EBUSY') {
    return new BackupOperationError(
      'PERMISSION_DENIED',
      `File lock or permission error during ${context} (${errno.code}). Close other tools accessing RezPad data and try again.`
    )
  }
  return new BackupOperationError(
    'RESTORE_IO_ERROR',
    `Restore failed during ${context}: ${err instanceof Error ? err.message : 'unexpected I/O error'}`
  )
}

export class BackupService {
  private _getWindow: () => BrowserWindow | null
  private _customDb: Database.Database | null = null
  private _customDbPath: string | null = null
  private _io: BackupIoOverrides
  public maxCompressedBytes: number = MAX_BACKUP_COMPRESSED_BYTES
  public maxUncompressedBytes: number = MAX_BACKUP_UNCOMPRESSED_BYTES
  public maxTotalAttachmentsBytes: number = MAX_TOTAL_ATTACHMENTS_BYTES

  constructor(
    getWindowOrDb?: (() => BrowserWindow | null) | Database.Database,
    customDbPath?: string,
    getWindow?: () => BrowserWindow | null,
    ioOverrides?: BackupIoOverrides
  ) {
    if (typeof getWindowOrDb === 'function') {
      this._getWindow = getWindowOrDb
    } else if (
      getWindowOrDb &&
      typeof (getWindowOrDb as Partial<Database.Database>).prepare === 'function'
    ) {
      this._customDb = getWindowOrDb as Database.Database
      this._customDbPath = customDbPath || null
      this._getWindow = typeof getWindow === 'function' ? getWindow : () => null
    } else {
      this._getWindow = () => null
    }
    this._io = ioOverrides || {}
  }

  private resolveStoragePaths(): { dbPath: string; userDataDir: string; attachmentsDir: string } {
    const dbPath = this._customDbPath || getDatabaseManager().dbPath
    const userDataDir = this._customDbPath ? dirname(this._customDbPath) : resolveUserDataDir()
    return {
      dbPath,
      userDataDir,
      attachmentsDir: join(userDataDir, 'attachments')
    }
  }

  /**
   * Exports a complete backup of the database and media attachments.
   * Produces consistent SQLite snapshot with SHA-256 verification checksums.
   */
  public async exportBackup(): Promise<BackupExportResult> {
    if (activeBackupOperation !== null) {
      return {
        success: false,
        errorCode: 'OPERATION_IN_PROGRESS',
        error: `Cannot start backup export while a ${activeBackupOperation} operation is already in progress.`
      }
    }

    const win = this._getWindow()
    const defaultFilename = `rezpad-backup-${new Date().toISOString().slice(0, 10)}.rcbackup`

    const saveDialogOptions = {
      title: 'Export RezPad Data Backup',
      defaultPath: defaultFilename,
      filters: [{ name: 'RezPad Backup (*.rcbackup)', extensions: ['rcbackup'] }]
    }
    const saveResult = win
      ? await dialog.showSaveDialog(win, saveDialogOptions)
      : await dialog.showSaveDialog(saveDialogOptions)

    if (saveResult.canceled || !saveResult.filePath) {
      return { success: false, errorCode: 'CANCELLED', error: 'Export was cancelled by user.' }
    }

    activeBackupOperation = 'export'
    try {
      const { dbPath, attachmentsDir } = this.resolveStoragePaths()
      let db: Database.Database
      let openedTempHandle = false
      if (this._customDbPath) {
        if (this._customDb && this._customDb.open) {
          db = this._customDb
        } else {
          db = new Database(dbPath)
          openedTempHandle = true
        }
      } else {
        db = getDatabaseManager().getDatabase()
      }

      try {
        // Verify full WAL checkpoint so main DB file contains all committed frames
        const walRows = (
          this._io.walCheckpoint
            ? this._io.walCheckpoint(db)
            : (db.pragma('wal_checkpoint(TRUNCATE)') as WalCheckpointRow[])
        )
        if (!Array.isArray(walRows) || walRows.length === 0 || walRows[0].busy !== 0) {
          return {
            success: false,
            errorCode: 'WAL_CHECKPOINT_FAILED',
            error: 'Could not checkpoint SQLite WAL cleanly before export; another transaction is active.'
          }
        }

        if (!existsSync(dbPath)) {
          return { success: false, errorCode: 'DB_NOT_FOUND', error: 'Database file not found.' }
        }

        let dbBuffer: Buffer | null = readFileSync(dbPath)
        const dbSha256 = createHash('sha256').update(dbBuffer).digest('hex')

        const cpCount = (db.prepare('SELECT COUNT(*) AS c FROM checkpoints').get() as { c: number }).c
        const actCount = (db.prepare('SELECT COUNT(*) AS c FROM activity_sessions').get() as { c: number }).c
        const attCount = (db.prepare('SELECT COUNT(*) AS c FROM attachments').get() as { c: number }).c

        const attachmentMetas: Array<{ relativePath: string; fullPath: string; sizeBytes: number }> = []
        if (existsSync(attachmentsDir)) {
          this.collectAttachmentMetadataRecursively(attachmentsDir, '', attachmentMetas)
        }

        if (attachmentMetas.length > MAX_ATTACHMENT_COUNT) {
          return {
            success: false,
            errorCode: 'INVALID_ATTACHMENT_COUNT',
            error: `Cannot export backup: attachment count (${attachmentMetas.length}) exceeds limit of ${MAX_ATTACHMENT_COUNT}.`
          }
        }

        let totalAttachmentsBytes = 0
        for (const meta of attachmentMetas) {
          if (meta.sizeBytes > MAX_SINGLE_ATTACHMENT_BYTES) {
            return {
              success: false,
              errorCode: 'ATTACHMENT_SIZE_INVALID',
              error: `Cannot export backup: attachment "${meta.relativePath}" exceeds single-file limit of ${Math.round(MAX_SINGLE_ATTACHMENT_BYTES / (1024 * 1024))}MB.`
            }
          }
          totalAttachmentsBytes += meta.sizeBytes
          if (totalAttachmentsBytes > this.maxTotalAttachmentsBytes) {
            return {
              success: false,
              errorCode: 'ATTACHMENT_TOTAL_SIZE_EXCEEDED',
              error: `Cannot export backup: total attachment size exceeds limit of ${Math.round(this.maxTotalAttachmentsBytes / (1024 * 1024))}MB.`
            }
          }
        }

        const totalUncompressedBytes = dbBuffer.length + totalAttachmentsBytes
        const estimatedBase64JsonBytes =
          Math.ceil((dbBuffer.length * 4) / 3) +
          Math.ceil((totalAttachmentsBytes * 4) / 3) +
          attachmentMetas.length * 256 +
          1024
        const effectiveMaxJson = Math.min(this.maxUncompressedBytes, V8_MAX_STRING_LENGTH)
        if (estimatedBase64JsonBytes > effectiveMaxJson) {
          return {
            success: false,
            errorCode: 'DECOMPRESSED_TOO_LARGE',
            error: `Cannot export backup: estimated archive JSON exceeds safe import ceiling of ${Math.round(effectiveMaxJson / (1024 * 1024))}MB.`
          }
        }

        const manifest: BackupManifest = {
          appName: 'RezPad',
          appVersion: app && typeof app.getVersion === 'function' ? app.getVersion() : '1.0.0',
          schemaVersion: 5,
          exportedAt: new Date().toISOString(),
          dbSha256,
          checkpointsCount: cpCount,
          activitiesCount: actCount,
          attachmentsCount: attCount,
          totalUncompressedBytes
        }

        // Stream gzipped JSON payload through a temp file so only DB + 1 attachment buffer exist in RAM at a time
        mkdirSync(dirname(saveResult.filePath), { recursive: true })
        const tmpExportPath = `${saveResult.filePath}.${randomUUID()}.tmp`
        const gzip = createGzip()
        const outStream = createWriteStream(tmpExportPath)
        const streamFinish = new Promise<void>((resolveStream, rejectStream) => {
          outStream.on('error', rejectStream)
          gzip.on('error', rejectStream)
          outStream.on('finish', resolveStream)
        })
        gzip.pipe(outStream)

        try {
          await writeStreamChunk(gzip, `{"manifest":${JSON.stringify(manifest)},"databaseBase64":"`)

          // Write DB in 3MB-multiple chunks so concatenated Base64 has zero intermediate '=' padding
          const B64_CHUNK_BYTES = 3 * 1024 * 1024
          for (let off = 0; off < dbBuffer.length; off += B64_CHUNK_BYTES) {
            const slice = dbBuffer.subarray(off, Math.min(off + B64_CHUNK_BYTES, dbBuffer.length))
            await writeStreamChunk(gzip, slice.toString('base64'))
          }
          dbBuffer = null

          await writeStreamChunk(gzip, '","attachments":[')
          for (let idx = 0; idx < attachmentMetas.length; idx++) {
            const meta = attachmentMetas[idx]
            let attBuf: Buffer | null
            try {
              attBuf = readFileSync(meta.fullPath)
            } catch (readErr) {
              throw new BackupOperationError(
                'EXPORT_IO_ERROR',
                `Unable to read attachment file "${meta.relativePath}" during export.`,
                readErr instanceof Error ? readErr.message : undefined
              )
            }
            if (attBuf.length > MAX_SINGLE_ATTACHMENT_BYTES || attBuf.length !== meta.sizeBytes) {
              attBuf = null
              throw new BackupOperationError(
                'EXPORT_IO_ERROR',
                `Attachment "${meta.relativePath}" changed size or exceeded limit during export.`
              )
            }
            const sha256 = createHash('sha256').update(attBuf).digest('hex')
            const entryJson = JSON.stringify({
              relativePath: meta.relativePath,
              dataBase64: attBuf.toString('base64'),
              sha256,
              sizeBytes: attBuf.length
            })
            attBuf = null
            if (idx > 0) {
              await writeStreamChunk(gzip, ',')
            }
            await writeStreamChunk(gzip, entryJson)
          }

          await writeStreamChunk(gzip, ']}')
          gzip.end()
          await streamFinish

          // On Windows, FlushFileBuffers (fsyncSync) requires write access ('r+') on the handle
          const fd = openSync(tmpExportPath, 'r+')
          try {
            fsyncSync(fd)
          } finally {
            closeSync(fd)
          }
          retryWindowsFileOp(() => renameSync(tmpExportPath, saveResult.filePath!))
        } catch (exportErr) {
          try {
            gzip.destroy()
            outStream.destroy()
          } catch {
            // ignore
          }
          if (existsSync(tmpExportPath)) {
            try {
              rmSync(tmpExportPath, { force: true })
            } catch {
              // ignore
            }
          }
          throw exportErr
        }

        return {
          success: true,
          filePath: saveResult.filePath
        }
      } finally {
        if (openedTempHandle && db.open) {
          db.close()
        }
      }
    } catch (err: unknown) {
      const mapped = mapFsErrorToBackupError(err, 'backup export')
      return { success: false, errorCode: mapped.code, error: mapped.userMessage }
    } finally {
      activeBackupOperation = null
    }
  }

  /**
   * Restores data from a user-selected backup file inside a crash-safe, coordinated transaction.
   * Never mutates live database or attachments until staging, WAL checkpoint, pre-restore snapshot,
   * and SQLite validation succeed; rolls back both DB and attachments together on any failure.
   */
  public async importBackup(): Promise<BackupRestoreResult> {
    if (activeBackupOperation !== null) {
      return {
        success: false,
        checkpointsRestored: 0,
        activitiesRestored: 0,
        attachmentsRestored: 0,
        errorCode: 'OPERATION_IN_PROGRESS',
        error: `Another backup ${activeBackupOperation} operation is already in progress.`
      }
    }

    const win = this._getWindow()
    const openDialogOptions: Electron.OpenDialogOptions = {
      title: 'Select Backup File to Restore',
      properties: ['openFile'],
      filters: [{ name: 'RezPad / Legacy Backup (*.rcbackup)', extensions: ['rcbackup'] }]
    }
    const openResult = win
      ? await dialog.showOpenDialog(win, openDialogOptions)
      : await dialog.showOpenDialog(openDialogOptions)

    if (openResult.canceled || openResult.filePaths.length === 0) {
      return {
        success: false,
        checkpointsRestored: 0,
        activitiesRestored: 0,
        attachmentsRestored: 0,
        errorCode: 'CANCELLED',
        error: 'Import was cancelled by user.'
      }
    }

    const backupFilePath = openResult.filePaths[0]
    activeBackupOperation = 'import'

    const wasMonitoringActive = monitoringService.isMonitoringActive()
    let stoppedMonitoring = false
    let txDir: string | null = null
    let mutatingStarted = false

    const failResult = (
      code: string,
      error: string,
      opts?: { rolledBack?: boolean; partialRecovery?: boolean; restoreMonitoring?: boolean }
    ): BackupRestoreResult => {
      if (opts?.restoreMonitoring && stoppedMonitoring && wasMonitoringActive && !monitoringService.isMonitoringActive()) {
        monitoringService.startMonitoring()
      }
      return {
        success: false,
        checkpointsRestored: 0,
        activitiesRestored: 0,
        attachmentsRestored: 0,
        errorCode: code,
        error,
        rolledBack: opts?.rolledBack,
        partialRecovery: opts?.partialRecovery
      }
    }

    try {
      // Phase 1: Bounded streaming decompression & isolated JSON parse (prevents bombs & string overflow)
      const payload = await parseArchivePayloadWithinLimits(
        backupFilePath,
        this.maxCompressedBytes,
        this.maxUncompressedBytes
      )

      // Phase 2: Manifest & schema validation (preserving RezPad, Reflow, ResumeCue compatibility)
      if (
        !payload ||
        typeof payload !== 'object' ||
        !payload.manifest ||
        typeof payload.manifest !== 'object' ||
        (payload.manifest.appName !== 'RezPad' &&
          payload.manifest.appName !== 'Reflow' &&
          payload.manifest.appName !== 'ResumeCue')
      ) {
        return failResult(
          'INVALID_MANIFEST',
          'Invalid backup file: not a recognized RezPad, Reflow, or ResumeCue archive.'
        )
      }

      const { schemaVersion } = payload.manifest
      if (
        typeof schemaVersion !== 'number' ||
        !Number.isInteger(schemaVersion) ||
        schemaVersion < 1 ||
        schemaVersion > 5
      ) {
        return failResult(
          'UNSUPPORTED_SCHEMA',
          `Unsupported database schema version in backup (${String(schemaVersion)}).`
        )
      }

      if (!payload.manifest.exportedAt || typeof payload.manifest.exportedAt !== 'string') {
        return failResult('INVALID_MANIFEST', 'Invalid backup manifest: missing export timestamp.')
      }

      if (
        typeof payload.manifest.checkpointsCount !== 'number' ||
        payload.manifest.checkpointsCount < 0 ||
        typeof payload.manifest.activitiesCount !== 'number' ||
        payload.manifest.activitiesCount < 0 ||
        typeof payload.manifest.attachmentsCount !== 'number' ||
        payload.manifest.attachmentsCount < 0
      ) {
        return failResult('INVALID_MANIFEST', 'Invalid backup manifest: negative or malformed item counts.')
      }

      if (!payload.databaseBase64 || typeof payload.databaseBase64 !== 'string') {
        return failResult('INVALID_MANIFEST', 'Invalid backup archive: missing database payload.')
      }

      if (payload.attachments !== undefined && !Array.isArray(payload.attachments)) {
        return failResult('INVALID_MANIFEST', 'Invalid backup archive: malformed attachments list.')
      }
      const attachments = payload.attachments || []
      if (attachments.length > MAX_ATTACHMENT_COUNT) {
        return failResult(
          'INVALID_ATTACHMENT_COUNT',
          `Archive contains too many attachments (${attachments.length}). Limit is ${MAX_ATTACHMENT_COUNT}.`
        )
      }

      const isModernRezPadV5 = payload.manifest.appName === 'RezPad' && schemaVersion >= 5
      if (isModernRezPadV5 && !payload.manifest.dbSha256) {
        return failResult('INVALID_MANIFEST', 'Invalid RezPad backup manifest: missing database checksum.')
      }

      // Phase 3: Decode DB payload and verify SHA-256 + SQLite header before prompting or stopping monitoring
      let restoredDbBuffer: Buffer | null = Buffer.from(payload.databaseBase64, 'base64')
      // Release Base64 string reference promptly after binary decode
      payload.databaseBase64 = ''
      if (
        restoredDbBuffer.length < 100 ||
        restoredDbBuffer.subarray(0, 15).toString('ascii') !== 'SQLite format 3'
      ) {
        return failResult('INVALID_SQLITE', 'Backup database payload is not a valid SQLite database.')
      }

      if (payload.manifest.dbSha256) {
        if (typeof payload.manifest.dbSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(payload.manifest.dbSha256)) {
          return failResult('DB_CHECKSUM_MISMATCH', 'Invalid database checksum format in backup manifest.')
        }
        const actualDbHash = createHash('sha256').update(restoredDbBuffer).digest('hex')
        if (actualDbHash !== payload.manifest.dbSha256.toLowerCase()) {
          return failResult('DB_CHECKSUM_MISMATCH', 'Database checksum mismatch: backup file may be corrupted.')
        }
      }

      // Phase 4: Prompt user confirmation BEFORE mutating anything
      let confirm = 1
      if (dialog && typeof dialog.showMessageBoxSync === 'function') {
        const confirmOptions: Electron.MessageBoxSyncOptions = {
          type: 'warning',
          buttons: ['Cancel', 'Confirm & Restore'],
          defaultId: 0,
          cancelId: 0,
          title: 'Confirm Data Restore',
          message: 'Restoring will replace existing checkpoints, attachments, and activity history.',
          detail: `Backup created on: ${payload.manifest.exportedAt}\nCheckpoints: ${payload.manifest.checkpointsCount}\nActivities: ${payload.manifest.activitiesCount}\nAttachments: ${payload.manifest.attachmentsCount}\n\nYour current data will be preserved automatically in a recovery snapshot if restore fails. Proceed?`
        }
        confirm = win
          ? dialog.showMessageBoxSync(win, confirmOptions)
          : dialog.showMessageBoxSync(confirmOptions)
      }

      if (confirm !== 1) {
        return failResult('CANCELLED', 'Restore cancelled by user.')
      }

      // Halt monitoring to prevent background writes during staging and swap
      monitoringService.stopMonitoring()
      stoppedMonitoring = true

      const { dbPath, userDataDir, attachmentsDir } = this.resolveStoragePaths()
      const txId = randomUUID()
      txDir = join(getRestoreTxRoot(userDataDir), txId)
      const journalPath = getRestoreJournalPath(userDataDir)
      const stagedDbPath = join(txDir, 'staged.db')
      const stagedAttDir = join(txDir, 'staged_attachments')
      const origDbBackupPath = join(txDir, 'orig.db')
      const origAttBackupPath = join(txDir, 'orig_attachments')

      this._io.onRestoreStage?.('before_staging')

      if (existsSync(txDir)) {
        rmSync(txDir, { recursive: true, force: true })
      }
      mkdirSync(stagedAttDir, { recursive: true })
      // Ensure standard subdirectories exist cleanly even when archive has 0 attachments
      mkdirSync(join(stagedAttDir, 'audio'), { recursive: true })
      mkdirSync(join(stagedAttDir, 'screenshots'), { recursive: true })

      // Verify existing attachments root itself is not a symlink/junction before any swap
      if (existsSync(attachmentsDir)) {
        const attRootStat = lstatSync(attachmentsDir)
        if (attRootStat.isSymbolicLink()) {
          throw new BackupOperationError(
            'INVALID_ATTACHMENT_PATH',
            'Existing attachments directory is a symbolic link and cannot be swapped safely.'
          )
        }
      }

      // Stage candidate SQLite DB early and release its in-memory Buffer before decoding attachments
      writeFileSyncDurable(stagedDbPath, restoredDbBuffer)
      restoredDbBuffer = null

      // Phase 5: Strict attachment staging & validation (NO silent skips!)
      const stagedAttachments = new Map<string, { path: string; sha256: string; sizeBytes: number }>()
      const seenLowerPaths = new Set<string>()
      let totalAttachmentsBytes = 0

      for (const att of attachments) {
        if (!att || typeof att !== 'object') {
          throw new BackupOperationError('INVALID_ATTACHMENT_METADATA', 'Archive contains malformed attachment metadata.')
        }

        const targetStagedPath = validateArchiveRelativePath(att.relativePath, stagedAttDir)
        const canonicalRel = att.relativePath
        const canonicalRelLower = canonicalRel.toLowerCase()

        if (stagedAttachments.has(canonicalRel) || seenLowerPaths.has(canonicalRelLower)) {
          throw new BackupOperationError(
            'DUPLICATE_ATTACHMENT_PATH',
            `Backup archive contains duplicate attachment path "${canonicalRel}".`
          )
        }
        seenLowerPaths.add(canonicalRelLower)

        if (typeof att.dataBase64 !== 'string' || att.dataBase64.length === 0) {
          throw new BackupOperationError(
            'ATTACHMENT_MISSING_DATA',
            `Backup archive attachment "${canonicalRel}" is missing binary data.`
          )
        }

        const cleanB64 = att.dataBase64.replace(/\s+/g, '')
        if (cleanB64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleanB64)) {
          throw new BackupOperationError(
            'ATTACHMENT_CORRUPT_DATA',
            `Backup archive attachment "${canonicalRel}" contains invalid base64 data.`
          )
        }

        let attBuffer: Buffer | null = Buffer.from(cleanB64, 'base64')
        // Drop Base64 string immediately so large attachments aren't held twice during staging loop
        att.dataBase64 = ''
        if (attBuffer.length === 0) {
          throw new BackupOperationError(
            'ATTACHMENT_SIZE_INVALID',
            `Backup archive attachment "${canonicalRel}" is empty (0 bytes).`
          )
        }
        if (attBuffer.length > MAX_SINGLE_ATTACHMENT_BYTES) {
          throw new BackupOperationError(
            'ATTACHMENT_SIZE_INVALID',
            `Attachment "${canonicalRel}" exceeds single-file limit of ${Math.round(MAX_SINGLE_ATTACHMENT_BYTES / (1024 * 1024))}MB.`
          )
        }
        if (att.sizeBytes !== undefined) {
          if (typeof att.sizeBytes !== 'number' || att.sizeBytes !== attBuffer.length) {
            throw new BackupOperationError(
              'ATTACHMENT_SIZE_INVALID',
              `Attachment "${canonicalRel}" size does not match archive metadata.`
            )
          }
        }

        totalAttachmentsBytes += attBuffer.length
        if (totalAttachmentsBytes > this.maxTotalAttachmentsBytes) {
          throw new BackupOperationError(
            'ATTACHMENT_TOTAL_SIZE_EXCEEDED',
            `Total archive attachment size exceeds limit of ${Math.round(this.maxTotalAttachmentsBytes / (1024 * 1024))}MB.`
          )
        }

        const actualAttHash = createHash('sha256').update(attBuffer).digest('hex')
        if (isModernRezPadV5 && !att.sha256) {
          throw new BackupOperationError(
            'ATTACHMENT_HASH_MISMATCH',
            `Attachment "${canonicalRel}" is missing required SHA-256 verification checksum.`
          )
        }
        if (att.sha256 !== undefined) {
          if (typeof att.sha256 !== 'string' || actualAttHash !== att.sha256.toLowerCase()) {
            throw new BackupOperationError(
              'ATTACHMENT_HASH_MISMATCH',
              `Attachment "${canonicalRel}" failed SHA-256 integrity check (corrupted or tampered).`
            )
          }
        }

        mkdirSync(dirname(targetStagedPath), { recursive: true })
        assertNoSymlinkEscape(targetStagedPath, stagedAttDir)
        writeFileSyncDurable(targetStagedPath, attBuffer)

        stagedAttachments.set(canonicalRel, {
          path: targetStagedPath,
          sha256: actualAttHash,
          sizeBytes: attBuffer.length
        })
        attBuffer = null
      }

      // Release decoded payload attachment metadata wrappers promptly before Phase 6/7 DB validation and swap
      attachments.length = 0
      if (Array.isArray(payload.attachments)) {
        payload.attachments.length = 0
      }

      // Phase 6: Validate candidate SQLite DB BEFORE touching live DB or attachments

      let verifiedCheckpointsCount = 0
      let verifiedActivitiesCount = 0
      let verifiedAttachmentsCount = 0
      let stagedDb: Database.Database | null = null
      try {
        try {
          stagedDb = new Database(stagedDbPath, { fileMustExist: true })
          stagedDb.pragma('busy_timeout = 5000')
          stagedDb.pragma('foreign_keys = ON')

          const integrity = stagedDb.pragma('integrity_check') as Array<{ integrity_check: string }>
          if (integrity.length === 0 || integrity[0].integrity_check !== 'ok') {
            throw new BackupOperationError(
              'DB_INTEGRITY_FAILED',
              'Backup database failed SQLite PRAGMA integrity_check.'
            )
          }
        } catch (err: unknown) {
          if (err instanceof BackupOperationError) throw err
          throw new BackupOperationError(
            'DB_INTEGRITY_FAILED',
            'Backup database is corrupted or failed SQLite integrity verification.'
          )
        }

        const fkCheck = stagedDb.pragma('foreign_key_check') as Array<unknown>
        if (fkCheck.length > 0) {
          throw new BackupOperationError(
            'FOREIGN_KEY_VIOLATION',
            `Backup database has ${fkCheck.length} foreign key integrity violation(s).`
          )
        }

        const stagedVersion = stagedDb.pragma('user_version', { simple: true }) as number
        if (typeof stagedVersion !== 'number' || stagedVersion < 1 || stagedVersion > 5) {
          throw new BackupOperationError(
            'UNSUPPORTED_SCHEMA',
            `Backup SQLite schema version (${stagedVersion}) is unsupported.`
          )
        }

        if (stagedVersion < 5) {
          runMigrations(stagedDb, stagedDbPath)
        }

        const tableNames = new Set(
          (
            stagedDb
              .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
              .all() as Array<{ name: string }>
          ).map((r) => r.name)
        )
        for (const reqTable of REQUIRED_TABLES) {
          if (!tableNames.has(reqTable)) {
            throw new BackupOperationError(
              'INVALID_SQLITE',
              `Backup database is missing required table "${reqTable}".`
            )
          }
        }

        // Cross-verify every DB attachment reference exists in staged archive with matching size
        const dbAttachmentRows = stagedDb
          .prepare('SELECT id, relative_path, file_size_bytes FROM attachments')
          .all() as Array<{ id: string; relative_path: string; file_size_bytes: number }>
        for (const row of dbAttachmentRows) {
          const normalizedRowPath = (row.relative_path || '').replace(/\\/g, '/')
          const stagedMeta = stagedAttachments.get(normalizedRowPath)
          if (!stagedMeta) {
            throw new BackupOperationError(
              'MISSING_REQUIRED_ATTACHMENT',
              `Backup database references missing attachment "${row.relative_path}".`
            )
          }
          if (stagedMeta.sizeBytes <= 0 || stagedMeta.sizeBytes !== row.file_size_bytes) {
            throw new BackupOperationError(
              'ATTACHMENT_SIZE_INVALID',
              `Restored attachment "${row.relative_path}" size does not match database metadata.`
            )
          }
        }

        verifiedCheckpointsCount = (
          stagedDb.prepare('SELECT COUNT(*) AS c FROM checkpoints').get() as { c: number }
        ).c
        verifiedActivitiesCount = (
          stagedDb.prepare('SELECT COUNT(*) AS c FROM activity_sessions').get() as { c: number }
        ).c
        verifiedAttachmentsCount = dbAttachmentRows.length

        const stagedWal = stagedDb.pragma('wal_checkpoint(TRUNCATE)') as WalCheckpointRow[]
        if (!Array.isArray(stagedWal) || stagedWal.length === 0 || stagedWal[0].busy !== 0) {
          throw new BackupOperationError('WAL_CHECKPOINT_FAILED', 'Staged database WAL checkpoint failed.')
        }
      } finally {
        if (stagedDb && stagedDb.open) {
          try {
            stagedDb.close()
          } catch {
            // ignore
          }
        }
      }
      removeWalSidecars(stagedDbPath)

      // Phase 7: Checkpoint live DB WAL, close handle cleanly, and verify consistent pre-restore snapshot
      let liveDb: Database.Database
      if (this._customDbPath) {
        liveDb =
          this._customDb && this._customDb.open ? this._customDb : new Database(dbPath)
      } else {
        liveDb = getDatabaseManager().getDatabase()
      }
      const liveWal = (
        this._io.walCheckpoint
          ? this._io.walCheckpoint(liveDb)
          : (liveDb.pragma('wal_checkpoint(TRUNCATE)') as WalCheckpointRow[])
      )
      if (!Array.isArray(liveWal) || liveWal.length === 0 || liveWal[0].busy !== 0) {
        if (this._customDbPath && liveDb !== this._customDb && liveDb.open) {
          liveDb.close()
        }
        throw new BackupOperationError(
          'WAL_CHECKPOINT_FAILED',
          'Cannot start restore because the active database has an active transaction or busy reader.'
        )
      }

      if (!this._customDbPath) {
        getDatabaseManager().close()
      } else if (liveDb.open) {
        liveDb.close()
      }

      // Verify WAL has zero uncheckpointed frames remaining before snapshotting live DB
      const walPath = `${dbPath}-wal`
      if (existsSync(walPath) && statSync(walPath).size > 0) {
        if (!this._customDbPath) {
          getDatabaseManager().initialize()
        }
        throw new BackupOperationError(
          'WAL_CHECKPOINT_FAILED',
          'SQLite WAL still contains uncheckpointed frames after close; aborting restore safely.'
        )
      }

      const copyFn = this._io.copyFileSync || copyFileSync
      const renameFn = this._io.renameSync || renameSync

      if (existsSync(dbPath)) {
        retryWindowsFileOp(() => copyFn(dbPath, origDbBackupPath))
        const liveSha = hashFileSha256Sync(dbPath)
        const snapSha = hashFileSha256Sync(origDbBackupPath)
        if (liveSha !== snapSha) {
          throw new BackupOperationError(
            'SNAPSHOT_VERIFICATION_FAILED',
            'Pre-restore database snapshot checksum mismatch; aborting without changes.'
          )
        }
        const snapVerify = verifySqliteIntegrity(origDbBackupPath)
        if (!snapVerify.ok) {
          throw new BackupOperationError(
            'SNAPSHOT_VERIFICATION_FAILED',
            `Current database snapshot failed integrity check (${snapVerify.error}); aborting.`
          )
        }
      }

      // Phase 8: Write durable transaction journal BEFORE any destructive swap
      const hadAttachmentsDir = existsSync(attachmentsDir)
      const journal: RestoreJournal = {
        txId,
        stage: 'prepared',
        startedAt: new Date().toISOString(),
        userDataDir,
        dbPath,
        txDir,
        origDbBackupPath,
        stagedDbPath,
        attachmentsDir,
        origAttBackupPath,
        stagedAttDir,
        hadAttachmentsDir
      }

      writeRestoreJournalDurable(journalPath, journal)
      this._io.onRestoreStage?.('prepared')
      mutatingStarted = true

      try {
        // Step 8a: Snapshot live attachments atomically via NTFS directory rename on same volume
        if (hadAttachmentsDir) {
          retryWindowsFileOp(() => renameFn(attachmentsDir, origAttBackupPath))
          journal.stage = 'orig_att_moved'
          writeRestoreJournalDurable(journalPath, journal)
          this._io.onRestoreStage?.('orig_att_moved')
        }

        // Step 8b: Swap validated staged DB into live dbPath
        removeWalSidecars(dbPath)
        retryWindowsFileOp(() => renameFn(stagedDbPath, dbPath))
        journal.stage = 'db_swapped'
        writeRestoreJournalDurable(journalPath, journal)
        this._io.onRestoreStage?.('db_swapped')

        // Step 8c: Swap validated staged attachments tree into live attachmentsDir
        retryWindowsFileOp(() => renameFn(stagedAttDir, attachmentsDir))
        journal.stage = 'att_swapped'
        writeRestoreJournalDurable(journalPath, journal)
        this._io.onRestoreStage?.('att_swapped')

        // Step 8d: Post-swap verification of BOTH live DB and live attachments
        const postDbCheck = verifySqliteIntegrity(dbPath)
        if (!postDbCheck.ok) {
          throw new BackupOperationError(
            'POST_SWAP_INTEGRITY_FAILED',
            `Restored database failed final integrity check: ${postDbCheck.error}`
          )
        }

        const postDb = new Database(dbPath, { readonly: true, fileMustExist: true })
        try {
          const fkAfter = postDb.pragma('foreign_key_check') as Array<unknown>
          if (fkAfter.length > 0) {
            throw new BackupOperationError(
              'FOREIGN_KEY_VIOLATION',
              'Restored database failed post-swap foreign key verification.'
            )
          }
          const rowsAfter = postDb
            .prepare('SELECT relative_path FROM attachments')
            .all() as Array<{ relative_path: string }>
          for (const r of rowsAfter) {
            const p = validateArchiveRelativePath(r.relative_path.replace(/\\/g, '/'), attachmentsDir)
            if (!existsSync(p)) {
              throw new BackupOperationError(
                'MISSING_REQUIRED_ATTACHMENT',
                `Restored attachment "${r.relative_path}" missing after filesystem swap.`
              )
            }
          }
        } finally {
          if (postDb.open) postDb.close()
        }

        for (const [relPath, meta] of stagedAttachments.entries()) {
          const destFile = validateArchiveRelativePath(relPath, attachmentsDir)
          if (!existsSync(destFile)) {
            throw new BackupOperationError(
              'MISSING_REQUIRED_ATTACHMENT',
              `Restored attachment "${relPath}" missing after swap.`
            )
          }
          const liveAttHash = createHash('sha256').update(readFileSync(destFile)).digest('hex')
          if (liveAttHash !== meta.sha256) {
            throw new BackupOperationError(
              'ATTACHMENT_HASH_MISMATCH',
              `Restored attachment "${relPath}" checksum mismatch after swap.`
            )
          }
        }

        // Phase 9: Commit durable journal BEFORE post-commit cleanup so post-commit failures never roll back
        journal.stage = 'committed'
        writeRestoreJournalDurable(journalPath, journal)
      } catch (swapErr: unknown) {
        const mapped = mapFsErrorToBackupError(swapErr, 'restore swap')
        this._io.onRestoreStage?.('during_rollback')
        const rb = executeJournalRollback(journal)
        if (!rb.ok) {
          // Leave txDir and journalPath intact so startup recovery / user support never loses rollback snapshots
          return failResult(
            'ROLLBACK_FAILED',
            `Restore failed (${mapped.userMessage}) and rollback encountered an error (${rb.error}). Recovery artifacts were preserved safely.`,
            { rolledBack: false, partialRecovery: true, restoreMonitoring: false }
          )
        }

        try {
          rmSync(txDir, { recursive: true, force: true })
          if (existsSync(journalPath)) unlinkSync(journalPath)
        } catch {
          // non-fatal once rollback verified
        }

        if (!this._customDbPath) {
          try {
            getDatabaseManager().initialize()
          } catch {
            // ignore
          }
        }

        return failResult(
          mapped.code,
          `${mapped.userMessage} Previous database and attachments were restored intact.`,
          { rolledBack: true, restoreMonitoring: true }
        )
      }

      // Post-commit finalization: restore is durably committed; cleanup or hook failures here never roll back
      try {
        this._io.onRestoreStage?.('committed')
      } catch (postErr) {
        console.warn('Non-fatal post-commit hook error:', postErr)
      }

      if (existsSync(origDbBackupPath)) {
        try {
          retryWindowsFileOp(() => copyFn(origDbBackupPath, `${dbPath}.pre-restore-bak`))
        } catch {
          // Preserve non-fatal warning if secondary convenience copy fails after commit
        }
      }
      try {
        this._io.onRestoreStage?.('during_finalization')
        rmSync(txDir, { recursive: true, force: true })
        this._io.onRestoreStage?.('during_journal_cleanup')
        if (existsSync(journalPath)) {
          unlinkSync(journalPath)
        }
      } catch (cleanupErr) {
        // startup recoverInterruptedRestore() will finish cleanup of any committed journal/staging artifacts cleanly
        console.warn('Non-fatal post-commit cleanup error:', cleanupErr)
      }

      // Re-initialize DatabaseManager & reload user preferences
      if (!this._customDbPath) {
        const restoredDb = getDatabaseManager().initialize()
        try {
          const prefsRepo = new PreferencesRepository(restoredDb)
          const thresholdMs = prefsRepo.getPreference<number>('inactivityThresholdMs', 300000)
          inactivityService.setThresholdSeconds(thresholdMs / 1000)
        } catch (prefsErr) {
          console.warn('Failed to reload inactivity threshold after restore:', prefsErr)
        }
      } else {
        const restoredDb = new Database(dbPath)
        runMigrations(restoredDb, dbPath)
        restoredDb.close()
      }

      const reportedAttachments =
        verifiedAttachmentsCount > 0 ? verifiedAttachmentsCount : stagedAttachments.size

      return {
        success: true,
        checkpointsRestored: verifiedCheckpointsCount,
        activitiesRestored: verifiedActivitiesCount,
        attachmentsRestored: reportedAttachments
      }
    } catch (err: unknown) {
      const mapped = mapFsErrorToBackupError(err, 'backup validation')
      if (!mutatingStarted && txDir && existsSync(txDir)) {
        try {
          rmSync(txDir, { recursive: true, force: true })
        } catch {
          // ignore cleanup failure on untouched pre-swap staging
        }
      }
      // If DB had been closed cleanly prior to journal write (e.g. snapshot check failed), re-open singleton cleanly
      if (!this._customDbPath) {
        try {
          getDatabaseManager().initialize()
        } catch {
          // ignore
        }
      }
      return failResult(mapped.code, mapped.userMessage, {
        rolledBack: false,
        restoreMonitoring: true
      })
    } finally {
      activeBackupOperation = null
    }
  }

  private collectAttachmentMetadataRecursively(
    baseDir: string,
    currentSubdir: string,
    outList: Array<{ relativePath: string; fullPath: string; sizeBytes: number }>
  ): void {
    const dirPath = currentSubdir ? join(baseDir, currentSubdir) : baseDir
    const entries = readdirSync(dirPath, { withFileTypes: true })

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue // Skip hidden / staging

      const relPath = currentSubdir ? `${currentSubdir}/${entry.name}` : entry.name
      const fullPath = join(baseDir, relPath)

      if (entry.isDirectory()) {
        this.collectAttachmentMetadataRecursively(baseDir, relPath, outList)
      } else if (entry.isFile()) {
        try {
          const st = statSync(fullPath)
          outList.push({
            relativePath: relPath.replace(/\\/g, '/'),
            fullPath,
            sizeBytes: st.size
          })
        } catch (err) {
          throw new BackupOperationError(
            'EXPORT_IO_ERROR',
            `Unable to inspect attachment file "${relPath.replace(/\\/g, '/')}" during export.`,
            err instanceof Error ? err.message : undefined
          )
        }
      }
    }
  }
}
