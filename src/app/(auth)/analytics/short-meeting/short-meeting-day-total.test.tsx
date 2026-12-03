import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ShortMeetingRow } from '@/lib/analytics/short-meeting'
import { ShortMeetingDayTotal } from './short-meeting-day-total'

const rows: ShortMeetingRow[] = [
  { sku: 'SKU-A', productName: '사과', optionName: '단품', todayOutbound: 12, currentStock: 20, stockAfterOutbound: 8, averageDailyOutbound: 30, monthOutbound: 100, stockStatus: 'normal', outOfStock: null, chinaStock: 4, chinaShipmentDate: '2026-11-25', chinaOrderStatus: '구매완료', chinaOrderDate: '2026-11-20', location: '-' },
  { sku: 'SKU-B', productName: '바나나', optionName: '대형', todayOutbound: 5, currentStock: 4, stockAfterOutbound: -1, averageDailyOutbound: 20, monthOutbound: 40, stockStatus: 'out', outOfStock: '품절', chinaStock: 0, chinaShipmentDate: null, chinaOrderStatus: null, chinaOrderDate: null, location: '-' },
]
const data = { rows, quantities: { 'SKU-A': { firstQuantity: 10, secondQuantity: 2 }, 'SKU-B': { firstQuantity: 2, secondQuantity: 3 } }, firstAvailable: true, secondAvailable: true, sheetStatus: 'available' as const, calculatedAt: '2026-11-30T03:00:00Z' }

describe('ShortMeetingDayTotal', () => {
  it('shows round quantities and all inventory and purchasing fields with existing sorting and risk filtering', () => {
    render(<ShortMeetingDayTotal data={data} meetingDate="2026-11-29" isToday={false} />)
    expect(screen.getByText(/과거 시점의 실제 재고가 아닌/)).toBeInTheDocument()
    const table = screen.getByRole('table')
    expect(within(table).getAllByRole('columnheader')).toHaveLength(14)
    const first = within(table).getByText('SKU-A').closest('tr')!
    expect(within(first).getAllByRole('cell').slice(2, 7).map((cell) => cell.textContent)).toEqual(['10', '2', '12', '20', '8'])
    expect(within(first).getByText('구매완료')).toBeInTheDocument()
    const order = () => within(table).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent)
    fireEvent.click(within(table).getByRole('button', { name: '당일 출고수량' }))
    expect(order()).toEqual(['SKU-B', 'SKU-A'])
    fireEvent.click(screen.getByRole('checkbox', { name: /재고 위험만 보기/ }))
    expect(order()).toEqual(['SKU-B'])
  })

  it('does not treat a missing round as zero or display a misleading projected shortage', () => {
    render(<ShortMeetingDayTotal data={{ ...data, rows: [rows[0]], secondAvailable: false, quantities: { 'SKU-A': { firstQuantity: 10, secondQuantity: null } } }} meetingDate="2026-11-30" isToday />)
    expect(screen.getByRole('status')).toHaveTextContent('2차 주문서가 미반영')
    const cells = within(within(screen.getByRole('table')).getAllByRole('row')[1]).getAllByRole('cell')
    expect(cells.slice(2, 7).map((cell) => cell.textContent)).toEqual(['10', '확인 필요', '확인 필요', '20', '확인 필요'])
    expect(screen.getByRole('checkbox', { name: /재고 위험만 보기/ })).toBeDisabled()
  })

  it('includes products with unknown stock in the risk filter and never displays that stock as zero', () => {
    const unknown = { ...rows[0], inventoryKnown: false }
    render(<ShortMeetingDayTotal data={{ ...data, rows: [unknown, rows[1]] }} meetingDate="2026-11-30" isToday />)
    const table = screen.getByRole('table')
    const cells = within(within(table).getByText('SKU-A').closest('tr')!).getAllByRole('cell')
    expect(cells[5]).toHaveTextContent('확인 필요')
    expect(cells[6]).toHaveTextContent('확인 필요')
    const order = () => within(table).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent)
    const stockHeader = within(table).getByRole('button', { name: '국내 현재고' })
    fireEvent.click(stockHeader)
    expect(order()).toEqual(['SKU-B', 'SKU-A'])
    fireEvent.click(stockHeader)
    expect(order()).toEqual(['SKU-B', 'SKU-A'])
    fireEvent.click(screen.getByRole('checkbox', { name: /재고 위험만 보기/ }))
    expect(within(table).getByText('SKU-A')).toBeInTheDocument()
    expect(within(table).getByText('SKU-B')).toBeInTheDocument()
  })

  it('includes new demand without an average in the risk filter and marks the expected stock for review', () => {
    const noAverage = { ...rows[0], averageDailyOutbound: 0, inventoryKnown: true }
    render(<ShortMeetingDayTotal data={{ ...data, rows: [noAverage, rows[1]] }} meetingDate="2026-11-30" isToday />)
    const table = screen.getByRole('table')
    expect(within(within(table).getByText('SKU-A').closest('tr')!).getByText('평균 확인 필요')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox', { name: /재고 위험만 보기/ }))
    expect(within(table).getByText('SKU-A')).toBeInTheDocument()
    expect(within(table).getByText('SKU-B')).toBeInTheDocument()
  })

  it('includes sold-out list products in risk filtering only when the list was loaded', () => {
    const listed = { ...rows[0], outOfStock: '일시품절' }
    const { rerender } = render(<ShortMeetingDayTotal data={{ ...data, rows: [listed, rows[1]] }} meetingDate="2026-11-30" isToday />)
    fireEvent.click(screen.getByRole('checkbox', { name: /재고 위험만 보기/ }))
    const table = screen.getByRole('table')
    expect(within(table).getByText('SKU-A')).toBeInTheDocument()
    rerender(<ShortMeetingDayTotal data={{ ...data, rows: [listed, rows[1]], sheetStatus: 'unavailable' }} meetingDate="2026-11-30" isToday />)
    expect(within(screen.getByRole('table')).queryByText('SKU-A')).not.toBeInTheDocument()
    expect(within(screen.getByRole('table')).getByText('SKU-B')).toBeInTheDocument()
  })

  it('keeps round quantities, sorting and the fixed header in the expanded view', async () => {
    render(<ShortMeetingDayTotal data={data} meetingDate="2026-11-30" isToday />)
    fireEvent.click(screen.getByRole('button', { name: '크게 보기' }))
    const dialog = await screen.findByRole('dialog')
    const table = within(dialog).getByRole('table')
    expect(table.querySelector('thead')).toHaveClass('sticky', 'top-0')
    expect(within(table).getAllByRole('columnheader')).toHaveLength(14)
    fireEvent.click(within(table).getByRole('button', { name: '2차' }))
    const order = () => within(table).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent)
    expect(order()).toEqual(['SKU-A', 'SKU-B'])
    fireEvent.click(within(table).getByRole('button', { name: '2차' }))
    expect(order()).toEqual(['SKU-B', 'SKU-A'])
  })

  it('keeps the risk filter disabled inside the expanded view while a round is missing', async () => {
    render(<ShortMeetingDayTotal data={{ ...data, secondAvailable: false }} meetingDate="2026-11-30" isToday />)
    fireEvent.click(screen.getByRole('button', { name: '크게 보기' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('checkbox', { name: /재고 위험만 보기/ })).toBeDisabled()
    expect(within(dialog).getAllByText('확인 필요').length).toBeGreaterThan(0)
  })
})
