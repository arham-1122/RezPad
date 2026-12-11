import React, { useState } from 'react'
import { Checkpoint } from '../../../shared/types'
import { CheckpointIcon, PlusIcon, ShieldIcon, SearchIcon } from './Icons'
import { CheckpointCard } from './CheckpointCard'

interface CheckpointsViewProps {
  checkpoints: Checkpoint[]
  onOpenCreate: () => void
  onView: (checkpoint: Checkpoint) => void
  onEdit: (checkpoint: Checkpoint) => void
  onDelete: (checkpoint: Checkpoint) => void
  isMonitoringActive: boolean
}

export const CheckpointsView: React.FC<CheckpointsViewProps> = ({
  checkpoints,
  onOpenCreate,
  onView,
  onEdit,
  onDelete,
  isMonitoringActive
}) => {
  const [searchTerm, setSearchTerm] = useState<string>('')

  const filtered = checkpoints.filter((cp) =>
    cp.content.toLowerCase().includes(searchTerm.toLowerCase())
  )

  return (
    <div className="content-scrollable">
      <div className="section-card">
        <div className="section-header">
          <div>
            <h2 className="section-title">
              <CheckpointIcon size={16} />
              Saved Checkpoints ({checkpoints.length})
            </h2>
            <div className="section-subtitle">
              Locally stored work context snapshots, voice memos, and screenshot cues
            </div>
          </div>

          <div className="checkpoint-action-wrapper">
            <button
              className={`btn btn-sm ${isMonitoringActive ? 'btn-primary' : 'btn-secondary-disabled'}`}
              title={
                isMonitoringActive
                  ? 'Record a context checkpoint (Ctrl+Alt+Shift+S)'
                  : 'Monitoring must be enabled to save new checkpoints'
              }
              onClick={onOpenCreate}
              disabled={!isMonitoringActive}
            >
              <PlusIcon size={14} />
              <span>New Checkpoint</span>
            </button>
          </div>
        </div>

        {!isMonitoringActive && (
          <div className="inline-requirement-notice">
            <ShieldIcon size={14} />
            <span>
              <strong>Monitoring is OFF:</strong> You can view and delete existing checkpoints. To create or edit checkpoints, toggle Session Monitoring ON in the header.
            </span>
          </div>
        )}

        {checkpoints.length > 0 && (
          <div className="checkpoints-toolbar">
            <div className="search-input-wrapper checkpoints-search-wrap">
              <SearchIcon size={14} className="search-icon-inside" />
              <input
                type="text"
                className="input search-input"
                placeholder="Search checkpoints by content..."
                aria-label="Search checkpoints by content"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
              {searchTerm && (
                <button
                  type="button"
                  className="search-clear-btn"
                  onClick={() => setSearchTerm('')}
                  aria-label="Clear search"
                  title="Clear search"
                >
                  ×
                </button>
              )}
            </div>
            <div className="checkpoints-count-meta">
              {searchTerm.trim()
                ? `${filtered.length} of ${checkpoints.length} checkpoints`
                : `${checkpoints.length} saved checkpoint${checkpoints.length === 1 ? '' : 's'}`}
            </div>
          </div>
        )}

        {checkpoints.length === 0 ? (
          <div className="empty-state-box">
            <div className="empty-state-icon">
              <CheckpointIcon size={24} />
            </div>
            <div className="empty-state-title">No checkpoints saved yet</div>
            <p className="empty-state-text">
              Context checkpoints help you record where you left off before an interruption. When you
              save a checkpoint, your notes and media are stored in your local SQLite database.
            </p>
            {isMonitoringActive ? (
              <button className="btn btn-primary btn-sm" onClick={onOpenCreate}>
                <PlusIcon size={14} />
                <span>Create Checkpoint</span>
              </button>
            ) : (
              <div className="milestone-badge">
                <ShieldIcon size={12} />
                <span>Enable session monitoring to create checkpoints</span>
              </div>
            )}
          </div>
        ) : filtered.length === 0 ? (
          <div className="empty-state-box">
            <div className="empty-state-title">No matching checkpoints</div>
            <p className="empty-state-text">
              No checkpoints found matching &ldquo;{searchTerm}&rdquo;. Try another search term.
            </p>
          </div>
        ) : (
          <div className="checkpoints-grid full-grid">
            {filtered.map((cp) => (
              <CheckpointCard
                key={cp.id}
                checkpoint={cp}
                onView={onView}
                onEdit={onEdit}
                onDelete={onDelete}
                isMonitoringActive={isMonitoringActive}
              />
            ))}
          </div>
        )}
      </div>

      <div className="activity-privacy-footer" style={{ marginTop: 'var(--space-4)' }}>
        <ShieldIcon size={14} />
        <span>
          <strong>Offline Guarantee:</strong> Checkpoints are stored exclusively in your local SQLite database in <code>%APPDATA%\ResumeCue</code>. They remain accessible offline even when monitoring is OFF.
        </span>
      </div>
    </div>
  )
}
