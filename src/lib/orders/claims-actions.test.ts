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
import { updateClaimStatus } from './claims-actions'

beforeEach(() => {
  vi.clearAllMocks()
  m.update.mockReturnValue({ set: m.set })
  m.set.mockReturnValue({ where: m.where })
  m.where.mockReturnValue({ returning: m.returning })
  m.returning.mockResolvedValue([{ id: 'claim', orderId: 'order' }])
})

describe('internal claim status', () => {
  it('completes a claim without changing the order or inventory', async () => {
    expect(await updateClaimStatus('00000000-0000-0000-0000-000000000002', 'completed')).toEqual({ success: true })
    expect(m.update).toHaveBeenCalledTimes(1)
    expect(m.update).toHaveBeenCalledWith(claims)
    expect(m.set).toHaveBeenCalledWith(expect.objectContaining({ claimStatus: 'completed' }))
  })
})
