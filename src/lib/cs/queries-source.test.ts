import { describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'

const state = vi.hoisted(() => ({ queries: [] as unknown[] }))
vi.mock('@/lib/db', () => ({ db: { execute: (query: unknown) => {
  state.queries.push(query)
  return Promise.resolve({ rows: [] })
} } }))
import { getCsTickets } from './queries'

describe('getCsTickets source', () => {
  it.each([
    ['inquiry', true, false],
    ['claim', false, true],
    ['all', true, true],
  ] as const)('queries only relevant sources for %s', async (source, hasInquiries, hasClaims) => {
    state.queries = []
    await getCsTickets('workspace', { source })
    const dialect = new PgDialect()
    for (const query of state.queries) {
      const statement = dialect.sqlToQuery(query as Parameters<typeof dialect.sqlToQuery>[0]).sql
      expect(statement.includes('FROM "inquiries"')).toBe(hasInquiries)
      expect(statement.includes('FROM "claims"')).toBe(hasClaims)
    }
    expect(state.queries).toHaveLength(4)
  })
})
