import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authBot: vi.fn(),
  assertMenuAccess: vi.fn(),
  getWorkspaceUserId: vi.fn(),
  execute: vi.fn(),
}))

vi.mock('@/lib/bot-ingest/auth', () => ({
  authenticateBotOrderBulkIdentity: mocks.authBot,
}))
vi.mock('@/lib/auth/menu-access', () => ({
  assertMenuAccess: mocks.assertMenuAccess,
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: mocks.getWorkspaceUserId,
}))
vi.mock('@/lib/db', () => ({
  db: { execute: mocks.execute },
}))

import { GET, POST } from './route'

describe('/api/analytics/dead-stock/reserve-exclusions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.authBot.mockResolvedValue({
      ok: true,
      authType: 'session',
      sessionUserId: 'admin-1',
    })
    mocks.assertMenuAccess.mockResolvedValue(undefined)
    mocks.getWorkspaceUserId.mockResolvedValue('aad08ee7-a0dc-422f-8bb6-da243fe59b1b')
  })

  it('lists pre-seeded default 3 Coupang reserve SKUs plus manual overrides', async () => {
    mocks.execute.mockResolvedValueOnce({
      rows: [
        {
          sku: '103341-0001',
          productName: '디터드 3단 칼갈이',
          excludedRaw: null,
          reason: null,
          updatedAt: null,
        },
        {
          sku: '110962-0001',
          productName: '스빌드 다용도 세척볼',
          excludedRaw: 'true',
          reason: '쿠팡·전용 비축재고',
          updatedAt: '2027-01-01T00:00:00.000Z',
        },
      ],
    })

    const res = await GET(new NextRequest('https://app.example/api/analytics/dead-stock/reserve-exclusions'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
    const skus = body.items.map((item: { sku: string }) => item.sku)
    expect(skus).toContain('103341-0001')
    expect(skus).toContain('102436-0001')
    expect(skus).toContain('102436-0002')
    expect(skus).toContain('110962-0001')
  })

  it('persists 1-click exclude and restore toggles to workspace products.metadata', async () => {
    mocks.execute.mockResolvedValueOnce({
      rows: [{ id: 'prod-1', sku: '110200-0002' }],
    })

    const postRes = await POST(
      new NextRequest('https://app.example/api/analytics/dead-stock/reserve-exclusions', {
        method: 'POST',
        body: JSON.stringify({ sku: '110200-0002', excluded: true, reason: '쿠팡 비축용' }),
      }),
    )
    expect(postRes.status).toBe(200)
    const postJson = await postRes.json()
    expect(postJson).toMatchObject({
      ok: true,
      sku: '110200-0002',
      excluded: true,
      reason: '쿠팡 비축용',
    })

    mocks.execute.mockResolvedValueOnce({
      rows: [{ id: 'prod-2', sku: '103341-0001' }],
    })
    const restoreRes = await POST(
      new NextRequest('https://app.example/api/analytics/dead-stock/reserve-exclusions', {
        method: 'POST',
        body: JSON.stringify({ sku: '103341-0001', excluded: false }),
      }),
    )
    expect(restoreRes.status).toBe(200)
    const restoreJson = await restoreRes.json()
    expect(restoreJson).toMatchObject({
      ok: true,
      sku: '103341-0001',
      excluded: false,
      reason: null,
    })
  })

  it('returns 400 on invalid payload and 403 when menu access is denied', async () => {
    const badRes = await POST(
      new NextRequest('https://app.example/api/analytics/dead-stock/reserve-exclusions', {
        method: 'POST',
        body: JSON.stringify({ sku: '', excluded: true }),
      }),
    )
    expect(badRes.status).toBe(400)

    mocks.assertMenuAccess.mockRejectedValue(new Error('권한 없음'))
    const deniedRes = await POST(
      new NextRequest('https://app.example/api/analytics/dead-stock/reserve-exclusions', {
        method: 'POST',
        body: JSON.stringify({ sku: '103341-0001', excluded: true }),
      }),
    )
    expect(deniedRes.status).toBe(403)
  })
})
