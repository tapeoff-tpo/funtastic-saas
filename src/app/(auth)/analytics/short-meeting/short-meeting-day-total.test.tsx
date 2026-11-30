import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ShortMeetingDayTotal } from './short-meeting-day-total'

const rows = [
  { sku: 'SKU-A', productName: '사과', optionName: '단품', firstQuantity: 10, secondQuantity: 2, totalQuantity: 12 },
  { sku: 'SKU-B', productName: '바나나', optionName: '대형', firstQuantity: 2, secondQuantity: 3, totalQuantity: 5 },
]

describe('ShortMeetingDayTotal', () => {
  it('shows distinct round quantities and sortable numeric daily totals', () => {
    render(<ShortMeetingDayTotal data={{ rows, firstAvailable: true, secondAvailable: true }} />)
    const table = screen.getByRole('table')
    const order = () => within(table).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent)
    const first = within(table).getAllByRole('row')[1]
    expect(within(first).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['SKU-A', '사과단품', '10', '2', '12'])
    fireEvent.click(screen.getByRole('button', { name: '당일 합계' }))
    expect(order()).toEqual(['SKU-B', 'SKU-A'])
    fireEvent.click(screen.getByRole('button', { name: '당일 합계' }))
    expect(order()).toEqual(['SKU-A', 'SKU-B'])
    fireEvent.change(screen.getByRole('textbox', { name: '당일 합계 검색' }), { target: { value: '대형' } })
    expect(order()).toEqual(['SKU-B'])
  })

  it('does not present a partial result as a complete daily total', () => {
    render(<ShortMeetingDayTotal data={{ rows: [rows[0]], firstAvailable: true, secondAvailable: false }} />)
    expect(screen.getByRole('status')).toHaveTextContent('2차 주문서가 미반영되어 당일 합계가 미완성')
    const cells = within(within(screen.getByRole('table')).getAllByRole('row')[1]).getAllByRole('cell')
    expect(cells[2]).toHaveTextContent('10')
    expect(cells[3]).toHaveTextContent('-')
    expect(cells[4]).toHaveTextContent('-')
  })
})
