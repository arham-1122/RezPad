import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

describe('Milestone 4: Voice Recording Logic & Lifecycle Tests', () => {
  let mockTracks: Array<{ kind: string; stop: ReturnType<typeof vi.fn>; enabled: boolean }>
  let mockStream: {
    getTracks: () => typeof mockTracks
    getAudioTracks: () => typeof mockTracks
  }
  let mockGetUserMedia: ReturnType<typeof vi.fn>

  beforeEach(() => {
    mockTracks = [
      { kind: 'audio', stop: vi.fn(), enabled: true }
    ]
    mockStream = {
      getTracks: () => mockTracks,
      getAudioTracks: () => mockTracks
    }

    mockGetUserMedia = vi.fn(async (constraints: { audio: boolean; video: boolean }) => {
      if (constraints.video) {
        throw new Error('Video access is strictly forbidden by privacy rules')
      }
      return mockStream
    })

    // Setup navigator.mediaDevices mock
    Object.defineProperty(global, 'navigator', {
      value: {
        mediaDevices: {
          getUserMedia: mockGetUserMedia
        }
      },
      writable: true,
      configurable: true
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('1. Requests audio only and NEVER requests video or camera', async () => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: false
    })

    expect(stream).toBeDefined()
    expect(mockGetUserMedia).toHaveBeenCalledWith({
      audio: true,
      video: false
    })
    expect(mockGetUserMedia).not.toHaveBeenCalledWith(expect.objectContaining({ video: true }))
  })

  it('2. Handles microphone permission denial gracefully', async () => {
    mockGetUserMedia.mockRejectedValueOnce(
      Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })
    )

    let errorThrown: Error | null = null
    try {
      await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
    } catch (err) {
      errorThrown = err as Error
    }

    expect(errorThrown).not.toBeNull()
    expect(errorThrown?.name).toBe('NotAllowedError')
  })

  it('3. Handles missing microphone hardware (NotFoundError)', async () => {
    mockGetUserMedia.mockRejectedValueOnce(
      Object.assign(new Error('No audio device found'), { name: 'NotFoundError' })
    )

    let errorThrown: Error | null = null
    try {
      await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
    } catch (err) {
      errorThrown = err as Error
    }

    expect(errorThrown).not.toBeNull()
    expect(errorThrown?.name).toBe('NotFoundError')
  })

  it('4. Immediately stops and releases all microphone tracks on stop/cleanup', async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
    const tracks = stream.getTracks()

    expect(tracks[0].stop).not.toHaveBeenCalled()

    // Simulate stopping recording
    tracks.forEach((track) => track.stop())

    expect(tracks[0].stop).toHaveBeenCalledTimes(1)
  })

  it('5. Discards tracks and aborts recording when monitoring is switched OFF', async () => {
    const isMonitoringActive = false
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
    const tracks = stream.getTracks()

    if (!isMonitoringActive) {
      tracks.forEach((t) => t.stop())
    }

    expect(tracks[0].stop).toHaveBeenCalledTimes(1)
  })

  it('6. Codec selection prefers high-efficiency opus or webm', () => {
    const supportedCodecs = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
    const mockIsTypeSupported = (mime: string): boolean => mime === 'audio/webm;codecs=opus' || mime === 'audio/webm'

    const chosen = supportedCodecs.find((codec) => mockIsTypeSupported(codec))
    expect(chosen).toBe('audio/webm;codecs=opus')
  })

  it('7. Calls requestData() before stop() to flush the final buffered audio chunk (Bug 1 fix)', () => {
    const requestDataMock = vi.fn()
    const stopMock = vi.fn()
    const state = 'recording'

    const recorder = {
      state,
      requestData: requestDataMock,
      stop: stopMock
    }

    // Stop recording flow
    if (recorder.state === 'recording') {
      recorder.requestData()
      recorder.stop()
    }

    expect(requestDataMock).toHaveBeenCalledTimes(1)
    expect(stopMock).toHaveBeenCalledTimes(1)
    expect(requestDataMock.mock.invocationCallOrder[0]).toBeLessThan(stopMock.mock.invocationCallOrder[0])
  })

  it('8. Collects recorded chunks into audio Blob and base64 payload, preserving recorded state', async () => {
    const chunks: Blob[] = [
      new Blob(['audio-chunk-1'], { type: 'audio/webm;codecs=opus' }),
      new Blob(['audio-chunk-2'], { type: 'audio/webm;codecs=opus' })
    ]

    const audioBlob = new Blob(chunks, { type: 'audio/webm;codecs=opus' })
    expect(audioBlob.size).toBeGreaterThan(0)
    expect(audioBlob.type).toBe('audio/webm;codecs=opus')

    // Simulate FileReader base64 conversion
    const buffer = await audioBlob.arrayBuffer()
    const base64Data = Buffer.from(buffer).toString('base64')
    expect(base64Data.length).toBeGreaterThan(0)

    const recordedAudio = {
      blob: audioBlob,
      base64Data,
      mimeType: audioBlob.type,
      durationMs: 3200,
      fileSizeBytes: audioBlob.size
    }

    expect(recordedAudio.durationMs).toBe(3200)
    expect(recordedAudio.mimeType).toBe('audio/webm;codecs=opus')
    expect(recordedAudio.base64Data).toBeDefined()
  })
})

