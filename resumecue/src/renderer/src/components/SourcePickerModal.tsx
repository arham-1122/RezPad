import React, { useState, useEffect, useCallback, useRef } from 'react'
import {
  ScreenshotSourceInfo,
  DisplayInfo,
  RegionCaptureSessionInfo,
  CroppedRegionResult
} from '../../../shared/types'
import {
  CloseIcon,
  RefreshIcon,
  ShieldIcon,
  AlertCircleIcon,
  WindowIcon,
  CheckIcon,
  CropIcon,
  MonitorIcon
} from './Icons'
import { useDialogFocusTrap } from '../utils/useDialogFocusTrap'
import { RegionSelector } from './RegionSelector'

interface SourcePickerModalProps {
  isOpen: boolean
  onClose: () => void
  onSelectSource: (source: { id: string; name: string; dataUrl: string }) => void
  isMonitoringActive: boolean
}

type CaptureTab = 'screen' | 'window' | 'area'

export const SourcePickerModal: React.FC<SourcePickerModalProps> = ({
  isOpen,
  onClose,
  onSelectSource,
  isMonitoringActive
}) => {
  const [sources, setSources] = useState<ScreenshotSourceInfo[]>([])
  const [displays, setDisplays] = useState<DisplayInfo[]>([])
  const [isLoading, setIsLoading] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedSource, setSelectedSource] = useState<ScreenshotSourceInfo | null>(null)
  const [activeTab, setActiveTab] = useState<CaptureTab>('screen')

  // Region Selection State
  const [selectedDisplayId, setSelectedDisplayId] = useState<string | null>(null)
  const [regionSession, setRegionSession] = useState<RegionCaptureSessionInfo | null>(null)
  const [isRegionSelectorOpen, setIsRegionSelectorOpen] = useState<boolean>(false)
  const modalCardRef = useRef<HTMLDivElement>(null)

  useDialogFocusTrap(isOpen, modalCardRef, {
    paused: isRegionSelectorOpen
  })

  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !isRegionSelectorOpen) {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, isRegionSelectorOpen, onClose])
  const [regionCropPreview, setRegionCropPreview] = useState<CroppedRegionResult | null>(null)
  const [isStartingAreaCapture, setIsStartingAreaCapture] = useState<boolean>(false)

  // Discard region session in main process safely
  const discardActiveSession = useCallback((session: RegionCaptureSessionInfo | null) => {
    if (session && window.resumeCue?.discardRegionSession) {
      window.resumeCue.discardRegionSession(session.sessionId).catch((err) => {
        console.warn('Failed to discard region session:', err)
      })
    }
  }, [])

  const fetchSourcesAndDisplays = useCallback(async (): Promise<void> => {
    if (!isMonitoringActive) {
      setError('Monitoring is OFF. Screenshots cannot be captured or previewed.')
      setSources([])
      setDisplays([])
      return
    }

    try {
      setIsLoading(true)
      setError(null)

      if (window.resumeCue?.getScreenshotSources) {
        const list = await window.resumeCue.getScreenshotSources()
        setSources(list)
      }

      if (window.resumeCue?.getDisplays) {
        const dispList = await window.resumeCue.getDisplays()
        setDisplays(dispList)
        if (dispList.length > 0 && !selectedDisplayId) {
          const primary = dispList.find((d) => d.isPrimary) || dispList[0]
          setSelectedDisplayId(primary.id)
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to capture screen sources'
      setError(msg)
      setSources([])
    } finally {
      setIsLoading(false)
    }
  }, [isMonitoringActive, selectedDisplayId])

  const regionSessionRef = React.useRef<RegionCaptureSessionInfo | null>(null)
  useEffect(() => {
    regionSessionRef.current = regionSession
  }, [regionSession])

  useEffect(() => {
    let active = true
    Promise.resolve().then(() => {
      if (!active) return
      if (isOpen) {
        setSelectedSource(null)
        setRegionCropPreview(null)
        setIsRegionSelectorOpen(false)
        void fetchSourcesAndDisplays()
      } else {
        if (regionSessionRef.current) {
          discardActiveSession(regionSessionRef.current)
        }
        setSources([])
        setDisplays([])
        setSelectedSource(null)
        setRegionSession(null)
        setRegionCropPreview(null)
        setIsRegionSelectorOpen(false)
        setError(null)
      }
    })
    return () => {
      active = false
    }
  }, [isOpen, fetchSourcesAndDisplays, discardActiveSession])

  // Immediate abort if monitoring switches OFF while picker or region selection is open
  useEffect(() => {
    if (!isMonitoringActive && isOpen) {
      if (regionSessionRef.current) {
        discardActiveSession(regionSessionRef.current)
      }
      let active = true
      Promise.resolve().then(() => {
        if (!active) return
        setSelectedSource(null)
        setRegionSession(null)
        setRegionCropPreview(null)
        setIsRegionSelectorOpen(false)
        setSources([])
        setDisplays([])
        setError('Privacy Gate: Monitoring was switched OFF. Screenshot capture has been aborted.')
      })
      return () => {
        active = false
      }
    }
    return undefined
  }, [isMonitoringActive, isOpen, discardActiveSession])

  // Listen for region crop completion and cancellation from overlay window
  useEffect(() => {
    const unsubCompleted = window.resumeCue?.onRegionCropCompleted?.((result) => {
      setRegionCropPreview(result)
      setIsRegionSelectorOpen(false)
      setRegionSession(null)
      setIsStartingAreaCapture(false)
    })

    const unsubCancelled = window.resumeCue?.onRegionCropCancelled?.(() => {
      setIsRegionSelectorOpen(false)
      setRegionSession(null)
      setIsStartingAreaCapture(false)
    })

    return () => {
      unsubCompleted?.()
      unsubCancelled?.()
    }
  }, [])

  // Handle Tab Switch
  const handleTabChange = (tab: CaptureTab): void => {
    setSelectedSource(null)
    setRegionCropPreview(null)
    setActiveTab(tab)
  }

  // Handle Starting Area Selection
  const handleStartAreaSelection = async (displayId?: string): Promise<void> => {
    if (!isMonitoringActive) return
    const targetDispId = displayId || selectedDisplayId || undefined

    try {
      setIsStartingAreaCapture(true)
      setError(null)

      if (regionSession) {
        discardActiveSession(regionSession)
      }

      if (!window.resumeCue?.startRegionCapture) {
        throw new Error('Select Area capability is unavailable.')
      }

      const session = await window.resumeCue.startRegionCapture(targetDispId)
      setRegionSession(session)
      if (!window.resumeCue?.getActiveRegionSession) {
        setIsRegionSelectorOpen(true)
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to initialize region capture'
      setError(msg)
    } finally {
      setIsStartingAreaCapture(false)
    }
  }

  // Handle Region Crop Confirmation
  const handleRegionCropConfirmed = (result: CroppedRegionResult): void => {
    setRegionCropPreview(result)
    setIsRegionSelectorOpen(false)
  }

  // Handle Region Selector Cancel
  const handleRegionSelectorCancel = (): void => {
    setIsRegionSelectorOpen(false)
    if (regionSession) {
      discardActiveSession(regionSession)
      setRegionSession(null)
    }
  }

  // Confirm standard full-screen or window source
  const handleConfirmStandardSelection = (): void => {
    if (!selectedSource || !isMonitoringActive) return
    onSelectSource({
      id: selectedSource.id,
      name: selectedSource.name,
      dataUrl: selectedSource.thumbnailDataUrl
    })
    onClose()
  }

  // Confirm custom region crop
  const handleConfirmRegionAttachment = (): void => {
    if (!regionCropPreview || !isMonitoringActive) return
    onSelectSource({
      id: `region_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      name: regionCropPreview.name,
      dataUrl: regionCropPreview.dataUrl
    })
    if (regionSession) {
      discardActiveSession(regionSession)
      setRegionSession(null)
    }
    setRegionCropPreview(null)
    onClose()
  }

  if (!isOpen) return null

  const screenSources = sources.filter((s) => s.id.startsWith('screen:'))
  const windowSources = sources.filter((s) => !s.id.startsWith('screen:'))

  return (
    <>
      <div
        className="modal-backdrop"
        onClick={onClose}
        role="dialog"
        aria-modal="true"
        aria-labelledby="source-picker-modal-title"
      >
        <div
          ref={modalCardRef}
          tabIndex={-1}
          className="modal-card source-picker-card"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Modal Header */}
          <div className="modal-header">
            <div>
              <h3 id="source-picker-modal-title" className="modal-title">
                {regionCropPreview
                  ? 'Preview Cropped Area'
                  : selectedSource
                    ? 'Preview Screenshot'
                    : 'Capture Screenshot'}
              </h3>
              <div className="modal-subtitle">
                {regionCropPreview
                  ? 'Review the cropped region before attaching to your checkpoint'
                  : selectedSource
                    ? 'Review the captured frame before attaching to your checkpoint'
                    : 'Select Entire Screen, Application Window, or Select Area'}
              </div>
            </div>
            <button
              type="button"
              className="modal-close-btn"
              onClick={onClose}
              aria-label="Close source picker"
            >
              <CloseIcon size={18} />
            </button>
          </div>

          {/* Modal Body */}
          <div className="modal-body source-picker-body">
            {!isMonitoringActive && (
              <div className="alert-box alert-warning">
                <ShieldIcon size={18} />
                <div className="alert-content">
                  <div className="alert-title">Monitoring is OFF</div>
                  <div className="alert-text">
                    Screenshot capture is strictly disabled while monitoring is OFF. Turn monitoring
                    ON to inspect screens, windows, or select custom regions.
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

            {/* View C: Cropped Region Preview */}
            {regionCropPreview ? (
              <div className="source-preview-container">
                <div className="source-preview-meta">
                  <span className="source-badge region-badge">
                    <CropIcon size={13} />
                    <span>Custom Region</span>
                  </span>
                  <span className="source-title-text">{regionCropPreview.name}</span>
                  <span className="source-dim-pill">
                    {regionCropPreview.width} × {regionCropPreview.height} px
                  </span>
                </div>
                <div className="source-preview-frame">
                  <img
                    src={regionCropPreview.dataUrl}
                    alt={regionCropPreview.name}
                    className="source-preview-img"
                  />
                </div>
              </div>
            ) : selectedSource ? (
              /* View B: Single Selected Screen/Window Preview */
              <div className="source-preview-container">
                <div className="source-preview-meta">
                  <span className="source-badge">
                    {selectedSource.id.startsWith('screen:')
                      ? 'Entire Screen'
                      : 'Application Window'}
                  </span>
                  <span className="source-title-text">{selectedSource.name}</span>
                </div>
                <div className="source-preview-frame">
                  <img
                    src={selectedSource.thumbnailDataUrl}
                    alt={selectedSource.name}
                    className="source-preview-img"
                  />
                </div>
              </div>
            ) : (
              /* View A: Mode Tabs & Source Selection Grid */
              <>
                <div className="source-picker-toolbar">
                  <div className="source-tabs">
                    <button
                      type="button"
                      className={`source-tab-btn ${activeTab === 'screen' ? 'active' : ''}`}
                      onClick={() => handleTabChange('screen')}
                    >
                      <MonitorIcon size={14} />
                      <span>Entire Screen ({screenSources.length})</span>
                    </button>
                    <button
                      type="button"
                      className={`source-tab-btn ${activeTab === 'window' ? 'active' : ''}`}
                      onClick={() => handleTabChange('window')}
                    >
                      <WindowIcon size={14} />
                      <span>Application Window ({windowSources.length})</span>
                    </button>
                    <button
                      type="button"
                      className={`source-tab-btn ${activeTab === 'area' ? 'active' : ''}`}
                      onClick={() => handleTabChange('area')}
                    >
                      <CropIcon size={14} />
                      <span>Select Area</span>
                    </button>
                  </div>

                  {activeTab !== 'area' && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={fetchSourcesAndDisplays}
                      disabled={isLoading || !isMonitoringActive}
                      title="Refresh sources"
                    >
                      <RefreshIcon size={14} />
                      <span>{isLoading ? 'Scanning...' : 'Refresh'}</span>
                    </button>
                  )}
                </div>

                {/* Tab Content: Entire Screen */}
                {activeTab === 'screen' && (
                  <>
                    {isLoading ? (
                      <div className="source-loading-box">
                        <div className="loading-spinner"></div>
                        <span>Scanning active desktop displays...</span>
                      </div>
                    ) : screenSources.length === 0 ? (
                      <div className="source-empty-box">
                        <MonitorIcon size={32} />
                        <span>No active displays detected</span>
                      </div>
                    ) : (
                      <div className="source-grid">
                        {screenSources.map((source) => (
                          <button
                            key={source.id}
                            type="button"
                            className="source-grid-item"
                            onClick={() => setSelectedSource(source)}
                            title={`Click to preview: ${source.name}`}
                          >
                            <div className="source-thumb-wrap">
                              <img
                                src={source.thumbnailDataUrl}
                                alt={source.name}
                                className="source-thumb-img"
                              />
                              <span className="source-type-pill screen">Entire Screen</span>
                            </div>
                            <div className="source-item-title" title={source.name}>
                              {source.name}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}

                {/* Tab Content: Application Window */}
                {activeTab === 'window' && (
                  <>
                    {isLoading ? (
                      <div className="source-loading-box">
                        <div className="loading-spinner"></div>
                        <span>Scanning open application windows...</span>
                      </div>
                    ) : windowSources.length === 0 ? (
                      <div className="source-empty-box">
                        <WindowIcon size={32} />
                        <span>No available application windows detected</span>
                      </div>
                    ) : (
                      <div className="source-grid">
                        {windowSources.map((source) => (
                          <button
                            key={source.id}
                            type="button"
                            className="source-grid-item"
                            onClick={() => setSelectedSource(source)}
                            title={`Click to preview: ${source.name}`}
                          >
                            <div className="source-thumb-wrap">
                              <img
                                src={source.thumbnailDataUrl}
                                alt={source.name}
                                className="source-thumb-img"
                              />
                              <span className="source-type-pill window">App Window</span>
                            </div>
                            <div className="source-item-title" title={source.name}>
                              {source.name}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}

                {/* Tab Content: Select Area (Custom Region Capture) */}
                {activeTab === 'area' && (
                  <div className="select-area-container">
                    <div className="select-area-banner">
                      <div className="select-area-icon-wrap">
                        <CropIcon size={24} />
                      </div>
                      <div className="select-area-info">
                        <h4 className="select-area-title">Custom Region Capture</h4>
                        <p className="select-area-desc">
                          Draw a custom rectangular bounding box over any portion of your desktop.
                          The selection interface remains completely separate and will never appear
                          in your saved screenshot.
                        </p>
                      </div>
                    </div>

                    {/* Display Selection for Multi-Monitor Setups */}
                    <div className="display-picker-section">
                      <div className="display-picker-label">
                        <MonitorIcon size={16} />
                        <span>
                          {displays.length > 1
                            ? 'Select Display to Crop From:'
                            : 'Target Display:'}
                        </span>
                      </div>

                      <div className="display-cards-grid">
                        {displays.map((disp) => {
                          const isSelected = selectedDisplayId === disp.id
                          return (
                            <button
                              key={disp.id}
                              type="button"
                              className={`display-card ${isSelected ? 'selected' : ''}`}
                              onClick={() => setSelectedDisplayId(disp.id)}
                              aria-pressed={isSelected}
                            >
                              <div className="display-card-header">
                                <span className="display-name">{disp.name}</span>
                                {disp.isPrimary && (
                                  <span className="primary-pill">Primary</span>
                                )}
                              </div>
                              <div className="display-card-meta">
                                <span>
                                  Resolution: {disp.bounds.width} × {disp.bounds.height}
                                </span>
                                <span>•</span>
                                <span>DPI: {Math.round(disp.scaleFactor * 100)}%</span>
                              </div>
                            </button>
                          )
                        })}
                      </div>

                      <div className="start-area-action-row">
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => handleStartAreaSelection()}
                          disabled={!isMonitoringActive || isStartingAreaCapture}
                        >
                          <CropIcon size={16} />
                          <span>
                            {isStartingAreaCapture
                              ? 'Capturing Display Frame...'
                              : 'Start Area Selection'}
                          </span>
                        </button>
                        <span className="start-area-hint">
                          Press <strong>Esc</strong> at any time to cancel area selection.
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Modal Footer */}
          <div className="modal-footer">
            {regionCropPreview ? (
              <>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => handleStartAreaSelection()}
                  disabled={!isMonitoringActive}
                >
                  <RefreshIcon size={14} />
                  <span>Capture Again</span>
                </button>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setRegionCropPreview(null)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={handleConfirmRegionAttachment}
                    disabled={!isMonitoringActive}
                  >
                    <CheckIcon size={16} />
                    <span>Attach Screenshot</span>
                  </button>
                </div>
              </>
            ) : selectedSource ? (
              <>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setSelectedSource(null)}
                >
                  Choose Different Source
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={handleConfirmStandardSelection}
                  disabled={!isMonitoringActive}
                >
                  <CheckIcon size={16} />
                  <span>Attach This Screenshot</span>
                </button>
              </>
            ) : (
              <button type="button" className="btn btn-secondary" onClick={onClose}>
                Cancel
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Full-Screen Interactive Region Selection Overlay */}
      <RegionSelector
        isOpen={isRegionSelectorOpen}
        session={regionSession}
        onConfirmCrop={handleRegionCropConfirmed}
        onCancel={handleRegionSelectorCancel}
        isMonitoringActive={isMonitoringActive}
      />
    </>
  )
}
