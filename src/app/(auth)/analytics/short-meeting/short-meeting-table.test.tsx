import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ShortMeetingRow } from '@/lib/analytics/short-meeting'
import { ShortMeetingTable } from './short-meeting-table'

const rows: ShortMeetingRow[] = [
  { sku: 'A-01', productName: '테이블', optionName: '검정', todayOutbound: 3, currentStock: 20, stockAfterOutbound: 17, averageDailyOutbound: 45, monthOutbound: 12, stockStatus: 'normal', outOfStock: '11/11 품절', chinaStock: 10, chinaShipmentDate: '11/10', chinaOrderDate: '11/01', chinaOrderStatus: '구매완료', location: 'A1' },
  { sku: 'B-02', productName: '조명', optionName: '흰색', todayOutbound: 2, currentStock: 2, stockAfterOutbound: 0, averageDailyOutbound: 30, monthOutbound: 8, stockStatus: 'out', outOfStock: null, chinaStock: 0, chinaShipmentDate: null, chinaOrderDate: null, chinaOrderStatus: null, location: '-' },
]

describe('ShortMeetingTable', () => {
  it('opens a fullscreen sortable table with a sticky header, shared filters and an accessible close control', async () => {
    render(<ShortMeetingTable rows={rows} sheetStatus="available" />)
    fireEvent.click(screen.getByRole('button', { name: '크게 보기' }))
    const dialog = await screen.findByRole('dialog', { name: /상품별 출고 현황 · 크게 보기/ })
    const table = within(dialog).getByRole('table')
    expect(table).toHaveClass('text-sm', '[&_tbody_td]:border-b')
    expect(table.parentElement).toHaveClass('overflow-auto')
    expect(table.querySelector('thead')).toHaveClass('sticky', 'top-0')
    const order = () => within(table).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent)
    fireEvent.click(within(dialog).getByRole('button', { name: '품목코드' }))
    expect(order()).toEqual(['A-01', 'B-02'])
    fireEvent.click(within(dialog).getByRole('button', { name: '품목코드' }))
    expect(order()).toEqual(['B-02', 'A-01'])
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '재고 위험만 보기' }))
    expect(order()).toEqual(['B-02'])
    fireEvent.click(within(dialog).getByRole('button', { name: '닫기' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('checkbox', { name: '재고 위험만 보기' })).toBeChecked()
  })

  it('closes the enlarged view using Escape', async () => {
    render(<ShortMeetingTable rows={rows} sheetStatus="available" />)
    const trigger = screen.getByRole('button', { name: '크게 보기' })
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog')
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('shows twelve columns without the location and spans the empty state correctly', () => {
    const { rerender } = render(<ShortMeetingTable rows={rows} sheetStatus="available" />)
    expect(screen.getAllByRole('columnheader')).toHaveLength(12)
    expect(screen.getByRole('columnheader', { name: '당일 출고수량' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: '로케이션' })).not.toBeInTheDocument()
    expect(screen.queryByText('A1')).not.toBeInTheDocument()
    rerender(<ShortMeetingTable rows={[]} sheetStatus="available" />)
    expect(within(screen.getByRole('table')).getByText('반영된 주문서에 표시할 상품이 없습니다.')).toHaveAttribute('colspan', '12')
  })

  it('shows source status and filters the meeting list by code and risk', () => {
    render(<ShortMeetingTable rows={rows} sheetStatus="available" />)
    const table = screen.getByRole('table')
    expect(within(table).getByText('11/11 품절')).toBeInTheDocument()
    const unlistedRow = within(table).getByText('B-02').closest('tr')!
    expect(within(unlistedRow).getAllByRole('cell')[7]).toBeEmptyDOMElement()
    expect(screen.queryByText('미등록')).not.toBeInTheDocument()
    expect(within(table).getByText('구매완료')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: '상품 검색' }), { target: { value: 'B-02' } })
    expect(screen.queryByText('테이블')).not.toBeInTheDocument()
    expect(within(table).getByText('조명')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: '상품 검색' }), { target: { value: '' } })
    fireEvent.click(screen.getByRole('checkbox', { name: '재고 위험만 보기' }))
    expect(screen.queryByText('테이블')).not.toBeInTheDocument()
    expect(within(table).getByText('조명')).toBeInTheDocument()
  })

  it('rounds displayed quantities to whole units, including negative values, without changing source values', () => {
    const data = [{ ...rows[0], todayOutbound: 2.49, currentStock: 13.5, stockAfterOutbound: -1.5, averageDailyOutbound: 45.5, monthOutbound: 12.4, stageQuantity: -0.2 }]
    render(<ShortMeetingTable rows={data} sheetStatus="available" />)
    const row = within(screen.getByRole('table')).getByText('A-01').closest('tr')!
    const cells = within(row).getAllByRole('cell')
    expect(cells[2]).toHaveTextContent(/^2$/)
    expect(cells[3]).toHaveTextContent(/^14$/)
    expect(cells[4]).toHaveTextContent(/^-2$/)
    expect(cells[5]).toHaveTextContent(/^46$/)
    expect(cells[6]).toHaveTextContent(/^12$/)
    expect(cells[8]).toHaveTextContent(/^0$/)
    expect(data[0].averageDailyOutbound).toBe(45.5)
  })

  it('uses a fixed-width table without a horizontal scroll wrapper', () => {
    render(<ShortMeetingTable rows={rows} sheetStatus="available" />)
    const table = screen.getByRole('table')
    expect(table).toHaveClass('w-full', 'table-fixed')
    expect(table).not.toHaveClass('min-w-[1800px]')
    expect(table.parentElement).not.toHaveClass('overflow-x-auto')
    expect(table.parentElement).toHaveClass('hidden', 'xl:block')
  })

  it('shows a compact card layout with the full data and working sort controls on narrower screens', () => {
    render(<ShortMeetingTable rows={rows} sheetStatus="available" />)
    const cardOrder = () => screen.getAllByRole('article').map((card) => card.textContent)
    expect(screen.getAllByRole('article')[0].parentElement).toHaveClass('xl:hidden')
    expect(within(screen.getAllByRole('article')[0]).getByText('당일 출고수량')).toBeInTheDocument()
    expect(screen.getByRole('option', { name: '당일 출고수량' })).toHaveValue('todayOutbound')
    expect(within(screen.getAllByRole('article')[0]).getByText('당일 출고수량').nextElementSibling).toHaveTextContent(/^3$/)
    expect(within(screen.getAllByRole('article')[0]).getByText('평균 출고수량 (월평균)')).toBeInTheDocument()
    expect(within(screen.getAllByRole('article')[0]).getByText('발주 상태')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('combobox', { name: '정렬 기준' }), { target: { value: 'todayOutbound' } })
    expect(cardOrder()[0]).toContain('B-02')
    fireEvent.click(screen.getByRole('button', { name: '정렬 방향' }))
    expect(cardOrder()[0]).toContain('A-01')
    fireEvent.click(screen.getByRole('checkbox', { name: '재고 위험만 보기' }))
    expect(screen.getAllByRole('article')).toHaveLength(1)
    expect(cardOrder()[0]).toContain('B-02')
  })

  it('does not treat a failed sheet connection as an absent product', () => {
    render(<ShortMeetingTable rows={rows} sheetStatus="unavailable" />)
    expect(within(screen.getByRole('table')).getAllByText('확인 불가')).toHaveLength(2)
    expect(screen.queryByText('미등록')).not.toBeInTheDocument()
  })

  it('sorts numeric values in both directions and places missing values last', () => {
    const moreRows: ShortMeetingRow[] = [
      { ...rows[0], sku: 'A-01', stageQuantity: 10 },
      { ...rows[1], sku: 'B-02', stageQuantity: 2 },
      { ...rows[0], sku: 'C-03', stageQuantity: null },
    ]
    render(<ShortMeetingTable rows={moreRows} sheetStatus="available" />)
    const order = () => within(screen.getByRole('table')).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent)
    const button = screen.getByRole('button', { name: '수량' })
    fireEvent.click(button)
    expect(order()).toEqual(['B-02', 'A-01', 'C-03'])
    expect(button.closest('th')).toHaveAttribute('aria-sort', 'ascending')
    fireEvent.click(button)
    expect(order()).toEqual(['A-01', 'B-02', 'C-03'])
    expect(button.closest('th')).toHaveAttribute('aria-sort', 'descending')
  })

  it('sorts by the latest date in a list and keeps filters working', () => {
    const moreRows: ShortMeetingRow[] = [
      { ...rows[0], sku: 'A-01', stockStatus: 'out', chinaShipmentDate: '2026-02-09, 2026-11-01' },
      { ...rows[1], sku: 'B-02', chinaShipmentDate: '2026-03-01' },
      { ...rows[0], sku: 'C-03', stockStatus: 'normal', chinaShipmentDate: null },
    ]
    render(<ShortMeetingTable rows={moreRows} sheetStatus="available" />)
    const order = () => within(screen.getByRole('table')).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent)
    fireEvent.click(screen.getByRole('button', { name: '중국출고날짜' }))
    expect(order()).toEqual(['B-02', 'A-01', 'C-03'])
    fireEvent.click(screen.getByRole('checkbox', { name: '재고 위험만 보기' }))
    expect(order()).toEqual(['B-02', 'A-01'])
    fireEvent.change(screen.getByRole('textbox', { name: '상품 검색' }), { target: { value: 'A-01' } })
    expect(order()).toEqual(['A-01'])
  })

  it('preserves the original priority order until a heading is selected and handles unavailable stock lists', () => {
    render(<ShortMeetingTable rows={[rows[1], rows[0]]} sheetStatus="unavailable" />)
    const order = () => within(screen.getByRole('table')).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent)
    expect(order()).toEqual(['B-02', 'A-01'])
    fireEvent.click(screen.getByRole('button', { name: '품절리스트' }))
    expect(order()).toEqual(['B-02', 'A-01'])
    fireEvent.click(screen.getByRole('button', { name: '품목코드' }))
    expect(order()).toEqual(['A-01', 'B-02'])
  })
})
