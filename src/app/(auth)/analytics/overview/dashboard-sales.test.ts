import { describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'

const mock = vi.hoisted(() => ({ execute: vi.fn() }))
vi.mock('@/lib/db', () => ({ db: { execute: mock.execute } }))
import { loadDashboardSales } from './dashboard-sales'

describe('loadDashboardSales', () => {
  it('uses a single bounded sales query without the expensive shipping-cost join', async () => {
    mock.execute.mockResolvedValue([{ month: '2026-11', marketplaceId: 'shop', marketplaceName: '쇼핑몰', sales: 100, paidShippingFee: 5 }])
    const rows = await loadDashboardSales('owner', '2026-10-01', '2026-12-01', 15)
    const query = new PgDialect().sqlToQuery(mock.execute.mock.calls[0][0])
    expect(rows[0].sales).toBe(100)
    expect(query.sql).toContain('outbound_reflection_lines')
    expect(query.sql).toContain('channel_sales_lines')
    expect(query.sql).not.toContain('actual_shipping_costs')
    expect(query.params).toContain('2026-10-01')
    expect(query.params).toContain('2026-12-01')
    expect(query.params).toContain(15)
    expect(query.sql).toContain('FILTER (WHERE EXTRACT(DAY FROM l.shipment_date)')
  })
})
