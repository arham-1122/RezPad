import React, { useState, useEffect } from 'react'
import {
  MonitoringStatus,
  Checkpoint,
  ActivityStatus,
  RecoveryContext
} from '../../../shared/types'
import {
  ShieldIcon,
  ActivityIcon,
  CheckpointIcon,
  ClockIcon,
  PlusIcon,
  WindowIcon,
  GlobeIcon
} from './Icons'
import { CheckpointCard } from './CheckpointCard'
import { formatDuration } from '../utils/dateFormat'
import { RecoveryBanner } from './RecoveryBanner'
import { ScreenshotLightbox } from './ScreenshotLightbox'

interface DashboardViewProps {
  status: MonitoringStatus
  checkpoints: Checkpoint[]
  onOpenCreate: () => void
  onView: (checkpoint: Checkpoint) => void
  onEdit: (checkpoint: Checkpoint) => void
  onDelete: (checkpoint: Checkpoint) => void
  onNavigateToCheckpoints: () => void
  onNavigateToActivity: () => void
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  status,
  checkpoints,
  onOpenCreate,
  onView,
  onEdit,
  onDelete,
  onNavigateToCheckpoints,
  onNavigateToActivity
}) => {
  const [liveActivity, setLiveActivity] = useState<ActivityStatus>({
    isMonitoringActive: false,
    presenceState: 'monitoring-off',
    isExtensionConnected: false,
    currentDesktopSession: null,
    currentBrowserSession: null
  })
  const [recoveryContext, setRecoveryContext] = useState<RecoveryContext | null>(null)
  const [lightboxImage, setLightboxImage] = useState<{
    src: string
    title: string
    attachmentId?: string
  } | null>(null)
  const [, setTicker] = useState<number>(0)

  // Listen to live activity updates and recovery triggers
  useEffect(() => {
    let isMounted = true

    if (window.resumeCue?.getCurrentActivity) {
      window.resumeCue
        .getCurrentActivity()
        .then((act) => {
          if (isMounted) setLiveActivity(act)
        })
        .catch(console.error)
    }

    if (window.resumeCue?.getRecoveryContext) {
      window.resumeCue
        .getRecoveryContext()
        .then((ctx) => {
          if (isMounted && ctx) setRecoveryContext(ctx)
        })
        .catch(console.error)
    }

    const unsubActivity = window.resumeCue?.onActivityUpdated
      ? window.resumeCue.onActivityUpdated((act) => {
          if (isMounted) setLiveActivity(act)
        })
      : undefined

    const unsubRecovery = window.resumeCue?.onRecoveryTriggered
      ? window.resumeCue.onRecoveryTriggered((ctx) => {
          if (isMounted) setRecoveryContext(ctx)
        })
      : undefined

    return () => {
      isMounted = false
      if (unsubActivity) unsubActivity()
      if (unsubRecovery) unsubRecovery()
    }
  }, [])

  // 1-second interval timer for elapsed session duration
  useEffect(() => {
    if (!status.enabled) return
    const timer = setInterval(() => {
      setTicker((prev) => prev + 1)
    }, 1000)
    return () => clearInterval(timer)
  }, [status.enabled])

  const formatSessionTime = (startTime: number | null): string => {
    if (!startTime) return 'No active session'
    return new Date(startTime).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    })
  }

  const recentCheckpoints = checkpoints.slice(0, 3)

  const isAway =
    liveActivity.presenceState === 'idle' ||
    liveActivity.presenceState === 'locked' ||
    liveActivity.presenceState === 'suspended'

  return (
    <div className="content-scrollable">
      {/* Recovery Banner (rendered upon return from interruption) */}
      <RecoveryBanner
        context={recoveryContext}
        onDismiss={() => {
          if (window.resumeCue?.dismissRecovery) {
            window.resumeCue
              .dismissRecovery(recoveryContext?.interruption.id)
              .catch(console.error)
          }
          setRecoveryContext(null)
        }}
        onViewCheckpoint={onView}
        onNavigateToActivity={onNavigateToActivity}
        onContextUpdated={(updated) => setRecoveryContext(updated)}
        onOpenLightbox={(src, title, attachmentId) =>
          setLightboxImage({ src, title: title || 'Checkpoint Screenshot', attachmentId })
        }
      />

      {/* Workspace Overview Strip */}
      <div className="dashboard-summary-strip" aria-label="Workspace overview">
        <div className="dashboard-summary-item">
          <div className="dashboard-summary-meta">
            <span className="dashboard-summary-label">Privacy Gate</span>
            <span className="dashboard-summary-value">
              {status.enabled ? (isAway ? 'Paused (Away)' : 'Monitoring Active') : 'OFF — Enforced'}
            </span>
          </div>
          <ShieldIcon size={16} />
        </div>

        <div className="dashboard-summary-item">
          <div className="dashboard-summary-meta">
            <span className="dashboard-summary-label">Chrome Companion</span>
            <span className="dashboard-summary-value">
              {liveActivity.isExtensionConnected ? 'Connected' : 'Standby'}
            </span>
          </div>
          <GlobeIcon size={16} />
        </div>

        <div className="dashboard-summary-item">
          <div className="dashboard-summary-meta">
            <span className="dashboard-summary-label">Saved Checkpoints</span>
            <span className="dashboard-summary-value">{checkpoints.length} Local</span>
          </div>
          <CheckpointIcon size={16} />
        </div>
      </div>

      {/* Monitoring Status Strip */}
      <div
        className={`notice-banner ${
          status.enabled ? (isAway ? 'away' : 'active') : 'inactive'
        }`}
        role="region"
        aria-live="polite"
      >
        <div className="banner-icon">
          {status.enabled ? (
            isAway ? <ClockIcon size={20} /> : <ActivityIcon size={20} />
          ) : (
            <ShieldIcon size={20} />
          )}
        </div>
        <div className="banner-content">
          <div className="banner-heading">
            {status.enabled
              ? isAway
                ? 'Away — Activity Tracking Paused'
                : 'Session Monitoring Active'
              : 'Monitoring is OFF — Privacy Gate Enforced'}
          </div>
          <div className="banner-message">
            {status.enabled
              ? isAway
                ? 'User away detected. Desktop application tracking and browser logging are suspended until user activity resumes.'
                : 'Tracking active foreground Windows applications and Chrome tabs locally. Changes in work context are recorded in SQLite.'
              : 'RezPad is in zero-collection mode. Window polling, browser messaging, and database session writes are disabled.'}
          </div>
          <div className="banner-meta">
            {status.enabled ? (
              <span>
                {isAway
                  ? 'Presence: Inactivity Standby'
                  : `Session started: ${formatSessionTime(status.sessionStartTime)} • 1s Polling + Native Host`}
              </span>
            ) : (
              <span>Privacy Gate: Zero Data Capture</span>
            )}
          </div>
        </div>
      </div>

      {/* Active Work Context Console */}
      <section className="section-card">
        <div className="section-header">
          <div>
            <h2 className="section-title">
              <ActivityIcon size={16} />
              Current Work Context
            </h2>
            <div className="section-subtitle">
              Live foreground Windows application and active Chrome tab
            </div>
          </div>

          <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
            <button className="btn btn-secondary btn-sm" onClick={onNavigateToActivity}>
              Activity Timeline →
            </button>
          </div>
        </div>

        <div className="dashboard-live-grid">
          {/* Desktop App Card */}
          <div
            className={`dashboard-context-card ${
              status.enabled && liveActivity.currentDesktopSession ? 'active' : ''
            }`}
          >
            <div className="context-card-badge desktop">
              <WindowIcon size={14} />
              <span>Active Desktop Application</span>
            </div>

            {status.enabled && liveActivity.currentDesktopSession ? (
              <div className="context-card-details">
                <div className="context-app-title">
                  {liveActivity.currentDesktopSession.applicationName ||
                    liveActivity.currentDesktopSession.processName}
                  {liveActivity.currentDesktopSession.processId && (
                    <span className="live-card-pid">
                      PID: {liveActivity.currentDesktopSession.processId}
                    </span>
                  )}
                </div>
                <div
                  className="context-window-title"
                  title={liveActivity.currentDesktopSession.windowTitle || ''}
                >
                  {liveActivity.currentDesktopSession.windowTitle || '(No window title)'}
                </div>
                <div className="context-meta-row">
                  <span className="context-duration-badge">
                    Active for {formatDuration(liveActivity.currentDesktopSession.startedAt, null)}
                  </span>
                </div>
              </div>
            ) : (
              <div className="context-empty-desc">
                {status.enabled
                  ? isAway
                    ? 'Paused while away — tracking resumes on return'
                    : 'Detecting active foreground window...'
                  : 'Monitoring is OFF — Switch monitoring ON to begin tracking'}
              </div>
            )}
          </div>

          {/* Chrome Tab Card */}
          <div
            className={`dashboard-context-card ${
              status.enabled && liveActivity.currentBrowserSession ? 'active' : ''
            }`}
          >
            <div className="context-card-badge browser">
              <GlobeIcon size={14} />
              <span>Active Browser Tab (Chrome)</span>
            </div>

            {status.enabled && liveActivity.currentBrowserSession ? (
              <div className="context-card-details">
                <div className="context-app-title">
                  {liveActivity.currentBrowserSession.browserName || 'Google Chrome'}
                </div>
                <div
                  className="context-window-title"
                  title={liveActivity.currentBrowserSession.tabTitle || ''}
                >
                  {liveActivity.currentBrowserSession.tabTitle || '(No tab title)'}
                </div>
                <div className="context-meta-row">
                  <span className="context-duration-badge">
                    Active for {formatDuration(liveActivity.currentBrowserSession.startedAt, null)}
                  </span>
                  <span
                    className="context-url-preview"
                    title={liveActivity.currentBrowserSession.url || ''}
                  >
                    {liveActivity.currentBrowserSession.url}
                  </span>
                </div>
              </div>
            ) : (
              <div className="context-empty-desc">
                {!liveActivity.isExtensionConnected ? (
                  <span>Extension standby. Install companion from <code>extensions/chrome</code>.</span>
                ) : status.enabled ? (
                  isAway
                    ? 'Paused while away — browser tracking suspended'
                    : 'Extension connected — waiting for active tab switch...'
                ) : (
                  'Monitoring is OFF — Switch monitoring ON to begin tracking'
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Recent Checkpoints Section */}
      <section className="section-card" aria-labelledby="checkpoints-heading">
        <div className="section-header">
          <div>
            <h2 id="checkpoints-heading" className="section-title">
              <CheckpointIcon size={16} />
              Recent Context Checkpoints
            </h2>
            <div className="section-subtitle">
              Saved recovery points, work summaries, and visual cues
            </div>
          </div>

          <div className="checkpoint-action-wrapper" style={{ display: 'flex', gap: 'var(--space-2)' }}>
            <button
              className={`btn btn-sm ${status.enabled ? 'btn-primary' : 'btn-secondary-disabled'}`}
              title={
                status.enabled
                  ? 'Record a context checkpoint (Ctrl+Alt+Shift+S)'
                  : 'Monitoring must be enabled to save new checkpoints'
              }
              onClick={onOpenCreate}
              disabled={!status.enabled}
            >
              <PlusIcon size={14} />
              <span>New Checkpoint</span>
            </button>
            {checkpoints.length > 0 && (
              <button className="btn btn-secondary btn-sm" onClick={onNavigateToCheckpoints}>
                View All ({checkpoints.length}) →
              </button>
            )}
          </div>
        </div>

        {!status.enabled && (
          <div className="inline-requirement-notice">
            <ShieldIcon size={14} />
            <span>
              <strong>Monitoring is OFF:</strong> Toggle Session Monitoring ON to capture new checkpoints. Existing checkpoints remain fully accessible.
            </span>
          </div>
        )}

        {recentCheckpoints.length > 0 ? (
          <div className="checkpoints-list-container">
            <div className="checkpoints-grid">
              {recentCheckpoints.map((cp) => (
                <CheckpointCard
                  key={cp.id}
                  checkpoint={cp}
                  onView={onView}
                  onEdit={onEdit}
                  onDelete={onDelete}
                  isMonitoringActive={status.enabled}
                />
              ))}
            </div>
          </div>
        ) : (
          <div className="empty-state-box">
            <div className="empty-state-icon">
              <CheckpointIcon size={24} />
            </div>
            <div className="empty-state-title">No checkpoints recorded yet</div>
            <p className="empty-state-text">
              Capture a context checkpoint whenever you step away or switch tasks. Summarize your focus, attach voice notes, or capture screenshots to quickly resume later.
            </p>
            {status.enabled && (
              <button className="btn btn-primary btn-sm" onClick={onOpenCreate}>
                <PlusIcon size={14} />
                <span>Create Checkpoint</span>
              </button>
            )}
          </div>
        )}
      </section>

      {/* Lightbox for screenshots */}
      {lightboxImage && (
        <ScreenshotLightbox
          isOpen={true}
          onClose={() => setLightboxImage(null)}
          imageSrc={lightboxImage.src}
          attachmentId={lightboxImage.attachmentId}
          title={lightboxImage.title}
        />
      )}
    </div>
  )
}
