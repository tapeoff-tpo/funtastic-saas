import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ClientDirectoryPage from '@/app/(auth)/operations/clients/client-directory'
import type { QuoteWorkspaceClient } from '@/lib/quotes/store'
import type { QuoteClientPage } from '@/lib/quotes/client-pagination'

function client(id: number, name = `거래처 ${id}`): QuoteWorkspaceClient {
  return {
    id: `client-${id}`, clientName: name, representativeName: '', contactName: '', contactPhone: '',
    businessRegistrationNumber: '', taxInvoiceEmail: '', address: '', recipientName: '',
    recipientPhone: '', recipientTitle: '', deliveryMessage: '', memo: '',
  }
}
function page(number = 1, size: 30 | 50 | 100 = 30, total = 17862): QuoteClientPage {
  return {
    clients: Array.from({ length: Math.min(size, Math.max(0, total - (number - 1) * size)) }, (_, i) => client((number - 1) * size + i + 1)),
    page: number, pageSize: size, total, totalPages: Math.max(1, Math.ceil(total / size)),
  }
}
function response(data: QuoteClientPage) { return { ok: true, json: async () => data } as Response }
const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('거래처 목록 서버 페이지 조회', () => {
  it('첫 화면에는 서버가 내려준 30건만 표시하고 30·50·100개 선택을 제공한다', () => {
    render(<ClientDirectoryPage initialPage={page()} />)
    expect(screen.getAllByRole('row')).toHaveLength(31)
    const select = screen.getByRole('combobox', { name: '페이지당 거래처 수' })
    expect(within(select).getAllByRole('option').map(option => (option as HTMLOptionElement).value)).toEqual(['30', '50', '100'])
    expect(screen.getByText('17,862개 거래처')).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('다음 페이지에서는 해당 페이지 데이터만 요청해 목록을 바꾼다', async () => {
    fetchMock.mockResolvedValue(response(page(2)))
    render(<ClientDirectoryPage initialPage={page()} />)
    fireEvent.click(screen.getByRole('button', { name: '다음 페이지' }))
    await waitFor(() => expect(screen.getByText('거래처 31')).toBeInTheDocument())
    expect(screen.queryByText('거래처 1')).not.toBeInTheDocument()
    const query = new URL(String(fetchMock.mock.calls[0][0]), 'https://test.local').searchParams
    expect(query.get('page')).toBe('2')
    expect(query.get('pageSize')).toBe('30')
    expect(screen.getAllByRole('row')).toHaveLength(31)
  })

  it.each([50, 100] as const)('%i개 보기로 바꾸면 첫 페이지를 해당 크기로 조회한다', async size => {
    fetchMock.mockResolvedValue(response(page(1, size)))
    render(<ClientDirectoryPage initialPage={page(2)} />)
    fireEvent.change(screen.getByRole('combobox', { name: '페이지당 거래처 수' }), { target: { value: String(size) } })
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(size + 1))
    const query = new URL(String(fetchMock.mock.calls[0][0]), 'https://test.local').searchParams
    expect(query.get('page')).toBe('1')
    expect(query.get('pageSize')).toBe(String(size))
  })

  it('검색은 전체 거래처에 서버 요청하고 페이지를 처음으로 돌린다', async () => {
    fetchMock.mockResolvedValue(response({ ...page(1, 30, 1), clients: [client(17000, '멀리 있는 거래처')] }))
    render(<ClientDirectoryPage initialPage={page(2)} />)
    fireEvent.change(screen.getByRole('textbox', { name: '거래처 검색' }), { target: { value: '멀리 있는' } })
    await waitFor(() => expect(screen.getByText('멀리 있는 거래처')).toBeInTheDocument())
    const query = new URL(String(fetchMock.mock.calls[0][0]), 'https://test.local').searchParams
    expect(query.get('search')).toBe('멀리 있는')
    expect(query.get('page')).toBe('1')
    expect(screen.getByText('1개 거래처')).toBeInTheDocument()
  })

  it('그룹을 고르면 검색 조건을 유지하고 첫 페이지부터 해당 그룹만 조회한다', async () => {
    fetchMock.mockResolvedValue(response(page(1, 30, 63)))
    render(<ClientDirectoryPage initialPage={page(2)} initialGroups={[{ value: '대량발주', count: 63 }, { value: 'B2C 사이트', count: 30 }]} />)
    fireEvent.change(screen.getByRole('combobox', { name: '거래처그룹 필터' }), { target: { value: JSON.stringify('대량발주') } })
    await waitFor(() => expect(screen.getByText('63개 거래처')).toBeInTheDocument())
    const query = new URL(String(fetchMock.mock.calls[0][0]), 'https://test.local').searchParams
    expect(query.get('group')).toBe('대량발주')
    expect(query.get('page')).toBe('1')
    fireEvent.change(screen.getByRole('textbox', { name: '거래처 검색' }), { target: { value: '업체' } })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const searched = new URL(String(fetchMock.mock.calls[1][0]), 'https://test.local').searchParams
    expect(searched.get('search')).toBe('업체')
    expect(searched.get('group')).toBe('대량발주')
  })

  it('그룹 미지정과 전체 그룹을 구분해서 조회한다', async () => {
    fetchMock.mockResolvedValue(response(page(1, 30, 128)))
    render(<ClientDirectoryPage initialPage={page()} initialGroups={[{ value: '', count: 128 }]} />)
    const select = screen.getByRole('combobox', { name: '거래처그룹 필터' })
    fireEvent.change(select, { target: { value: JSON.stringify('') } })
    await waitFor(() => expect(screen.getByText('128개 거래처')).toBeInTheDocument())
    let query = new URL(String(fetchMock.mock.calls[0][0]), 'https://test.local').searchParams
    expect(query.has('group')).toBe(true)
    expect(query.get('group')).toBe('')
    fireEvent.change(select, { target: { value: 'all' } })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    query = new URL(String(fetchMock.mock.calls[1][0]), 'https://test.local').searchParams
    expect(query.has('group')).toBe(false)
  })

  it('엑셀은 현재 그룹과 검색 조건으로 전체 결과를 다운로드한다', async () => {
    fetchMock.mockResolvedValue(response(page(1, 30, 63)))
    render(<ClientDirectoryPage initialPage={page(2)} initialGroups={[{ value: 'B2C 사이트', count: 30 }]} />)
    fireEvent.change(screen.getByRole('combobox', { name: '거래처그룹 필터' }), { target: { value: JSON.stringify('B2C 사이트') } })
    fireEvent.change(screen.getByRole('textbox', { name: '거래처 검색' }), { target: { value: '매장 & 업체' } })
    const link = screen.getByRole('link', { name: '엑셀 다운로드' })
    const url = new URL(link.getAttribute('href')!, 'https://test.local')
    expect(url.pathname).toBe('/api/purchasing/quotes/clients/export')
    expect(url.searchParams.get('group')).toBe('B2C 사이트')
    expect(url.searchParams.get('search')).toBe('매장 & 업체')
    expect(url.searchParams.has('page')).toBe(false)
    expect(url.searchParams.has('pageSize')).toBe(false)
    expect(link).toHaveAttribute('download')
  })

  it('늦게 도착한 이전 페이지 응답으로 새 목록을 덮어쓰지 않는다', async () => {
    let resolveOld!: (result: Response) => void
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve }))
      .mockResolvedValueOnce(response(page(1, 50)))
    render(<ClientDirectoryPage initialPage={page()} />)
    fireEvent.click(screen.getByRole('button', { name: '다음 페이지' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByRole('combobox', { name: '페이지당 거래처 수' }), { target: { value: '50' } })
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(51))
    await act(async () => { resolveOld(response(page(2))) })
    expect(screen.getAllByRole('row')).toHaveLength(51)
    expect(screen.getByText('거래처 1')).toBeInTheDocument()
  })

  it('주소 대신 펀타스틱ID를 목록에 표시하고 원본 거래처그룹은 수정 폼에 보존한다', () => {
    const entry = { ...client(1), businessRegistrationNumber: '0000123456', funtasticId: 'member_001', clientGroup: '펀타스틱 회원', address: '보존할 주소' }
    render(<ClientDirectoryPage initialPage={{ ...page(1, 30, 1), clients: [entry] }} />)
    const table = screen.getByRole('table')
    expect(within(table).getByRole('columnheader', { name: '펀타스틱ID' })).toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '주소' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '거래처그룹' })).not.toBeInTheDocument()
    expect(within(table).getByText('member_001')).toBeInTheDocument()
    expect(within(table).getByText('0000123456')).toBeInTheDocument()
    expect(within(table).queryByText('펀타스틱 회원')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '수정' }))
    expect(screen.getByRole('textbox', { name: '펀타스틱ID' })).toHaveValue('member_001')
    expect(screen.getByRole('textbox', { name: '거래처그룹' })).toHaveValue('펀타스틱 회원')
    expect(screen.getByRole('textbox', { name: '주소' })).toHaveValue('보존할 주소')
  })

  it('다른 정보를 수정해도 펀타스틱ID와 거래처그룹 원본값이 저장 후 유지된다', async () => {
    const entry = { ...client(1), funtasticId: 'original_ID-001', clientGroup: '원본 그룹명 그대로' }
    const saved = { ...entry, clientName: '수정한 거래처' }
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ client: saved }) } as Response)
      .mockResolvedValueOnce(response({ ...page(1, 30, 1), clients: [saved] }))
    render(<ClientDirectoryPage initialPage={{ ...page(1, 30, 1), clients: [entry] }} />)
    fireEvent.click(screen.getByRole('button', { name: '수정' }))
    fireEvent.change(screen.getByRole('textbox', { name: '거래처명' }), { target: { value: saved.clientName } })
    fireEvent.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(screen.getByText('거래처 정보를 수정했습니다.')).toBeInTheDocument())
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body))
    expect(fetchMock.mock.calls[0][1]?.method).toBe('PATCH')
    expect(body.client).toMatchObject({ funtasticId: entry.funtasticId, clientGroup: entry.clientGroup, clientName: saved.clientName })
    expect(screen.getByRole('textbox', { name: '펀타스틱ID' })).toHaveValue(entry.funtasticId)
    expect(screen.getByRole('textbox', { name: '거래처그룹' })).toHaveValue(entry.clientGroup)
    expect(within(screen.getByRole('table', { hidden: true })).getByText(entry.funtasticId)).toBeInTheDocument()
  })

  it('새 거래처는 펀타스틱ID와 거래처그룹을 빈 값부터 자유롭게 입력할 수 있다', () => {
    render(<ClientDirectoryPage initialPage={page()} />)
    fireEvent.click(screen.getByRole('button', { name: '새 거래처' }))
    const id = screen.getByRole('textbox', { name: '펀타스틱ID' })
    const group = screen.getByRole('textbox', { name: '거래처그룹' })
    expect(id).toHaveValue('')
    expect(group).toHaveValue('')
    fireEvent.change(id, { target: { value: 'custom_user' } })
    fireEvent.change(group, { target: { value: '사용자가 입력한 원본 그룹' } })
    expect(id).toHaveValue('custom_user')
    expect(group).toHaveValue('사용자가 입력한 원본 그룹')
  })

  it('수정은 목록 아래 폼 대신 접근 가능한 팝업을 열고 기존 값을 채운다', async () => {
    const entry = { ...client(1), clientName: '기존 거래처', contactPhone: '010-1234-5678', funtasticId: 'member_001' }
    render(<ClientDirectoryPage initialPage={{ ...page(1, 30, 1), clients: [entry] }} />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: '거래처명' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '수정' }))
    const dialog = screen.getByRole('dialog', { name: '거래처 정보 수정' })
    expect(screen.getByRole('main', { hidden: true }).contains(dialog)).toBe(false)
    expect(within(dialog).getByRole('textbox', { name: '거래처명' })).toHaveValue(entry.clientName)
    expect(within(dialog).getByRole('textbox', { name: '담당자 연락처' })).toHaveValue(entry.contactPhone)
    expect(within(dialog).getByRole('textbox', { name: '펀타스틱ID' })).toHaveValue(entry.funtasticId)
    await waitFor(() => expect(within(dialog).getByRole('textbox', { name: '거래처명' })).toHaveFocus())
  })

  it('닫기로 팝업을 닫으면 목록의 수정 버튼으로 포커스가 돌아온다', async () => {
    render(<ClientDirectoryPage initialPage={page(1, 30, 1)} />)
    const trigger = screen.getByRole('button', { name: '수정' })
    fireEvent.click(trigger)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '닫기' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('Escape로 새 거래처 팝업을 닫을 수 있다', async () => {
    render(<ClientDirectoryPage initialPage={page()} />)
    fireEvent.click(screen.getByRole('button', { name: '새 거래처' }))
    const dialog = screen.getByRole('dialog', { name: '새 거래처 등록' })
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('저장 오류는 닫히지 않은 팝업 안에 표시한다', async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ error: '거래처 저장 실패' }) } as Response)
    render(<ClientDirectoryPage initialPage={page(1, 30, 1)} />)
    fireEvent.click(screen.getByRole('button', { name: '수정' }))
    const dialog = screen.getByRole('dialog', { name: '거래처 정보 수정' })
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }))
    await waitFor(() => expect(within(dialog).getByRole('status')).toHaveTextContent('거래처 저장 실패'))
    expect(screen.getByRole('dialog')).toBe(dialog)
    expect(screen.getAllByText('거래처 저장 실패')).toHaveLength(1)
  })
})
