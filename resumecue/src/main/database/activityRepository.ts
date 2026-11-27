import Database from 'better-sqlite3'
import { randomUUID } from 'crypto'
import {
  ActivitySession,
  ActivityFilter,
  AnalyticsSummary,
  AppUsageStat,
  DomainUsageStat,
  DailyActivityStat
} from '../../shared/types'

/**
 * Merges overlapping or adjacent [startMs, endMs] intervals into sorted disjoint intervals
 * so concurrent desktop and browser sessions do not double-count wall-clock active duration.
 */
function mergeOverlappingIntervals(
  intervals: Array<{ startMs: number; endMs: number }>
): Array<{ startMs: number; endMs: number }> {
  if (intervals.length === 0) return []
  const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
  const merged: Array<{ startMs: number; endMs: number }> = [{ ...sorted[0] }]
  for (let i = 1; i < sorted.length; i++) {
    const current = sorted[i]
    const prev = merged[merged.length - 1]
    if (current.startMs <= prev.endMs) {
      prev.endMs = Math.max(prev.endMs, current.endMs)
    } else {
      merged.push({ ...current })
    }
  }
  return merged
}

export class ActivityRepository {
  private db: Database.Database

  constructor(db: Database.Database) {
    this.db = db
  }

  /**
   * Inserts a new activity session (desktop or browser).
   */
  public createSession(
    data: Omit<ActivitySession, 'id' | 'createdAt'>
  ): ActivitySession {
    const id = randomUUID()
    const createdAt = new Date().toISOString() // UTC ISO 8601
    const startedAt = data.startedAt || createdAt
    const lastSeenAt = data.lastSeenAt || startedAt

    const stmt = this.db.prepare(`
      INSERT INTO activity_sessions (
        id,
        source_type,
        application_name,
        process_name,
        process_id,
        executable_path,
        window_title,
        browser_name,
        tab_title,
        url,
        started_at,
        ended_at,
        created_at,
        last_seen_at,
        ended_reason
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)

    stmt.run(
      id,
      data.sourceType,
      data.applicationName || null,
      data.processName || null,
      data.processId !== undefined ? data.processId : null,
      data.executablePath || null,
      data.windowTitle || null,
      data.browserName || null,
      data.tabTitle || null,
      data.url || null,
      startedAt,
      data.endedAt || null,
      createdAt,
      lastSeenAt,
      data.endedReason || null
    )

    return {
      id,
      sourceType: data.sourceType,
      applicationName: data.applicationName || null,
      processName: data.processName || null,
      processId: data.processId !== undefined ? data.processId : null,
      executablePath: data.executablePath || null,
      windowTitle: data.windowTitle || null,
      browserName: data.browserName || null,
      tabTitle: data.tabTitle || null,
      url: data.url || null,
      startedAt: data.startedAt,
      endedAt: data.endedAt || null,
      createdAt,
      lastSeenAt,
      endedReason: data.endedReason || null
    }
  }

  /**
   * Updates the last_seen_at observation timestamp for an open session.
   */
  public updateLastSeen(id: string, lastSeenAt: string): boolean {
    if (!id) return false
    const stmt = this.db.prepare(`
      UPDATE activity_sessions
      SET last_seen_at = ?
      WHERE id = ? AND ended_at IS NULL
    `)
    const result = stmt.run(lastSeenAt, id)
    return result.changes > 0
  }

  /**
   * Finalizes an open activity session by updating its ended_at timestamp and reason.
   */
  public closeSession(id: string, endedAt: string, endedReason: string = 'normal'): boolean {
    if (!id || typeof id !== 'string') return false

    const stmt = this.db.prepare(`
      UPDATE activity_sessions
      SET ended_at = ?,
          last_seen_at = ?,
          ended_reason = COALESCE(?, ended_reason, 'normal')
      WHERE id = ? AND ended_at IS NULL
    `)

    const result = stmt.run(endedAt, endedAt, endedReason, id)
    return result.changes > 0
  }

  /**
   * Closes any orphaned open sessions (from unexpected crash/shutdown).
   */
  public recoverOrphanedSessions(): number {
    const stmt = this.db.prepare(`
      UPDATE activity_sessions
      SET ended_at = COALESCE(last_seen_at, started_at),
          ended_reason = 'crash_recovery'
      WHERE ended_at IS NULL
    `)
    const result = stmt.run()
    return result.changes
  }

  /**
   * Fetches the single most recent desktop activity session.
   */
  public findLatestDesktopSession(): ActivitySession | null {
    const stmt = this.db.prepare(`
      SELECT
        id,
        source_type AS sourceType,
        application_name AS applicationName,
        process_name AS processName,
        process_id AS processId,
        executable_path AS executablePath,
        window_title AS windowTitle,
        browser_name AS browserName,
        tab_title AS tabTitle,
        url,
        started_at AS startedAt,
        ended_at AS endedAt,
        created_at AS createdAt,
        last_seen_at AS lastSeenAt,
        ended_reason AS endedReason
      FROM activity_sessions
      WHERE source_type = 'desktop'
      ORDER BY started_at DESC
      LIMIT 1
    `)
    const row = stmt.get() as ActivitySession | undefined
    return row || null
  }

  /**
   * Fetches the single most recent browser activity session.
   */
  public findLatestBrowserSession(): ActivitySession | null {
    const stmt = this.db.prepare(`
      SELECT
        id,
        source_type AS sourceType,
        application_name AS applicationName,
        process_name AS processName,
        process_id AS processId,
        executable_path AS executablePath,
        window_title AS windowTitle,
        browser_name AS browserName,
        tab_title AS tabTitle,
        url,
        started_at AS startedAt,
        ended_at AS endedAt,
        created_at AS createdAt,
        last_seen_at AS lastSeenAt,
        ended_reason AS endedReason
      FROM activity_sessions
      WHERE source_type = 'browser'
      ORDER BY started_at DESC
      LIMIT 1
    `)
    const row = stmt.get() as ActivitySession | undefined
    return row || null
  }

  /**
   * Builds shared SQL WHERE conditions and bound parameters for ActivityFilter.
   */
  private buildFilterWhereClause(filter?: ActivityFilter): {
    whereClause: string
    params: unknown[]
  } {
    const conditions: string[] = []
    const params: unknown[] = []

    if (filter?.sourceType) {
      conditions.push('source_type = ?')
      params.push(filter.sourceType)
    }

    if (filter?.searchQuery && filter.searchQuery.trim().length > 0) {
      const term = `%${filter.searchQuery.trim()}%`
      conditions.push(
        '(application_name LIKE ? OR window_title LIKE ? OR tab_title LIKE ? OR url LIKE ?)'
      )
      params.push(term, term, term, term)
    }

    if (filter?.dateFilter === 'today') {
      const today = new Date()
      today.setHours(0, 0, 0, 0)
      const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
      conditions.push('started_at >= ? AND started_at < ?')
      params.push(today.toISOString(), tomorrow.toISOString())
    } else if (filter?.dateFilter === 'yesterday') {
      const today = new Date()
      today.setHours(0, 0, 0, 0)
      const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
      conditions.push('started_at >= ? AND started_at < ?')
      params.push(yesterday.toISOString(), today.toISOString())
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
    return { whereClause, params }
  }

  /**
   * Formats a Date as a local calendar YYYY-MM-DD key without UTC shift.
   */
  private formatLocalDateKey(date: Date): string {
    const y = date.getFullYear()
    const m = String(date.getMonth() + 1).padStart(2, '0')
    const d = String(date.getDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }

  /**
   * Fetches activity sessions with optional filtering and pagination, newest first.
   */
  public findAll(filter?: ActivityFilter): ActivitySession[] {
    const limit = filter?.limit && filter.limit > 0 ? filter.limit : 100
    const offset = filter?.offset && filter.offset > 0 ? filter.offset : 0
    const { whereClause, params } = this.buildFilterWhereClause(filter)

    const stmt = this.db.prepare(`
      SELECT
        id,
        source_type AS sourceType,
        application_name AS applicationName,
        process_name AS processName,
        process_id AS processId,
        executable_path AS executablePath,
        window_title AS windowTitle,
        browser_name AS browserName,
        tab_title AS tabTitle,
        url,
        started_at AS startedAt,
        ended_at AS endedAt,
        created_at AS createdAt,
        last_seen_at AS lastSeenAt,
        ended_reason AS endedReason
      FROM activity_sessions
      ${whereClause}
      ORDER BY started_at DESC, rowid DESC
      LIMIT ? OFFSET ?
    `)

    return stmt.all(...params, limit, offset) as ActivitySession[]
  }

  /**
   * Returns total count of activity sessions matching optional filter or sourceType string.
   */
  public count(filterOrSourceType?: ActivityFilter | string): number {
    if (typeof filterOrSourceType === 'string') {
      const stmt = this.db.prepare(
        'SELECT COUNT(*) AS count FROM activity_sessions WHERE source_type = ?'
      )
      const row = stmt.get(filterOrSourceType) as { count: number }
      return row ? row.count : 0
    }

    const { whereClause, params } = this.buildFilterWhereClause(filterOrSourceType)
    const stmt = this.db.prepare(`SELECT COUNT(*) AS count FROM activity_sessions ${whereClause}`)
    const row = stmt.get(...params) as { count: number }
    return row ? row.count : 0
  }

  /**
   * Aggregates productivity analytics, top applications, top domains, and daily trends.
   *
   * Metric semantics:
   * - todayActiveMs & dailyStats[].activeMs: wall-clock union of active intervals across desktop
   *   and browser streams (deduplicating concurrent sessions and splitting at local midnight).
   * - todaySessionsCount & todayInterruptionCount: counts of sessions active today / away
   *   periods started today (local calendar day).
   * - averageAwayDurationMs: mean duration of today's completed interruptions (`duration_ms > 0`),
   *   or 0 when no completed away periods exist today.
   * - topApplications / topDomains: cumulative per-stream focus totals across desktop apps vs
   *   browser hostnames (kept stream-separate so share percentages sum within each medium).
   */
  public getAnalyticsSummary(): AnalyticsSummary {
    const now = new Date()
    const todayLocal = new Date(now.getFullYear(), now.getMonth(), now.getDate())

    // Build 7 consecutive local calendar days: [today - 6d, ..., today]
    const dayBuckets: Array<{
      date: string
      startMs: number
      endMs: number
      activeMs: number
      checkpointCount: number
      interruptionCount: number
    }> = []

    for (let i = 6; i >= 0; i--) {
      const dayStart = new Date(
        todayLocal.getFullYear(),
        todayLocal.getMonth(),
        todayLocal.getDate() - i
      )
      const dayEnd = new Date(
        dayStart.getFullYear(),
        dayStart.getMonth(),
        dayStart.getDate() + 1
      )
      dayBuckets.push({
        date: this.formatLocalDateKey(dayStart),
        startMs: dayStart.getTime(),
        endMs: dayEnd.getTime(),
        activeMs: 0,
        checkpointCount: 0,
        interruptionCount: 0
      })
    }

    const windowStartMs = dayBuckets[0].startMs
    const windowEndMs = dayBuckets[dayBuckets.length - 1].endMs
    const windowStartIso = new Date(windowStartMs).toISOString()
    const windowEndIso = new Date(windowEndMs).toISOString()
    const todayStartIso = new Date(dayBuckets[dayBuckets.length - 1].startMs).toISOString()
    const todayEndIso = windowEndIso

    // 1. 7-Day Daily Active Time using interval-union deduplication and cross-midnight splitting
    // Unclosed sessions use COALESCE(ended_at, last_seen_at, started_at) so orphaned rows never inflate to Date.now().
    try {
      const windowSessions = this.db
        .prepare(
          `
          SELECT
            started_at AS startedAt,
            COALESCE(ended_at, last_seen_at, started_at) AS resolvedEndAt
          FROM activity_sessions
          WHERE COALESCE(ended_at, last_seen_at, started_at) >= ?
            AND started_at < ?
        `
        )
        .all(windowStartIso, windowEndIso) as Array<{
        startedAt: string
        resolvedEndAt: string
      }>

      const clippedIntervals: Array<{ startMs: number; endMs: number }> = []
      for (const s of windowSessions) {
        const startMs = Math.max(Date.parse(s.startedAt), windowStartMs)
        const endMs = Math.min(Date.parse(s.resolvedEndAt), windowEndMs)
        if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
          continue
        }
        clippedIntervals.push({ startMs, endMs })
      }

      const mergedIntervals = mergeOverlappingIntervals(clippedIntervals)
      for (const interval of mergedIntervals) {
        for (const bucket of dayBuckets) {
          const overlapStart = Math.max(interval.startMs, bucket.startMs)
          const overlapEnd = Math.min(interval.endMs, bucket.endMs)
          if (overlapEnd > overlapStart) {
            bucket.activeMs += overlapEnd - overlapStart
          }
        }
      }
    } catch (e) {
      console.error('[ActivityRepository] Failed to calculate daily activeMs:', e)
    }

    const todayActiveMs = dayBuckets[dayBuckets.length - 1].activeMs

    // 2. Today sessions count (includes sessions active/overlapping during today's local day)
    let todaySessionsCount = 0
    try {
      const row = this.db
        .prepare(
          `
          SELECT COUNT(*) AS count
          FROM activity_sessions
          WHERE COALESCE(ended_at, last_seen_at, started_at) >= ?
            AND started_at < ?
        `
        )
        .get(todayStartIso, todayEndIso) as { count: number }
      todaySessionsCount = row ? row.count : 0
    } catch (e) {
      console.error('[ActivityRepository] Failed to count today sessions:', e)
    }

    // 3. Today interruptions count & average away duration (strictly today-scoped)
    // Stays 0 when no completed away periods exist today rather than falling back to all-time history.
    let todayInterruptionCount = 0
    let averageAwayDurationMs = 0
    try {
      const row = this.db
        .prepare(
          `
          SELECT COUNT(*) AS count, AVG(CASE WHEN duration_ms > 0 THEN duration_ms END) AS avgDuration
          FROM interruption_periods
          WHERE started_at >= ? AND started_at < ?
        `
        )
        .get(todayStartIso, todayEndIso) as { count: number; avgDuration: number | null }
      if (row) {
        todayInterruptionCount = row.count
        averageAwayDurationMs = Math.round(row.avgDuration || 0)
      }
    } catch (e) {
      console.error('[ActivityRepository] Failed to calculate today interruptions:', e)
    }

    // 4. Top Desktop Applications aggregated directly in SQL
    let topApplications: AppUsageStat[] = []
    try {
      topApplications = this.db
        .prepare(
          `
          WITH app_totals AS (
            SELECT
              COALESCE(NULLIF(TRIM(application_name), ''), 'Unknown Application') AS applicationName,
              COALESCE(SUM(
                MAX(0, CAST(ROUND((julianday(COALESCE(ended_at, last_seen_at, started_at)) - julianday(started_at)) * 86400000.0) AS INTEGER))
              ), 0) AS totalDurationMs,
              COUNT(*) AS sessionCount
            FROM activity_sessions
            WHERE source_type = 'desktop' AND application_name IS NOT NULL
            GROUP BY COALESCE(NULLIF(TRIM(application_name), ''), 'Unknown Application')
          ),
          grand_total AS (
            SELECT COALESCE(SUM(totalDurationMs), 0) AS totalDesktopMs FROM app_totals
          )
          SELECT
            a.applicationName,
            a.totalDurationMs,
            a.sessionCount,
            CASE WHEN g.totalDesktopMs > 0
              THEN CAST(ROUND((a.totalDurationMs * 100.0) / g.totalDesktopMs) AS INTEGER)
              ELSE 0
            END AS percentage
          FROM app_totals a
          CROSS JOIN grand_total g
          WHERE a.totalDurationMs > 0
          ORDER BY a.totalDurationMs DESC, a.sessionCount DESC, a.applicationName ASC
          LIMIT 5
        `
        )
        .all() as AppUsageStat[]
    } catch (e) {
      console.error('[ActivityRepository] Failed to calculate topApplications:', e)
    }

    // 5. Top Browser Domains pre-aggregated per URL in SQL, folded by normalized hostname
    const topDomains: DomainUsageStat[] = []
    let totalDomainDur = 0
    try {
      const urlRows = this.db
        .prepare(
          `
          SELECT
            url,
            COALESCE(SUM(
              MAX(0, CAST(ROUND((julianday(COALESCE(ended_at, last_seen_at, started_at)) - julianday(started_at)) * 86400000.0) AS INTEGER))
            ), 0) AS totalDurationMs,
            COUNT(*) AS sessionCount
          FROM activity_sessions
          WHERE source_type = 'browser' AND url IS NOT NULL AND length(url) > 0
          GROUP BY url
        `
        )
        .all() as Array<{ url: string; totalDurationMs: number; sessionCount: number }>

      const domainMap = new Map<string, { durationMs: number; count: number }>()
      for (const row of urlRows) {
        let domain = 'other'
        try {
          const parsed = new URL(row.url)
          domain = parsed.hostname.replace(/^www\./, '') || 'other'
        } catch {
          domain = row.url.split('/')[0] || 'other'
        }
        const dur = Math.max(0, Number(row.totalDurationMs) || 0)
        if (dur <= 0) continue
        const count = Number(row.sessionCount) || 0
        const cur = domainMap.get(domain) || { durationMs: 0, count: 0 }
        cur.durationMs += dur
        cur.count += count
        domainMap.set(domain, cur)
        totalDomainDur += dur
      }

      const sortedDomains = Array.from(domainMap.entries())
        .sort((a, b) => b[1].durationMs - a[1].durationMs || b[1].count - a[1].count)
        .slice(0, 5)

      for (const [dom, data] of sortedDomains) {
        topDomains.push({
          domain: dom,
          totalDurationMs: data.durationMs,
          sessionCount: data.count,
          percentage:
            totalDomainDur > 0 ? Math.round((data.durationMs / totalDomainDur) * 100) : 0
        })
      }
    } catch (e) {
      console.error('[ActivityRepository] Failed to calculate topDomains:', e)
    }

    // 6. Populate 7-Day Checkpoints & Interruptions using local calendar buckets
    try {
      const cpRows = this.db
        .prepare(
          `SELECT created_at AS ts FROM checkpoints WHERE created_at >= ? AND created_at < ?`
        )
        .all(windowStartIso, windowEndIso) as Array<{ ts: string }>

      for (const row of cpRows) {
        const tsMs = Date.parse(row.ts)
        for (const bucket of dayBuckets) {
          if (tsMs >= bucket.startMs && tsMs < bucket.endMs) {
            bucket.checkpointCount += 1
            break
          }
        }
      }
    } catch (e) {
      console.error('[ActivityRepository] Failed to count daily checkpoints:', e)
    }

    try {
      const intRows = this.db
        .prepare(
          `SELECT started_at AS ts FROM interruption_periods WHERE started_at >= ? AND started_at < ?`
        )
        .all(windowStartIso, windowEndIso) as Array<{ ts: string }>

      for (const row of intRows) {
        const tsMs = Date.parse(row.ts)
        for (const bucket of dayBuckets) {
          if (tsMs >= bucket.startMs && tsMs < bucket.endMs) {
            bucket.interruptionCount += 1
            break
          }
        }
      }
    } catch (e) {
      console.error('[ActivityRepository] Failed to count daily interruptions:', e)
    }

    const dailyStats: DailyActivityStat[] = dayBuckets.map((b) => ({
      date: b.date,
      activeMs: b.activeMs,
      checkpointCount: b.checkpointCount,
      interruptionCount: b.interruptionCount
    }))

    return {
      todayActiveMs,
      todaySessionsCount,
      todayInterruptionCount,
      averageAwayDurationMs,
      topApplications,
      topDomains,
      dailyStats
    }
  }

  /**
   * Finds an activity session by ID.
   */
  public findById(id: string): ActivitySession | null {
    if (!id || typeof id !== 'string') return null

    const stmt = this.db.prepare(`
      SELECT
        id,
        source_type AS sourceType,
        application_name AS applicationName,
        process_name AS processName,
        process_id AS processId,
        executable_path AS executablePath,
        window_title AS windowTitle,
        browser_name AS browserName,
        tab_title AS tabTitle,
        url,
        started_at AS startedAt,
        ended_at AS endedAt,
        created_at AS createdAt,
        last_seen_at AS lastSeenAt,
        ended_reason AS endedReason
      FROM activity_sessions
      WHERE id = ?
    `)

    const row = stmt.get(id) as ActivitySession | undefined
    return row || null
  }

  /**
   * Fetches activity sessions within an indexed UTC ISO time window sorted chronologically ASC.
   * Bounded by LIMIT so even 100k+ row databases execute in sub-millisecond indexed range scans.
   */
  public findSessionsInWindow(
    windowStartIso: string,
    windowEndIso: string,
    limit: number = 500
  ): ActivitySession[] {
    const safeLimit = Math.min(Math.max(limit, 1), 2000)
    const stmt = this.db.prepare(`
      SELECT
        id,
        source_type AS sourceType,
        application_name AS applicationName,
        process_name AS processName,
        process_id AS processId,
        executable_path AS executablePath,
        window_title AS windowTitle,
        browser_name AS browserName,
        tab_title AS tabTitle,
        url,
        started_at AS startedAt,
        ended_at AS endedAt,
        created_at AS createdAt,
        last_seen_at AS lastSeenAt,
        ended_reason AS endedReason
      FROM activity_sessions
      WHERE started_at >= ? AND started_at <= ?
      ORDER BY started_at ASC
      LIMIT ?
    `)
    return stmt.all(windowStartIso, windowEndIso, safeLimit) as ActivitySession[]
  }

  /**
   * Fetches up to `limit` most recent activity sessions before `cutoffIso` within a
   * bounded lookback window, returned in ascending chronological order for session reconstruction.
   */
  public findRecentSessionsBefore(
    cutoffIso: string,
    lookbackMs: number = 12 * 60 * 60 * 1000,
    limit: number = 300
  ): ActivitySession[] {
    const cutoffMs = new Date(cutoffIso).getTime()
    const effectiveCutoffMs = Number.isNaN(cutoffMs) ? Date.now() : cutoffMs
    const lookbackStartIso = new Date(effectiveCutoffMs - Math.max(lookbackMs, 60000)).toISOString()
    const safeLimit = Math.min(Math.max(limit, 1), 1000)

    const stmt = this.db.prepare(`
      SELECT
        id,
        source_type AS sourceType,
        application_name AS applicationName,
        process_name AS processName,
        process_id AS processId,
        executable_path AS executablePath,
        window_title AS windowTitle,
        browser_name AS browserName,
        tab_title AS tabTitle,
        url,
        started_at AS startedAt,
        ended_at AS endedAt,
        created_at AS createdAt,
        last_seen_at AS lastSeenAt,
        ended_reason AS endedReason
      FROM activity_sessions
      WHERE started_at >= ? AND started_at <= ?
      ORDER BY started_at DESC
      LIMIT ?
    `)
    const rows = stmt.all(lookbackStartIso, cutoffIso, safeLimit) as ActivitySession[]
    return rows.reverse()
  }
}
