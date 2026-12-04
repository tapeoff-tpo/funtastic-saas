import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/pglite'
import { PGlite } from '@electric-sql/pglite'
import type { SQL } from 'drizzle-orm'

const mocks = vi.hoisted(() => ({ execute: vi.fn() }))
vi.mock('@/lib/db', () => ({ db: { execute: mocks.execute } }))

import { getShortMeetingChinaInventory } from './short-meeting-china-inventory'

describe('short-meeting China inventory read', () => {
  beforeEach(() => mocks.execute.mockReset())

  it('reads active inventory for the workspace without running outbound schema migrations', async () => {
    const rows = [{ sku: 'A', availableQuantity: 5 }, { sku: 'A', availableQuantity: 8 }]
    mocks.execute.mockResolvedValueOnce(rows)

    await expect(getShortMeetingChinaInventory('workspace-id')).resolves.toEqual(rows)
    expect(mocks.execute).toHaveBeenCalledOnce()
    const query = new PgDialect().sqlToQuery(mocks.execute.mock.calls[0][0] as SQL)
    expect(query.sql).toMatch(/SELECT\s+sku,\s+available_quantity AS "availableQuantity"/i)
    expect(query.sql).toMatch(/FROM\s+saas_china_inventory\s+WHERE\s+user_id\s*=\s*\$1::uuid\s+AND\s+archived_at\s+IS\s+NULL/i)
    expect(query.sql).not.toMatch(/\b(UPDATE|INSERT|DELETE|CREATE|ALTER|DROP)\b/i)
    expect(query.params).toEqual(['workspace-id'])
  })

  it('propagates missing-table errors instead of reporting zero stock or modifying the schema', async () => {
    const error = new Error('relation does not exist')
    mocks.execute.mockRejectedValueOnce(error)
    await expect(getShortMeetingChinaInventory('workspace-id')).rejects.toBe(error)
    expect(mocks.execute).toHaveBeenCalledOnce()
  })

  it('returns only active rows in the selected workspace inside a read-only transaction', async () => {
    const client = new PGlite()
    const workspace = '11111111-1111-4111-8111-111111111111'
    try {
      await client.exec(`
        CREATE TABLE saas_china_inventory (user_id uuid NOT NULL, sku text NOT NULL, available_quantity integer NOT NULL, archived_at timestamptz);
        INSERT INTO saas_china_inventory VALUES
          ('11111111-1111-4111-8111-111111111111', 'A', 5, NULL),
          ('11111111-1111-4111-8111-111111111111', 'A', 8, NULL),
          ('11111111-1111-4111-8111-111111111111', 'A', 100, '2026-01-01T00:00:00Z'),
          ('22222222-2222-4222-8222-222222222222', 'A', 200, NULL);
      `)
      const database = drizzle(client)
      mocks.execute.mockImplementationOnce(async (query: SQL) => {
        await client.exec('BEGIN READ ONLY')
        try { return await database.execute(query) } finally { await client.exec('ROLLBACK') }
      })
      const rows = await getShortMeetingChinaInventory(workspace)
      expect(rows.map((row) => row.availableQuantity).sort((a, b) => a - b)).toEqual([5, 8])
      expect(mocks.execute).toHaveBeenCalledOnce()
      const remaining = await client.query('SELECT COUNT(*)::int AS count, SUM(available_quantity)::int AS total FROM saas_china_inventory')
      expect(remaining.rows[0]).toEqual({ count: 4, total: 313 })
    } finally {
      await client.close()
    }
  })
})
