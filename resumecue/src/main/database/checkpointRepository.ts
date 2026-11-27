import Database from 'better-sqlite3'
import { randomUUID } from 'crypto'
import { Checkpoint, CheckpointAttachment } from '../../shared/types'

export class CheckpointRepository {
  private db: Database.Database

  constructor(db: Database.Database) {
    this.db = db
  }

  public getDatabase(): Database.Database {
    return this.db
  }

  /**
   * Hydrates attachment arrays for a batch of checkpoints in one bounded query.
   */
  private hydrateAttachments(rows: Checkpoint[]): Checkpoint[] {
    if (rows.length === 0) return []

    const cpIds = rows.map((r) => r.id)
    const placeholders = cpIds.map(() => '?').join(',')
    const attachStmt = this.db.prepare(`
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
      WHERE checkpoint_id IN (${placeholders})
      ORDER BY created_at ASC
    `)

    const allAttachments = attachStmt.all(...cpIds) as CheckpointAttachment[]
    const attachMap = new Map<string, CheckpointAttachment[]>()
    for (const att of allAttachments) {
      if (!attachMap.has(att.checkpointId)) {
        attachMap.set(att.checkpointId, [])
      }
      attachMap.get(att.checkpointId)!.push(att)
    }

    for (const cp of rows) {
      cp.attachments = attachMap.get(cp.id) || []
      cp.workSessionId = cp.workSessionId ?? null
    }

    return rows
  }

  /**
   * Creates and persists a new text or multi-modal checkpoint.
   * If allowEmptyContent is true (i.e. at least one valid attachment is attached),
   * blank content is permitted. Otherwise rejects empty/whitespace-only content.
   */
  public create(
    content: string,
    options?: { allowEmptyContent?: boolean; workSessionId?: string | null }
  ): Checkpoint {
    const trimmed = content ? content.trim() : ''
    if (!trimmed && !options?.allowEmptyContent) {
      throw new Error('Checkpoint content cannot be empty or whitespace-only')
    }

    const id = randomUUID()
    const nowIso = new Date().toISOString() // UTC ISO 8601
    const workSessionId = options?.workSessionId ?? null

    const stmt = this.db.prepare(`
      INSERT INTO checkpoints (id, content, created_at, updated_at, work_session_id)
      VALUES (?, ?, ?, ?, ?)
    `)

    stmt.run(id, trimmed, nowIso, nowIso, workSessionId)

    return {
      id,
      content: trimmed,
      createdAt: nowIso,
      updatedAt: nowIso,
      workSessionId,
      attachments: []
    }
  }

  /**
   * Fetches saved checkpoints, sorted newest first by creation timestamp,
   * including their associated attachments. Supports pagination to prevent unbounded heap allocation.
   */
  public findAll(options?: { limit?: number; offset?: number }): Checkpoint[] {
    const hasLimit = typeof options?.limit === 'number' && options.limit > 0
    const limit = hasLimit ? options!.limit! : 1000
    const offset = typeof options?.offset === 'number' && options.offset >= 0 ? options!.offset! : 0

    let rows: Checkpoint[]
    if (hasLimit || offset > 0) {
      const stmt = this.db.prepare(`
        SELECT
          id,
          content,
          created_at AS createdAt,
          updated_at AS updatedAt,
          work_session_id AS workSessionId
        FROM checkpoints
        ORDER BY created_at DESC, rowid DESC
        LIMIT ? OFFSET ?
      `)
      rows = stmt.all(limit, offset) as Checkpoint[]
    } else {
      const stmt = this.db.prepare(`
        SELECT
          id,
          content,
          created_at AS createdAt,
          updated_at AS updatedAt,
          work_session_id AS workSessionId
        FROM checkpoints
        ORDER BY created_at DESC, rowid DESC
      `)
      rows = stmt.all() as Checkpoint[]
    }

    return this.hydrateAttachments(rows)
  }

  /**
   * Fetches checkpoints created within a bounded UTC ISO window (indexed range scan).
   */
  public findInWindow(startIso: string, endIso: string, limit: number = 50): Checkpoint[] {
    const safeLimit = Math.min(Math.max(limit, 1), 200)
    const stmt = this.db.prepare(`
      SELECT
        id,
        content,
        created_at AS createdAt,
        updated_at AS updatedAt,
        work_session_id AS workSessionId
      FROM checkpoints
      WHERE created_at >= ? AND created_at <= ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `)
    const rows = stmt.all(startIso, endIso, safeLimit) as Checkpoint[]
    return this.hydrateAttachments(rows)
  }

  /**
   * Fetches checkpoints explicitly linked to a reconstructed work session ID.
   */
  public findByWorkSessionId(workSessionId: string, limit: number = 50): Checkpoint[] {
    if (!workSessionId || typeof workSessionId !== 'string') return []
    const safeLimit = Math.min(Math.max(limit, 1), 200)
    const stmt = this.db.prepare(`
      SELECT
        id,
        content,
        created_at AS createdAt,
        updated_at AS updatedAt,
        work_session_id AS workSessionId
      FROM checkpoints
      WHERE work_session_id = ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `)
    const rows = stmt.all(workSessionId, safeLimit) as Checkpoint[]
    return this.hydrateAttachments(rows)
  }

  /**
   * Returns total count of checkpoints in database.
   */
  public count(): number {
    const stmt = this.db.prepare('SELECT COUNT(*) AS count FROM checkpoints')
    const row = stmt.get() as { count: number }
    return row ? row.count : 0
  }

  /**
   * Finds an individual checkpoint by its unique ID, including attachments.
   */
  public findById(id: string): Checkpoint | null {
    if (!id || typeof id !== 'string') {
      return null
    }

    const stmt = this.db.prepare(`
      SELECT
        id,
        content,
        created_at AS createdAt,
        updated_at AS updatedAt,
        work_session_id AS workSessionId
      FROM checkpoints
      WHERE id = ?
    `)

    const row = stmt.get(id) as Checkpoint | undefined
    if (!row) return null

    row.workSessionId = row.workSessionId ?? null

    const attachStmt = this.db.prepare(`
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

    row.attachments = attachStmt.all(id) as CheckpointAttachment[]
    return row
  }

  /**
   * Updates an existing checkpoint's text content and refreshes updated_at.
   */
  public update(
    id: string,
    content: string,
    options?: { allowEmptyContent?: boolean }
  ): Checkpoint {
    if (!id || typeof id !== 'string') {
      throw new Error('Invalid checkpoint ID provided for update')
    }

    const trimmed = content ? content.trim() : ''
    if (!trimmed && !options?.allowEmptyContent) {
      throw new Error('Checkpoint content cannot be empty or whitespace-only')
    }

    const nowIso = new Date().toISOString() // UTC ISO 8601

    const stmt = this.db.prepare(`
      UPDATE checkpoints
      SET content = ?, updated_at = ?
      WHERE id = ?
    `)

    const result = stmt.run(trimmed, nowIso, id)
    if (result.changes === 0) {
      throw new Error(`Checkpoint with id "${id}" not found`)
    }

    const updated = this.findById(id)
    if (!updated) {
      throw new Error(`Failed to retrieve updated checkpoint "${id}"`)
    }

    return updated
  }

  /**
   * Permanently deletes a checkpoint by ID.
   */
  public delete(id: string): boolean {
    if (!id || typeof id !== 'string') {
      return false
    }

    const stmt = this.db.prepare(`
      DELETE FROM checkpoints
      WHERE id = ?
    `)

    const result = stmt.run(id)
    return result.changes > 0
  }
}
