import { ipcMain } from 'electron'
import {
  IPC_CHANNELS,
  Checkpoint,
  CreateAttachmentInput
} from '../../shared/types'
import { checkpointService } from '../services/checkpointService'
import { assertTrustedIpcSender } from './ipcSecurity'

/**
 * Validates checkpoint ID defensively.
 */
export function validateCheckpointId(idPayload: unknown): string {
  if (typeof idPayload !== 'string' || !idPayload.trim()) {
    throw new TypeError('Invalid IPC payload: "id" must be a non-empty string')
  }
  return idPayload.trim()
}

/**
 * Validates checkpoint content defensively (legacy Milestone 2 validation helper).
 */
export function validateCheckpointContent(contentPayload: unknown): string {
  if (typeof contentPayload !== 'string') {
    throw new TypeError('Invalid IPC payload: "content" must be a string')
  }
  const trimmed = contentPayload.trim()
  if (!trimmed) {
    throw new Error('Checkpoint content cannot be empty or whitespace-only')
  }
  return trimmed
}

/**
 * Validates create checkpoint payload defensively.
 * Permits empty content only when attachments are present.
 */
export function validateCreateCheckpointPayload(
  payloadOrContent: unknown,
  attachmentsArg?: unknown
): {
  content: string
  attachments?: CreateAttachmentInput[]
} {
  let content = ''
  let attachments: CreateAttachmentInput[] | undefined = undefined

  if (typeof payloadOrContent === 'string') {
    content = payloadOrContent.trim()
    if (Array.isArray(attachmentsArg)) {
      attachments = attachmentsArg
    }
  } else if (payloadOrContent && typeof payloadOrContent === 'object') {
    const obj = payloadOrContent as { content?: unknown; attachments?: unknown }
    if (typeof obj.content === 'string') {
      content = obj.content.trim()
    }
    if (Array.isArray(obj.attachments)) {
      attachments = obj.attachments as CreateAttachmentInput[]
    }
  } else {
    throw new TypeError('Invalid IPC payload: expected string or object for createCheckpoint')
  }

  const hasAttachments = Boolean(attachments && attachments.length > 0)
  if (!content && !hasAttachments) {
    throw new Error(
      'Checkpoint must contain either a written description, a voice note, or a screenshot.'
    )
  }

  return { content, attachments }
}

/**
 * Validates update checkpoint payload defensively.
 */
export function validateUpdateCheckpointPayload(
  payloadOrId: unknown,
  contentArg?: unknown,
  addAttachmentsArg?: unknown,
  removeAttachmentIdsArg?: unknown
): {
  id: string
  content: string
  addAttachments?: CreateAttachmentInput[]
  removeAttachmentIds?: string[]
} {
  // If called with a single object payload (standard IPC invoke):
  if (payloadOrId && typeof payloadOrId === 'object') {
    const obj = payloadOrId as {
      id?: unknown
      content?: unknown
      addAttachments?: unknown
      removeAttachmentIds?: unknown
    }
    const id = validateCheckpointId(obj.id)
    if (typeof obj.content !== 'string') {
      throw new TypeError('Invalid IPC payload: "content" must be a string')
    }
    const content = obj.content.trim()
    const addAttachments = Array.isArray(obj.addAttachments)
      ? (obj.addAttachments as CreateAttachmentInput[])
      : undefined
    const removeAttachmentIds = Array.isArray(obj.removeAttachmentIds)
      ? (obj.removeAttachmentIds as string[])
      : undefined

    const hasAttachments = Boolean(addAttachments && addAttachments.length > 0)
    if (!content && !hasAttachments) {
      throw new Error('Checkpoint content cannot be empty or whitespace-only')
    }

    return { id, content, addAttachments, removeAttachmentIds }
  }

  // If called with multiple arguments (id, content, ...):
  if (typeof payloadOrId === 'string' && typeof contentArg === 'string') {
    const id = validateCheckpointId(payloadOrId)
    const content = contentArg.trim()
    const addAttachments = Array.isArray(addAttachmentsArg)
      ? (addAttachmentsArg as CreateAttachmentInput[])
      : undefined
    const removeAttachmentIds = Array.isArray(removeAttachmentIdsArg)
      ? (removeAttachmentIdsArg as string[])
      : undefined

    const hasAttachments = Boolean(addAttachments && addAttachments.length > 0)
    if (!content && !hasAttachments) {
      throw new Error('Checkpoint content cannot be empty or whitespace-only')
    }

    return { id, content, addAttachments, removeAttachmentIds }
  }

  throw new TypeError('Invalid IPC payload: expected object for updateCheckpoint')
}

/**
 * Registers all secure IPC handlers for Checkpoint CRUD operations.
 * Enforces rigorous payload validation before invoking the service layer.
 */
export function registerCheckpointIpc(): void {
  // CREATE
  ipcMain.handle(
    IPC_CHANNELS.CREATE_CHECKPOINT,
    async (
      event,
      payloadOrContent: unknown,
      attachmentsArg?: unknown
    ): Promise<Checkpoint> => {
      assertTrustedIpcSender(event)
      const { content, attachments } = validateCreateCheckpointPayload(
        payloadOrContent,
        attachmentsArg
      )
      return await checkpointService.createCheckpoint(content, attachments)
    }
  )

  // READ (ALL)
  ipcMain.handle(
    IPC_CHANNELS.GET_CHECKPOINTS,
    async (event): Promise<Checkpoint[]> => {
      assertTrustedIpcSender(event)
      return await checkpointService.getCheckpoints()
    }
  )

  // READ (ONE)
  ipcMain.handle(
    IPC_CHANNELS.GET_CHECKPOINT_BY_ID,
    async (event, idPayload: unknown): Promise<Checkpoint | null> => {
      assertTrustedIpcSender(event)
      const validId = validateCheckpointId(idPayload)
      return await checkpointService.getCheckpointById(validId)
    }
  )

  // UPDATE
  ipcMain.handle(
    IPC_CHANNELS.UPDATE_CHECKPOINT,
    async (
      event,
      payloadOrId: unknown,
      contentArg?: unknown,
      addAttachmentsArg?: unknown,
      removeAttachmentIdsArg?: unknown
    ): Promise<Checkpoint> => {
      assertTrustedIpcSender(event)
      const { id, content, addAttachments, removeAttachmentIds } =
        validateUpdateCheckpointPayload(
          payloadOrId,
          contentArg,
          addAttachmentsArg,
          removeAttachmentIdsArg
        )
      return await checkpointService.updateCheckpoint(
        id,
        content,
        addAttachments,
        removeAttachmentIds
      )
    }
  )

  // DELETE
  ipcMain.handle(
    IPC_CHANNELS.DELETE_CHECKPOINT,
    async (event, idPayload: unknown): Promise<boolean> => {
      assertTrustedIpcSender(event)
      const validId = validateCheckpointId(idPayload)
      return await checkpointService.deleteCheckpoint(validId)
    }
  )
}
