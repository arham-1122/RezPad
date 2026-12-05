import type Database from 'better-sqlite3'
import { join, resolve, dirname, normalize, relative, isAbsolute } from 'path'
import {
  existsSync,
  mkdirSync,
  writeFileSync,
  unlinkSync,
  readFileSync,
  renameSync,
  realpathSync,
  lstatSync,
  readdirSync
} from 'fs'
import { randomUUID } from 'crypto'
import {
  AttachmentType,
  CheckpointAttachment,
  CreateAttachmentInput,
  AttachmentDataResponse
} from '../../shared/types'
import { AttachmentRepository } from '../database/attachmentRepository'
import { getDatabaseManager } from '../database/db'
import { IMonitoringService, monitoringService } from './monitoringService'
import { resolveUserDataDir } from '../utils/appPaths'

export const MAX_AUDIO_BYTES = 50 * 1024 * 1024 // 50 MB
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024 // 25 MB

export const ALLOWED_AUDIO_MIMES = [
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/wav',
  'audio/aac',
  'audio/mpeg'
]

export const ALLOWED_IMAGE_MIMES = [
  'image/png',
  'image/jpeg',
  'image/webp'
]

/**
 * Normalizes MIME type by removing codec parameters (e.g. "audio/webm;codecs=opus" -> "audio/webm").
 */
export function getBaseMimeType(fullMime: string): string {
  if (!fullMime) return ''
  return fullMime.split(';')[0].trim().toLowerCase()
}

/**
 * Determines a safe extension from MIME type.
 */
export function getExtensionFromMime(mime: string, type: AttachmentType): string {
  const base = getBaseMimeType(mime)
  switch (base) {
    case 'audio/webm':
      return '.webm'
    case 'audio/ogg':
      return '.ogg'
    case 'audio/mp4':
      return '.mp4'
    case 'audio/wav':
      return '.wav'
    case 'audio/aac':
      return '.aac'
    case 'audio/mpeg':
      return '.mp3'
    case 'image/png':
      return '.png'
    case 'image/jpeg':
      return '.jpg'
    case 'image/webp':
      return '.webp'
    default:
      return type === 'audio' ? '.webm' : '.png'
  }
}

export class AttachmentService {
  private _baseDir: string
  private _audioDir: string
  private _screenshotDir: string
  private _stagingDir: string
  private _repository: AttachmentRepository | null = null
  private _hasCustomRepository: boolean = false
  private _cachedDb: Database.Database | null = null
  private _monitoring: IMonitoringService

  constructor(customBaseDir?: string, repository?: AttachmentRepository, monitoring?: IMonitoringService) {
    if (customBaseDir) {
      this._baseDir = customBaseDir
    } else {
      this._baseDir = join(resolveUserDataDir(), 'attachments')
    }

    this._audioDir = join(this._baseDir, 'audio')
    this._screenshotDir = join(this._baseDir, 'screenshots')
    this._stagingDir = join(this._baseDir, '.staging')

    // Ensure all directories exist
    mkdirSync(this._audioDir, { recursive: true })
    mkdirSync(this._screenshotDir, { recursive: true })
    mkdirSync(this._stagingDir, { recursive: true })

    if (repository) {
      this._repository = repository
      this._hasCustomRepository = true
    }
    this._monitoring = monitoring || monitoringService
  }

  public get baseDir(): string {
    return this._baseDir
  }

  private get repository(): AttachmentRepository {
    if (this._hasCustomRepository && this._repository) {
      return this._repository
    }
    const db = getDatabaseManager().getDatabase()
    if (!this._repository || this._cachedDb !== db) {
      this._cachedDb = db
      this._repository = new AttachmentRepository(db)
    }
    return this._repository
  }

  /**
   * Resolves and validates an absolute file path within the attachments directory,
   * strictly preventing path traversal attacks using path.relative() containment and symlink checks.
   */
  public resolveSecurePath(relativePath: string): string {
    if (!relativePath || typeof relativePath !== 'string') {
      throw new Error('Invalid relative path provided')
    }

    if (relativePath.includes('\0')) {
      throw new Error('Path traversal attack detected: null byte in path')
    }

    if (/^[a-zA-Z]:/.test(relativePath) || relativePath.startsWith('\\\\') || relativePath.startsWith('//') || relativePath.includes(':')) {
      throw new Error('Path traversal attack detected: drive, UNC, or ADS paths are not permitted')
    }

    if (isAbsolute(relativePath)) {
      throw new Error('Path traversal attack detected: absolute paths are not permitted')
    }

    const baseNormalized = resolve(this._baseDir)
    const normalized = normalize(relativePath)
    const resolved = resolve(baseNormalized, normalized)

    // Robust containment check using path.relative() instead of startsWith()
    const rel = relative(baseNormalized, resolved)
    if (rel.startsWith('..') || isAbsolute(rel) || rel === '') {
      throw new Error('Path traversal attack detected: target escapes attachments directory')
    }

    // Symbolic link / junction containment check for both existing targets and parent directories
    const realBase = existsSync(baseNormalized) ? realpathSync(baseNormalized) : baseNormalized
    const checkChain = resolved
      ? [baseNormalized, dirname(resolved), resolved]
      : [baseNormalized]
    for (const candidate of checkChain) {
      if (!existsSync(candidate)) continue
      try {
        const st = lstatSync(candidate)
        if (st.isSymbolicLink()) {
          throw new Error('Path traversal attack detected: symbolic link escapes attachments directory')
        }
        const realCandidate = realpathSync(candidate)
        const realRel = relative(realBase, realCandidate)
        if (realRel.startsWith('..') || isAbsolute(realRel)) {
          throw new Error('Path traversal attack detected: symbolic link escapes attachments directory')
        }
      } catch (err: unknown) {
        if (err instanceof Error && err.message.includes('Path traversal')) {
          throw err
        }
      }
    }

    return resolved
  }

  /**
   * Validates attachment metadata, size limits, and binary signatures before persistence.
   */
  public validateAttachment(input: CreateAttachmentInput): {
    buffer: Buffer
    baseMime: string
    subDir: 'audio' | 'screenshots'
    ext: string
  } {
    if (!input || typeof input !== 'object') {
      throw new TypeError('Invalid attachment input payload: expected object')
    }

    if (input.type !== 'audio' && input.type !== 'image') {
      throw new Error(`Unsupported attachment type: "${input.type}". Must be "audio" or "image"`)
    }

    if (!input.mimeType || typeof input.mimeType !== 'string') {
      throw new Error('Attachment mimeType is required')
    }

    const baseMime = getBaseMimeType(input.mimeType)
    if (input.type === 'audio' && !ALLOWED_AUDIO_MIMES.includes(baseMime)) {
      throw new Error(`Unsupported audio format: "${baseMime}". Allowed: ${ALLOWED_AUDIO_MIMES.join(', ')}`)
    }

    if (input.type === 'image' && !ALLOWED_IMAGE_MIMES.includes(baseMime)) {
      throw new Error(`Unsupported image format: "${baseMime}". Allowed: ${ALLOWED_IMAGE_MIMES.join(', ')}`)
    }

    if (!input.dataBase64 || typeof input.dataBase64 !== 'string') {
      throw new Error('Attachment dataBase64 is required and must be a non-empty string')
    }

    // Strip optional data URL prefix if provided (e.g. "data:image/png;base64,")
    const rawPayload = input.dataBase64.includes(',')
      ? input.dataBase64.split(',').slice(1).join(',')
      : input.dataBase64
    const cleanBase64 = rawPayload.replace(/\s+/g, '')

    if (!cleanBase64 || cleanBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleanBase64)) {
      throw new Error('Invalid base64 payload provided for attachment')
    }

    const buffer = Buffer.from(cleanBase64, 'base64')

    if (buffer.length === 0) {
      throw new Error('Attachment payload is empty (0 bytes)')
    }

    const maxLimit = input.type === 'audio' ? MAX_AUDIO_BYTES : MAX_IMAGE_BYTES
    if (buffer.length > maxLimit) {
      const maxMb = Math.round(maxLimit / (1024 * 1024))
      throw new Error(`Attachment exceeds maximum allowable size of ${maxMb}MB (received ${buffer.length} bytes)`)
    }

    // Binary file signature (magic bytes) validation — enforced identically in test and production
    this.validateMagicBytes(buffer, baseMime)

    const subDir = input.type === 'audio' ? 'audio' : 'screenshots'
    const ext = getExtensionFromMime(input.mimeType, input.type)

    return { buffer, baseMime, subDir, ext }
  }

  /**
   * Validates binary container magic bytes for all supported audio & image MIME types
   * to prevent truncated, malformed, or mislabeled executable payloads.
   */
  public validateMagicBytes(buffer: Buffer, baseMime: string, _forceCheck = false): void {
    void _forceCheck
    if (!buffer || buffer.length === 0) {
      throw new Error('Invalid attachment binary: payload cannot be empty')
    }

    if (baseMime === 'image/png') {
      if (
        buffer.length < 8 ||
        buffer[0] !== 0x89 ||
        buffer[1] !== 0x50 ||
        buffer[2] !== 0x4e ||
        buffer[3] !== 0x47 ||
        buffer[4] !== 0x0d ||
        buffer[5] !== 0x0a ||
        buffer[6] !== 0x1a ||
        buffer[7] !== 0x0a
      ) {
        throw new Error('Invalid image binary: file header does not match PNG signature')
      }
    } else if (baseMime === 'image/jpeg') {
      if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
        throw new Error('Invalid image binary: file header does not match JPEG signature')
      }
    } else if (baseMime === 'image/webp') {
      if (
        buffer.length < 12 ||
        buffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
        buffer.subarray(8, 12).toString('ascii') !== 'WEBP'
      ) {
        throw new Error('Invalid image binary: file header does not match WebP signature')
      }
    } else if (baseMime === 'audio/webm') {
      if (
        buffer.length < 4 ||
        buffer[0] !== 0x1a ||
        buffer[1] !== 0x45 ||
        buffer[2] !== 0xdf ||
        buffer[3] !== 0xa3
      ) {
        throw new Error('Invalid audio binary: file header does not match WebM EBML signature')
      }
    } else if (baseMime === 'audio/wav') {
      if (
        buffer.length < 12 ||
        buffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
        buffer.subarray(8, 12).toString('ascii') !== 'WAVE'
      ) {
        throw new Error('Invalid audio binary: file header does not match WAV RIFF/WAVE signature')
      }
    } else if (baseMime === 'audio/ogg') {
      if (buffer.length < 4 || buffer.subarray(0, 4).toString('ascii') !== 'OggS') {
        throw new Error('Invalid audio binary: file header does not match Ogg signature')
      }
    } else if (baseMime === 'audio/mp4') {
      if (buffer.length < 8 || buffer.subarray(4, 8).toString('ascii') !== 'ftyp') {
        throw new Error('Invalid audio binary: file header does not match MP4 ftyp container signature')
      }
    } else if (baseMime === 'audio/aac') {
      const isAdif = buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'ADIF'
      // ADTS sync: 12-bit 0xFFF syncword + layer bits == 00 (distinguishes AAC ADTS from MP3 frames)
      const isAdts =
        buffer.length >= 2 &&
        buffer[0] === 0xff &&
        (buffer[1] & 0xf0) === 0xf0 &&
        (buffer[1] & 0x06) === 0x00
      if (!isAdif && !isAdts) {
        throw new Error('Invalid audio binary: file header does not match AAC ADTS/ADIF signature')
      }
    } else if (baseMime === 'audio/mpeg') {
      const isId3 = buffer.length >= 3 && buffer.subarray(0, 3).toString('ascii') === 'ID3'
      // MPEG audio sync: 11-bit 0x7FF syncword + valid MPEG version (!= 01) + valid layer (!= 00)
      const isMpegFrame =
        buffer.length >= 2 &&
        buffer[0] === 0xff &&
        (buffer[1] & 0xe0) === 0xe0 &&
        (buffer[1] & 0x18) !== 0x08 &&
        (buffer[1] & 0x06) !== 0x00
      if (!isId3 && !isMpegFrame) {
        throw new Error('Invalid audio binary: file header does not match MPEG/ID3 audio signature')
      }
    } else {
      throw new Error(`Unsupported binary MIME signature validation: "${baseMime}"`)
    }
  }

  /**
   * Cleans up orphaned attachment files on disk and orphaned database records.
   */
  public cleanupOrphanedAttachments(): { deletedDiskFiles: number; deletedDbRecords: number } {
    let deletedDiskFiles = 0
    let deletedDbRecords = 0

    try {
      const db = getDatabaseManager().getDatabase()

      // 1. Delete DB attachment records whose checkpoint no longer exists
      const cleanDbStmt = db.prepare(`
        DELETE FROM attachments
        WHERE checkpoint_id NOT IN (SELECT id FROM checkpoints)
      `)
      const res = cleanDbStmt.run()
      deletedDbRecords = res.changes

      // 2. Query all known relative paths in DB
      const allRows = db.prepare('SELECT relative_path AS relativePath FROM attachments').all() as Array<{ relativePath: string }>
      const knownPaths = new Set(allRows.map((r) => normalize(r.relativePath).replace(/\\/g, '/')))

      // 3. Scan disk folders and remove unindexed files
      for (const sub of ['audio', 'screenshots'] as const) {
        const subDir = join(this._baseDir, sub)
        if (existsSync(subDir)) {
          const files = readdirSync(subDir)
          for (const file of files) {
            const rel = `${sub}/${file}`
            if (!knownPaths.has(rel)) {
              try {
                unlinkSync(join(subDir, file))
                deletedDiskFiles++
              } catch (err) {
                console.warn(`Failed to unlink orphaned file ${rel}:`, err)
              }
            }
          }
        }
      }
    } catch (err) {
      console.error('Error during orphaned attachment cleanup:', err)
    }

    return { deletedDiskFiles, deletedDbRecords }
  }

  /**
   * Saves a single attachment using safe transactional staging.
   * Checks the monitoring gate immediately before any persistence.
   */
  public saveAttachment(
    checkpointId: string,
    input: CreateAttachmentInput
  ): CheckpointAttachment {
    // PRIVACY GATE: Assert monitoring is ON before writing any media attachment
    this._monitoring.assertMonitoringGate('saveAttachment')

    if (!checkpointId || typeof checkpointId !== 'string') {
      throw new Error('Invalid checkpointId for attachment persistence')
    }

    const { buffer, baseMime, subDir, ext } = this.validateAttachment(input)

    const attachmentId = randomUUID()
    const filename = `${attachmentId}${ext}`
    const relativePath = `${subDir}/${filename}`
    const finalPath = this.resolveSecurePath(relativePath)
    const stagedPath = join(this._stagingDir, `${attachmentId}.tmp`)

    const nowIso = new Date().toISOString()
    const attachment: CheckpointAttachment = {
      id: attachmentId,
      checkpointId,
      type: input.type,
      mimeType: baseMime,
      relativePath,
      fileSizeBytes: buffer.length,
      durationMs: input.type === 'audio' ? (input.durationMs ? Math.round(input.durationMs) : null) : null,
      createdAt: nowIso
    }

    try {
      // Step 1: Stage to temporary directory
      writeFileSync(stagedPath, buffer)

      // Step 2: Atomic move into target directory
      renameSync(stagedPath, finalPath)

      // Step 3: Insert metadata into SQLite
      this.repository.create(attachment)

      return attachment
    } catch (err) {
      // Clean up staged or target file on failure
      if (existsSync(stagedPath)) {
        try {
          unlinkSync(stagedPath)
        } catch {
          // Best-effort cleanup of staged file
        }
      }
      if (existsSync(finalPath)) {
        try {
          unlinkSync(finalPath)
        } catch {
          // Best-effort cleanup of target file
        }
      }
      throw err
    }
  }

  /**
   * Retrieves an attachment by ID.
   */
  public getAttachmentById(id: string): CheckpointAttachment | null {
    return this.repository.findById(id)
  }

  /**
   * Retrieves all attachments for a given checkpoint.
   */
  public getAttachmentsByCheckpoint(checkpointId: string): CheckpointAttachment[] {
    return this.repository.findByCheckpointId(checkpointId)
  }

  /**
   * Retrieves the raw attachment binary as base64.
   * PRIVACY RULE: Permitted when monitoring is OFF (Rule 8: past attachments remain accessible).
   */
  public getAttachmentData(id: string): AttachmentDataResponse | null {
    const record = this.repository.findById(id)
    if (!record) return null

    try {
      const fullPath = this.resolveSecurePath(record.relativePath)
      if (!existsSync(fullPath)) {
        console.warn(`Attachment file missing on disk: ${fullPath}`)
        return null
      }

      const buffer = readFileSync(fullPath)
      return {
        mimeType: record.mimeType,
        dataBase64: buffer.toString('base64')
      }
    } catch (err) {
      console.error(`Error reading attachment ${id}:`, err)
      return null
    }
  }

  /**
   * Returns the secure filesystem path and validated relative path of an attachment file for local streaming.
   */
  public getAttachmentFilePath(
    id: string
  ): { fullPath: string; relativePath: string; mimeType: string } | null {
    const record = this.repository.findById(id)
    if (!record) return null

    try {
      const fullPath = this.resolveSecurePath(record.relativePath)
      if (!existsSync(fullPath)) return null
      return { fullPath, relativePath: record.relativePath, mimeType: record.mimeType }
    } catch {
      return null
    }
  }

  /**
   * Permanently deletes a single attachment from database and disk.
   */
  public deleteAttachment(id: string): boolean {
    const record = this.repository.findById(id)
    if (!record) return false

    // Delete DB record
    const deleted = this.repository.delete(id)
    if (deleted) {
      try {
        const fullPath = this.resolveSecurePath(record.relativePath)
        if (existsSync(fullPath)) {
          unlinkSync(fullPath)
        }
      } catch (err) {
        console.error(`Failed to unlink attachment file "${record.relativePath}":`, err)
      }
    }

    return deleted
  }

  /**
   * Permanently deletes all attachments for a checkpoint from database and disk.
   */
  public deleteCheckpointAttachments(checkpointId: string): void {
    const attachments = this.repository.deleteByCheckpointId(checkpointId)
    for (const record of attachments) {
      try {
        const fullPath = this.resolveSecurePath(record.relativePath)
        if (existsSync(fullPath)) {
          unlinkSync(fullPath)
        }
      } catch (err) {
        console.error(`Failed to unlink attachment file "${record.relativePath}":`, err)
      }
    }
  }
}

// Singleton instance
export const attachmentService = new AttachmentService()

