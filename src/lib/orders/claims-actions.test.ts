import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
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
vi.mock('@/lib/db', () => ({ db: { update: m.update } }))

import { claims } from '@/lib/db/schema'
import { updateClaimMemo, updateClaimStatus } from './claims-actions'

beforeEach(() => {
  vi.clearAllMocks()
  m.update.mockReturnValue({ set: m.set })
  m.set.mockReturnValue({ where: m.where })
  m.where.mockReturnValue({ returning: m.returning })
  m.returning.mockResolvedValue([{ id: 'claim', orderId: 'order' }])
})

describe('internal claim status & memo', () => {
  it('completes a claim without changing the order or inventory', async () => {
    expect(await updateClaimStatus('00000000-0000-0000-0000-000000000002', 'completed')).toEqual({ success: true })
    expect(m.update).toHaveBeenCalledTimes(1)
    expect(m.update).toHaveBeenCalledWith(claims)
    expect(m.set).toHaveBeenCalledWith(expect.objectContaining({ claimStatus: 'completed' }))
  })

  it('transitions an orderless claim (orderId = null) across statuses without failing', async () => {
    m.returning.mockResolvedValue([{ id: 'claim-orderless', orderId: null }])
    expect(await updateClaimStatus('00000000-0000-4000-8000-000000000009', 'processing')).toEqual({ success: true })
    expect(await updateClaimStatus('00000000-0000-4000-8000-000000000009', 'rejected')).toEqual({ success: true })
    expect(m.update).toHaveBeenCalledTimes(2)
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
