import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { join } from 'path'
import { tmpdir } from 'os'
import { unlinkSync, existsSync, mkdirSync } from 'fs'
import { randomUUID } from 'crypto'
import { CheckpointRepository } from '../src/main/database/checkpointRepository'
import { runMigrations } from '../src/main/database/migrations'
import { CheckpointService } from '../src/main/services/checkpointService'
import {
  MonitoringService,
  PrivacyGateError
} from '../src/main/services/monitoringService'

describe('Milestone 2: Privacy Gatekeeper Enforcement & Checkpoint Operations', () => {
  let tempDbPath: string
  let db: Database.Database
  let repository: CheckpointRepository
  let monitoring: MonitoringService
  let service: CheckpointService

  beforeEach(() => {
    const tempDir = join(tmpdir(), 'resumecue-privacy-test')
    mkdirSync(tempDir, { recursive: true })
    tempDbPath = join(tempDir, `test-privacy-${randomUUID()}.db`)

    db = new Database(tempDbPath)
    runMigrations(db)
    repository = new CheckpointRepository(db)

    // Fresh isolated monitoring service for each test
    monitoring = new MonitoringService()
    service = new CheckpointService(repository, monitoring)
  })

  afterEach(() => {
    if (db && db.open) {
      db.close()
    }
    if (existsSync(tempDbPath)) {
      try {
        unlinkSync(tempDbPath)
      } catch {
        // Ignore file locks on Windows
      }
    }
  })

  it('1. Monitoring defaults to OFF', () => {
    expect(monitoring.isMonitoringActive()).toBe(false)
    expect(monitoring.getStatus().enabled).toBe(false)
  })

  it('2. Creating a checkpoint while monitoring is OFF is rejected', async () => {
    expect(monitoring.isMonitoringActive()).toBe(false)

    await expect(
      service.createCheckpoint('Attempted checkpoint while monitoring is off')
    ).rejects.toThrowError(PrivacyGateError)

    // Verify nothing was written to the database
    expect(repository.findAll().length).toBe(0)
  })

  it('3. Editing and saving a checkpoint while monitoring is OFF is rejected', async () => {
    // Seed a checkpoint directly through repository or while ON
    monitoring.startMonitoring()
    const seeded = await service.createCheckpoint('Original content')
    monitoring.stopMonitoring()

    expect(monitoring.isMonitoringActive()).toBe(false)

    await expect(
      service.updateCheckpoint(seeded.id, 'Illegal modification while OFF')
    ).rejects.toThrowError(PrivacyGateError)

    // Verify database content remained untouched
    const unchanged = repository.findById(seeded.id)
    expect(unchanged?.content).toBe('Original content')
  })

  it('4. Listing checkpoints while monitoring is OFF works smoothly', async () => {
    // Seed records
    monitoring.startMonitoring()
    await service.createCheckpoint('Context Item 1')
    await service.createCheckpoint('Context Item 2')
    monitoring.stopMonitoring()

    expect(monitoring.isMonitoringActive()).toBe(false)

    // Listing must succeed even though monitoring is OFF
    const checkpoints = await service.getCheckpoints()
    expect(checkpoints.length).toBe(2)
    expect(checkpoints[0].content).toBe('Context Item 2')
    expect(checkpoints[1].content).toBe('Context Item 1')
  })

  it('5. Reading an individual checkpoint by ID while monitoring is OFF works', async () => {
    monitoring.startMonitoring()
    const seeded = await service.createCheckpoint('Detailed recovery cue')
    monitoring.stopMonitoring()

    expect(monitoring.isMonitoringActive()).toBe(false)

    const fetched = await service.getCheckpointById(seeded.id)
    expect(fetched).not.toBeNull()
    expect(fetched?.id).toBe(seeded.id)
    expect(fetched?.content).toBe('Detailed recovery cue')
  })

  it('6. Deleting a checkpoint while monitoring is OFF works', async () => {
    monitoring.startMonitoring()
    const seeded = await service.createCheckpoint('To be deleted while monitoring is OFF')
    monitoring.stopMonitoring()

    expect(monitoring.isMonitoringActive()).toBe(false)

    // Deletion must succeed when monitoring is OFF (Privacy Rule 5)
    const deleteResult = await service.deleteCheckpoint(seeded.id)
    expect(deleteResult).toBe(true)

    // Verify record is gone
    const fetched = await service.getCheckpointById(seeded.id)
    expect(fetched).toBeNull()
  })

  it('7. Creating and editing checkpoints while monitoring is ON works', async () => {
    monitoring.startMonitoring()
    expect(monitoring.isMonitoringActive()).toBe(true)

    // Create works
    const created = await service.createCheckpoint('Work in progress on payment gateway')
    expect(created.id).toBeDefined()
    expect(created.content).toBe('Work in progress on payment gateway')

    // Edit works
    const updated = await service.updateCheckpoint(
      created.id,
      'Work in progress on payment gateway - completed stripe webhook handling'
    )
    expect(updated.content).toBe(
      'Work in progress on payment gateway - completed stripe webhook handling'
    )
  })

  it('8. Direct calls cannot bypass the privacy gate immediately before write', async () => {
    expect(monitoring.isMonitoringActive()).toBe(false)

    // Multiple direct attempts without monitoring must all fail
    await expect(service.createCheckpoint('Bypass attempt 1')).rejects.toThrow(PrivacyGateError)
    await expect(service.createCheckpoint('Bypass attempt 2')).rejects.toThrow(PrivacyGateError)

    expect(repository.findAll().length).toBe(0)
  })
})

