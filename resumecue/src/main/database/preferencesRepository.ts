import Database from 'better-sqlite3'

export class PreferencesRepository {
  private db: Database.Database

  constructor(db: Database.Database) {
    this.db = db
  }

  /**
   * Retrieves a typed preference value, returning defaultValue if unset.
   */
  public getPreference<T>(key: string, defaultValue: T): T {
    try {
      const stmt = this.db.prepare(`
        SELECT value FROM user_preferences WHERE key = ?
      `)
      const row = stmt.get(key) as { value: string } | undefined
      if (!row || row.value === undefined) {
        return defaultValue
      }
      return JSON.parse(row.value) as T
    } catch {
      return defaultValue
    }
  }

  /**
   * Persists a typed preference value locally.
   */
  public setPreference<T>(key: string, value: T): void {
    const updatedAt = new Date().toISOString()
    const serialized = JSON.stringify(value)

    const stmt = this.db.prepare(`
      INSERT INTO user_preferences (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `)

    stmt.run(key, serialized, updatedAt)
  }

  /**
   * Retrieves all stored preferences as a key-value dictionary.
   */
  public getAllPreferences(): Record<string, unknown> {
    try {
      const stmt = this.db.prepare(`SELECT key, value FROM user_preferences`)
      const rows = stmt.all() as Array<{ key: string; value: string }>
      const result: Record<string, unknown> = {}
      for (const row of rows) {
        try {
          result[row.key] = JSON.parse(row.value)
        } catch {
          result[row.key] = row.value
        }
      }
      return result
    } catch {
      return {}
    }
  }
}

