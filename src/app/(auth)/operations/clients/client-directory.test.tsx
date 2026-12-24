import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import ClientDirectoryPage from './client-directory'

it('submits a new client with the five-digit PIN and keeps the leading zero', async () => {
  const page = { clients: [], page: 1, pageSize: 30 as const, total: 0, totalPages: 1 }
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const { client } = JSON.parse(String(init.body))
      return Response.json({ client: { ...client, id: 'new-client' } }, { status: 201 })
    }
    return Response.json(url.includes('groups=1') ? { groups: [] } : page)
  })
  vi.stubGlobal('fetch', fetcher)

  try {
    render(<ClientDirectoryPage initialPage={page} />)
    fireEvent.click(screen.getByRole('button', { name: '새 거래처' }))
    const dialog = within(await screen.findByRole('dialog'))
    fireEvent.change(dialog.getByLabelText('거래처명'), { target: { value: '예시상사' } })
    const pin = dialog.getByLabelText('B2B 입금 PIN')
    expect(pin).not.toHaveAttribute('readonly')
    fireEvent.change(pin, { target: { value: '0123' } })
    fireEvent.click(dialog.getByRole('button', { name: '저장' }))
    expect(fetcher).not.toHaveBeenCalled()
    fireEvent.change(pin, { target: { value: '01234' } })
    fireEvent.click(dialog.getByRole('button', { name: '저장' }))
    await screen.findByText('거래처 정보를 등록했습니다.')
    const submission = fetcher.mock.calls.find(([, request]) => request?.method === 'POST')
    expect(JSON.parse(String(submission?.[1]?.body)).client.b2bPin).toBe('01234')
  } finally {
    vi.unstubAllGlobals()
  }
})
