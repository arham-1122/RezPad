import React, { useState } from 'react'
import { Checkpoint } from '../../../shared/types'
import { ClockIcon, EditIcon, TrashIcon, EyeIcon, MicIcon, ImageIcon } from './Icons'
import { formatLocalDateTime, formatRelativeTime } from '../utils/dateFormat'
import { deriveCheckpointHeading } from '../utils/checkpointHeading'
import { AudioPlayer } from './AudioPlayer'
import { ScreenshotLightbox } from './ScreenshotLightbox'

interface CheckpointCardProps {
  checkpoint: Checkpoint
  onView: (checkpoint: Checkpoint) => void
  onEdit: (checkpoint: Checkpoint) => void
  onDelete: (checkpoint: Checkpoint) => void
  isMonitoringActive: boolean
}

export const CheckpointCard: React.FC<CheckpointCardProps> = ({
  checkpoint,
  onView,
  onEdit,
  onDelete,
  isMonitoringActive
}) => {
  const [lightboxTarget, setLightboxTarget] = useState<{
    src: string
    attachmentId: string
  } | null>(null)
  const isUpdated = checkpoint.updatedAt !== checkpoint.createdAt

  const audioAttachments = (checkpoint.attachments || []).filter((a) => a.type === 'audio')
  const imageAttachments = (checkpoint.attachments || []).filter((a) => a.type === 'image')
  const derived = deriveCheckpointHeading(
    checkpoint.content,
    audioAttachments.length,
    imageAttachments.length
  )

  return (
    <>
      <div className="checkpoint-card" onClick={() => onView(checkpoint)}>
        <div className="checkpoint-card-header">
          <div className="checkpoint-time-meta">
            <ClockIcon size={14} />
            <span className="relative-time" title={formatLocalDateTime(checkpoint.createdAt)}>
              {formatRelativeTime(checkpoint.createdAt)}
            </span>
            <span className="exact-time">• {formatLocalDateTime(checkpoint.createdAt)}</span>
            {isUpdated && <span className="badge-edited">Edited</span>}

            {/* Media Attachment Indicators */}
            {audioAttachments.length > 0 && (
              <span className="badge-media audio" title="Contains voice note">
                <MicIcon size={12} />
                <span>Voice Note</span>
              </span>
            )}
            {imageAttachments.length > 0 && (
              <span className="badge-media image" title="Contains screenshot">
                <ImageIcon size={12} />
                <span>
                  {imageAttachments.length > 1
                    ? `${imageAttachments.length} Screenshots`
                    : 'Screenshot'}
                </span>
              </span>
            )}
          </div>

          <div className="checkpoint-card-actions" onClick={(e) => e.stopPropagation()}>
            <button
              className="icon-action-btn"
              title="View full checkpoint"
              onClick={() => onView(checkpoint)}
              aria-label="View checkpoint"
            >
              <EyeIcon size={14} />
            </button>

            <button
              className={`icon-action-btn ${!isMonitoringActive ? 'disabled' : ''}`}
              title={
                isMonitoringActive
                  ? 'Edit checkpoint'
                  : 'Session monitoring must be enabled to edit checkpoints'
              }
              onClick={() => {
                if (isMonitoringActive) {
                  onEdit(checkpoint)
                }
              }}
              disabled={!isMonitoringActive}
              aria-label="Edit checkpoint"
            >
              <EditIcon size={14} />
            </button>

            <button
              className="icon-action-btn danger"
              title="Delete checkpoint (Allowed when monitoring is OFF)"
              onClick={() => onDelete(checkpoint)}
              aria-label="Delete checkpoint"
            >
              <TrashIcon size={14} />
            </button>
          </div>
        </div>

        <div className="checkpoint-card-body">
          <h3 className={`checkpoint-card-heading ${derived.isPlaceholder ? 'placeholder' : ''}`}>
            <button
              type="button"
              className="checkpoint-card-title-btn"
              onClick={(e) => {
                e.stopPropagation()
                onView(checkpoint)
              }}
              title={derived.heading}
            >
              {derived.heading}
            </button>
          </h3>

          {derived.bodyPreview && (
            <p className="checkpoint-card-text">{derived.bodyPreview}</p>
          )}

          {/* Inline Audio Player for Quick Playback */}
          {audioAttachments.length > 0 && (
            <div
              className="card-audio-section"
              onClick={(e) => e.stopPropagation()}
            >
              <AudioPlayer
                attachmentId={audioAttachments[0].id}
                durationMs={audioAttachments[0].durationMs}
                title="Voice Note"
              />
            </div>
          )}

          {/* Inline Screenshot Previews */}
          {imageAttachments.length > 0 && (
            <div
              className="card-screenshot-gallery"
              onClick={(e) => e.stopPropagation()}
            >
              {imageAttachments.map((imgAtt, idx) => (
                <button
                  key={imgAtt.id}
                  type="button"
                  className="card-screenshot-thumb"
                  onClick={() =>
                    setLightboxTarget({
                      src: `resumecue-media://attachment/${imgAtt.id}`,
                      attachmentId: imgAtt.id
                    })
                  }
                  title="Click to view full screenshot"
                  aria-label={`View screenshot ${idx + 1} in lightbox`}
                >
                  <img
                    src={`resumecue-media://attachment/${imgAtt.id}`}
                    alt={`Checkpoint screenshot ${idx + 1}`}
                    className="card-screenshot-img"
                    onError={(e) => {
                      const img = e.currentTarget
                      if (img.dataset.fallbackTried) return
                      img.dataset.fallbackTried = '1'
                      // Fallback to data URL retrieval if protocol is blocked
                      if (window.resumeCue?.getAttachmentData) {
                        window.resumeCue.getAttachmentData(imgAtt.id).then((resp) => {
                          if (resp) {
                            img.src = `data:${resp.mimeType};base64,${resp.dataBase64}`
                          }
                        }).catch(() => {})
                      }
                    }}
                  />
                  <span className="card-screenshot-overlay" aria-hidden="true">
                    <EyeIcon size={12} />
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <ScreenshotLightbox
        isOpen={Boolean(lightboxTarget)}
        onClose={() => setLightboxTarget(null)}
        imageSrc={lightboxTarget?.src}
        attachmentId={lightboxTarget?.attachmentId}
        title="Checkpoint Screenshot"
      />
    </>
  )
}
