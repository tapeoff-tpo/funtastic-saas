import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ShortMeetingPurchase, type ShortMeetingPurchaseRow } from './short-meeting-purchase'

const mocks = vi.hoisted(() => ({ download: vi.fn() }))
vi.mock('./short-meeting-purchase-export', () => ({ downloadShortMeetingPurchaseWorkbook: mocks.download }))

const rows: ShortMeetingPurchaseRow[] = [
  { sku: 'A', productName: '제품 가', optionName: null, outgoing: 4, domestic: 8, china: 2, pipeline: 3, target: 20, recommended: 10, reason: '추천', relatedOption: false },
  { sku: 'B', productName: '제품 나', optionName: null, outgoing: 2, domestic: 8, china: 2, pipeline: 3, target: 20, recommended: 20, reason: '추천', relatedOption: false },
  { sku: 'C', productName: '다른 상품', optionName: null, outgoing: 1, domestic: 8, china: 2, pipeline: 3, target: 20, recommended: 30, reason: '추천', relatedOption: false },
]

describe('short meeting purchase download', () => {
  it('exports the currently searched and sorted products with the selected date', async () => {
    mocks.download.mockClear()
    render(<ShortMeetingPurchase rows={rows} meetingDate="2026-11-30" />)
    fireEvent.change(screen.getByRole('textbox', { name: '상품 검색' }), { target: { value: '제품' } })
    const table = screen.getByRole('table')
    const sort = within(table).getByRole('button', { name: '추천 발주수량' })
    fireEvent.click(sort)
    fireEvent.click(sort)
    fireEvent.click(screen.getByRole('button', { name: '엑셀 다운로드' }))
    await waitFor(() => expect(mocks.download).toHaveBeenCalledOnce())
    expect(mocks.download).toHaveBeenCalledWith([rows[1], rows[0]], '2026-11-30')
  })

  it('allows downloading from the enlarged view', async () => {
    mocks.download.mockClear()
    render(<ShortMeetingPurchase rows={rows} meetingDate="2026-11-30" />)
    fireEvent.click(screen.getByRole('button', { name: '크게 보기' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '엑셀 다운로드' }))
    await waitFor(() => expect(mocks.download).toHaveBeenCalledWith(rows, '2026-11-30'))
  })

  it('keeps the first-round-only warning visible in the enlarged view and marks its Excel download', async () => {
    mocks.download.mockClear()
    render(<ShortMeetingPurchase rows={rows} meetingDate="2026-11-30" firstRoundOnly />)
    fireEvent.click(screen.getByRole('button', { name: '크게 보기' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/2차 주문서가 반영되지 않아 1차 출고분만 반영한 예상값/)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '엑셀 다운로드' }))
    await waitFor(() => expect(mocks.download).toHaveBeenCalledWith(rows, '2026-11-30', true))
  })
})
