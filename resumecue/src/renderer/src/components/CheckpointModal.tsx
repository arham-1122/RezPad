import React, { useState, useEffect, useRef, useCallback } from 'react'
import {
  Checkpoint,
  CheckpointAttachment,
  CreateAttachmentInput
} from '../../../shared/types'
import {
  CloseIcon,
  AlertCircleIcon,
  ShieldIcon,
  MicIcon,
  MicOffIcon,
  StopIcon,
  CameraIcon,
  TrashIcon
} from './Icons'
import { AudioPlayer } from './AudioPlayer'
import { SourcePickerModal } from './SourcePickerModal'
import { ScreenshotLightbox } from './ScreenshotLightbox'
import { useDialogFocusTrap } from '../utils/useDialogFocusTrap'

interface CheckpointModalProps {
  isOpen: boolean
  onClose: () => void
  onSave: (
    content: string,
    addAttachments?: CreateAttachmentInput[],
    removeAttachmentIds?: string[]
  ) => Promise<void>
  initialCheckpoint?: Checkpoint | null
  isMonitoringActive: boolean
}

interface RecordedAudioData {
  blob: Blob
  url: string
  base64: string
  mimeType: string
  durationMs: number
}

interface PendingScreenshot {
  tempId: string
  name: string
  dataUrl: string
  base64: string
}

function getBestAudioMimeType(): string {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') {
    return 'audio/webm'
  }
  const candidateMimes = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4'
  ]
  for (const mime of candidateMimes) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime
    }
  }
  return 'audio/webm'
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => {
      const dataUrl = reader.result as string
      const base64 = dataUrl.split(',')[1] || ''
      resolve(base64)
    }
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}

function formatDurationSeconds(seconds: number): string {
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`
}

export const CheckpointModal: React.FC<CheckpointModalProps> = ({
  isOpen,
  onClose,
  onSave,
  initialCheckpoint,
  isMonitoringActive
}) => {
  const isEditing = Boolean(initialCheckpoint)
  const [content, setContent] = useState<string>('')
  const [error, setError] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false)

  // Audio Recording State
  const [recordingState, setRecordingState] = useState<
    'idle' | 'requesting' | 'recording' | 'recorded'
  >('idle')
  const [recordingDuration, setRecordingDuration] = useState<number>(0)
  const [recordedAudio, setRecordedAudio] = useState<RecordedAudioData | null>(null)
  const recordedAudioRef = useRef<RecordedAudioData | null>(null)

  // Screenshots State
  const [isSourcePickerOpen, setIsSourcePickerOpen] = useState<boolean>(false)
  const [pendingScreenshots, setPendingScreenshots] = useState<PendingScreenshot[]>([])
  const [lightboxImage, setLightboxImage] = useState<{ src: string; title: string } | null>(null)

  // Existing attachments when editing
  const [existingAttachments, setExistingAttachments] = useState<CheckpointAttachment[]>([])
  const [removeAttachmentIds, setRemoveAttachmentIds] = useState<string[]>([])
  const modalCardRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useDialogFocusTrap(isOpen, modalCardRef, {
    initialFocusRef: textareaRef,
    paused: isSourcePickerOpen || Boolean(lightboxImage)
  })

  // MediaRecorder & MediaStream references
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const audioChunksRef = useRef<Blob[]>([])
  const timerIntervalRef = useRef<NodeJS.Timeout | null>(null)
  const recordStartTimeRef = useRef<number>(0)
  const isRecordingDiscardedRef = useRef<boolean>(false)

  // Safely stop all active microphone tracks immediately
  const stopMediaStreamTracks = useCallback((): void => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop()
        } catch { /* Ignore stream cleanup failure */ }
      })
      mediaStreamRef.current = null
    }
  }, [])

  // Safely clear recording interval timer
  const clearTimer = useCallback((): void => {
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current)
      timerIntervalRef.current = null
    }
  }, [])

  // Discard recording and release mic
  const handleDiscardAudio = useCallback((): void => {
    isRecordingDiscardedRef.current = true
    clearTimer()
    audioChunksRef.current = []
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop()
      } catch { /* Ignore stream cleanup failure */ }
    }
    mediaRecorderRef.current = null
    stopMediaStreamTracks()

    if (recordedAudioRef.current?.url) {
      try {
        URL.revokeObjectURL(recordedAudioRef.current.url)
      } catch { /* Ignore stream cleanup failure */ }
    }
    recordedAudioRef.current = null
    setRecordedAudio(null)
    setRecordingState('idle')
    setRecordingDuration(0)
  }, [clearTimer, stopMediaStreamTracks])

  // Reset modal state ONLY on open/close transitions, NOT on internal state updates
  useEffect(() => {
    let active = true
    Promise.resolve().then(() => {
      if (!active) return
      if (isOpen) {
        setContent(initialCheckpoint ? initialCheckpoint.content : '')
        setError(null)
        setIsSubmitting(false)
        setRecordingState('idle')
        setRecordingDuration(0)
        if (recordedAudioRef.current?.url) {
          try {
            URL.revokeObjectURL(recordedAudioRef.current.url)
          } catch { /* Ignore stream cleanup failure */ }
        }
        recordedAudioRef.current = null
        setRecordedAudio(null)
        setPendingScreenshots([])
        setExistingAttachments(initialCheckpoint?.attachments || [])
        setRemoveAttachmentIds([])
      } else {
        handleDiscardAudio()
      }
    })
    return () => {
      active = false
    }
  }, [isOpen, initialCheckpoint, handleDiscardAudio])

  // PRIVACY RULE: If monitoring switches OFF while recording or modal is open,
  // discard all uncommitted audio and cancel pending screenshots immediately.
  useEffect(() => {
    if (!isMonitoringActive && isOpen) {
      clearTimer()
      stopMediaStreamTracks()
      let active = true
      Promise.resolve().then(() => {
        if (!active) return
        let discardedMedia = false
        if (
          recordingState === 'recording' ||
          recordingState === 'requesting' ||
          recordingState === 'recorded' ||
          recordedAudioRef.current
        ) {
          handleDiscardAudio()
          discardedMedia = true
        }
        if (pendingScreenshots.length > 0) {
          setPendingScreenshots([])
          discardedMedia = true
        }
        if (isSourcePickerOpen) {
          setIsSourcePickerOpen(false)
          discardedMedia = true
        }
        if (discardedMedia) {
          setError(
            'Privacy Gate: Uncommitted voice recordings and pending screenshots were discarded because monitoring is OFF.'
          )
        }
      })
      return () => {
        active = false
      }
    }
    return undefined
  }, [isMonitoringActive, isOpen, recordingState, pendingScreenshots.length, isSourcePickerOpen, handleDiscardAudio, clearTimer, stopMediaStreamTracks])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      isRecordingDiscardedRef.current = true
      clearTimer()
      audioChunksRef.current = []
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop()
        } catch { /* Ignore stream cleanup failure */ }
      }
      stopMediaStreamTracks()
      if (recordedAudioRef.current?.url) {
        try {
          URL.revokeObjectURL(recordedAudioRef.current.url)
        } catch { /* Ignore URL revoke failure */ }
        recordedAudioRef.current = null
      }
    }
  }, [clearTimer, stopMediaStreamTracks])

  // Escape key closes modal when idle and child overlays are closed
  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !isSubmitting && !isSourcePickerOpen && !lightboxImage) {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, isSubmitting, isSourcePickerOpen, lightboxImage, onClose])

  // Start microphone recording
  const handleStartRecording = async (): Promise<void> => {
    if (!isMonitoringActive) {
      setError('Monitoring is OFF. Voice recording cannot be initiated.')
      return
    }

    try {
      setError(null)
      isRecordingDiscardedRef.current = false
      setRecordingState('requesting')

      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Microphone capture (getUserMedia) is not supported in this runtime.')
      }

      // Request microphone ONLY (never video)
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        video: false
      })

      // Privacy boundary check: if user toggled monitoring OFF during device acquisition
      if (!isMonitoringActive) {
        stream.getTracks().forEach((track) => {
          try {
            track.stop()
          } catch { /* Ignore stream cleanup failure */ }
        })
        setRecordingState('idle')
        setError('Privacy Gate: Microphone acquisition cancelled because monitoring is OFF.')
        return
      }

      mediaStreamRef.current = stream

      const mimeType = getBestAudioMimeType()
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      mediaRecorderRef.current = recorder
      audioChunksRef.current = []

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          audioChunksRef.current.push(e.data)
        }
      }

      recorder.onerror = (e) => {
        console.error('MediaRecorder error event:', e)
        setError('Voice recording encountered an error and was stopped.')
        handleDiscardAudio()
      }

      recorder.onstop = async () => {
        clearTimer()

        if (isRecordingDiscardedRef.current) {
          audioChunksRef.current = []
          stopMediaStreamTracks()
          return
        }

        const chunks = audioChunksRef.current
        if (chunks.length === 0) {
          setError('Empty audio recording discarded.')
          setRecordingState('idle')
          stopMediaStreamTracks()
          return
        }

        const effectiveMime = recorder.mimeType || mimeType || 'audio/webm'
        const audioBlob = new Blob(chunks, { type: effectiveMime })

        if (audioBlob.size === 0) {
          setError('Recording produced 0 bytes and was discarded.')
          setRecordingState('idle')
          stopMediaStreamTracks()
          return
        }

        try {
          const base64 = await blobToBase64(audioBlob)
          if (isRecordingDiscardedRef.current) {
            return
          }
          const objectUrl = URL.createObjectURL(audioBlob)
          const totalMs = Math.max(1000, Date.now() - recordStartTimeRef.current)

          const audioData: RecordedAudioData = {
            blob: audioBlob,
            url: objectUrl,
            base64,
            mimeType: effectiveMime,
            durationMs: totalMs
          }

          recordedAudioRef.current = audioData
          setRecordedAudio(audioData)
          setRecordingState('recorded')
        } catch (err) {
          console.error('Failed to encode audio blob:', err)
          setError('Failed to process recorded audio.')
          setRecordingState('idle')
        } finally {
          // Release microphone tracks AFTER final audio processing
          stopMediaStreamTracks()
        }
      }

      // Start recording with 250ms timeslices for smooth data chunking
      recorder.start(250)
      recordStartTimeRef.current = Date.now()
      setRecordingState('recording')
      setRecordingDuration(0)

      timerIntervalRef.current = setInterval(() => {
        const elapsed = Math.floor((Date.now() - recordStartTimeRef.current) / 1000)
        setRecordingDuration(elapsed)
      }, 500)
    } catch (err: unknown) {
      stopMediaStreamTracks()
      setRecordingState('idle')
      clearTimer()

      const errObj = err as { name?: string; message?: string }
      if (errObj.name === 'NotAllowedError' || errObj.name === 'PermissionDeniedError') {
        setError('Microphone permission was denied. Please allow microphone access in Windows.')
      } else if (errObj.name === 'NotFoundError' || errObj.name === 'DevicesNotFoundError') {
        setError('No microphone device was detected on your computer.')
      } else if (errObj.name === 'NotReadableError' || errObj.name === 'TrackStartError') {
        setError('Microphone is currently in use by another application or Windows service.')
      } else {
        setError(`Failed to start microphone recording: ${errObj.message || 'Unknown error'}`)
      }
    }
  }

  // Stop recording: request buffered data and then stop
  const handleStopRecording = (): void => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      try {
        if (typeof mediaRecorderRef.current.requestData === 'function') {
          mediaRecorderRef.current.requestData()
        }
        mediaRecorderRef.current.stop()
      } catch (err) {
        console.error('Error stopping MediaRecorder:', err)
      }
    }
  }

  // Add captured screenshot
  const handleSelectScreenshotSource = (source: {
    id: string
    name: string
    dataUrl: string
  }): void => {
    const cleanBase64 = source.dataUrl.split(',')[1] || ''
    const item: PendingScreenshot = {
      tempId: `screen_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      name: source.name,
      dataUrl: source.dataUrl,
      base64: cleanBase64
    }
    setPendingScreenshots((prev) => [...prev, item])
  }

  const handleRemovePendingScreenshot = (tempId: string): void => {
    setPendingScreenshots((prev) => prev.filter((s) => s.tempId !== tempId))
  }

  const handleRemoveExistingAttachment = (attId: string): void => {
    setRemoveAttachmentIds((prev) => [...prev, attId])
  }

  // Determine form validity
  const remainingExisting = existingAttachments.filter(
    (att) => !removeAttachmentIds.includes(att.id)
  )
  const totalAttachments =
    (recordedAudio ? 1 : 0) + pendingScreenshots.length + remainingExisting.length
  const trimmedText = content.trim()
  const isFormValid = trimmedText.length > 0 || totalAttachments > 0

  // Submit Checkpoint
  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()

    if (!isFormValid) {
      setError(
        'Please enter a description or attach at least one voice note or screenshot.'
      )
      return
    }

    if (!isMonitoringActive) {
      setError(
        'Privacy Gate: Session monitoring must be ON to save or edit checkpoints.'
      )
      return
    }

    try {
      setIsSubmitting(true)
      setError(null)

      const newAttachments: CreateAttachmentInput[] = []

      // Attach voice note if recorded
      if (recordedAudio) {
        newAttachments.push({
          type: 'audio',
          mimeType: recordedAudio.mimeType,
          dataBase64: recordedAudio.base64,
          durationMs: recordedAudio.durationMs
        })
      }

      // Attach pending screenshots
      for (const shot of pendingScreenshots) {
        newAttachments.push({
          type: 'image',
          mimeType: 'image/png',
          dataBase64: shot.base64
        })
      }

      if (isEditing && initialCheckpoint) {
        await onSave(
          trimmedText,
          newAttachments.length > 0 ? newAttachments : undefined,
          removeAttachmentIds.length > 0 ? removeAttachmentIds : undefined
        )
      } else {
        await onSave(trimmedText, newAttachments.length > 0 ? newAttachments : undefined)
      }

      handleDiscardAudio()
      onClose()
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save checkpoint'
      setError(msg)
    } finally {
      setIsSubmitting(false)
    }
  }

  if (!isOpen) return null

  return (
    <>
      <div
        className="modal-backdrop"
        onClick={onClose}
        role="dialog"
        aria-modal="true"
        aria-labelledby="checkpoint-modal-title"
      >
        <div
          ref={modalCardRef}
          tabIndex={-1}
          className="modal-card modal-card-wide"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="modal-header">
            <h3 id="checkpoint-modal-title" className="modal-title">
              {isEditing ? 'Edit Context Checkpoint' : 'Create Context Checkpoint'}
            </h3>
            <button
              type="button"
              className="modal-close-btn"
              onClick={onClose}
              disabled={isSubmitting}
              aria-label="Close dialog"
            >
              <CloseIcon size={18} />
            </button>
          </div>

          <form onSubmit={handleSubmit}>
            <div className="modal-body">
              {!isMonitoringActive && (
                <div className="alert-box alert-warning">
                  <ShieldIcon size={18} />
                  <div className="alert-content">
                    <div className="alert-title">Monitoring is OFF</div>
                    <div className="alert-text">
                      Creating, editing, recording audio, or capturing screenshots requires active
                      monitoring. Enable monitoring via the top bar.
                    </div>
                  </div>
                </div>
              )}

              {error && (
                <div className="alert-box alert-danger">
                  <AlertCircleIcon size={18} />
                  <div className="alert-content">
                    <div className="alert-text">{error}</div>
                  </div>
                </div>
              )}

              {/* 1. Text Area */}
              <div className="form-group">
                <label htmlFor="checkpoint-content" className="form-label">
                  What were you working on?{' '}
                  {totalAttachments === 0 && <span className="required-star">*</span>}
                </label>
                <textarea
                  ref={textareaRef}
                  id="checkpoint-content"
                  className="form-textarea"
                  rows={4}
                  placeholder="e.g. Debugging the IPC message listener in monitoringService.ts; next step is fixing parameter types in database queries..."
                  value={content}
                  onChange={(e) => {
                    setContent(e.target.value)
                    if (error) setError(null)
                  }}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && isFormValid && isMonitoringActive && !isSubmitting) {
                      e.preventDefault()
                      e.currentTarget.form?.requestSubmit()
                    }
                  }}
                  disabled={isSubmitting}
                  autoFocus
                />
                <div className="form-hint">
                  {totalAttachments > 0
                    ? 'Written note is optional when voice recordings or screenshots are attached. Press Ctrl+Enter to save.'
                    : 'Provide a summary of your active train of thought and tasks. Press Ctrl+Enter to save.'}
                </div>
              </div>

              {/* 2. Multi-Modal Attachments Section */}
              <div className="form-group media-capture-section">
                <div className="media-section-header">
                  <span className="form-label" style={{ marginBottom: 0 }}>
                    Media Attachments
                  </span>
                  <div className="media-action-buttons">
                    {/* Voice Recording Button */}
                    {recordingState === 'idle' && !recordedAudio && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={handleStartRecording}
                        disabled={!isMonitoringActive || isSubmitting}
                        title={
                          isMonitoringActive
                            ? 'Record quick voice note'
                            : 'Monitoring must be ON to record audio'
                        }
                      >
                        <MicIcon size={14} />
                        <span>Record Voice Note</span>
                      </button>
                    )}

                    {/* Screenshot Capture Button */}
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setIsSourcePickerOpen(true)}
                      disabled={!isMonitoringActive || isSubmitting}
                      title={
                        isMonitoringActive
                          ? 'Capture screen or window screenshot'
                          : 'Monitoring must be ON to capture screenshots'
                      }
                    >
                      <CameraIcon size={14} />
                      <span>Capture Screenshot</span>
                    </button>
                  </div>
                </div>

                {/* Active Voice Recording Bar */}
                {(recordingState === 'requesting' || recordingState === 'recording') && (
                  <div className="voice-recording-banner">
                    <div className="voice-recording-live-indicator">
                      <span className="recording-pulse-dot"></span>
                      <span className="recording-label">
                        {recordingState === 'requesting'
                          ? 'Requesting microphone access...'
                          : `Recording Voice Note: ${formatDurationSeconds(recordingDuration)}`}
                      </span>
                    </div>

                    <div className="voice-recording-actions">
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={handleStopRecording}
                        title="Stop and keep recording"
                      >
                        <StopIcon size={12} />
                        <span>Stop</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={handleDiscardAudio}
                        title="Discard recording and release microphone"
                      >
                        <MicOffIcon size={12} />
                        <span>Discard</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Recorded Audio Preview */}
                {recordedAudio && (
                  <div className="media-preview-row">
                    <AudioPlayer
                      src={recordedAudio.url}
                      durationMs={recordedAudio.durationMs}
                      title={`Voice Note (${formatDurationSeconds(recordedAudio.durationMs / 1000)})`}
                      canDelete
                      onDelete={handleDiscardAudio}
                    />
                    <div className="retake-link-wrap">
                      <button
                        type="button"
                        className="text-link-btn"
                        onClick={handleDiscardAudio}
                        disabled={!isMonitoringActive}
                      >
                        Retake voice note
                      </button>
                    </div>
                  </div>
                )}

                {/* Existing Attachments (When editing) */}
                {remainingExisting.length > 0 && (
                  <div className="existing-attachments-wrap">
                    <div className="sub-heading">Current Attachments:</div>
                    <div className="existing-attachments-grid">
                      {remainingExisting.map((att) => (
                        <div key={att.id} className="attachment-chip">
                          {att.type === 'audio' ? (
                            <AudioPlayer
                              attachmentId={att.id}
                              durationMs={att.durationMs}
                              title="Voice Note"
                              canDelete
                              onDelete={() => handleRemoveExistingAttachment(att.id)}
                            />
                          ) : (
                            <div className="screenshot-chip">
                              <img
                                src={`resumecue-media://attachment/${att.id}`}
                                alt="Screenshot attachment"
                                className="screenshot-chip-thumb"
                                onClick={() =>
                                  setLightboxImage({
                                    src: `resumecue-media://attachment/${att.id}`,
                                    title: 'Screenshot Attachment'
                                  })
                                }
                              />
                              <div className="screenshot-chip-info">
                                <span className="screenshot-chip-name">Screenshot</span>
                                <span className="screenshot-chip-size">
                                  {Math.round(att.fileSizeBytes / 1024)} KB
                                </span>
                              </div>
                              <button
                                type="button"
                                className="icon-action-btn danger"
                                onClick={() => handleRemoveExistingAttachment(att.id)}
                                title="Remove screenshot"
                              >
                                <TrashIcon size={12} />
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Pending Screenshots List */}
                {pendingScreenshots.length > 0 && (
                  <div className="pending-screenshots-wrap">
                    <div className="sub-heading">Attached Screenshots:</div>
                    <div className="pending-screenshots-grid">
                      {pendingScreenshots.map((shot) => (
                        <div key={shot.tempId} className="screenshot-chip">
                          <button
                            type="button"
                            className="screenshot-chip-thumb-btn"
                            onClick={() =>
                              setLightboxImage({
                                src: shot.dataUrl,
                                title: shot.name
                              })
                            }
                            title="Click to preview full size"
                            aria-label={`Preview ${shot.name}`}
                          >
                            <img
                              src={shot.dataUrl}
                              alt={shot.name}
                              className="screenshot-chip-thumb"
                            />
                          </button>
                          <div className="screenshot-chip-info">
                            <span className="screenshot-chip-name" title={shot.name}>
                              {shot.name}
                            </span>
                            <span className="screenshot-chip-tag">Ready to save</span>
                          </div>
                          <button
                            type="button"
                            className="icon-action-btn danger"
                            onClick={() => handleRemovePendingScreenshot(shot.tempId)}
                            title="Remove screenshot"
                            aria-label="Remove screenshot"
                          >
                            <TrashIcon size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onClose}
                disabled={isSubmitting}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={isSubmitting || !isMonitoringActive || !isFormValid}
              >
                {isSubmitting
                  ? 'Saving...'
                  : isEditing
                    ? 'Update Checkpoint'
                    : 'Save Checkpoint'}
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Screen/Window Source Picker */}
      <SourcePickerModal
        isOpen={isSourcePickerOpen}
        onClose={() => setIsSourcePickerOpen(false)}
        onSelectSource={handleSelectScreenshotSource}
        isMonitoringActive={isMonitoringActive}
      />

      {/* Full-size Lightbox Viewer */}
      <ScreenshotLightbox
        isOpen={Boolean(lightboxImage)}
        onClose={() => setLightboxImage(null)}
        imageSrc={lightboxImage?.src || null}
        title={lightboxImage?.title}
      />
    </>
  )
}
