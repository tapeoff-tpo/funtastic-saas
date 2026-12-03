import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  countWhere: vi.fn(),
  rowsWhere: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  offset: vi.fn(),
}))
vi.mock('@/lib/db', () => ({ db: { select: mocks.select } }))

import { listQuoteClientGroups, listQuoteClientsForExport, listQuoteClientsPage } from '@/lib/quotes/store'

describe('client directory database pagination', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.select.mockReset()
    mocks.countWhere.mockResolvedValue([{ total: 17862 }])
    mocks.offset.mockResolvedValue([])
    mocks.limit.mockReturnValue({ offset: mocks.offset })
    mocks.orderBy.mockReturnValue({ limit: mocks.limit })
    mocks.rowsWhere.mockReturnValue({ orderBy: mocks.orderBy })
    mocks.select
      .mockImplementationOnce(() => ({ from: () => ({ where: mocks.countWhere }) }))
      .mockImplementationOnce(() => ({ from: () => ({ where: mocks.rowsWhere }) }))
  })

  it('limits the database result to the requested page rather than loading all clients', async () => {
    const result = await listQuoteClientsPage('workspace-owner', { page: 2, pageSize: 50 })
    expect(mocks.limit).toHaveBeenCalledWith(50)
    expect(mocks.offset).toHaveBeenCalledWith(50)
    expect(result).toEqual({ clients: [], total: 17862, page: 2, pageSize: 50, totalPages: 358 })
    const ordering = mocks.orderBy.mock.calls[0].map((part) => new PgDialect().sqlToQuery(part).sql)
    expect(ordering).toEqual(['"quote_clients"."client_name" asc', '"quote_clients"."id" asc'])
  })

  it('uses the same workspace-scoped literal search for the count and page query', async () => {
    await listQuoteClientsPage('shared-owner', { search: '100%_\\' })
    const countFilter = mocks.countWhere.mock.calls[0][0]
    expect(mocks.rowsWhere).toHaveBeenCalledWith(countFilter)
    const compiled = new PgDialect().sqlToQuery(countFilter)
    expect(compiled.params).toEqual(['shared-owner', '%100\\%\\_\\\\%'])
    expect(compiled.sql).toContain('"quote_clients"."user_id" = $1')
    for (const field of ['client_name', 'representative_name', 'contact_name', 'contact_phone', 'business_registration_number', 'tax_invoice_email', 'address', 'memo', 'client_group', 'funtastic_id']) {
      expect(compiled.sql).toContain(`"quote_clients"."${field}"`)
    }
  })

  it('clamps requests beyond the final page after a deletion or changed search', async () => {
    mocks.countWhere.mockResolvedValue([{ total: 31 }])
    const result = await listQuoteClientsPage('workspace-owner', { page: 99, pageSize: 30 })
    expect(result.page).toBe(2)
    expect(mocks.offset).toHaveBeenCalledWith(30)
  })

  it('returns an empty first page without fetching an unbounded list when nothing matches', async () => {
    mocks.countWhere.mockResolvedValue([{ total: 0 }])
    const result = await listQuoteClientsPage('workspace-owner', { page: 99, search: '없는 거래처' })
    expect(result).toEqual({ clients: [], total: 0, page: 1, pageSize: 30, totalPages: 1 })
    expect(mocks.select).toHaveBeenCalledTimes(1)
    expect(mocks.limit).not.toHaveBeenCalled()
  })

  it('combines the shared workspace, literal search, and exact group for both count and page', async () => {
    await listQuoteClientsPage('shared-owner', { search: '100%', group: ' 펀타스틱 회원 ' })
    const filter = mocks.countWhere.mock.calls[0][0]
    expect(mocks.rowsWhere).toHaveBeenCalledWith(filter)
    const query = new PgDialect().sqlToQuery(filter)
    expect(query.params).toEqual(['shared-owner', '%100\\%%', ' 펀타스틱 회원 '])
    expect(query.sql).toContain('"quote_clients"."client_group" = $3')
  })

  it('filters ungrouped clients by the exact empty source group rather than dropping the condition', async () => {
    await listQuoteClientsPage('shared-owner', { group: '' })
    const query = new PgDialect().sqlToQuery(mocks.countWhere.mock.calls[0][0])
    expect(query.params).toEqual(['shared-owner', ''])
    expect(query.sql).toContain('"quote_clients"."client_group" = $2')
  })

  it('exports every matching row using the same filters without applying page limits', async () => {
    const exportWhere = vi.fn().mockReturnValue({ orderBy: vi.fn().mockResolvedValue([]) })
    mocks.select.mockReset().mockImplementation(() => ({ from: () => ({ where: exportWhere }) }))
    await listQuoteClientsForExport('shared-owner', { search: 'funtastic001', group: '펀타스틱 회원', page: 9, pageSize: 30 })
    const query = new PgDialect().sqlToQuery(exportWhere.mock.calls[0][0])
    expect(query.params).toEqual(['shared-owner', '%funtastic001%', '펀타스틱 회원'])
    expect(mocks.select).toHaveBeenCalledTimes(1)
    expect(mocks.limit).not.toHaveBeenCalled()
    expect(mocks.offset).not.toHaveBeenCalled()
  })

  it('returns exact group values and counts scoped to the shared workspace', async () => {
    const orderBy = vi.fn().mockResolvedValue([{ value: '', count: '128' }, { value: ' 그룹 ', count: '3' }])
    const groupBy = vi.fn().mockReturnValue({ orderBy })
    const where = vi.fn().mockReturnValue({ groupBy })
    mocks.select.mockReset().mockImplementation(() => ({ from: () => ({ where }) }))
    expect(await listQuoteClientGroups('shared-owner')).toEqual([{ value: '', count: 128 }, { value: ' 그룹 ', count: 3 }])
    const query = new PgDialect().sqlToQuery(where.mock.calls[0][0])
    expect(query.params).toEqual(['shared-owner'])
    expect(query.sql).toContain('"quote_clients"."user_id" = $1')
    expect(groupBy).toHaveBeenCalledTimes(1)
    expect(new PgDialect().sqlToQuery(orderBy.mock.calls[0][0]).sql).toBe('"quote_clients"."client_group" asc')
  })
})
