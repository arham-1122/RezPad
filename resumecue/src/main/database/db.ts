import Database from 'better-sqlite3'
import { join } from 'path'
import { mkdirSync } from 'fs'
import { runMigrations } from './migrations'
import { resolveUserDataDir } from '../utils/appPaths'

export class DatabaseManager {
  private _db: Database.Database | null = null
  private _dbPath: string

  constructor(customPath?: string) {
    if (customPath) {
      this._dbPath = customPath
    } else {
      // Must be created inside pinned userData directory (%APPDATA%\ResumeCue on Windows).
      // Never store user data inside the source-code project directory.
      const userDataDir = resolveUserDataDir()
      mkdirSync(userDataDir, { recursive: true })
      this._dbPath = join(userDataDir, 'resumecue.db')
    }
  }

  public get dbPath(): string {
    return this._dbPath
  }

  public initialize(): Database.Database {
    if (!this._db) {
      try {
        this._db = new Database(this._dbPath)
        this._db.pragma('busy_timeout = 5000')
        this._db.pragma('foreign_keys = ON')
        this._db.pragma('journal_mode = WAL')
        runMigrations(this._db, this._dbPath)
      } catch (error) {
        console.error(`Failed to initialize database at ${this._dbPath}:`, error)
        throw error
      }
    }
    return this._db
  }

  public getDatabase(): Database.Database {
    if (!this._db) {
      return this.initialize()
    }
    return this._db
  }

  public close(): void {
    if (this._db && this._db.open) {
      this._db.close()
      this._db = null
    }
  }
}

// Singleton database manager instance for the Electron main process
let defaultInstance: DatabaseManager | null = null

export function getDatabaseManager(): DatabaseManager {
  if (!defaultInstance) {
    defaultInstance = new DatabaseManager()
  }
  return defaultInstance
}
