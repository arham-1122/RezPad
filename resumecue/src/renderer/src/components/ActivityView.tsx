import React, { useState, useEffect, useCallback, useRef } from 'react'
import {
  ActivitySession,
  ActivityStatus,
  ActivitySourceType,
  InterruptionPeriod,
  WorkSession,
  RecoveryHistoryEntry,
  RecoveryContext,
  Checkpoint
} from '../../../shared/types'
import {
  ActivityIcon,
  WindowIcon,
  GlobeIcon,
  RefreshIcon,
  ShieldIcon,
  AlertCircleIcon,
  SearchIcon,
  ClockIcon
} from './Icons'
import {
  formatDurationMs,
  formatDuration,
  formatLocalTime,
  formatLocalDate
} from '../utils/dateFormat'
import { ElapsedDuration } from './ElapsedDuration'
import { RecoveryBanner } from './RecoveryBanner'

interface ActivityViewProps {
  isMonitoringActive: boolean
  onViewCheckpoint?: (checkpoint: Checkpoint) => void
}

const PAGE_SIZE = 50
const HISTORY_PAGE_SIZE = 15

function getInterruptionBadgeInfo(reason: string): { label: string; badgeClass: string } {
  if (reason === 'suspend') {
    return { label: 'SLEEP', badgeClass: 'suspend' }
  }
  if (reason === 'locked') {
    return { label: 'LOCKED', badgeClass: 'desktop' }
  }
  if (reason === 'idle') {
    return { label: 'IDLE', badgeClass: 'browser' }
  }
  return { label: reason.toUpperCase(), badgeClass: 'browser' }
}

export const ActivityView: React.FC<ActivityViewProps> = ({
  isMonitoringActive,
  onViewCheckpoint
}) => {
  const [viewMode, setViewMode] = useState<'log' | 'sessions' | 'recovery'>('log')
  const [sessions, setSessions] = useState<ActivitySession[]>([])
  const [totalCount, setTotalCount] = useState<number | null>(null)
  const [workSessions, setWorkSessions] = useState<WorkSession[]>([])
  const [workSessionsLoading, setWorkSessionsLoading] = useState<boolean>(false)
  const [workSessionsError, setWorkSessionsError] = useState<string | null>(null)
  const [recoveryHistory, setRecoveryHistory] = useState<RecoveryHistoryEntry[]>([])
  const [recoveryTotalCount, setRecoveryTotalCount] = useState<number>(0)
  const [recoveryPage, setRecoveryPage] = useState<number>(0)
  const [recoveryLoading, setRecoveryLoading] = useState<boolean>(false)
  const [recoveryError, setRecoveryError] = useState<string | null>(null)
  const [inspectedRecovery, setInspectedRecovery] = useState<RecoveryContext | null>(null)
  const [inspectedLoading, setInspectedLoading] = useState<boolean>(false)
  const [inspectedError, setInspectedError] = useState<string | null>(null)
  const [interruptions, setInterruptions] = useState<InterruptionPeriod[]>([])
  const [showInterruptions, setShowInterruptions] = useState<boolean>(false)
  const [liveStatus, setLiveStatus] = useState<ActivityStatus>({
    isMonitoringActive: false,
    presenceState: 'monitoring-off',
    isExtensionConnected: false,
    currentDesktopSession: null,
    currentBrowserSession: null
  })
  const [lastBrowserSession, setLastBrowserSession] = useState<ActivitySession | null>(null)

  const isChromeForeground =
    Boolean(liveStatus.currentDesktopSession?.processName?.toLowerCase().includes('chrome')) ||
    Boolean(liveStatus.currentDesktopSession?.applicationName?.toLowerCase().includes('chrome'))
  const isBrowserLive = Boolean(
    isMonitoringActive && liveStatus.currentBrowserSession && isChromeForeground
  )
  const [selectedSource, setSelectedSource] = useState<'all' | ActivitySourceType>('all')
  const [selectedDateFilter, setSelectedDateFilter] = useState<'all' | 'today' | 'yesterday'>('all')
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState<string>('')
  const [page, setPage] = useState<number>(0)
  const [isLoading, setIsLoading] = useState<boolean>(true)
  const [sessionsError, setSessionsError] = useState<string | null>(null)

  const isMountedRef = useRef<boolean>(true)
  const viewModeRef = useRef<'log' | 'sessions' | 'recovery'>('log')
  const logReqIdRef = useRef<number>(0)
  const workSessionsReqIdRef = useRef<number>(0)
  const recoveryReqIdRef = useRef<number>(0)
  const inspectReqIdRef = useRef<number>(0)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  useEffect(() => {
    viewModeRef.current = viewMode
  }, [viewMode])

  useEffect(() => {
    const trimmed = searchQuery.trim()
    if (!trimmed) {
      const id = setTimeout(() => {
        setDebouncedSearchQuery('')
      }, 0)
      return () => clearTimeout(id)
    }
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery)
    }, 200)
    return () => clearTimeout(timer)
  }, [searchQuery])

  const querySessionsData = useCallback(async (): Promise<{
    sessions: ActivitySession[]
    total: number | null
  }> => {
    if (!window.resumeCue?.getActivitySessions) {
      return { sessions: [], total: 0 }
    }
    const baseFilter = {
      sourceType: selectedSource === 'all' ? undefined : selectedSource,
      searchQuery: debouncedSearchQuery.trim() || undefined,
      dateFilter: selectedDateFilter === 'all' ? undefined : selectedDateFilter
    }
    const [data, count] = await Promise.all([
      window.resumeCue.getActivitySessions({
        ...baseFilter,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE
      }),
      window.resumeCue.getActivityCount
        ? window.resumeCue.getActivityCount(baseFilter)
        : Promise.resolve(null)
    ])
    return { sessions: data, total: count }
  }, [selectedSource, selectedDateFilter, debouncedSearchQuery, page])

  // Async fetcher (sets React state only after await so effect calls satisfy react-hooks/set-state-in-effect)
  const fetchSessionsAsync = useCallback(async (): Promise<void> => {
    const reqId = ++logReqIdRef.current
    if (!window.resumeCue?.getActivitySessions) {
      await Promise.resolve()
      if (isMountedRef.current && reqId === logReqIdRef.current) {
        setIsLoading(false)
        setSessionsError(null)
      }
      return
    }
    try {
      const { sessions: data, total } = await querySessionsData()
      if (!isMountedRef.current || reqId !== logReqIdRef.current) return
      setSessions(data)
      setTotalCount(total)
      setSessionsError(null)
    } catch (err) {
      if (!isMountedRef.current || reqId !== logReqIdRef.current) return
      console.error('Failed to load activity sessions:', err)
      setSessionsError(
        err instanceof Error && err.message ? err.message : 'Unable to load activity sessions.'
      )
    } finally {
      if (isMountedRef.current && reqId === logReqIdRef.current) {
        setIsLoading(false)
      }
    }
  }, [querySessionsData])

  // Load activity log interactively with immediate loading indicator
  const loadSessions = useCallback(async (): Promise<void> => {
    setIsLoading(true)
    setSessionsError(null)
    await fetchSessionsAsync()
  }, [fetchSessionsAsync])

  const loadSessionsRef = useRef(loadSessions)
  useEffect(() => {
    loadSessionsRef.current = loadSessions
  }, [loadSessions])

  // Fetch initial live status & subscribe to updates
  useEffect(() => {
    let isMounted = true

    if (window.resumeCue?.getCurrentActivity) {
      window.resumeCue
        .getCurrentActivity()
        .then((status) => {
          if (isMounted) {
            setLiveStatus(status)
            if (status.currentBrowserSession) {
              setLastBrowserSession(status.currentBrowserSession)
            }
          }
        })
        .catch(console.error)
    }

    if (window.resumeCue?.getInterruptions) {
      window.resumeCue
        .getInterruptions(25)
        .then((records) => {
          if (isMounted) setInterruptions(records)
        })
        .catch((err) => {
          console.error('Failed to load interruptions:', err)
        })
    }

    const unsubActivity = window.resumeCue?.onActivityUpdated
      ? window.resumeCue.onActivityUpdated((newStatus) => {
          if (isMounted) {
            setLiveStatus(newStatus)
            if (newStatus.currentBrowserSession) {
              setLastBrowserSession(newStatus.currentBrowserSession)
            }
            void loadSessionsRef.current()
          }
        })
      : undefined

    const unsubExt = window.resumeCue?.onExtensionStatusChanged
      ? window.resumeCue.onExtensionStatusChanged((connected) => {
          if (isMounted) {
            setLiveStatus((prev) => ({ ...prev, isExtensionConnected: connected }))
          }
        })
      : undefined

    return () => {
      isMounted = false
      if (unsubActivity) unsubActivity()
      if (unsubExt) unsubExt()
    }
  }, [])

  // Reload history when active on log tab or when filters change
  useEffect(() => {
    if (viewMode !== 'log') return
    let active = true
    void Promise.resolve().then(() => {
      if (active && isMountedRef.current) {
        void fetchSessionsAsync()
      }
    })
    return () => {
      active = false
      logReqIdRef.current += 1
    }
  }, [viewMode, fetchSessionsAsync])

  const handleSourceChange = (source: 'all' | ActivitySourceType): void => {
    setIsLoading(true)
    setSessionsError(null)
    setSelectedSource(source)
    setPage(0)
  }

  const handleDateChange = (dateFilter: 'all' | 'today' | 'yesterday'): void => {
    setIsLoading(true)
    setSessionsError(null)
    setSelectedDateFilter(dateFilter)
    setPage(0)
  }

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    setIsLoading(true)
    setSessionsError(null)
    setSearchQuery(e.target.value)
    setPage(0)
  }

  const switchViewMode = useCallback((nextMode: 'log' | 'sessions' | 'recovery'): void => {
    if (nextMode === viewModeRef.current) return
    viewModeRef.current = nextMode
    if (nextMode === 'sessions') {
      setWorkSessionsLoading(true)
      setWorkSessionsError(null)
    } else {
      setWorkSessionsLoading(false)
    }
    if (nextMode === 'recovery') {
      setRecoveryLoading(true)
      setRecoveryError(null)
    } else {
      setRecoveryLoading(false)
    }
    if (nextMode === 'log') {
      setIsLoading(true)
      setSessionsError(null)
    }
    setViewMode(nextMode)
  }, [])

  const fetchWorkSessionsAsync = useCallback(async (): Promise<void> => {
    const reqId = ++workSessionsReqIdRef.current
    if (!window.resumeCue?.getWorkSessions) {
      await Promise.resolve()
      if (isMountedRef.current && reqId === workSessionsReqIdRef.current) {
        setWorkSessionsLoading(false)
        setWorkSessionsError(null)
      }
      return
    }
    try {
      const items = await window.resumeCue.getWorkSessions({ limit: 30 })
      if (
        !isMountedRef.current ||
        reqId !== workSessionsReqIdRef.current ||
        viewModeRef.current !== 'sessions'
      ) {
        return
      }
      setWorkSessions(items)
      setWorkSessionsError(null)
    } catch (err) {
      if (
        !isMountedRef.current ||
        reqId !== workSessionsReqIdRef.current ||
        viewModeRef.current !== 'sessions'
      ) {
        return
      }
      console.error('Failed to load reconstructed work sessions:', err)
      setWorkSessionsError(
        err instanceof Error && err.message
          ? err.message
          : 'Unable to load reconstructed work sessions.'
      )
    } finally {
      if (
        isMountedRef.current &&
        reqId === workSessionsReqIdRef.current &&
        viewModeRef.current === 'sessions'
      ) {
        setWorkSessionsLoading(false)
      }
    }
  }, [])

  const refreshWorkSessions = useCallback(async (): Promise<void> => {
    setWorkSessionsLoading(true)
    setWorkSessionsError(null)
    await fetchWorkSessionsAsync()
  }, [fetchWorkSessionsAsync])

  const fetchRecoveryHistoryAsync = useCallback(async (): Promise<void> => {
    const reqId = ++recoveryReqIdRef.current
    if (!window.resumeCue?.getRecoveryHistory) {
      await Promise.resolve()
      if (isMountedRef.current && reqId === recoveryReqIdRef.current) {
        setRecoveryLoading(false)
        setRecoveryError(null)
      }
      return
    }
    try {
      const result = await window.resumeCue.getRecoveryHistory({
        limit: HISTORY_PAGE_SIZE,
        offset: recoveryPage * HISTORY_PAGE_SIZE,
        includeDismissed: true
      })
      if (
        !isMountedRef.current ||
        reqId !== recoveryReqIdRef.current ||
        viewModeRef.current !== 'recovery'
      ) {
        return
      }
      setRecoveryHistory(result.entries)
      setRecoveryTotalCount(result.totalCount)
      setRecoveryError(null)
    } catch (err) {
      if (
        !isMountedRef.current ||
        reqId !== recoveryReqIdRef.current ||
        viewModeRef.current !== 'recovery'
      ) {
        return
      }
      console.error('Failed to load recovery history:', err)
      setRecoveryError(
        err instanceof Error && err.message ? err.message : 'Unable to load recovery history.'
      )
    } finally {
      if (
        isMountedRef.current &&
        reqId === recoveryReqIdRef.current &&
        viewModeRef.current === 'recovery'
      ) {
        setRecoveryLoading(false)
      }
    }
  }, [recoveryPage])

  const refreshRecoveryHistory = useCallback(async (): Promise<void> => {
    setRecoveryLoading(true)
    setRecoveryError(null)
    await fetchRecoveryHistoryAsync()
  }, [fetchRecoveryHistoryAsync])

  useEffect(() => {
    if (viewMode !== 'sessions') return
    let active = true
    void Promise.resolve().then(() => {
      if (active && isMountedRef.current) {
        void fetchWorkSessionsAsync()
      }
    })
    return () => {
      active = false
      workSessionsReqIdRef.current += 1
    }
  }, [viewMode, fetchWorkSessionsAsync])

  useEffect(() => {
    if (viewMode !== 'recovery') return
    let active = true
    void Promise.resolve().then(() => {
      if (active && isMountedRef.current) {
        void fetchRecoveryHistoryAsync()
      }
    })
    return () => {
      active = false
      recoveryReqIdRef.current += 1
    }
  }, [viewMode, fetchRecoveryHistoryAsync])

  const handleInspectRecovery = async (interruptionId: string): Promise<void> => {
    if (!window.resumeCue?.getRecoveryForInterruption) return
    if (inspectedRecovery?.interruption.id === interruptionId) {
      inspectReqIdRef.current += 1
      setInspectedRecovery(null)
      setInspectedError(null)
      return
    }
    const reqId = ++inspectReqIdRef.current
    setInspectedLoading(true)
    setInspectedError(null)
    try {
      const ctx = await window.resumeCue.getRecoveryForInterruption(interruptionId)
      if (
        !isMountedRef.current ||
        reqId !== inspectReqIdRef.current ||
        viewModeRef.current !== 'recovery'
      ) {
        return
      }
      setInspectedRecovery(ctx)
    } catch (err) {
      if (
        !isMountedRef.current ||
        reqId !== inspectReqIdRef.current ||
        viewModeRef.current !== 'recovery'
      ) {
        return
      }
      console.error('Failed to reconstruct recovery context:', err)
      setInspectedError(
        err instanceof Error && err.message
          ? err.message
          : 'Unable to reconstruct recovery context for this interruption.'
      )
    } finally {
      if (isMountedRef.current && reqId === inspectReqIdRef.current) {
        setInspectedLoading(false)
      }
    }
  }

  const handleOpenSafeTab = async (url: string | null): Promise<void> => {
    if (!url || !window.resumeCue?.openSafeUrl) return
    await window.resumeCue.openSafeUrl(url)
  }

  return (
    <div className="activity-view-container content-scrollable">
      {/* Top Banner if monitoring is OFF */}
      {!isMonitoringActive && (
        <div className="monitoring-paused-banner">
          <div className="paused-banner-icon">
            <AlertCircleIcon size={18} />
          </div>
          <div className="paused-banner-text">
            <strong>Monitoring is paused.</strong>
            <span>
              Windows foreground window polling and Chrome extension tab recording are inactive.
              Toggle Session Monitoring ON in the header to resume tracking.
            </span>
          </div>
        </div>
      )}

      {/* Live Active Context Console */}
      <section className="live-context-section">
        <div className="section-title-row">
          <div className="section-title-wrapper">
            <span
              className="live-pulse-indicator"
              style={{
                backgroundColor: isMonitoringActive
                  ? 'var(--status-active)'
                  : 'var(--text-disabled)'
              }}
            />
            <h2 className="section-title">Current Live Context</h2>
          </div>
          <div className="extension-badge-wrapper">
            <span
              className={`ext-status-pill ${
                !liveStatus.isExtensionConnected
                  ? 'disconnected'
                  : isChromeForeground && liveStatus.currentBrowserSession
                    ? 'active-live'
                    : 'connected'
              }`}
            >
              <GlobeIcon size={13} />
              {!liveStatus.isExtensionConnected
                ? 'Chrome Companion Standby'
                : isChromeForeground
                  ? liveStatus.currentBrowserSession
                    ? 'Chrome Companion Active • Live'
                    : isMonitoringActive
                      ? 'Chrome Companion Connected (Waiting for Tab)'
                      : 'Chrome Companion Connected (Monitoring OFF)'
                  : 'Chrome Companion Connected (Background)'}
            </span>
          </div>
        </div>

        <div className="live-cards-grid">
          {/* Active Desktop Window Card */}
          <div
            className={`live-card ${isMonitoringActive && liveStatus.currentDesktopSession ? 'active' : ''}`}
          >
            <div className="live-card-header">
              <div className="live-card-badge desktop">
                <WindowIcon size={14} />
                <span>Desktop Application</span>
              </div>
              {liveStatus.currentDesktopSession && isMonitoringActive && (
                <span className="live-timer-badge">
                  <ElapsedDuration startedAt={liveStatus.currentDesktopSession.startedAt} />
                </span>
              )}
            </div>

            {isMonitoringActive && liveStatus.currentDesktopSession ? (
              <div className="live-card-body">
                <div className="live-card-app-name">
                  {liveStatus.currentDesktopSession.applicationName ||
                    liveStatus.currentDesktopSession.processName}
                  {liveStatus.currentDesktopSession.processId && (
                    <span className="live-card-pid">
                      PID: {liveStatus.currentDesktopSession.processId}
                    </span>
                  )}
                </div>
                <div
                  className="live-card-window-title"
                  title={liveStatus.currentDesktopSession.windowTitle || ''}
                >
                  {liveStatus.currentDesktopSession.windowTitle || '(No window title)'}
                </div>
                {liveStatus.currentDesktopSession.executablePath && (
                  <div
                    className="live-card-path"
                    title={liveStatus.currentDesktopSession.executablePath}
                  >
                    {liveStatus.currentDesktopSession.executablePath}
                  </div>
                )}
              </div>
            ) : (
              <div className="live-card-empty">
                {isMonitoringActive
                  ? 'Detecting active foreground window...'
                  : 'Monitoring is OFF — No desktop activity tracked'}
              </div>
            )}
          </div>

          {/* Active Browser Tab Card */}
          <div className={`live-card ${isBrowserLive ? 'active' : ''}`}>
            <div className="live-card-header">
              <div className="live-card-badge browser">
                <GlobeIcon size={14} />
                <span>Browser Context</span>
              </div>
              {isBrowserLive && liveStatus.currentBrowserSession && (
                <span className="live-timer-badge">
                  <ElapsedDuration startedAt={liveStatus.currentBrowserSession.startedAt} />
                </span>
              )}
            </div>

            {isBrowserLive && liveStatus.currentBrowserSession ? (
              <div className="live-card-body">
                <div className="live-card-app-name">
                  {liveStatus.currentBrowserSession.browserName || 'Google Chrome'}
                </div>
                <div
                  className="live-card-window-title"
                  title={liveStatus.currentBrowserSession.tabTitle || ''}
                >
                  {liveStatus.currentBrowserSession.tabTitle || '(No tab title)'}
                </div>
                <div className="live-card-url" title={liveStatus.currentBrowserSession.url || ''}>
                  {liveStatus.currentBrowserSession.url}
                </div>
              </div>
            ) : lastBrowserSession && liveStatus.isExtensionConnected ? (
              <div className="live-card-body" style={{ opacity: 0.75 }}>
                <div className="live-card-app-name">
                  {lastBrowserSession.browserName || 'Google Chrome'}
                  <span className="live-card-background-tag">(Background)</span>
                </div>
                <div
                  className="live-card-window-title"
                  title={lastBrowserSession.tabTitle || ''}
                >
                  {lastBrowserSession.tabTitle || '(No tab title)'}
                </div>
                <div className="live-card-url" title={lastBrowserSession.url || ''}>
                  {lastBrowserSession.url}
                </div>
              </div>
            ) : (
              <div className="live-card-empty">
                {!liveStatus.isExtensionConnected ? (
                  <span>
                    Companion extension not connected. Load from <code>extensions/chrome</code>.
                  </span>
                ) : !isChromeForeground ? (
                  'Chrome is in the background — waiting for browser focus...'
                ) : isMonitoringActive ? (
                  'Companion connected — waiting for active tab switch...'
                ) : (
                  'Monitoring is OFF — No browser activity tracked'
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Historical Sessions Section */}
      <section className="activity-history-section">
        <div className="history-header-row">
          <div>
            <h2 className="section-title">
              {viewMode === 'log'
                ? 'Activity Session History'
                : viewMode === 'sessions'
                  ? 'Reconstructed Work Sessions'
                  : 'Recovery History & Context'}
            </h2>
            <div className="section-subtitle">
              {viewMode === 'log'
                ? 'Persistent local SQLite records of detected foreground and browser transitions'
                : viewMode === 'sessions'
                  ? 'Deterministic work sessions grouping nearby switches and deduplicating overlapping focus time'
                  : 'Completed interruptions with reconstructed pre-away sessions, associated checkpoints, and dismissal state'}
            </div>
          </div>

          <div className="activity-mode-tabs">
            <div className="filter-button-group" role="tablist" aria-label="Activity view mode">
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'log'}
                className={`filter-btn ${viewMode === 'log' ? 'active' : ''}`}
                onClick={() => switchViewMode('log')}
              >
                Activity Log
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'sessions'}
                className={`filter-btn ${viewMode === 'sessions' ? 'active' : ''}`}
                onClick={() => switchViewMode('sessions')}
              >
                Work Sessions
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'recovery'}
                className={`filter-btn ${viewMode === 'recovery' ? 'active' : ''}`}
                onClick={() => switchViewMode('recovery')}
              >
                Recovery History
              </button>
            </div>

            {viewMode !== 'log' && (
              <button
                type="button"
                className="btn btn-secondary btn-sm refresh-btn"
                onClick={viewMode === 'sessions' ? refreshWorkSessions : refreshRecoveryHistory}
                disabled={viewMode === 'sessions' ? workSessionsLoading : recoveryLoading}
                title="Refresh view"
                aria-label="Refresh view"
              >
                <RefreshIcon size={14} />
              </button>
            )}
          </div>
        </div>

        {viewMode === 'log' && (
          <>
            <div className="history-controls">
              {/* Search Box */}
              <div className="search-input-wrap">
                <SearchIcon size={14} className="search-icon-adornment" />
                <input
                  type="text"
                  className="input search-input"
                  placeholder="Search app, title, URL..."
                  aria-label="Search activity by application, window title, or URL"
                  value={searchQuery}
                  onChange={handleSearchChange}
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="search-clear-btn"
                    onClick={() => {
                      setIsLoading(true)
                      setSessionsError(null)
                      setSearchQuery('')
                      setPage(0)
                    }}
                    aria-label="Clear activity search"
                    title="Clear search"
                  >
                    ×
                  </button>
                )}
              </div>

              {/* Source Filters */}
              <div className="filter-button-group">
                <button
                  className={`filter-btn ${selectedSource === 'all' ? 'active' : ''}`}
                  onClick={() => handleSourceChange('all')}
                >
                  All
                </button>
                <button
                  className={`filter-btn ${selectedSource === 'desktop' ? 'active' : ''}`}
                  onClick={() => handleSourceChange('desktop')}
                >
                  Desktop
                </button>
                <button
                  className={`filter-btn ${selectedSource === 'browser' ? 'active' : ''}`}
                  onClick={() => handleSourceChange('browser')}
                >
                  Browser
                </button>
              </div>

              {/* Date Filters */}
              <div className="filter-button-group">
                <button
                  className={`filter-btn ${selectedDateFilter === 'all' ? 'active' : ''}`}
                  onClick={() => handleDateChange('all')}
                >
                  Any Time
                </button>
                <button
                  className={`filter-btn ${selectedDateFilter === 'today' ? 'active' : ''}`}
                  onClick={() => handleDateChange('today')}
                >
                  Today
                </button>
                <button
                  className={`filter-btn ${selectedDateFilter === 'yesterday' ? 'active' : ''}`}
                  onClick={() => handleDateChange('yesterday')}
                >
                  Yesterday
                </button>
              </div>

              <button
                className="refresh-btn"
                onClick={loadSessions}
                disabled={isLoading}
                title="Refresh activity history"
              >
                <RefreshIcon size={14} />
              </button>
            </div>

            {sessionsError ? (
              <div className="alert-box error" role="alert">
                <AlertCircleIcon size={16} />
                <div style={{ flex: 1 }}>
                  <strong>Unable to load activity sessions:</strong> {sessionsError}
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void loadSessions()}
                >
                  Retry
                </button>
              </div>
            ) : isLoading && sessions.length === 0 ? (
              <div className="activity-empty-state" role="status">
                <div className="loading-spinner" />
                <div className="empty-state-title">Loading activity sessions...</div>
              </div>
            ) : sessions.length === 0 ? (
              <div className="activity-empty-state">
                <div className="empty-state-icon">
                  <ActivityIcon size={24} />
                </div>
                <div className="empty-state-title">
                  {searchQuery ? 'No Matching Activity Sessions' : 'No Activity Recorded Yet'}
                </div>
                <div className="empty-state-desc">
                  {searchQuery
                    ? `No sessions matched the query "${searchQuery}". Clear search or adjust filter.`
                    : 'When monitoring is active, RezPad automatically logs your active Windows applications and Chrome tabs here as you switch between tasks.'}
                </div>
              </div>
            ) : (
              <div className="sessions-table-wrapper">
                <table className="sessions-table">
                  <thead>
                    <tr>
                      <th style={{ width: '100px' }}>Source</th>
                      <th style={{ width: '220px' }}>Application</th>
                      <th>Window / Tab Context</th>
                      <th style={{ width: '130px' }}>Time</th>
                      <th style={{ width: '90px' }}>Duration</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sessions.map((session) => {
                      const isCurrent =
                        (session.sourceType === 'desktop' &&
                          liveStatus.currentDesktopSession?.id === session.id) ||
                        (session.sourceType === 'browser' &&
                          liveStatus.currentBrowserSession?.id === session.id)

                      return (
                        <tr key={session.id} className={isCurrent ? 'row-current' : ''}>
                          <td>
                            <span
                              className={`source-badge ${
                                session.sourceType === 'desktop' ? 'desktop' : 'browser'
                              }`}
                            >
                              {session.sourceType === 'desktop' ? (
                                <>
                                  <WindowIcon size={12} /> Desktop
                                </>
                              ) : (
                                <>
                                  <GlobeIcon size={12} /> Browser
                                </>
                              )}
                            </span>
                          </td>
                          <td>
                            <div className="session-app-cell">
                              <span className="session-app-title">
                                {session.applicationName || session.processName || 'Unknown'}
                              </span>
                              {session.processId && (
                                <span className="session-pid">PID: {session.processId}</span>
                              )}
                            </div>
                          </td>
                          <td>
                            <div className="session-context-cell">
                              <div
                                className="session-context-title"
                                title={session.windowTitle || session.tabTitle || ''}
                              >
                                {session.windowTitle || session.tabTitle || '(No title)'}
                              </div>
                              {session.url && (
                                <div className="session-context-url" title={session.url}>
                                  {session.url}
                                </div>
                              )}
                            </div>
                          </td>
                          <td>
                            <div className="session-time-cell">
                              <span className="time-primary">
                                {formatLocalTime(session.startedAt)}
                              </span>
                              <span className="time-date">
                                {formatLocalDate(session.startedAt)}
                              </span>
                            </div>
                          </td>
                          <td>
                            <span className="duration-pill">
                              {session.endedAt
                                ? formatDuration(session.startedAt, session.endedAt)
                                : isCurrent
                                  ? 'Active'
                                  : formatDuration(session.startedAt, null)}
                            </span>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>

                {/* Pagination Controls */}
                <div className="pagination-bar">
                  <span className="pagination-info">
                    Showing {page * PAGE_SIZE + 1}–{page * PAGE_SIZE + sessions.length}
                    {totalCount !== null ? ` of ${totalCount}` : ''} sessions
                  </span>
                  <div className="pagination-actions">
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setIsLoading(true)
                        setSessionsError(null)
                        setPage((p) => Math.max(0, p - 1))
                      }}
                      disabled={page === 0}
                    >
                      ← Previous
                    </button>
                    <span className="pagination-page-num">
                      Page {page + 1}
                      {totalCount !== null
                        ? ` of ${Math.max(1, Math.ceil(totalCount / PAGE_SIZE))}`
                        : ''}
                    </span>
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setIsLoading(true)
                        setSessionsError(null)
                        setPage((p) => p + 1)
                      }}
                      disabled={
                        totalCount !== null
                          ? (page + 1) * PAGE_SIZE >= totalCount
                          : sessions.length < PAGE_SIZE
                      }
                    >
                      Next →
                    </button>
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {viewMode === 'sessions' && (
          <div className="work-sessions-grid">
            {workSessionsLoading ? (
              <div className="activity-empty-state" role="status">
                <div className="loading-spinner" />
                <div className="empty-state-title">Reconstructing recent work sessions...</div>
              </div>
            ) : workSessionsError ? (
              <div className="alert-box error" role="alert">
                <AlertCircleIcon size={16} />
                <div style={{ flex: 1 }}>
                  <strong>Failed to load work sessions:</strong> {workSessionsError}
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void refreshWorkSessions()}
                >
                  Retry
                </button>
              </div>
            ) : workSessions.length === 0 ? (
              <div className="activity-empty-state">
                <div className="empty-state-title">No Reconstructed Work Sessions Yet</div>
                <div className="empty-state-desc">
                  Enable monitoring while working to group desktop and Chrome transitions into
                  reconstructed work sessions.
                </div>
              </div>
            ) : (
              workSessions.map((ws) => (
                <div key={ws.id} className="work-session-card">
                  <div className="work-session-header">
                    <div className="work-session-title">
                      {ws.dominantApp?.applicationName ||
                        ws.dominantBrowserTab?.browserName ||
                        'Work Session'}{' '}
                      {ws.dominantApp?.windowTitle ? `— ${ws.dominantApp.windowTitle}` : ''}
                    </div>
                    <div className="work-session-metrics">
                      <span>{formatLocalDate(ws.startedAt)}</span>
                      <span>
                        {formatLocalTime(ws.startedAt)} – {formatLocalTime(ws.endedAt)}
                      </span>
                      <span className="duration-pill">
                        Active {formatDurationMs(ws.activeDurationMs)}
                      </span>
                    </div>
                  </div>

                  <div className="work-session-tags">
                    {ws.appsUsed.slice(0, 4).map((app) => (
                      <span key={app.itemKey} className="work-session-tag">
                        <WindowIcon size={12} />
                        <span>{app.applicationName}</span>
                      </span>
                    ))}

                    {ws.dominantBrowserTab && (
                      <span className="work-session-tag">
                        <GlobeIcon size={12} />
                        <span>{ws.dominantBrowserTab.tabTitle}</span>
                        {ws.dominantBrowserTab.isSafeUrl && ws.dominantBrowserTab.url && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => handleOpenSafeTab(ws.dominantBrowserTab!.url)}
                          >
                            Reopen
                          </button>
                        )}
                      </span>
                    )}
                  </div>

                  {ws.reconstructionNotes.length > 0 && (
                    <div className="work-session-notes">{ws.reconstructionNotes.join(' ')}</div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {viewMode === 'recovery' && (
          <div className="recovery-history-list">
            {inspectedError && (
              <div className="alert-box error" role="alert">
                <AlertCircleIcon size={16} />
                <div style={{ flex: 1 }}>
                  <strong>Failed to load recovery details:</strong> {inspectedError}
                </div>
              </div>
            )}
            {recoveryLoading ? (
              <div className="activity-empty-state" role="status">
                <div className="loading-spinner" />
                <div className="empty-state-title">Loading recovery history...</div>
              </div>
            ) : recoveryError ? (
              <div className="alert-box error" role="alert">
                <AlertCircleIcon size={16} />
                <div style={{ flex: 1 }}>
                  <strong>Failed to load recovery history:</strong> {recoveryError}
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void refreshRecoveryHistory()}
                >
                  Retry
                </button>
              </div>
            ) : recoveryHistory.length === 0 ? (
              <div className="activity-empty-state">
                <div className="empty-state-title">No Recovery Events Recorded Yet</div>
                <div className="empty-state-desc">
                  Completed idle, screen lock, or sleep interruptions appear here with their
                  pre-away session context and associated checkpoints.
                </div>
              </div>
            ) : (
              <>
                {recoveryHistory.map((entry) => {
                  const isExpanded = inspectedRecovery?.interruption.id === entry.interruption.id
                  return (
                    <div key={entry.interruption.id} className="recovery-history-row">
                      <div className="recovery-history-top">
                        <div className="recovery-history-main">
                          <div className="recovery-history-meta">
                            <span
                              className={`source-badge ${
                                getInterruptionBadgeInfo(entry.interruption.reason).badgeClass
                              }`}
                            >
                              {getInterruptionBadgeInfo(entry.interruption.reason).label}
                            </span>
                            <strong>Away {entry.formattedDuration}</strong>
                            <span>
                              {formatLocalDate(entry.interruption.startedAt)}{' '}
                              {formatLocalTime(entry.interruption.startedAt)}
                            </span>
                            {entry.dismissedAt && (
                              <span className="recovery-dismissed-pill">Dismissed</span>
                            )}
                          </div>

                          <div className="recovery-history-meta">
                            {entry.workSessionSummary ? (
                              <span>
                                Before away:{' '}
                                <strong>
                                  {entry.workSessionSummary.dominantAppName || 'Desktop'}
                                </strong>
                                {entry.workSessionSummary.dominantWindowTitle
                                  ? ` (${entry.workSessionSummary.dominantWindowTitle})`
                                  : ''}
                                {entry.workSessionSummary.dominantTabTitle
                                  ? ` • Tab: ${entry.workSessionSummary.dominantTabTitle}`
                                  : ''}
                              </span>
                            ) : (
                              <span>No pre-interruption session captured</span>
                            )}
                            {entry.associatedCheckpointsCount > 0 && (
                              <span>• {entry.associatedCheckpointsCount} checkpoint(s)</span>
                            )}
                          </div>
                        </div>

                        <div className="recovery-history-actions">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={inspectedLoading}
                            onClick={() => handleInspectRecovery(entry.interruption.id)}
                          >
                            {isExpanded ? 'Hide Context' : 'Inspect Context & Timeline'}
                          </button>
                        </div>
                      </div>

                      {isExpanded && inspectedRecovery && (
                        <div className="recovery-history-inspector">
                          <RecoveryBanner
                            context={inspectedRecovery}
                            dismissLabel="Mark Dismissed"
                            onDismiss={() => {
                              if (window.resumeCue?.dismissRecovery) {
                                window.resumeCue
                                  .dismissRecovery(entry.interruption.id)
                                  .then(() => refreshRecoveryHistory())
                                  .catch(console.error)
                              }
                              setInspectedRecovery(null)
                            }}
                            onContextUpdated={(updated) => {
                              setInspectedRecovery(updated)
                              setRecoveryHistory((prev) =>
                                prev.map((item) =>
                                  item.interruption.id === updated.interruption.id
                                    ? {
                                        ...item,
                                        associatedCheckpointsCount:
                                          updated.associatedCheckpoints?.length ?? 0,
                                        topCheckpointPreview: updated.checkpoint?.content || null,
                                        evidenceLevel:
                                          updated.evidenceQuality?.level ?? item.evidenceLevel,
                                        workSessionSummary: updated.workSession
                                          ? {
                                              id: updated.workSession.id,
                                              startedAt: updated.workSession.startedAt,
                                              endedAt: updated.workSession.endedAt,
                                              activeDurationMs:
                                                updated.workSession.activeDurationMs,
                                              dominantAppName:
                                                updated.workSession.dominantApp?.applicationName ??
                                                null,
                                              dominantWindowTitle:
                                                updated.workSession.dominantApp?.windowTitle ??
                                                null,
                                              dominantTabTitle:
                                                updated.workSession.dominantBrowserTab?.tabTitle ??
                                                null,
                                              dominantTabUrl:
                                                updated.workSession.dominantBrowserTab?.url ?? null
                                            }
                                          : null
                                      }
                                    : item
                                )
                              )
                            }}
                            onViewCheckpoint={(cp) => {
                              if (onViewCheckpoint) {
                                onViewCheckpoint(cp)
                              }
                            }}
                            onNavigateToActivity={() => switchViewMode('log')}
                          />
                        </div>
                      )}
                    </div>
                  )
                })}

                <div className="pagination-bar">
                  <div className="pagination-info">
                    Showing {recoveryPage * HISTORY_PAGE_SIZE + 1} –{' '}
                    {Math.min(recoveryTotalCount, (recoveryPage + 1) * HISTORY_PAGE_SIZE)} of{' '}
                    {recoveryTotalCount} recovery event(s)
                  </div>
                  <div className="pagination-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={recoveryPage === 0 || recoveryLoading}
                      onClick={() => {
                        setRecoveryLoading(true)
                        setRecoveryError(null)
                        setRecoveryPage((p) => Math.max(0, p - 1))
                      }}
                    >
                      Previous
                    </button>
                    <span className="pagination-page-num">
                      Page {recoveryPage + 1} of{' '}
                      {Math.max(1, Math.ceil(recoveryTotalCount / HISTORY_PAGE_SIZE))}
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={
                        (recoveryPage + 1) * HISTORY_PAGE_SIZE >= recoveryTotalCount ||
                        recoveryLoading
                      }
                      onClick={() => {
                        setRecoveryLoading(true)
                        setRecoveryError(null)
                        setRecoveryPage((p) => p + 1)
                      }}
                    >
                      Next
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </section>

      {/* Interruption History Accordion */}
      <section className="section-card">
        <button
          type="button"
          className={`accordion-header-btn ${showInterruptions ? 'expanded' : ''}`}
          aria-expanded={showInterruptions}
          onClick={() => setShowInterruptions((v) => !v)}
        >
          <span className="accordion-header-info">
            <span className="section-title">
              <ClockIcon size={16} />
              <span>Interruption &amp; Away History</span>
            </span>
            <span className="section-subtitle">
              Periods of detected user inactivity, screen locking, and system suspension
            </span>
          </span>
          <span className="btn btn-secondary btn-sm">
            {showInterruptions ? 'Hide History' : `Show History (${interruptions.length})`}
          </span>
        </button>

        {showInterruptions && (
          <div className="interruption-history-body">
            {interruptions.length === 0 ? (
              <div className="empty-state-box" style={{ padding: 'var(--space-4)' }}>
                <div className="empty-state-title">No interruptions logged yet</div>
                <div className="empty-state-text">
                  When you step away from your PC for longer than the inactivity threshold{' '}
                  {'(default 5m)'}, away periods are automatically recorded here.
                </div>
              </div>
            ) : (
              <div className="sessions-table-wrapper">
                <table className="sessions-table">
                  <thead>
                    <tr>
                      <th style={{ width: '110px' }}>Reason</th>
                      <th>Started At</th>
                      <th>Ended At</th>
                      <th style={{ width: '120px' }}>Away Duration</th>
                    </tr>
                  </thead>
                  <tbody>
                    {interruptions.map((item) => (
                      <tr key={item.id}>
                        <td>
                          <span
                            className={`source-badge ${
                              getInterruptionBadgeInfo(item.reason).badgeClass
                            }`}
                          >
                            {getInterruptionBadgeInfo(item.reason).label}
                          </span>
                        </td>
                        <td>
                          <div className="session-time-cell">
                            <span className="time-primary">{formatLocalTime(item.startedAt)}</span>
                            <span className="time-date">{formatLocalDate(item.startedAt)}</span>
                          </div>
                        </td>
                        <td>
                          {item.endedAt ? (
                            <div className="session-time-cell">
                              <span className="time-primary">{formatLocalTime(item.endedAt)}</span>
                              <span className="time-date">{formatLocalDate(item.endedAt)}</span>
                            </div>
                          ) : (
                            <span style={{ color: 'var(--status-warning)' }}>In Progress</span>
                          )}
                        </td>
                        <td>
                          <span className="duration-pill">
                            {item.durationMs !== null && item.durationMs !== undefined
                              ? formatDurationMs(item.durationMs)
                              : item.endedAt
                                ? formatDuration(item.startedAt, item.endedAt)
                                : 'Ongoing'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Privacy Notice Footer */}
      <div className="activity-privacy-footer">
        <ShieldIcon size={14} />
        <span>
          <strong>Privacy Enforced:</strong> No keystrokes, clipboard contents, passwords, or screen
          pixels are collected. All activity records reside exclusively in your local SQLite
          database.
        </span>
      </div>
    </div>
  )
}
