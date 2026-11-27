import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { join } from 'path'
import { tmpdir } from 'os'
import { unlinkSync, existsSync, mkdirSync } from 'fs'
import { randomUUID } from 'crypto'
import { DatabaseManager } from '../src/main/database/db'
import { CheckpointRepository } from '../src/main/database/checkpointRepository'
import { runMigrations } from '../src/main/database/migrations'

describe('Milestone 2: SQLite Database & Checkpoint Repository', () => {
  let tempDbPath: string
  let db: Database.Database
  let repository: CheckpointRepository

  beforeEach(() => {
    // Generate a unique isolated temporary database file for each test
    const tempDir = join(tmpdir(), 'resumecue-test')
    mkdirSync(tempDir, { recursive: true })
    tempDbPath = join(tempDir, `test-${randomUUID()}.db`)

    db = new Database(tempDbPath)
    runMigrations(db)
    repository = new CheckpointRepository(db)
  })

  afterEach(() => {
    if (db && db.open) {
      db.close()
    }
    if (existsSync(tempDbPath)) {
      try {
        unlinkSync(tempDbPath)
      } catch {
        // Ignore file cleanup locks on Windows
      }
    }
  })

  it('1. Database initializes successfully with schema migrations', () => {
    const versionRow = db.prepare('PRAGMA user_version').get() as { user_version: number }
    expect(versionRow.user_version).toBeGreaterThanOrEqual(2)

    // Verify checkpoints table exists
    const tableInfo = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='checkpoints'")
      .get()
    expect(tableInfo).toBeDefined()
  })

  it('2. Checkpoint is saved successfully with UTC timestamps', () => {
    const content = 'Refactoring authentication middleware in authService.ts'
    const checkpoint = repository.create(content)

    expect(checkpoint.id).toBeDefined()
    expect(typeof checkpoint.id).toBe('string')
    expect(checkpoint.content).toBe(content)
    expect(checkpoint.createdAt).toBeDefined()
    expect(checkpoint.updatedAt).toBe(checkpoint.createdAt)

    // Verify in database
    const found = repository.findById(checkpoint.id)
    expect(found).not.toBeNull()
    expect(found?.content).toBe(content)
  })

  it('3. Checkpoints persist after database reopening', () => {
    const checkpoint = repository.create('Persisted context item across database restarts')

    // Close current connection
    db.close()

    // Reopen the same temporary database file
    const reopenedDb = new Database(tempDbPath)
    const reopenedRepo = new CheckpointRepository(reopenedDb)

    const found = reopenedRepo.findById(checkpoint.id)
    expect(found).not.toBeNull()
    expect(found?.id).toBe(checkpoint.id)
    expect(found?.content).toBe('Persisted context item across database restarts')

    reopenedDb.close()
  })

  it('4. Multiple checkpoints are ordered newest first', async () => {
    const cp1 = repository.create('First older task')
    await new Promise((resolve) => setTimeout(resolve, 10))
    const cp2 = repository.create('Second newer task')
    await new Promise((resolve) => setTimeout(resolve, 10))
    const cp3 = repository.create('Third newest task')

    const all = repository.findAll()
    expect(all.length).toBe(3)
    // Newest first
    expect(all[0].id).toBe(cp3.id)
    expect(all[1].id).toBe(cp2.id)
    expect(all[2].id).toBe(cp1.id)
  })

  it('5. Checkpoint editing updates content and updated_at', async () => {
    const created = repository.create('Initial draft note')
    expect(created.createdAt).toBe(created.updatedAt)

    // Small delay to ensure timestamp progression
    await new Promise((resolve) => setTimeout(resolve, 50))

    const updated = repository.update(created.id, 'Updated note with additional context')

    expect(updated.id).toBe(created.id)
    expect(updated.content).toBe('Updated note with additional context')
    expect(updated.createdAt).toBe(created.createdAt)
    expect(new Date(updated.updatedAt).getTime()).toBeGreaterThanOrEqual(
      new Date(created.updatedAt).getTime()
    )

    // Verify persistent state in DB
    const fetched = repository.findById(created.id)
    expect(fetched?.content).toBe('Updated note with additional context')
  })

  it('6. Checkpoint deletion permanently removes the record', () => {
    const cp = repository.create('Temporary checkpoint to be deleted')
    expect(repository.findById(cp.id)).not.toBeNull()

    const deleteSuccess = repository.delete(cp.id)
    expect(deleteSuccess).toBe(true)

    // Record must no longer exist
    expect(repository.findById(cp.id)).toBeNull()
    expect(repository.findAll().some((item) => item.id === cp.id)).toBe(false)
  })

  it('7. Empty or whitespace-only descriptions are strictly rejected', () => {
    expect(() => repository.create('')).toThrowError(/cannot be empty/)
    expect(() => repository.create('   ')).toThrowError(/cannot be empty/)
    expect(() => repository.create('\n\t  ')).toThrowError(/cannot be empty/)

    const cp = repository.create('Valid note')
    expect(() => repository.update(cp.id, '')).toThrowError(/cannot be empty/)
    expect(() => repository.update(cp.id, '   ')).toThrowError(/cannot be empty/)
  })

  it('8. DatabaseManager operates properly with custom paths', () => {
    const customMgr = new DatabaseManager(tempDbPath)
    expect(customMgr.dbPath).toBe(tempDbPath)
    const customDb = customMgr.getDatabase()
    expect(customDb.open).toBe(true)
    customMgr.close()
  })
})

