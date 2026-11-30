import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'

const mocks = vi.hoisted(() => ({ transaction: vi.fn(), schemaExecute: vi.fn(), execute: vi.fn() }))
vi.mock('@/lib/db', () => ({ db: { transaction: mocks.transaction, execute: mocks.execute } }))

const dialect = new PgDialect()
const rawData = { headers: ['상품코드', '주문자명'], rows: [{ rowNumber: 2, cells: ['A-01', '가상 주문자'], excludedReason: null }] }
const items = [{ sku: 'A-01', productName: '상품', optionName: '옵션', quantity: 3 }]
const snapshot = { rows: [], sheetStatus: 'available' as const, summary: { productCount: 1, todayOutbound: 3, outOfStockCount: 0, riskCount: 0 }, capturedAt: '2026-11-17T01:00:00Z' }

describe('short meeting upload persistence', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.resetAllMocks()
    mocks.schemaExecute.mockResolvedValue([])
    mocks.execute.mockResolvedValue([])
    mocks.transaction.mockImplementation(async (callback) => callback({ execute: mocks.schemaExecute }))
  })

  it('upgrades existing tables with a nullable original-data column under a lock and keeps RLS enabled', async () => {
    const { ensureShortMeetingUploadSchema } = await import('./short-meeting-uploads')
    await Promise.all([ensureShortMeetingUploadSchema(), ensureShortMeetingUploadSchema()])
    expect(mocks.transaction).toHaveBeenCalledTimes(1)
    const statements = mocks.schemaExecute.mock.calls.map(([statement]) => dialect.sqlToQuery(statement as SQL).sql)
    expect(statements[0]).toContain('pg_advisory_xact_lock')
    expect(statements).toContain('ALTER TABLE short_meeting_uploads ADD COLUMN IF NOT EXISTS raw_data jsonb')
    expect(statements).toContain('ALTER TABLE short_meeting_uploads ADD COLUMN IF NOT EXISTS round_no smallint CHECK (round_no IN (1, 2))')
    expect(statements).toContain('ALTER TABLE short_meeting_uploads ADD COLUMN IF NOT EXISTS snapshot jsonb')
    expect(statements.some((statement) => statement.includes('short_meeting_uploads_user_date_round_idx'))).toBe(true)
    expect(statements).toContain('ALTER TABLE short_meeting_uploads ENABLE ROW LEVEL SECURITY')
  })

  it('retries initialization after a failed schema change', async () => {
    mocks.schemaExecute.mockRejectedValueOnce(new Error('temporary database failure'))
    const { ensureShortMeetingUploadSchema } = await import('./short-meeting-uploads')
    await expect(ensureShortMeetingUploadSchema()).rejects.toThrow('temporary database failure')
    await expect(ensureShortMeetingUploadSchema()).resolves.toBeUndefined()
    expect(mocks.transaction).toHaveBeenCalledTimes(2)
  })

  it('inserts original rows and SKU totals in the same workspace snapshot', async () => {
    const { saveShortMeetingUpload } = await import('./short-meeting-uploads')
    await saveShortMeetingUpload({
      userId: 'workspace', actorId: 'actor', meetingDate: '2026-11-17', fileName: 'orders.xlsx',
      buffer: Buffer.from('example'), round: 2, rowCount: 1, items, rawData, snapshot,
    })
    expect(mocks.execute).not.toHaveBeenCalled()
    const queries = mocks.schemaExecute.mock.calls.map(([statement]) => dialect.sqlToQuery(statement as SQL))
    const lock = queries.find((query) => query.sql.includes("hashtext('short_meeting_round_upload')"))
    const other = queries.find((query) => query.sql.includes('SELECT file_hash AS'))
    const query = queries.find((query) => query.sql.includes('INSERT INTO short_meeting_uploads'))!
    expect(lock?.params).toEqual(['workspace:2026-11-17'])
    expect(other?.params).toEqual(['workspace', '2026-11-17', 1])
    expect(query.sql).toContain('INSERT INTO short_meeting_uploads')
    expect(query.sql).toContain('row_count, items, raw_data, round_no, snapshot')
    expect(query.params).toContain('workspace')
    expect(query.params).toContain('actor')
    expect(query.params).toContain('2026-11-17')
    expect(query.params).toContain(JSON.stringify(items))
    expect(query.params).toContain(JSON.stringify(rawData))
    expect(query.params).toContain(2)
    expect(query.params).toContain(JSON.stringify(snapshot))
  })

  it('rejects the same file as the other round latest record before inserting', async () => {
    const { ensureShortMeetingUploadSchema, saveShortMeetingUpload, DuplicateShortMeetingRoundFileError } = await import('./short-meeting-uploads')
    await ensureShortMeetingUploadSchema()
    mocks.schemaExecute.mockClear()
    mocks.schemaExecute.mockResolvedValueOnce([]).mockResolvedValueOnce([{ fileHash: createHash('sha256').update('example').digest('hex') }])
    await expect(saveShortMeetingUpload({ userId: 'workspace', actorId: 'actor', meetingDate: '2026-11-17', fileName: 'orders.xlsx', buffer: Buffer.from('example'), round: 2, rowCount: 1, items, rawData, snapshot })).rejects.toBeInstanceOf(DuplicateShortMeetingRoundFileError)
    expect(mocks.schemaExecute).toHaveBeenCalledTimes(2)
  })

  it('allows the same round file to be re-applied when the other round has a different latest file', async () => {
    const { ensureShortMeetingUploadSchema, saveShortMeetingUpload } = await import('./short-meeting-uploads')
    await ensureShortMeetingUploadSchema()
    mocks.schemaExecute.mockClear()
    const otherHash = createHash('sha256').update('other').digest('hex')
    for (let i = 0; i < 2; i++) {
      mocks.schemaExecute.mockResolvedValueOnce([]).mockResolvedValueOnce([{ fileHash: otherHash }]).mockResolvedValueOnce([])
      await saveShortMeetingUpload({ userId: 'workspace', actorId: 'actor', meetingDate: '2026-11-17', fileName: 'orders.xlsx', buffer: Buffer.from('example'), round: 1, rowCount: 1, items, rawData, snapshot })
    }
    const queries = mocks.schemaExecute.mock.calls.map(([statement]) => dialect.sqlToQuery(statement as SQL))
    expect(queries.filter((query) => query.sql.includes('INSERT INTO short_meeting_uploads'))).toHaveLength(2)
    expect(queries.filter((query) => query.sql.includes('SELECT file_hash AS')).every((query) => query.params[2] === 2)).toBe(true)
  })

  it('serializes simultaneous opposite-round uploads so the same file cannot be counted twice', async () => {
    const { ensureShortMeetingUploadSchema, saveShortMeetingUpload } = await import('./short-meeting-uploads')
    await ensureShortMeetingUploadSchema()
    const hashes = new Map<number, string>()
    let lock: Promise<void> = Promise.resolve()
    mocks.transaction.mockImplementation((callback) => {
      let release!: () => void
      const next = new Promise<void>((resolve) => { release = resolve })
      const preceding = lock
      lock = next
      return preceding.then(async () => {
        try {
          return await callback({ execute: async (statement: SQL) => {
            const query = dialect.sqlToQuery(statement)
            if (query.sql.includes('SELECT file_hash AS')) {
              const hash = hashes.get(Number(query.params[2]))
              return hash ? [{ fileHash: hash }] : []
            }
            if (query.sql.includes('INSERT INTO short_meeting_uploads')) hashes.set(Number(query.params[8]), String(query.params[4]))
            return []
          } })
        } finally { release() }
      })
    })
    const input = { userId: 'workspace', actorId: 'actor', meetingDate: '2026-11-17', fileName: 'orders.xlsx', buffer: Buffer.from('example'), rowCount: 1, items, rawData, snapshot }
    const results = await Promise.allSettled([saveShortMeetingUpload({ ...input, round: 1 }), saveShortMeetingUpload({ ...input, round: 2 })])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    expect(hashes.size).toBe(1)
  })

  it('retrieves the latest date-scoped snapshot including original rows or a legacy null', async () => {
    const latest = { fileName: 'new.xlsx', meetingDate: '2026-11-17', appliedAt: '2026-11-17T01:00:00Z', rowCount: 1, items, rawData }
    const legacy = { ...latest, fileName: 'old.xlsx', meetingDate: '2026-11-16', rawData: null }
    mocks.execute.mockResolvedValueOnce([latest]).mockResolvedValueOnce([legacy]).mockResolvedValueOnce([])
    const { getLatestShortMeetingUpload } = await import('./short-meeting-uploads')
    expect(await getLatestShortMeetingUpload('workspace', '2026-11-17', { round: 1, includeRaw: true })).toEqual(latest)
    expect(await getLatestShortMeetingUpload('workspace', '2026-11-16', { round: 2 })).toEqual(legacy)
    expect(await getLatestShortMeetingUpload('workspace', '2026-11-15')).toBeNull()
    const queries = mocks.execute.mock.calls.map(([statement]) => dialect.sqlToQuery(statement as SQL))
    for (const [index, date] of ['2026-11-17', '2026-11-16', '2026-11-15'].entries()) {
      expect(queries[index].sql).toMatch(/ORDER BY applied_at DESC, id DESC LIMIT 1/)
      expect(queries[index].sql).toContain(index === 0 ? 'items, snapshot, raw_data AS "rawData"' : 'items, snapshot, NULL::jsonb AS "rawData"')
      expect(queries[index].sql).toContain('(raw_data IS NOT NULL) AS "rawAvailable"')
      expect(queries[index].sql).toContain('round_no IS NOT DISTINCT FROM')
      expect(queries[index].params).toEqual(['workspace', date, [1, 2, null][index]])
    }
  })

  it('selects only the latest version of each explicit round, keeping legacy separate', async () => {
    const first = { roundNo: 1, fileName: 'morning.xlsx', snapshot }
    const second = { roundNo: 2, fileName: 'afternoon.xlsx', snapshot }
    const legacy = { roundNo: null, fileName: 'old.xlsx', snapshot: null }
    mocks.execute.mockResolvedValueOnce([first, second, legacy])
    const { getShortMeetingRoundUploads } = await import('./short-meeting-uploads')
    expect(await getShortMeetingRoundUploads('workspace', '2026-11-17')).toEqual({ first, second, legacy })
    const query = dialect.sqlToQuery(mocks.execute.mock.calls[0][0] as SQL)
    expect(query.sql).toContain('SELECT DISTINCT ON (round_no)')
    expect(query.sql).toContain('ORDER BY round_no, applied_at DESC, id DESC')
    expect(query.sql).toContain('NULL::jsonb AS "rawData"')
    expect(query.params).toEqual(['workspace', '2026-11-17'])
  })

  it('lists legacy history without loading order contents, scoped to workspace and date', async () => {
    const records = [{ id: '01234567-89ab-cdef-0123-456789abcdef', fileName: 'old.xlsx', appliedAt: '2026-11-17', rowCount: 2 }]
    mocks.execute.mockResolvedValueOnce(records)
    const { listLegacyShortMeetingUploads } = await import('./short-meeting-uploads')
    expect(await listLegacyShortMeetingUploads('workspace', '2026-11-17')).toEqual(records)
    const query = dialect.sqlToQuery(mocks.execute.mock.calls[0][0] as SQL)
    expect(query.sql).toContain('round_no IS NULL')
    expect(query.sql).toContain('ORDER BY applied_at DESC, id DESC')
    expect(query.sql).not.toContain('raw_data')
    expect(query.params).toEqual(['workspace', '2026-11-17'])
  })

  it('scopes explicit legacy upload selection and rejects invalid or cross-round IDs', async () => {
    const id = '01234567-89ab-cdef-0123-456789abcdef'
    const { getLatestShortMeetingUpload } = await import('./short-meeting-uploads')
    await getLatestShortMeetingUpload('workspace', '2026-11-17', { round: null, uploadId: id, includeRaw: true })
    const query = dialect.sqlToQuery(mocks.execute.mock.calls[0][0] as SQL)
    expect(query.sql).toContain('round_no IS NOT DISTINCT FROM')
    expect(query.sql).toContain('AND id = ')
    expect(query.params).toEqual(['workspace', '2026-11-17', null, id])
    await expect(getLatestShortMeetingUpload('workspace', '2026-11-17', { uploadId: 'not-a-uuid' })).rejects.toThrow()
    await expect(getLatestShortMeetingUpload('workspace', '2026-11-17', { round: 1, uploadId: id })).rejects.toThrow()
    expect(mocks.execute).toHaveBeenCalledTimes(1)
  })
})
