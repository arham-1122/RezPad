import React, { useState, useEffect, useRef, useCallback } from 'react'
import { RegionCaptureSessionInfo, CroppedRegionResult } from '../../../shared/types'
import { CloseIcon, CheckIcon, RefreshIcon, CropIcon } from './Icons'

interface RegionSelectorProps {
  isOpen: boolean
  session: RegionCaptureSessionInfo | null
  onConfirmCrop: (cropResult: CroppedRegionResult) => void
  onCancel: () => void
  isMonitoringActive: boolean
  isOverlayMode?: boolean
}

type DragMode =
  | 'none'
  | 'drawing'
  | 'moving'
  | 'resizing-nw'
  | 'resizing-n'
  | 'resizing-ne'
  | 'resizing-e'
  | 'resizing-se'
  | 'resizing-s'
  | 'resizing-sw'
  | 'resizing-w'

interface SelectionRect {
  x: number // Relative to container
  y: number // Relative to container
  width: number
  height: number
}

export const RegionSelector: React.FC<RegionSelectorProps> = ({
  isOpen,
  session,
  onConfirmCrop,
  onCancel,
  isMonitoringActive,
  isOverlayMode = false
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0
  })

  const [selection, setSelection] = useState<SelectionRect | null>(null)
  const [dragMode, setDragMode] = useState<DragMode>('none')
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false)
  const [cropError, setCropError] = useState<string | null>(null)

  const dragStartRef = useRef<{
    clientX: number
    clientY: number
    initialSelection: SelectionRect | null
  }>({
    clientX: 0,
    clientY: 0,
    initialSelection: null
  })

  // Measure container size
  const updateContainerDimensions = useCallback(() => {
    if (containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect()
      setContainerSize({ width: rect.width, height: rect.height })
    }
  }, [])

  useEffect(() => {
    if (isOpen) {
      updateContainerDimensions()
      window.addEventListener('resize', updateContainerDimensions)
      return () => window.removeEventListener('resize', updateContainerDimensions)
    }
    return undefined
  }, [isOpen, updateContainerDimensions])

  // Privacy Gate: If monitoring is switched OFF, abort region capture immediately
  useEffect(() => {
    if (!isMonitoringActive && isOpen) {
      onCancel()
    }
  }, [isMonitoringActive, isOpen, onCancel])

  // Calculate rendered image dimensions and letterbox/pillarbox offsets
  const getRenderMetrics = useCallback(() => {
    if (!session || containerSize.width === 0 || containerSize.height === 0) {
      return { renderWidth: 0, renderHeight: 0, offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1 }
    }

    const { originalWidth, originalHeight } = session

    // In transparent overlay mode, the overlay window occupies the entire target display bounds
    if (isOverlayMode) {
      const renderWidth = containerSize.width || session.bounds.width
      const renderHeight = containerSize.height || session.bounds.height
      const scaleX = originalWidth / renderWidth
      const scaleY = originalHeight / renderHeight
      return { renderWidth, renderHeight, offsetX: 0, offsetY: 0, scaleX, scaleY }
    }

    const imgAspect = originalWidth / originalHeight
    const containerAspect = containerSize.width / containerSize.height

    let renderWidth: number
    let renderHeight: number
    let offsetX = 0
    let offsetY = 0

    if (containerAspect > imgAspect) {
      // Container is wider than image (pillarboxed)
      renderHeight = containerSize.height
      renderWidth = renderHeight * imgAspect
      offsetX = (containerSize.width - renderWidth) / 2
    } else {
      // Container is taller than image (letterboxed)
      renderWidth = containerSize.width
      renderHeight = renderWidth / imgAspect
      offsetY = (containerSize.height - renderHeight) / 2
    }

    const scaleX = originalWidth / renderWidth
    const scaleY = originalHeight / renderHeight

    return { renderWidth, renderHeight, offsetX, offsetY, scaleX, scaleY }
  }, [session, containerSize, isOverlayMode])

  // Translate client coordinates into clamped rendered image viewport coordinates
  const clampToImage = useCallback(
    (clientX: number, clientY: number) => {
      if (!containerRef.current) return { x: 0, y: 0 }
      const containerRect = containerRef.current.getBoundingClientRect()
      const rawX = clientX - containerRect.left
      const rawY = clientY - containerRect.top

      const { renderWidth, renderHeight, offsetX, offsetY } = getRenderMetrics()

      const clampedX = Math.max(offsetX, Math.min(offsetX + renderWidth, rawX))
      const clampedY = Math.max(offsetY, Math.min(offsetY + renderHeight, rawY))

      return { x: clampedX, y: clampedY }
    },
    [getRenderMetrics]
  )

  // Calculate original image pixel dimensions for selection
  const getPixelDimensions = useCallback(() => {
    if (!selection || !session) return { x: 0, y: 0, width: 0, height: 0 }
    const { offsetX, offsetY, scaleX, scaleY } = getRenderMetrics()

    const relativeX = selection.x - offsetX
    const relativeY = selection.y - offsetY

    const pixelX = Math.max(0, Math.round(relativeX * scaleX))
    const pixelY = Math.max(0, Math.round(relativeY * scaleY))
    const pixelW = Math.max(0, Math.round(selection.width * scaleX))
    const pixelH = Math.max(0, Math.round(selection.height * scaleY))

    return {
      x: pixelX,
      y: pixelY,
      width: Math.min(session.originalWidth - pixelX, pixelW),
      height: Math.min(session.originalHeight - pixelY, pixelH)
    }
  }, [selection, session, getRenderMetrics])

  // Mouse Handlers
  const handleMouseDownOnStage = (e: React.MouseEvent): void => {
    if (!session || isSubmitting) return
    e.preventDefault()

    const { x, y } = clampToImage(e.clientX, e.clientY)
    dragStartRef.current = {
      clientX: x,
      clientY: y,
      initialSelection: null
    }

    setDragMode('drawing')
    setSelection({
      x,
      y,
      width: 0,
      height: 0
    })
    setCropError(null)
  }

  const handleMouseDownOnBox = (e: React.MouseEvent): void => {
    e.stopPropagation()
    if (!selection || isSubmitting) return

    dragStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      initialSelection: { ...selection }
    }
    setDragMode('moving')
  }

  const handleMouseDownOnHandle = (e: React.MouseEvent, handle: DragMode): void => {
    e.stopPropagation()
    if (!selection || isSubmitting) return

    dragStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      initialSelection: { ...selection }
    }
    setDragMode(handle)
  }

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      if (dragMode === 'none' || !session) return
      e.preventDefault()

      const { renderWidth, renderHeight, offsetX, offsetY } = getRenderMetrics()
      const minBoundX = offsetX
      const maxBoundX = offsetX + renderWidth
      const minBoundY = offsetY
      const maxBoundY = offsetY + renderHeight

      if (dragMode === 'drawing') {
        const { x: currX, y: currY } = clampToImage(e.clientX, e.clientY)
        const startX = dragStartRef.current.clientX
        const startY = dragStartRef.current.clientY

        const x = Math.min(startX, currX)
        const y = Math.min(startY, currY)
        const width = Math.abs(currX - startX)
        const height = Math.abs(currY - startY)

        setSelection({ x, y, width, height })
        return
      }

      const initial = dragStartRef.current.initialSelection
      if (!initial) return

      const deltaX = e.clientX - dragStartRef.current.clientX
      const deltaY = e.clientY - dragStartRef.current.clientY

      if (dragMode === 'moving') {
        let nextX = initial.x + deltaX
        let nextY = initial.y + deltaY

        // Clamp moving box within rendered image bounds
        nextX = Math.max(minBoundX, Math.min(maxBoundX - initial.width, nextX))
        nextY = Math.max(minBoundY, Math.min(maxBoundY - initial.height, nextY))

        setSelection({
          ...initial,
          x: nextX,
          y: nextY
        })
        return
      }

      // Handle Resizing
      let { x, y, width, height } = initial
      const minSize = 12

      if (dragMode.includes('w')) {
        const potentialX = Math.max(minBoundX, Math.min(initial.x + initial.width - minSize, initial.x + deltaX))
        width = initial.x + initial.width - potentialX
        x = potentialX
      }
      if (dragMode.includes('e')) {
        const potentialW = initial.width + deltaX
        width = Math.max(minSize, Math.min(maxBoundX - initial.x, potentialW))
      }
      if (dragMode.includes('n')) {
        const potentialY = Math.max(minBoundY, Math.min(initial.y + initial.height - minSize, initial.y + deltaY))
        height = initial.y + initial.height - potentialY
        y = potentialY
      }
      if (dragMode.includes('s')) {
        const potentialH = initial.height + deltaY
        height = Math.max(minSize, Math.min(maxBoundY - initial.y, potentialH))
      }

      setSelection({ x, y, width, height })
    },
    [dragMode, session, getRenderMetrics, clampToImage]
  )

  const handleMouseUp = (): void => {
    if (dragMode === 'drawing' && selection) {
      if (selection.width < 10 || selection.height < 10) {
        setSelection(null)
      }
    }
    setDragMode('none')
  }

  // Confirm crop submission
  const handleConfirmCrop = async (): Promise<void> => {
    if (!session || !selection || isSubmitting) return

    const pixels = getPixelDimensions()
    if (pixels.width < 10 || pixels.height < 10) {
      setCropError('Selected region is too small. Please select at least 10×10 pixels.')
      return
    }

    try {
      setIsSubmitting(true)
      setCropError(null)

      if (!window.resumeCue?.cropRegionScreenshot) {
        throw new Error('Crop region screenshot capability is unavailable.')
      }

      const result = await window.resumeCue.cropRegionScreenshot({
        sessionId: session.sessionId,
        rect: {
          x: pixels.x,
          y: pixels.y,
          width: pixels.width,
          height: pixels.height
        }
      })

      onConfirmCrop(result)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to crop selected region.'
      setCropError(msg)
      setIsSubmitting(false)
    }
  }

  // Keyboard navigation: Escape cancels, Enter confirms
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (!isOpen) return
      if (e.key === 'Escape') {
        onCancel()
      } else if (e.key === 'Enter' && selection && selection.width >= 10 && selection.height >= 10) {
        handleConfirmCrop()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, selection, onCancel, handleConfirmCrop])

  if (!isOpen || !session) return null

  const pixels = getPixelDimensions()
  const isValidSelection = Boolean(selection && pixels.width >= 10 && pixels.height >= 10)
  const { renderWidth, renderHeight, offsetX, offsetY } = getRenderMetrics()

  return (
    <div
      className={`region-selector-overlay ${isOverlayMode ? 'overlay-mode' : ''}`}
      ref={containerRef}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      role="dialog"
      aria-modal="true"
    >
      {/* Top Floating Control Bar */}
      <div className="region-selector-toolbar">
        <div className="toolbar-left">
          <div className="toolbar-badge">
            <CropIcon size={16} />
            <span>Select Area</span>
          </div>
          <span className="toolbar-hint">
            {dragMode === 'drawing'
              ? 'Release mouse to finish selection'
              : isValidSelection
                ? 'Drag inside to move • Use edge handles to resize'
                : 'Click and drag anywhere on the screen to draw a capture region'}
          </span>
        </div>

        <div className="toolbar-center">
          {isValidSelection && (
            <div className="toolbar-dimension-pill">
              {pixels.width} × {pixels.height} px
            </div>
          )}
          <span className="toolbar-source-name">{session.displayName}</span>
        </div>

        <div className="toolbar-right">
          {selection && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setSelection(null)
                setCropError(null)
              }}
              disabled={isSubmitting}
            >
              <RefreshIcon size={13} />
              <span>Reset</span>
            </button>
          )}

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onCancel}
            disabled={isSubmitting}
          >
            <CloseIcon size={14} />
            <span>Cancel (Esc)</span>
          </button>

          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={handleConfirmCrop}
            disabled={!isValidSelection || isSubmitting}
          >
            <CheckIcon size={14} />
            <span>{isSubmitting ? 'Cropping...' : 'Confirm Area (Enter)'}</span>
          </button>
        </div>
      </div>

      {cropError && (
        <div className="region-selector-error-banner">
          <span>{cropError}</span>
        </div>
      )}

      {/* Main Interactive Stage with Frozen Display Frame */}
      <div
        className="region-stage"
        onMouseDown={handleMouseDownOnStage}
        style={{
          cursor: dragMode === 'moving' ? 'move' : 'crosshair'
        }}
      >
        {/* Frozen Screen Preview Image (hidden in live transparent overlay mode) */}
        {!isOverlayMode && renderWidth > 0 && (
          <img
            src={session.previewDataUrl}
            alt="Screen capture preview"
            className="region-stage-bg"
            draggable={false}
            style={{
              position: 'absolute',
              left: `${offsetX}px`,
              top: `${offsetY}px`,
              width: `${renderWidth}px`,
              height: `${renderHeight}px`,
              pointerEvents: 'none'
            }}
          />
        )}

        {/* SVG Darkening Shroud with Cutout Mask */}
        {containerSize.width > 0 && (
          <svg
            className="region-shroud-svg"
            width={containerSize.width}
            height={containerSize.height}
            style={{
              position: 'absolute',
              inset: 0,
              pointerEvents: 'none',
              zIndex: 10
            }}
          >
            <defs>
              <mask id="region-cutout-mask">
                {/* White reveals the dark shroud */}
                <rect width="100%" height="100%" fill="white" />
                {/* Black cuts out the transparent window */}
                {selection && selection.width > 0 && selection.height > 0 && (
                  <rect
                    x={selection.x}
                    y={selection.y}
                    width={selection.width}
                    height={selection.height}
                    fill="black"
                  />
                )}
              </mask>
            </defs>
            <rect
              width="100%"
              height="100%"
              fill="rgba(0, 0, 0, 0.58)"
              mask="url(#region-cutout-mask)"
            />
          </svg>
        )}

        {/* Active Selection Box with Handles & Coordinate Badge */}
        {selection && selection.width > 0 && selection.height > 0 && (
          <div
            className="region-selection-box"
            style={{
              position: 'absolute',
              left: `${selection.x}px`,
              top: `${selection.y}px`,
              width: `${selection.width}px`,
              height: `${selection.height}px`,
              zIndex: 20
            }}
            onMouseDown={handleMouseDownOnBox}
          >
            {/* Live Size Badge Floating above Selection */}
            <div
              className={`region-dimension-badge ${selection.y < 34 ? 'inside' : 'above'}`}
              onMouseDown={(e) => e.stopPropagation()}
            >
              {pixels.width} × {pixels.height} px
            </div>

            {/* Resize Handles (8 directions) */}
            <div
              className="region-handle handle-nw"
              onMouseDown={(e) => handleMouseDownOnHandle(e, 'resizing-nw')}
            />
            <div
              className="region-handle handle-n"
              onMouseDown={(e) => handleMouseDownOnHandle(e, 'resizing-n')}
            />
            <div
              className="region-handle handle-ne"
              onMouseDown={(e) => handleMouseDownOnHandle(e, 'resizing-ne')}
            />
            <div
              className="region-handle handle-e"
              onMouseDown={(e) => handleMouseDownOnHandle(e, 'resizing-e')}
            />
            <div
              className="region-handle handle-se"
              onMouseDown={(e) => handleMouseDownOnHandle(e, 'resizing-se')}
            />
            <div
              className="region-handle handle-s"
              onMouseDown={(e) => handleMouseDownOnHandle(e, 'resizing-s')}
            />
            <div
              className="region-handle handle-sw"
              onMouseDown={(e) => handleMouseDownOnHandle(e, 'resizing-sw')}
            />
            <div
              className="region-handle handle-w"
              onMouseDown={(e) => handleMouseDownOnHandle(e, 'resizing-w')}
            />
          </div>
        )}
      </div>
    </div>
  )
}

