import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import { join, resolve } from 'path'
import { tmpdir } from 'os'
import { spawn } from 'child_process'
import {
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  existsSync,
  symlinkSync,
  renameSync,
  readdirSync
} from 'fs'
import { EventEmitter } from 'events'
import { randomUUID, createHash } from 'crypto'
import { gzipSync } from 'zlib'
import * as net from 'net'

const { mockApp, mockDialog } = vi.hoisted(() => {
  const app = {
    getPath: vi.fn((name: string) => join(tmpdir(), 'rezpad-m17-userdata', name)),
    getVersion: () => '1.0.0',
    getName: () => 'RezPad',
    quit: vi.fn()
  }
  const dialog = {
    showSaveDialog: vi.fn(),
    showOpenDialog: vi.fn(),
    showMessageBoxSync: vi.fn(() => 1)
  }
  return { mockApp: app, mockDialog: dialog }
})

vi.mock('electron', () => ({
  app: mockApp,
  dialog: mockDialog,
  BrowserWindow: vi.fn(),
  powerMonitor: {
    on: vi.fn(),
    removeListener: vi.fn(),
    getSystemIdleTime: vi.fn(() => 0),
    getSystemIdleState: vi.fn(() => 'active')
  }
}))

import { runMigrations } from '../src/main/database/migrations'
import { CheckpointRepository } from '../src/main/database/checkpointRepository'
import { AttachmentRepository } from '../src/main/database/attachmentRepository'
import { ActivityRepository } from '../src/main/database/activityRepository'
import { MonitoringService, monitoringService } from '../src/main/services/monitoringService'
import { AttachmentService } from '../src/main/services/attachmentService'
import { CheckpointService } from '../src/main/services/checkpointService'
import { BackupService, BackupPayload, MAX_BACKUP_COMPRESSED_BYTES } from '../src/main/services/backupService'
import {
  recoverInterruptedRestore,
  getRestoreJournalPath,
  getRestoreTxRoot,
  RestoreJournalStage
} from '../src/main/services/backupJournal'
import { NativeHostBridge } from '../src/main/services/nativeHostBridge'
import { ActivityService } from '../src/main/services/activityService'
import { InactivityService } from '../src/main/services/inactivityService'
import { ContextRecoveryService } from '../src/main/services/contextRecoveryService'
import { getDatabaseManager } from '../src/main/database/db'
import {
  inspectWindowsNamedPipeDacl,
  ensurePipeSecurityHelperExe,
  verifyCachedHelperBinary,
  HardenedPipeSocket
} from '../src/main/services/windowsPipeSecurity'

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d
])
const ALT_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0e
])

function buildValidArchiveFromDb(
  db: Database.Database,
  dbPath: string,
  attachments: BackupPayload['attachments'] = [],
  manifestOverrides: Partial<BackupPayload['manifest']> = {}
): { filePath: string; payload: BackupPayload } {
  db.pragma('wal_checkpoint(TRUNCATE)')
  const dbBytes = readFileSync(dbPath)
  const dbSha = createHash('sha256').update(dbBytes).digest('hex')
  const cpCount = (db.prepare('SELECT COUNT(*) AS c FROM checkpoints').get() as { c: number }).c
  const actCount = (db.prepare('SELECT COUNT(*) AS c FROM activity_sessions').get() as { c: number }).c
  const attCount = (db.prepare('SELECT COUNT(*) AS c FROM attachments').get() as { c: number }).c

  const payload: BackupPayload = {
    manifest: {
      appName: 'RezPad',
      appVersion: '1.0.0',
      schemaVersion: 5,
      exportedAt: new Date().toISOString(),
      dbSha256: dbSha,
      checkpointsCount: cpCount,
      activitiesCount: actCount,
      attachmentsCount: attCount,
      ...manifestOverrides
    },
    databaseBase64: dbBytes.toString('base64'),
    attachments
  }

  const outPath = join(tmpdir(), `rezpad-m17-arch-${randomUUID()}.rcbackup`)
  writeFileSync(outPath, gzipSync(Buffer.from(JSON.stringify(payload), 'utf-8')))
  return { filePath: outPath, payload }
}

describe('M17 Transactional Backup Restore, Security & Pipe Isolation', () => {
  let tempRoot: string
  let dbPath: string
  let db: Database.Database
  let monitoring: MonitoringService
  let archiveFilesToClean: string[] = []

  beforeEach(() => {
    tempRoot = join(tmpdir(), `rezpad-m17-${randomUUID()}`)
    mkdirSync(tempRoot, { recursive: true })
    dbPath = join(tempRoot, 'resumecue.db')
    db = new Database(dbPath)
    db.pragma('busy_timeout = 5000')
    runMigrations(db, dbPath)
    monitoring = new MonitoringService()
    monitoringService.stopMonitoring()
    mockDialog.showOpenDialog.mockReset()
    mockDialog.showSaveDialog.mockReset()
    mockDialog.showMessageBoxSync.mockReset()
    mockDialog.showMessageBoxSync.mockReturnValue(1)
    archiveFilesToClean = []
  })

  afterEach(() => {
    monitoringService.stopMonitoring()
    try {
      if (db && db.open) db.close()
    } catch {
      // ignore
    }
    for (const f of archiveFilesToClean) {
      try {
        if (existsSync(f)) rmSync(f, { force: true })
      } catch {
        // ignore
      }
    }
    try {
      if (existsSync(tempRoot)) rmSync(tempRoot, { recursive: true, force: true })
    } catch {
      // ignore
    }
  })

  describe('A. WAL Checkpoint & Staged SQLite Validation', () => {
    it('aborts restore cleanly when WAL checkpoint reports busy without touching live DB', async () => {
      const cpRepo = new CheckpointRepository(db)
      cpRepo.create('Live Committed Note')

      const valid = buildValidArchiveFromDb(db, dbPath)
      archiveFilesToClean.push(valid.filePath)
      cpRepo.create('Post-Backup Note To Preserve')

      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [valid.filePath] })

      const service = new BackupService(db, dbPath, undefined, {
        walCheckpoint: () => [{ busy: 1, log: 4, checkpointed: 0 }]
      })

      const res = await service.importBackup()
      expect(res.success).toBe(false)
      expect(res.errorCode).toBe('WAL_CHECKPOINT_FAILED')

      const rows = cpRepo.findAll()
      expect(rows).toHaveLength(2)
    })

    it('preserves committed WAL transactions across rollback when swap fails', async () => {
      const cpRepo = new CheckpointRepository(db)
      cpRepo.create('Baseline Note Before Export')

      // Create valid restore target archive
      const arch = buildValidArchiveFromDb(db, dbPath)
      archiveFilesToClean.push(arch.filePath)

      // Commit another WAL transaction AFTER export without manual checkpoint
      cpRepo.create('Uncheckpointed Committed WAL Transaction')
      expect(existsSync(`${dbPath}-wal`)).toBe(true)

      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [arch.filePath] })

      const service = new BackupService(db, dbPath, undefined, {
        renameSync: (src, dst) => {
          // Allow orig_att_moved and db_swapped, fail persistently on att_swapped across retries!
          if (src.includes('staged_attachments')) {
            const err = new Error('Simulated persistent EACCES during attachment swap') as NodeJS.ErrnoException
            err.code = 'EACCES'
            throw err
          }
          return renameSync(src, dst)
        }
      })

      const res = await service.importBackup()
      expect(res.success).toBe(false)
      expect(res.rolledBack).toBe(true)

      const verifyDb = new Database(dbPath, { readonly: true })
      const contents = new CheckpointRepository(verifyDb).findAll().map((c) => c.content)
      verifyDb.close()
      expect(contents).toContain('Uncheckpointed Committed WAL Transaction')
      expect(contents).toContain('Baseline Note Before Export')
    })

    it('succeeds automatically on transient Windows Defender EBUSY file lock during swap', async () => {
      const cpRepo = new CheckpointRepository(db)
      cpRepo.create('Before Transient Lock')
      const arch = buildValidArchiveFromDb(db, dbPath)
      archiveFilesToClean.push(arch.filePath)
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [arch.filePath] })

      let transientAttempts = 0
      const service = new BackupService(db, dbPath, undefined, {
        renameSync: (src, dst) => {
          if (src.includes('staged_attachments') && transientAttempts === 0) {
            transientAttempts++
            const err = new Error('Simulated Defender EBUSY scan lock') as NodeJS.ErrnoException
            err.code = 'EBUSY'
            throw err
          }
          return renameSync(src, dst)
        }
      })

      const res = await service.importBackup()
      expect(res.success).toBe(true)
      expect(transientAttempts).toBe(1)
    })

    it('rejects corrupt SQLite, wrong schema version, and foreign_key_check failures before touching live data', async () => {
      const cpRepo = new CheckpointRepository(db)
      cpRepo.create('Live Must Survive')

      // 1) Corrupt SQLite payload matching its manifest sha256 (fails integrity_check)
      const corruptBytes = Buffer.from('SQLite format 3\0' + 'A'.repeat(4096), 'ascii')
      const corruptSha = createHash('sha256').update(corruptBytes).digest('hex')
      const corruptArchive = join(tempRoot, 'corrupt-sqlite.rcbackup')
      writeFileSync(
        corruptArchive,
        gzipSync(
          Buffer.from(
            JSON.stringify({
              manifest: {
                appName: 'RezPad',
                appVersion: '1.0.0',
                schemaVersion: 5,
                exportedAt: new Date().toISOString(),
                dbSha256: corruptSha,
                checkpointsCount: 0,
                activitiesCount: 0,
                attachmentsCount: 0
              },
              databaseBase64: corruptBytes.toString('base64'),
              attachments: []
            })
          )
        )
      )

      const service = new BackupService(db, dbPath)
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [corruptArchive] })
      const r1 = await service.importBackup()
      expect(r1.success).toBe(false)
      expect(r1.errorCode).toBe('DB_INTEGRITY_FAILED')

      // 2) Valid SQLite DB with wrong schema version (user_version = 99)
      const badSchemaPath = join(tempRoot, 'bad-schema.db')
      const badSchemaDb = new Database(badSchemaPath)
      runMigrations(badSchemaDb, badSchemaPath)
      badSchemaDb.pragma('user_version = 99')
      badSchemaDb.pragma('wal_checkpoint(TRUNCATE)')
      badSchemaDb.close()
      const badSchemaBytes = readFileSync(badSchemaPath)
      const badSchemaArchive = join(tempRoot, 'bad-schema.rcbackup')
      writeFileSync(
        badSchemaArchive,
        gzipSync(
          Buffer.from(
            JSON.stringify({
              manifest: {
                appName: 'RezPad',
                appVersion: '1.0.0',
                schemaVersion: 5,
                exportedAt: new Date().toISOString(),
                dbSha256: createHash('sha256').update(badSchemaBytes).digest('hex'),
                checkpointsCount: 0,
                activitiesCount: 0,
                attachmentsCount: 0
              },
              databaseBase64: badSchemaBytes.toString('base64'),
              attachments: []
            })
          )
        )
      )
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [badSchemaArchive] })
      const r2 = await service.importBackup()
      expect(r2.success).toBe(false)
      expect(r2.errorCode).toBe('UNSUPPORTED_SCHEMA')

      // 3) Valid SQLite DB with orphaned attachment foreign key violation
      const fkDbPath = join(tempRoot, 'fk-bad.db')
      const fkDb = new Database(fkDbPath)
      runMigrations(fkDb, fkDbPath)
      fkDb.pragma('foreign_keys = OFF')
      fkDb
        .prepare(
          'INSERT INTO attachments (id, checkpoint_id, type, mime_type, relative_path, file_size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        .run('att-fk', 'nonexistent-checkpoint', 'image', 'image/png', 'screenshots/a.png', 12, new Date().toISOString())
      fkDb.pragma('wal_checkpoint(TRUNCATE)')
      fkDb.close()
      const fkBytes = readFileSync(fkDbPath)
      const fkArchive = join(tempRoot, 'fk-bad.rcbackup')
      writeFileSync(
        fkArchive,
        gzipSync(
          Buffer.from(
            JSON.stringify({
              manifest: {
                appName: 'RezPad',
                appVersion: '1.0.0',
                schemaVersion: 5,
                exportedAt: new Date().toISOString(),
                dbSha256: createHash('sha256').update(fkBytes).digest('hex'),
                checkpointsCount: 0,
                activitiesCount: 0,
                attachmentsCount: 1
              },
              databaseBase64: fkBytes.toString('base64'),
              attachments: [
                {
                  relativePath: 'screenshots/a.png',
                  dataBase64: VALID_PNG_BYTES.toString('base64'),
                  sha256: createHash('sha256').update(VALID_PNG_BYTES).digest('hex'),
                  sizeBytes: VALID_PNG_BYTES.length
                }
              ]
            })
          )
        )
      )
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [fkArchive] })
      const r3 = await service.importBackup()
      expect(r3.success).toBe(false)
      expect(r3.errorCode).toBe('FOREIGN_KEY_VIOLATION')

      // Live DB remained untouched throughout all 3 rejections
      expect(cpRepo.findAll()).toHaveLength(1)
    })
  })

  describe('B. Coordinated Attachment Replacement, Validation & Unsafe Paths', () => {
    it('rolls back BOTH database and all original attachments on mid-swap ENOSPC', async () => {
      monitoring.startMonitoring()
      const cpRepo = new CheckpointRepository(db)
      const attRepo = new AttachmentRepository(db)
      const attDir = join(tempRoot, 'attachments')
      const attService = new AttachmentService(attDir, attRepo, monitoring)
      const cpService = new CheckpointService(cpRepo, monitoring, attService)

      // Seed archive state with ALT_PNG_BYTES
      const cpArchive = await cpService.createCheckpoint('Archive State', [
        { type: 'image', mimeType: 'image/png', dataBase64: ALT_PNG_BYTES.toString('base64') }
      ])
      const archAttPath = join(attDir, cpArchive.attachments![0].relativePath)
      const archAttBytes = readFileSync(archAttPath)
      const arch = buildValidArchiveFromDb(db, dbPath, [
        {
          relativePath: cpArchive.attachments![0].relativePath.replace(/\\/g, '/'),
          dataBase64: archAttBytes.toString('base64'),
          sha256: createHash('sha256').update(archAttBytes).digest('hex'),
          sizeBytes: archAttBytes.length
        }
      ])
      archiveFilesToClean.push(arch.filePath)

      // Add a NEW live checkpoint + attachment AFTER archive creation
      const cpLiveNew = await cpService.createCheckpoint('Live Current Note', [
        { type: 'image', mimeType: 'image/png', dataBase64: VALID_PNG_BYTES.toString('base64') }
      ])
      const liveNewRel = cpLiveNew.attachments![0].relativePath
      const liveNewFile = join(attDir, liveNewRel)
      expect(existsSync(liveNewFile)).toBe(true)

      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [arch.filePath] })

      const service = new BackupService(db, dbPath, undefined, {
        renameSync: (src, dst) => {
          if (src.includes('staged_attachments')) {
            const err = new Error('No space left on device') as NodeJS.ErrnoException
            err.code = 'ENOSPC'
            throw err
          }
          return renameSync(src, dst)
        }
      })

      const res = await service.importBackup()
      expect(res.success).toBe(false)
      expect(res.errorCode).toBe('INSUFFICIENT_DISK_SPACE')
      expect(res.rolledBack).toBe(true)

      // Verify original live DB AND original live attachment survived intact
      const postDb = new Database(dbPath, { readonly: true })
      expect(new CheckpointRepository(postDb).findAll()).toHaveLength(2)
      postDb.close()
      expect(existsSync(liveNewFile)).toBe(true)
      expect(readFileSync(liveNewFile).equals(VALID_PNG_BYTES)).toBe(true)
    })

    it('rejects bad attachment hashes, missing DB-referenced files, duplicates, and all unsafe path forms without partial changes', async () => {
      const cpRepo = new CheckpointRepository(db)
      const attRepo = new AttachmentRepository(db)
      monitoring.startMonitoring()
      const attService = new AttachmentService(join(tempRoot, 'attachments'), attRepo, monitoring)
      const cpService = new CheckpointService(cpRepo, monitoring, attService)
      const cp = await cpService.createCheckpoint('With Shot', [
        { type: 'image', mimeType: 'image/png', dataBase64: VALID_PNG_BYTES.toString('base64') }
      ])
      const rel = cp.attachments![0].relativePath.replace(/\\/g, '/')
      const service = new BackupService(db, dbPath)

      // 1) Missing required DB-referenced attachment
      const missingArch = buildValidArchiveFromDb(db, dbPath, [])
      archiveFilesToClean.push(missingArch.filePath)
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [missingArch.filePath] })
      const rMissing = await service.importBackup()
      expect(rMissing.success).toBe(false)
      expect(rMissing.errorCode).toBe('MISSING_REQUIRED_ATTACHMENT')

      // 2) Corrupt attachment hash
      const badHashArch = buildValidArchiveFromDb(db, dbPath, [
        {
          relativePath: rel,
          dataBase64: VALID_PNG_BYTES.toString('base64'),
          sha256: 'f'.repeat(64),
          sizeBytes: VALID_PNG_BYTES.length
        }
      ])
      archiveFilesToClean.push(badHashArch.filePath)
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [badHashArch.filePath] })
      const rBadHash = await service.importBackup()
      expect(rBadHash.success).toBe(false)
      expect(rBadHash.errorCode).toBe('ATTACHMENT_HASH_MISMATCH')

      // 3) Duplicate archive attachment paths
      const validSha = createHash('sha256').update(VALID_PNG_BYTES).digest('hex')
      const dupArch = buildValidArchiveFromDb(db, dbPath, [
        { relativePath: rel, dataBase64: VALID_PNG_BYTES.toString('base64'), sha256: validSha, sizeBytes: VALID_PNG_BYTES.length },
        { relativePath: rel, dataBase64: VALID_PNG_BYTES.toString('base64'), sha256: validSha, sizeBytes: VALID_PNG_BYTES.length }
      ])
      archiveFilesToClean.push(dupArch.filePath)
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [dupArch.filePath] })
      const rDup = await service.importBackup()
      expect(rDup.success).toBe(false)
      expect(rDup.errorCode).toBe('DUPLICATE_ATTACHMENT_PATH')

      // 4) Drive path, UNC path, ADS, reserved device name, traversal, backslash separator
      const unsafePaths = [
        'C:/Windows/win.ini',
        '//server/share/evil.png',
        'screenshots/shot.png:hiddenstream',
        'screenshots/CON.png',
        'screenshots/../../outside.png',
        'screenshots\\winsep.png'
      ]
      for (const unsafe of unsafePaths) {
        const badPathArch = buildValidArchiveFromDb(db, dbPath, [
          { relativePath: unsafe, dataBase64: VALID_PNG_BYTES.toString('base64'), sha256: validSha, sizeBytes: VALID_PNG_BYTES.length }
        ])
        archiveFilesToClean.push(badPathArch.filePath)
        mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [badPathArch.filePath] })
        const rUnsafe = await service.importBackup()
        expect(rUnsafe.success).toBe(false)
        expect(rUnsafe.errorCode).toBe('INVALID_ATTACHMENT_PATH')
      }
    })

    it('rejects existing symlink/junction attachments directory before swap', async () => {
      const cpRepo = new CheckpointRepository(db)
      cpRepo.create('Symlink Guard Test')
      const arch = buildValidArchiveFromDb(db, dbPath)
      archiveFilesToClean.push(arch.filePath)

      const attDir = join(tempRoot, 'attachments')
      const externalTarget = join(tempRoot, 'outside-target')
      mkdirSync(externalTarget, { recursive: true })

      let junctionCreated = false
      try {
        symlinkSync(externalTarget, attDir, 'junction')
        junctionCreated = true
      } catch {
        // Environment may disallow symlinks without privilege; junctions normally succeed on NTFS
      }

      if (junctionCreated) {
        const service = new BackupService(db, dbPath)
        mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [arch.filePath] })
        const res = await service.importBackup()
        expect(res.success).toBe(false)
        expect(res.errorCode).toBe('INVALID_ATTACHMENT_PATH')
      }
    })
  })

  describe('C. 10-Stage Crash Recovery Journal & Restart Safety', () => {
    it('recovers safely across simulated termination at every restore transaction stage', async () => {
      const stagesToSimulate: Array<RestoreJournalStage | 'before_staging' | 'during_finalization' | 'during_journal_cleanup'> = [
        'before_staging',
        'prepared',
        'orig_att_moved',
        'db_swapped',
        'att_swapped',
        'committed',
        'during_finalization',
        'during_journal_cleanup'
      ]

      for (const crashStage of stagesToSimulate) {
        const simRoot = join(tmpdir(), `rezpad-crash-${crashStage}-${randomUUID()}`)
        mkdirSync(simRoot, { recursive: true })
        try {
          const simDbPath = join(simRoot, 'resumecue.db')
          const simAttDir = join(simRoot, 'attachments')
          const simDb = new Database(simDbPath)
          runMigrations(simDb, simDbPath)
          const simMon = new MonitoringService()
          simMon.startMonitoring()
          const simAttSvc = new AttachmentService(simAttDir, new AttachmentRepository(simDb), simMon)
          const simCpSvc = new CheckpointService(new CheckpointRepository(simDb), simMon, simAttSvc)

          await simCpSvc.createCheckpoint('Target Backup State', [
            { type: 'image', mimeType: 'image/png', dataBase64: ALT_PNG_BYTES.toString('base64') }
          ])
          const attRow = new AttachmentRepository(simDb).findByCheckpointId(
            new CheckpointRepository(simDb).findAll()[0].id
          )[0]
          const arch = buildValidArchiveFromDb(simDb, simDbPath, [
            {
              relativePath: attRow.relativePath.replace(/\\/g, '/'),
              dataBase64: ALT_PNG_BYTES.toString('base64'),
              sha256: createHash('sha256').update(ALT_PNG_BYTES).digest('hex'),
              sizeBytes: ALT_PNG_BYTES.length
            }
          ])
          archiveFilesToClean.push(arch.filePath)

          // Add live state AFTER export
          const liveCp = await simCpSvc.createCheckpoint('Live Pre-Crash State', [
            { type: 'image', mimeType: 'image/png', dataBase64: VALID_PNG_BYTES.toString('base64') }
          ])
          const liveAttRel = liveCp.attachments![0].relativePath

          let thrown = false
          const crashedService = new BackupService(simDb, simDbPath, undefined, {
            onRestoreStage: (stage) => {
              if (stage === crashStage && !thrown) {
                thrown = true
                // Simulate hard termination by throwing out BEFORE catch? Wait: execute via direct throw inside io hook or test journal recovery manually!
                // Wait: in importBackup(), swap catch handles runtime throws during swap and rolls back cleanly;
                // to simulate sudden OS process termination mid-stage leaving journal untouched on disk, we assert BOTH rollback hook AND direct journal recovery!
                throw new Error(`CRASH_SIM_${crashStage}`)
              }
            }
          })

          mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [arch.filePath] })
          const res = await crashedService.importBackup()

          // Close simulation DB handle cleanly before running startup recovery (simulating restarted process)
          if (simDb && simDb.open) simDb.close()

          // Verify post-operation live DB integrity + recoverInterruptedRestore idempotency
          const startup = recoverInterruptedRestore(simRoot)
          expect(startup.recovered).toBe(true)

          const postDb = new Database(simDbPath, { readonly: true })
          expect(postDb.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }])
          const cps = new CheckpointRepository(postDb).findAll()
          postDb.close()

          if (crashStage === 'committed' || crashStage === 'during_finalization' || crashStage === 'during_journal_cleanup') {
            expect(res.success).toBe(true)
            expect(cps).toHaveLength(1)
            expect(existsSync(join(simAttDir, attRow.relativePath))).toBe(true)
          } else {
            expect(res.success).toBe(false)
            expect(cps).toHaveLength(2)
            expect(existsSync(join(simAttDir, liveAttRel))).toBe(true)
          }
          expect(existsSync(getRestoreJournalPath(simRoot))).toBe(false)
        } finally {
          try {
            if (simDb && simDb.open) simDb.close()
          } catch {
            // ignore
          }
          try {
            rmSync(simRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 })
          } catch {
            // best-effort temp cleanup on Windows
          }
        }
      }
    }, 30000)

    it('recovers cleanly when process terminates hard leaving raw journal at prepared, orig_att_moved, db_swapped, att_swapped, rolling_back, or committed', () => {
      const hardStages: RestoreJournalStage[] = [
        'prepared',
        'orig_att_moved',
        'db_swapped',
        'att_swapped',
        'rolling_back',
        'committed'
      ]

      for (const stage of hardStages) {
        const hardRoot = join(tmpdir(), `rezpad-hard-journal-${stage}-${randomUUID()}`)
        const origAttDir = join(hardRoot, 'attachments')
        const origAudio = join(origAttDir, 'audio')
        const txDir = join(hardRoot, '.restore_tx', 'tx1')
        const stagedAttDir = join(txDir, 'staged_attachments')
        mkdirSync(origAudio, { recursive: true })
        mkdirSync(join(stagedAttDir, 'audio'), { recursive: true })

        const origDbPath = join(hardRoot, 'resumecue.db')
        const origDb = new Database(origDbPath)
        runMigrations(origDb, origDbPath)
        new CheckpointRepository(origDb).create('Original Must Recover')
        origDb.pragma('wal_checkpoint(TRUNCATE)')
        origDb.close()
        const origBytes = readFileSync(origDbPath)
        const origAttFile = join(origAudio, 'keep.webm')
        writeFileSync(origAttFile, Buffer.from('original-audio'))

        const newDbPath = join(txDir, 'staged.db')
        const newDb = new Database(newDbPath)
        runMigrations(newDb, newDbPath)
        new CheckpointRepository(newDb).create('Committed Target State')
        newDb.pragma('wal_checkpoint(TRUNCATE)')
        newDb.close()
        const newBytes = readFileSync(newDbPath)

        const origSnapPath = join(txDir, 'orig.db')
        const origAttSnap = join(txDir, 'orig_attachments')
        writeFileSync(origSnapPath, origBytes)

        if (stage !== 'prepared') {
          mkdirSync(join(origAttSnap, 'audio'), { recursive: true })
          writeFileSync(join(origAttSnap, 'audio', 'keep.webm'), Buffer.from('original-audio'))
          rmSync(origAttDir, { recursive: true, force: true })
        }
        if (stage === 'db_swapped') {
          writeFileSync(origDbPath, Buffer.from('CORRUPT_HALF_WRITTEN_DB'))
        } else if (stage === 'att_swapped' || stage === 'rolling_back') {
          writeFileSync(origDbPath, newBytes)
          mkdirSync(origAudio, { recursive: true })
          writeFileSync(join(origAudio, 'new.webm'), Buffer.from('new-audio'))
        } else if (stage === 'committed') {
          writeFileSync(origDbPath, newBytes)
          mkdirSync(origAudio, { recursive: true })
          writeFileSync(join(origAudio, 'new.webm'), Buffer.from('new-audio'))
        }

        writeFileSync(
          getRestoreJournalPath(hardRoot),
          JSON.stringify({
            txId: 'tx1',
            stage,
            startedAt: new Date().toISOString(),
            userDataDir: hardRoot,
            dbPath: origDbPath,
            txDir,
            origDbBackupPath: origSnapPath,
            stagedDbPath: newDbPath,
            attachmentsDir: origAttDir,
            origAttBackupPath: origAttSnap,
            stagedAttDir,
            hadAttachmentsDir: true
          })
        )

        try {
          const rec = recoverInterruptedRestore(hardRoot)
          expect(rec.recovered).toBe(true)

          const verified = new Database(origDbPath, { readonly: true })
          const contents = new CheckpointRepository(verified).findAll().map((c) => c.content)
          verified.close()

          if (stage === 'committed') {
            expect(rec.action).toBe('finalized_committed')
            expect(contents).toEqual(['Committed Target State'])
            expect(existsSync(`${origDbPath}.pre-restore-bak`)).toBe(true)
          } else {
            expect(contents).toEqual(['Original Must Recover'])
            expect(existsSync(origAttFile)).toBe(true)
            expect(readFileSync(origAttFile, 'utf8')).toBe('original-audio')
          }
          expect(existsSync(getRestoreJournalPath(hardRoot))).toBe(false)
        } finally {
          try {
            rmSync(hardRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 })
          } catch {
            // ignore
          }
        }
      }
    }, 30000)
  })

  describe('D. Decompression Bomb Protection, Single-Flight Concurrency & Monitoring State', () => {
    it('aborts streaming decompression bomb exceeding maxUncompressedBytes cleanly', async () => {
      const bombPath = join(tempRoot, 'bomb.rcbackup')
      // Highly compressible 16 MB zero buffer -> tiny gzip file (< 25 KB), triggers 1 MB limit during streaming gunzip
      writeFileSync(bombPath, gzipSync(Buffer.alloc(16 * 1024 * 1024, 0x41)))

      const service = new BackupService(db, dbPath)
      service.maxUncompressedBytes = 1024 * 1024 // 1 MB test cap
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [bombPath] })

      const res = await service.importBackup()
      expect(res.success).toBe(false)
      expect(res.errorCode).toBe('DECOMPRESSED_TOO_LARGE')
    })

    it('blocks concurrent export/import operations and keeps monitoring OFF when previously OFF after failed restore', async () => {
      monitoringService.stopMonitoring()
      expect(monitoringService.isMonitoringActive()).toBe(false)

      const cpRepo = new CheckpointRepository(db)
      cpRepo.create('Lock Test')
      const arch = buildValidArchiveFromDb(db, dbPath)
      archiveFilesToClean.push(arch.filePath)

      let concurrentImportResult: Awaited<ReturnType<BackupService['importBackup']>> | null = null
      let concurrentExportResult: Awaited<ReturnType<BackupService['exportBackup']>> | null = null

      const service = new BackupService(db, dbPath, undefined, {
        onRestoreStage: (stage) => {
          if (stage === 'before_staging') {
            // While import lock is held, synchronous entry into another import/export rejects immediately
            void service.importBackup().then((r) => {
              concurrentImportResult = r
            })
            void service.exportBackup().then((r) => {
              concurrentExportResult = r
            })
          }
        }
      })

      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [arch.filePath] })
      const res = await service.importBackup()
      await new Promise((r) => setTimeout(r, 20))
      expect(res.success).toBe(true)
      expect(concurrentImportResult?.success).toBe(false)
      expect(concurrentImportResult?.errorCode).toBe('OPERATION_IN_PROGRESS')
      expect(concurrentExportResult?.success).toBe(false)
      expect(concurrentExportResult?.errorCode).toBe('OPERATION_IN_PROGRESS')

      // Test failed restore keeps monitoring OFF (was OFF initially)
      mockDialog.showOpenDialog.mockResolvedValueOnce({
        canceled: false,
        filePaths: [join(tempRoot, 'missing.rcbackup')]
      })
      const failRes = await service.importBackup()
      expect(failRes.success).toBe(false)
      expect(monitoringService.isMonitoringActive()).toBe(false)
    })

    it('rejects total attachment size exceeding maxTotalAttachmentsBytes and preserves journal when rollback fails', async () => {
      const cpRepo = new CheckpointRepository(db)
      cpRepo.create('Rollback Fail Preservation')
      const attSha = createHash('sha256').update(VALID_PNG_BYTES).digest('hex')
      const overTotalArch = buildValidArchiveFromDb(db, dbPath, [
        { relativePath: 'screenshots/s1.png', dataBase64: VALID_PNG_BYTES.toString('base64'), sha256: attSha, sizeBytes: VALID_PNG_BYTES.length },
        { relativePath: 'screenshots/s2.png', dataBase64: VALID_PNG_BYTES.toString('base64'), sha256: attSha, sizeBytes: VALID_PNG_BYTES.length }
      ])
      archiveFilesToClean.push(overTotalArch.filePath)

      const service = new BackupService(db, dbPath)
      service.maxTotalAttachmentsBytes = 15 // smaller than 2 x 12 bytes
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [overTotalArch.filePath] })
      const rOver = await service.importBackup()
      expect(rOver.success).toBe(false)
      expect(rOver.errorCode).toBe('ATTACHMENT_TOTAL_SIZE_EXCEEDED')

      // Simulate fatal rollback failure (missing orig snapshot while startup recovery runs) -> preserves journal & stops safely
      const fatalRoot = join(tmpdir(), `rezpad-m17-fatal-rb-${randomUUID()}`)
      mkdirSync(join(fatalRoot, '.restore_tx', 'txf'), { recursive: true })
      writeFileSync(
        getRestoreJournalPath(fatalRoot),
        JSON.stringify({
          txId: 'txf',
          stage: 'db_swapped',
          startedAt: new Date().toISOString(),
          userDataDir: fatalRoot,
          dbPath: join(fatalRoot, 'resumecue.db'),
          txDir: join(fatalRoot, '.restore_tx', 'txf'),
          origDbBackupPath: join(fatalRoot, '.restore_tx', 'txf', 'missing-orig.db'),
          stagedDbPath: join(fatalRoot, '.restore_tx', 'txf', 'staged.db'),
          attachmentsDir: join(fatalRoot, 'attachments'),
          origAttBackupPath: join(fatalRoot, '.restore_tx', 'txf', 'missing_orig_att'),
          stagedAttDir: join(fatalRoot, '.restore_tx', 'txf', 'staged_attachments'),
          hadAttachmentsDir: true
        })
      )
      try {
        const rec = recoverInterruptedRestore(fatalRoot)
        expect(rec.recovered).toBe(false)
        expect(rec.fatalError).toBeDefined()
        expect(existsSync(getRestoreJournalPath(fatalRoot))).toBe(true)
      } finally {
        rmSync(fatalRoot, { recursive: true, force: true })
      }
    })

    it('benchmarks 20-attachment export and transactional restore within fast budget', async () => {
      monitoring.startMonitoring()
      const cpService = new CheckpointService(new CheckpointRepository(db), monitoring, new AttachmentService(join(tempRoot, 'attachments'), new AttachmentRepository(db), monitoring))
      for (let i = 0; i < 20; i++) {
        await cpService.createCheckpoint(`Perf note ${i}`, [
          { type: 'image', mimeType: 'image/png', dataBase64: VALID_PNG_BYTES.toString('base64') }
        ])
      }

      const backupPath = join(tempRoot, 'perf.rcbackup')
      const service = new BackupService(db, dbPath)

      const t0 = Date.now()
      mockDialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: backupPath })
      const exp = await service.exportBackup()
      const exportMs = Date.now() - t0
      expect(exp.success).toBe(true)
      expect(exportMs).toBeLessThan(10000)

      const t1 = Date.now()
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [backupPath] })
      const imp = await service.importBackup()
      const importMs = Date.now() - t1
      expect(imp.success).toBe(true)
      expect(imp.attachmentsRestored).toBe(20)
      expect(importMs).toBeLessThan(10000)
    }, 30000)
  })

  describe('E. Windows Named Pipe User-SID DACL Isolation', () => {
    it('enforces Protected DACL with strict current-user + SYSTEM ACE allowlist and supports resumecue-host.exe over hardened pipe', async () => {
      const actService = new ActivityService(new ActivityRepository(db), monitoring)
      const inact = new InactivityService(monitoring)
      const bridge = new NativeHostBridge(monitoring, actService, inact)
      const shortPipe = `rezpad-m21-${randomUUID().slice(0, 8)}`
      const pipeName = `\\\\.\\pipe\\${shortPipe}`

      try {
        await bridge.start(pipeName)
        const sddl = await inspectWindowsNamedPipeDacl(pipeName)
        expect(sddl).toContain('D:P')
        expect(sddl).not.toContain(';;;WD')
        expect(sddl).not.toContain(';;;AN')
        expect(sddl).not.toContain(';;;AU')
        expect(sddl).not.toContain(';;;BU')

        // Verify DACL contains only SY and user SID Allow ACEs
        const daclPart = sddl.slice(sddl.indexOf('D:P'))
        const aceMatches = Array.from(daclPart.matchAll(/\(([^)]+)\)/g)).map((m) => m[1])
        expect(aceMatches.length).toBe(2)
        for (const ace of aceMatches) {
          const parts = ace.split(';')
          expect(parts[0]).toBe('A')
          const trustee = parts[5]
          expect(trustee === 'SY' || trustee.startsWith('S-1-5-21-')).toBe(true)
        }

        // Verify raw same-user connection succeeds
        const connected = await new Promise<boolean>((resolveConn) => {
          const cli = net.connect(pipeName, () => {
            cli.end()
            resolveConn(true)
          })
          cli.on('error', () => resolveConn(false))
        })
        expect(connected).toBe(true)

        // Verify native host executable bridges Chrome stdio frames cleanly across the hardened DACL pipe
        const hostExe = resolve(__dirname, '../native-host/resumecue-host.exe')
        expect(existsSync(hostExe)).toBe(true)

        const receivedFrames = await new Promise<Array<{ type: string }>>((resolveHost, rejectHost) => {
          const child = spawn(hostExe, [`--pipe=${shortPipe}`], { stdio: ['pipe', 'pipe', 'pipe'] })
          let stdoutBuf = Buffer.alloc(0)
          const parsedMessages: Array<{ type: string }> = []
          const timer = setTimeout(() => {
            try {
              child.kill()
            } catch {
              // ignore
            }
            rejectHost(new Error(`Timed out waiting for resumecue-host.exe PONG over hardened pipe. Received: ${JSON.stringify(parsedMessages)}`))
          }, 15000)

          child.stdout.on('data', (chunk: Buffer) => {
            stdoutBuf = Buffer.concat([stdoutBuf, chunk])
            while (stdoutBuf.length >= 4) {
              const len = stdoutBuf.readInt32LE(0)
              if (len <= 0 || stdoutBuf.length < 4 + len) break
              const body = stdoutBuf.subarray(4, 4 + len).toString('utf8')
              stdoutBuf = stdoutBuf.subarray(4 + len)
              const msg = JSON.parse(body) as { type: string }
              parsedMessages.push(msg)
              if (msg.type === 'PONG') {
                clearTimeout(timer)
                try {
                  child.stdin.end()
                  child.kill()
                } catch {
                  // ignore
                }
                resolveHost(parsedMessages)
              }
            }
          })

          const pingPayload = Buffer.from(JSON.stringify({ type: 'PING' }), 'utf8')
          const frameLen = Buffer.alloc(4)
          frameLen.writeInt32LE(pingPayload.length, 0)
          child.stdin.write(Buffer.concat([frameLen, pingPayload]))
        })

        expect(receivedFrames.some((m) => m.type === 'MONITORING_STATE')).toBe(true)
        expect(receivedFrames.some((m) => m.type === 'PONG')).toBe(true)
      } finally {
        await bridge.stop()
        actService.destroy()
      }
    }, 60000)
  })

  describe('F. M21 Singleton Rebind, NTFS Case Duplicates, Repeated Recovery & Archive Matrix', () => {
    it('rebinds singleton repositories after DatabaseManager close/reopen during importBackup without closed-DB errors', async () => {
      const singletonRoot = join(tmpdir(), 'rezpad-m17-userdata', 'userData')
      rmSync(singletonRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 })
      mkdirSync(join(singletonRoot, 'attachments', 'screenshots'), { recursive: true })

      const mgr = getDatabaseManager()
      expect(mgr.dbPath.startsWith(tmpdir())).toBe(true)
      mgr.close()

      mgr.initialize()
      const mon = new MonitoringService()
      mon.startMonitoring()

      const cpSvc = new CheckpointService(undefined, mon, new AttachmentService(join(singletonRoot, 'attachments'), undefined, mon))
      const actSvc = new ActivityService(undefined, mon, new InactivityService(mon))
      const attSvc = new AttachmentService(join(singletonRoot, 'attachments'), undefined, mon)
      const recSvc = new ContextRecoveryService({ monitoring: mon, activity: actSvc })

      // Warm up all lazy repository caches BEFORE restore closes DatabaseManager
      const firstCp = await cpSvc.createCheckpoint('Before Singleton Restore', [
        { type: 'image', mimeType: 'image/png', dataBase64: VALID_PNG_BYTES.toString('base64') }
      ])
      expect(await cpSvc.getCheckpoints()).toHaveLength(1)
      expect(await actSvc.getActivityCount()).toBe(0)
      expect(await recSvc.getRecoveryHistory({ limit: 5 })).toBeTruthy()
      const savedAttId = firstCp.attachments![0].id
      expect(attSvc.getAttachmentFilePath(savedAttId)).not.toBeNull()

      // Export an archive from this isolated singleton state, then add another note
      const backupFile = join(tempRoot, 'singleton-target.rcbackup')
      const singletonBackupSvc = new BackupService()
      mockDialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: backupFile })
      const exp = await singletonBackupSvc.exportBackup()
      expect(exp.success).toBe(true)

      await cpSvc.createCheckpoint('Second Live Note That Restore Replaces')
      expect(await cpSvc.getCheckpoints()).toHaveLength(2)

      // Restore using default singleton BackupService path (!this._customDbPath -> closes & reopens DatabaseManager)
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [backupFile] })
      const imp = await singletonBackupSvc.importBackup()
      expect(imp.success).toBe(true)
      expect(imp.checkpointsRestored).toBe(1)

      try {
        // Every cached singleton service must continue working seamlessly without throwing "database connection is not open"
        mon.startMonitoring()
        const postCps = await cpSvc.getCheckpoints()
        expect(postCps).toHaveLength(1)
        expect(postCps[0].content).toBe('Before Singleton Restore')

        await cpSvc.createCheckpoint('Created Live Right After Restore')
        expect(await cpSvc.getCheckpoints()).toHaveLength(2)
        expect(await actSvc.getActivityCount()).toBe(0)
        expect(await recSvc.getRecoveryHistory({ limit: 5 })).toBeTruthy()
        expect(attSvc.getAttachmentFilePath(savedAttId)).not.toBeNull()
      } finally {
        actSvc.destroy()
        mgr.close()
        rmSync(singletonRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 })
      }
    })

    it('rejects NTFS case-variant duplicate attachment paths and tolerates corrupted journal / repeated recovery safely', async () => {
      const cpRepo = new CheckpointRepository(db)
      cpRepo.create('NTFS Case Test')
      const validSha = createHash('sha256').update(VALID_PNG_BYTES).digest('hex')

      const caseDupArch = buildValidArchiveFromDb(db, dbPath, [
        { relativePath: 'screenshots/Shot.png', dataBase64: VALID_PNG_BYTES.toString('base64'), sha256: validSha, sizeBytes: VALID_PNG_BYTES.length },
        { relativePath: 'screenshots/shot.png', dataBase64: VALID_PNG_BYTES.toString('base64'), sha256: validSha, sizeBytes: VALID_PNG_BYTES.length }
      ])
      archiveFilesToClean.push(caseDupArch.filePath)

      const service = new BackupService(db, dbPath)
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [caseDupArch.filePath] })
      const rCase = await service.importBackup()
      expect(rCase.success).toBe(false)
      expect(rCase.errorCode).toBe('DUPLICATE_ATTACHMENT_PATH')

      // Corrupted / malformed .restore_journal.json must abort startup without deleting journal or artifacts
      const badJournalRoot = join(tmpdir(), `rezpad-bad-journal-${randomUUID()}`)
      mkdirSync(badJournalRoot, { recursive: true })
      const badJournalPath = getRestoreJournalPath(badJournalRoot)
      writeFileSync(badJournalPath, '{not valid json')
      try {
        const recBad = recoverInterruptedRestore(badJournalRoot)
        expect(recBad.recovered).toBe(false)
        expect(recBad.fatalError).toBeDefined()
        expect(existsSync(badJournalPath)).toBe(true)
      } finally {
        rmSync(badJournalRoot, { recursive: true, force: true })
      }

      // Repeated startup recovery idempotency on orig_att_moved / rolling_back
      const repRoot = join(tmpdir(), `rezpad-repeat-rec-${randomUUID()}`)
      const attDir = join(repRoot, 'attachments')
      const origAudioDir = join(attDir, 'audio')
      const txDir = join(repRoot, '.restore_tx', 'txr')
      const origAttSnap = join(txDir, 'orig_attachments')
      mkdirSync(join(origAttSnap, 'audio'), { recursive: true })
      mkdirSync(origAudioDir, { recursive: true })
      writeFileSync(join(origAttSnap, 'audio', 'voice.webm'), Buffer.from('voice-bytes'))

      const origDbPath = join(repRoot, 'resumecue.db')
      const d1 = new Database(origDbPath)
      runMigrations(d1, origDbPath)
      new CheckpointRepository(d1).create('Idempotent Original')
      d1.pragma('wal_checkpoint(TRUNCATE)')
      d1.close()
      writeFileSync(join(txDir, 'orig.db'), readFileSync(origDbPath))
      rmSync(attDir, { recursive: true, force: true })

      writeFileSync(
        getRestoreJournalPath(repRoot),
        JSON.stringify({
          txId: 'txr',
          stage: 'rolling_back',
          startedAt: new Date().toISOString(),
          userDataDir: repRoot,
          dbPath: origDbPath,
          txDir,
          origDbBackupPath: join(txDir, 'orig.db'),
          stagedDbPath: join(txDir, 'staged.db'),
          attachmentsDir: attDir,
          origAttBackupPath: origAttSnap,
          stagedAttDir: join(txDir, 'staged_attachments'),
          hadAttachmentsDir: true
        })
      )
      try {
        const first = recoverInterruptedRestore(repRoot)
        expect(first.recovered).toBe(true)
        const second = recoverInterruptedRestore(repRoot)
        expect(second.recovered).toBe(true)
        expect(second.action).toBe('none')
        expect(readFileSync(join(attDir, 'audio', 'voice.webm'), 'utf8')).toBe('voice-bytes')
      } finally {
        rmSync(repRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 })
      }
    })

    it('rejects invalid gzip, invalid JSON, unrecognized manifest, oversized compressed archive, excessive attachment count, and restores RezPad/Reflow/ResumeCue archives', async () => {
      const cpRepo = new CheckpointRepository(db)
      cpRepo.create('Baseline Matrix Row')
      const service = new BackupService(db, dbPath)

      // 1) Invalid gzip
      const badGz = join(tempRoot, 'bad.rcbackup')
      writeFileSync(badGz, Buffer.from('not-a-gzip-stream'))
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [badGz] })
      expect((await service.importBackup()).errorCode).toBe('INVALID_GZIP')

      // 2) Invalid JSON inside valid gzip
      const badJson = join(tempRoot, 'badjson.rcbackup')
      writeFileSync(badJson, gzipSync(Buffer.from('{broken json')))
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [badJson] })
      expect((await service.importBackup()).errorCode).toBe('INVALID_JSON')

      // 3) Unrecognized appName manifest
      const badApp = join(tempRoot, 'badapp.rcbackup')
      writeFileSync(badApp, gzipSync(Buffer.from(JSON.stringify({ manifest: { appName: 'OtherApp', schemaVersion: 5 } }))))
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [badApp] })
      expect((await service.importBackup()).errorCode).toBe('INVALID_MANIFEST')

      // 4) Exceeding maxCompressedBytes
      service.maxCompressedBytes = 32
      const tooBigArch = buildValidArchiveFromDb(db, dbPath)
      archiveFilesToClean.push(tooBigArch.filePath)
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [tooBigArch.filePath] })
      expect((await service.importBackup()).errorCode).toBe('ARCHIVE_TOO_LARGE')
      service.maxCompressedBytes = MAX_BACKUP_COMPRESSED_BYTES

      // 5) Excessive attachment count (>25000)
      const excessiveEntries = Array.from({ length: 25001 }, () => ({ relativePath: 'screenshots/x.png', dataBase64: '' }))
      const excessiveArch = buildValidArchiveFromDb(db, dbPath, excessiveEntries)
      archiveFilesToClean.push(excessiveArch.filePath)
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [excessiveArch.filePath] })
      expect((await service.importBackup()).errorCode).toBe('INVALID_ATTACHMENT_COUNT')

      // 6) Valid legacy Reflow, ResumeCue, and RezPad restores succeed intact
      const brandArchives = (['Reflow', 'ResumeCue', 'RezPad'] as const).map((brand) => {
        const arch = buildValidArchiveFromDb(db, dbPath, [], { appName: brand })
        archiveFilesToClean.push(arch.filePath)
        return arch
      })
      for (const arch of brandArchives) {
        mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [arch.filePath] })
        const okRes = await service.importBackup()
        expect(okRes.success).toBe(true)
        expect(okRes.checkpointsRestored).toBe(1)
      }
    }, 30000)
  })

  describe('G. M22 Pre-Bind Pipe DACL Ordering & Memory-Bounded Streaming Hardening', () => {
    it('enforces DACL initialization before accepting clients, fails closed with full cleanup on DACL error, and blocks duplicate pipe bind', async () => {
      const actService = new ActivityService(new ActivityRepository(db), monitoring)
      const inact = new InactivityService(monitoring)
      const monitoringInternal = monitoring as unknown as { _listeners: Set<unknown> }
      const listenersBefore = monitoringInternal._listeners.size

      // 1) Ordering & fail-closed cleanup proof: premature client arriving before DACL finishes is destroyed and DACL failure cleans up completely
      let prematureDestroyed = false
      const failingBridge = new NativeHostBridge(monitoring, actService, inact, {
        startHardenedPipeServer: async (_pipeName, onClient) => {
          const prematureSocket = new EventEmitter() as unknown as HardenedPipeSocket
          prematureSocket.destroyed = false
          prematureSocket.write = vi.fn(() => true)
          prematureSocket.end = vi.fn()
          prematureSocket.destroy = vi.fn(() => {
            prematureSocket.destroyed = true
            prematureDestroyed = true
          })
          onClient(prematureSocket)
          throw new Error('Simulated DACL SetSecurityInfo failure')
        }
      })

      await expect(
        failingBridge.start(`\\\\.\\pipe\\rezpad-dacl-fail-${randomUUID().slice(0, 8)}`)
      ).rejects.toThrow(/Simulated DACL SetSecurityInfo failure/)
      expect(prematureDestroyed).toBe(true)
      expect((failingBridge as unknown as { _server: unknown })._server).toBeNull()
      expect(failingBridge.clientCount).toBe(0)
      expect(monitoringInternal._listeners.size).toBe(listenersBefore)

      // 2) Live Win32 exclusive pipe ownership & legitimate host communication proof
      const shortPipe = `rezpad-m22-${randomUUID().slice(0, 8)}`
      const pipeName = `\\\\.\\pipe\\${shortPipe}`
      const bridge1 = new NativeHostBridge(monitoring, actService, inact)
      const bridge2 = new NativeHostBridge(monitoring, actService, inact)

      try {
        await bridge1.start(pipeName)
        const sddl = await inspectWindowsNamedPipeDacl(pipeName)
        expect(sddl).toContain('D:P')
        expect(sddl).not.toContain(';;;WD')
        expect(sddl).not.toContain(';;;AN')

        // Second server attempting to bind the same exclusive pipe must fail closed without tearing down bridge1
        await expect(bridge2.start(pipeName)).rejects.toThrow()
        expect((bridge2 as unknown as { _server: unknown })._server).toBeNull()

        // Legitimate resumecue-host.exe still communicates cleanly over bridge1
        const hostExe = resolve(__dirname, '../native-host/resumecue-host.exe')
        const gotPong = await new Promise<boolean>((resolvePong, rejectPong) => {
          const child = spawn(hostExe, [`--pipe=${shortPipe}`], { stdio: ['pipe', 'pipe', 'pipe'] })
          let stdoutBuf = Buffer.alloc(0)
          const timer = setTimeout(() => {
            try {
              child.kill()
            } catch {
              // ignore
            }
            rejectPong(new Error('Timed out waiting for M22 host PONG'))
          }, 15000)

          child.stdout.on('data', (chunk: Buffer) => {
            stdoutBuf = Buffer.concat([stdoutBuf, chunk])
            while (stdoutBuf.length >= 4) {
              const len = stdoutBuf.readInt32LE(0)
              if (len <= 0 || stdoutBuf.length < 4 + len) break
              const body = stdoutBuf.subarray(4, 4 + len).toString('utf8')
              stdoutBuf = stdoutBuf.subarray(4 + len)
              const msg = JSON.parse(body) as { type: string }
              if (msg.type === 'PONG') {
                clearTimeout(timer)
                try {
                  child.stdin.end()
                  child.kill()
                } catch {
                  // ignore
                }
                resolvePong(true)
              }
            }
          })

          const pingPayload = Buffer.from(JSON.stringify({ type: 'PING' }), 'utf8')
          const lenHdr = Buffer.alloc(4)
          lenHdr.writeInt32LE(pingPayload.length, 0)
          child.stdin.write(Buffer.concat([lenHdr, pingPayload]))
        })
        expect(gotPong).toBe(true)
      } finally {
        await bridge2.stop()
        await bridge1.stop()
        actService.destroy()
      }
    }, 30000)

    it('rejects truncated gzip, corrupt base64, invalid attachment size, and oversized export while leaving zero temp files', async () => {
      const cpRepo = new CheckpointRepository(db)
      const attRepo = new AttachmentRepository(db)
      monitoring.startMonitoring()
      const attService = new AttachmentService(join(tempRoot, 'attachments'), attRepo, monitoring)
      const cpService = new CheckpointService(cpRepo, monitoring, attService)

      const cp = await cpService.createCheckpoint('Temp Cleanup Guard', [
        { type: 'image', mimeType: 'image/png', dataBase64: VALID_PNG_BYTES.toString('base64') }
      ])
      const rel = cp.attachments![0].relativePath.replace(/\\/g, '/')
      const service = new BackupService(db, dbPath)

      // 1) Truncated gzip archive
      const validArch = buildValidArchiveFromDb(db, dbPath)
      archiveFilesToClean.push(validArch.filePath)
      const validGzBytes = readFileSync(validArch.filePath)
      const truncPath = join(tempRoot, 'truncated.rcbackup')
      writeFileSync(truncPath, validGzBytes.subarray(0, Math.max(10, Math.floor(validGzBytes.length / 2))))
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [truncPath] })
      expect((await service.importBackup()).errorCode).toBe('INVALID_GZIP')

      // 2) Invalid Base64 attachment payload
      const badB64Arch = buildValidArchiveFromDb(db, dbPath, [
        { relativePath: rel, dataBase64: '%%%INVALID_BASE64!', sha256: 'a'.repeat(64), sizeBytes: 12 }
      ])
      archiveFilesToClean.push(badB64Arch.filePath)
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [badB64Arch.filePath] })
      expect((await service.importBackup()).errorCode).toBe('ATTACHMENT_CORRUPT_DATA')

      // 3) Declared sizeBytes mismatch on attachment
      const badSizeArch = buildValidArchiveFromDb(db, dbPath, [
        {
          relativePath: rel,
          dataBase64: VALID_PNG_BYTES.toString('base64'),
          sha256: createHash('sha256').update(VALID_PNG_BYTES).digest('hex'),
          sizeBytes: 999999
        }
      ])
      archiveFilesToClean.push(badSizeArch.filePath)
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [badSizeArch.filePath] })
      expect((await service.importBackup()).errorCode).toBe('ATTACHMENT_SIZE_INVALID')

      // 4) Export pre-flight limit blocks oversized archive cleanly with zero temp/output files
      const blockedExportPath = join(tempRoot, 'blocked-export.rcbackup')
      service.maxTotalAttachmentsBytes = 4 // smaller than 12-byte PNG
      mockDialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: blockedExportPath })
      const expErr = await service.exportBackup()
      expect(expErr.success).toBe(false)
      expect(expErr.errorCode).toBe('ATTACHMENT_TOTAL_SIZE_EXCEEDED')
      expect(existsSync(blockedExportPath)).toBe(false)

      // Confirm zero leftover .restore_tx or .tmp artifacts and original DB preserved intact
      const txRoot = getRestoreTxRoot(tempRoot)
      expect(!existsSync(txRoot) || readdirSync(txRoot).length === 0).toBe(true)
      expect(readdirSync(tempRoot).some((f) => f.endsWith('.tmp'))).toBe(false)
      expect(cpRepo.findAll()).toHaveLength(1)
    })

    it('streams multi-chunk (>3MB DB) export and restores multi-attachment archive cleanly with byte parity', async () => {
      monitoring.startMonitoring()
      const attDir = join(tempRoot, 'attachments')
      const attService = new AttachmentService(attDir, new AttachmentRepository(db), monitoring)
      const cpService = new CheckpointService(new CheckpointRepository(db), monitoring, attService)

      // Seed >3.2 MB SQLite data so export spans multiple 3MB Base64 chunks without '=' padding corruption
      const largeNote = 'M22_STREAM_CHECK_'.repeat(200)
      const insertStmt = db.prepare(
        'INSERT INTO checkpoints (id, content, created_at, updated_at) VALUES (?, ?, ?, ?)'
      )
      const nowIso = new Date().toISOString()
      const seedTx = db.transaction(() => {
        for (let i = 0; i < 1100; i++) {
          insertStmt.run(`cp-bulk-${i}`, `${i}:${largeNote}`, nowIso, nowIso)
        }
      })
      seedTx()

      const expectedAttBytes = new Map<string, Buffer>()
      for (let i = 0; i < 25; i++) {
        const png = Buffer.concat([
          VALID_PNG_BYTES,
          Buffer.from(`PAYLOAD_${i}_`.repeat(400), 'utf8')
        ])
        const created = await cpService.createCheckpoint(`Multi-att checkpoint ${i}`, [
          { type: 'image', mimeType: 'image/png', dataBase64: png.toString('base64') }
        ])
        expectedAttBytes.set(created.attachments![0].relativePath.replace(/\\/g, '/'), png)
      }

      db.pragma('wal_checkpoint(TRUNCATE)')
      const dbSizeBefore = readFileSync(dbPath).length
      expect(dbSizeBefore).toBeGreaterThan(3 * 1024 * 1024)

      const backupFile = join(tempRoot, 'multi-chunk-stream.rcbackup')
      const service = new BackupService(db, dbPath)
      mockDialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: backupFile })
      const exp = await service.exportBackup()
      expect(exp.success).toBe(true)
      expect(existsSync(backupFile)).toBe(true)

      // Wipe/replace live DB & attachments completely before restoring from streamed archive
      db.prepare('DELETE FROM checkpoints').run()
      db.pragma('wal_checkpoint(TRUNCATE)')
      rmSync(attDir, { recursive: true, force: true })

      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [backupFile] })
      const imp = await service.importBackup()
      expect(imp.success).toBe(true)
      expect(imp.checkpointsRestored).toBe(1125)
      expect(imp.attachmentsRestored).toBe(25)

      const postDb = new Database(dbPath, { readonly: true })
      expect(postDb.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }])
      expect((postDb.prepare('SELECT COUNT(*) AS c FROM checkpoints').get() as { c: number }).c).toBe(1125)
      postDb.close()

      for (const [relPath, origBytes] of expectedAttBytes.entries()) {
        const diskPath = join(attDir, relPath)
        expect(existsSync(diskPath)).toBe(true)
        expect(readFileSync(diskPath).equals(origBytes)).toBe(true)
      }
      expect(readdirSync(tempRoot).some((f) => f.endsWith('.tmp'))).toBe(false)
    }, 30000)
  })

  describe('H. M23 Cache Integrity, Media Protocol Containment & Archive Extension Hardening', () => {
    it('enforces pipe helper SHA-256 verification, recovers on tampered/missing metadata, cleans temp files, and fails closed without compiler', async () => {
      const isolatedCache = join(tempRoot, 'pipe-helper-cache')
      const exePath = await ensurePipeSecurityHelperExe({ cacheDir: isolatedCache })
      const metaPath = `${exePath}.sha256`

      expect(existsSync(exePath)).toBe(true)
      expect(existsSync(metaPath)).toBe(true)
      expect(verifyCachedHelperBinary(exePath, metaPath)).toBe(true)
      expect(readdirSync(isolatedCache).some((f) => f.endsWith('.cs'))).toBe(false)

      // Tamper cached binary bytes -> verify check fails and recompiles clean valid binary
      writeFileSync(exePath, Buffer.from('NOT_A_VALID_PE_BINARY_PAYLOAD'))
      expect(verifyCachedHelperBinary(exePath, metaPath)).toBe(false)
      const recoveredExe = await ensurePipeSecurityHelperExe({ cacheDir: isolatedCache })
      expect(recoveredExe).toBe(exePath)
      expect(verifyCachedHelperBinary(recoveredExe, metaPath)).toBe(true)

      // Remove sidecar metadata -> unverified binary must NOT be trusted and must recompile cleanly
      rmSync(metaPath, { force: true })
      expect(verifyCachedHelperBinary(exePath, metaPath)).toBe(false)
      const reVerifiedExe = await ensurePipeSecurityHelperExe({ cacheDir: isolatedCache })
      expect(verifyCachedHelperBinary(reVerifiedExe, metaPath)).toBe(true)

      // Missing compiler + disabled fallback -> fails closed with zero orphan temp files
      const emptyCache = join(tempRoot, 'pipe-helper-no-compiler')
      await expect(
        ensurePipeSecurityHelperExe({
          cacheDir: emptyCache,
          cscPath: join(tempRoot, 'missing-csc.exe'),
          disablePowerShellFallback: true
        })
      ).rejects.toThrow(/compiler unavailable/i)
      expect(readdirSync(emptyCache).some((f) => f.endsWith('.cs') || f.endsWith('.exe'))).toBe(false)
    }, 60000)

    it('supports AttachmentService getAttachmentFilePath relativePath verification and blocks drive-relative/ADS/executable archive paths', async () => {
      monitoring.startMonitoring()
      const attDir = join(tempRoot, 'attachments')
      const attSvc = new AttachmentService(attDir, new AttachmentRepository(db), monitoring)
      const cpSvc = new CheckpointService(new CheckpointRepository(db), monitoring, attSvc)

      const cp = await cpSvc.createCheckpoint('Media containment check', [
        { type: 'image', mimeType: 'image/png', dataBase64: VALID_PNG_BYTES.toString('base64') }
      ])
      const att = cp.attachments![0]
      const fileInfo = attSvc.getAttachmentFilePath(att.id)
      expect(fileInfo).not.toBeNull()
      expect(fileInfo!.relativePath).toBe(att.relativePath)
      // Mirrors main/index.ts resumecue-media:// re-verification using relativePath
      expect(attSvc.resolveSecurePath(fileInfo!.relativePath)).toBe(fileInfo!.fullPath)

      // Block Windows drive-relative paths & NTFS Alternate Data Streams
      expect(() => attSvc.resolveSecurePath('C:relative.png')).toThrow(/traversal/i)
      expect(() => attSvc.resolveSecurePath('screenshots/file.png:Zone.Identifier')).toThrow(/traversal/i)

      // Block executable/script extensions in archive restore
      const service = new BackupService(db, dbPath)
      const exePayload = Buffer.from('MZ_EXECUTABLE_BLOCKED')
      const exeSha = createHash('sha256').update(exePayload).digest('hex')
      const exeArch = buildValidArchiveFromDb(db, dbPath, [
        {
          relativePath: 'screenshots/dropper.exe',
          dataBase64: exePayload.toString('base64'),
          sha256: exeSha,
          sizeBytes: exePayload.length
        }
      ])
      archiveFilesToClean.push(exeArch.filePath)
      mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [exeArch.filePath] })
      const impRes = await service.importBackup()
      expect(impRes.success).toBe(false)
      expect(impRes.errorCode).toBe('INVALID_ATTACHMENT_PATH')
    })
  })
})
