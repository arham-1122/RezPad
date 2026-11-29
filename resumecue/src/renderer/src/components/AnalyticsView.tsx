import React, { useState, useEffect, useCallback } from 'react'
import { AnalyticsSummary } from '../../../shared/types'
import {
  BarChartIcon,
  ClockIcon,
  ActivityIcon,
  WindowIcon,
  GlobeIcon,
  RefreshIcon,
  ShieldIcon
} from './Icons'
import { formatDurationMs } from '../utils/dateFormat'

function formatDateLabel(dateStr: string): string {
  try {
    const d = new Date(dateStr + 'T00:00:00')
    return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
  } catch {
    return dateStr
  }
}

export const AnalyticsView: React.FC = () => {
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null)
  const [isLoading, setIsLoading] = useState<boolean>(true)

  const loadAnalytics = useCallback(async (): Promise<void> => {
    if (!window.resumeCue?.getAnalyticsSummary) return
    try {
      setIsLoading(true)
      const data = await window.resumeCue.getAnalyticsSummary()
      setSummary(data)
    } catch (err) {
      console.error('Failed to load analytics summary:', err)
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    let isMounted = true
    if (!window.resumeCue?.getAnalyticsSummary) {
      void Promise.resolve().then(() => {
        if (isMounted) setIsLoading(false)
      })
      return
    }
    window.resumeCue
      .getAnalyticsSummary()
      .then((data) => {
        if (isMounted) setSummary(data)
      })
      .catch((err) => {
        console.error('Failed to load analytics summary:', err)
      })
      .finally(() => {
        if (isMounted) setIsLoading(false)
      })
    return () => {
      isMounted = false
    }
  }, [])

  return (
    <div className="content-scrollable">
      {/* Header card */}
      <div className="section-card">
        <div className="section-header">
          <div>
            <h2 className="section-title">
              <BarChartIcon size={16} />
              Productivity & Interruption Analytics
            </h2>
            <div className="section-subtitle">
              Locally calculated metrics from your foreground Windows activity and Chrome sessions
            </div>
          </div>

          <button
            className="btn btn-secondary btn-sm"
            onClick={loadAnalytics}
            disabled={isLoading}
            title="Refresh analytics"
          >
            <RefreshIcon size={14} />
            <span>Refresh</span>
          </button>
        </div>

        {/* 4 Key Performance Metric Tiles */}
        <div className="analytics-metrics-grid">
          <div className="stat-tile">
            <div className="stat-tile-header">
              <span className="stat-tile-label">Today&apos;s Active Time</span>
              <ClockIcon size={14} className="stat-tile-icon" />
            </div>
            <div className="stat-tile-value">
              {summary ? formatDurationMs(summary.todayActiveMs) : '0s'}
            </div>
            <div className="stat-tile-subtitle">Wall-clock desktop or browser focus</div>
          </div>

          <div className="stat-tile">
            <div className="stat-tile-header">
              <span className="stat-tile-label">Context Switches</span>
              <ActivityIcon size={14} className="stat-tile-icon" />
            </div>
            <div className="stat-tile-value">
              {summary ? summary.todaySessionsCount : 0}
            </div>
            <div className="stat-tile-subtitle">Window and browser tab transitions</div>
          </div>

          <div className="stat-tile">
            <div className="stat-tile-header">
              <span className="stat-tile-label">Today&apos;s Away Periods</span>
              <ClockIcon size={14} className="stat-tile-icon" />
            </div>
            <div className="stat-tile-value">
              {summary ? summary.todayInterruptionCount : 0}
            </div>
            <div className="stat-tile-subtitle">Inactivity and screen locks detected</div>
          </div>

          <div className="stat-tile">
            <div className="stat-tile-header">
              <span className="stat-tile-label">Average Away Duration</span>
              <ClockIcon size={14} className="stat-tile-icon" />
            </div>
            <div className="stat-tile-value">
              {summary ? formatDurationMs(summary.averageAwayDurationMs) : '0s'}
            </div>
            <div className="stat-tile-subtitle">Mean duration of today&apos;s completed away periods</div>
          </div>
        </div>
      </div>

      {/* Top Applications & Domains Grid */}
      <div className="analytics-details-grid">
        {/* Top 5 Desktop Applications */}
        <div className="section-card">
          <div className="section-header">
            <div>
              <h3 className="section-title">
                <WindowIcon size={15} />
                Top Desktop Applications
              </h3>
              <div className="section-subtitle">Ranked by total foreground focus duration</div>
            </div>
          </div>

          {summary && summary.topApplications.length > 0 ? (
            <div className="analytics-bars-list">
              {summary.topApplications.map((app, idx) => (
                <div key={idx} className="analytics-bar-item">
                  <div className="analytics-bar-labels">
                    <span className="analytics-item-name">{app.applicationName}</span>
                    <span className="analytics-item-meta">
                      {formatDurationMs(app.totalDurationMs)} ({app.percentage}%)
                    </span>
                  </div>
                  <div className="analytics-bar-track">
                    <div
                      className="analytics-bar-fill primary"
                      style={{ width: `${Math.max(4, Math.min(100, app.percentage))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="empty-state-box" style={{ padding: 'var(--space-4)' }}>
              <div className="empty-state-title">No desktop application data</div>
              <div className="empty-state-text">
                Enable session monitoring to begin recording application usage metrics.
              </div>
            </div>
          )}
        </div>

        {/* Top 5 Browser Domains */}
        <div className="section-card">
          <div className="section-header">
            <div>
              <h3 className="section-title">
                <GlobeIcon size={15} />
                Top Browser Domains
              </h3>
              <div className="section-subtitle">Web context recorded through Chrome companion</div>
            </div>
          </div>

          {summary && summary.topDomains.length > 0 ? (
            <div className="analytics-bars-list">
              {summary.topDomains.map((dom, idx) => (
                <div key={idx} className="analytics-bar-item">
                  <div className="analytics-bar-labels">
                    <span className="analytics-item-name">{dom.domain}</span>
                    <span className="analytics-item-meta">
                      {formatDurationMs(dom.totalDurationMs)} ({dom.percentage}%)
                    </span>
                  </div>
                  <div className="analytics-bar-track">
                    <div
                      className="analytics-bar-fill secondary"
                      style={{ width: `${Math.max(4, Math.min(100, dom.percentage))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="empty-state-box" style={{ padding: 'var(--space-4)' }}>
              <div className="empty-state-title">No browser domain data</div>
              <div className="empty-state-text">
                Load the Chrome companion from <code>extensions/chrome</code> to track web activity.
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 7-Day Trend Breakdown */}
      <div className="section-card">
        <div className="section-header">
          <div>
            <h3 className="section-title">
              <ClockIcon size={15} />
              7-Day Activity & Interruption History
            </h3>
            <div className="section-subtitle">Daily active duration, checkpoints, and interruptions</div>
          </div>
        </div>

        {summary && summary.dailyStats.length > 0 ? (
          <div className="sessions-table-wrapper">
            <table className="sessions-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th style={{ width: '180px' }}>Active Duration</th>
                  <th style={{ width: '140px' }}>Checkpoints</th>
                  <th style={{ width: '140px' }}>Interruptions</th>
                </tr>
              </thead>
              <tbody>
                {summary.dailyStats.map((day) => (
                  <tr key={day.date}>
                    <td>
                      <span className="time-primary">{formatDateLabel(day.date)}</span>
                    </td>
                    <td>
                      <span className="duration-pill">{formatDurationMs(day.activeMs)}</span>
                    </td>
                    <td>
                      <span className="session-pid">{day.checkpointCount} saved</span>
                    </td>
                    <td>
                      <span className="session-pid">{day.interruptionCount} away</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-state-box" style={{ padding: 'var(--space-4)' }}>
            <div className="empty-state-title">No daily history yet</div>
            <div className="empty-state-text">
              Daily aggregates will appear automatically as you work with RezPad.
            </div>
          </div>
        )}
      </div>

      {/* Privacy Guarantee Footer */}
      <div className="activity-privacy-footer" style={{ marginTop: 'var(--space-4)' }}>
        <ShieldIcon size={14} />
        <span>
          <strong>100% Local & Private:</strong> All analytics and metrics are computed on-the-fly using
          embedded SQLite aggregate queries. No data leaves your computer.
        </span>
      </div>
    </div>
  )
}

