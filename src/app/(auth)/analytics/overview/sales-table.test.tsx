import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SalesTable } from './sales-table'
import type { MarketplaceSalesRow } from '@/lib/analytics/sales-dashboard'

const row: MarketplaceSalesRow = { marketplaceId: 'shop', marketplaceName: '쇼핑몰', sales: 120, marketplaceFee: 0, productCost: 0, paidShippingFee: 0, actualShippingFee: 0, shippingMargin: 0, boxCost: 0, finalProfit: 120, profitRate: 100, hasProfitData: true }

describe('SalesTable', () => {
  it('shows previous-month comparison at the end and opens the fullscreen table', async () => {
    render(<SalesTable rows={[row]} totals={row} previousRows={[{ ...row, sales: 100 }]} completeMonth />)
    const headers = within(screen.getByRole('table')).getAllByRole('columnheader').map((header) => header.textContent)
    expect(headers.slice(-3)).toEqual(['전달 매출', '전달 동기간 매출', '전달 동기간 대비'])
    expect(within(screen.getByRole('table')).getAllByText('+20.0%')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: '크게 보기' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('table')).toBeInTheDocument()
  })

  it('does not invent same-period values for an incomplete month', () => {
    render(<SalesTable rows={[row]} totals={row} previousRows={[{ ...row, sales: 100 }]} completeMonth={false} />)
    const cells = within(within(screen.getByRole('table')).getAllByRole('row')[1]).getAllByRole('cell')
    expect(cells.slice(-3).map((cell) => cell.textContent)).toEqual(['100', '-', '-'])
  })

  it('shows actual same-period values for an incomplete month when available', () => {
    render(<SalesTable rows={[row]} totals={row} previousRows={[{ ...row, sales: 100 }]} previousSamePeriod={{ shop: 60 }} completeMonth={false} />)
    const cells = within(within(screen.getByRole('table')).getAllByRole('row')[1]).getAllByRole('cell')
    expect(cells.slice(-3).map((cell) => cell.textContent)).toEqual(['100', '60', '+100.0%'])
  })

  it('does not show zero for unavailable costs', () => {
    render(<SalesTable rows={[row]} totals={row} previousRows={[]} completeMonth={false} costsUnavailable />)
    const cells = within(within(screen.getByRole('table')).getAllByRole('row')[1]).getAllByRole('cell')
    expect([cells[3].textContent, cells[5].textContent, cells[6].textContent]).toEqual(['-', '-', '-'])
  })

  it('shows a matched estimated fee but never a partial total as complete', () => {
    const other = { ...row, marketplaceId: 'unknown', marketplaceName: '미설정' }
    render(<SalesTable rows={[row, other]} totals={row} previousRows={[]} completeMonth={false} costsUnavailable fees={{ shop: 12 }} />)
    const tableRows = within(screen.getByRole('table')).getAllByRole('row')
    expect(within(tableRows[1]).getAllByRole('cell')[3]).toHaveTextContent('12')
    expect(within(tableRows[2]).getAllByRole('cell')[3]).toHaveTextContent('확인 필요')
    expect(within(tableRows[3]).getAllByRole('cell')[3]).toHaveTextContent('확인 필요')
  })
})
