import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({ db: {} }))
import { resolveDashboardFeeRates } from './dashboard-fees'

describe('resolveDashboardFeeRates', () => {
  it('uses the common fee only when there are no connected accounts', () => {
    const rates = resolveDashboardFeeRates([
      { marketplaceId: 'shop', metadata: { salesFeePercent: 5 } },
      { marketplaceId: 'shop', metadata: { salesFeePercent: '5' } },
      { marketplaceId: 'missing', metadata: {} },
    ], [
      { marketplaceId: 'shop', salesFeePercent: '9' },
      { marketplaceId: 'missing', salesFeePercent: '10' },
      { marketplaceId: 'common', salesFeePercent: '0' },
    ])
    expect([...rates]).toEqual([['shop', 5], ['common', 0]])
  })

  it('does not guess when account rates differ or are missing', () => {
    const rates = resolveDashboardFeeRates([
      { marketplaceId: 'different', metadata: { salesFeePercent: 5 } },
      { marketplaceId: 'different', metadata: { salesFeePercent: 10 } },
      { marketplaceId: 'incomplete', metadata: { salesFeePercent: 5 } },
      { marketplaceId: 'incomplete', metadata: null },
    ], [])
    expect(rates.size).toBe(0)
  })
})
