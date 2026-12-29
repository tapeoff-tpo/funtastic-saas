import { describe, expect, it, vi } from 'vitest'
import { getTableName, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'

const state = vi.hoisted(() => ({ tables: [] as string[], update: vi.fn(), execute: vi.fn(async (query: SQL) => { void query; return [] }) }))
vi.mock('@/lib/db', () => ({ db: {
  update: state.update,
  execute: state.execute,
  select: () => {
    const chain = {
      from(table: Parameters<typeof getTableName>[0]) { state.tables.push(getTableName(table)); return chain },
      where() { return chain }, orderBy() { return chain }, limit() { return chain }, offset() { return chain },
      then(resolve: (rows: never[]) => unknown) { return Promise.resolve([]).then(resolve) },
    }
    return chain
  },
} }))
import { getOrders } from './queries'
import { listMarketplaceBusinessSettings } from '@/lib/marketplace/business-settings'

describe('order read paths', () => {
  it('reads without an UPDATE and reuses supplied connection names', async () => {
    state.tables = []
    state.update.mockClear()
    const result = await getOrders({ userId: 'workspace', archive: 'all' }, Promise.resolve([]))
    expect(result.orders).toEqual([])
    expect(state.update).not.toHaveBeenCalled()
    expect(state.tables).not.toContain('marketplace_connections')
  })
  it('loads settings with a SELECT only and no runtime DDL', async () => {
    state.execute.mockClear()
    await listMarketplaceBusinessSettings('workspace')
    expect(state.execute).toHaveBeenCalledTimes(1)
    const sql = state.execute.mock.calls[0]?.[0]
    expect(new PgDialect().sqlToQuery(sql).sql.trim().toUpperCase()).toMatch(/^SELECT\b/)
  })
})
