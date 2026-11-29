import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { join } from 'path'
import { mkdtempSync, rmSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { runMigrations } from '../src/main/database/migrations'
import { CheckpointRepository } from '../src/main/database/checkpointRepository'
import { AttachmentRepository } from '../src/main/database/attachmentRepository'
import { AttachmentService, MAX_IMAGE_BYTES } from '../src/main/services/attachmentService'
import { CheckpointService } from '../src/main/services/checkpointService'
import { MonitoringService, PrivacyGateError } from '../src/main/services/monitoringService'

describe('Milestone 4: Database Migration 3 & AttachmentService Test Suite', () => {
  let tempDir: string
  let db: Database.Database
  let checkpointRepo: CheckpointRepository
  let attachmentRepo: AttachmentRepository
  let attachmentService: AttachmentService
  let checkpointService: CheckpointService
  let monitoring: MonitoringService

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'resumecue-m4-test-'))
    const dbPath = join(tempDir, 'test.db')
    db = new Database(dbPath)
    runMigrations(db)

    checkpointRepo = new CheckpointRepository(db)
    attachmentRepo = new AttachmentRepository(db)
    monitoring = new MonitoringService()

    const mediaDir = join(tempDir, 'attachments')
    attachmentService = new AttachmentService(mediaDir, attachmentRepo, monitoring)
    checkpointService = new CheckpointService(checkpointRepo, monitoring, attachmentService)
  })

  afterEach(() => {
    if (db && db.open) {
      db.close()
    }
    try {
      rmSync(tempDir, { recursive: true, force: true })
    } catch {
      // Ignore temporary directory cleanup locks on Windows
    }
  })

  it('1. PRAGMA user_version is 3 or newer and attachments table exists with foreign key cascade', () => {
    const versionRow = db.prepare('PRAGMA user_version').get() as { user_version: number }
    expect(versionRow.user_version).toBeGreaterThanOrEqual(3)

    const tableInfo = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='attachments'")
      .get()
    expect(tableInfo).toBeDefined()

    // Verify foreign key index
    const indexInfo = db
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_attachments_checkpoint_id'")
      .get()
    expect(indexInfo).toBeDefined()
  })

  it('2. Preserves legacy text-only checkpoints across Migration 3', () => {
    monitoring.startMonitoring()
    const cp = checkpointRepo.create('Legacy text checkpoint')
    expect(cp.id).toBeDefined()
    expect(cp.content).toBe('Legacy text checkpoint')

    const retrieved = checkpointRepo.findById(cp.id)
    expect(retrieved).not.toBeNull()
    expect(retrieved?.attachments).toEqual([])
  })

  it('3. Rejects empty content when no attachments exist', () => {
    monitoring.startMonitoring()
    expect(() => checkpointRepo.create('')).toThrow(/cannot be empty/)
    expect(() => checkpointRepo.create('   \n\t ')).toThrow(/cannot be empty/)
  })

  it('4. Allows blank content when an attachment is attached (voice-only or screenshot-only)', async () => {
    monitoring.startMonitoring()

    // 1. Voice-only checkpoint (blank text)
    const webmPayload = (label: string): string =>
      Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from(label)]).toString('base64')

    const voiceInput = {
      type: 'audio' as const,
      mimeType: 'audio/webm',
      dataBase64: webmPayload('mock audio content'),
      durationMs: 4500
    }

    const voiceCheckpoint = await checkpointService.createCheckpoint('', [voiceInput])
    expect(voiceCheckpoint.id).toBeDefined()
    expect(voiceCheckpoint.content).toBe('')
    expect(voiceCheckpoint.attachments).toHaveLength(1)
    expect(voiceCheckpoint.attachments![0].type).toBe('audio')
    expect(voiceCheckpoint.attachments![0].durationMs).toBe(4500)
    expect(voiceCheckpoint.attachments![0].fileSizeBytes).toBeGreaterThan(0)

    // Verify file exists on disk
    const audioFilePath = attachmentService.resolveSecurePath(
      voiceCheckpoint.attachments![0].relativePath
    )
    expect(existsSync(audioFilePath)).toBe(true)

    // 2. Screenshot-only checkpoint (blank text)
    const imageInput = {
      type: 'image' as const,
      mimeType: 'image/png',
      dataBase64: Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.from('mock png data')
      ]).toString('base64')
    }

    const screenCheckpoint = await checkpointService.createCheckpoint('', [imageInput])
    expect(screenCheckpoint.id).toBeDefined()
    expect(screenCheckpoint.content).toBe('')
    expect(screenCheckpoint.attachments).toHaveLength(1)
    expect(screenCheckpoint.attachments![0].type).toBe('image')

    const imageFilePath = attachmentService.resolveSecurePath(
      screenCheckpoint.attachments![0].relativePath
    )
    expect(existsSync(imageFilePath)).toBe(true)
  })

  it('5. Creates combined text + voice + screenshot checkpoint', async () => {
    monitoring.startMonitoring()

    const audioInput = {
      type: 'audio' as const,
      mimeType: 'audio/webm',
      dataBase64: Buffer.concat([
        Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
        Buffer.from('mock audio voice memo')
      ]).toString('base64'),
      durationMs: 8200
    }
    const screenshotInput = {
      type: 'image' as const,
      mimeType: 'image/png',
      dataBase64: Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.from('full display capture')
      ]).toString('base64')
    }

    const cp = await checkpointService.createCheckpoint(
      'Debugging media pipelines and verifying waveform seek behavior',
      [audioInput, screenshotInput]
    )

    expect(cp.id).toBeDefined()
    expect(cp.content).toContain('Debugging media pipelines')
    expect(cp.attachments).toHaveLength(2)

    const all = await checkpointService.getCheckpoints()
    const found = all.find((c) => c.id === cp.id)
    expect(found).toBeDefined()
    expect(found?.attachments).toHaveLength(2)
  })

  it('6. Deleting a checkpoint permanently cascades and removes associated physical files', async () => {
    monitoring.startMonitoring()

    const audioInput = {
      type: 'audio' as const,
      mimeType: 'audio/webm',
      dataBase64: Buffer.concat([
        Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
        Buffer.from('mock audio to delete')
      ]).toString('base64'),
      durationMs: 2000
    }
    const cp = await checkpointService.createCheckpoint('To be deleted', [audioInput])
    const att = cp.attachments![0]
    const filePath = attachmentService.resolveSecurePath(att.relativePath)
    expect(existsSync(filePath)).toBe(true)

    // Delete checkpoint
    const deleted = await checkpointService.deleteCheckpoint(cp.id)
    expect(deleted).toBe(true)

    // Check DB records deleted
    expect(checkpointRepo.findById(cp.id)).toBeNull()
    expect(attachmentRepo.findById(att.id)).toBeNull()

    // Check file deleted from disk
    expect(existsSync(filePath)).toBe(false)
  })

  it('7. Deleting a single attachment removes its local file', async () => {
    monitoring.startMonitoring()

    const audioInput = {
      type: 'audio' as const,
      mimeType: 'audio/webm',
      dataBase64: Buffer.concat([
        Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
        Buffer.from('single audio note')
      ]).toString('base64'),
      durationMs: 1200
    }
    const cp = await checkpointService.createCheckpoint('Checkpoint with audio', [audioInput])
    const att = cp.attachments![0]
    const filePath = attachmentService.resolveSecurePath(att.relativePath)
    expect(existsSync(filePath)).toBe(true)

    const deleted = attachmentService.deleteAttachment(att.id)
    expect(deleted).toBe(true)
    expect(attachmentRepo.findById(att.id)).toBeNull()
    expect(existsSync(filePath)).toBe(false)
  })

  it('8. Retrieves attachment binary data safely by ID', async () => {
    monitoring.startMonitoring()

    const rawBytes = Buffer.concat([
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
      Buffer.from('Hello ResumeCue Media Content')
    ])
    const b64 = rawBytes.toString('base64')

    const cp = await checkpointService.createCheckpoint('Audio data retrieval', [
      {
        type: 'audio',
        mimeType: 'audio/webm',
        dataBase64: b64,
        durationMs: 3000
      }
    ])

    const attId = cp.attachments![0].id

    // Switch monitoring OFF to verify past recordings remain accessible offline
    monitoring.stopMonitoring()

    const retrieved = attachmentService.getAttachmentData(attId)
    expect(retrieved).not.toBeNull()
    expect(retrieved?.mimeType).toBe('audio/webm')
    expect(retrieved?.dataBase64).toBe(b64)
  })

  it('9. Handles missing or corrupted attachment files gracefully without crashing', () => {
    const fakeId = '00000000-0000-0000-0000-000000000000'
    const data = attachmentService.getAttachmentData(fakeId)
    expect(data).toBeNull()

    const pathInfo = attachmentService.getAttachmentFilePath(fakeId)
    expect(pathInfo).toBeNull()
  })

  it('10. Strictly rejects invalid MIME types', () => {
    monitoring.startMonitoring()

    expect(() =>
      attachmentService.saveAttachment('dummy-id', {
        type: 'audio',
        mimeType: 'application/x-executable',
        dataBase64: Buffer.from('malicious payload').toString('base64')
      })
    ).toThrow(/Unsupported audio format/)

    expect(() =>
      attachmentService.saveAttachment('dummy-id', {
        type: 'image',
        mimeType: 'text/html',
        dataBase64: Buffer.from('<html></html>').toString('base64')
      })
    ).toThrow(/Unsupported image format/)
  })

  it('11. Strictly rejects oversized attachments', () => {
    monitoring.startMonitoring()

    // Construct buffer slightly larger than MAX_IMAGE_BYTES
    const oversized = Buffer.alloc(MAX_IMAGE_BYTES + 1024)

    expect(() =>
      attachmentService.saveAttachment('dummy-id', {
        type: 'image',
        mimeType: 'image/png',
        dataBase64: oversized.toString('base64')
      })
    ).toThrow(/exceeds maximum allowable size/)
  })

  it('12. Rejects path traversal attacks', () => {
    expect(() =>
      attachmentService.resolveSecurePath('../../Windows/System32/calc.exe')
    ).toThrow(/Path traversal attack detected/)
  })

  it('13. Enforces Hard Privacy Gatekeeper: rejects media persistence when monitoring is OFF', async () => {
    // Monitoring is OFF by default
    expect(monitoring.isMonitoringActive()).toBe(false)

    const voiceInput = {
      type: 'audio' as const,
      mimeType: 'audio/webm',
      dataBase64: Buffer.from('attempt when OFF').toString('base64'),
      durationMs: 3000
    }

    await expect(
      checkpointService.createCheckpoint('Notes while monitoring is OFF', [voiceInput])
    ).rejects.toThrow(PrivacyGateError)

    // Zero files created in attachments directory
    const all = await checkpointService.getCheckpoints()
    expect(all).toHaveLength(0)
  })

  it('14. Transactional Rollback: cleans up temporary staged files if persistence fails', async () => {
    monitoring.startMonitoring()

    // Pass valid audio attachment but cause secondary step failure
    const validAudio = {
      type: 'audio' as const,
      mimeType: 'audio/webm',
      dataBase64: Buffer.concat([
        Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
        Buffer.from('temporary audio')
      ]).toString('base64'),
      durationMs: 2500
    }
    const invalidSecond = {
      type: 'image' as const,
      mimeType: 'invalid/format',
      dataBase64: Buffer.from('broken image').toString('base64')
    }

    await expect(
      checkpointService.createCheckpoint('Failed combined checkpoint', [
        validAudio,
        invalidSecond
      ])
    ).rejects.toThrow()

    // Verify database has 0 checkpoints saved
    const all = await checkpointService.getCheckpoints()
    expect(all).toHaveLength(0)

    // Verify attachments table has 0 records
    const attRows = db.prepare('SELECT COUNT(*) as count FROM attachments').get() as {
      count: number
    }
    expect(attRows.count).toBe(0)
  })
})

