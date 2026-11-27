import Database from 'better-sqlite3'
import { copyFileSync, existsSync } from 'fs'

/**
 * Creates a safety backup of the database file before executing schema migrations.
 */
function backupDatabaseFile(dbPath: string): void {
  try {
    if (dbPath && dbPath !== ':memory:' && existsSync(dbPath)) {
      const backupPath = `${dbPath}.bak`
      copyFileSync(dbPath, backupPath)
    }
  } catch (err) {
    console.warn('[ResumeCue Database] Pre-migration backup warning:', err)
  }
}

/**
 * Checks whether a given column exists in a table.
 */
function columnExists(db: Database.Database, table: string, column: string): boolean {
  const columns = db.pragma(`table_info(${table})`) as Array<{ name: string }>
  return columns.some((col) => col.name.toLowerCase() === column.toLowerCase())
}

/**
 * Executes schema migrations using SQLite's PRAGMA user_version.
 * Guarantees idempotency and safe evolution across application milestones.
 */
export function runMigrations(db: Database.Database, dbFilePath?: string): void {
  // Enable WAL mode for high performance and concurrency
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')

  const versionRow = db.prepare('PRAGMA user_version').get() as { user_version: number }
  const currentVersion = versionRow ? versionRow.user_version : 0

  // Create a database backup before advancing versions
  if (currentVersion > 0 && currentVersion < 5 && dbFilePath) {
    backupDatabaseFile(dbFilePath)
  }

  // Migration 1: Checkpoints Table (Milestone 2)
  if (currentVersion < 1) {
    const migration1 = db.transaction(() => {
      db.prepare(`
        CREATE TABLE IF NOT EXISTS checkpoints (
          id TEXT PRIMARY KEY,
          content TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `).run()

      db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_checkpoints_created_at
        ON checkpoints (created_at DESC)
      `).run()

      db.pragma('user_version = 1')
    })

    migration1()
  }

  // Migration 2: Activity Sessions Table (Milestone 3)
  if (currentVersion < 2) {
    const migration2 = db.transaction(() => {
      db.prepare(`
        CREATE TABLE IF NOT EXISTS activity_sessions (
          id TEXT PRIMARY KEY,
          source_type TEXT NOT NULL,         -- 'desktop' or 'browser'
          application_name TEXT,            -- e.g. 'Visual Studio Code'
          process_name TEXT,                -- e.g. 'Code.exe'
          process_id INTEGER,               -- e.g. 14220
          executable_path TEXT,             -- e.g. 'C:\\...\\Code.exe'
          window_title TEXT,                -- active window title
          browser_name TEXT,                -- e.g. 'Google Chrome'
          tab_title TEXT,                   -- active tab title
          url TEXT,                         -- sanitized URL (no query/hash)
          started_at TEXT NOT NULL,         -- UTC ISO 8601
          ended_at TEXT,                    -- UTC ISO 8601
          created_at TEXT NOT NULL          -- UTC ISO 8601
        )
      `).run()

      db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_activity_sessions_started_at
        ON activity_sessions (started_at DESC)
      `).run()

      db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_activity_sessions_source_type
        ON activity_sessions (source_type)
      `).run()

      db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_activity_sessions_created_at
        ON activity_sessions (created_at DESC)
      `).run()

      db.pragma('user_version = 2')
    })

    migration2()
  }

  // Migration 3: Attachments Table (Milestone 4)
  if (currentVersion < 3) {
    const migration3 = db.transaction(() => {
      db.prepare(`
        CREATE TABLE IF NOT EXISTS attachments (
          id TEXT PRIMARY KEY,
          checkpoint_id TEXT NOT NULL,
          type TEXT NOT NULL,               -- 'audio' or 'image'
          mime_type TEXT NOT NULL,          -- e.g. 'audio/webm', 'image/png'
          relative_path TEXT NOT NULL,      -- e.g. 'audio/<uuid>.webm'
          file_size_bytes INTEGER NOT NULL,
          duration_ms INTEGER,              -- nullable, recording duration in ms
          created_at TEXT NOT NULL,         -- UTC ISO 8601
          FOREIGN KEY (checkpoint_id) REFERENCES checkpoints(id) ON DELETE CASCADE
        )
      `).run()

      db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_attachments_checkpoint_id
        ON attachments (checkpoint_id)
      `).run()

      db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_attachments_created_at
        ON attachments (created_at DESC)
      `).run()

      db.pragma('user_version = 3')
    })

    migration3()
  }

  // Migration 4: Interruption Periods, Crash Recovery & User Preferences (Milestone 5)
  if (currentVersion < 4) {
    const migration4 = db.transaction(() => {
      // 1. Interruption Periods table
      db.prepare(`
        CREATE TABLE IF NOT EXISTS interruption_periods (
          id TEXT PRIMARY KEY,
          reason TEXT NOT NULL,             -- 'idle', 'locked', 'suspend'
          started_at TEXT NOT NULL,         -- UTC ISO 8601
          ended_at TEXT,                    -- UTC ISO 8601
          duration_ms INTEGER,              -- Duration away in milliseconds
          created_at TEXT NOT NULL          -- UTC ISO 8601
        )
      `).run()

      db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_interruption_periods_started_at
        ON interruption_periods (started_at DESC)
      `).run()

      // 2. Add last_seen_at and ended_reason columns to activity_sessions if not existing
      if (!columnExists(db, 'activity_sessions', 'last_seen_at')) {
        db.prepare(`ALTER TABLE activity_sessions ADD COLUMN last_seen_at TEXT`).run()
      }

      if (!columnExists(db, 'activity_sessions', 'ended_reason')) {
        db.prepare(`ALTER TABLE activity_sessions ADD COLUMN ended_reason TEXT`).run()
      }

      // 3. User Preferences table for persisting settings locally
      db.prepare(`
        CREATE TABLE IF NOT EXISTS user_preferences (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `).run()

      // 4. Crash Recovery: Cleanly finalize any orphaned sessions from unexpected shutdown
      db.prepare(`
        UPDATE activity_sessions
        SET ended_at = COALESCE(last_seen_at, started_at),
            ended_reason = 'crash_recovery'
        WHERE ended_at IS NULL
      `).run()

      db.pragma('user_version = 4')
    })

    migration4()
  }

  // Migration 5: Context Recovery Persistence & Scalability Indexes (Milestone 9)
  if (currentVersion < 5) {
    const migration5 = db.transaction(() => {
      if (!columnExists(db, 'interruption_periods', 'ended_reason')) {
        db.prepare(`ALTER TABLE interruption_periods ADD COLUMN ended_reason TEXT`).run()
      }
      if (!columnExists(db, 'interruption_periods', 'dismissed_at')) {
        db.prepare(`ALTER TABLE interruption_periods ADD COLUMN dismissed_at TEXT`).run()
      }
      if (!columnExists(db, 'interruption_periods', 'work_session_id')) {
        db.prepare(`ALTER TABLE interruption_periods ADD COLUMN work_session_id TEXT`).run()
      }
      if (!columnExists(db, 'interruption_periods', 'excluded_items_json')) {
        db.prepare(`ALTER TABLE interruption_periods ADD COLUMN excluded_items_json TEXT`).run()
      }

      if (!columnExists(db, 'checkpoints', 'work_session_id')) {
        db.prepare(`ALTER TABLE checkpoints ADD COLUMN work_session_id TEXT`).run()
      }

      // Indexes for bounded chronological windows & recovery history at 100k+ rows
      db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_activity_sessions_source_started
        ON activity_sessions (source_type, started_at DESC)
      `).run()

      db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_activity_sessions_started_asc
        ON activity_sessions (started_at ASC)
      `).run()

      db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_checkpoints_created_asc
        ON checkpoints (created_at ASC)
      `).run()

      db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_checkpoints_work_session
        ON checkpoints (work_session_id)
      `).run()

      db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_interruption_periods_ended_at
        ON interruption_periods (ended_at)
      `).run()

      db.pragma('user_version = 5')
    })

    migration5()
  }

  // Run integrity and foreign key checks
  const integrity = db.pragma('integrity_check') as Array<{ integrity_check: string }>
  if (integrity.length > 0 && integrity[0].integrity_check !== 'ok') {
    throw new Error(`Database integrity check failed: ${JSON.stringify(integrity)}`)
  }

  const fkCheck = db.pragma('foreign_key_check') as Array<unknown>
  if (fkCheck.length > 0) {
    console.warn(`[ResumeCue Database] Foreign key violations detected: ${fkCheck.length}`)
  }
}
