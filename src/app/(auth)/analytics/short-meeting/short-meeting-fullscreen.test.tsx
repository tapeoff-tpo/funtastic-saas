import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ShortMeetingRow } from '@/lib/analytics/short-meeting'
import { ShortMeetingTabs } from './short-meeting-tabs'

const version = '2026-12-04 03:00:00+00'
const rows: ShortMeetingRow[] = [
  { sku: 'SKU-1', productName: '원목 테이블', optionName: '검정', todayOutbound: 3, currentStock: 20, stockAfterOutbound: 17, averageDailyOutbound: 45, monthOutbound: 12, stockStatus: 'normal', outOfStock: null, chinaStock: 10, chinaShipmentDate: null, chinaOrderDate: null, chinaOrderStatus: null, location: 'A1' },
  { sku: 'SKU-2', productName: '원목 테이블', optionName: '흰색', todayOutbound: 2, currentStock: 2, stockAfterOutbound: 0, averageDailyOutbound: 30, monthOutbound: 8, stockStatus: 'out', outOfStock: null, chinaStock: 0, chinaShipmentDate: null, chinaOrderDate: null, chinaOrderStatus: null, location: '-' },
]
const props = { rows, sheetStatus: 'available' as const, rawAvailable: true, uploadFileName: '주문서.xlsx', uploadVersion: version, uploadId: null, meetingDate: '2026-12-04', meetingRound: '2' as const }

function sourceMock() {
  return vi.fn().mockImplementation(async (_url: string, options: RequestInit) => {
    const query = JSON.parse(String(options.body))
    const customer = query.sku === 'SKU-1' ? '선택된 상품 주문' : query.page === 2 ? '두 번째 페이지 주문' : '첫 번째 페이지 주문'
    return { ok: true, json: async () => ({ rawAvailable: true, headers: ['상품코드', '주문자'], rows: [{ rowNumber: query.page === 2 ? 102 : 2, cells: [query.sku ?? 'SKU-2', customer], excludedReason: null }], totalRows: 101, filteredRows: query.sku ? 1 : 101, page: query.page, pageSize: 100, totalPages: query.sku ? 1 : 2, appliedAt: version }) }
  })
}

afterEach(() => vi.unstubAllGlobals())

describe('숏미팅 원본 크게 보기', () => {
  it('확대 창에서 원본을 직접 열고 정렬·페이지 이동 후 선택 상품의 주문만 볼 수 있다', async () => {
    const fetchMock = sourceMock()
    vi.stubGlobal('fetch', fetchMock)
    render(<ShortMeetingTabs {...props} />)
    fireEvent.click(screen.getByRole('button', { name: '크게 보기' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('tab', { name: '주문서 원본' }))
    expect(await within(dialog).findByText('첫 번째 페이지 주문')).toBeInTheDocument()
    const sourceTable = within(dialog).getByRole('table')
    expect(sourceTable.querySelector('thead')).toHaveClass('sticky')
    const heading = within(sourceTable).getByRole('button', { name: '주문자' })
    fireEvent.click(heading)
    await waitFor(() => expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).toMatchObject({ sort: 1, direction: 'ascending', round: '2' }))
    await within(dialog).findByText('첫 번째 페이지 주문')
    fireEvent.click(within(dialog).getByRole('button', { name: '주문자' }))
    await waitFor(() => expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).toMatchObject({ sort: 1, direction: 'descending' }))
    await within(dialog).findByText('첫 번째 페이지 주문')
    fireEvent.click(within(dialog).getByRole('button', { name: '다음' }))
    expect(await within(dialog).findByText('두 번째 페이지 주문')).toBeInTheDocument()
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body).page).toBe(2)
    fireEvent.click(within(dialog).getByRole('tab', { name: '상품별 현황' }))
    const productRow = within(dialog).getByText('SKU-1').closest('tr')!
    fireEvent.click(within(productRow).getByRole('button', { name: '원목 테이블' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(await within(dialog).findByText('선택된 상품 주문')).toBeInTheDocument()
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).toMatchObject({ sku: 'SKU-1', round: '2', page: 1 })
    fireEvent.click(within(dialog).getByRole('button', { name: '상품 필터 해제' }))
    expect(await within(dialog).findByText('첫 번째 페이지 주문')).toBeInTheDocument()
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body).sku).toBeUndefined()
  })

  it('일반 원본에서 확대하고 닫아도 검색·정렬·페이지가 유지된다', async () => {
    const fetchMock = sourceMock()
    vi.stubGlobal('fetch', fetchMock)
    render(<ShortMeetingTabs {...props} />)
    fireEvent.click(screen.getByRole('tab', { name: '주문서 원본' }))
    await screen.findByText('첫 번째 페이지 주문')
    fireEvent.change(screen.getByRole('textbox', { name: '원본 검색' }), { target: { value: '주문' } })
    await waitFor(() => expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body).search).toBe('주문'))
    fireEvent.click(screen.getByRole('button', { name: '주문자' }))
    await waitFor(() => expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).toMatchObject({ sort: 1, direction: 'ascending' }))
    fireEvent.click(screen.getByRole('button', { name: '다음' }))
    await screen.findByText('두 번째 페이지 주문')
    fireEvent.click(screen.getByRole('button', { name: '크게 보기' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('tab', { name: '주문서 원본' })).toHaveAttribute('aria-selected', 'true')
    expect(within(dialog).getByRole('textbox', { name: '원본 검색' })).toHaveValue('주문')
    expect(await within(dialog).findByText('두 번째 페이지 주문')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '주문자' }).closest('th')).toHaveAttribute('aria-sort', 'ascending')
    fireEvent.click(within(dialog).getByRole('button', { name: '닫기' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('textbox', { name: '원본 검색' })).toHaveValue('주문')
    expect(await screen.findByText('두 번째 페이지 주문')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '주문자' }).closest('th')).toHaveAttribute('aria-sort', 'ascending')
  })

  it('상품별 선택으로 열린 원본을 확대하거나 닫아도 같은 상품 필터가 유지된다', async () => {
    const fetchMock = sourceMock()
    vi.stubGlobal('fetch', fetchMock)
    render(<ShortMeetingTabs {...props} />)
    const productRow = within(screen.getByRole('table')).getByText('SKU-1').closest('tr')!
    fireEvent.click(within(productRow).getByRole('button', { name: '원목 테이블' }))
    await screen.findByText('선택된 상품 주문')
    fireEvent.click(screen.getByRole('button', { name: '크게 보기' }))
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByText('선택된 상품 주문')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '상품 필터 해제' })).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '닫기' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await screen.findByText('선택된 상품 주문')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '상품 필터 해제' })).toBeInTheDocument()
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).toMatchObject({ sku: 'SKU-1', round: '2' })
  })

  it('전체화면에서도 다른 버전의 원본 응답을 표시하지 않고 새로고침을 안내한다', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ rawAvailable: true, headers: ['주문자'], rows: [{ rowNumber: 2, cells: ['다른 버전 주문'], excludedReason: null }], totalRows: 1, filteredRows: 1, page: 1, pageSize: 100, totalPages: 1, appliedAt: '2026-12-04 04:00:00+00' }) })
    vi.stubGlobal('fetch', fetchMock)
    render(<ShortMeetingTabs {...props} />)
    fireEvent.click(screen.getByRole('button', { name: '크게 보기' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('tab', { name: '주문서 원본' }))
    expect(await within(dialog).findByText(/주문서가 새로 반영되어/)).toBeInTheDocument()
    expect(within(dialog).queryByText('다른 버전 주문')).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '새로고침' })).toBeInTheDocument()
  })
})
