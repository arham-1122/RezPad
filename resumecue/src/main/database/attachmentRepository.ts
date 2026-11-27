import Database from 'better-sqlite3'
import { CheckpointAttachment } from '../../shared/types'

export class AttachmentRepository {
  private db: Database.Database

  constructor(db: Database.Database) {
    this.db = db
  }

  /**
   * Persists a new attachment record associated with a checkpoint.
   */
  public create(attachment: CheckpointAttachment): CheckpointAttachment {
    const stmt = this.db.prepare(`
      INSERT INTO attachments (
        id,
        checkpoint_id,
        type,
        mime_type,
        relative_path,
        file_size_bytes,
        duration_ms,
        created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `)

    stmt.run(
      attachment.id,
      attachment.checkpointId,
      attachment.type,
      attachment.mimeType,
      attachment.relativePath,
      attachment.fileSizeBytes,
      attachment.durationMs,
      attachment.createdAt
    )

    return attachment
  }

  /**
   * Finds an individual attachment by its unique ID.
   */
  public findById(id: string): CheckpointAttachment | null {
    if (!id || typeof id !== 'string') return null

    const stmt = this.db.prepare(`
      SELECT
        id,
        checkpoint_id AS checkpointId,
        type,
        mime_type AS mimeType,
        relative_path AS relativePath,
        file_size_bytes AS fileSizeBytes,
        duration_ms AS durationMs,
        created_at AS createdAt
      FROM attachments
      WHERE id = ?
    `)

    const row = stmt.get(id) as CheckpointAttachment | undefined
    return row || null
  }

  /**
   * Retrieves all attachments for a specific checkpoint, ordered by creation time.
   */
  public findByCheckpointId(checkpointId: string): CheckpointAttachment[] {
    if (!checkpointId || typeof checkpointId !== 'string') return []

    const stmt = this.db.prepare(`
      SELECT
        id,
        checkpoint_id AS checkpointId,
        type,
        mime_type AS mimeType,
        relative_path AS relativePath,
        file_size_bytes AS fileSizeBytes,
        duration_ms AS durationMs,
        created_at AS createdAt
      FROM attachments
      WHERE checkpoint_id = ?
      ORDER BY created_at ASC
    `)

    return stmt.all(checkpointId) as CheckpointAttachment[]
  }

  /**
   * Deletes a single attachment by ID. Returns boolean indicating success.
   */
  public delete(id: string): boolean {
    if (!id || typeof id !== 'string') return false

    const stmt = this.db.prepare(`
      DELETE FROM attachments
      WHERE id = ?
    `)

    const result = stmt.run(id)
    return result.changes > 0
  }

  /**
   * Deletes all attachments for a checkpoint and returns the deleted records so
   * underlying physical files can be deleted.
   */
  public deleteByCheckpointId(checkpointId: string): CheckpointAttachment[] {
    if (!checkpointId || typeof checkpointId !== 'string') return []

    const existing = this.findByCheckpointId(checkpointId)
    if (existing.length === 0) return []

    const stmt = this.db.prepare(`
      DELETE FROM attachments
      WHERE checkpoint_id = ?
    `)

    stmt.run(checkpointId)
    return existing
  }
}

