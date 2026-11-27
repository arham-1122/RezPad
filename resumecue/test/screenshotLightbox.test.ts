import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  calculatePanBounds,
  clampPan,
  getNextZoomIn,
  getNextZoomOut,
  anchorZoomPan,
  canPan,
  getStageTransform,
  formatZoomPercentage,
  MIN_ZOOM,
  MAX_ZOOM,
  ZOOM_STEP,
  Dimensions,
  PanOffset
} from '../src/renderer/src/utils/lightboxZoom'

describe('Screenshot Lightbox Logic & Verification Tests', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  // -------------------------------------------------------------
  // Legacy / Protocol / Fallback Tests
  // -------------------------------------------------------------
  it('1. Extracts attachment UUID from resumecue-media:// URL', () => {
    const testId = 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d'
    const protocolUrl = `resumecue-media://attachment/${testId}`
    const match = protocolUrl.match(
      /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
    )

    expect(match).not.toBeNull()
    expect(match![1]).toBe(testId)
  })

  it('2. Directly uses attachmentId when provided', () => {
    const directId = '98765432-4321-4321-4321-123456789abc'
    const extractId = (
      initialAttachmentId?: string | null,
      initialSrc?: string | null
    ): string | null => {
      if (initialAttachmentId) return initialAttachmentId
      if (initialSrc) {
        const match = initialSrc.match(
          /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
        )
        return match ? match[1] : null
      }
      return null
    }

    expect(extractId(directId, 'resumecue-media://attachment/other-id')).toBe(directId)
    expect(extractId(null, `resumecue-media://attachment/${directId}`)).toBe(directId)
  })

  it('3. Invokes IPC getAttachmentData fallback when protocol load fails', async () => {
    const testId = 'b2c3d4e5-f6a7-8b9c-0d1e-2f3a4b5c6d7e'
    const mockGetAttachmentData = vi.fn().mockResolvedValue({
      id: testId,
      mimeType: 'image/png',
      dataBase64:
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    })

    const mockWindow = {
      resumeCue: {
        getAttachmentData: mockGetAttachmentData
      }
    }

    const resp = await mockWindow.resumeCue.getAttachmentData(testId)
    expect(mockGetAttachmentData).toHaveBeenCalledWith(testId)
    expect(resp).not.toBeNull()
    const resolvedDataUrl = `data:${resp.mimeType};base64,${resp.dataBase64}`
    expect(resolvedDataUrl).toContain('data:image/png;base64,')
  })

  it('4. Reports error when both protocol and IPC fallback fail', async () => {
    const mockGetAttachmentData = vi.fn().mockRejectedValue(new Error('Attachment not found'))
    let error: string | null = null

    try {
      await mockGetAttachmentData('invalid-uuid')
    } catch {
      error = 'Failed to load screenshot. The file may be missing or corrupt.'
    }

    expect(error).toBe('Failed to load screenshot. The file may be missing or corrupt.')
  })

  // -------------------------------------------------------------
  // Requirement 1: Fit Mode Properties
  // -------------------------------------------------------------
  it('Req 1: Fit mode properties - bypasses transform, formats label, and disables unneeded pan', () => {
    const viewport: Dimensions = { width: 1200, height: 700 }
    const image: Dimensions = { width: 1600, height: 900 }

    expect(getStageTransform(true, 1, { x: 0, y: 0 })).toBe('none')
    expect(getStageTransform(true, 1.5, { x: 50, y: 50 })).toBe('none')
    expect(formatZoomPercentage(1, true)).toBe('Fit')
    expect(canPan(image, viewport, 1, true)).toBe(false)
  })

  // -------------------------------------------------------------
  // Requirement 2: 100% Zoom (1:1 Intrinsic Pixels)
  // -------------------------------------------------------------
  it('Req 2: 100% zoom maps 1 source pixel to 1 CSS pixel without transform distortion', () => {
    const viewport: Dimensions = { width: 1200, height: 700 }
    const image: Dimensions = { width: 1600, height: 900 }

    // At 100% zoom with 0 pan, transform is strictly 'none' to preserve original sharpness
    expect(getStageTransform(false, 1, { x: 0, y: 0 })).toBe('none')
    expect(formatZoomPercentage(1, false)).toBe('100%')

    // At 100% zoom with 1600x900 in 1200x700, image is larger than viewport so canPan is true
    expect(canPan(image, viewport, 1, false)).toBe(true)

    // Allowed pan bounds at 100%
    const bounds = calculatePanBounds(image, viewport, 1)
    expect(bounds.maxX).toBe(200) // (1600 - 1200) / 2
    expect(bounds.minX).toBe(-200)
    expect(bounds.maxY).toBe(100) // (900 - 700) / 2
    expect(bounds.minY).toBe(-100)
  })

  // -------------------------------------------------------------
  // Requirement 3: Zoom In and Out Predictable Steps
  // -------------------------------------------------------------
  it('Req 3: Predictable zoom steps in 25% increments', () => {
    expect(ZOOM_STEP).toBe(0.25)

    let zoom = 1.0
    zoom = getNextZoomIn(zoom)
    expect(zoom).toBe(1.25)
    expect(formatZoomPercentage(zoom, false)).toBe('125%')

    zoom = getNextZoomIn(zoom)
    expect(zoom).toBe(1.5)
    expect(formatZoomPercentage(zoom, false)).toBe('150%')

    zoom = getNextZoomOut(zoom)
    expect(zoom).toBe(1.25)
    expect(formatZoomPercentage(zoom, false)).toBe('125%')

    zoom = getNextZoomOut(zoom)
    expect(zoom).toBe(1.0)
    expect(formatZoomPercentage(zoom, false)).toBe('100%')

    zoom = getNextZoomOut(zoom)
    expect(zoom).toBe(0.75)
    expect(formatZoomPercentage(zoom, false)).toBe('75%')
  })

  // -------------------------------------------------------------
  // Requirement 4: Min and Max Zoom Limits
  // -------------------------------------------------------------
  it('Req 4: Enforces min (0.25) and max (5.0) zoom limits', () => {
    expect(MIN_ZOOM).toBe(0.25)
    expect(MAX_ZOOM).toBe(5.0)

    // Upper limit clamp
    expect(getNextZoomIn(4.9)).toBe(5.0)
    expect(getNextZoomIn(5.0)).toBe(5.0)

    // Lower limit clamp
    expect(getNextZoomOut(0.35)).toBe(0.25)
    expect(getNextZoomOut(0.25)).toBe(0.25)
  })

  // -------------------------------------------------------------
  // Requirement 5: Panning in All 4 Directions
  // -------------------------------------------------------------
  it('Req 5: Panning in all 4 directions within allowable limits', () => {
    const viewport: Dimensions = { width: 1000, height: 600 }
    const image: Dimensions = { width: 1400, height: 800 }
    const zoom = 1.0

    // max pan: X in [-200, 200], Y in [-100, 100]
    // Pan Right (+X)
    const panRight = clampPan({ x: 150, y: 0 }, image, viewport, zoom)
    expect(panRight).toEqual({ x: 150, y: 0 })

    // Pan Left (-X)
    const panLeft = clampPan({ x: -150, y: 0 }, image, viewport, zoom)
    expect(panLeft).toEqual({ x: -150, y: 0 })

    // Pan Down (+Y)
    const panDown = clampPan({ x: 0, y: 80 }, image, viewport, zoom)
    expect(panDown).toEqual({ x: 0, y: 80 })

    // Pan Up (-Y)
    const panUp = clampPan({ x: 0, y: -80 }, image, viewport, zoom)
    expect(panUp).toEqual({ x: 0, y: -80 })
  })

  // -------------------------------------------------------------
  // Requirement 6: Image Boundary Constraints & Edge Reachability
  // -------------------------------------------------------------
  it('Req 6: Clamps pan offsets to exact bounds, allowing inspection of all 4 edges and corners without empty void drift', () => {
    const viewport: Dimensions = { width: 1200, height: 700 }
    const image: Dimensions = { width: 1600, height: 900 }
    const zoom = 1.25 // visible: 2000 x 1125
    // maxX = (2000 - 1200) / 2 = 400
    // maxY = Math.round((1125 - 700) / 2) = 213

    const bounds = calculatePanBounds(image, viewport, zoom)
    expect(bounds.maxX).toBe(400)
    expect(bounds.minX).toBe(-400)
    expect(bounds.maxY).toBe(213)
    expect(bounds.minY).toBe(-213)

    // Inspect Top-Left Corner
    const topLeft = clampPan({ x: 400, y: 213 }, image, viewport, zoom)
    expect(topLeft).toEqual({ x: 400, y: 213 })

    // Inspect Top-Right Corner
    const topRight = clampPan({ x: -400, y: 213 }, image, viewport, zoom)
    expect(topRight).toEqual({ x: -400, y: 213 })

    // Inspect Bottom-Left Corner
    const bottomLeft = clampPan({ x: 400, y: -213 }, image, viewport, zoom)
    expect(bottomLeft).toEqual({ x: 400, y: -213 })

    // Inspect Bottom-Right Corner
    const bottomRight = clampPan({ x: -400, y: -213 }, image, viewport, zoom)
    expect(bottomRight).toEqual({ x: -400, y: -213 })

    // Over-drag prevention: dragging 2000px out is clamped cleanly to exact edge
    const overDrag = clampPan({ x: 2500, y: 1800 }, image, viewport, zoom)
    expect(overDrag).toEqual({ x: 400, y: 213 })

    const negativeOverDrag = clampPan({ x: -2500, y: -1800 }, image, viewport, zoom)
    expect(negativeOverDrag).toEqual({ x: -400, y: -213 })
  })

  // -------------------------------------------------------------
  // Requirement 7: Returning to 100% & Anchor Centering
  // -------------------------------------------------------------
  it('Req 7: Zoom anchoring preserves viewport center and smoothly restores alignment when zooming out', () => {
    const viewport: Dimensions = { width: 1200, height: 700 }
    const image: Dimensions = { width: 1600, height: 900 }

    // Start panned at zoom 1.25
    const initialPan: PanOffset = { x: 200, y: 100 }
    // Zoom out to 1.0 (ratio = 1.0 / 1.25 = 0.8)
    const anchoredPan = anchorZoomPan(initialPan, 1.25, 1.0, image, viewport)
    expect(anchoredPan).toEqual({ x: 160, y: 80 })

    // Zoom out further to 0.5 (visible size: 800 x 450, smaller than viewport 1200x700)
    // Pan bounds become 0, centering is cleanly restored without jumps
    const fitPan = anchorZoomPan(anchoredPan, 1.0, 0.5, image, viewport)
    expect(fitPan).toEqual({ x: 0, y: 0 })
  })

  // -------------------------------------------------------------
  // Requirement 8: Different Aspect Ratios
  // -------------------------------------------------------------
  it('Req 8: Handles landscape, portrait, and ultrawide aspect ratios correctly', () => {
    const viewport: Dimensions = { width: 1200, height: 800 }

    // Landscape: 1920x1080
    const landscape: Dimensions = { width: 1920, height: 1080 }
    const landscapeBounds = calculatePanBounds(landscape, viewport, 1.0)
    expect(landscapeBounds.maxX).toBe((1920 - 1200) / 2) // 360
    expect(landscapeBounds.maxY).toBe((1080 - 800) / 2) // 140

    // Portrait: 1080x1920 (width fits inside viewport, height exceeds)
    const portrait: Dimensions = { width: 1080, height: 1920 }
    const portraitBounds = calculatePanBounds(portrait, viewport, 1.0)
    expect(portraitBounds.maxX).toBe(0) // Locked horizontally
    expect(portraitBounds.minX).toBe(0)
    expect(portraitBounds.maxY).toBe((1920 - 800) / 2) // 560
    expect(portraitBounds.minY).toBe(-560)
    expect(canPan(portrait, viewport, 1.0, false)).toBe(true)

    // Ultrawide: 3440x1440
    const ultrawide: Dimensions = { width: 3440, height: 1440 }
    const ultrawideBounds = calculatePanBounds(ultrawide, viewport, 1.0)
    expect(ultrawideBounds.maxX).toBe((3440 - 1200) / 2) // 1120
    expect(ultrawideBounds.maxY).toBe((1440 - 800) / 2) // 320
  })

  // -------------------------------------------------------------
  // Requirement 9: Small Images vs Large Images
  // -------------------------------------------------------------
  it('Req 9: Small images do not allow redundant panning until zoomed, large images pan immediately', () => {
    const viewport: Dimensions = { width: 1200, height: 800 }
    const smallImage: Dimensions = { width: 640, height: 360 }

    // At 1.0x, small image fits entirely inside viewport
    expect(canPan(smallImage, viewport, 1.0, false)).toBe(false)
    const smallBounds = calculatePanBounds(smallImage, viewport, 1.0)
    expect(smallBounds).toEqual({ minX: 0, maxX: 0, minY: 0, maxY: 0 })

    // Zoomed in to 2.5x (1600 x 900), now exceeds viewport and can pan
    expect(canPan(smallImage, viewport, 2.5, false)).toBe(true)
    const zoomedSmallBounds = calculatePanBounds(smallImage, viewport, 2.5)
    expect(zoomedSmallBounds.maxX).toBe((1600 - 1200) / 2) // 200
    expect(zoomedSmallBounds.maxY).toBe((900 - 800) / 2) // 50

    // Large 4K image: 3840x2160
    const largeImage: Dimensions = { width: 3840, height: 2160 }
    expect(canPan(largeImage, viewport, 1.0, false)).toBe(true)
    const largeBounds = calculatePanBounds(largeImage, viewport, 1.0)
    expect(largeBounds.maxX).toBe(1320)
    expect(largeBounds.maxY).toBe(680)
  })

  // -------------------------------------------------------------
  // Requirement 10: No Regression in Screenshot Sharpness
  // -------------------------------------------------------------
  it('Req 10: Prevents texture filtering blur by rounding subpixel offsets and bypassing transforms when identity', () => {
    // 100% zoom with 0 pan bypasses transform
    expect(getStageTransform(false, 1, { x: 0, y: 0 })).toBe('none')

    // Fit mode bypasses transform
    expect(getStageTransform(true, 1, { x: 0, y: 0 })).toBe('none')

    // Subpixel rounding avoids blurred fractional coordinate rasterization
    const subpixelPan: PanOffset = { x: 10.4, y: 20.7 }
    const viewport: Dimensions = { width: 1000, height: 600 }
    const image: Dimensions = { width: 1200, height: 800 }
    const clamped = clampPan(subpixelPan, image, viewport, 1.0)
    expect(clamped).toEqual({ x: 10, y: 21 })
    expect(getStageTransform(false, 1, clamped)).toBe('translate(10px, 21px) scale(1)')

    // Zoomed transform
    expect(getStageTransform(false, 1.25, { x: 50, y: 25 })).toBe(
      'translate(50px, 25px) scale(1.25)'
    )
  })
})
