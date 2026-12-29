import { beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
const state = vi.hoisted(() => ({ getUser: vi.fn(), access: vi.fn(), classify: vi.fn(), generate: vi.fn() }))
vi.mock('@/lib/auth/server', () => ({ createClient: async () => ({ auth: { getUser: state.getUser } }) }))
vi.mock('@/lib/auth/menu-access', () => ({ assertMenuAccess: state.access }))
vi.mock('@/lib/admin-accounts/queries', () => ({ getWorkspaceUserId: async () => 'workspace' }))
vi.mock('@/lib/shipping/excel/cj-review-reader', () => ({ classifyCjReviewOrders: state.classify, MAX_CJ_REVIEW_ORDERS: 5000 }))
vi.mock('@/lib/shipping/excel/cj-review-pipeline', () => ({ generateCjReviewFromSnapshot: state.generate }))
import { POST } from './route'
const id = '00000000-0000-4000-8000-000000000001'
const request = (body: unknown) => new NextRequest('http://localhost/api/shipping/cj/review', { method: 'POST', body: JSON.stringify(body) })
beforeEach(() => { vi.resetAllMocks(); state.getUser.mockResolvedValue({ data: { user: { id } } }); state.classify.mockResolvedValue({ snapshot: { orders: [{ components: [{ orderId: id }] }] }, excluded: [] }); state.generate.mockResolvedValue(Buffer.from('synthetic')) })
it('denies anonymous and unauthorized users', async () => {
  state.getUser.mockResolvedValueOnce({ data: { user: null } })
  expect((await POST(request({}))).status).toBe(401)
  state.access.mockRejectedValueOnce(new Error('denied'))
  expect((await POST(request({}))).status).toBe(403)
  expect(state.classify).not.toHaveBeenCalled()
})
it('previews and downloads, rejecting changed orders', async () => {
  const preview = await POST(request({ orderIds: [id] }))
  const data = await preview.json()
  expect(data.included).toEqual([id])
  expect((await POST(request({ orderIds: [id], fingerprint: 'old' }))).status).toBe(409)
  const result = await POST(request({ orderIds: [id], fingerprint: data.fingerprint }))
  expect(result.status).toBe(200)
  expect(await result.text()).toBe('synthetic')
})
it('rejects changes while a workbook is being generated', async () => {
  const first = await (await POST(request({ orderIds: [id] }))).json()
  state.generate.mockImplementationOnce(async () => {
    state.classify.mockResolvedValueOnce({ snapshot: { orders: [] }, excluded: [{ orderId: id, reason: 'changed' }] })
    return Buffer.from('synthetic')
  })
  expect((await POST(request({ orderIds: [id], fingerprint: first.fingerprint }))).status).toBe(409)
})
it('accepts selections larger than 500 orders up to 5000 and rejects above 5000', async () => {
  const makeUuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
  const bulkIds = Array.from({ length: 1350 }, (_, i) => makeUuid(i + 1))
  state.classify.mockResolvedValueOnce({
    snapshot: { orders: bulkIds.map((orderId) => ({ components: [{ orderId }] })) },
    excluded: [],
  })
  const ok = await POST(request({ orderIds: bulkIds }))
  expect(ok.status).toBe(200)
  const payload = await ok.json()
  expect(payload.included).toHaveLength(1350)

  const overLimit = Array.from({ length: 5001 }, (_, i) => makeUuid(i + 1))
  const rejected = await POST(request({ orderIds: overLimit }))
  expect(rejected.status).toBe(400)
})
