import { describe, it, expect } from 'vitest'
import { validateBooleanPayload } from '../src/main/ipc/monitoringIpc'
import {
  validateCheckpointContent,
  validateCheckpointId,
  validateUpdateCheckpointPayload
} from '../src/main/ipc/checkpointIpc'
import { validateActivityFilter } from '../src/main/ipc/activityIpc'

describe('Milestone 1 & 2: IPC Security & Payload Validation', () => {
  describe('Monitoring IPC Validation', () => {
    it('accepts valid boolean true and false', () => {
      expect(validateBooleanPayload(true)).toBe(true)
      expect(validateBooleanPayload(false)).toBe(false)
    })

    it('rejects null and undefined payloads', () => {
      expect(() => validateBooleanPayload(null)).toThrow(TypeError)
      expect(() => validateBooleanPayload(undefined)).toThrow(TypeError)
    })

    it('rejects non-boolean payloads', () => {
      expect(() => validateBooleanPayload('true')).toThrow(TypeError)
      expect(() => validateBooleanPayload(1)).toThrow(TypeError)
      expect(() => validateBooleanPayload({ enabled: true })).toThrow(TypeError)
    })
  })

  describe('Checkpoint Content Validation', () => {
    it('accepts valid string content and trims it', () => {
      expect(validateCheckpointContent('  Fixing login bug  ')).toBe('Fixing login bug')
    })

    it('rejects non-string content payloads', () => {
      expect(() => validateCheckpointContent(null)).toThrow(TypeError)
      expect(() => validateCheckpointContent(12345)).toThrow(TypeError)
      expect(() => validateCheckpointContent({ text: 'bug' })).toThrow(TypeError)
    })

    it('rejects empty or whitespace-only content payloads', () => {
      expect(() => validateCheckpointContent('')).toThrow(/cannot be empty/)
      expect(() => validateCheckpointContent('   \n\t ')).toThrow(/cannot be empty/)
    })
  })

  describe('Checkpoint ID Validation', () => {
    it('accepts valid non-empty string ID', () => {
      expect(validateCheckpointId('uuid-1234')).toBe('uuid-1234')
    })

    it('rejects empty or non-string IDs', () => {
      expect(() => validateCheckpointId('')).toThrow(TypeError)
      expect(() => validateCheckpointId('   ')).toThrow(TypeError)
      expect(() => validateCheckpointId(null)).toThrow(TypeError)
      expect(() => validateCheckpointId(123)).toThrow(TypeError)
    })
  })

  describe('Update Checkpoint Payload Validation', () => {
    it('accepts valid update payload object', () => {
      const payload = { id: 'uuid-1', content: 'Updated content' }
      const validated = validateUpdateCheckpointPayload(payload)
      expect(validated).toEqual({ id: 'uuid-1', content: 'Updated content' })
    })

    it('rejects invalid or missing properties', () => {
      expect(() => validateUpdateCheckpointPayload(null)).toThrow(TypeError)
      expect(() => validateUpdateCheckpointPayload('string')).toThrow(TypeError)
      expect(() => validateUpdateCheckpointPayload({ id: 'uuid-1' })).toThrow(TypeError)
      expect(() => validateUpdateCheckpointPayload({ content: 'test' })).toThrow(TypeError)
      expect(() => validateUpdateCheckpointPayload({ id: 'uuid-1', content: '' })).toThrow(
        /cannot be empty/
      )
    })
  })

  describe('Milestone 3: Activity Filter IPC Validation', () => {
    it('accepts undefined and null as no-op filter', () => {
      expect(validateActivityFilter(undefined)).toBeUndefined()
      expect(validateActivityFilter(null)).toBeUndefined()
    })

    it('accepts valid sourceType and limit', () => {
      expect(validateActivityFilter({ sourceType: 'desktop' })).toEqual({
        sourceType: 'desktop'
      })
      expect(validateActivityFilter({ sourceType: 'browser', limit: 20 })).toEqual({
        sourceType: 'browser',
        limit: 20
      })
    })

    it('rejects invalid sourceType values', () => {
      // @ts-expect-error Intentional invalid runtime payload test
      expect(() => validateActivityFilter({ sourceType: 'mobile' })).toThrow(TypeError)
      // @ts-expect-error Intentional invalid runtime payload test
      expect(() => validateActivityFilter({ sourceType: 123 })).toThrow(TypeError)
    })

    it('rejects negative or non-integer limits', () => {
      // @ts-expect-error Intentional invalid runtime payload test
      expect(() => validateActivityFilter({ limit: -5 })).toThrow(TypeError)
      // @ts-expect-error Intentional invalid runtime payload test
      expect(() => validateActivityFilter({ limit: 0 })).toThrow(TypeError)
      // @ts-expect-error Intentional invalid runtime payload test
      expect(() => validateActivityFilter({ limit: '10' })).toThrow(TypeError)
    })

    it('rejects non-object filter payloads', () => {
      expect(() => validateActivityFilter('filter')).toThrow(TypeError)
      expect(() => validateActivityFilter(1234)).toThrow(TypeError)
    })
  })
})
