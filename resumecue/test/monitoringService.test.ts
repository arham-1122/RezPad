import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  MonitoringService,
  PrivacyGateError
} from '../src/main/services/monitoringService'

describe('Milestone 1: MonitoringService & Privacy Architecture', () => {
  let service: MonitoringService

  beforeEach(() => {
    // Create a fresh instance for each test to simulate isolated application states
    service = new MonitoringService()
  })

  describe('1. Initial Application State', () => {
    it('must start with monitoring strictly OFF by default', () => {
      expect(service.isMonitoringActive()).toBe(false)

      const status = service.getStatus()
      expect(status.enabled).toBe(false)
      expect(status.sessionStartTime).toBeNull()
      expect(typeof status.updatedAt).toBe('number')
    })
  })

  describe('2. Switching ON and OFF', () => {
    it('activates monitoring when startMonitoring() is invoked', () => {
      const status = service.startMonitoring()

      expect(service.isMonitoringActive()).toBe(true)
      expect(status.enabled).toBe(true)
      expect(status.sessionStartTime).not.toBeNull()
      expect(typeof status.sessionStartTime).toBe('number')
    })

    it('immediately stops monitoring when stopMonitoring() is invoked', () => {
      service.startMonitoring()
      expect(service.isMonitoringActive()).toBe(true)

      const status = service.stopMonitoring()
      expect(service.isMonitoringActive()).toBe(false)
      expect(status.enabled).toBe(false)
      expect(status.sessionStartTime).toBeNull()
    })

    it('notifies registered listeners upon status transitions', () => {
      const listener = vi.fn()
      const unsubscribe = service.onStatusChange(listener)

      service.startMonitoring()
      expect(listener).toHaveBeenCalledTimes(1)
      expect(listener).toHaveBeenLastCalledWith(
        expect.objectContaining({ enabled: true })
      )

      service.stopMonitoring()
      expect(listener).toHaveBeenCalledTimes(2)
      expect(listener).toHaveBeenLastCalledWith(
        expect.objectContaining({ enabled: false, sessionStartTime: null })
      )

      // Unsubscribe verification
      unsubscribe()
      service.startMonitoring()
      expect(listener).toHaveBeenCalledTimes(2)
    })
  })

  describe('3. Application Restart & Session Isolation', () => {
    it('resets monitoring to OFF whenever the application restarts', () => {
      // Simulate an active user session in instance 1
      const firstSessionApp = new MonitoringService()
      firstSessionApp.startMonitoring()
      expect(firstSessionApp.isMonitoringActive()).toBe(true)

      // Simulate application shutdown / restart (new process instance)
      const newProcessApp = new MonitoringService()
      expect(newProcessApp.isMonitoringActive()).toBe(false)
      expect(newProcessApp.getStatus().enabled).toBe(false)
      expect(newProcessApp.getStatus().sessionStartTime).toBeNull()
    })

    it('reset() method forces state back to OFF', () => {
      service.startMonitoring()
      expect(service.isMonitoringActive()).toBe(true)

      service.reset()
      expect(service.isMonitoringActive()).toBe(false)
      expect(service.getStatus().enabled).toBe(false)
    })
  })

  describe('4. Privacy Gatekeeper & Capture Prevention', () => {
    it('throws PrivacyGateError when assertMonitoringGate is called while monitoring is OFF', () => {
      expect(service.isMonitoringActive()).toBe(false)

      expect(() => {
        service.assertMonitoringGate('capture-active-window')
      }).toThrowError(PrivacyGateError)

      expect(() => {
        service.assertMonitoringGate('capture-active-window')
      }).toThrow(/Monitoring is OFF/)
    })

    it('blocks executeWithGate capture operations when monitoring is OFF without executing the callback', async () => {
      expect(service.isMonitoringActive()).toBe(false)

      const captureCallback = vi.fn().mockResolvedValue({ windowTitle: 'Code Editor' })

      await expect(
        service.executeWithGate('capture-active-window', captureCallback)
      ).rejects.toThrow(PrivacyGateError)

      // Callback must NEVER have been called
      expect(captureCallback).not.toHaveBeenCalled()
    })

    it('allows executeWithGate operations when monitoring is explicitly ON', async () => {
      service.startMonitoring()
      expect(service.isMonitoringActive()).toBe(true)

      const captureCallback = vi.fn().mockResolvedValue({ status: 'ok', data: 'session-cue' })

      const result = await service.executeWithGate('test-capture', captureCallback)

      expect(captureCallback).toHaveBeenCalledTimes(1)
      expect(result).toEqual({ status: 'ok', data: 'session-cue' })
    })

    it('immediately rejects capture operations after monitoring is turned OFF', async () => {
      service.startMonitoring()
      expect(service.isMonitoringActive()).toBe(true)

      // First operation succeeds while ON
      const result1 = await service.executeWithGate('op1', () => 'data1')
      expect(result1).toBe('data1')

      // User flips switch to OFF
      service.stopMonitoring()
      expect(service.isMonitoringActive()).toBe(false)

      // Subsequent operation must immediately fail
      const captureCallback2 = vi.fn().mockReturnValue('data2')
      await expect(
        service.executeWithGate('op2', captureCallback2)
      ).rejects.toThrow(PrivacyGateError)

      expect(captureCallback2).not.toHaveBeenCalled()
    })
  })
})

