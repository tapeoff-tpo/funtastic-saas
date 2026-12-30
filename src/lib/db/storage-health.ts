import { sql } from 'drizzle-orm'
import { unstable_cache } from 'next/cache'
import { db } from '@/lib/db'

export const AIVEN_STORAGE_LIMIT_MB = 1024
export const AIVEN_WARNING_THRESHOLD_MB = 700
export const AIVEN_CRITICAL_THRESHOLD_MB = 820
const BYTES_PER_MIB = 1024 * 1024

export type DatabaseStorageStatus = 'ok' | 'warning' | 'critical'

export interface DatabaseStorageHealth {
  usedBytes: number
  usedMb: number
  tablespaceUsedBytes: number
  tablespaceUsedMb: number
  limitMb: number
  usagePercent: number
  tablespaceUsagePercent: number
  status: DatabaseStorageStatus
  warningThresholdMb: number
  criticalThresholdMb: number
  readOnly: boolean
}

export interface DatabaseTopTableStat {
  tableName: string
  totalBytes: number
  totalMb: number
  heapMb: number
  indexMb: number
  liveTuples: number
  deadTuples: number
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function extractRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[]
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray((result as { rows: unknown }).rows)) {
    return (result as { rows: T[] }).rows
  }
  return []
}

export function evaluateDatabaseStorageHealth(input: {
  usedBytes: number
  tablespaceUsedBytes: number
  readOnly: boolean
}): DatabaseStorageHealth {
  const usedBytes = Math.max(0, Number(input.usedBytes) || 0)
  const tablespaceUsedBytes = Math.max(0, Number(input.tablespaceUsedBytes) || 0)
  const usedMb = round2(usedBytes / BYTES_PER_MIB)
  const tablespaceUsedMb = round2(tablespaceUsedBytes / BYTES_PER_MIB)
  const usagePercent = round2((usedMb / AIVEN_STORAGE_LIMIT_MB) * 100)
  const tablespaceUsagePercent = round2((tablespaceUsedMb / AIVEN_STORAGE_LIMIT_MB) * 100)
  const effectiveMb = Math.max(usedMb, tablespaceUsedMb)
  const status: DatabaseStorageStatus =
    input.readOnly || effectiveMb >= AIVEN_CRITICAL_THRESHOLD_MB
      ? 'critical'
      : effectiveMb >= AIVEN_WARNING_THRESHOLD_MB
        ? 'warning'
        : 'ok'

  return {
    usedBytes,
    usedMb,
    tablespaceUsedBytes,
    tablespaceUsedMb,
    limitMb: AIVEN_STORAGE_LIMIT_MB,
    usagePercent,
    tablespaceUsagePercent,
    status,
    warningThresholdMb: AIVEN_WARNING_THRESHOLD_MB,
    criticalThresholdMb: AIVEN_CRITICAL_THRESHOLD_MB,
    readOnly: Boolean(input.readOnly),
  }
}

export async function fetchDatabaseStorageHealth(): Promise<DatabaseStorageHealth> {
  const raw = await db.execute<{
    db_bytes: string | number
    tablespace_bytes: string | number
    read_only: string
  }>(sql`
    SELECT
      pg_database_size(current_database())::bigint AS db_bytes,
      pg_tablespace_size('pg_default')::bigint AS tablespace_bytes,
      current_setting('default_transaction_read_only') AS read_only
  `)
  const row = extractRows<{
    db_bytes: string | number
    tablespace_bytes: string | number
    read_only: string
  }>(raw)[0]

  return evaluateDatabaseStorageHealth({
    usedBytes: Number(row?.db_bytes ?? 0),
    tablespaceUsedBytes: Number(row?.tablespace_bytes ?? 0),
    readOnly: String(row?.read_only ?? '').toLowerCase() === 'on',
  })
}

export async function fetchTopDatabaseTables(limit = 10): Promise<DatabaseTopTableStat[]> {
  const safeLimit = Math.min(Math.max(Math.floor(limit) || 10, 1), 30)
  const raw = await db.execute<{
    table_name: string
    total_bytes: string | number
    heap_bytes: string | number
    index_bytes: string | number
    live_tuples: string | number | null
    dead_tuples: string | number | null
  }>(sql`
    SELECT
      c.relname AS table_name,
      pg_total_relation_size(c.oid)::bigint AS total_bytes,
      pg_relation_size(c.oid)::bigint AS heap_bytes,
      pg_indexes_size(c.oid)::bigint AS index_bytes,
      COALESCE(s.n_live_tup, 0)::bigint AS live_tuples,
      COALESCE(s.n_dead_tup, 0)::bigint AS dead_tuples
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
    WHERE n.nspname = 'public' AND c.relkind = 'r'
    ORDER BY pg_total_relation_size(c.oid) DESC
    LIMIT ${safeLimit}
  `)

  return extractRows<{
    table_name: string
    total_bytes: string | number
    heap_bytes: string | number
    index_bytes: string | number
    live_tuples: string | number | null
    dead_tuples: string | number | null
  }>(raw).map((row) => {
    const totalBytes = Number(row.total_bytes ?? 0)
    const heapBytes = Number(row.heap_bytes ?? 0)
    const indexBytes = Number(row.index_bytes ?? 0)
    return {
      tableName: row.table_name,
      totalBytes,
      totalMb: round2(totalBytes / BYTES_PER_MIB),
      heapMb: round2(heapBytes / BYTES_PER_MIB),
      indexMb: round2(indexBytes / BYTES_PER_MIB),
      liveTuples: Number(row.live_tuples ?? 0),
      deadTuples: Number(row.dead_tuples ?? 0),
    }
  })
}

const getCachedDatabaseStorageHealthInternal = unstable_cache(
  async (): Promise<DatabaseStorageHealth> => fetchDatabaseStorageHealth(),
  ['aiven-db-storage-health-v1'],
  { revalidate: 600 },
)

/**
 * 10-minute server-cached storage health for authenticated layouts.
 * Never throws or blocks normal page rendering if the probe fails.
 */
export async function getCachedDatabaseStorageHealth(): Promise<DatabaseStorageHealth | null> {
  try {
    return await getCachedDatabaseStorageHealthInternal()
  } catch {
    return null
  }
}
