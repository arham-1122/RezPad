import React, { useState } from 'react'
import {
  RecoveryContext,
  Checkpoint,
  RecoveryEvidenceLevel
} from '../../../shared/types'
import {
  ClockIcon,
  CloseIcon,
  WindowIcon,
  GlobeIcon,
  CheckpointIcon,
  ShieldIcon,
  AlertCircleIcon,
  ImageIcon,
  CheckIcon,
  ActivityIcon
} from './Icons'
import { AudioPlayer } from './AudioPlayer'
import { ScreenshotLightbox } from './ScreenshotLightbox'
import {
  formatLocalTime,
  formatRelativeTime,
  formatDuration,
  formatDurationMs
} from '../utils/dateFormat'

interface RecoveryBannerProps {
  context: RecoveryContext | null
  onDismiss: () => void
  onViewCheckpoint: (checkpoint: Checkpoint) => void
  onNavigateToActivity: () => void
  onOpenLightbox?: (src: string, title?: string, attachmentId?: string) => void
  onContextUpdated?: (updated: RecoveryContext) => void
  dismissLabel?: string
}

const EVIDENCE_LABELS: Record<RecoveryEvidenceLevel, string> = {
  strong: 'Strong Context',
  partial: 'Partial Context',
  minimal: 'Minimal Context',
  empty: 'No Context Recorded'
}

function getReasonLabel(reason: 'idle' | 'locked' | 'suspend'): string {
  if (reason === 'locked') return 'Screen Locked'
  if (reason === 'suspend') return 'System Sleep'
  return 'Inactivity Threshold'
}

export const RecoveryBanner: React.FC<RecoveryBannerProps> = ({
  context,
  onDismiss,
  onViewCheckpoint,
  onNavigateToActivity,
  onOpenLightbox,
  onContextUpdated,
  dismissLabel = 'Dismiss'
}) => {
  const [showTimeline, setShowTimeline] = useState<boolean>(false)
  const [actionFeedback, setActionFeedback] = useState<string | null>(null)
  const [excludingKey, setExcludingKey] = useState<string | null>(null)
  const [lightboxImage, setLightboxImage] = useState<{
    src: string
    attachmentId?: string
    title: string
  } | null>(null)

  if (!context) return null

  const openScreenshotPreview = (src: string, title: string, attachmentId?: string): void => {
    if (onOpenLightbox) {
      onOpenLightbox(src, title, attachmentId)
    } else {
      setLightboxImage({ src, attachmentId, title })
    }
  }

  const evidenceLevel: RecoveryEvidenceLevel = context.evidenceQuality?.level ?? (
    context.lastDesktop || context.lastBrowser || context.checkpoint ? 'partial' : 'empty'
  )

  const handleOpenSafeUrl = async (url: string | null | undefined): Promise<void> => {
    if (!url) {
      setActionFeedback('No safe HTTP/HTTPS URL is available to reopen for this entry.')
      return
    }
    try {
      const opened = await window.resumeCue.openSafeUrl(url)
      if (!opened) {
        setActionFeedback(
          'Blocked or unavailable URL: only HTTP/HTTPS web links can be opened safely.'
        )
      } else {
        setActionFeedback(`Reopened in browser: ${url}`)
      }
    } catch {
      setActionFeedback('Unable to launch browser for this link.')
    }
  }

  const handleCopyUrl = async (url: string | null | undefined): Promise<void> => {
    if (!url) return
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(url)
        setActionFeedback('URL copied to clipboard.')
      } else {
        setActionFeedback(`URL: ${url}`)
      }
    } catch {
      setActionFeedback(`Copy failed — URL: ${url}`)
    }
  }

  const handleExcludeItem = async (itemKey: string): Promise<void> => {
    if (!context.interruption.id || context.interruption.id === 'interruption-fallback') return
    if (!window.resumeCue?.excludeRecoveryItem) return
    try {
      setExcludingKey(itemKey)
      const updated = await window.resumeCue.excludeRecoveryItem(context.interruption.id, itemKey)
      if (updated && onContextUpdated) {
        onContextUpdated(updated)
      }
      setActionFeedback('Removed item from this recovery view (activity history preserved).')
    } catch {
      setActionFeedback('Failed to remove item from recovery view.')
    } finally {
      setExcludingKey(null)
    }
  }

  // Reconcile new associatedCheckpoints with fallback legacy context.checkpoint for test/compat parity
  const displayedCheckpoints =
    context.associatedCheckpoints && context.associatedCheckpoints.length > 0
      ? context.associatedCheckpoints
      : context.checkpoint
      ? [
          {
            itemKey: `checkpoint:${context.checkpoint.id}`,
            checkpoint: context.checkpoint,
            relationship: 'nearby' as const,
            reason: 'Recent context checkpoint prior to interruption',
            offsetFromInterruptionMs: 0
          }
        ]
      : []

  // Reconcile browser tabs cleanly
  const displayedTabs =
    context.browserTabs && context.browserTabs.length > 0
      ? context.browserTabs
      : context.lastBrowser
      ? [
          {
            itemKey: `tab:${(context.lastBrowser.url || context.lastBrowser.tabTitle || 'tab').toLowerCase()}`,
            sessionId: 'legacy-browser',
            browserName: context.lastBrowser.browserName || 'Google Chrome',
            tabTitle: context.lastBrowser.tabTitle || 'Active Browser Tab',
            url: context.lastBrowser.url,
            isSafeUrl: Boolean(
              context.lastBrowser.url && /^\s*https?:\/\//i.test(context.lastBrowser.url)
            ),
            unavailableReason: context.lastBrowser.url ? null : 'No URL recorded for this tab.',
            startedAt: context.lastBrowser.endedAt || context.interruption.startedAt,
            endedAt: context.lastBrowser.endedAt || context.interruption.startedAt,
            durationMs: 0
          }
        ]
      : []

  const latestDesktopStep =
    context.desktopSequence && context.desktopSequence.length > 0
      ? context.desktopSequence[context.desktopSequence.length - 1]
      : null

  const awayWindowText = context.interruption.endedAt
    ? `${formatLocalTime(context.interruption.startedAt)} – ${formatLocalTime(context.interruption.endedAt)}`
    : formatLocalTime(context.interruption.startedAt)

  return (
    <section
      className="recovery-banner-card"
      aria-label="Work context recovery"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !lightboxImage) {
          onDismiss()
        }
      }}
    >
      {/* 1. Header Bar */}
      <div className="recovery-header">
        <div className="recovery-welcome-wrap">
          <div className="recovery-icon-well" aria-hidden="true">
            <ClockIcon size={18} />
          </div>
          <div className="recovery-title-block">
            <div className="recovery-welcome-row">
              <h2 className="recovery-heading">Welcome back — context ready</h2>
              <span className="recovery-away-pill">Away {context.formattedDuration}</span>
              <span className="milestone-badge badge-neutral">
                {getReasonLabel(context.interruption.reason)}
              </span>
              <span className={`recovery-evidence-pill recovery-evidence-${evidenceLevel}`}>
                {evidenceLevel === 'strong' ? <CheckIcon size={12} /> : <AlertCircleIcon size={12} />}
                <span>{EVIDENCE_LABELS[evidenceLevel]}</span>
              </span>
            </div>
            <div className="recovery-time-sub">
              {awayWindowText} · No activity recorded during absence
            </div>
          </div>
        </div>

        <div className="recovery-header-actions">
          {context.timeline && context.timeline.length > 0 && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setShowTimeline((prev) => !prev)}
            >
              <ActivityIcon size={13} />
              <span>{showTimeline ? 'Hide Timeline' : `Timeline (${context.timeline.length})`}</span>
            </button>
          )}

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onDismiss}
            title="Dismisses this recovery banner without deleting any checkpoints or activity history"
            aria-label="Dismiss recovery banner"
          >
            <CloseIcon size={14} />
            <span>{dismissLabel}</span>
          </button>
        </div>
      </div>

      {/* 2. Honest Evidence Completeness & Staleness Warnings */}
      {context.evidenceQuality &&
        (context.evidenceQuality.isStale || context.evidenceQuality.warnings.length > 0) && (
          <div className="recovery-warning-bar">
            <AlertCircleIcon size={14} />
            <div>
              <strong>{context.evidenceQuality.summary}</strong>{' '}
              {context.evidenceQuality.warnings[0]}
            </div>
          </div>
        )}

      {/* 3. Reconstructed Pre-Interruption Work Session Summary */}
      {context.workSession && (
        <div className="recovery-session-strip">
          <div className="recovery-session-strip-top">
            <div className="recovery-session-heading-wrap">
              <span className="recovery-source-tag grouped">Grouped session</span>
              <strong>Reconstructed Work Session</strong>
              <span>
                {formatLocalTime(context.workSession.startedAt)} –{' '}
                {formatLocalTime(context.workSession.endedAt)}
              </span>
              <span className="recovery-session-elapsed">
                ({formatDuration(context.workSession.startedAt, context.workSession.endedAt)} elapsed)
              </span>
            </div>
            <div className="recovery-meta-strip">
              <span>
                Active focus:{' '}
                <strong>{formatDurationMs(context.workSession.activeDurationMs)}</strong>
              </span>
              <span>•</span>
              <span>{context.workSession.activityCount} grouped event(s)</span>
            </div>
          </div>

          {context.workSession.reconstructionNotes.length > 0 && (
            <div className="recovery-session-notes">
              {context.workSession.reconstructionNotes.join(' ')}
            </div>
          )}
        </div>
      )}

      {/* 4. Three Structured Recovery Context Cards */}
      <div className="recovery-cards-grid">
        {/* Card A: Last Active Desktop Application & Sequence */}
        <div className="recovery-context-box">
          <div className="box-header">
            <div className="box-title-with-icon">
              <WindowIcon size={14} />
              <span>Last active window</span>
              <span className="recovery-source-tag recorded">Recorded</span>
            </div>
            <div className="recovery-tab-actions">
              {context.lastDesktop?.endedAt && (
                <span className="box-time-ago">{formatRelativeTime(context.lastDesktop.endedAt)}</span>
              )}
              {latestDesktopStep && (
                <button
                  type="button"
                  className="recovery-item-remove-btn"
                  onClick={() => handleExcludeItem(latestDesktopStep.itemKey)}
                  disabled={excludingKey === latestDesktopStep.itemKey}
                  title="Remove inaccurate app entry from this recovery view"
                  aria-label="Remove inaccurate desktop entry"
                >
                  <CloseIcon size={12} />
                </button>
              )}
            </div>
          </div>

          <div className="box-body">
            {context.lastDesktop ? (
              <div className="observed-session-content">
                <div className="observed-app-name">
                  {context.lastDesktop.applicationName ||
                    context.lastDesktop.processName ||
                    'Windows App'}
                </div>
                {context.lastDesktop.windowTitle && (
                  <div className="observed-window-title" title={context.lastDesktop.windowTitle}>
                    {context.lastDesktop.windowTitle}
                  </div>
                )}

                {context.desktopSequence && context.desktopSequence.length > 1 && (
                  <div className="recovery-sequence-list" title="Recent pre-interruption sequence">
                    {context.desktopSequence.slice(-4).map((step) => (
                      <span key={step.sessionId} className="recovery-sequence-chip">
                        {step.applicationName}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="empty-checkpoint-notice">
                No recent foreground desktop application recorded before this interruption.
              </div>
            )}
          </div>

          <div className="box-footer">
            <span className="empty-checkpoint-notice">
              Local record only — RezPad never executes desktop binaries automatically.
            </span>
          </div>
        </div>

        {/* Card B: Relevant Browser Tabs & Safe Resume */}
        <div className="recovery-context-box">
          <div className="box-header">
            <div className="box-title-with-icon">
              <GlobeIcon size={14} />
              <span>Browser Tabs ({displayedTabs.length})</span>
              <span className="recovery-source-tag chrome">Recorded (Chrome)</span>
            </div>
            {context.lastBrowser?.endedAt && (
              <span className="box-time-ago">{formatRelativeTime(context.lastBrowser.endedAt)}</span>
            )}
          </div>

          <div className="box-body">
            {displayedTabs.length > 0 ? (
              <div className="recovery-tab-list">
                {displayedTabs.slice(0, 4).map((tab) => (
                  <div key={tab.itemKey} className="recovery-tab-row">
                    <div className="recovery-tab-meta">
                      <div className="observed-tab-title" title={tab.tabTitle}>
                        {tab.tabTitle}
                      </div>
                      <div
                        className="observed-url-text"
                        title={tab.url || tab.unavailableReason || ''}
                      >
                        {tab.url || tab.unavailableReason || 'URL unavailable'}
                      </div>
                    </div>

                    <div className="recovery-tab-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={!tab.isSafeUrl}
                        onClick={() => handleOpenSafeUrl(tab.url)}
                        title={
                          tab.isSafeUrl
                            ? 'Reopen verified HTTP/HTTPS page in default browser'
                            : tab.unavailableReason || 'Cannot safely reopen this URL scheme'
                        }
                      >
                        Reopen
                      </button>

                      {tab.url && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => handleCopyUrl(tab.url)}
                          title="Copy URL to clipboard"
                        >
                          Copy
                        </button>
                      )}

                      <button
                        type="button"
                        className="recovery-item-remove-btn"
                        disabled={excludingKey === tab.itemKey}
                        onClick={() => handleExcludeItem(tab.itemKey)}
                        title="Hide this tab from recovery suggestions"
                        aria-label={`Hide ${tab.tabTitle} from recovery`}
                      >
                        <CloseIcon size={12} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="empty-checkpoint-notice">
                No Chrome companion tab activity recorded before this interruption.
              </div>
            )}
          </div>
        </div>

        {/* Card C: Associated Checkpoints (Direct vs Nearby) */}
        <div className="recovery-context-box recovery-context-box-full">
          <div className="box-header">
            <div className="box-title-with-icon">
              <CheckpointIcon size={14} />
              <span>Checkpoints ({displayedCheckpoints.length})</span>
            </div>
            {displayedCheckpoints[0] && (
              <span className="box-time-ago">
                {formatRelativeTime(displayedCheckpoints[0].checkpoint.createdAt)}
              </span>
            )}
          </div>

          <div className="box-body">
            {displayedCheckpoints.length > 0 ? (
              displayedCheckpoints.slice(0, 2).map((assoc) => {
                const cp = assoc.checkpoint
                const audioAtts = (cp.attachments || []).filter((a) => a.type === 'audio')
                const imageAtts = (cp.attachments || []).filter((a) => a.type === 'image')

                return (
                  <div key={cp.id} className="recovery-checkpoint-item">
                    <div className="recovery-cp-head">
                      <span className={`recovery-rel-badge recovery-rel-${assoc.relationship}`}>
                        {assoc.relationship === 'direct' ? 'Direct Match' : 'Nearby'}
                      </span>
                      <button
                        type="button"
                        className="recovery-item-remove-btn"
                        disabled={excludingKey === assoc.itemKey}
                        onClick={() => handleExcludeItem(assoc.itemKey)}
                        title="Exclude checkpoint from this recovery view (never deletes saved checkpoint)"
                        aria-label="Exclude checkpoint from recovery"
                      >
                        <CloseIcon size={12} />
                      </button>
                    </div>

                    <p className="recovery-checkpoint-text">
                      {cp.content || 'Media-only context checkpoint'}
                    </p>

                    <div className="recovery-session-notes">{assoc.reason}</div>

                    {(audioAtts.length > 0 || imageAtts.length > 0) && (
                      <div className="recovery-media-inline">
                        {audioAtts.slice(0, 1).map((att) => (
                          <AudioPlayer
                            key={att.id}
                            src={`resumecue-media://attachment/${att.id}`}
                            attachmentId={att.id}
                            durationMs={att.durationMs}
                            title="Checkpoint Voice Note"
                          />
                        ))}

                        {imageAtts.slice(0, 2).map((att) => (
                          <button
                            key={att.id}
                            type="button"
                            className="recovery-thumb-btn"
                            onClick={() =>
                              openScreenshotPreview(
                                `resumecue-media://attachment/${att.id}`,
                                cp.content || 'Checkpoint Screenshot',
                                att.id
                              )
                            }
                          >
                            <ImageIcon size={13} />
                            <span>Inspect Screenshot</span>
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="recovery-cp-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => onViewCheckpoint(cp)}
                      >
                        View Full Checkpoint
                      </button>
                    </div>
                  </div>
                )
              })
            ) : (
              <div className="empty-checkpoint-notice">
                No user checkpoints associated with this interruption window.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 5. Collapsible Chronological Recovery Timeline */}
      {showTimeline && context.timeline && context.timeline.length > 0 && (
        <div className="recovery-timeline-panel">
          <div className="recovery-session-strip-top">
            <div className="box-title-with-icon">
              <ActivityIcon size={14} />
              <span>Chronological Pre-Interruption & Return Timeline</span>
            </div>
            <span className="recovery-timeline-time">{context.timeline.length} events</span>
          </div>

          <div className="recovery-timeline-list">
            {context.timeline.map((ev) => (
              <div key={ev.id} className="recovery-timeline-item">
                <span className="recovery-timeline-dot" />
                <div className="recovery-timeline-content">
                  <div className="recovery-timeline-head">
                    <span className="recovery-timeline-title">{ev.title}</span>
                    <span className="recovery-timeline-time">{formatLocalTime(ev.timestamp)}</span>
                  </div>
                  {ev.subtitle && <div className="recovery-timeline-sub">{ev.subtitle}</div>}
                </div>

                {ev.kind === 'browser_tab' && ev.isSafeUrl && ev.url && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => handleOpenSafeUrl(ev.url)}
                  >
                    Reopen
                  </button>
                )}

                {ev.kind === 'screenshot' && ev.attachmentId && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() =>
                      openScreenshotPreview(
                        `resumecue-media://attachment/${ev.attachmentId}`,
                        ev.title,
                        ev.attachmentId
                      )
                    }
                  >
                    Preview
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 6. Footer Action & Feedback Bar */}
      <div className="recovery-footer-bar">
        <div className="recovery-meta-strip">
          <ShieldIcon size={13} />
          <span>100% deterministic local reconstruction</span>
          {actionFeedback && (
            <span className="recovery-action-feedback">• {actionFeedback}</span>
          )}
        </div>

        <div className="recovery-header-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onNavigateToActivity}
          >
            Open Activity & Recovery History
          </button>

          <button type="button" className="btn btn-secondary btn-sm" onClick={onDismiss}>
            {dismissLabel}
          </button>
        </div>
      </div>

      {lightboxImage && (
        <ScreenshotLightbox
          isOpen={true}
          onClose={() => setLightboxImage(null)}
          imageSrc={lightboxImage.src}
          attachmentId={lightboxImage.attachmentId}
          title={lightboxImage.title}
        />
      )}
    </section>
  )
}
