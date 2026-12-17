import { beforeEach, expect, it, vi } from 'vitest'
import type { drizzle } from 'drizzle-orm/postgres-js'
const captured = vi.hoisted(() => ({ sql: '' }))
vi.mock('@/lib/auth/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'user' } } }) } }) }))
vi.mock('@/lib/admin-accounts/queries', () => ({ getWorkspaceUserId: async () => 'owner' }))
vi.mock('@/lib/db', async () => {
  const { drizzle: createDrizzle } = await import('drizzle-orm/postgres-js')
  const { mappingCodes } = await import('@/lib/db/schema')
  return { db: { select: (fields: Parameters<ReturnType<typeof drizzle.mock>['select']>[0]) => {
    captured.sql = createDrizzle.mock().select(fields).from(mappingCodes).toSQL().sql
    return { from: () => ({ where: () => ({ orderBy: async () => [] }) }) }
  } } }
})
import { GET } from './route'

beforeEach(() => { captured.sql = '' })
it('qualifies correlated source, component and marketplace lookups', async () => {
  const response = await GET({ nextUrl: new URL('https://example.test/api/products/mapping-codes') } as never)
  expect(response.status).toBe(200)
  expect(captured.sql.match(/ms\.mapping_code_id = mapping_codes\.id/g)).toHaveLength(2)
  expect(captured.sql.match(/mcp\.mapping_code_id = mapping_codes\.id/g)).toHaveLength(2)
  expect(captured.sql).toContain('mcx.marketplace_id = ms.marketplace_id')
  expect(captured.sql).toContain('i.sku = mcp.sku')
})
