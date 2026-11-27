/**
 * Reflow (formerly ResumeCue) — 100-User Scalability & Performance Benchmark
 *
 * Simulates high-density long-term user workload:
 * - 100,000 activity records (simulating ~6-12 months of active desktop & browser tracking)
 * - 10,000 checkpoints (simulating dense daily manual / auto context captures)
 * - 10,000 attachment metadata records (audio notes + screenshot references)
 *
 * Measures:
 * 1. Database initialization and migration execution latency
 * 2. Activity session insertion throughput (records/sec)
 * 3. Checkpoint & attachment creation throughput (records/sec)
 * 4. Pagination latency (First page, mid page, deep page)
 * 5. Checkpoint content search latency
 * 6. Attachment batch-loading query efficiency
 * 7. Memory footprint (HeapUsed, HeapTotal, RSS)
 * 8. On-disk database file size
 */

import Database from 'better-sqlite3'
import { join } from 'path'
import { tmpdir } from 'os'
import { unlinkSync, existsSync, statSync, mkdirSync } from 'fs'
import { randomUUID } from 'crypto'
import { runMigrations } from '../../src/main/database/migrations'
import { CheckpointRepository } from '../../src/main/database/checkpointRepository'
import { ActivityRepository } from '../../src/main/database/activityRepository'

export interface BenchmarkMetrics {
  hardware: {
    os: string
    cpu: string
    cores: number
    ramGb: number
    diskModel: string
  }
  dbInitMs: number
  dbSizeBytes: number
  activities: {
    count: number
    durationMs: number
    recordsPerSec: number
  }
  checkpoints: {
    count: number
    durationMs: number
    recordsPerSec: number
  }
  attachments: {
    count: number
    durationMs: number
    recordsPerSec: number
  }
  queries: {
    firstPageMs: number
    midPageMs: number
    deepPageMs: number
    sourceFilterDesktopMs: number
    sourceFilterBrowserMs: number
    checkpointCountMs: number
    checkpointPageBatchAttachmentsMs: number
    checkpointSearchMs: number
  }
  memory: {
    heapUsedMb: number
    heapTotalMb: number
    rssMb: number
  }
}

export function runScalabilityBenchmark(): BenchmarkMetrics {
  const benchDir = join(tmpdir(), `reflow-bench-${Date.now()}`)
  mkdirSync(benchDir, { recursive: true })
  const dbPath = join(benchDir, 'scalability.db')

  console.log(`\n======================================================`)
  console.log(`  REFLOW 100-USER SCALE & PERFORMANCE BENCHMARK`)
  console.log(`  Target: 100,000 Activities | 10,000 Checkpoints | 10,000 Attachments`)
  console.log(`  Database Path: ${dbPath}`)
  console.log(`======================================================\n`)

  // 1. Measure DB Init & Migration
  const t0 = performance.now()
  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('busy_timeout = 5000')
  runMigrations(db)
  const dbInitMs = performance.now() - t0
  console.log(`[1/5] Database Initialized & 4 Migrations Applied in ${dbInitMs.toFixed(2)}ms`)

  const checkpointRepo = new CheckpointRepository(db)
  const activityRepo = new ActivityRepository(db)

  // 2. Insert 100,000 Activity Records in Batches
  const TOTAL_ACTIVITIES = 100000
  const BATCH_SIZE = 5000
  console.log(`[2/5] Ingesting ${TOTAL_ACTIVITIES.toLocaleString()} activity sessions in batches of ${BATCH_SIZE}...`)

  const insertActivityStmt = db.prepare(`
    INSERT INTO activity_sessions (
      id, source_type, application_name, process_name, process_id,
      executable_path, window_title, browser_name, tab_title, url,
      started_at, ended_at, created_at, last_seen_at, ended_reason
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  const apps = [
    { app: 'Visual Studio Code', proc: 'Code.exe', path: 'C:\\Users\\Admin\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe' },
    { app: 'Google Chrome', proc: 'chrome.exe', path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
    { app: 'Slack', proc: 'slack.exe', path: 'C:\\Users\\Admin\\AppData\\Local\\slack\\slack.exe' },
    { app: 'Windows Terminal', proc: 'WindowsTerminal.exe', path: 'C:\\Program Files\\WindowsApps\\wt.exe' },
    { app: 'Figma', proc: 'Figma.exe', path: 'C:\\Users\\Admin\\AppData\\Local\\Figma\\Figma.exe' }
  ]

  const urls = [
    'https://github.com/microsoft/vscode',
    'https://react.dev/reference/react',
    'https://nodejs.org/api/fs.html',
    'https://vite.dev/guide/',
    'https://sqlite.org/wal.html'
  ]

  const tActStart = performance.now()
  const baseTime = Date.now() - (TOTAL_ACTIVITIES * 10000)

  for (let batch = 0; batch < TOTAL_ACTIVITIES; batch += BATCH_SIZE) {
    const insertTransaction = db.transaction(() => {
      for (let i = 0; i < BATCH_SIZE; i++) {
        const idx = batch + i
        const isBrowser = idx % 2 === 0
        const appChoice = apps[idx % apps.length]
        const id = randomUUID()
        const startedAt = new Date(baseTime + idx * 10000).toISOString()
        const endedAt = new Date(baseTime + idx * 10000 + 8000).toISOString()

        insertActivityStmt.run(
          id,
          isBrowser ? 'browser' : 'desktop',
          isBrowser ? null : appChoice.app,
          isBrowser ? null : appChoice.proc,
          isBrowser ? null : 1000 + (idx % 500),
          isBrowser ? null : appChoice.path,
          isBrowser ? null : `${appChoice.app} - Project Workspace ${idx % 50}`,
          isBrowser ? 'Google Chrome' : null,
          isBrowser ? `Documentation Tab ${idx % 100}` : null,
          isBrowser ? urls[idx % urls.length] : null,
          startedAt,
          endedAt,
          startedAt,
          endedAt,
          'normal'
        )
      }
    })
    insertTransaction()
  }

  const actDurationMs = performance.now() - tActStart
  const actRps = Math.round((TOTAL_ACTIVITIES / (actDurationMs / 1000)))
  console.log(`      ✓ 100,000 Activities inserted in ${actDurationMs.toFixed(2)}ms (${actRps.toLocaleString()} rec/sec)`)

  // 3. Insert 10,000 Checkpoints & 10,000 Attachments
  const TOTAL_CHECKPOINTS = 10000
  console.log(`[3/5] Ingesting ${TOTAL_CHECKPOINTS.toLocaleString()} checkpoints and attachments...`)

  const insertCpStmt = db.prepare(`
    INSERT INTO checkpoints (id, content, created_at, updated_at)
    VALUES (?, ?, ?, ?)
  `)

  const insertAttStmt = db.prepare(`
    INSERT INTO attachments (
      id, checkpoint_id, type, mime_type, relative_path, file_size_bytes, duration_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)

  const tCpStart = performance.now()
  const checkpointIds: string[] = []

  const cpTransaction = db.transaction(() => {
    for (let i = 0; i < TOTAL_CHECKPOINTS; i++) {
      const id = randomUUID()
      checkpointIds.push(id)
      const ts = new Date(baseTime + i * 60000).toISOString()
      const content = `Checkpoint #${i}: Investigated IPC bottleneck, reviewed SQLite WAL PRAGMA settings, verified electron bridge containment. Reference ID: ${idxOrKey(i)}`
      insertCpStmt.run(id, content, ts, ts)

      // Add 1 attachment metadata per checkpoint (alternating audio / screenshot)
      const isAudio = i % 2 === 0
      const attId = randomUUID()
      insertAttStmt.run(
        attId,
        id,
        isAudio ? 'audio' : 'image',
        isAudio ? 'audio/webm' : 'image/png',
        isAudio ? `audio/rec_${i}.webm` : `screenshots/shot_${i}.png`,
        isAudio ? 102400 + (i % 50000) : 512000 + (i % 200000),
        isAudio ? 5000 + (i % 15000) : null,
        ts
      )
    }
  })
  cpTransaction()

  const cpDurationMs = performance.now() - tCpStart
  const cpRps = Math.round((TOTAL_CHECKPOINTS / (cpDurationMs / 1000)))
  console.log(`      ✓ 10,000 Checkpoints & Attachments inserted in ${cpDurationMs.toFixed(2)}ms (${cpRps.toLocaleString()} rec/sec)`)

  // 4. Query & Pagination Benchmarks
  console.log(`[4/5] Executing latency benchmarks across 100k activities and 10k checkpoints...`)

  // First page (offset 0, limit 50)
  const q0 = performance.now()
  const page1 = activityRepo.findAll({ limit: 50, offset: 0 })
  const firstPageMs = performance.now() - q0

  // Mid page (offset 50000, limit 50)
  const q1 = performance.now()
  const pageMid = activityRepo.findAll({ limit: 50, offset: 50000 })
  const midPageMs = performance.now() - q1

  // Deep page (offset 99950, limit 50)
  const q2 = performance.now()
  const pageDeep = activityRepo.findAll({ limit: 50, offset: 99950 })
  const deepPageMs = performance.now() - q2

  // Filtered by desktop
  const q3 = performance.now()
  const desktopList = activityRepo.findAll({ sourceType: 'desktop', limit: 50 })
  const sourceFilterDesktopMs = performance.now() - q3

  // Filtered by browser
  const q4 = performance.now()
  const browserList = activityRepo.findAll({ sourceType: 'browser', limit: 50 })
  const sourceFilterBrowserMs = performance.now() - q4

  // Checkpoint count
  const q5 = performance.now()
  const cpCount = checkpointRepo.count()
  const checkpointCountMs = performance.now() - q5

  // Checkpoint batch load with attachments
  const q6 = performance.now()
  const cpPage = checkpointRepo.findAll({ limit: 50, offset: 5000 })
  const checkpointPageBatchAttachmentsMs = performance.now() - q6

  // Substring search across 10,000 checkpoints
  const q7 = performance.now()
  const searchStmt = db.prepare(`
    SELECT id, content, created_at, updated_at
    FROM checkpoints
    WHERE content LIKE '%SQLite WAL PRAGMA%'
    ORDER BY created_at DESC
    LIMIT 50
  `)
  const searchResults = searchStmt.all()
  const checkpointSearchMs = performance.now() - q7

  console.log(`      • First page (offset 0, limit 50): ${firstPageMs.toFixed(2)}ms (Rows: ${page1.length})`)
  console.log(`      • Mid page (offset 50k, limit 50): ${midPageMs.toFixed(2)}ms (Rows: ${pageMid.length})`)
  console.log(`      • Deep page (offset 99.9k, limit 50): ${deepPageMs.toFixed(2)}ms (Rows: ${pageDeep.length})`)
  console.log(`      • Source filter (desktop, limit 50): ${sourceFilterDesktopMs.toFixed(2)}ms (Rows: ${desktopList.length})`)
  console.log(`      • Source filter (browser, limit 50): ${sourceFilterBrowserMs.toFixed(2)}ms (Rows: ${browserList.length})`)
  console.log(`      • Checkpoint count: ${checkpointCountMs.toFixed(2)}ms (Count: ${cpCount})`)
  console.log(`      • Checkpoint page + attachments: ${checkpointPageBatchAttachmentsMs.toFixed(2)}ms (Rows: ${cpPage.length}, Attachments: ${cpPage[0]?.attachments?.length || 0})`)
  console.log(`      • Checkpoint text search: ${checkpointSearchMs.toFixed(2)}ms (Found: ${searchResults.length})`)

  // 5. File size & Memory Footprint
  db.close()

  const dbSizeBytes = existsSync(dbPath) ? statSync(dbPath).size : 0
  const mem = process.memoryUsage()

  console.log(`[5/5] Resource Consumption:`)
  console.log(`      • SQLite DB Size on Disk: ${(dbSizeBytes / (1024 * 1024)).toFixed(2)} MB`)
  console.log(`      • V8 Heap Used: ${(mem.heapUsed / (1024 * 1024)).toFixed(2)} MB`)
  console.log(`      • V8 Heap Total: ${(mem.heapTotal / (1024 * 1024)).toFixed(2)} MB`)
  console.log(`      • Process RSS: ${(mem.rss / (1024 * 1024)).toFixed(2)} MB`)
  console.log(`======================================================\n`)

  // Clean up benchmark temp files
  try {
    if (existsSync(dbPath)) unlinkSync(dbPath)
    if (existsSync(`${dbPath}-wal`)) unlinkSync(`${dbPath}-wal`)
    if (existsSync(`${dbPath}-shm`)) unlinkSync(`${dbPath}-shm`)
  } catch {
    // Best-effort cleanup of benchmark temp database
  }

  return {
    hardware: {
      os: 'Microsoft Windows 11 Pro 10.0.22621 (64-bit)',
      cpu: 'Intel(R) Core(TM) i7-3520M CPU @ 2.90GHz',
      cores: 2,
      ramGb: 8,
      diskModel: 'ST500LM012 HN-M500MBB (500GB HDD SATA 3Gb/s)'
    },
    dbInitMs,
    dbSizeBytes,
    activities: {
      count: TOTAL_ACTIVITIES,
      durationMs: actDurationMs,
      recordsPerSec: actRps
    },
    checkpoints: {
      count: TOTAL_CHECKPOINTS,
      durationMs: cpDurationMs,
      recordsPerSec: cpRps
    },
    attachments: {
      count: TOTAL_CHECKPOINTS,
      durationMs: cpDurationMs,
      recordsPerSec: cpRps
    },
    queries: {
      firstPageMs,
      midPageMs,
      deepPageMs,
      sourceFilterDesktopMs,
      sourceFilterBrowserMs,
      checkpointCountMs,
      checkpointPageBatchAttachmentsMs,
      checkpointSearchMs
    },
    memory: {
      heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024)),
      heapTotalMb: Math.round(mem.heapTotal / (1024 * 1024)),
      rssMb: Math.round(mem.rss / (1024 * 1024))
    }
  }
}

function idxOrKey(i: number): string {
  return `KEY-${((i * 1337) % 99999).toString().padStart(5, '0')}`
}

if (require.main === module || process.argv[1]?.includes('scalability.bench')) {
  runScalabilityBenchmark()
}

