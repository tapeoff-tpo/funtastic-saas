import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SalesComparison } from './sales-comparison'

describe('SalesComparison', () => {
  it('shows two months with shipping included and caps the comparison day at month end', () => {
    render(<SalesComparison months={['2026-02', '2026-01']} throughDay={30} rows={[
      { month: '2026-02', marketplaceId: 'a', marketplaceName: 'A', sales: 10000, paidShippingFee: 2500, samePeriodSales: 9000, samePeriodShippingFee: 2000 },
      { month: '2026-01', marketplaceId: 'a', marketplaceName: 'A', sales: 20000, paidShippingFee: 3000, samePeriodSales: 17000, samePeriodShippingFee: 2500 },
    ]} />)
    const comparison = screen.getByRole('region', { name: '이전 매출 비교' })
    expect(within(comparison).getByText('지난달 · 2026-02')).toBeInTheDocument()
    expect(within(comparison).getByText('12,500원')).toBeInTheDocument()
    expect(within(comparison).getByText('동기간 매출 (1~28일)')).toBeInTheDocument()
    expect(within(comparison).getByText('11,000원')).toBeInTheDocument()
    expect(within(comparison).getByText('지지난달 · 2026-01')).toBeInTheDocument()
    expect(within(comparison).getByText('19,500원')).toBeInTheDocument()
  })
  it('does not report missing data as zero', () => {
    render(<SalesComparison months={['2026-02', '2026-01']} throughDay={15} rows={[]} />)
    expect(within(screen.getByRole('region', { name: '이전 매출 비교' })).getAllByText('-')).toHaveLength(4)
  })
})
