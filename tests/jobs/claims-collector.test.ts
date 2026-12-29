import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  adapter: { getClaimsOrders: vi.fn(), getInquiries: vi.fn() },
  upsertClaim: vi.fn(),
  upsertInquiries: vi.fn(),
  set: vi.fn(),
  update: vi.fn(),
}))
vi.mock('@/lib/db', () => ({
  db: {
    update: m.update,
    insert: () => ({ values: () => ({ onConflictDoUpdate: async () => undefined }) }),
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ storeAlias: 'default' }] }) }) }),
  },
}))
vi.mock('@/lib/db/schema', () => ({ jobLogs: { id: 'id' }, marketplaceConnections: { id: 'id', storeAlias: 'alias' } }))
vi.mock('@/lib/auth/admin', () => ({ readCredential: async () => 'credential' }))
vi.mock('@/lib/marketplace/registry', () => ({ marketplaceRegistry: { get: () => ({ config: { requiredCredentials: [] } }) } }))
vi.mock('@/lib/jobs/workers/order-collector', () => ({ createAdapter: () => m.adapter, upsertClaim: m.upsertClaim }))
vi.mock('@/lib/orders/inquiry-queries', () => ({ upsertInquiries: m.upsertInquiries }))

import { collectCsForConnection } from '@/lib/jobs/workers/cs-collector'
import { MarketplaceApiError } from '@/lib/marketplace/errors'

const job = { marketplaceId: 'coupang', connectionId: 'connection', userId: 'workspace', jobLogId: 'job' }

beforeEach(() => {
  vi.clearAllMocks()
  m.update.mockReturnValue({ set: m.set })
  m.set.mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) })
  m.adapter.getClaimsOrders.mockResolvedValue([])
  m.adapter.getInquiries.mockResolvedValue([])
  m.upsertClaim.mockResolvedValue(true)
  m.upsertInquiries.mockResolvedValue({ inserted: 0, updated: 0 })
})

describe('dedicated CS collection', () => {
  it('collects claims independently of inquiries', async () => {
    const claim = { marketplaceClaimId: 'claim' }
    m.adapter.getClaimsOrders.mockResolvedValue([claim])
    await collectCsForConnection({ ...job, scope: 'claims' })
    expect(m.upsertClaim).toHaveBeenCalledWith(claim, 'workspace')
    expect(m.adapter.getInquiries).not.toHaveBeenCalled()
    expect(m.set).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed', claimsCollected: 1 }))
  })

  it('collects inquiries independently of claims', async () => {
    await collectCsForConnection({ ...job, scope: 'inquiries' })
    expect(m.adapter.getClaimsOrders).not.toHaveBeenCalled()
    expect(m.upsertInquiries).toHaveBeenCalledWith('workspace', 'coupang', [])
  })

  it('reports unsupported claims as failed rather than successful zero', async () => {
    m.adapter.getClaimsOrders.mockRejectedValue(new MarketplaceApiError('coupang', 501, 'unsupported'))
    await collectCsForConnection({ ...job, scope: 'claims' })
    expect(m.set).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed', errorMessage: expect.stringContaining('지원되지 않습니다') }),
    )
  })
})
