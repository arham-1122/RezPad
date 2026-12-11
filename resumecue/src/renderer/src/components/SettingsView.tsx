import React, { useEffect, useState, useRef } from 'react'
import {
  AppInfo,
  ShortcutConfig,
  UserSettings,
  BackupExportResult,
  BackupRestoreResult
} from '../../../shared/types'
import {
  LogoIcon,
  ShieldIcon,
  GlobeIcon,
  KeyIcon,
  CheckIcon,
  AlertCircleIcon,
  ClockIcon,
  BellIcon,
  DownloadIcon,
  UploadIcon,
  CopyIcon
} from './Icons'

interface SettingsViewProps {
  onBackupRestored?: () => Promise<void> | void
}

export const SettingsView: React.FC<SettingsViewProps> = ({ onBackupRestored }) => {
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [isExtensionConnected, setIsExtensionConnected] = useState<boolean>(false)
  const [shortcutConfig, setShortcutConfig] = useState<ShortcutConfig | null>(null)
  const [acceleratorInput, setAcceleratorInput] = useState<string>('CommandOrControl+Alt+Shift+S')
  const [shortcutMessage, setShortcutMessage] = useState<{
    type: 'success' | 'error'
    text: string
  } | null>(null)
  const [isUpdatingShortcut, setIsUpdatingShortcut] = useState<boolean>(false)

  const [userSettings, setUserSettings] = useState<UserSettings>({
    inactivityThresholdMs: 300000,
    notificationsEnabled: true,
    closeToTray: true
  })
  const [settingsMessage, setSettingsMessage] = useState<{
    type: 'success' | 'error'
    text: string
  } | null>(null)
  const [backupStatus, setBackupStatus] = useState<{
    type: 'idle' | 'loading' | 'success' | 'error'
    text?: string
  } | null>(null)
  const [copiedField, setCopiedField] = useState<'extensionId' | 'nativeHost' | 'namedPipe' | null>(
    null
  )
  const settingsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (settingsTimerRef.current) {
        clearTimeout(settingsTimerRef.current)
      }
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  const handleCopyMeta = async (
    field: 'extensionId' | 'nativeHost' | 'namedPipe',
    value: string
  ): Promise<void> => {
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(value)
        setCopiedField(field)
        if (copyTimerRef.current) {
          clearTimeout(copyTimerRef.current)
        }
        copyTimerRef.current = setTimeout(() => setCopiedField(null), 2000)
      }
    } catch {
      // Ignore clipboard write failure in restricted contexts
    }
  }

  useEffect(() => {
    if (window.resumeCue?.getAppInfo) {
      window.resumeCue.getAppInfo().then(setAppInfo).catch(console.error)
    }

    if (window.resumeCue?.getCurrentActivity) {
      window.resumeCue
        .getCurrentActivity()
        .then((act) => {
          setIsExtensionConnected(act.isExtensionConnected)
        })
        .catch(console.error)
    }

    if (window.resumeCue?.getShortcutConfig) {
      window.resumeCue
        .getShortcutConfig()
        .then((cfg) => {
          setShortcutConfig(cfg)
          setAcceleratorInput(cfg.accelerator)
        })
        .catch(console.error)
    }

    if (window.resumeCue?.getUserSettings) {
      window.resumeCue
        .getUserSettings()
        .then((settings) => {
          if (settings) setUserSettings(settings)
        })
        .catch(console.error)
    }

    const unsub = window.resumeCue?.onExtensionStatusChanged
      ? window.resumeCue.onExtensionStatusChanged((connected) => {
          setIsExtensionConnected(connected)
        })
      : undefined

    return () => {
      if (unsub) unsub()
    }
  }, [])

  const handleUpdateSetting = async <K extends keyof UserSettings>(
    key: K,
    value: UserSettings[K]
  ): Promise<void> => {
    try {
      setSettingsMessage(null)
      const updated = await window.resumeCue.setUserSettings({ [key]: value })
      setUserSettings(updated)
      setSettingsMessage({ type: 'success', text: 'Setting updated successfully.' })
      if (settingsTimerRef.current) {
        clearTimeout(settingsTimerRef.current)
      }
      settingsTimerRef.current = setTimeout(() => setSettingsMessage(null), 3000)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update setting'
      setSettingsMessage({ type: 'error', text: msg })
    }
  }

  const handleSaveShortcut = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!window.resumeCue?.setShortcutConfig) return

    try {
      setIsUpdatingShortcut(true)
      setShortcutMessage(null)
      const updated = await window.resumeCue.setShortcutConfig(acceleratorInput)
      setShortcutConfig(updated)
      if (updated.isRegistered) {
        setShortcutMessage({
          type: 'success',
          text: `Global shortcut registered: ${updated.accelerator}`
        })
      } else {
        setShortcutMessage({
          type: 'error',
          text: updated.conflictError || 'Failed to register shortcut (conflict detected)'
        })
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error setting shortcut'
      setShortcutMessage({ type: 'error', text: msg })
    } finally {
      setIsUpdatingShortcut(false)
    }
  }

  const handleResetShortcut = async (): Promise<void> => {
    const defaultAcc = 'CommandOrControl+Alt+Shift+S'
    setAcceleratorInput(defaultAcc)
    if (!window.resumeCue?.setShortcutConfig) return

    try {
      setIsUpdatingShortcut(true)
      setShortcutMessage(null)
      const updated = await window.resumeCue.setShortcutConfig(defaultAcc)
      setShortcutConfig(updated)
      if (updated.isRegistered) {
        setShortcutMessage({
          type: 'success',
          text: `Reset to default shortcut: Ctrl + Alt + Shift + S`
        })
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error resetting shortcut'
      setShortcutMessage({ type: 'error', text: msg })
    } finally {
      setIsUpdatingShortcut(false)
    }
  }

  const handleExportBackup = async (): Promise<void> => {
    try {
      setBackupStatus({ type: 'loading', text: 'Creating database snapshot and packaging backup...' })
      const res: BackupExportResult = await window.resumeCue.exportBackup()
      if (res.success && res.filePath) {
        setBackupStatus({
          type: 'success',
          text: `Backup exported successfully!\nFile saved to: ${res.filePath}`
        })
      } else {
        setBackupStatus({
          type: 'error',
          text: res.error || 'Backup export cancelled or encountered an error.'
        })
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Backup export failed'
      setBackupStatus({ type: 'error', text: msg })
    }
  }

  const handleImportBackup = async (): Promise<void> => {
    try {
      setBackupStatus({ type: 'loading', text: 'Verifying archive integrity and restoring data...' })
      const res: BackupRestoreResult = await window.resumeCue.importBackup()
      if (res.success) {
        if (window.resumeCue?.getUserSettings) {
          try {
            const restoredSettings = await window.resumeCue.getUserSettings()
            if (restoredSettings) setUserSettings(restoredSettings)
          } catch (err) {
            console.error('Failed to reload settings after backup restore:', err)
          }
        }
        await onBackupRestored?.()
        setBackupStatus({
          type: 'success',
          text: `Backup restored cleanly! ${res.checkpointsRestored} checkpoints, ${res.activitiesRestored} activities, and ${res.attachmentsRestored} attachments verified.`
        })
      } else {
        const prefix = res.rolledBack
          ? 'Restore failed and previous data was rolled back intact: '
          : res.partialRecovery
          ? 'Restore recovery warning: '
          : ''
        setBackupStatus({
          type: 'error',
          text: `${prefix}${res.error || 'Backup restore was cancelled or failed verification.'}`
        })
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Backup restore failed'
      setBackupStatus({ type: 'error', text: msg })
    }
  }

  return (
    <div className="content-scrollable settings-view-container">
      <div className="settings-layout-grid">
        {/* Left Column: Core Preferences, Global Hotkey & Chrome Companion */}
        <div className="settings-column">
          {/* 1. Inactivity & Interruption Detection */}
          <section className="section-card">
            <div className="section-header">
              <div>
                <h2 className="section-title">
                  <ClockIcon size={16} />
                  Inactivity &amp; Interruption Detection
                </h2>
                <div className="section-subtitle">
                  Configure system idle threshold, return notifications, and background tray lifecycle
                </div>
              </div>
              <span className="milestone-badge">Presence &amp; Lifecycle</span>
            </div>

            <div className="settings-options-grid">
              {/* Inactivity Threshold Picker */}
              <div className="setting-option-card">
                <label htmlFor="inactivity-threshold-select" className="setting-option-info">
                  <div className="setting-option-title">Inactivity Idle Threshold</div>
                  <div className="setting-option-desc">
                    After this period of continuous zero user keyboard and mouse input (or screen lock/sleep), RezPad marks you as Away and pauses foreground tracking.
                  </div>
                </label>
                <div className="setting-control-wrap">
                  <select
                    id="inactivity-threshold-select"
                    aria-label="Inactivity Idle Threshold"
                    className="setting-select"
                    value={userSettings.inactivityThresholdMs}
                    onChange={(e) =>
                      handleUpdateSetting('inactivityThresholdMs', Number(e.target.value))
                    }
                  >
                    <option value={60000}>1 minute (Testing / Rapid)</option>
                    <option value={180000}>3 minutes</option>
                    <option value={300000}>5 minutes (Default)</option>
                    <option value={600000}>10 minutes</option>
                    <option value={900000}>15 minutes</option>
                    <option value={1800000}>30 minutes</option>
                  </select>
                </div>
              </div>

              {/* Desktop Return Notifications Toggle */}
              <div className="setting-option-card">
                <label htmlFor="setting-notifications-toggle" className="setting-option-info">
                  <div className="setting-option-title">
                    <BellIcon size={14} />
                    Return-to-Work Desktop Notifications
                  </div>
                  <div className="setting-option-desc">
                    When you return after being away, RezPad sends a native Windows notification with your away duration and last context if the window is minimized.
                  </div>
                </label>
                <div className="setting-control-wrap">
                  <label className="toggle-switch">
                    <input
                      id="setting-notifications-toggle"
                      type="checkbox"
                      aria-label="Return-to-Work Desktop Notifications"
                      checked={userSettings.notificationsEnabled}
                      onChange={(e) =>
                        handleUpdateSetting('notificationsEnabled', e.target.checked)
                      }
                    />
                    <span className="toggle-slider"></span>
                  </label>
                </div>
              </div>

              {/* Close to Tray Toggle */}
              <div className="setting-option-card">
                <label htmlFor="setting-close-to-tray-toggle" className="setting-option-info">
                  <div className="setting-option-title">Close Window to System Tray</div>
                  <div className="setting-option-desc">
                    When closing the desktop window while monitoring is active, minimize to the Windows taskbar notification area instead of quitting.
                  </div>
                </label>
                <div className="setting-control-wrap">
                  <label className="toggle-switch">
                    <input
                      id="setting-close-to-tray-toggle"
                      type="checkbox"
                      aria-label="Close Window to System Tray"
                      checked={userSettings.closeToTray}
                      onChange={(e) => handleUpdateSetting('closeToTray', e.target.checked)}
                    />
                    <span className="toggle-slider"></span>
                  </label>
                </div>
              </div>
            </div>

            {settingsMessage && (
              <div
                className={`alert-box ${
                  settingsMessage.type === 'success' ? 'alert-success' : 'alert-danger'
                } settings-feedback-alert`}
                role="status"
              >
                {settingsMessage.type === 'success' ? (
                  <CheckIcon size={14} />
                ) : (
                  <AlertCircleIcon size={14} />
                )}
                <div className="alert-content">
                  <div className="alert-text">{settingsMessage.text}</div>
                </div>
              </div>
            )}
          </section>

          {/* 2. Global Desktop Shortcut Configuration */}
          <section className="section-card">
            <div className="section-header">
              <div>
                <h2 className="section-title">
                  <KeyIcon size={16} />
                  Quick Checkpoint Global Shortcut
                </h2>
                <div className="section-subtitle">
                  System-wide hotkey to instantly invoke the quick checkpoint composer
                </div>
              </div>
              <span
                className={`milestone-badge ${
                  shortcutConfig?.isRegistered ? 'badge-success' : 'badge-danger'
                }`}
              >
                {shortcutConfig?.isRegistered ? 'Active • System Global' : 'Not Registered'}
              </span>
            </div>

            <div className="shortcut-config-box">
              <div className="shortcut-keycap-preview">
                <span className="shortcut-preview-label">Active binding</span>
                <div className="shortcut-keycap-row">
                  {(shortcutConfig?.accelerator || acceleratorInput || 'CommandOrControl+Alt+Shift+S')
                    .split('+')
                    .map((keyPart) => (
                      <kbd key={keyPart} className="shortcut-keycap">
                        {keyPart === 'CommandOrControl' ? 'Ctrl' : keyPart}
                      </kbd>
                    ))}
                </div>
              </div>

              <form onSubmit={handleSaveShortcut} className="shortcut-form">
                <div className="shortcut-input-row">
                  <div className="shortcut-field-wrap">
                    <label className="form-label" htmlFor="shortcut-input">
                      Accelerator Combination:
                    </label>
                    <input
                      id="shortcut-input"
                      type="text"
                      className="input shortcut-input-field"
                      value={acceleratorInput}
                      onChange={(e) => setAcceleratorInput(e.target.value)}
                      placeholder="CommandOrControl+Alt+Shift+S"
                      disabled={isUpdatingShortcut}
                    />
                  </div>

                  <div className="shortcut-button-group">
                    <button
                      type="submit"
                      className="btn btn-primary btn-sm"
                      disabled={isUpdatingShortcut || !acceleratorInput.trim()}
                    >
                      <CheckIcon size={14} />
                      <span>{isUpdatingShortcut ? 'Saving...' : 'Apply Shortcut'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={handleResetShortcut}
                      disabled={isUpdatingShortcut}
                      title="Reset to default: Ctrl+Alt+Shift+S"
                    >
                      Reset Default
                    </button>
                  </div>
                </div>

                {shortcutMessage && (
                  <div
                    className={`alert-box ${
                      shortcutMessage.type === 'success' ? 'alert-success' : 'alert-danger'
                    } settings-feedback-alert`}
                    role="status"
                  >
                    {shortcutMessage.type === 'success' ? (
                      <CheckIcon size={14} />
                    ) : (
                      <AlertCircleIcon size={14} />
                    )}
                    <div className="alert-content">
                      <div className="alert-text">{shortcutMessage.text}</div>
                    </div>
                  </div>
                )}
              </form>

              <div className="shortcut-guarantees-note">
                <div className="note-title">Shortcut Safeguards:</div>
                <ul className="note-list">
                  <li>
                    <strong>Background Activation:</strong> Pressing{' '}
                    <code>Ctrl + Alt + Shift + S</code> anywhere in Windows restores RezPad and opens the checkpoint composer.
                  </li>
                  <li>
                    <strong>Zero Silent Capture:</strong> The hotkey never begins microphone recording or captures screenshots automatically. Recording or capturing always requires explicit clicks.
                  </li>
                  <li>
                    <strong>Conflict Handling:</strong> If another Windows application is already using this accelerator, RezPad gracefully logs an alert without crash.
                  </li>
                </ul>
              </div>
            </div>
          </section>

          {/* 3. Chrome Extension Integration */}
          <section className="section-card">
            <div className="section-header">
              <div>
                <h2 className="section-title">
                  <GlobeIcon size={16} />
                  Chrome Extension &amp; Native Messaging
                </h2>
                <div className="section-subtitle">
                  Native host registration and companion extension parameters
                </div>
              </div>
              <span
                className={`milestone-badge ${
                  isExtensionConnected ? 'badge-success' : 'badge-neutral'
                }`}
              >
                {isExtensionConnected ? 'Host Connected' : 'Extension Standby'}
              </span>
            </div>

            <div className="extension-instructions-box">
              <div className="instructions-heading">Companion Extension Setup:</div>
              <ol className="instructions-list">
                <li>
                  <strong>Register Native Host:</strong> Execute <code>extensions/scripts/install-host.bat</code>. This registers the native messaging host in <code>HKCU\Software\Google\Chrome\NativeMessagingHosts</code>.
                </li>
                <li>
                  <strong>Open Chrome Extensions:</strong> Navigate to <code>chrome://extensions</code> in Chrome.
                </li>
                <li>
                  <strong>Enable Developer Mode:</strong> Toggle &ldquo;Developer mode&rdquo; in the top-right corner.
                </li>
                <li>
                  <strong>Load Unpacked Extension:</strong> Click &ldquo;Load unpacked&rdquo; and select the <code>extensions/chrome</code> directory.
                </li>
              </ol>

              <div className="ext-meta-list">
                <div className="ext-meta-row">
                  <div className="ext-meta-row-text">
                    <span className="ext-meta-label">Extension ID</span>
                    <code className="ext-meta-code">mckmebgbfmfijinodnhamikhjcmgogdf</code>
                  </div>
                  <button
                    type="button"
                    className={`btn btn-secondary btn-sm ext-copy-btn ${copiedField === 'extensionId' ? 'copied' : ''}`}
                    onClick={() =>
                      void handleCopyMeta('extensionId', 'mckmebgbfmfijinodnhamikhjcmgogdf')
                    }
                    aria-label="Copy Chrome Extension ID"
                  >
                    {copiedField === 'extensionId' ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                    <span>{copiedField === 'extensionId' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>

                <div className="ext-meta-row">
                  <div className="ext-meta-row-text">
                    <span className="ext-meta-label">Native Host ID</span>
                    <code className="ext-meta-code">com.resumecue.native_host</code>
                  </div>
                  <button
                    type="button"
                    className={`btn btn-secondary btn-sm ext-copy-btn ${copiedField === 'nativeHost' ? 'copied' : ''}`}
                    onClick={() => void handleCopyMeta('nativeHost', 'com.resumecue.native_host')}
                    aria-label="Copy Native Host ID"
                  >
                    {copiedField === 'nativeHost' ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                    <span>{copiedField === 'nativeHost' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>

                <div className="ext-meta-row">
                  <div className="ext-meta-row-text">
                    <span className="ext-meta-label">Named Pipe</span>
                    <code className="ext-meta-code">\\.\pipe\resumecue-native-messaging</code>
                  </div>
                  <button
                    type="button"
                    className={`btn btn-secondary btn-sm ext-copy-btn ${copiedField === 'namedPipe' ? 'copied' : ''}`}
                    onClick={() =>
                      void handleCopyMeta('namedPipe', '\\\\.\\pipe\\resumecue-native-messaging')
                    }
                    aria-label="Copy Windows Named Pipe path"
                  >
                    {copiedField === 'namedPipe' ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                    <span>{copiedField === 'namedPipe' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>
            </div>
          </section>
        </div>

        {/* Right Column: Backup & Restore, Privacy Guarantees & App Info */}
        <div className="settings-column">
          {/* 4. Data Backup & User Protection */}
          <section className="section-card">
            <div className="section-header">
              <div>
                <h2 className="section-title">
                  <ShieldIcon size={16} />
                  Data Backup &amp; Recovery Protection
                </h2>
                <div className="section-subtitle">
                  Export and restore all local checkpoints, voice notes, screenshots, and activity records
                </div>
              </div>
              <span className="milestone-badge">100% Offline</span>
            </div>

            <div className="backup-section-content">
              <p className="backup-description">
                Your data is stored exclusively on your local machine in SQLite. Exporting creates a
                verified <code>.rcbackup</code> archive containing your database snapshot, audio notes,
                and screenshots. Restoring validates archive checksums and SQLite integrity before{' '}
                <strong>replacing</strong> existing data (with transactional rollback protection).
              </p>

              <div className="backup-safety-note">
                <ShieldIcon size={14} />
                <span>
                  <strong>Restore Safety Guarantee:</strong> Export is completely non-destructive. Import always validates checksums and database integrity inside an isolated staging directory and automatically creates a recovery snapshot before replacing active data.
                </span>
              </div>

              <div className="backup-actions-row">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={handleExportBackup}
                  disabled={backupStatus?.type === 'loading'}
                >
                  <DownloadIcon size={14} />
                  <span>Export Full Backup (.rcbackup)</span>
                </button>

                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleImportBackup}
                  disabled={backupStatus?.type === 'loading'}
                >
                  <UploadIcon size={14} />
                  <span>Restore from Backup...</span>
                </button>
              </div>

              {backupStatus && (
                <div
                  className={`alert-box ${
                    backupStatus.type === 'success'
                      ? 'alert-success'
                      : backupStatus.type === 'error'
                      ? 'alert-danger'
                      : 'alert-info'
                  } settings-feedback-alert`}
                  role="status"
                >
                  {backupStatus.type === 'success' ? (
                    <CheckIcon size={14} />
                  ) : backupStatus.type === 'error' ? (
                    <AlertCircleIcon size={14} />
                  ) : (
                    <ClockIcon size={14} />
                  )}
                  <div className="alert-content">
                    <div className="alert-text" style={{ whiteSpace: 'pre-line' }}>
                      {backupStatus.text}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* 5. Privacy & Architecture Charter */}
          <section className="section-card">
            <div className="section-header">
              <div>
                <h2 className="section-title">
                  <ShieldIcon size={16} />
                  Privacy &amp; Architectural Guarantees
                </h2>
                <div className="section-subtitle">
                  Core design invariants hardcoded into RezPad
                </div>
              </div>
              <span className="milestone-badge">Enforced</span>
            </div>

            <div className="rules-list">
              <div className="rule-row">
                <span className="rule-check">1</span>
                <div>
                  <div className="rule-title">Zero Artificial Intelligence / LLMs</div>
                  <div className="rule-desc">
                    RezPad never sends your data to any language model, neural network, or cloud AI API. Context recovery is deterministic and strictly local.
                  </div>
                </div>
              </div>

              <div className="rule-row">
                <span className="rule-check">2</span>
                <div>
                  <div className="rule-title">Zero Cloud Telemetry</div>
                  <div className="rule-desc">
                    Everything runs 100% locally on your PC. No telemetry servers, external analytics, or remote database synchronization.
                  </div>
                </div>
              </div>

              <div className="rule-row">
                <span className="rule-check">3</span>
                <div>
                  <div className="rule-title">Always OFF by Default</div>
                  <div className="rule-desc">
                    Every application launch resets monitoring to OFF. Monitoring must be explicitly toggled ON by the user.
                  </div>
                </div>
              </div>

              <div className="rule-row">
                <span className="rule-check">4</span>
                <div>
                  <div className="rule-title">Hard Privacy Gatekeeper</div>
                  <div className="rule-desc">
                    When monitoring is OFF, zero window queries, tab transmissions, or database session writes occur.
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* 6. Runtime Container Info */}
          <section className="section-card">
            <div className="section-header">
              <div>
                <h2 className="section-title">
                  <LogoIcon size={18} variant="tile" alt="RezPad" />
                  Runtime Environment &amp; Application Info
                </h2>
                <div className="section-subtitle">
                  Verified RezPad desktop container specifications
                </div>
              </div>
              <span className="milestone-badge">Pick up where you left off.</span>
            </div>

            <div className="info-grid">
              <div className="info-card">
                <div className="info-label">Application</div>
                <div className="info-value">{appInfo?.name || 'RezPad'}</div>
              </div>
              <div className="info-card">
                <div className="info-label">Version</div>
                <div className="info-value">v{appInfo?.version || '1.0.0'}</div>
              </div>
              <div className="info-card">
                <div className="info-label">Electron</div>
                <div className="info-value">v{appInfo?.electronVersion || '44.7.2'}</div>
              </div>
              <div className="info-card">
                <div className="info-label">Chromium</div>
                <div className="info-value">v{appInfo?.chromeVersion || '134.x'}</div>
              </div>
              <div className="info-card">
                <div className="info-label">Node.js Engine</div>
                <div className="info-value">v{appInfo?.nodeVersion || '22.x'}</div>
              </div>
              <div className="info-card">
                <div className="info-label">Platform OS</div>
                <div className="info-value">{appInfo?.platform || 'win32'}</div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
