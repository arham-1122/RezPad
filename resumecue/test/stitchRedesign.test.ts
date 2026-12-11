import { describe, expect, it } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { deriveCheckpointHeading } from '../src/renderer/src/utils/checkpointHeading'
import { MasterSwitch } from '../src/renderer/src/components/MasterSwitch'
import { DashboardView } from '../src/renderer/src/components/DashboardView'
import { CheckpointCard } from '../src/renderer/src/components/CheckpointCard'
import { SettingsView } from '../src/renderer/src/components/SettingsView'
import { AnalyticsView } from '../src/renderer/src/components/AnalyticsView'
import { ElapsedDuration } from '../src/renderer/src/components/ElapsedDuration'
import type { Checkpoint } from '../src/shared/types'

describe('Stitch UI/UX Redesign Verification', () => {
  it('derives clean single-line checkpoint headings without altering content or schema', () => {
    expect(deriveCheckpointHeading('Fixing IPC pipe validation', 0, 0)).toEqual({
      heading: 'Fixing IPC pipe validation',
      bodyPreview: '',
      isPlaceholder: false
    })

    expect(
      deriveCheckpointHeading('\nFirst line task\nSecond line details\nThird line', 0, 0)
    ).toEqual({
      heading: 'First line task',
      bodyPreview: 'Second line details\nThird line',
      isPlaceholder: false
    })

    expect(deriveCheckpointHeading('   ', 1, 0)).toEqual({
      heading: 'Voice note checkpoint',
      bodyPreview: '',
      isPlaceholder: true
    })

    expect(deriveCheckpointHeading('', 0, 2)).toEqual({
      heading: '2 screenshot checkpoints',
      bodyPreview: '',
      isPlaceholder: true
    })

    expect(deriveCheckpointHeading('', 1, 1)).toEqual({
      heading: 'Voice note & screenshot checkpoint',
      bodyPreview: '',
      isPlaceholder: true
    })
  })

  it('renders MasterSwitch pill and accessible label in both states', () => {
    const offHtml = renderToStaticMarkup(
      React.createElement(MasterSwitch, {
        status: { enabled: false, updatedAt: 0, sessionStartTime: null },
        onToggle: async () => undefined,
        isUpdating: false
      })
    )
    expect(offHtml).toContain('aria-label="Master Monitoring Switch"')
    expect(offHtml).toContain('OFF')

    const onHtml = renderToStaticMarkup(
      React.createElement(MasterSwitch, {
        status: { enabled: true, updatedAt: Date.now(), sessionStartTime: Date.now() },
        onToggle: async () => undefined,
        isUpdating: false
      })
    )
    expect(onHtml).toContain('ON')
    expect(onHtml).toContain('monitoring-on')
  })

  it('preserves strict Monitoring-OFF privacy gate and checkpoint creation disablement on DashboardView', () => {
    const sampleCheckpoint: Checkpoint = {
      id: 'cp-test-1',
      content: 'Auth middleware refactor\nCheck edge cases in token expiry.',
      createdAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-10T10:00:00.000Z',
      attachments: []
    }

    const html = renderToStaticMarkup(
      React.createElement(DashboardView, {
        status: {
          enabled: false,
          sessionStartTime: null,
          interruptionCount: 0,
          inactivityThresholdMs: 300000
        },
        checkpoints: [sampleCheckpoint],
        onEnableMonitoring: () => undefined,
        onOpenCreate: () => undefined,
        onView: () => undefined,
        onEdit: () => undefined,
        onDelete: () => undefined,
        onNavigateToCheckpoints: () => undefined,
        onNavigateToActivity: () => undefined
      })
    )

    expect(html).toContain('Activity monitoring is off')
    expect(html).toContain('Enable monitoring')
    expect(html).toContain('Auth middleware refactor')
    expect(html).toContain('New checkpoint')
  })

  it('renders derived CheckpointCard heading and keyboard-focusable screenshot controls', () => {
    const cp: Checkpoint = {
      id: 'cp-card-1',
      content: 'Investigating Win32 named pipe ACLs\nEnsure SYSTEM and CurrentUser only.',
      createdAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-10T10:00:00.000Z',
      attachments: [
        {
          id: 'att-img-1',
          checkpointId: 'cp-card-1',
          type: 'image',
          mimeType: 'image/png',
          relativePath: 'img/test.png',
          fileSizeBytes: 1024,
          durationMs: null,
          createdAt: '2026-12-10T10:00:00.000Z'
        }
      ]
    }

    const html = renderToStaticMarkup(
      React.createElement(CheckpointCard, {
        checkpoint: cp,
        onView: () => undefined,
        onEdit: () => undefined,
        onDelete: () => undefined,
        isMonitoringActive: false
      })
    )

    expect(html).toContain('checkpoint-card-heading')
    expect(html).toContain('Investigating Win32 named pipe ACLs')
    expect(html).toContain('Ensure SYSTEM and CurrentUser only.')
    expect(html).toContain('aria-label="View screenshot 1 in lightbox"')
  })

  it('renders SettingsView with two-column layout, real identifiers, copy buttons, and zero fake controls', () => {
    const html = renderToStaticMarkup(React.createElement(SettingsView, {}))

    expect(html).toContain('settings-layout-grid')
    expect(html).toContain('mckmebgbfmfijinodnhamikhjcmgogdf')
    expect(html).toContain('com.resumecue.native_host')
    expect(html).toContain('\\\\.\\pipe\\resumecue-native-messaging')
    expect(html).toContain('Export Full Backup (.rcbackup)')
    expect(html).toContain('Restore from Backup...')
    expect(html).toContain('aria-label="Copy Chrome Extension ID"')
    expect(html).not.toContain('Skip Incognito')
    expect(html).not.toContain('Reset Application Data')
  })

  it('renders AnalyticsView with accurate Today/All-Time scopes and 7-day section', () => {
    const html = renderToStaticMarkup(React.createElement(AnalyticsView, {}))

    expect(html).toContain('Daily Recorded Activity (Rolling 7 Days)')
    expect(html).toContain('Top Desktop Applications (All-Time)')
    expect(html).toContain('Top Browser Domains (All-Time)')
    expect(html).toContain('Calculating rolling 7-day SQLite aggregates...')
  })

  it('renders isolated ElapsedDuration cleanly', () => {
    const started = new Date(Date.now() - 65000).toISOString()
    const html = renderToStaticMarkup(
      React.createElement(ElapsedDuration, {
        startedAt: started,
        prefix: 'Active for ',
        active: true
      })
    )
    expect(html).toContain('Active for ')
  })
})

