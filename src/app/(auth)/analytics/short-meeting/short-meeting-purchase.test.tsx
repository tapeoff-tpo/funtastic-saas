import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ShortMeetingPurchase, type ShortMeetingPurchaseRow } from './short-meeting-purchase'

const rows: ShortMeetingPurchaseRow[] = [
  { sku: 'A', productName: '사과', optionName: '소', outgoing: 4, domestic: 8, china: 2, pipeline: 3, target: 20, recommended: 10, reason: '재고 보충 추천', relatedOption: false },
  { sku: 'B', productName: '바나나', optionName: null, outgoing: 2, domestic: null, china: null, pipeline: null, target: null, recommended: null, reason: '국내 재고 확인 필요', relatedOption: false },
  { sku: 'C', productName: '포도', optionName: '대', outgoing: 1, domestic: 5, china: 0, pipeline: 0, target: 8, recommended: 3, reason: '동일 상품 옵션과 함께 발주', relatedOption: true },
]

describe('ShortMeetingPurchase', () => {
  it('sorts both ways, keeps unknown recommendations last, and searches products', () => {
    render(<ShortMeetingPurchase rows={rows} meetingDate="2026-11-30" />)
    const table = screen.getByRole('table')
    const order = () => within(table).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent)
    const header = within(table).getByRole('button', { name: '추천 발주수량' })
    fireEvent.click(header)
    expect(order()).toEqual(['C', 'A', 'B'])
    fireEvent.click(header)
    expect(order()).toEqual(['A', 'C', 'B'])
    expect(within(within(table).getByText('B').closest('tr')!).getAllByText('확인 필요').length).toBeGreaterThan(0)
    fireEvent.change(screen.getByRole('textbox', { name: '상품 검색' }), { target: { value: '포도' } })
    expect(order()).toEqual(['C'])
  })

  it('sorts in the expanded view and fixes the heading row', async () => {
    render(<ShortMeetingPurchase rows={rows} meetingDate="2026-11-30" />)
    fireEvent.click(screen.getByRole('button', { name: '크게 보기' }))
    const dialog = await screen.findByRole('dialog')
    const table = within(dialog).getByRole('table')
    expect(table.querySelector('thead')).toHaveClass('sticky', 'top-0')
    const header = within(table).getByRole('button', { name: '당일 출고수량' })
    const order = () => within(table).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent)
    fireEvent.click(header)
    expect(order()).toEqual(['C', 'B', 'A'])
    fireEvent.click(header)
    expect(order()).toEqual(['A', 'B', 'C'])
  })
})
