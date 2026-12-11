import React from 'react'
import { MonitoringStatus } from '../../../shared/types'

interface MasterSwitchProps {
  status: MonitoringStatus
  onToggle: (nextState: boolean) => Promise<void>
  isUpdating: boolean
}

export const MasterSwitch: React.FC<MasterSwitchProps> = ({
  status,
  onToggle,
  isUpdating
}) => {
  const handleChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    onToggle(e.target.checked)
  }

  return (
    <div
      className={`master-switch-card ${status.enabled ? 'monitoring-on' : 'monitoring-off'}`}
      role="group"
      aria-label="Session Monitoring control"
    >
      <div className="master-switch-label-group">
        <span
          className={`status-dot ${status.enabled ? 'active' : 'inactive'}`}
          aria-hidden="true"
        />
        <span className="master-switch-title">Monitoring</span>
        <span className={status.enabled ? 'status-active-text' : 'status-inactive-text'}>
          {status.enabled ? 'ON' : 'OFF'}
        </span>
      </div>

      <label
        className="switch-control"
        title={status.enabled ? 'Click to disable monitoring' : 'Click to enable monitoring'}
      >
        <input
          type="checkbox"
          checked={status.enabled}
          onChange={handleChange}
          disabled={isUpdating}
          aria-label="Master Monitoring Switch"
        />
        <span className="switch-slider" />
      </label>
    </div>
  )
}

