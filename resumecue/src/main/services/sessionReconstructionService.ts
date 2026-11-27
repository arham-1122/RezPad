import {
  ActivitySession,
  InterruptionPeriod,
  WorkSession,
  WorkSessionAppSummary,
  WorkSessionTabSummary
} from '../../shared/types'
import { validateSafeHttpUrl } from '../utils/urlSafety'

/**
 * Explicit, deterministic thresholds for work-session reconstruction.
 */
export const SESSION_RECONSTRUCTION_THRESHOLDS = {
  /** Idle or uncaptured gap larger than 10 minutes ends the current work session. */
  MAX_ACTIVITY_GAP_MS: 10 * 60 * 1000,
  /** Brief switches shorter than 10 seconds are kept inside the continuous session rather than splitting it. */
  MICRO_SWITCH_THRESHOLD_MS: 10 * 1000,
  /** Identical consecutive context switches within 2 seconds are coalesced to avoid duplicate noise. */
  DUPLICATE_EVENT_WINDOW_MS: 2 * 1000,
  /** Tolerance around an interruption boundary when matching interruption breaks to activity gaps. */
  INTERRUPTION_BOUNDARY_TOLERANCE_MS: 5 * 1000
} as const

/**
 * Shared bounded query & freshness policy used by both live active-session tagging
 * (CheckpointService / getActiveWorkSessionId) and interruption recovery assembly
 * so continuous multi-hour sessions resolve identically without arbitrary table scans.
 */
export const WORK_SESSION_LOOKUP_POLICY = {
  /** Maximum lookback window used when reconstructing active or pre-interruption sessions. */
  SESSION_LOOKBACK_MS: 12 * 60 * 60 * 1000,
  /** Maximum bounded activity rows scanned for session reconstruction. */
  SESSION_STEP_LIMIT: 300,
  /** Maximum bounded interruption rows checked when splitting reconstructed sessions. */
  INTERRUPTION_LIMIT: 50,
  /** Maximum idle gap between the last recorded activity and checkpoint save time to link actively. */
  ACTIVE_SESSION_MAX_IDLE_GAP_MS: SESSION_RECONSTRUCTION_THRESHOLDS.MAX_ACTIVITY_GAP_MS
} as const

export interface NormalizedActivityStep {
  sessionId: string
  sourceType: 'desktop' | 'browser'
  applicationName: string | null
  processName: string | null
  windowTitle: string | null
  browserName: string | null
  tabTitle: string | null
  url: string | null
  isSafeUrl: boolean
  unavailableReason: string | null
  startedAt: string
  endedAt: string
  startMs: number
  endMs: number
  durationMs: number
  isActive: boolean
  /** Number of rapid identical events absorbed into this normalized step. */
  coalescedCount: number
}

export interface ReconstructedWorkSessionBundle {
  workSession: WorkSession
  steps: NormalizedActivityStep[]
}

/**
 * Merges overlapping time intervals and returns total covered milliseconds without double counting.
 */
export function mergeOverlappingIntervalsMs(intervals: Array<{ startMs: number; endMs: number }>): number {
  const valid = intervals
    .filter((i) => Number.isFinite(i.startMs) && Number.isFinite(i.endMs) && i.endMs >= i.startMs)
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)

  if (valid.length === 0) return 0

  let totalMs = 0
  let currentStart = valid[0].startMs
  let currentEnd = valid[0].endMs

  for (let i = 1; i < valid.length; i++) {
    const next = valid[i]
    if (next.startMs <= currentEnd) {
      currentEnd = Math.max(currentEnd, next.endMs)
    } else {
      totalMs += currentEnd - currentStart
      currentStart = next.startMs
      currentEnd = next.endMs
    }
  }

  totalMs += currentEnd - currentStart
  return totalMs
}

function getSafeTimestampMs(iso: string | null | undefined): number | null {
  if (!iso || typeof iso !== 'string') return null
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? null : ms
}

function buildContextSignature(step: NormalizedActivityStep): string {
  if (step.sourceType === 'desktop') {
    const proc = (step.processName || step.applicationName || '').trim().toLowerCase()
    const title = (step.windowTitle || '').trim().toLowerCase()
    return `desktop|${proc}|${title}`
  }
  const url = (step.url || '').trim().toLowerCase()
  const tab = (step.tabTitle || '').trim().toLowerCase()
  return `browser|${url}|${tab}`
}

interface ParsedGenuineInterruption {
  inter: InterruptionPeriod
  startMs: number
}

function parseGenuineInterruptions(interruptions: InterruptionPeriod[]): ParsedGenuineInterruption[] {
  const result: ParsedGenuineInterruption[] = []
  for (const inter of interruptions) {
    if (!isGenuineInterruption(inter)) continue
    const startMs = getSafeTimestampMs(inter.startedAt)
    if (startMs !== null) {
      result.push({ inter, startMs })
    }
  }
  return result
}

function normalizeAndDeduplicateSteps(
  sessions: ActivitySession[],
  upperCutoffMs?: number,
  parsedInterruptions: ParsedGenuineInterruption[] = []
): NormalizedActivityStep[] {
  const parsedSteps: NormalizedActivityStep[] = []
  const urlCache = new Map<string, ReturnType<typeof validateSafeHttpUrl>>()

  for (const s of sessions) {
    const rawStartMs = getSafeTimestampMs(s.startedAt)
    if (rawStartMs === null) continue
    if (upperCutoffMs !== undefined && rawStartMs > upperCutoffMs) continue

    const isOriginallyActive = !s.endedAt
    const rawEndMs =
      getSafeTimestampMs(s.endedAt) ??
      getSafeTimestampMs(s.lastSeenAt) ??
      (upperCutoffMs !== undefined ? upperCutoffMs : rawStartMs)

    let clampedEndMs = Math.max(rawStartMs, rawEndMs)
    if (upperCutoffMs !== undefined) {
      clampedEndMs = Math.min(clampedEndMs, upperCutoffMs)
    }

    let urlValidation: ReturnType<typeof validateSafeHttpUrl>
    if (s.sourceType === 'browser') {
      const cacheKey = s.url ?? ''
      const cached = urlCache.get(cacheKey)
      if (cached) {
        urlValidation = cached
      } else {
        urlValidation = validateSafeHttpUrl(s.url)
        urlCache.set(cacheKey, urlValidation)
      }
    } else {
      urlValidation = { isSafe: false, normalizedUrl: null, reason: null }
    }

    parsedSteps.push({
      sessionId: s.id,
      sourceType: s.sourceType,
      applicationName: s.applicationName || null,
      processName: s.processName || null,
      windowTitle: s.windowTitle || null,
      browserName: s.browserName || null,
      tabTitle: s.tabTitle || null,
      url: s.sourceType === 'browser' ? (urlValidation.normalizedUrl || s.url || null) : null,
      isSafeUrl: urlValidation.isSafe,
      unavailableReason: urlValidation.reason,
      startedAt: s.startedAt,
      endedAt: s.endedAt && clampedEndMs === rawEndMs ? s.endedAt : new Date(clampedEndMs).toISOString(),
      startMs: rawStartMs,
      endMs: clampedEndMs,
      durationMs: Math.max(0, clampedEndMs - rawStartMs),
      isActive: isOriginallyActive && upperCutoffMs === undefined,
      coalescedCount: 0
    })
  }

  parsedSteps.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.sessionId.localeCompare(b.sessionId))

  // Coalesce consecutive duplicate/delayed identical context events separated by <= 2 seconds,
  // preserving per-step coalescedCount for accurate session-level attribution.
  const deduplicated: NormalizedActivityStep[] = []
  for (const step of parsedSteps) {
    const prev = deduplicated[deduplicated.length - 1]
    if (
      prev &&
      buildContextSignature(prev) === buildContextSignature(step) &&
      step.startMs <= prev.endMs + SESSION_RECONSTRUCTION_THRESHOLDS.DUPLICATE_EVENT_WINDOW_MS &&
      findSplittingInterruption(prev.endMs, step.startMs, parsedInterruptions) === null
    ) {
      if (step.endMs > prev.endMs) {
        prev.endMs = step.endMs
        prev.endedAt = step.endedAt
      }
      prev.durationMs = Math.max(0, prev.endMs - prev.startMs)
      prev.isActive = prev.isActive || step.isActive
      prev.coalescedCount += 1 + step.coalescedCount
    } else {
      deduplicated.push(step)
    }
  }

  return deduplicated
}

const IGNORED_INTERRUPTION_REASONS = new Set([
  'app_restart',
  'app_shutdown',
  'monitoring_stopped',
  'superseded'
])

export function isGenuineInterruption(inter: InterruptionPeriod): boolean {
  return !inter.endedReason || !IGNORED_INTERRUPTION_REASONS.has(inter.endedReason)
}

function findSplittingInterruption(
  prevMaxEndMs: number,
  nextStartMs: number,
  parsedInterruptions: ParsedGenuineInterruption[]
): InterruptionPeriod | null {
  for (const { inter, startMs } of parsedInterruptions) {
    // An interruption splits clusters if it started near or after the end of the prior cluster
    // and strictly before the start of the next cluster (or while user was away).
    if (
      startMs >= prevMaxEndMs - SESSION_RECONSTRUCTION_THRESHOLDS.INTERRUPTION_BOUNDARY_TOLERANCE_MS &&
      startMs <= nextStartMs
    ) {
      return inter
    }
  }
  return null
}

export interface StepActivityBreakdown {
  activityCount: number
  desktopCount: number
  browserCount: number
  microSwitchCount: number
  activeDurationMs: number
  appsUsed: WorkSessionAppSummary[]
  browserTabs: WorkSessionTabSummary[]
  dominantApp: WorkSession['dominantApp']
  dominantBrowserTab: WorkSession['dominantBrowserTab']
}

/**
 * Computes deduplicated app summaries, browser tab summaries, active focus duration,
 * and dominant desktop/browser targets from a set of normalized steps.
 * Reused by recovery item filtering so desktop/browser exclusions stay consistent everywhere.
 */
export function summarizeWorkSessionSteps(steps: NormalizedActivityStep[]): StepActivityBreakdown {
  let desktopCount = 0
  let browserCount = 0
  let microSwitchCount = 0

  const appBuckets = new Map<
    string,
    {
      applicationName: string
      processName: string | null
      windowTitle: string | null
      intervals: Array<{ startMs: number; endMs: number }>
      switchCount: number
      lastSeenMs: number
    }
  >()

  const tabBuckets = new Map<
    string,
    {
      browserName: string
      tabTitle: string
      url: string | null
      isSafeUrl: boolean
      unavailableReason: string | null
      intervals: Array<{ startMs: number; endMs: number }>
      visitCount: number
      lastSeenMs: number
    }
  >()

  const allIntervals: Array<{ startMs: number; endMs: number }> = []

  for (const step of steps) {
    if (
      step.durationMs > 0 &&
      step.durationMs < SESSION_RECONSTRUCTION_THRESHOLDS.MICRO_SWITCH_THRESHOLD_MS
    ) {
      microSwitchCount += 1
    }

    allIntervals.push({ startMs: step.startMs, endMs: step.endMs })

    if (step.sourceType === 'desktop') {
      desktopCount += 1
      const appName = step.applicationName || step.processName || 'Unknown Application'
      const procKey = (step.processName || appName).toLowerCase()
      const existing = appBuckets.get(procKey)
      if (existing) {
        existing.intervals.push({ startMs: step.startMs, endMs: step.endMs })
        existing.switchCount += 1
        if (step.endMs >= existing.lastSeenMs) {
          existing.lastSeenMs = step.endMs
          if (step.windowTitle) existing.windowTitle = step.windowTitle
        }
      } else {
        appBuckets.set(procKey, {
          applicationName: appName,
          processName: step.processName,
          windowTitle: step.windowTitle,
          intervals: [{ startMs: step.startMs, endMs: step.endMs }],
          switchCount: 1,
          lastSeenMs: step.endMs
        })
      }
    } else {
      browserCount += 1
      const tabTitle = step.tabTitle || step.url || 'Browser Tab'
      const tabKey =
        step.isSafeUrl && step.url
          ? step.url.toLowerCase()
          : `${(step.url || '').toLowerCase()}|${tabTitle.toLowerCase()}`

      const existing = tabBuckets.get(tabKey)
      if (existing) {
        existing.intervals.push({ startMs: step.startMs, endMs: step.endMs })
        existing.visitCount += 1
        if (step.endMs >= existing.lastSeenMs) {
          existing.lastSeenMs = step.endMs
          existing.tabTitle = tabTitle
          existing.url = step.url
          existing.isSafeUrl = step.isSafeUrl
          existing.unavailableReason = step.unavailableReason
        }
      } else {
        tabBuckets.set(tabKey, {
          browserName: step.browserName || 'Google Chrome',
          tabTitle,
          url: step.url,
          isSafeUrl: step.isSafeUrl,
          unavailableReason: step.unavailableReason,
          intervals: [{ startMs: step.startMs, endMs: step.endMs }],
          visitCount: 1,
          lastSeenMs: step.endMs
        })
      }
    }
  }

  const appsUsed: WorkSessionAppSummary[] = Array.from(appBuckets.entries())
    .map(([key, b]) => ({
      itemKey: `app:${key}`,
      applicationName: b.applicationName,
      processName: b.processName,
      windowTitle: b.windowTitle,
      durationMs: mergeOverlappingIntervalsMs(b.intervals),
      switchCount: b.switchCount,
      lastSeenAt: new Date(b.lastSeenMs).toISOString()
    }))
    .sort((a, b) => b.durationMs - a.durationMs || b.lastSeenAt.localeCompare(a.lastSeenAt))

  const browserTabs: WorkSessionTabSummary[] = Array.from(tabBuckets.entries())
    .map(([key, b]) => ({
      itemKey: `tab:${key}`,
      browserName: b.browserName,
      tabTitle: b.tabTitle,
      url: b.url,
      isSafeUrl: b.isSafeUrl,
      unavailableReason: b.unavailableReason,
      durationMs: mergeOverlappingIntervalsMs(b.intervals),
      visitCount: b.visitCount,
      lastSeenAt: new Date(b.lastSeenMs).toISOString()
    }))
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt) || b.durationMs - a.durationMs)

  const dominantApp =
    appsUsed.length > 0
      ? {
          applicationName: appsUsed[0].applicationName,
          processName: appsUsed[0].processName,
          windowTitle: appsUsed[0].windowTitle,
          durationMs: appsUsed[0].durationMs
        }
      : null

  const rankedSafeTab = browserTabs.find((t) => t.isSafeUrl) || browserTabs[0] || null
  const dominantBrowserTab = rankedSafeTab
    ? {
        browserName: rankedSafeTab.browserName,
        tabTitle: rankedSafeTab.tabTitle,
        url: rankedSafeTab.url,
        isSafeUrl: rankedSafeTab.isSafeUrl,
        durationMs: rankedSafeTab.durationMs
      }
    : null

  return {
    activityCount: steps.length,
    desktopCount,
    browserCount,
    microSwitchCount,
    activeDurationMs: mergeOverlappingIntervalsMs(allIntervals),
    appsUsed,
    browserTabs,
    dominantApp,
    dominantBrowserTab
  }
}

function summarizeWorkSession(
  steps: NormalizedActivityStep[],
  nextInterruption: InterruptionPeriod | null,
  deduplicatedEventsCount: number
): WorkSession {
  const firstStep = steps[0]
  const startMs = firstStep.startMs
  let endMs = firstStep.endMs
  let isActive = false

  for (const step of steps) {
    if (step.endMs > endMs) endMs = step.endMs
    if (step.isActive) isActive = true
  }

  const breakdown = summarizeWorkSessionSteps(steps)
  const wallDurationMs = Math.max(0, endMs - startMs)

  const notes: string[] = []
  if (breakdown.microSwitchCount > 0) {
    notes.push(
      `Kept ${breakdown.microSwitchCount} brief switch${breakdown.microSwitchCount === 1 ? '' : 'es'} (<10s) inside this continuous session.`
    )
  }
  if (breakdown.desktopCount > 0 && breakdown.browserCount > 0) {
    notes.push('Merged overlapping desktop and browser intervals without double counting.')
  }
  const startDay = new Date(startMs).toDateString()
  const endDay = new Date(endMs).toDateString()
  if (startDay !== endDay) {
    notes.push('Session spans across local midnight boundary seamlessly.')
  }
  if (deduplicatedEventsCount > 0) {
    notes.push(
      `Coalesced ${deduplicatedEventsCount} rapid duplicate context event${deduplicatedEventsCount === 1 ? '' : 's'} in this session.`
    )
  }

  return {
    id: `ws_${startMs}_${firstStep.sessionId.slice(0, 8)}`,
    startedAt: new Date(startMs).toISOString(),
    endedAt: new Date(endMs).toISOString(),
    isActive,
    wallDurationMs,
    activeDurationMs: breakdown.activeDurationMs,
    activityCount: breakdown.activityCount,
    desktopCount: breakdown.desktopCount,
    browserCount: breakdown.browserCount,
    deduplicatedEventsCount,
    dominantApp: breakdown.dominantApp,
    dominantBrowserTab: breakdown.dominantBrowserTab,
    appsUsed: breakdown.appsUsed,
    browserTabs: breakdown.browserTabs,
    interruptionId: nextInterruption?.id ?? null,
    reconstructionNotes: notes
  }
}

/**
 * Deterministic, explainable service for grouping raw desktop/browser activity rows
 * into coherent Work Sessions and finding the exact pre-interruption session context.
 */
export class SessionReconstructionService {
  /**
   * Reconstructs ordered work sessions (newest first by default when `newestFirst` is true)
   * from raw chronological activity sessions and known interruption boundaries.
   */
  public reconstructWorkSessions(
    rawSessions: ActivitySession[],
    interruptions: InterruptionPeriod[] = [],
    options?: {
      upperCutoffIso?: string
      newestFirst?: boolean
      limit?: number
    }
  ): ReconstructedWorkSessionBundle[] {
    const upperCutoffMs = options?.upperCutoffIso
      ? (getSafeTimestampMs(options.upperCutoffIso) ?? undefined)
      : undefined

    const parsedInterruptions = parseGenuineInterruptions(interruptions)
    const steps = normalizeAndDeduplicateSteps(rawSessions, upperCutoffMs, parsedInterruptions)
    if (steps.length === 0) return []

    const clusters: Array<{
      steps: NormalizedActivityStep[]
      splitInterruption: InterruptionPeriod | null
    }> = []

    let currentCluster: NormalizedActivityStep[] = [steps[0]]
    let currentClusterMaxEndMs = steps[0].endMs

    for (let i = 1; i < steps.length; i++) {
      const step = steps[i]
      const gapMs = step.startMs - currentClusterMaxEndMs
      const splittingInterruption = findSplittingInterruption(
        currentClusterMaxEndMs,
        step.startMs,
        parsedInterruptions
      )

      if (
        gapMs > SESSION_RECONSTRUCTION_THRESHOLDS.MAX_ACTIVITY_GAP_MS ||
        splittingInterruption !== null
      ) {
        clusters.push({
          steps: currentCluster,
          splitInterruption: splittingInterruption
        })
        currentCluster = [step]
        currentClusterMaxEndMs = step.endMs
      } else {
        currentCluster.push(step)
        currentClusterMaxEndMs = Math.max(currentClusterMaxEndMs, step.endMs)
      }
    }

    // Check if an interruption happened right after the final cluster
    let trailingInterruption: InterruptionPeriod | null = null
    for (const { inter, startMs } of parsedInterruptions) {
      if (
        startMs >= currentClusterMaxEndMs - SESSION_RECONSTRUCTION_THRESHOLDS.INTERRUPTION_BOUNDARY_TOLERANCE_MS
      ) {
        trailingInterruption = inter
        break
      }
    }

    clusters.push({
      steps: currentCluster,
      splitInterruption: trailingInterruption
    })

    let targetClusters = clusters
    if (options?.newestFirst !== false) {
      targetClusters = [...clusters].reverse()
    }
    if (options?.limit && options.limit > 0) {
      targetClusters = targetClusters.slice(0, options.limit)
    }

    return targetClusters.map((c) => {
      const clusterDeduped = c.steps.reduce((sum, s) => sum + s.coalescedCount, 0)
      return {
        workSession: summarizeWorkSession(c.steps, c.splitInterruption, clusterDeduped),
        steps: c.steps
      }
    })
  }

  /**
   * Reconstructs specifically the single most recent work session occurring before `cutoffIso`.
   */
  public reconstructSessionBefore(
    rawSessions: ActivitySession[],
    cutoffIso: string,
    interruptions: InterruptionPeriod[] = []
  ): ReconstructedWorkSessionBundle | null {
    const bundles = this.reconstructWorkSessions(rawSessions, interruptions, {
      upperCutoffIso: cutoffIso,
      newestFirst: true,
      limit: 1
    })
    return bundles[0] ?? null
  }

  /**
   * Resolves the currently active work session ID at `referenceIso` using the shared
   * 12h / 300-row reconstruction window and 10m active-idle cutoff.
   * Ensures live checkpoint auto-linking produces the exact same WorkSession ID as recovery assembly.
   */
  public findActiveWorkSessionId(
    activityRepo: {
      findRecentSessionsBefore: (
        cutoffIso: string,
        lookbackMs?: number,
        limit?: number
      ) => ActivitySession[]
    },
    interruptionRepo: {
      findInWindow: (windowStartIso: string, windowEndIso: string, limit?: number) => InterruptionPeriod[]
    },
    referenceIso: string = new Date().toISOString()
  ): string | null {
    const parsedRef = getSafeTimestampMs(referenceIso)
    const referenceMs = parsedRef ?? Date.now()
    const effectiveIso = new Date(referenceMs).toISOString()

    const recent = activityRepo.findRecentSessionsBefore(
      effectiveIso,
      WORK_SESSION_LOOKUP_POLICY.SESSION_LOOKBACK_MS,
      WORK_SESSION_LOOKUP_POLICY.SESSION_STEP_LIMIT
    )
    if (recent.length === 0) return null

    const lookbackStartIso = new Date(
      referenceMs - WORK_SESSION_LOOKUP_POLICY.SESSION_LOOKBACK_MS
    ).toISOString()
    const interruptions = interruptionRepo.findInWindow(
      lookbackStartIso,
      effectiveIso,
      WORK_SESSION_LOOKUP_POLICY.INTERRUPTION_LIMIT
    )

    const bundle = this.reconstructSessionBefore(recent, effectiveIso, interruptions)
    if (!bundle) return null

    const ageMs = referenceMs - Date.parse(bundle.workSession.endedAt)
    if (ageMs > WORK_SESSION_LOOKUP_POLICY.ACTIVE_SESSION_MAX_IDLE_GAP_MS) {
      return null
    }
    return bundle.workSession.id
  }
}

export const sessionReconstructionService = new SessionReconstructionService()

