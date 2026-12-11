import React, { useState, useEffect, useRef } from 'react'
import { Checkpoint } from '../../../shared/types'
import {
  CloseIcon,
  ClockIcon,
  EditIcon,
  TrashIcon,
  CheckpointIcon,
  MicIcon,
  ImageIcon,
  MaximizeIcon
} from './Icons'
import { formatLocalDateTime } from '../utils/dateFormat'
import { useDialogFocusTrap } from '../utils/useDialogFocusTrap'
import { AudioPlayer } from './AudioPlayer'
import { ScreenshotLightbox } from './ScreenshotLightbox'

interface ViewCheckpointModalProps {
  isOpen: boolean
  checkpoint: Checkpoint | null
  onClose: () => void
  onEdit: (checkpoint: Checkpoint) => void
  onDelete: (checkpoint: Checkpoint) => void
  isMonitoringActive: boolean
}

export const ViewCheckpointModal: React.FC<ViewCheckpointModalProps> = ({
  isOpen,
  checkpoint,
  onClose,
  onEdit,
  onDelete,
  isMonitoringActive
}) => {
  const [lightboxImage, setLightboxImage] = useState<{
    src: string
    title: string
    attachmentId?: string
  } | null>(null)
  const modalCardRef = useRef<HTMLDivElement>(null)

  useDialogFocusTrap(isOpen && Boolean(checkpoint), modalCardRef, {
    paused: Boolean(lightboxImage)
  })

  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !lightboxImage) {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, lightboxImage, onClose])

  if (!isOpen || !checkpoint) return null

  const isUpdated = checkpoint.updatedAt !== checkpoint.createdAt
  const audioAttachments = (checkpoint.attachments || []).filter((a) => a.type === 'audio')
  const imageAttachments = (checkpoint.attachments || []).filter((a) => a.type === 'image')

  return (
    <>
      <div
        className="modal-backdrop"
        onClick={onClose}
        role="dialog"
        aria-modal="true"
        aria-labelledby="view-checkpoint-modal-title"
      >
        <div
          ref={modalCardRef}
          tabIndex={-1}
          className="modal-card modal-card-wide"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="modal-header">
            <div className="modal-title-with-icon">
              <div className="checkpoint-badge-icon">
                <CheckpointIcon size={18} />
              </div>
              <div>
                <h3 id="view-checkpoint-modal-title" className="modal-title">
                  Context Checkpoint
                </h3>
                <div className="modal-subtitle">Saved mental train of thought</div>
              </div>
            </div>
            <button
              type="button"
              className="modal-close-btn"
              onClick={onClose}
              aria-label="Close dialog"
            >
              <CloseIcon size={18} />
            </button>
          </div>

          <div className="modal-body">
            {/* Timestamp Meta */}
            <div className="checkpoint-view-timestamps">
              <div className="timestamp-item">
                <ClockIcon size={14} />
                <span>Created: {formatLocalDateTime(checkpoint.createdAt)}</span>
              </div>
              {isUpdated && (
                <div className="timestamp-item updated">
                  <span>Updated: {formatLocalDateTime(checkpoint.updatedAt)}</span>
                </div>
              )}
            </div>

            {/* Written Text Content */}
            {checkpoint.content ? (
              <div className="checkpoint-full-content">{checkpoint.content}</div>
            ) : (
              <div className="checkpoint-full-content empty-content-notice">
                <em>No written notes recorded for this checkpoint.</em>
              </div>
            )}

            {/* Voice Notes Section */}
            {audioAttachments.length > 0 && (
              <div className="view-modal-section">
                <div className="view-modal-section-title">
                  <MicIcon size={16} />
                  <span>Voice Memos ({audioAttachments.length})</span>
                </div>
                <div className="view-modal-audio-list">
                  {audioAttachments.map((att) => (
                    <div key={att.id} className="view-modal-audio-item">
                      <AudioPlayer
                        attachmentId={att.id}
                        durationMs={att.durationMs}
                        title={`Voice Memo (${Math.round((att.durationMs || 0) / 1000)}s)`}
                      />
                      <div className="attachment-metadata-row">
                        <span>Format: {att.mimeType}</span>
                        <span>•</span>
                        <span>Size: {Math.round(att.fileSizeBytes / 1024)} KB</span>
                        <span>•</span>
                        <span>Saved: {formatLocalDateTime(att.createdAt)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Screenshots Gallery Section */}
            {imageAttachments.length > 0 && (
              <div className="view-modal-section">
                <div className="view-modal-section-title">
                  <ImageIcon size={16} />
                  <span>Desktop Screenshots ({imageAttachments.length})</span>
                </div>
                <div className="view-modal-image-grid">
                  {imageAttachments.map((att, idx) => (
                    <button
                      key={att.id}
                      type="button"
                      className="view-modal-image-card"
                      onClick={() =>
                        setLightboxImage({
                          src: `resumecue-media://attachment/${att.id}`,
                          title: 'Desktop Screenshot',
                          attachmentId: att.id
                        })
                      }
                      title="Click to view full resolution in lightbox"
                      aria-label={`View screenshot ${idx + 1} in lightbox`}
                    >
                      <div className="view-modal-image-wrap">
                        <img
                          src={`resumecue-media://attachment/${att.id}`}
                          alt={`Screenshot attachment ${idx + 1}`}
                          className="view-modal-image"
                          onError={(e) => {
                            const img = e.currentTarget
                            if (img.dataset.fallbackTried) return
                            img.dataset.fallbackTried = '1'
                            if (window.resumeCue?.getAttachmentData) {
                              window.resumeCue.getAttachmentData(att.id).then((resp) => {
                                if (resp) {
                                  img.src = `data:${resp.mimeType};base64,${resp.dataBase64}`
                                }
                              }).catch(() => {})
                            }
                          }}
                        />
                        <div className="view-modal-image-overlay" aria-hidden="true">
                          <MaximizeIcon size={16} />
                          <span>Full Screen</span>
                        </div>
                      </div>
                      <div className="attachment-metadata-row">
                        <span>{att.mimeType.replace('image/', '').toUpperCase()} Image</span>
                        <span>•</span>
                        <span>{Math.round(att.fileSizeBytes / 1024)} KB</span>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="modal-footer">
            <button
              type="button"
              className="btn btn-outline-danger"
              onClick={() => {
                onClose()
                onDelete(checkpoint)
              }}
            >
              <TrashIcon size={14} />
              <span>Delete Checkpoint</span>
            </button>

            <div style={{ display: 'flex', gap: '8px' }}>
              <button type="button" className="btn btn-secondary" onClick={onClose}>
                Close
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!isMonitoringActive}
                title={
                  isMonitoringActive
                    ? 'Edit checkpoint content'
                    : 'Monitoring must be enabled to edit checkpoints'
                }
                onClick={() => {
                  onClose()
                  onEdit(checkpoint)
                }}
              >
                <EditIcon size={14} />
                <span>{isMonitoringActive ? 'Edit Checkpoint' : 'Edit (Requires Monitoring)'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Lightbox for Full-Size Screenshot */}
      <ScreenshotLightbox
        isOpen={Boolean(lightboxImage)}
        onClose={() => setLightboxImage(null)}
        imageSrc={lightboxImage?.src || null}
        attachmentId={lightboxImage?.attachmentId}
        title={lightboxImage?.title}
      />
    </>
  )
}
