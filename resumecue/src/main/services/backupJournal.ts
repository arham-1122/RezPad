import { join, dirname } from 'path'
import {
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  copyFileSync,
  unlinkSync,
  mkdirSync,
  rmSync,
  openSync,
  fsyncSync,
  closeSync
} from 'fs'
import Database from 'better-sqlite3'

export type RestoreJournalStage =
  | 'prepared'
  | 'orig_att_moved'
  | 'db_swapped'
  | 'att_swapped'
  | 'committed'
  | 'rolling_back'

export interface RestoreJournal {
  txId: string
  stage: RestoreJournalStage
  startedAt: string
  userDataDir: string
  dbPath: string
  txDir: string
  origDbBackupPath: string
  stagedDbPath: string
  attachmentsDir: string
  origAttBackupPath: string
  stagedAttDir: string
  hadAttachmentsDir: boolean
}

export interface RecoveryStartupResult {
  action: 'none' | 'cleaned_prepared' | 'rolled_back' | 'finalized_committed'
  recovered: boolean
  txId?: string
  fatalError?: string
}

export function getRestoreJournalPath(userDataDir: string): string {
  return join(userDataDir, '.restore_journal.json')
}

export function getRestoreTxRoot(userDataDir: string): string {
  return join(userDataDir, '.restore_tx')
}

/**
 * Writes a file cleanly to disk with fsync before closing so metadata/content survive sudden power loss better on NTFS.
 */
export function writeFileSyncDurable(filePath: string, data: Buffer | string): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const fd = openSync(filePath, 'w')
  try {
    if (typeof data === 'string') {
      writeFileSync(fd, data, 'utf-8')
    } else {
      writeFileSync(fd, data)
    }
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/**
 * Atomically persists the restore transaction journal via write -> fsync -> renameSync.
 */
export function writeRestoreJournalDurable(journalPath: string, journal: RestoreJournal): void {
  const tmpPath = `${journalPath}.${journal.txId}.tmp`
  writeFileSyncDurable(tmpPath, JSON.stringify(journal, null, 2))
  renameSync(tmpPath, journalPath)
}

/**
 * Retries transient Windows file-lock errors (EBUSY/EPERM/EACCES from Defender or Explorer indexing) briefly.
 */
export function retryWindowsFileOp<T>(op: () => T, maxAttempts: number = 4, delayMs: number = 35): T {
  let lastErr: unknown
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return op()
    } catch (err: unknown) {
      lastErr = err
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      const transient = code === 'EBUSY' || code === 'EPERM' || code === 'EACCES'
      if (!transient || attempt === maxAttempts) {
        throw err
      }
      // Short busy wait in synchronous swap/rollback boundary
      const deadline = Date.now() + delayMs
      while (Date.now() < deadline) {
        // yield
      }
    }
  }
  throw lastErr
}

/**
 * Validates SQLite PRAGMA integrity_check on a database file path.
 */
export function verifySqliteIntegrity(dbFilePath: string): { ok: boolean; error?: string } {
  if (!existsSync(dbFilePath)) {
    return { ok: false, error: 'Database file missing on disk' }
  }
  let checkDb: Database.Database | null = null
  try {
    checkDb = new Database(dbFilePath, { readonly: true, fileMustExist: true })
    checkDb.pragma('busy_timeout = 5000')
    const res = checkDb.pragma('integrity_check') as Array<{ integrity_check: string }>
    if (res.length > 0 && res[0].integrity_check === 'ok') {
      return { ok: true }
    }
    return { ok: false, error: `integrity_check returned ${JSON.stringify(res)}` }
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : 'SQLite open failed' }
  } finally {
    if (checkDb && checkDb.open) {
      try {
        checkDb.close()
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Removes stale SQLite WAL/SHM sidecar files before swapping/restoring a closed DB snapshot.
 */
export function removeWalSidecars(dbPath: string): void {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = `${dbPath}${suffix}`
    if (existsSync(sidecar)) {
      retryWindowsFileOp(() => unlinkSync(sidecar))
    }
  }
}

/**
 * Performs a crash-safe rollback of both database and attachment tree from a journal snapshot.
 * Preserves origDbBackupPath and origAttBackupPath until rolled-back state is verified intact.
 */
export function executeJournalRollback(journal: RestoreJournal): { ok: boolean; error?: string } {
  const journalPath = getRestoreJournalPath(journal.userDataDir)
  try {
    if (journal.stage !== 'rolling_back') {
      journal.stage = 'rolling_back'
      if (existsSync(journalPath)) {
        writeRestoreJournalDurable(journalPath, journal)
      }
    }

    // 1. Roll back attachments first (preserve origAttBackupPath non-destructively until restored)
    if (journal.hadAttachmentsDir) {
      if (existsSync(journal.origAttBackupPath)) {
        if (existsSync(journal.attachmentsDir)) {
          const partialMoved = join(journal.txDir, `partial_att_${Date.now()}`)
          retryWindowsFileOp(() => renameSync(journal.attachmentsDir, partialMoved))
          rmSync(partialMoved, { recursive: true, force: true })
        }
        retryWindowsFileOp(() => renameSync(journal.origAttBackupPath, journal.attachmentsDir))
      } else if (!existsSync(journal.attachmentsDir)) {
        return {
          ok: false,
          error: 'Original attachments snapshot missing during rollback; recovery artifacts preserved.'
        }
      }
    } else if (existsSync(journal.attachmentsDir)) {
      const partialMoved = join(journal.txDir, `partial_att_${Date.now()}`)
      retryWindowsFileOp(() => renameSync(journal.attachmentsDir, partialMoved))
      rmSync(partialMoved, { recursive: true, force: true })
    }

    // 2. Roll back database safely using temp-write + verify + atomic rename
    if (existsSync(journal.origDbBackupPath)) {
      const origVerify = verifySqliteIntegrity(journal.origDbBackupPath)
      if (!origVerify.ok) {
        return {
          ok: false,
          error: `Pre-restore snapshot failed integrity verification (${origVerify.error}); rollback preserved.`
        }
      }

      const dbRollbackTmp = `${journal.dbPath}.${journal.txId}.rollback.tmp`
      retryWindowsFileOp(() => copyFileSync(journal.origDbBackupPath, dbRollbackTmp))
      const tmpVerify = verifySqliteIntegrity(dbRollbackTmp)
      if (!tmpVerify.ok) {
        try {
          unlinkSync(dbRollbackTmp)
        } catch {
          // ignore
        }
        return {
          ok: false,
          error: `Rollback database staging copy failed verification (${tmpVerify.error}).`
        }
      }

      removeWalSidecars(journal.dbPath)
      retryWindowsFileOp(() => renameSync(dbRollbackTmp, journal.dbPath))

      const liveVerify = verifySqliteIntegrity(journal.dbPath)
      if (!liveVerify.ok) {
        return {
          ok: false,
          error: `Restored original database failed post-rollback integrity verification (${liveVerify.error}).`
        }
      }
    } else {
      const liveCheck = verifySqliteIntegrity(journal.dbPath)
      if (!liveCheck.ok) {
        return {
          ok: false,
          error: `Original database snapshot missing and live DB invalid (${liveCheck.error}).`
        }
      }
    }

    return { ok: true }
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Rollback failed unexpectedly'
    }
  }
}

/**
 * Startup recovery entrypoint executed before DatabaseManager initialization or orphan cleanup.
 * Detects interrupted restore journals and safely rolls back or finalizes without destroying recovery copies.
 */
export function recoverInterruptedRestore(userDataDir: string): RecoveryStartupResult {
  const journalPath = getRestoreJournalPath(userDataDir)
  if (!existsSync(journalPath)) {
    // Best-effort cleanup of abandoned pre-journal staging directories only if no journal exists
    const txRoot = getRestoreTxRoot(userDataDir)
    if (existsSync(txRoot)) {
      try {
        rmSync(txRoot, { recursive: true, force: true })
      } catch {
        // non-fatal
      }
    }
    return { action: 'none', recovered: true }
  }

  let journal: RestoreJournal
  try {
    journal = JSON.parse(readFileSync(journalPath, 'utf-8')) as RestoreJournal
    if (!journal || !journal.txId || !journal.dbPath || !journal.txDir) {
      return {
        action: 'rolled_back',
        recovered: false,
        fatalError: 'Interrupted restore journal is malformed; recovery files preserved to prevent data loss.'
      }
    }
  } catch (err: unknown) {
    return {
      action: 'rolled_back',
      recovered: false,
      fatalError: `Unable to read interrupted restore journal (${err instanceof Error ? err.message : 'unknown error'}); recovery files preserved.`
    }
  }

  console.warn(
    `[RezPad RestoreRecovery] Detected interrupted restore journal txId=${journal.txId} stage=${journal.stage}`
  )

  if (journal.stage === 'prepared') {
    const liveCheck = verifySqliteIntegrity(journal.dbPath)
    if (!liveCheck.ok) {
      const rb = executeJournalRollback(journal)
      if (!rb.ok) {
        return { action: 'rolled_back', recovered: false, txId: journal.txId, fatalError: rb.error }
      }
    }
    try {
      rmSync(journal.txDir, { recursive: true, force: true })
      unlinkSync(journalPath)
    } catch {
      // non-fatal once live DB verified
    }
    return { action: 'cleaned_prepared', recovered: true, txId: journal.txId }
  }

  if (journal.stage === 'committed') {
    const liveCheck = verifySqliteIntegrity(journal.dbPath)
    if (!liveCheck.ok) {
      const rb = executeJournalRollback(journal)
      if (!rb.ok) {
        return { action: 'finalized_committed', recovered: false, txId: journal.txId, fatalError: rb.error }
      }
      try {
        rmSync(journal.txDir, { recursive: true, force: true })
        unlinkSync(journalPath)
      } catch {
        // ignore
      }
      return { action: 'rolled_back', recovered: true, txId: journal.txId }
    }

    if (existsSync(journal.origDbBackupPath) && !existsSync(`${journal.dbPath}.pre-restore-bak`)) {
      try {
        copyFileSync(journal.origDbBackupPath, `${journal.dbPath}.pre-restore-bak`)
      } catch {
        // ignore optional backup copy failure during post-commit cleanup
      }
    }
    try {
      rmSync(journal.txDir, { recursive: true, force: true })
      unlinkSync(journalPath)
    } catch {
      // non-fatal
    }
    return { action: 'finalized_committed', recovered: true, txId: journal.txId }
  }

  // Stages 'orig_att_moved' | 'db_swapped' | 'att_swapped' | 'rolling_back':
  // Restore was interrupted before commit — must roll back to original DB & attachments.
  const rb = executeJournalRollback(journal)
  if (!rb.ok) {
    return {
      action: 'rolled_back',
      recovered: false,
      txId: journal.txId,
      fatalError: rb.error
    }
  }

  try {
    rmSync(journal.txDir, { recursive: true, force: true })
    unlinkSync(journalPath)
  } catch {
    // non-fatal once rollback verified
  }
  return { action: 'rolled_back', recovered: true, txId: journal.txId }
}

