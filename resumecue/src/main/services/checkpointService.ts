import type Database from 'better-sqlite3'
import { Checkpoint, CreateAttachmentInput } from '../../shared/types'
import { CheckpointRepository } from '../database/checkpointRepository'
import { ActivityRepository } from '../database/activityRepository'
import { InterruptionRepository } from '../database/interruptionRepository'
import { getDatabaseManager } from '../database/db'
import { IMonitoringService, monitoringService } from './monitoringService'
import { AttachmentService, attachmentService } from './attachmentService'
import { sessionReconstructionService } from './sessionReconstructionService'

/**
 * CheckpointService coordinates business logic, database persistence,
 * attachments management, and strict Privacy Gatekeeper enforcement for all checkpoint operations.
 */
export class CheckpointService {
  private _repository: CheckpointRepository | null = null
  private _hasCustomRepository: boolean = false
  private _cachedDb: Database.Database | null = null
  private _attachmentService: AttachmentService
  private _monitoring: IMonitoringService

  constructor(
    repository?: CheckpointRepository,
    monitoring?: IMonitoringService,
    attachments?: AttachmentService
  ) {
    if (repository) {
      this._repository = repository
      this._hasCustomRepository = true
    }
    this._monitoring = monitoring || monitoringService
    this._attachmentService = attachments || attachmentService
  }

  private get repository(): CheckpointRepository {
    if (this._hasCustomRepository && this._repository) {
      return this._repository
    }
    const db = getDatabaseManager().getDatabase()
    if (!this._repository || this._cachedDb !== db) {
      this._cachedDb = db
      this._repository = new CheckpointRepository(db)
    }
    return this._repository
  }

  /**
   * Creates a new checkpoint with optional multi-modal attachments (audio notes, screenshots).
   *
   * Compatibility & Rules:
   * - Text-only: content non-empty, attachments empty.
   * - Voice-only: content empty, >=1 audio attachment.
   * - Screenshot-only: content empty, >=1 image attachment.
   * - Text + voice / screenshot: content non-empty, >=1 attachment.
   * - Blank text is permitted ONLY when at least one valid attachment exists.
   *
   * PRIVACY RULE: Requires active monitoring session. Checked immediately before writing.
   */
  public async createCheckpoint(
    content: string,
    attachments?: CreateAttachmentInput[]
  ): Promise<Checkpoint> {
    this._monitoring.assertMonitoringGate('createCheckpoint')

    const trimmed = content ? content.trim() : ''
    const hasAttachments = Boolean(attachments && attachments.length > 0)

    if (!trimmed && !hasAttachments) {
      throw new Error(
        'Checkpoint must have either a written description, a voice note, or a screenshot attachment.'
      )
    }

    // Pre-validate all attachments BEFORE inserting base checkpoint record into SQLite
    if (hasAttachments && attachments) {
      for (const attInput of attachments) {
        this._attachmentService.validateAttachment(attInput)
      }
    }

    // Determine active reconstructed work session ID (best-effort) using shared lookup policy
    // so checkpoint links match long continuous sessions reconstructed during recovery.
    let workSessionId: string | null = null
    try {
      const repoWithDb = this.repository as unknown as {
        getDatabase?: () => import('better-sqlite3').Database
      }
      if (typeof repoWithDb.getDatabase === 'function') {
        const db = repoWithDb.getDatabase()
        workSessionId = sessionReconstructionService.findActiveWorkSessionId(
          new ActivityRepository(db),
          new InterruptionRepository(db),
          new Date().toISOString()
        )
      }
    } catch {
      // Never block checkpoint creation if optional session tagging encounters missing tables in isolated unit tests
      workSessionId = null
    }

    // Step 1: Create base checkpoint record
    const createdCheckpoint = this.repository.create(trimmed, {
      allowEmptyContent: hasAttachments,
      workSessionId
    })

    // Step 2: Save attachments transactionally
    if (hasAttachments && attachments) {
      const savedAttachmentIds: string[] = []
      try {
        for (const attInput of attachments) {
          const savedAtt = this._attachmentService.saveAttachment(
            createdCheckpoint.id,
            attInput
          )
          savedAttachmentIds.push(savedAtt.id)
        }
      } catch (err) {
        // Rollback on any attachment failure: clean up saved attachments and base record
        this._attachmentService.deleteCheckpointAttachments(createdCheckpoint.id)
        this.repository.delete(createdCheckpoint.id)
        throw err
      }
    }

    const complete = this.repository.findById(createdCheckpoint.id)
    if (!complete) {
      throw new Error(`Failed to load newly created checkpoint "${createdCheckpoint.id}"`)
    }
    return complete
  }

  /**
   * Retrieves saved checkpoints (newest first) with their attachments.
   * PRIVACY RULE: Permitted when monitoring is OFF (Product Rule 8: past checkpoints remain accessible).
   */
  public async getCheckpoints(options?: { limit?: number; offset?: number }): Promise<Checkpoint[]> {
    return this.repository.findAll(options)
  }

  /**
   * Retrieves an individual checkpoint by ID with its attachments.
   * PRIVACY RULE: Permitted when monitoring is OFF.
   */
  public async getCheckpointById(id: string): Promise<Checkpoint | null> {
    return this.repository.findById(id)
  }

  /**
   * Updates an existing checkpoint's text description and/or attachments.
   * PRIVACY RULE: Requires active monitoring session. Checked immediately before writing.
   */
  public async updateCheckpoint(
    id: string,
    content: string,
    addAttachments?: CreateAttachmentInput[],
    removeAttachmentIds?: string[]
  ): Promise<Checkpoint> {
    this._monitoring.assertMonitoringGate('updateCheckpoint')

    const existing = this.repository.findById(id)
    if (!existing) {
      throw new Error(`Checkpoint with id "${id}" not found`)
    }

    const currentAttachments = existing.attachments || []
    const existingAttachmentIds = new Set(currentAttachments.map((a) => a.id))
    const filteredRemoveIds = (removeAttachmentIds || []).filter((attId) =>
      existingAttachmentIds.has(attId)
    )
    const removeSet = new Set(filteredRemoveIds)
    const remainingCount =
      currentAttachments.filter((a) => !removeSet.has(a.id)).length +
      (addAttachments ? addAttachments.length : 0)

    const trimmed = content ? content.trim() : ''
    if (!trimmed && remainingCount === 0) {
      throw new Error(
        'Checkpoint must have either a written description or at least one attachment.'
      )
    }

    // Pre-validate all new attachments BEFORE mutating DB or deleting existing attachments
    if (addAttachments && addAttachments.length > 0) {
      for (const attInput of addAttachments) {
        this._attachmentService.validateAttachment(attInput)
      }
    }

    // Step 1: Update text content
    this.repository.update(id, trimmed, {
      allowEmptyContent: remainingCount > 0
    })

    // Step 2: Remove specified attachments belonging to this checkpoint
    if (filteredRemoveIds.length > 0) {
      for (const attId of filteredRemoveIds) {
        this._attachmentService.deleteAttachment(attId)
      }
    }

    // Step 3: Add new attachments
    if (addAttachments && addAttachments.length > 0) {
      for (const attInput of addAttachments) {
        this._attachmentService.saveAttachment(id, attInput)
      }
    }

    const updated = this.repository.findById(id)
    if (!updated) {
      throw new Error(`Failed to retrieve updated checkpoint "${id}"`)
    }
    return updated
  }

  /**
   * Permanently deletes a checkpoint and cascades deletion to all attached audio/image files.
   * PRIVACY RULE: Permitted when monitoring is OFF (Rule 5 & Rule 8).
   */
  public async deleteCheckpoint(id: string): Promise<boolean> {
    // Delete all attachment files from disk and DB
    this._attachmentService.deleteCheckpointAttachments(id)
    // Delete checkpoint record from DB
    return this.repository.delete(id)
  }
}

// Singleton checkpoint service instance
export const checkpointService = new CheckpointService()
