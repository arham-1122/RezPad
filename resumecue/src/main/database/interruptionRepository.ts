import Database from 'better-sqlite3'
import { randomUUID } from 'crypto'
import { InterruptionPeriod } from '../../shared/types'

interface RawInterruptionRow {
  id: string
  reason: 'idle' | 'locked' | 'suspend'
  startedAt: string
  endedAt: string | null
  durationMs: number | null
  createdAt: string
  endedReason: string | null
  dismissedAt: string | null
  workSessionId: string | null
  excludedItemsJson: string | null
}

const SELECT_INTERRUPTION_COLUMNS = `
  id,
  reason,
  started_at AS startedAt,
  ended_at AS endedAt,
  duration_ms AS durationMs,
  created_at AS createdAt,
  ended_reason AS endedReason,
  dismissed_at AS dismissedAt,
  work_session_id AS workSessionId,
  excluded_items_json AS excludedItemsJson
`

const NON_GENUINE_ENDED_REASONS =
  "'app_restart', 'app_shutdown', 'monitoring_stopped', 'superseded'"

function parseExcludedItems(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
    }
  } catch {
    return []
  }
  return []
}

function mapInterruptionRow(row: RawInterruptionRow): InterruptionPeriod {
  return {
    id: row.id,
    reason: row.reason,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    durationMs: row.durationMs,
    createdAt: row.createdAt,
    endedReason: row.endedReason ?? null,
    dismissedAt: row.dismissedAt ?? null,
    workSessionId: row.workSessionId ?? null,
    excludedItemKeys: parseExcludedItems(row.excludedItemsJson)
  }
}

export class InterruptionRepository {
  private db: Database.Database

  constructor(db: Database.Database) {
    this.db = db
  }

  /**
   * Records the start of an interruption / away period.
   */
  public createPeriod(
    data:
      | 'idle'
      | 'locked'
      | 'suspend'
      | {
          reason: 'idle' | 'locked' | 'suspend'
          startedAt?: string
          workSessionId?: string | null
        }
  ): InterruptionPeriod {
    const id = randomUUID()
    const createdAt = new Date().toISOString()
    const reason = typeof data === 'string' ? data : data.reason
    const startedAt =
      typeof data === 'string'
        ? new Date().toISOString()
        : data.startedAt || new Date().toISOString()
    const workSessionId = typeof data === 'string' ? null : (data.workSessionId ?? null)

    const stmt = this.db.prepare(`
      INSERT INTO interruption_periods (
        id,
        reason,
        started_at,
        ended_at,
        duration_ms,
        created_at,
        ended_reason,
        dismissed_at,
        work_session_id,
        excluded_items_json
      )
      VALUES (?, ?, ?, NULL, NULL, ?, NULL, NULL, ?, '[]')
    `)

    stmt.run(id, reason, startedAt, createdAt, workSessionId)

    return {
      id,
      reason,
      startedAt,
      endedAt: null,
      durationMs: null,
      createdAt,
      endedReason: null,
      dismissedAt: null,
      workSessionId,
      excludedItemKeys: []
    }
  }

  /**
   * Finalizes an open away period with ended_at, calculated duration, and reason.
   */
  public closePeriod(
    id: string,
    endedAt: string,
    durationMs?: number,
    endedReason: string = 'returned'
  ): boolean {
    if (!id || typeof id !== 'string') return false

    let finalDuration = durationMs
    if (finalDuration === undefined || finalDuration === null) {
      const existing = this.db
        .prepare('SELECT started_at FROM interruption_periods WHERE id = ?')
        .get(id) as { started_at: string } | undefined
      if (existing) {
        finalDuration = Math.max(
          0,
          new Date(endedAt).getTime() - new Date(existing.started_at).getTime()
        )
      } else {
        finalDuration = 0
      }
    }

    const stmt = this.db.prepare(`
      UPDATE interruption_periods
      SET ended_at = ?, duration_ms = ?, ended_reason = ?
      WHERE id = ? AND ended_at IS NULL
    `)

    const result = stmt.run(endedAt, Math.max(0, Math.round(finalDuration)), endedReason, id)
    return result.changes > 0
  }

  /**
   * Updates/escalates the reason of an ongoing unclosed interruption period.
   * Strictly updates ONLY records where id = supplied ID AND ended_at IS NULL.
   * Returns whether a row was changed.
   */
  public updateReason(id: string, reason: 'idle' | 'locked' | 'suspend'): boolean {
    if (!id || typeof id !== 'string' || !id.trim()) return false
    if (reason !== 'idle' && reason !== 'locked' && reason !== 'suspend') return false

    const stmt = this.db.prepare(`
      UPDATE interruption_periods
      SET reason = ?
      WHERE id = ? AND ended_at IS NULL
    `)

    const result = stmt.run(reason, id.trim())
    return result.changes > 0
  }

  /**
   * Closes any unclosed away periods left open across crash or restart without
   * treating application downtime as an observed away duration.
   */
  public recoverOrphanedPeriods(reason: string = 'app_restart'): number {
    const stmt = this.db.prepare(`
      UPDATE interruption_periods
      SET ended_at = started_at,
          duration_ms = 0,
          ended_reason = ?
      WHERE ended_at IS NULL
    `)
    const result = stmt.run(reason)
    return result.changes
  }

  /**
   * Retrieves an interruption period by ID.
   */
  public findById(id: string): InterruptionPeriod | null {
    if (!id || typeof id !== 'string') return null
    const stmt = this.db.prepare(`
      SELECT ${SELECT_INTERRUPTION_COLUMNS}
      FROM interruption_periods
      WHERE id = ?
    `)
    const row = stmt.get(id) as RawInterruptionRow | undefined
    return row ? mapInterruptionRow(row) : null
  }

  /**
   * Retrieves the most recently completed genuine away/interruption period.
   */
  public findLatest(): InterruptionPeriod | null {
    const stmt = this.db.prepare(`
      SELECT ${SELECT_INTERRUPTION_COLUMNS}
      FROM interruption_periods
      WHERE ended_at IS NOT NULL
        AND (ended_reason IS NULL OR ended_reason NOT IN (${NON_GENUINE_ENDED_REASONS}))
      ORDER BY started_at DESC
      LIMIT 1
    `)

    const row = stmt.get() as RawInterruptionRow | undefined
    if (row) return mapInterruptionRow(row)

    // Fallback to latest record if only open period exists (backward compatibility)
    const fallbackStmt = this.db.prepare(`
      SELECT ${SELECT_INTERRUPTION_COLUMNS}
      FROM interruption_periods
      ORDER BY started_at DESC
      LIMIT 1
    `)
    const fallback = fallbackStmt.get() as RawInterruptionRow | undefined
    return fallback ? mapInterruptionRow(fallback) : null
  }

  /**
   * Retrieves any active unclosed interruption period (e.g. while away).
   */
  public findOpenPeriod(): InterruptionPeriod | null {
    const stmt = this.db.prepare(`
      SELECT ${SELECT_INTERRUPTION_COLUMNS}
      FROM interruption_periods
      WHERE ended_at IS NULL
      ORDER BY started_at DESC
      LIMIT 1
    `)

    const row = stmt.get() as RawInterruptionRow | undefined
    return row ? mapInterruptionRow(row) : null
  }

  /**
   * Persists a dismissal timestamp for an interruption period without deleting activity data.
   */
  public dismissPeriod(id: string, dismissedAt?: string): InterruptionPeriod | null {
    if (!id || typeof id !== 'string') return null
    const ts = dismissedAt || new Date().toISOString()
    const stmt = this.db.prepare(`
      UPDATE interruption_periods
      SET dismissed_at = COALESCE(dismissed_at, ?)
      WHERE id = ?
    `)
    const result = stmt.run(ts, id)
    if (result.changes === 0) {
      return this.findById(id)
    }
    return this.findById(id)
  }

  /**
   * Records an inaccurate or unwanted recovery item key for exclusion from a specific
   * interruption recovery view without mutating historical activity or checkpoint rows.
   */
  public excludeRecoveryItem(id: string, itemKey: string): InterruptionPeriod | null {
    if (!id || !itemKey) return null
    const tx = this.db.transaction(() => {
      const existing = this.findById(id)
      if (!existing) return null

      const current = new Set(existing.excludedItemKeys || [])
      current.add(itemKey)
      const nextJson = JSON.stringify(Array.from(current))

      this.db
        .prepare(`UPDATE interruption_periods SET excluded_items_json = ? WHERE id = ?`)
        .run(nextJson, id)

      return this.findById(id)
    })
    return tx()
  }

  /**
   * Associates a reconstructed work session ID with an interruption period.
   */
  public setWorkSessionId(id: string, workSessionId: string): void {
    if (!id || !workSessionId) return
    this.db
      .prepare(`UPDATE interruption_periods SET work_session_id = ? WHERE id = ?`)
      .run(workSessionId, id)
  }

  /**
   * Returns paginated completed interruption periods ordered newest first.
   */
  public findCompletedHistory(options?: {
    limit?: number
    offset?: number
    includeDismissed?: boolean
  }): { items: InterruptionPeriod[]; totalCount: number } {
    const limit = Math.min(Math.max(options?.limit ?? 20, 1), 100)
    const offset = Math.max(options?.offset ?? 0, 0)
    const includeDismissed = options?.includeDismissed ?? true

    const dismissedClause = includeDismissed ? '' : 'AND dismissed_at IS NULL'
    const baseWhere = `
      WHERE ended_at IS NOT NULL
        AND (ended_reason IS NULL OR ended_reason NOT IN (${NON_GENUINE_ENDED_REASONS}))
        ${dismissedClause}
    `

    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS count FROM interruption_periods ${baseWhere}`)
      .get() as { count: number }

    const rows = this.db
      .prepare(
        `
        SELECT ${SELECT_INTERRUPTION_COLUMNS}
        FROM interruption_periods
        ${baseWhere}
        ORDER BY started_at DESC
        LIMIT ? OFFSET ?
      `
      )
      .all(limit, offset) as RawInterruptionRow[]

    return {
      items: rows.map(mapInterruptionRow),
      totalCount: countRow ? countRow.count : 0
    }
  }

  /**
   * Returns list of interruption periods ordered newest first.
   */
  public findAll(limit: number = 50, offset: number = 0): InterruptionPeriod[] {
    const safeLimit = Math.min(Math.max(limit, 1), 500)
    const safeOffset = Math.max(offset, 0)
    const stmt = this.db.prepare(`
      SELECT ${SELECT_INTERRUPTION_COLUMNS}
      FROM interruption_periods
      ORDER BY started_at DESC
      LIMIT ? OFFSET ?
    `)

    const rows = stmt.all(safeLimit, safeOffset) as RawInterruptionRow[]
    return rows.map(mapInterruptionRow)
  }

  /**
   * Fetches genuine interruptions within an indexed UTC ISO time window, ordered ASC.
   */
  public findInWindow(startIso: string, endIso: string, limit: number = 100): InterruptionPeriod[] {
    const safeLimit = Math.min(Math.max(limit, 1), 500)
    const stmt = this.db.prepare(`
      SELECT ${SELECT_INTERRUPTION_COLUMNS}
      FROM interruption_periods
      WHERE started_at >= ? AND started_at <= ?
        AND (ended_reason IS NULL OR ended_reason NOT IN (${NON_GENUINE_ENDED_REASONS}))
      ORDER BY started_at ASC
      LIMIT ?
    `)
    const rows = stmt.all(startIso, endIso, safeLimit) as RawInterruptionRow[]
    return rows.map(mapInterruptionRow)
  }
}
