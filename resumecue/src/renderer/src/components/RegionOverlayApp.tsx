import React, { useEffect, useState } from 'react'
import { RegionCaptureSessionInfo } from '../../../shared/types'
import { RegionSelector } from './RegionSelector'

export const RegionOverlayApp: React.FC = () => {
  const [session, setSession] = useState<RegionCaptureSessionInfo | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    document.documentElement.classList.add('overlay-mode')
    document.body.classList.add('overlay-mode')

    let isMounted = true

    const loadSession = async (): Promise<void> => {
      try {
        if (!window.resumeCue?.getActiveRegionSession) {
          throw new Error('Active region session API unavailable.')
        }
        const activeSession = await window.resumeCue.getActiveRegionSession()
        if (isMounted) {
          if (activeSession) {
            setSession(activeSession)
          } else {
            setError('No active region capture session found.')
          }
        }
      } catch (err: unknown) {
        if (isMounted) {
          const msg = err instanceof Error ? err.message : 'Failed to retrieve region session'
          setError(msg)
        }
      }
    }

    void loadSession()

    return () => {
      isMounted = false
      document.documentElement.classList.remove('overlay-mode')
      document.body.classList.remove('overlay-mode')
    }
  }, [])

  const handleCancel = async (): Promise<void> => {
    if (session && window.resumeCue?.discardRegionSession) {
      await window.resumeCue.discardRegionSession(session.sessionId)
    } else {
      window.close()
    }
  }

  const handleConfirmCrop = (): void => {
    // Main process handles closing overlay window and sending crop result to main window
  }

  if (error) {
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100vh',
          backgroundColor: 'rgba(23, 25, 31, 0.96)',
          color: '#F4F5F7',
          fontFamily: "'Segoe UI Variable Text', 'Segoe UI', Inter, system-ui, sans-serif",
          gap: '16px'
        }}
      >
        <p style={{ color: '#F87171', fontSize: '14px' }}>{error}</p>
        <button
          type="button"
          onClick={handleCancel}
          style={{
            padding: '6px 14px',
            background: '#2B303C',
            color: '#F4F5F7',
            border: '1px solid rgba(244, 245, 247, 0.14)',
            borderRadius: '6px',
            cursor: 'pointer'
          }}
        >
          Close Overlay
        </button>
      </div>
    )
  }

  if (!session) {
    return null
  }

  return (
    <RegionSelector
      isOpen={true}
      session={session}
      isOverlayMode={true}
      onConfirmCrop={handleConfirmCrop}
      onCancel={handleCancel}
      isMonitoringActive={true}
    />
  )
}

export default RegionOverlayApp

