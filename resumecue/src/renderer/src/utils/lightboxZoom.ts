/**
 * Utilities and mathematical helpers for ScreenshotLightbox zoom and pan functionality.
 *
 * Implements viewport-bounded, anchor-centered zoom and pan calculations:
 * - 1:1 pixel rendering at 100% zoom without subpixel interpolation artifacts.
 * - Viewport-bounded clamping so images cannot be dragged into empty void.
 * - Smooth anchor-preserving zoom transitions centered on viewport.
 * - Full navigation to all four edges and corners when image exceeds viewport.
 */

export interface Dimensions {
  width: number
  height: number
}

export interface PanOffset {
  x: number
  y: number
}

export interface PanBounds {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

export const MIN_ZOOM = 0.25
export const MAX_ZOOM = 5.0
export const ZOOM_STEP = 0.25

/**
 * Calculates allowable pan boundaries for an image at a given zoom level
 * within a specific viewport.
 *
 * When visible dimension <= viewport dimension, panning in that axis is locked to 0 (centered).
 * When visible dimension > viewport dimension, panning allows inspecting from edge to edge.
 */
export function calculatePanBounds(
  imageSize: Dimensions | null,
  viewportSize: Dimensions | null,
  zoom: number
): PanBounds {
  if (
    !imageSize ||
    !viewportSize ||
    imageSize.width <= 0 ||
    imageSize.height <= 0 ||
    viewportSize.width <= 0 ||
    viewportSize.height <= 0 ||
    zoom <= 0
  ) {
    return { minX: 0, maxX: 0, minY: 0, maxY: 0 }
  }

  const visibleWidth = imageSize.width * zoom
  const visibleHeight = imageSize.height * zoom

  let maxX = 0
  let minX = 0
  if (visibleWidth > viewportSize.width) {
    maxX = Math.round((visibleWidth - viewportSize.width) / 2)
    minX = -maxX
  }

  let maxY = 0
  let minY = 0
  if (visibleHeight > viewportSize.height) {
    maxY = Math.round((visibleHeight - viewportSize.height) / 2)
    minY = -maxY
  }

  return { minX, maxX, minY, maxY }
}

/**
 * Clamps a proposed pan offset within allowable boundaries, rounding
 * to integer pixels to prevent fractional subpixel blur.
 */
export function clampPan(
  pan: PanOffset,
  imageSize: Dimensions | null,
  viewportSize: Dimensions | null,
  zoom: number
): PanOffset {
  const bounds = calculatePanBounds(imageSize, viewportSize, zoom)
  const clampedX = Math.min(bounds.maxX, Math.max(bounds.minX, pan.x))
  const clampedY = Math.min(bounds.maxY, Math.max(bounds.minY, pan.y))

  return {
    x: Math.round(clampedX),
    y: Math.round(clampedY)
  }
}

/**
 * Calculates next zoom-in level clamped to MAX_ZOOM.
 */
export function getNextZoomIn(currentZoom: number, step = ZOOM_STEP, maxZoom = MAX_ZOOM): number {
  return Math.min(maxZoom, Math.round((currentZoom + step) * 100) / 100)
}

/**
 * Calculates next zoom-out level clamped to MIN_ZOOM.
 */
export function getNextZoomOut(currentZoom: number, step = ZOOM_STEP, minZoom = MIN_ZOOM): number {
  return Math.max(minZoom, Math.round((currentZoom - step) * 100) / 100)
}

/**
 * Computes a new pan offset when zooming from oldZoom to newZoom such that
 * the content at the center of the viewport remains anchored at the center,
 * then clamps the result within the new allowable bounds.
 */
export function anchorZoomPan(
  currentPan: PanOffset,
  oldZoom: number,
  newZoom: number,
  imageSize: Dimensions | null,
  viewportSize: Dimensions | null
): PanOffset {
  if (
    oldZoom <= 0 ||
    newZoom <= 0 ||
    !imageSize ||
    !viewportSize ||
    imageSize.width <= 0 ||
    viewportSize.width <= 0
  ) {
    return { x: 0, y: 0 }
  }

  const ratio = newZoom / oldZoom
  const unconstrainedPan: PanOffset = {
    x: currentPan.x * ratio,
    y: currentPan.y * ratio
  }

  return clampPan(unconstrainedPan, imageSize, viewportSize, newZoom)
}

/**
 * Determines whether the image can be panned at the given zoom level in the viewport.
 */
export function canPan(
  imageSize: Dimensions | null,
  viewportSize: Dimensions | null,
  zoom: number,
  isFitMode: boolean
): boolean {
  if (isFitMode || !imageSize || !viewportSize) return false
  const bounds = calculatePanBounds(imageSize, viewportSize, zoom)
  return bounds.maxX > 0 || bounds.maxY > 0
}

/**
 * Formats CSS transform property for the viewport stage.
 * Bypasses transform completely at 100% zoom with 0 pan and in Fit mode
 * to guarantee pixel-sharp rendering without GPU texture filtering overhead.
 */
export function getStageTransform(isFitMode: boolean, zoom: number, pan: PanOffset): string {
  if (isFitMode) return 'none'
  if (zoom === 1 && pan.x === 0 && pan.y === 0) return 'none'
  return `translate(${Math.round(pan.x)}px, ${Math.round(pan.y)}px) scale(${zoom})`
}

/**
 * Formats zoom percentage label for the lightbox toolbar.
 */
export function formatZoomPercentage(zoom: number, isFitMode: boolean): string {
  if (isFitMode) return 'Fit'
  return `${Math.round(zoom * 100)}%`
}
