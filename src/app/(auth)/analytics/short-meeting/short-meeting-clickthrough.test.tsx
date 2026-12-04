import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ShortMeetingRow } from '@/lib/analytics/short-meeting'
import { ShortMeetingTabs } from './short-meeting-tabs'

const products: ShortMeetingRow[] = [
  { sku: '001-01', productName: '원목 테이블', optionName: '검정', todayOutbound: 3, currentStock: 20, stockAfterOutbound: 17, averageDailyOutbound: 45, monthOutbound: 12, stockStatus: 'normal', outOfStock: null, chinaStock: 10, chinaShipmentDate: null, chinaOrderDate: null, chinaOrderStatus: null, location: 'A1' },
  { sku: '001-02', productName: '원목 테이블', optionName: '흰색', todayOutbound: 2, currentStock: 2, stockAfterOutbound: 0, averageDailyOutbound: 30, monthOutbound: 8, stockStatus: 'out', outOfStock: null, chinaStock: 0, chinaShipmentDate: null, chinaOrderDate: null, chinaOrderStatus: null, location: '-' },
]
const version = '2026-12-04 03:00:00+00'
const base = { rows: products, sheetStatus: 'available' as const, rawAvailable: true, uploadFileName: '주문서.xlsx', uploadVersion: version, uploadId: null, meetingDate: '2026-12-04' }

function mockSource() {
  return vi.fn().mockImplementation(async (_url: string, options: RequestInit) => {
    const query = JSON.parse(String(options.body))
    const rows = query.sku === '001-01'
      ? [{ rowNumber: 2, cells: ['001-01', '고객A'], excludedReason: null }]
      : [{ rowNumber: 2, cells: ['001-01', '고객A'], excludedReason: null }, { rowNumber: 3, cells: ['001-02', '고객B'], excludedReason: null }]
    return { ok: true, json: async () => ({ rawAvailable: true, headers: ['상품코드', '주문자'], rows, totalRows: 2, filteredRows: rows.length, page: 1, pageSize: 100, totalPages: 1, appliedAt: version }) }
  })
}

afterEach(() => vi.unstubAllGlobals())

describe('숏미팅 상품에서 원본 주문으로 이동', () => {
  it.each(['1', '2'] as const)('%s차 상품을 누르면 해당 SKU와 차수로 원본 주문을 요청하고 필터 해제도 가능하다', async (meetingRound) => {
    const fetchMock = mockSource()
    vi.stubGlobal('fetch', fetchMock)
    render(<ShortMeetingTabs {...base} meetingRound={meetingRound} />)
    const productsTable = screen.getByRole('table')
    const firstRow = within(productsTable).getByText('001-01').closest('tr')!
    fireEvent.click(within(firstRow).getByRole('button', { name: /원목 테이블/ }))
    expect(screen.getByRole('tab', { name: '주문서 원본' })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByText('고객A')).toBeInTheDocument()
    expect(screen.queryByText('고객B')).not.toBeInTheDocument()
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).toMatchObject({ date: '2026-12-04', round: meetingRound, sku: '001-01', page: 1 })
    fireEvent.click(screen.getByRole('button', { name: /필터 해제/ }))
    expect(await screen.findByText('고객B')).toBeInTheDocument()
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body).sku).toBeFalsy()
  })

  it('크게 보기에서 상품을 선택하면 팝업이 닫히고 원본 필터가 적용된다', async () => {
    const fetchMock = mockSource()
    vi.stubGlobal('fetch', fetchMock)
    render(<ShortMeetingTabs {...base} meetingRound="2" />)
    fireEvent.click(screen.getByRole('button', { name: '크게 보기' }))
    const dialog = await screen.findByRole('dialog')
    const firstRow = within(dialog).getByText('001-01').closest('tr')!
    fireEvent.click(within(firstRow).getByRole('button', { name: /원목 테이블/ }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('tab', { name: '주문서 원본' })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByText('고객A')).toBeInTheDocument()
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).toMatchObject({ round: '2', sku: '001-01' })
  })

  it('차수와 날짜가 바뀌면 이전 주문서의 상품 필터를 새 요청에 보내지 않는다', async () => {
    const fetchMock = mockSource()
    vi.stubGlobal('fetch', fetchMock)
    const { rerender } = render(<ShortMeetingTabs {...base} meetingRound="1" />)
    const firstRow = within(screen.getByRole('table')).getByText('001-01').closest('tr')!
    fireEvent.click(within(firstRow).getByRole('button', { name: /원목 테이블/ }))
    expect(await screen.findByText('고객A')).toBeInTheDocument()
    rerender(<ShortMeetingTabs {...base} meetingRound="2" />)
    fireEvent.click(screen.getByRole('tab', { name: '주문서 원본' }))
    await waitFor(() => expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).toMatchObject({ round: '2' }))
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body).sku).toBeUndefined()
    rerender(<ShortMeetingTabs {...base} meetingDate="2026-12-05" meetingRound="2" />)
    fireEvent.click(screen.getByRole('tab', { name: '주문서 원본' }))
    await waitFor(() => expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).toMatchObject({ date: '2026-12-05', round: '2' }))
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body).sku).toBeUndefined()
    rerender(<ShortMeetingTabs {...base} meetingRound="1" />)
    fireEvent.click(screen.getByRole('tab', { name: '주문서 원본' }))
    await waitFor(() => expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).toMatchObject({ date: '2026-12-04', round: '1' }))
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body).sku).toBeUndefined()
  })

  it('다른 상품을 누르면 이전 원본 검색과 페이지를 초기화한다', async () => {
    const fetchMock = vi.fn().mockImplementation(async (_url: string, options: RequestInit) => {
      const query = JSON.parse(String(options.body))
      return { ok: true, json: async () => ({ rawAvailable: true, headers: ['상품코드', '주문자'], rows: [{ rowNumber: 2, cells: [query.sku || '001-01', '고객A'], excludedReason: null }], totalRows: 200, filteredRows: 200, page: query.page, pageSize: 100, totalPages: 2, appliedAt: version }) }
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<ShortMeetingTabs {...base} meetingRound="1" />)
    const firstRow = within(screen.getByRole('table')).getByText('001-01').closest('tr')!
    fireEvent.click(within(firstRow).getByRole('button', { name: /원목 테이블/ }))
    await screen.findByText('고객A')
    fireEvent.change(screen.getByRole('textbox', { name: '원본 검색' }), { target: { value: '고객A' } })
    await waitFor(() => expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body).search).toBe('고객A'))
    fireEvent.click(screen.getByRole('button', { name: '다음' }))
    await waitFor(() => expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body).page).toBe(2))
    fireEvent.click(screen.getByRole('tab', { name: '상품별 현황' }))
    const secondRow = within(screen.getByRole('table')).getByText('001-02').closest('tr')!
    fireEvent.click(within(secondRow).getByRole('button', { name: /원목 테이블/ }))
    await waitFor(() => expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).toMatchObject({ sku: '001-02', search: '', page: 1 }))
    expect(screen.getByRole('textbox', { name: '원본 검색' })).toHaveValue('')
  })
})
