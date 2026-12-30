import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getWorkspaceUserId: vi.fn(),
  getUserMenuAccess: vi.fn(),
  revalidatePath: vi.fn(),
  deletePurchaseRequestItem: vi.fn(),
  updatePurchaseRequestPlanFields: vi.fn(),
}))

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))

vi.mock('@/lib/auth/server', () => ({
  createClient: vi.fn().mockResolvedValue({
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: { user: { id: 'auth-user' } },
      }),
    },
  }),
}))

vi.mock('@/lib/auth/menu-access', () => ({ getUserMenuAccess: mocks.getUserMenuAccess }))

vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: mocks.getWorkspaceUserId,
}))

vi.mock('@/lib/purchasing/purchase-requests', () => ({
  deletePurchaseRequestItem: mocks.deletePurchaseRequestItem,
  updatePurchaseRequestPlanFields: mocks.updatePurchaseRequestPlanFields,
}))

function patchRequest(body: unknown) {
  return { json: async () => body }
}

describe('PATCH /api/purchasing/purchase-requests/[id]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getWorkspaceUserId.mockResolvedValue('workspace-user')
    mocks.getUserMenuAccess.mockResolvedValue({ superAdmin: false, allowedMenus: ['/purchasing/orders'] })
  })

  it('returns a business rule error as 409 without revalidating stale pages', async () => {
    mocks.updatePurchaseRequestPlanFields.mockRejectedValue(new Error('SaaS 중국재고에 이미 출고 예약된 수량보다 적게 입고수량을 변경할 수 없습니다.'))
    const { PATCH } = await import('./route')

    const response = await PATCH(
      patchRequest({ chinaReceivedQuantity: 4 }) as never,
      { params: Promise.resolve({ id: 'purchase-item' }) },
    )

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toEqual({
      error: 'SaaS 중국재고에 이미 출고 예약된 수량보다 적게 입고수량을 변경할 수 없습니다.',
    })
    expect(mocks.revalidatePath).not.toHaveBeenCalled()
  })

  it('revalidates both SaaS stock and outbound pages after a successful update', async () => {
    mocks.updatePurchaseRequestPlanFields.mockResolvedValue({
      id: 'purchase-item',
      excludedRecommendationCount: 0,
    })
    const { PATCH } = await import('./route')

    const response = await PATCH(
      patchRequest({ saasChinaMode: true }) as never,
      { params: Promise.resolve({ id: 'purchase-item' }) },
    )

    expect(response.status).toBe(200)
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/purchasing/saas-china-inventory')
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/purchasing/china-shipments')
  })

  it('saves a purchase-complete tracking number', async () => {
    mocks.updatePurchaseRequestPlanFields.mockResolvedValue({
      id: 'purchase-item',
      excludedRecommendationCount: 0,
    })
    const { PATCH } = await import('./route')

    const response = await PATCH(
      patchRequest({ trackingNumber: 'SF1234567890' }) as never,
      { params: Promise.resolve({ id: 'purchase-item' }) },
    )

    expect(response.status).toBe(200)
    expect(mocks.updatePurchaseRequestPlanFields).toHaveBeenCalledWith(expect.objectContaining({
      id: 'purchase-item',
      userId: 'workspace-user',
      trackingNumber: 'SF1234567890',
    }))
    expect(mocks.revalidatePath).not.toHaveBeenCalledWith('/purchasing/payment-flow')
    expect(mocks.revalidatePath).not.toHaveBeenCalledWith('/purchasing/china-shipments')
  })

  it('saves an explicit manual urgency setting without overwriting the memo', async () => {
    mocks.updatePurchaseRequestPlanFields.mockResolvedValue({ id: 'purchase-item', excludedRecommendationCount: 0 })
    const { PATCH } = await import('./route')
    const params = { params: Promise.resolve({ id: 'purchase-item' }) }

    for (const manualUrgent of [true, false, null]) {
      expect((await PATCH(patchRequest({ manualUrgent }) as never, params)).status).toBe(200)
      expect(mocks.updatePurchaseRequestPlanFields).toHaveBeenLastCalledWith({
        userId: 'workspace-user', id: 'purchase-item', manualUrgent,
      })
    }
    mocks.getUserMenuAccess.mockResolvedValue({ allowedMenus: ['/purchasing/orders'], readOnlyMenus: ['/purchasing/orders'] })
    expect((await PATCH(patchRequest({ manualUrgent: true }) as never, params)).status).toBe(403)
    expect(mocks.updatePurchaseRequestPlanFields).toHaveBeenCalledTimes(3)
  })

  it('returns a linked SaaS purchase deletion rule as 409', async () => {
    mocks.getUserMenuAccess.mockResolvedValue({ superAdmin: false, allowedMenus: ['/purchasing/orders'], canDeletePurchases: true })
    mocks.deletePurchaseRequestItem.mockRejectedValue(new Error('SaaS 중국재고 또는 중국출고와 연결된 발주는 삭제할 수 없습니다.'))
    const { DELETE } = await import('./route')

    const response = await DELETE(
      new NextRequest('http://localhost/api/purchasing/purchase-requests/purchase-item?expectedStatus=purchased', { method: 'DELETE' }),
      { params: Promise.resolve({ id: 'purchase-item' }) },
    )

    expect(response.status).toBe(409)
    expect(mocks.deletePurchaseRequestItem).toHaveBeenCalledWith({
      userId: 'workspace-user', id: 'purchase-item', expectedStatus: 'purchased',
    })
    await expect(response.json()).resolves.toEqual({
      error: 'SaaS 중국재고 또는 중국출고와 연결된 발주는 삭제할 수 없습니다.',
    })
  })

  it('denies deletion to accounts with menu access but no delete permission', async () => {
    const { DELETE } = await import('./route')
    const response = await DELETE(patchRequest({}) as never, { params: Promise.resolve({ id: 'purchase-item' }) })
    expect(response.status).toBe(403)
    expect(mocks.deletePurchaseRequestItem).not.toHaveBeenCalled()
  })
})
