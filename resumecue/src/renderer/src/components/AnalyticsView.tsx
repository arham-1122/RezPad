import React, { useState, useEffect, useCallback } from 'react'
import { AnalyticsSummary } from '../../../shared/types'
import {
  BarChartIcon,
  ClockIcon,
  ActivityIcon,
  WindowIcon,
  GlobeIcon,
  RefreshIcon,
  ShieldIcon,
  AlertCircleIcon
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

function formatWeekdayShort(dateStr: string): string {
  try {
    const d = new Date(dateStr + 'T00:00:00')
    return d.toLocaleDateString([], { weekday: 'short' })
  } catch {
    return dateStr.slice(-2)
  }
}

export const AnalyticsView: React.FC = () => {
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null)
  const [isLoading, setIsLoading] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)

  const loadAnalytics = useCallback(async (): Promise<void> => {
    if (!window.resumeCue?.getAnalyticsSummary) return
    try {
      setIsLoading(true)
      setError(null)
      const data = await window.resumeCue.getAnalyticsSummary()
      setSummary(data)
    } catch (err: unknown) {
      console.error('Failed to load analytics summary:', err)
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Unable to load analytics metrics from local SQLite database.'
      )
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
        if (isMounted) {
          setSummary(data)
          setError(null)
        }
      })
      .catch((err: unknown) => {
        console.error('Failed to load analytics summary:', err)
        if (isMounted) {
          setError(
            err instanceof Error && err.message
              ? err.message
              : 'Unable to load analytics metrics from local SQLite database.'
          )
        }
      })
      .finally(() => {
        if (isMounted) setIsLoading(false)
      })
    return () => {
      isMounted = false
    }
  }, [])

  const dailyStats = summary?.dailyStats ?? []
  const maxDailyMs = dailyStats.reduce((max, day) => (day.activeMs > max ? day.activeMs : max), 0)
  const peakDayDate =
    maxDailyMs > 0
      ? dailyStats.reduce(
          (best, day) => (day.activeMs > best.activeMs ? day : best),
          dailyStats[0]
        )?.date
      : null

  return (
    <div className="content-scrollable analytics-view-container">
      {error && (
        <div className="alert-box error analytics-error-banner" role="alert">
          <AlertCircleIcon size={16} />
          <div className="analytics-error-text">
            <strong>Failed to load analytics:</strong> {error}
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void loadAnalytics()}
            disabled={isLoading}
          >
            Retry
          </button>
        </div>
      )}

      {/* Header + Today-Scoped KPI Tiles */}
      <section className="section-card">
        <div className="section-header">
          <div>
            <h2 className="section-title">
              <BarChartIcon size={16} />
              Productivity &amp; Interruption Analytics
            </h2>
            <div className="section-subtitle">
              Locally calculated metrics from your foreground Windows activity and Chrome sessions
            </div>
          </div>

          <div className="analytics-header-actions">
            <span className="milestone-badge">Today&apos;s Snapshot</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void loadAnalytics()}
              disabled={isLoading}
              title="Refresh analytics"
            >
              <RefreshIcon size={14} />
              <span>{isLoading ? 'Refreshing...' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        <div className="analytics-metrics-grid">
          <div className="stat-tile">
            <div className="stat-tile-header">
              <span className="stat-tile-label">Today&apos;s Active Time</span>
              <ClockIcon size={14} className="stat-tile-icon" />
            </div>
            <div className="stat-tile-value">
              {isLoading && !summary
                ? '—'
                : summary
                  ? formatDurationMs(summary.todayActiveMs)
                  : '0s'}
            </div>
            <div className="stat-tile-subtitle">Today&apos;s recorded desktop &amp; browser focus</div>
          </div>

          <div className="stat-tile">
            <div className="stat-tile-header">
              <span className="stat-tile-label">Today&apos;s Context Switches</span>
              <ActivityIcon size={14} className="stat-tile-icon" />
            </div>
            <div className="stat-tile-value">
              {isLoading && !summary ? '—' : summary ? summary.todaySessionsCount : 0}
            </div>
            <div className="stat-tile-subtitle">Today&apos;s window &amp; browser tab transitions</div>
          </div>

          <div className="stat-tile">
            <div className="stat-tile-header">
              <span className="stat-tile-label">Today&apos;s Away Periods</span>
              <ClockIcon size={14} className="stat-tile-icon" />
            </div>
            <div className="stat-tile-value">
              {isLoading && !summary ? '—' : summary ? summary.todayInterruptionCount : 0}
            </div>
            <div className="stat-tile-subtitle">Today&apos;s inactivity, lock &amp; sleep gaps</div>
          </div>

          <div className="stat-tile">
            <div className="stat-tile-header">
              <span className="stat-tile-label">Today&apos;s Avg Away Duration</span>
              <ClockIcon size={14} className="stat-tile-icon" />
            </div>
            <div className="stat-tile-value">
              {isLoading && !summary
                ? '—'
                : summary
                  ? formatDurationMs(summary.averageAwayDurationMs)
                  : '0s'}
            </div>
            <div className="stat-tile-subtitle">Mean duration of today&apos;s completed away periods</div>
          </div>
        </div>
      </section>

      {/* Rolling 7-Day Daily Recorded Activity Column Chart */}
      <section className="section-card">
        <div className="section-header">
          <div>
            <h3 className="section-title">
              <BarChartIcon size={15} />
              Daily Recorded Activity (Rolling 7 Days)
            </h3>
            <div className="section-subtitle">
              Wall-clock foreground active focus per day with peak-day amber highlight
            </div>
          </div>
          <div className="analytics-chart-legend">
            <span className="analytics-legend-item">
              <span className="analytics-legend-dot peak" aria-hidden="true" />
              Peak day
            </span>
            <span className="analytics-legend-item">
              <span className="analytics-legend-dot regular" aria-hidden="true" />
              Active focus
            </span>
          </div>
        </div>

        {isLoading && !summary ? (
          <div className="analytics-loading-box" role="status">
            <div className="loading-spinner" />
            <span>Calculating rolling 7-day SQLite aggregates...</span>
          </div>
        ) : dailyStats.length > 0 ? (
          <>
            <div className="analytics-column-chart" role="img" aria-label="Rolling 7-day recorded activity bar chart">
              {dailyStats.map((day) => {
                const isPeak = peakDayDate !== null && day.date === peakDayDate && day.activeMs > 0
                const heightPercent =
                  maxDailyMs > 0 && day.activeMs > 0
                    ? Math.max(8, Math.round((day.activeMs / maxDailyMs) * 100))
                    : 4
                return (
                  <div
                    key={day.date}
                    className="analytics-col-item"
                    title={`${formatDateLabel(day.date)}: ${formatDurationMs(day.activeMs)} (${day.checkpointCount} checkpoints, ${day.interruptionCount} away periods)`}
                  >
                    <div className="analytics-col-value">
                      {day.activeMs > 0 ? formatDurationMs(day.activeMs) : '0s'}
                    </div>
                    <div className="analytics-col-track">
                      <div
                        className={`analytics-col-bar ${
                          isPeak ? 'peak' : day.activeMs > 0 ? 'filled' : 'zero'
                        }`}
                        style={{ height: `${heightPercent}%` }}
                      />
                    </div>
                    <div className={`analytics-col-label ${isPeak ? 'peak' : ''}`}>
                      {formatWeekdayShort(day.date)}
                    </div>
                  </div>
                )
              })}
            </div>
            <div className="analytics-scope-note">
              Shows recorded active window focus only; gaps represent paused monitoring or away periods.
            </div>
          </>
        ) : (
          <div className="empty-state-box">
            <div className="empty-state-title">No 7-day activity recorded yet</div>
            <div className="empty-state-text">
              Enable monitoring while working to build daily foreground and interruption rollups.
            </div>
          </div>
        )}
      </section>

      {/* Top Applications & Domains Grid (All-Time) */}
      <div className="analytics-details-grid">
        {/* Top 5 Desktop Applications */}
        <section className="section-card">
          <div className="section-header">
            <div>
              <h3 className="section-title">
                <WindowIcon size={15} />
                Top Desktop Applications (All-Time)
              </h3>
              <div className="section-subtitle">
                All-time local share ranked by recorded foreground duration
              </div>
            </div>
            <span className="milestone-badge">All-Time</span>
          </div>

          {isLoading && !summary ? (
            <div className="analytics-loading-box" role="status">
              <div className="loading-spinner" />
              <span>Loading top applications...</span>
            </div>
          ) : summary && summary.topApplications.length > 0 ? (
            <div className="analytics-bars-list">
              {summary.topApplications.map((app, idx) => (
                <div key={`${app.applicationName}-${idx}`} className="analytics-bar-item">
                  <div className="analytics-bar-labels">
                    <span className="analytics-item-name" title={app.applicationName}>
                      {app.applicationName}
                    </span>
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
            <div className="empty-state-box">
              <div className="empty-state-title">No desktop application data</div>
              <div className="empty-state-text">
                Enable session monitoring to begin recording application usage metrics.
              </div>
            </div>
          )}
        </section>

        {/* Top 5 Browser Domains */}
        <section className="section-card">
          <div className="section-header">
            <div>
              <h3 className="section-title">
                <GlobeIcon size={15} />
                Top Browser Domains (All-Time)
              </h3>
              <div className="section-subtitle">
                All-time web focus recorded through Chrome companion
              </div>
            </div>
            <span className="milestone-badge">All-Time</span>
          </div>

          {isLoading && !summary ? (
            <div className="analytics-loading-box" role="status">
              <div className="loading-spinner" />
              <span>Loading top domains...</span>
            </div>
          ) : summary && summary.topDomains.length > 0 ? (
            <div className="analytics-bars-list">
              {summary.topDomains.map((dom, idx) => (
                <div key={`${dom.domain}-${idx}`} className="analytics-bar-item">
                  <div className="analytics-bar-labels">
                    <span className="analytics-item-name" title={dom.domain}>
                      {dom.domain}
                    </span>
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
            <div className="empty-state-box">
              <div className="empty-state-title">No browser domain data</div>
              <div className="empty-state-text">
                Load the Chrome companion from <code>extensions/chrome</code> to track web activity.
              </div>
            </div>
          )}
        </section>
      </div>

      {/* 7-Day Trend Breakdown Table */}
      <section className="section-card">
        <div className="section-header">
          <div>
            <h3 className="section-title">
              <ClockIcon size={15} />
              7-Day Activity &amp; Interruption Breakdown
            </h3>
            <div className="section-subtitle">Daily active duration, saved checkpoints, and away periods</div>
          </div>
        </div>

        {dailyStats.length > 0 ? (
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
                {dailyStats.map((day) => (
                  <tr key={day.date}>
                    <td>
                      <span className="time-primary">{formatDateLabel(day.date)}</span>
                    </td>
                    <td>
                      <span className="duration-pill">{formatDurationMs(day.activeMs)}</span>
                    </td>
                    <td>
                      <span className="analytics-count-cell">{day.checkpointCount} saved</span>
                    </td>
                    <td>
                      <span className="analytics-count-cell">{day.interruptionCount} away</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-state-box">
            <div className="empty-state-title">No daily history yet</div>
            <div className="empty-state-text">
              Daily aggregates will appear automatically as you work with RezPad.
            </div>
          </div>
        )}
      </section>

      {/* Privacy Guarantee Footer */}
      <div className="activity-privacy-footer">
        <ShieldIcon size={14} />
        <span>
          <strong>100% Local &amp; Private:</strong> All analytics and metrics are computed on-the-fly using
          embedded SQLite aggregate queries. No data leaves your computer.
        </span>
      </div>
    </div>
  )
}

