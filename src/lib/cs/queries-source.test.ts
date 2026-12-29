import { describe, expect, it, vi } from 'vitest'
import { getTableName } from 'drizzle-orm'

const state = vi.hoisted(() => ({ tables: [] as string[] }))
vi.mock('@/lib/db', () => ({ db: { select: () => {
  const chain = {
    from(table: Parameters<typeof getTableName>[0]) { state.tables.push(getTableName(table)); return chain },
    leftJoin() { return chain }, where() { return chain }, orderBy() { return chain },
    limit() { return Promise.resolve([]) },
  }
  return chain
} } }))
import { getCsTickets } from './queries'

describe('getCsTickets source', () => {
  it.each([
    ['inquiry', ['inquiries']],
    ['claim', ['claims']],
    ['all', ['claims', 'inquiries']],
  ] as const)('queries only relevant sources for %s', async (source, expected) => {
    state.tables = []
    await getCsTickets('workspace', { source })
    expect(state.tables).toEqual(expected)
  })
})
