import { describe, it, expect } from 'vitest'
import { runScalabilityBenchmark } from './benchmarks/scalability.bench'

describe('Stage 9: 100-User Scalability & Performance Benchmark', () => {
  it('executes 100k activities + 10k checkpoints + 10k attachments benchmark and meets SLA', () => {
    const metrics = runScalabilityBenchmark()

    expect(metrics.dbInitMs).toBeLessThan(5000)
    expect(metrics.activities.count).toBe(100000)
    expect(metrics.checkpoints.count).toBe(10000)
    expect(metrics.attachments.count).toBe(10000)

    // First page pagination SLA (< 200ms)
    expect(metrics.queries.firstPageMs).toBeLessThan(200)

    // Checkpoint count SLA (< 200ms)
    expect(metrics.queries.checkpointCountMs).toBeLessThan(200)

    // Checkpoint page with attachments SLA (< 200ms)
    expect(metrics.queries.checkpointPageBatchAttachmentsMs).toBeLessThan(200)

    // Full text search SLA (< 500ms)
    expect(metrics.queries.checkpointSearchMs).toBeLessThan(500)
  }, 360000) // 360s timeout for large dataset insertion
})

