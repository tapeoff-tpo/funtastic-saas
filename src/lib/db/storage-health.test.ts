import { describe, expect, it } from 'vitest'
import {
  AIVEN_CRITICAL_THRESHOLD_MB,
  AIVEN_STORAGE_LIMIT_MB,
  AIVEN_WARNING_THRESHOLD_MB,
  evaluateDatabaseStorageHealth,
} from './storage-health'

const MIB = 1024 * 1024

describe('evaluateDatabaseStorageHealth', () => {
  it('returns ok below 700 MB for both database and tablespace', () => {
    const result = evaluateDatabaseStorageHealth({
      usedBytes: 312.79 * MIB,
      tablespaceUsedBytes: 336.15 * MIB,
      readOnly: false,
    })

    expect(result.status).toBe('ok')
    expect(result.limitMb).toBe(AIVEN_STORAGE_LIMIT_MB)
    expect(result.warningThresholdMb).toBe(AIVEN_WARNING_THRESHOLD_MB)
    expect(result.criticalThresholdMb).toBe(AIVEN_CRITICAL_THRESHOLD_MB)
    expect(result.usedMb).toBeCloseTo(312.79, 2)
    expect(result.tablespaceUsedMb).toBeCloseTo(336.15, 2)
    expect(result.usagePercent).toBeCloseTo(30.55, 1)
    expect(result.tablespaceUsagePercent).toBeCloseTo(32.83, 1)
    expect(result.readOnly).toBe(false)
  })

  it('returns warning at or above 700 MB using max(usedMb, tablespaceUsedMb)', () => {
    const result = evaluateDatabaseStorageHealth({
      usedBytes: 680 * MIB,
      tablespaceUsedBytes: 700 * MIB,
      readOnly: false,
    })

    expect(result.status).toBe('warning')
    expect(result.usedMb).toBe(680)
    expect(result.tablespaceUsedMb).toBe(700)
  })

  it('returns critical at or above 820 MB', () => {
    const result = evaluateDatabaseStorageHealth({
      usedBytes: 820 * MIB,
      tablespaceUsedBytes: 815 * MIB,
      readOnly: false,
    })

    expect(result.status).toBe('critical')
  })

  it('returns critical when database is read-only even below 700 MB', () => {
    const result = evaluateDatabaseStorageHealth({
      usedBytes: 400 * MIB,
      tablespaceUsedBytes: 420 * MIB,
      readOnly: true,
    })

    expect(result.status).toBe('critical')
    expect(result.readOnly).toBe(true)
  })
})
