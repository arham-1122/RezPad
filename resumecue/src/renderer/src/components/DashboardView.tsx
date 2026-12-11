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
import { ElapsedDuration } from './ElapsedDuration'
import { RecoveryBanner } from './RecoveryBanner'
import { ScreenshotLightbox } from './ScreenshotLightbox'

interface DashboardViewProps {
  status: MonitoringStatus
  checkpoints: Checkpoint[]
  onEnableMonitoring?: () => void
  isUpdatingStatus?: boolean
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
  onEnableMonitoring,
  isUpdatingStatus = false,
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

      {/* Consolidated Monitoring Status & Readiness Card */}
      <section
        className={`dashboard-status-card ${
          status.enabled ? (isAway ? 'away' : 'active') : 'inactive'
        }`}
        aria-live="polite"
      >
        <div className="dashboard-status-main">
          <div className="dashboard-status-heading-row">
            <span className="banner-icon">
              {status.enabled ? (
                isAway ? <ClockIcon size={18} /> : <ActivityIcon size={18} />
              ) : (
                <ShieldIcon size={18} />
              )}
            </span>
            <h2 className="dashboard-status-title">
              {status.enabled
                ? isAway
                  ? 'Away — activity tracking paused'
                  : 'Session monitoring is active'
                : 'Activity monitoring is off'}
            </h2>
          </div>

          <p className="dashboard-status-desc">
            {status.enabled
              ? isAway
                ? 'Inactivity or lock detected. Desktop window polling and Chrome logging resume automatically when you return.'
                : 'Recording active Windows applications and Chrome tabs locally to resumecue.db.'
              : 'Monitoring defaults OFF on launch. Foreground polling, Chrome tab tracking, and new checkpoint captures remain disabled while offline.'}
          </p>

          <div className="dashboard-status-meta-row">
            <span className="dashboard-meta-chip">
              <GlobeIcon size={12} />
              <span>Chrome: {liveActivity.isExtensionConnected ? 'Connected' : 'Standby'}</span>
            </span>
            <span className="dashboard-meta-chip">
              <CheckpointIcon size={12} />
              <span>
                {checkpoints.length} {checkpoints.length === 1 ? 'Checkpoint' : 'Checkpoints'}
              </span>
            </span>
            {status.enabled && !isAway && status.sessionStartTime && (
              <span className="dashboard-meta-chip mono">
                Started {formatSessionTime(status.sessionStartTime)}
              </span>
            )}
          </div>
        </div>

        <div className="dashboard-status-actions">
          {!status.enabled && onEnableMonitoring && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={onEnableMonitoring}
              disabled={isUpdatingStatus}
            >
              <span>{isUpdatingStatus ? 'Enabling...' : 'Enable monitoring'}</span>
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={onNavigateToActivity}>
            Activity Timeline →
          </button>
        </div>
      </section>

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
                    <ElapsedDuration
                      startedAt={liveActivity.currentDesktopSession.startedAt}
                      prefix="Active for "
                      active={status.enabled}
                    />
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
                    <ElapsedDuration
                      startedAt={liveActivity.currentBrowserSession.startedAt}
                      prefix="Active for "
                      active={status.enabled}
                    />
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
              Recent Checkpoints
            </h2>
            <div className="section-subtitle">
              {status.enabled
                ? 'Saved notes, voice memos, and screenshots stored locally'
                : 'Creating, editing, voice recording, and screenshots require monitoring ON; saved checkpoints remain readable and deletable.'}
            </div>
          </div>

          <div className="checkpoint-action-wrapper">
            <button
              className={`btn btn-sm ${status.enabled ? 'btn-primary' : 'btn-secondary-disabled'}`}
              title={
                status.enabled
                  ? 'Record a context checkpoint (Ctrl+Alt+Shift+S)'
                  : 'Enable monitoring to create checkpoints, record voice notes, or capture screenshots'
              }
              onClick={onOpenCreate}
              disabled={!status.enabled}
            >
              <PlusIcon size={14} />
              <span>New checkpoint</span>
            </button>
            {checkpoints.length > 0 && (
              <button className="btn btn-secondary btn-sm" onClick={onNavigateToCheckpoints}>
                View all ({checkpoints.length}) →
              </button>
            )}
          </div>
        </div>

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
