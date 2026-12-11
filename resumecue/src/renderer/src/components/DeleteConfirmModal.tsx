import React, { useState, useEffect, useRef } from 'react'
import { Checkpoint } from '../../../shared/types'
import { TrashIcon, CloseIcon, AlertCircleIcon } from './Icons'
import { useDialogFocusTrap } from '../utils/useDialogFocusTrap'

interface DeleteConfirmModalProps {
  isOpen: boolean
  checkpoint: Checkpoint | null
  onClose: () => void
  onConfirm: (id: string) => Promise<void>
}

export const DeleteConfirmModal: React.FC<DeleteConfirmModalProps> = ({
  isOpen,
  checkpoint,
  onClose,
  onConfirm
}) => {
  const [isDeleting, setIsDeleting] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)
  const modalCardRef = useRef<HTMLDivElement>(null)
  const cancelBtnRef = useRef<HTMLButtonElement>(null)

  useDialogFocusTrap(isOpen && Boolean(checkpoint), modalCardRef, {
    initialFocusRef: cancelBtnRef
  })

  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !isDeleting) {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, isDeleting, onClose])

  if (!isOpen || !checkpoint) return null

  const handleDelete = async (): Promise<void> => {
    try {
      setIsDeleting(true)
      setError(null)
      await onConfirm(checkpoint.id)
      onClose()
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to delete checkpoint'
      setError(msg)
    } finally {
      setIsDeleting(false)
    }
  }

  const trimmedContent = checkpoint.content.trim()
  const attachmentCount = checkpoint.attachments?.length || 0
  const snippet = trimmedContent
    ? trimmedContent.length > 120
      ? trimmedContent.slice(0, 120) + '...'
      : trimmedContent
    : attachmentCount > 0
      ? `Media-only checkpoint (${attachmentCount} attachment${attachmentCount === 1 ? '' : 's'})`
      : 'Empty checkpoint'

  return (
    <div
      className="modal-backdrop"
      onClick={onClose}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="delete-modal-title"
    >
      <div
        ref={modalCardRef}
        tabIndex={-1}
        className="modal-card modal-card-sm"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header modal-header-danger">
          <div className="modal-title-with-icon">
            <TrashIcon size={20} />
            <h3 id="delete-modal-title" className="modal-title">
              Delete Checkpoint
            </h3>
          </div>
          <button
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            disabled={isDeleting}
            aria-label="Close dialog"
          >
            <CloseIcon size={18} />
          </button>
        </div>

        <div className="modal-body">
          {error && (
            <div className="alert-box alert-danger">
              <AlertCircleIcon size={18} />
              <div className="alert-content">
                <div className="alert-text">{error}</div>
              </div>
            </div>
          )}

          <p className="modal-confirm-text">
            Are you sure you want to permanently delete this context checkpoint? This action cannot
            be undone.
          </p>

          <blockquote className="checkpoint-delete-preview">
            &ldquo;{snippet}&rdquo;
          </blockquote>

          <div className="privacy-note">
            Checkpoints remain editable and removable locally even while monitoring is OFF.
          </div>
        </div>

        <div className="modal-footer">
          <button
            ref={cancelBtnRef}
            type="button"
            className="btn btn-secondary"
            onClick={onClose}
            disabled={isDeleting}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={handleDelete}
            disabled={isDeleting}
          >
            {isDeleting ? 'Deleting...' : 'Permanently Delete'}
          </button>
        </div>
      </div>
    </div>
  )
}

