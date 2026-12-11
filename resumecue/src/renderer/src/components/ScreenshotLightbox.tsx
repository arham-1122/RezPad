import React, { useState, useEffect, useRef, useCallback } from 'react'
import { CloseIcon, MaximizeIcon, AlertCircleIcon, RefreshIcon } from './Icons'
import {
  Dimensions,
  PanOffset,
  clampPan,
  getNextZoomIn,
  getNextZoomOut,
  anchorZoomPan,
  canPan,
  getStageTransform,
  formatZoomPercentage
} from '../utils/lightboxZoom'

interface ScreenshotLightboxProps {
  isOpen: boolean
  onClose: () => void
  imageSrc?: string | null
  attachmentId?: string | null
  title?: string
}

export const ScreenshotLightbox: React.FC<ScreenshotLightboxProps> = ({
  isOpen,
  onClose,
  imageSrc: initialSrc,
  attachmentId: initialAttachmentId,
  title = 'Screenshot Capture'
}) => {
  const [currentSrc, setCurrentSrc] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState<boolean>(true)
  const [isLoaded, setIsLoaded] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)

  // Zoom & Pan State
  const [zoom, setZoom] = useState<number>(1)
  const [isFitMode, setIsFitMode] = useState<boolean>(true)
  const [pan, setPan] = useState<PanOffset>({ x: 0, y: 0 })
  const [isDragging, setIsDragging] = useState<boolean>(false)

  // Dimensions
  const [imageDimensions, setImageDimensions] = useState<Dimensions | null>(null)
  const [viewportDimensions, setViewportDimensions] = useState<Dimensions | null>(null)

  const dragStartRef = useRef<{ mouseX: number; mouseY: number; panX: number; panY: number }>({
    mouseX: 0,
    mouseY: 0,
    panX: 0,
    panY: 0
  })
  const containerRef = useRef<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)

  const zoomRef = useRef<number>(zoom)
  const isFitModeRef = useRef<boolean>(isFitMode)
  const imageDimensionsRef = useRef<Dimensions | null>(imageDimensions)

  useEffect(() => {
    zoomRef.current = zoom
    isFitModeRef.current = isFitMode
    imageDimensionsRef.current = imageDimensions
  }, [zoom, isFitMode, imageDimensions])

  // Extract attachment ID if not directly provided
  const extractAttachmentId = useCallback((): string | null => {
    if (initialAttachmentId) return initialAttachmentId
    if (initialSrc) {
      const match = initialSrc.match(
        /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
      )
      return match ? match[1] : null
    }
    return null
  }, [initialAttachmentId, initialSrc])

  // Track viewport dimensions of .lightbox-body
  const updateViewportDimensions = useCallback((): void => {
    if (bodyRef.current) {
      const { clientWidth, clientHeight } = bodyRef.current
      if (clientWidth > 0 && clientHeight > 0) {
        const nextViewport: Dimensions = { width: clientWidth, height: clientHeight }
        setViewportDimensions(nextViewport)
        if (!isFitModeRef.current && imageDimensionsRef.current) {
          setPan((prevPan) =>
            clampPan(prevPan, imageDimensionsRef.current, nextViewport, zoomRef.current)
          )
        }
      }
    }
  }, [])

  useEffect(() => {
    if (!isOpen) return

    updateViewportDimensions()

    if (typeof ResizeObserver !== 'undefined' && bodyRef.current) {
      const observer = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const { width, height } = entry.contentRect
          if (width > 0 && height > 0) {
            const nextViewport: Dimensions = {
              width: Math.round(width),
              height: Math.round(height)
            }
            setViewportDimensions(nextViewport)
            if (!isFitModeRef.current && imageDimensionsRef.current) {
              setPan((prevPan) =>
                clampPan(prevPan, imageDimensionsRef.current, nextViewport, zoomRef.current)
              )
            }
          }
        }
      })
      observer.observe(bodyRef.current)
      return () => observer.disconnect()
    } else {
      window.addEventListener('resize', updateViewportDimensions)
      return () => window.removeEventListener('resize', updateViewportDimensions)
    }
  }, [isOpen, updateViewportDimensions])

  // Resolve and load image source
  const loadImage = useCallback(async (): Promise<void> => {
    setIsLoading(true)
    setIsLoaded(false)
    setError(null)
    setZoom(1)
    setIsFitMode(true)
    setPan({ x: 0, y: 0 })
    setImageDimensions(null)

    if (!initialSrc && !initialAttachmentId) {
      setError('No screenshot source provided.')
      setIsLoading(false)
      return
    }

    // Direct data URL or blob URL
    if (initialSrc && (initialSrc.startsWith('data:') || initialSrc.startsWith('blob:'))) {
      setCurrentSrc(initialSrc)
      return
    }

    // Try resumecue-media:// protocol URL first
    if (initialSrc && initialSrc.startsWith('resumecue-media:')) {
      setCurrentSrc(initialSrc)
      return
    }

    // If attachment ID is available, load via IPC
    const attId = extractAttachmentId()
    if (attId && window.resumeCue?.getAttachmentData) {
      try {
        const resp = await window.resumeCue.getAttachmentData(attId)
        if (resp) {
          setCurrentSrc(`data:${resp.mimeType};base64,${resp.dataBase64}`)
          setError(null)
          return
        }
      } catch (err) {
        console.warn('IPC fallback failed to load screenshot:', err)
      }
    }

    if (initialSrc) {
      setCurrentSrc(initialSrc)
    } else {
      setError('Unable to load screenshot.')
      setIsLoading(false)
    }
  }, [initialSrc, initialAttachmentId, extractAttachmentId])

  useEffect(() => {
    let active = true
    if (isOpen) {
      Promise.resolve().then(() => {
        if (active) {
          void loadImage()
        }
      })
    } else {
      Promise.resolve().then(() => {
        if (active) {
          setCurrentSrc(null)
          setIsLoaded(false)
          setIsLoading(false)
          setError(null)
          setImageDimensions(null)
        }
      })
    }
    return () => {
      active = false
    }
  }, [isOpen, loadImage])

  // Fallback to IPC data URL if protocol loading fails
  const handleImageError = async (): Promise<void> => {
    const attId = extractAttachmentId()
    if (attId && window.resumeCue?.getAttachmentData) {
      try {
        setIsLoading(true)
        const resp = await window.resumeCue.getAttachmentData(attId)
        if (resp) {
          setCurrentSrc(`data:${resp.mimeType};base64,${resp.dataBase64}`)
          setError(null)
          return
        }
      } catch (err) {
        console.error('Failed to load fallback screenshot data:', err)
      }
    }
    setError('Failed to load screenshot. The file may be missing or corrupt.')
    setIsLoading(false)
    setIsLoaded(false)
  }

  const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>): void => {
    const img = e.currentTarget
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      setImageDimensions({
        width: img.naturalWidth,
        height: img.naturalHeight
      })
    }
    setIsLoaded(true)
    setIsLoading(false)
    setError(null)
    updateViewportDimensions()
  }

  // Zoom controls
  const handleFitToScreen = useCallback((): void => {
    if (!isLoaded) return
    setIsFitMode(true)
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [isLoaded])

  const handleOriginalSize = useCallback((): void => {
    if (!isLoaded) return
    setIsFitMode(false)
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [isLoaded])

  const handleZoomIn = useCallback((): void => {
    if (!isLoaded) return
    const currentZoomVal = isFitMode ? 1 : zoom
    const nextZoom = getNextZoomIn(currentZoomVal)
    const nextPan = anchorZoomPan(
      pan,
      currentZoomVal,
      nextZoom,
      imageDimensions,
      viewportDimensions
    )
    setIsFitMode(false)
    setZoom(nextZoom)
    setPan(nextPan)
  }, [isLoaded, isFitMode, zoom, pan, imageDimensions, viewportDimensions])

  const handleZoomOut = useCallback((): void => {
    if (!isLoaded) return
    const currentZoomVal = isFitMode ? 1 : zoom
    const nextZoom = getNextZoomOut(currentZoomVal)
    const nextPan = anchorZoomPan(
      pan,
      currentZoomVal,
      nextZoom,
      imageDimensions,
      viewportDimensions
    )
    setIsFitMode(false)
    setZoom(nextZoom)
    setPan(nextPan)
  }, [isLoaded, isFitMode, zoom, pan, imageDimensions, viewportDimensions])

  // Keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (!isOpen) return
      if (e.key === 'Escape') {
        onClose()
      } else if (isLoaded) {
        if (e.key === '+' || e.key === '=') {
          handleZoomIn()
        } else if (e.key === '-') {
          handleZoomOut()
        } else if (e.key === '0') {
          handleFitToScreen()
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, onClose, isLoaded, handleZoomIn, handleZoomOut, handleFitToScreen])

  // Mouse wheel zoom
  const handleWheel = (e: React.WheelEvent): void => {
    if (!isLoaded) return
    e.preventDefault()
    e.stopPropagation()

    const currentZoomVal = isFitMode ? 1 : zoom
    const nextZoom = e.deltaY < 0 ? getNextZoomIn(currentZoomVal) : getNextZoomOut(currentZoomVal)
    if (nextZoom !== currentZoomVal || isFitMode) {
      const nextPan = anchorZoomPan(
        pan,
        currentZoomVal,
        nextZoom,
        imageDimensions,
        viewportDimensions
      )
      setIsFitMode(false)
      setZoom(nextZoom)
      setPan(nextPan)
    }
  }

  // Pan dragging
  const isPannable = canPan(imageDimensions, viewportDimensions, zoom, isFitMode)

  const handleMouseDown = (e: React.MouseEvent): void => {
    if (!isLoaded || !isPannable) return
    e.preventDefault()
    setIsDragging(true)
    dragStartRef.current = {
      mouseX: e.clientX,
      mouseY: e.clientY,
      panX: pan.x,
      panY: pan.y
    }
  }

  useEffect(() => {
    if (!isDragging) return

    const onMouseMove = (e: MouseEvent): void => {
      e.preventDefault()
      const deltaX = e.clientX - dragStartRef.current.mouseX
      const deltaY = e.clientY - dragStartRef.current.mouseY
      const targetPan: PanOffset = {
        x: dragStartRef.current.panX + deltaX,
        y: dragStartRef.current.panY + deltaY
      }
      const clamped = clampPan(targetPan, imageDimensions, viewportDimensions, zoom)
      setPan(clamped)
    }

    const onMouseUp = (): void => {
      setIsDragging(false)
    }

    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [isDragging, imageDimensions, viewportDimensions, zoom])

  if (!isOpen) return null

  return (
    <div
      className="lightbox-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="lightbox-modal-title"
    >
      <div className="lightbox-container" onClick={(e) => e.stopPropagation()} ref={containerRef}>
        {/* Header Toolbar */}
        <div className="lightbox-header">
          <div className="lightbox-title-wrap">
            <MaximizeIcon size={16} />
            <span id="lightbox-modal-title" className="lightbox-title">
              {title}
            </span>
          </div>

          {/* Interactive Zoom Controls (Enabled only after image loads) */}
          <div className="lightbox-zoom-bar">
            <button
              type="button"
              className={`lightbox-tool-btn ${isFitMode ? 'active' : ''}`}
              onClick={handleFitToScreen}
              disabled={!isLoaded}
              title="Fit image to screen (0)"
            >
              Fit
            </button>
            <button
              type="button"
              className={`lightbox-tool-btn ${!isFitMode && zoom === 1 ? 'active' : ''}`}
              onClick={handleOriginalSize}
              disabled={!isLoaded}
              title="View 100% original size"
            >
              100%
            </button>
            <button
              type="button"
              className="lightbox-tool-btn"
              onClick={handleZoomOut}
              disabled={!isLoaded || (!isFitMode && zoom <= 0.25)}
              title="Zoom Out (-)"
            >
              −
            </button>
            <span className="lightbox-zoom-label">{formatZoomPercentage(zoom, isFitMode)}</span>
            <button
              type="button"
              className="lightbox-tool-btn"
              onClick={handleZoomIn}
              disabled={!isLoaded || (!isFitMode && zoom >= 5)}
              title="Zoom In (+)"
            >
              +
            </button>
          </div>

          <button
            type="button"
            className="lightbox-close-btn"
            onClick={onClose}
            aria-label="Close screenshot preview (Esc)"
            title="Close (Esc)"
          >
            <CloseIcon size={20} />
          </button>
        </div>

        {/* Lightbox Body / Viewport */}
        <div
          ref={bodyRef}
          className={`lightbox-body ${isDragging ? 'dragging' : ''} ${isPannable ? 'interactive-pan' : ''}`}
          onWheel={handleWheel}
          onMouseDown={handleMouseDown}
        >
          {isLoading && !error && (
            <div className="lightbox-loading-overlay">
              <div className="loading-spinner"></div>
              <span>Loading high-resolution screenshot...</span>
            </div>
          )}

          {error && (
            <div className="lightbox-error-overlay">
              <AlertCircleIcon size={32} />
              <div className="error-title">Unable to display screenshot</div>
              <p className="error-text">{error}</p>
              <button type="button" className="btn btn-secondary btn-sm" onClick={loadImage}>
                <RefreshIcon size={14} />
                <span>Retry Loading</span>
              </button>
            </div>
          )}

          {currentSrc && (
            <div
              className="lightbox-viewport-stage"
              style={{
                transform: getStageTransform(isFitMode, zoom, pan),
                cursor: isPannable ? (isDragging ? 'grabbing' : 'grab') : 'default'
              }}
            >
              <img
                ref={imgRef}
                src={currentSrc}
                alt={title}
                className={`lightbox-image ${isFitMode ? 'fit-mode' : 'free-mode'}`}
                onLoad={handleImageLoad}
                onError={handleImageError}
                draggable={false}
                style={{
                  display: error ? 'none' : 'block'
                }}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
