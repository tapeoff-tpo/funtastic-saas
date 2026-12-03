import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({ createQuoteClient: vi.fn(), updateQuoteClient: vi.fn() }))
vi.mock('@/lib/auth/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'staff-login' } } }) } }) }))
vi.mock('@/lib/admin-accounts/queries', () => ({ getWorkspaceUserId: async () => 'shared-owner' }))
vi.mock('@/lib/auth/menu-access', () => ({ assertMenuAccess: vi.fn() }))
vi.mock('@/lib/quotes/store', () => ({
  createQuoteClient: mocks.createQuoteClient, updateQuoteClient: mocks.updateQuoteClient,
  listQuoteClients: vi.fn(), listQuoteClientsPage: vi.fn(), deleteQuoteClient: vi.fn(),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

import { POST } from '@/app/api/purchasing/quotes/clients/route'
import { PATCH } from '@/app/api/purchasing/quotes/clients/[clientId]/route'

const id = '01111111-1111-4111-8111-111111111111'
const request = (client: Record<string, unknown>, method: string) => new NextRequest(`http://localhost/api/purchasing/quotes/clients/${id}`, {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client }),
})
const params = () => ({ params: Promise.resolve({ clientId: id }) })

describe('client metadata request compatibility', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.createQuoteClient.mockImplementation(async ({ client }) => ({ id, ...client }))
    mocks.updateQuoteClient.mockImplementation(async ({ client }) => ({ id, ...client }))
  })

  it('accepts dedicated source metadata in both create and update requests', async () => {
    const client = { clientName: '거래처', clientGroup: '펀타스틱 회원', funtasticId: 'funtastic001', businessRegistrationNumber: '0000012345' }
    expect((await POST(request(client, 'POST'))).status).toBe(201)
    expect((await PATCH(request(client, 'PATCH'), params()))?.status).toBe(200)
    for (const save of [mocks.createQuoteClient, mocks.updateQuoteClient]) {
      expect(save.mock.calls[0][0]).toMatchObject({ userId: 'shared-owner', actorUserId: 'staff-login', client })
    }
  })

  it('keeps omitted new fields absent for legacy update callers', async () => {
    expect((await PATCH(request({ clientName: '거래처' }, 'PATCH'), params()))?.status).toBe(200)
    const input = mocks.updateQuoteClient.mock.calls[0][0].client
    expect(input).not.toHaveProperty('clientGroup')
    expect(input).not.toHaveProperty('funtasticId')
  })

  it('rejects oversized metadata before writing', async () => {
    expect((await POST(request({ clientName: '거래처', clientGroup: 'x'.repeat(301) }, 'POST'))).status).toBe(400)
    expect((await PATCH(request({ clientName: '거래처', funtasticId: 'x'.repeat(201) }, 'PATCH'), params()))?.status).toBe(400)
    expect(mocks.createQuoteClient).not.toHaveBeenCalled()
    expect(mocks.updateQuoteClient).not.toHaveBeenCalled()
  })
})
