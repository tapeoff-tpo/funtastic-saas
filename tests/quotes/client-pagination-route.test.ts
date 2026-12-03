import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  getWorkspaceUserId: vi.fn(),
  assertMenuAccess: vi.fn(),
  listQuoteClients: vi.fn(),
  listQuoteClientGroups: vi.fn(),
  listQuoteClientsPage: vi.fn(),
}))
vi.mock('@/lib/auth/server', () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser } }) }))
vi.mock('@/lib/admin-accounts/queries', () => ({ getWorkspaceUserId: mocks.getWorkspaceUserId }))
vi.mock('@/lib/auth/menu-access', () => ({ assertMenuAccess: mocks.assertMenuAccess }))
vi.mock('@/lib/quotes/store', () => ({ createQuoteClient: vi.fn(), listQuoteClientGroups: mocks.listQuoteClientGroups, listQuoteClients: mocks.listQuoteClients, listQuoteClientsPage: mocks.listQuoteClientsPage }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

import { GET } from '@/app/api/purchasing/quotes/clients/route'

describe('client directory GET API', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'staff-login' } } })
    mocks.getWorkspaceUserId.mockResolvedValue('shared-owner')
    mocks.listQuoteClients.mockResolvedValue([{ id: 'legacy-client' }])
    mocks.listQuoteClientGroups.mockResolvedValue([{ value: '', count: 128 }, { value: '펀타스틱 회원', count: 17734 }])
    mocks.listQuoteClientsPage.mockResolvedValue({ clients: [{ id: 'page-client' }], total: 17862, page: 2, pageSize: 50, totalPages: 358 })
  })

  it('keeps the existing unpaginated response for quote workspace callers', async () => {
    const response = await GET(new NextRequest('http://localhost/api/purchasing/quotes/clients'))
    expect(await response.json()).toEqual({ clients: [{ id: 'legacy-client' }] })
    expect(mocks.listQuoteClients).toHaveBeenCalledWith('shared-owner')
    expect(mocks.listQuoteClientsPage).not.toHaveBeenCalled()
  })

  it('uses the shared workspace for paginated search requests', async () => {
    const response = await GET(new NextRequest('http://localhost/api/purchasing/quotes/clients?page=2&pageSize=50&search=%ED%8E%80%ED%83%80'))
    expect(await response.json()).toMatchObject({ total: 17862, page: 2, pageSize: 50, totalPages: 358 })
    expect(mocks.getWorkspaceUserId).toHaveBeenCalledWith('staff-login')
    expect(mocks.listQuoteClientsPage).toHaveBeenCalledWith('shared-owner', { page: '2', pageSize: '50', search: '펀타', group: undefined })
    expect(mocks.listQuoteClients).not.toHaveBeenCalled()
    expect(mocks.assertMenuAccess).toHaveBeenCalledWith('/operations/clients', '/purchasing/quotes')
  })

  it('does not query client data without authentication', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } })
    const response = await GET(new NextRequest('http://localhost/api/purchasing/quotes/clients?page=1'))
    expect(response.status).toBe(401)
    expect(mocks.listQuoteClientsPage).not.toHaveBeenCalled()
    expect(mocks.listQuoteClients).not.toHaveBeenCalled()
  })

  it('applies exact and blank groups even when the group is the only filter parameter', async () => {
    for (const group of [' 펀타스틱 회원 ', '']) {
      await GET(new NextRequest(`http://localhost/api/purchasing/quotes/clients?group=${encodeURIComponent(group)}`))
      expect(mocks.listQuoteClientsPage).toHaveBeenLastCalledWith('shared-owner', { page: null, pageSize: null, search: null, group })
    }
    expect(mocks.listQuoteClients).not.toHaveBeenCalled()
  })

  it('refreshes exact group options separately without loading all client records', async () => {
    const response = await GET(new NextRequest('http://localhost/api/purchasing/quotes/clients?groups=1'))
    expect(await response.json()).toEqual({ groups: [{ value: '', count: 128 }, { value: '펀타스틱 회원', count: 17734 }] })
    expect(mocks.listQuoteClientGroups).toHaveBeenCalledWith('shared-owner')
    expect(mocks.listQuoteClientsPage).not.toHaveBeenCalled()
    expect(mocks.listQuoteClients).not.toHaveBeenCalled()
  })
})
