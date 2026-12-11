import React, { useState, useRef, useEffect, useCallback } from 'react'
import { PlayIcon, PauseIcon, AlertCircleIcon, TrashIcon, MicIcon } from './Icons'

interface AudioPlayerProps {
  src?: string
  attachmentId?: string
  durationMs?: number | null
  title?: string
  onDelete?: () => void
  canDelete?: boolean
}

function formatTime(seconds: number): string {
  if (isNaN(seconds) || seconds < 0 || !isFinite(seconds)) return '0:00'
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`
}

export const AudioPlayer: React.FC<AudioPlayerProps> = ({
  src: initialSrc,
  attachmentId,
  durationMs,
  title = 'Voice Note',
  onDelete,
  canDelete = false
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [loadedAttachment, setLoadedAttachment] = useState<{
    id: string
    src: string | null
    error: string | null
  } | null>(null)
  const [isPlaying, setIsPlaying] = useState<boolean>(false)
  const [currentTime, setCurrentTime] = useState<number>(0)
  const [measuredDuration, setMeasuredDuration] = useState<number>(0)
  const [playbackError, setPlaybackError] = useState<string | null>(null)

  const duration =
    measuredDuration > 0
      ? measuredDuration
      : durationMs && durationMs > 0
        ? durationMs / 1000
        : 0

  const matchedLoaded =
    attachmentId && loadedAttachment && loadedAttachment.id === attachmentId
      ? loadedAttachment
      : null

  const audioSrc = initialSrc || (matchedLoaded ? matchedLoaded.src : null)

  const error = playbackError || (!initialSrc && matchedLoaded ? matchedLoaded.error : null)

  const isLoading = Boolean(
    !initialSrc && attachmentId && window.resumeCue && matchedLoaded === null
  )

  // Load audio source asynchronously when attachmentId is provided without initialSrc
  useEffect(() => {
    let isMounted = true

    if (!initialSrc && attachmentId && window.resumeCue?.getAttachmentData) {
      window.resumeCue
        .getAttachmentData(attachmentId)
        .then((resp) => {
          if (!isMounted) return
          if (resp) {
            setLoadedAttachment({
              id: attachmentId,
              src: `data:${resp.mimeType};base64,${resp.dataBase64}`,
              error: null
            })
          } else {
            setLoadedAttachment({
              id: attachmentId,
              src: null,
              error: 'Audio file not found or corrupted'
            })
          }
        })
        .catch((err) => {
          if (!isMounted) return
          console.error('Failed to load attachment audio:', err)
          setLoadedAttachment({
            id: attachmentId,
            src: null,
            error: 'Unable to load audio'
          })
        })
    }

    return () => {
      isMounted = false
    }
  }, [initialSrc, attachmentId])

  const togglePlay = useCallback(() => {
    if (!audioRef.current || !audioSrc) return

    if (isPlaying) {
      audioRef.current.pause()
    } else {
      setPlaybackError(null)
      audioRef.current
        .play()
        .then(() => setIsPlaying(true))
        .catch((err) => {
          console.error('Audio playback failed:', err)
          setPlaybackError('Playback failed')
        })
    }
  }, [isPlaying, audioSrc])

  const handleTimeUpdate = (): void => {
    if (audioRef.current) {
      setCurrentTime(audioRef.current.currentTime)
    }
  }

  const handleLoadedMetadata = (): void => {
    if (
      audioRef.current &&
      audioRef.current.duration &&
      !isNaN(audioRef.current.duration) &&
      isFinite(audioRef.current.duration)
    ) {
      setMeasuredDuration(audioRef.current.duration)
    } else if (durationMs && durationMs > 0) {
      // Chromium WebM recordings often report duration as Infinity until fully played
      setMeasuredDuration(durationMs / 1000)
    }
  }

  const handleEnded = (): void => {
    setIsPlaying(false)
    setCurrentTime(0)
  }

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const nextTime = parseFloat(e.target.value)
    setCurrentTime(nextTime)
    if (audioRef.current) {
      audioRef.current.currentTime = nextTime
    }
  }

  const effectiveDuration = isFinite(duration) && duration > 0 ? duration : (durationMs ? durationMs / 1000 : 0)
  const progressPercent = effectiveDuration > 0 ? (currentTime / effectiveDuration) * 100 : 0

  return (
    <div className="audio-player-card">
      {audioSrc && (
        <audio
          ref={audioRef}
          src={audioSrc}
          onTimeUpdate={handleTimeUpdate}
          onLoadedMetadata={handleLoadedMetadata}
          onEnded={handleEnded}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onError={() => setPlaybackError('Audio decode error')}
        />
      )}

      <div className="audio-player-header">
        <div className="audio-player-title-row">
          <span className="audio-wave-icon"><MicIcon size={14} /></span>
          <span className="audio-player-title">{title}</span>
        </div>
        <div className="audio-player-meta">
          <span className="audio-player-time">
            {formatTime(currentTime)} / {formatTime(effectiveDuration)}
          </span>
          {canDelete && onDelete && (
            <button
              type="button"
              className="audio-delete-btn"
              onClick={onDelete}
              title="Remove voice note"
              aria-label="Remove voice note"
            >
              <TrashIcon size={14} />
            </button>
          )}
        </div>
      </div>

      {error ? (
        <div className="audio-error-box">
          <AlertCircleIcon size={14} />
          <span>{error}</span>
        </div>
      ) : (
        <div className="audio-player-controls">
          <button
            type="button"
            className="audio-play-btn"
            onClick={togglePlay}
            disabled={!audioSrc || isLoading}
            title={isPlaying ? 'Pause' : 'Play voice note'}
            aria-label={isPlaying ? 'Pause' : 'Play voice note'}
          >
            {isPlaying ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
          </button>

          <div className="audio-scrubber-wrapper">
            <input
              type="range"
              className="audio-scrubber"
              aria-label={`Seek ${title}`}
              min={0}
              max={effectiveDuration || 100}
              step={0.1}
              value={currentTime}
              onChange={handleSeek}
              disabled={!audioSrc || isLoading || effectiveDuration === 0}
              style={{
                background: `linear-gradient(to right, var(--accent-amber) ${progressPercent}%, var(--surface-raised) ${progressPercent}%)`
              }}
            />
          </div>
        </div>
      )}
    </div>
  )
}
