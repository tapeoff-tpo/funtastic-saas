import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  values: vi.fn(),
  returning: vi.fn(),
  insert: vi.fn(),
  auth: vi.fn(),
  permission: vi.fn(),
}))

vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({ auth: { getUser: mocks.auth } }),
}))
vi.mock('@/lib/auth/menu-access', () => ({ assertMenuEdit: mocks.permission }))
vi.mock('@/lib/admin-accounts/queries', () => ({ getWorkspaceUserId: async () => 'workspace' }))
vi.mock('@/lib/db', () => ({ db: { insert: mocks.insert } }))
vi.mock('@/lib/db/schema', () => ({ claims: { id: 'claim' }, inquiries: { id: 'inquiry' } }))

import { POST } from './route'

const base = {
  marketplaceId: 'mall',
  referenceId: 'ref',
  orderNumber: 'order',
  originalText: '원문',
  type: 'return',
  status: 'processing',
  source: 'claim',
}

function request(body: unknown) {
  return new NextRequest('http://localhost/api/cs/manual', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  delete process.env.CS_MANUAL_REGISTRATION_PAUSED
  mocks.auth.mockResolvedValue({ data: { user: { id: 'actor' } } })
  mocks.returning.mockResolvedValue([{ id: 'new' }])
  mocks.insert.mockReturnValue({ values: mocks.values })
  mocks.values.mockReturnValue({ onConflictDoNothing: () => ({ returning: mocks.returning }) })
})

afterEach(() => {
  delete process.env.CS_MANUAL_REGISTRATION_PAUSED
})

describe('manual CS registration', () => {
  it.each(['cancel', 'exchange', 'return'])(
    'preserves an orderless %s claim without writing orders',
    async (type) => {
      const response = await POST(request({ ...base, type }))
      expect(response.status).toBe(201)
      expect(mocks.insert).toHaveBeenCalledTimes(1)
      expect(mocks.values).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'workspace',
          orderId: null,
          marketplaceId: 'mall',
          marketplaceClaimId: 'ref',
          claimType: type,
          claimStatus: 'processing',
          reason: '원문',
          rawData: expect.objectContaining({
            source: 'manual-cs',
            marketplaceOrderId: 'order',
            originalText: '원문',
            originalStatus: 'processing',
          }),
        }),
      )
    },
  )

  it('stores sanitized https image URLs, productName, and processingMemo on manual claims', async () => {
    const response = await POST(
      request({
        ...base,
        productName: '테스트 상품',
        processingMemo: 'CJ반품수거접수 완료(예약번호: 1234567890)',
        images: 'https://cdn.example.com/1.webp\nhttps://cdn.example.com/2.webp',
      }),
    )
    expect(response.status).toBe(201)
    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: '원문',
        rawData: expect.objectContaining({
          productName: '테스트 상품',
          processingMemo: 'CJ반품수거접수 완료(예약번호: 1234567890)',
          images: ['https://cdn.example.com/1.webp', 'https://cdn.example.com/2.webp'],
        }),
      }),
    )
  })

  it('rejects data: base64 and javascript: image URLs with 400 without inserting', async () => {
    const base64Res = await POST(
      request({
        ...base,
        images: ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='],
      }),
    )
    expect(base64Res.status).toBe(400)

    const jsRes = await POST(
      request({
        ...base,
        images: 'javascript:alert(1)',
      }),
    )
    expect(jsRes.status).toBe(400)
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it('preserves inquiry fields and answered status', async () => {
    const response = await POST(
      request({ ...base, source: 'inquiry', type: 'online', status: 'completed' }),
    )
    expect(response.status).toBe(201)
    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({
        marketplaceInquiryId: 'ref',
        marketplaceOrderId: 'order',
        question: '원문',
        inquiryType: 'online',
        answeredAt: expect.any(Date),
        rawData: expect.objectContaining({
          source: 'manual',
          originalText: '원문',
          originalStatus: 'completed',
        }),
      }),
    )
  })

  it('allows orderless inquiry registration with null marketplaceOrderId', async () => {
    const response = await POST(
      request({ ...base, source: 'inquiry', orderNumber: '', type: 'online', status: 'requested' }),
    )
    expect(response.status).toBe(201)
    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({
        marketplaceInquiryId: 'ref',
        marketplaceOrderId: null,
        answeredAt: null,
      }),
    )
  })

  it('normalizes 카카오비즈니스 alias to kakaobiz, saves channelName/sourceUrl, and rejects unsafe sourceUrl', async () => {
    const okRes = await POST(
      request({
        ...base,
        source: 'inquiry',
        marketplaceId: '카카오비즈니스',
        referenceId: 'kakaobiz-manual-1',
        orderNumber: '',
        type: 'online',
        status: 'requested',
        channelName: '펀타스틱#대량구매 상담',
        sourceUrl: 'https://center-pf.kakao.com/_demo/chats/123',
      }),
    )
    expect(okRes.status).toBe(201)
    expect(mocks.values).toHaveBeenCalledWith(
      expect.objectContaining({
        marketplaceId: 'kakaobiz',
        marketplaceInquiryId: 'kakaobiz-manual-1',
        rawData: expect.objectContaining({
          channelName: '펀타스틱#대량구매 상담',
          sourceUrl: 'https://center-pf.kakao.com/_demo/chats/123',
        }),
      }),
    )

    const badRes = await POST(
      request({
        ...base,
        source: 'inquiry',
        marketplaceId: 'kakaobiz',
        referenceId: 'kakaobiz-manual-2',
        orderNumber: '',
        type: 'online',
        status: 'requested',
        sourceUrl: 'javascript:alert(1)',
      }),
    )
    expect(badRes.status).toBe(400)
  })

  it('reports a database uniqueness conflict and validates inputs', async () => {
    mocks.returning.mockResolvedValue([])
    expect((await POST(request(base))).status).toBe(409)
    expect((await POST(request({ ...base, orderNumber: ' ' }))).status).toBe(400)
    expect((await POST(request({ ...base, source: 'other' }))).status).toBe(400)
    expect((await POST(request(null))).status).toBe(400)
  })

  it('requires authentication', async () => {
    mocks.auth.mockResolvedValue({ data: { user: null } })
    expect((await POST(request(base))).status).toBe(401)
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it('returns 403 when edit permission is denied without inserting', async () => {
    mocks.permission.mockRejectedValueOnce(new Error('이 메뉴의 수정 권한이 없습니다.'))
    const response = await POST(request(base))
    expect(response.status).toBe(403)
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it('returns 503 with no-store when compatible pause is enabled', async () => {
    process.env.CS_MANUAL_REGISTRATION_PAUSED = 'true'
    const response = await POST(request(base))
    expect(response.status).toBe(503)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(mocks.auth).not.toHaveBeenCalled()
    expect(mocks.insert).not.toHaveBeenCalled()
  })
})
