import { dialog, BrowserWindow, app } from 'electron'
import { join, resolve, relative, isAbsolute, normalize } from 'path'
import {
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
  mkdirSync,
  copyFileSync,
  unlinkSync,
  rmSync
} from 'fs'
import { gzipSync, gunzipSync } from 'zlib'
import { createHash } from 'crypto'
import Database from 'better-sqlite3'
import { BackupExportResult, BackupRestoreResult } from '../../shared/types'
import { getDatabaseManager } from '../database/db'
import { runMigrations } from '../database/migrations'
import { PreferencesRepository } from '../database/preferencesRepository'
import { monitoringService } from './monitoringService'
import { inactivityService } from './inactivityService'

export const MAX_BACKUP_COMPRESSED_BYTES = 500 * 1024 * 1024 // 500 MB
export const MAX_BACKUP_UNCOMPRESSED_BYTES = 1024 * 1024 * 1024 // 1 GB
export const MAX_ATTACHMENT_COUNT = 25000
export const MAX_SINGLE_ATTACHMENT_BYTES = 50 * 1024 * 1024 // 50 MB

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

/**
 * Validates that an archive relative path does not escape the destination folder.
 */
export function validateArchiveRelativePath(relPath: string, baseDir: string): string {
  if (!relPath || typeof relPath !== 'string') {
    throw new Error('Invalid archive attachment path: must be a non-empty string')
  }

  if (relPath.includes('\0')) {
    throw new Error('Path traversal attack detected: null byte in archive path')
  }

  const normalized = normalize(relPath).replace(/\\/g, '/')
  if (isAbsolute(normalized) || normalized.startsWith('/')) {
    throw new Error(`Path traversal attack detected: absolute path "${relPath}" not permitted`)
  }

  // Reject suspicious characters or path components
  if (!/^[a-zA-Z0-9_\-./]+$/.test(normalized)) {
    throw new Error(`Path traversal attack detected: invalid characters in archive path "${relPath}"`)
  }

  const baseNormalized = resolve(baseDir)
  const resolved = resolve(baseNormalized, normalized)

  const rel = relative(baseNormalized, resolved)
  if (rel.startsWith('..') || isAbsolute(rel) || rel === '') {
    throw new Error(`Path traversal attack detected: archive path "${relPath}" escapes target directory`)
  }

  return resolved
}

export class BackupService {
  private _getWindow: () => BrowserWindow | null
  private _customDb: Database.Database | null = null
  private _customDbPath: string | null = null
  public maxCompressedBytes: number = MAX_BACKUP_COMPRESSED_BYTES

  constructor(
    getWindowOrDb?: (() => BrowserWindow | null) | Database.Database,
    customDbPath?: string,
    getWindow?: () => BrowserWindow | null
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
  }

  /**
   * Exports a complete backup of the database and media attachments.
   * Produces consistent SQLite snapshot with SHA-256 verification checksums.
   */
  public async exportBackup(): Promise<BackupExportResult> {
    const win = this._getWindow()
    const defaultFilename = `rezpad-backup-${new Date().toISOString().slice(0, 10)}.rcbackup`

    const saveDialogOptions = {
      title: 'Export RezPad Data Backup',
      defaultPath: defaultFilename,
      filters: [
        { name: 'RezPad Backup (*.rcbackup)', extensions: ['rcbackup'] }
      ]
    }
    const saveResult = win
      ? await dialog.showSaveDialog(win, saveDialogOptions)
      : await dialog.showSaveDialog(saveDialogOptions)

    if (saveResult.canceled || !saveResult.filePath) {
      return { success: false, error: 'Export was cancelled by user.' }
    }

    try {
      const db = this._customDb || getDatabaseManager().getDatabase()

      // Flush SQLite WAL to ensure main database file is up-to-date and consistent
      db.pragma('wal_checkpoint(TRUNCATE)')

      const dbPath = this._customDbPath || getDatabaseManager().dbPath
      if (!existsSync(dbPath)) {
        return { success: false, error: 'Database file not found.' }
      }

      const dbBuffer = readFileSync(dbPath)
      const dbSha256 = createHash('sha256').update(dbBuffer).digest('hex')
      const dbBase64 = dbBuffer.toString('base64')

      // Count records for manifest
      const cpCount = (db.prepare('SELECT COUNT(*) AS c FROM checkpoints').get() as { c: number }).c
      const actCount = (db.prepare('SELECT COUNT(*) AS c FROM activity_sessions').get() as { c: number }).c
      const attCount = (db.prepare('SELECT COUNT(*) AS c FROM attachments').get() as { c: number }).c

      // Collect attachments with individual SHA-256 checksums
      let userDataDir: string
      if (app && typeof app.getPath === 'function') {
        userDataDir = app.getPath('userData')
      } else {
        userDataDir = join(dbPath, '..')
      }

      const attachmentsDir = join(userDataDir, 'attachments')
      const attachmentsList: BackupAttachmentEntry[] = []

      if (existsSync(attachmentsDir)) {
        this.collectAttachmentsRecursively(attachmentsDir, '', attachmentsList)
      }

      let totalUncompressedBytes = dbBuffer.length
      for (const att of attachmentsList) {
        totalUncompressedBytes += att.sizeBytes || 0
      }

      const payload: BackupPayload = {
        manifest: {
          appName: 'RezPad',
          appVersion: (app && typeof app.getVersion === 'function' ? app.getVersion() : '1.0.0'),
          schemaVersion: 5,
          exportedAt: new Date().toISOString(),
          dbSha256,
          checkpointsCount: cpCount,
          activitiesCount: actCount,
          attachmentsCount: attCount,
          totalUncompressedBytes
        },
        databaseBase64: dbBase64,
        attachments: attachmentsList
      }

      const serialized = JSON.stringify(payload)
      const compressed = gzipSync(Buffer.from(serialized, 'utf-8'))

      writeFileSync(saveResult.filePath, compressed)

      return {
        success: true,
        filePath: saveResult.filePath
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unknown backup error'
      return { success: false, error: msg }
    }
  }

  /**
   * Restores data from a user-selected backup file.
   * Strict Safety Sequence:
   * 1. Stops monitoring to avoid race conditions.
   * 2. Decompresses with memory limit protections.
   * 3. Validates manifest, schema version, and structure.
   * 4. Validates relative paths and verifies SHA-256 hashes.
   * 5. Stages restored attachments into a temporary sandbox.
   * 6. Preserves pre-restore database backup.
   * 7. Atomically swaps database and attachments.
   * 8. Performs SQLite integrity check, rolling back completely on failure.
   */
  public async importBackup(): Promise<BackupRestoreResult> {
    const win = this._getWindow()

    const openDialogOptions: Electron.OpenDialogOptions = {
      title: 'Select Backup File to Restore',
      properties: ['openFile'],
      filters: [
        { name: 'RezPad / Legacy Backup (*.rcbackup)', extensions: ['rcbackup'] }
      ]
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
        error: 'Import was cancelled by user.'
      }
    }

    const backupFilePath = openResult.filePaths[0]

    // 1. Enforce compressed file size limit
    try {
      const compressedBuffer = readFileSync(backupFilePath)
      if (compressedBuffer.length > this.maxCompressedBytes) {
        return {
          success: false,
          checkpointsRestored: 0,
          activitiesRestored: 0,
          attachmentsRestored: 0,
          error: `Backup archive exceeds maximum allowable file size of ${Math.round(this.maxCompressedBytes / (1024 * 1024))}MB.`
        }
      }

      // 2. Decompress safely with uncompressed size limit
      const decompressedBuffer = gunzipSync(compressedBuffer)
      if (decompressedBuffer.length > MAX_BACKUP_UNCOMPRESSED_BYTES) {
        return {
          success: false,
          checkpointsRestored: 0,
          activitiesRestored: 0,
          attachmentsRestored: 0,
          error: `Backup archive uncompressed payload exceeds limit of ${Math.round(MAX_BACKUP_UNCOMPRESSED_BYTES / (1024 * 1024))}MB.`
        }
      }

      const decompressed = decompressedBuffer.toString('utf-8')
      const payload = JSON.parse(decompressed) as BackupPayload

      // 3. Validate manifest: accept 'RezPad' and legacy 'Reflow' / 'ResumeCue'
      if (
        !payload.manifest ||
        (payload.manifest.appName !== 'RezPad' &&
          payload.manifest.appName !== 'Reflow' &&
          payload.manifest.appName !== 'ResumeCue')
      ) {
        return {
          success: false,
          checkpointsRestored: 0,
          activitiesRestored: 0,
          attachmentsRestored: 0,
          error: 'Invalid backup file: not a recognized RezPad, Reflow, or ResumeCue archive.'
        }
      }

      if (typeof payload.manifest.schemaVersion !== 'number' || payload.manifest.schemaVersion > 5) {
        return {
          success: false,
          checkpointsRestored: 0,
          activitiesRestored: 0,
          attachmentsRestored: 0,
          error: `Unsupported database schema version in backup (${payload.manifest.schemaVersion}).`
        }
      }

      if (!payload.databaseBase64 || typeof payload.databaseBase64 !== 'string') {
        return {
          success: false,
          checkpointsRestored: 0,
          activitiesRestored: 0,
          attachmentsRestored: 0,
          error: 'Invalid backup archive: missing database payload.'
        }
      }

      const attachments = Array.isArray(payload.attachments) ? payload.attachments : []
      if (attachments.length > MAX_ATTACHMENT_COUNT) {
        return {
          success: false,
          checkpointsRestored: 0,
          activitiesRestored: 0,
          attachmentsRestored: 0,
          error: `Archive contains too many attachments (${attachments.length}). Limit is ${MAX_ATTACHMENT_COUNT}.`
        }
      }

      // 4. Prompt user confirmation
      let confirm = 1
      if (dialog && typeof dialog.showMessageBoxSync === 'function') {
        const confirmOptions: Electron.MessageBoxSyncOptions = {
          type: 'warning',
          buttons: ['Cancel', 'Confirm & Restore'],
          defaultId: 0,
          cancelId: 0,
          title: 'Confirm Data Restore',
          message: 'Restoring will replace existing checkpoints and activity history.',
          detail: `Backup created on: ${payload.manifest.exportedAt}\nCheckpoints: ${payload.manifest.checkpointsCount}\nActivities: ${payload.manifest.activitiesCount}\nAttachments: ${payload.manifest.attachmentsCount}\n\nDo you wish to proceed?`
        }
        confirm = win
          ? dialog.showMessageBoxSync(win, confirmOptions)
          : dialog.showMessageBoxSync(confirmOptions)
      }

      if (confirm !== 1) {
        return {
          success: false,
          checkpointsRestored: 0,
          activitiesRestored: 0,
          attachmentsRestored: 0,
          error: 'Restore cancelled by user.'
        }
      }

      // 5. PRIVACY & SAFETY: Halt monitoring before filesystem/database mutation
      monitoringService.stopMonitoring()

      // 6. Decode and verify database binary & checksum
      const restoredDbBuffer = Buffer.from(payload.databaseBase64, 'base64')
      if (payload.manifest.dbSha256) {
        const actualDbHash = createHash('sha256').update(restoredDbBuffer).digest('hex')
        if (actualDbHash !== payload.manifest.dbSha256) {
          return {
            success: false,
            checkpointsRestored: 0,
            activitiesRestored: 0,
            attachmentsRestored: 0,
            error: 'Database checksum mismatch: backup file may be corrupted.'
          }
        }
      }

      let userDataDir: string
      if (app && typeof app.getPath === 'function') {
        userDataDir = app.getPath('userData')
      } else {
        const fallbackDb = this._customDbPath || getDatabaseManager().dbPath
        userDataDir = join(fallbackDb, '..')
      }

      const attachmentsDir = join(userDataDir, 'attachments')
      const stagingDir = join(attachmentsDir, '.restore_staging')

      // Clean staging directory
      if (existsSync(stagingDir)) {
        rmSync(stagingDir, { recursive: true, force: true })
      }
      mkdirSync(stagingDir, { recursive: true })

      // 7. Validate all attachment paths, sizes, and checksums into staging
      try {
        for (const att of attachments) {
          if (!att.relativePath || typeof att.relativePath !== 'string') {
            continue
          }

          let targetStagedPath: string
          try {
            targetStagedPath = validateArchiveRelativePath(att.relativePath, stagingDir)
          } catch {
            // Malicious or invalid path traversal - safely skip this attachment
            console.warn(
              `[RezPad BackupService] Skipping attachment with unsafe path: ${att.relativePath}`
            )
            continue
          }

          const attBuffer = Buffer.from(att.dataBase64 || '', 'base64')

          if (attBuffer.length > MAX_SINGLE_ATTACHMENT_BYTES) {
            console.warn(
              `[RezPad BackupService] Skipping oversized attachment: ${att.relativePath}`
            )
            continue
          }

          if (att.sha256) {
            const actualAttHash = createHash('sha256').update(attBuffer).digest('hex')
            if (actualAttHash !== att.sha256) {
              console.warn(
                `[RezPad BackupService] Skipping attachment with hash mismatch: ${att.relativePath}`
              )
              continue
            }
          }

          mkdirSync(join(targetStagedPath, '..'), { recursive: true })
          writeFileSync(targetStagedPath, attBuffer)
        }
      } catch (validationErr: unknown) {
        rmSync(stagingDir, { recursive: true, force: true })
        const errMsg = validationErr instanceof Error ? validationErr.message : 'Attachment validation failed'
        return {
          success: false,
          checkpointsRestored: 0,
          activitiesRestored: 0,
          attachmentsRestored: 0,
          error: `Restore aborted: ${errMsg}`
        }
      }

      const dbPath = this._customDbPath || getDatabaseManager().dbPath
      let dbSwapped = false

      // 8. Pre-restore safety backup of current database
      if (existsSync(dbPath)) {
        copyFileSync(dbPath, `${dbPath}.pre-restore-bak`)
      }

      try {
        // Close open database connections
        if (!this._customDbPath) {
          getDatabaseManager().close()
        } else if (this._customDb) {
          try {
            this._customDb.close()
          } catch {
            // Ignore close error during restore swap
          }
        }

        // Clean existing WAL and SHM files
        try {
          if (existsSync(`${dbPath}-wal`)) unlinkSync(`${dbPath}-wal`)
          if (existsSync(`${dbPath}-shm`)) unlinkSync(`${dbPath}-shm`)
        } catch {
          // Best-effort WAL/SHM cleanup
        }

        // Overwrite database file
        writeFileSync(dbPath, restoredDbBuffer)
        dbSwapped = true

        // 9. Validate restored database integrity with PRAGMA integrity_check
        let integrityOk = false
        try {
          const verifyDb = new Database(dbPath)
          verifyDb.pragma('busy_timeout = 5000')
          const integrity = verifyDb.pragma('integrity_check') as Array<{ integrity_check: string }>
          if (integrity.length > 0 && integrity[0].integrity_check === 'ok') {
            integrityOk = true
          }
          verifyDb.close()
        } catch (verifyErr) {
          console.error('Integrity check thrown error:', verifyErr)
        }

        if (!integrityOk) {
          // Rollback database
          if (existsSync(`${dbPath}.pre-restore-bak`)) {
            copyFileSync(`${dbPath}.pre-restore-bak`, dbPath)
          }
          rmSync(stagingDir, { recursive: true, force: true })
          if (!this._customDbPath) {
            getDatabaseManager().initialize()
          }
          return {
            success: false,
            checkpointsRestored: 0,
            activitiesRestored: 0,
            attachmentsRestored: 0,
            error: 'Restored database failed SQLite integrity check. Rolled back to previous state.'
          }
        }

        // 10. Atomic replacement of attachments (remove stale pre-restore attachments not in staged backup)
        mkdirSync(attachmentsDir, { recursive: true })
        for (const sub of ['audio', 'screenshots'] as const) {
          const srcSub = join(stagingDir, sub)
          const dstSub = join(attachmentsDir, sub)
          mkdirSync(dstSub, { recursive: true })

          const stagedNames = new Set<string>(existsSync(srcSub) ? readdirSync(srcSub) : [])
          if (existsSync(dstSub)) {
            for (const existingFile of readdirSync(dstSub)) {
              if (!stagedNames.has(existingFile)) {
                try {
                  unlinkSync(join(dstSub, existingFile))
                } catch {
                  // Best-effort stale attachment cleanup
                }
              }
            }
          }

          if (existsSync(srcSub)) {
            for (const f of stagedNames) {
              const srcFile = join(srcSub, f)
              const dstFile = join(dstSub, f)
              copyFileSync(srcFile, dstFile)
            }
          }
        }

        // Clean staging
        rmSync(stagingDir, { recursive: true, force: true })

        // Note: We preserve ${dbPath}.pre-restore-bak on disk as a safety restore point
        // in case the user needs to revert an accidental restore.

        // Re-initialize database manager (or run migrations on custom DB path)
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
          try {
            const restoredDb = new Database(dbPath)
            runMigrations(restoredDb, dbPath)
            restoredDb.close()
          } catch (migrateErr) {
            console.warn('Failed to run post-restore migrations on custom database:', migrateErr)
          }
        }
      } catch (swapErr) {
        if (dbSwapped && existsSync(`${dbPath}.pre-restore-bak`)) {
          try {
            copyFileSync(`${dbPath}.pre-restore-bak`, dbPath)
          } catch {
            // Best-effort rollback
          }
        }
        if (existsSync(stagingDir)) {
          rmSync(stagingDir, { recursive: true, force: true })
        }
        if (!this._customDbPath) {
          try {
            getDatabaseManager().initialize()
          } catch {
            // Ignore re-init failure on error path
          }
        }
        throw swapErr
      }

      return {
        success: true,
        checkpointsRestored: payload.manifest.checkpointsCount || 0,
        activitiesRestored: payload.manifest.activitiesCount || 0,
        attachmentsRestored: payload.manifest.attachmentsCount || 0
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to import backup file'
      return {
        success: false,
        checkpointsRestored: 0,
        activitiesRestored: 0,
        attachmentsRestored: 0,
        error: msg
      }
    }
  }

  private collectAttachmentsRecursively(
    baseDir: string,
    currentSubdir: string,
    outList: BackupAttachmentEntry[]
  ): void {
    const dirPath = currentSubdir ? join(baseDir, currentSubdir) : baseDir
    const entries = readdirSync(dirPath, { withFileTypes: true })

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue // Skip hidden / staging

      const relPath = currentSubdir ? `${currentSubdir}/${entry.name}` : entry.name
      const fullPath = join(baseDir, relPath)

      if (entry.isDirectory()) {
        this.collectAttachmentsRecursively(baseDir, relPath, outList)
      } else if (entry.isFile()) {
        try {
          const buf = readFileSync(fullPath)
          const sha256 = createHash('sha256').update(buf).digest('hex')
          outList.push({
            relativePath: relPath.replace(/\\/g, '/'),
            dataBase64: buf.toString('base64'),
            sha256,
            sizeBytes: buf.length
          })
        } catch (err) {
          console.warn(`Could not read attachment file ${fullPath}:`, err)
        }
      }
    }
  }
}
