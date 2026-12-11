import React, { useState, useEffect, useCallback } from 'react'
import { MonitoringStatus, Checkpoint, CreateAttachmentInput } from '../../shared/types'
import { MasterSwitch } from './components/MasterSwitch'
import { DashboardView } from './components/DashboardView'
import { ActivityView } from './components/ActivityView'
import { CheckpointsView } from './components/CheckpointsView'
import { AnalyticsView } from './components/AnalyticsView'
import { SettingsView } from './components/SettingsView'
import { CheckpointModal } from './components/CheckpointModal'
import { ViewCheckpointModal } from './components/ViewCheckpointModal'
import { DeleteConfirmModal } from './components/DeleteConfirmModal'
import {
  LogoIcon,
  DashboardIcon,
  ActivityIcon,
  CheckpointIcon,
  BarChartIcon,
  SettingsIcon,
  ShieldIcon
} from './components/Icons'

type Tab = 'dashboard' | 'activity' | 'checkpoints' | 'analytics' | 'settings'

function App(): React.JSX.Element {
  const [activeTab, setActiveTab] = useState<Tab>('dashboard')
  const [isUpdatingStatus, setIsUpdatingStatus] = useState<boolean>(false)
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([])
  const [status, setStatus] = useState<MonitoringStatus>({
    enabled: false,
    updatedAt: 0,
    sessionStartTime: null
  })

  // Modal states
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false)
  const [editingCheckpoint, setEditingCheckpoint] = useState<Checkpoint | null>(null)

  const [viewingCheckpoint, setViewingCheckpoint] = useState<Checkpoint | null>(null)
  const [isViewModalOpen, setIsViewModalOpen] = useState<boolean>(false)

  const [deletingCheckpoint, setDeletingCheckpoint] = useState<Checkpoint | null>(null)
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState<boolean>(false)

  // Fetch all saved checkpoints from local SQLite database
  const refreshCheckpoints = useCallback(async (): Promise<void> => {
    if (window.resumeCue?.getCheckpoints) {
      try {
        const records = await window.resumeCue.getCheckpoints()
        setCheckpoints(records)
      } catch (err) {
        console.error('Failed to load checkpoints from database:', err)
      }
    }
  }, [])

  // Synchronize initial state and IPC events
  useEffect(() => {
    let isMounted = true

    if (window.resumeCue?.getMonitoringStatus) {
      window.resumeCue
        .getMonitoringStatus()
        .then((initialStatus) => {
          if (isMounted) {
            setStatus(initialStatus)
          }
        })
        .catch((err) => {
          console.error('Failed to get initial monitoring status:', err)
        })
    }

    if (window.resumeCue?.getCheckpoints) {
      window.resumeCue
        .getCheckpoints()
        .then((list) => {
          if (isMounted) {
            setCheckpoints(list)
          }
        })
        .catch((err) => {
          console.error('Failed to load checkpoints:', err)
        })
    }

    const unsubscribe = window.resumeCue?.onMonitoringStatusChanged
      ? window.resumeCue.onMonitoringStatusChanged((newStatus) => {
          if (isMounted) {
            setStatus(newStatus)
          }
        })
      : undefined

    // Listen to global quick checkpoint shortcut (Ctrl+Alt+Shift+S)
    const unsubShortcut = window.resumeCue?.onTriggerQuickCheckpoint
      ? window.resumeCue.onTriggerQuickCheckpoint(() => {
          if (isMounted) {
            setEditingCheckpoint(null)
            setIsModalOpen(true)
          }
        })
      : undefined

    return () => {
      isMounted = false
      if (unsubscribe) {
        unsubscribe()
      }
      if (unsubShortcut) {
        unsubShortcut()
      }
    }
  }, [refreshCheckpoints])

  // Handle master monitoring switch
  const handleToggleMonitoring = useCallback(
    async (nextState: boolean): Promise<void> => {
      if (!window.resumeCue?.setMonitoringStatus) return

      try {
        setIsUpdatingStatus(true)
        const updatedStatus = await window.resumeCue.setMonitoringStatus(nextState)
        setStatus(updatedStatus)
      } catch (err) {
        console.error('Failed to update monitoring status:', err)
      } finally {
        setIsUpdatingStatus(false)
      }
    },
    []
  )

  // Checkpoint Modal triggers
  const handleOpenCreate = useCallback((): void => {
    setEditingCheckpoint(null)
    setIsModalOpen(true)
  }, [])

  const handleOpenEdit = useCallback((checkpoint: Checkpoint): void => {
    setEditingCheckpoint(checkpoint)
    setIsModalOpen(true)
  }, [])

  const handleOpenView = useCallback((checkpoint: Checkpoint): void => {
    setViewingCheckpoint(checkpoint)
    setIsViewModalOpen(true)
  }, [])

  const handleOpenDelete = useCallback((checkpoint: Checkpoint): void => {
    setDeletingCheckpoint(checkpoint)
    setIsDeleteModalOpen(true)
  }, [])

  // Checkpoint CRUD operations
  const handleSaveCheckpoint = useCallback(
    async (
      content: string,
      addAttachments?: CreateAttachmentInput[],
      removeAttachmentIds?: string[]
    ): Promise<void> => {
      if (editingCheckpoint) {
        await window.resumeCue.updateCheckpoint(
          editingCheckpoint.id,
          content,
          addAttachments,
          removeAttachmentIds
        )
      } else {
        await window.resumeCue.createCheckpoint(content, addAttachments)
      }
      await refreshCheckpoints()
    },
    [editingCheckpoint, refreshCheckpoints]
  )

  const handleConfirmDelete = useCallback(
    async (id: string): Promise<void> => {
      await window.resumeCue.deleteCheckpoint(id)
      await refreshCheckpoints()
    },
    [refreshCheckpoints]
  )

  return (
    <div className="app-container">
      {/* Sidebar Navigation */}
      <aside className="sidebar">
        <div>
          <div className="sidebar-header">
            <div className="brand-wrapper">
              <div className="brand-logo-icon">
                <LogoIcon size={20} alt="RezPad" />
              </div>
              <div>
                <div className="brand-name">
                  RezPad
                  <span className="brand-badge">v1.0.0</span>
                </div>
                <div className="brand-tagline">Pick up where you left off.</div>
              </div>
            </div>
          </div>

          <div className="sidebar-section-label">Workspace</div>
          <nav className="sidebar-nav" aria-label="Main Navigation">
            <button
              className={`nav-link-btn ${activeTab === 'dashboard' ? 'active' : ''}`}
              onClick={() => setActiveTab('dashboard')}
              aria-current={activeTab === 'dashboard' ? 'page' : undefined}
            >
              <DashboardIcon size={16} />
              <span>Dashboard</span>
            </button>

            <button
              className={`nav-link-btn ${activeTab === 'activity' ? 'active' : ''}`}
              onClick={() => setActiveTab('activity')}
              aria-current={activeTab === 'activity' ? 'page' : undefined}
            >
              <ActivityIcon size={16} />
              <span>Activity</span>
              {status.enabled && <span className="nav-live-dot" title="Active Monitoring"></span>}
            </button>

            <button
              className={`nav-link-btn ${activeTab === 'checkpoints' ? 'active' : ''}`}
              onClick={() => setActiveTab('checkpoints')}
              aria-current={activeTab === 'checkpoints' ? 'page' : undefined}
            >
              <CheckpointIcon size={16} />
              <span>Checkpoints</span>
              <span className="nav-counter">{checkpoints.length}</span>
            </button>

            <button
              className={`nav-link-btn ${activeTab === 'analytics' ? 'active' : ''}`}
              onClick={() => setActiveTab('analytics')}
              aria-current={activeTab === 'analytics' ? 'page' : undefined}
            >
              <BarChartIcon size={16} />
              <span>Analytics</span>
            </button>

            <button
              className={`nav-link-btn ${activeTab === 'settings' ? 'active' : ''}`}
              onClick={() => setActiveTab('settings')}
              aria-current={activeTab === 'settings' ? 'page' : undefined}
            >
              <SettingsIcon size={16} />
              <span>Settings</span>
            </button>
          </nav>
        </div>

        <div className="sidebar-footer">
          <div className="privacy-badge-card">
            <div className="privacy-badge-header">
              <ShieldIcon size={14} />
              <span>Local storage only</span>
            </div>
            <code className="privacy-vault-path" title="%APPDATA%\ResumeCue">
              %APPDATA%\ResumeCue
            </code>
            <div className="privacy-badge-desc">
              Zero cloud · Zero AI · SQLite local storage
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="main-wrapper">
        <header className="app-header">
          <div className="header-title-section">
            <h1 className="header-title">
              {activeTab === 'dashboard' && 'Dashboard'}
              {activeTab === 'activity' && 'Activity'}
              {activeTab === 'checkpoints' && 'Checkpoints'}
              {activeTab === 'analytics' && 'Analytics & Reports'}
              {activeTab === 'settings' && 'Settings & Privacy'}
            </h1>
            <span className="header-subtitle">
              {activeTab === 'dashboard' && 'Pick up where you left off.'}
              {activeTab === 'activity' && 'Timeline, work sessions, and recovery history'}
              {activeTab === 'checkpoints' && 'Saved notes, voice memos, and screen captures'}
              {activeTab === 'analytics' && 'Local work-session and activity summaries'}
              {activeTab === 'settings' && 'Monitoring, local storage, Chrome companion, and backups'}
            </span>
          </div>

          <div className="header-controls">
            <MasterSwitch
              status={status}
              onToggle={handleToggleMonitoring}
              isUpdating={isUpdatingStatus}
            />
          </div>
        </header>

        {activeTab === 'dashboard' && (
          <DashboardView
            status={status}
            checkpoints={checkpoints}
            onEnableMonitoring={() => void handleToggleMonitoring(true)}
            isUpdatingStatus={isUpdatingStatus}
            onOpenCreate={handleOpenCreate}
            onView={handleOpenView}
            onEdit={handleOpenEdit}
            onDelete={handleOpenDelete}
            onNavigateToCheckpoints={() => setActiveTab('checkpoints')}
            onNavigateToActivity={() => setActiveTab('activity')}
          />
        )}

        {activeTab === 'activity' && (
          <ActivityView
            isMonitoringActive={status.enabled}
            onViewCheckpoint={handleOpenView}
          />
        )}

        {activeTab === 'checkpoints' && (
          <CheckpointsView
            checkpoints={checkpoints}
            onOpenCreate={handleOpenCreate}
            onView={handleOpenView}
            onEdit={handleOpenEdit}
            onDelete={handleOpenDelete}
            isMonitoringActive={status.enabled}
          />
        )}

        {activeTab === 'analytics' && <AnalyticsView />}

        {activeTab === 'settings' && <SettingsView onBackupRestored={refreshCheckpoints} />}
      </main>

      {/* Create / Edit Checkpoint Modal */}
      <CheckpointModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSave={handleSaveCheckpoint}
        initialCheckpoint={editingCheckpoint}
        isMonitoringActive={status.enabled}
      />

      {/* View Full Checkpoint Modal */}
      <ViewCheckpointModal
        isOpen={isViewModalOpen}
        checkpoint={viewingCheckpoint}
        onClose={() => setIsViewModalOpen(false)}
        onEdit={handleOpenEdit}
        onDelete={handleOpenDelete}
        isMonitoringActive={status.enabled}
      />

      {/* Delete Confirmation Modal */}
      <DeleteConfirmModal
        isOpen={isDeleteModalOpen}
        checkpoint={deletingCheckpoint}
        onClose={() => setIsDeleteModalOpen(false)}
        onConfirm={handleConfirmDelete}
      />
    </div>
  )
}

export default App
