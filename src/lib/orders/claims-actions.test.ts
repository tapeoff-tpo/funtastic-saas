import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  select: vi.fn(),
  from: vi.fn(),
  selectWhere: vi.fn(),
  limit: vi.fn(),
  update: vi.fn(),
  set: vi.fn(),
  where: vi.fn(),
  returning: vi.fn(),
}))
vi.mock('@/lib/auth/menu-access', () => ({ assertMenuEdit: vi.fn() }))
vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'actor' } } }) } }),
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async () => '00000000-0000-0000-0000-000000000001',
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), updateTag: vi.fn() }))
vi.mock('@/lib/db', () => ({ db: { select: m.select, update: m.update } }))

import { claims } from '@/lib/db/schema'
import { INSPECTION_REQUIRED_CODE, INSPECTION_REQUIRED_MESSAGE } from '@/lib/cs/claim-inspection'
import { updateClaimMemo, updateClaimStatus } from './claims-actions'

beforeEach(() => {
  vi.clearAllMocks()
  m.select.mockReturnValue({ from: m.from })
  m.from.mockReturnValue({ where: m.selectWhere })
  m.selectWhere.mockReturnValue({ limit: m.limit })
  m.limit.mockResolvedValue([
    {
      id: 'claim',
      claimType: 'return',
      rawData: { _inspection: { status: 'done', verdict: 'good', faultParty: 'customer' } },
    },
  ])
  m.update.mockReturnValue({ set: m.set })
  m.set.mockReturnValue({ where: m.where })
  m.where.mockReturnValue({ returning: m.returning })
  m.returning.mockResolvedValue([{ id: 'claim', orderId: 'order' }])
})

describe('internal claim status & memo', () => {
  it('blocks completing return/exchange claims when logistics inspection is not done', async () => {
    m.limit.mockResolvedValueOnce([
      { id: 'claim-uninspected', claimType: 'return', rawData: {} },
    ])
    const res = await updateClaimStatus('00000000-0000-0000-0000-000000000002', 'completed')
    expect(res).toEqual({
      success: false,
      code: INSPECTION_REQUIRED_CODE,
      error: INSPECTION_REQUIRED_MESSAGE,
    })
    expect(m.update).not.toHaveBeenCalled()

    m.limit.mockResolvedValueOnce([
      { id: 'claim-exchange-pending', claimType: 'exchange', rawData: { _inspection: { status: 'pending' } } },
    ])
    const exRes = await updateClaimStatus('00000000-0000-0000-0000-000000000003', 'completed')
    expect(exRes.code).toBe(INSPECTION_REQUIRED_CODE)
    expect(m.update).not.toHaveBeenCalled()
  })

  it('completes a return claim when logistics inspection is done without mutating order/inventory', async () => {
    expect(await updateClaimStatus('00000000-0000-0000-0000-000000000002', 'completed')).toEqual({ success: true })
    expect(m.update).toHaveBeenCalledTimes(1)
    expect(m.update).toHaveBeenCalledWith(claims)
    expect(m.set).toHaveBeenCalledWith(expect.objectContaining({ claimStatus: 'completed' }))
  })

  it('allows completing cancel claims without logistics inspection', async () => {
    m.limit.mockResolvedValueOnce([
      { id: 'claim-cancel', claimType: 'cancel', rawData: {} },
    ])
    expect(await updateClaimStatus('00000000-0000-0000-0000-000000000004', 'completed')).toEqual({ success: true })
    expect(m.update).toHaveBeenCalledTimes(1)
  })

  it('transitions an orderless claim (orderId = null) across non-completed statuses without inspection', async () => {
    m.returning.mockResolvedValue([{ id: 'claim-orderless', orderId: null }])
    expect(await updateClaimStatus('00000000-0000-4000-8000-000000000009', 'processing')).toEqual({ success: true })
    expect(await updateClaimStatus('00000000-0000-4000-8000-000000000009', 'rejected')).toEqual({ success: true })
    expect(await updateClaimStatus('00000000-0000-4000-8000-000000000009', 'withdrawn')).toEqual({ success: true })
    expect(m.update).toHaveBeenCalledTimes(3)
  })

  it('stores processing memo in rawData without overwriting original customer reason', async () => {
    expect(
      await updateClaimMemo(
        '00000000-0000-4000-8000-000000000002',
        'CJ반품수거접수 완료(예약번호: 26125813760400)',
      ),
    ).toEqual({ success: true })
    expect(m.update).toHaveBeenCalledTimes(1)
    expect(m.update).toHaveBeenCalledWith(claims)
    const setArg = m.set.mock.calls[0]?.[0] as Record<string, unknown>
    expect(setArg).toHaveProperty('rawData')
    expect(setArg).not.toHaveProperty('reason')
  })
})
