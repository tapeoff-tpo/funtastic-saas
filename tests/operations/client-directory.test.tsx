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
    fireEvent.change(screen.getByPlaceholderText('거래처명, 담당자, 연락처, 사업자번호 검색'), { target: { value: '멀리 있는' } })
    await waitFor(() => expect(screen.getByText('멀리 있는 거래처')).toBeInTheDocument())
    const query = new URL(String(fetchMock.mock.calls[0][0]), 'https://test.local').searchParams
    expect(query.get('search')).toBe('멀리 있는')
    expect(query.get('page')).toBe('1')
    expect(screen.getByText('1개 거래처')).toBeInTheDocument()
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
})
