import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'

const dbUrl = process.env.AIVEN_TEST_DATABASE_URL
function isSafeLocalPostgresUrl(url: string | undefined): url is string {
  if (!url) return false
  try {
    const parsed = new URL(url)
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'
  } catch {
    return false
  }
}

const enabled = isSafeLocalPostgresUrl(dbUrl)
const run = enabled ? describe : describe.skip

const TEST_MKT = 'aiven_test_cs_mkt'
const TEST_USER_A = '11111111-1111-4111-8111-111111111101'
const TEST_USER_B = '11111111-1111-4111-8111-111111111102'

const state = vi.hoisted(() => ({
  db: null as unknown,
  authUser: { id: '11111111-1111-4111-8111-111111111101' } as { id: string } | null,
  allowEdit: true,
}))

vi.mock('@/lib/db', () => ({ get db() { return state.db } }))
vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.authUser }, error: null }) } }),
}))
vi.mock('@/lib/auth/menu-access', () => ({
  assertMenuEdit: async () => {
    if (!state.allowEdit) throw new Error('이 메뉴의 수정 권한이 없습니다.')
  },
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async (uid: string) => uid,
}))
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
}))

import { POST as manualPost } from '@/app/api/cs/manual/route'
import { PATCH as claimPatch } from '@/app/api/claims/[id]/route'
import { getClaims } from './claims-queries'
import { getCsTickets } from '@/lib/cs/queries'
import { upsertClaim } from '@/lib/jobs/workers/order-collector'
import { upsertInquiries } from './inquiry-queries'
import { getBlockedClaimOrderIds } from '@/lib/shipping/combined-safety'
import { completeReturnClaim, getReturnableItemsForClaim } from '@/lib/inventory/actions'

run('Aiven PostgreSQL 18.6 restored DB end-to-end manual CS verification', () => {
  const client = postgres(dbUrl!, { max: 5 })

  beforeAll(async () => {
    state.db = drizzle(client, { schema })
    await client`DELETE FROM claims WHERE marketplace_id = ${TEST_MKT}`
    await client`DELETE FROM inquiries WHERE marketplace_id = ${TEST_MKT}`
    await client`DELETE FROM orders WHERE marketplace_id = ${TEST_MKT}`
  })

  afterEach(() => {
    delete process.env.CS_MANUAL_REGISTRATION_PAUSED
    state.authUser = { id: TEST_USER_A }
    state.allowEdit = true
  })

  afterAll(async () => {
    await client`DELETE FROM claims WHERE marketplace_id = ${TEST_MKT}`
    await client`DELETE FROM inquiries WHERE marketplace_id = ${TEST_MKT}`
    await client`DELETE FROM orders WHERE marketplace_id = ${TEST_MKT}`
    await client.end()
  })

  it('registers cancel, return, exchange claims and inquiries manually and rejects duplicates with 409', async () => {
    const req = (body: object) =>
      new NextRequest('http://localhost/api/cs/manual', { method: 'POST', body: JSON.stringify(body) })

    for (const type of ['cancel', 'return', 'exchange'] as const) {
      const payload = {
        source: 'claim',
        marketplaceId: TEST_MKT,
        referenceId: `manual-${type}-001`,
        orderNumber: `ORD-${type}-001`,
        type,
        status: 'requested',
        originalText: `수기 ${type} 원문`,
      }
      const created = await manualPost(req(payload))
      expect(created.status).toBe(201)

      const duplicate = await manualPost(req(payload))
      expect(duplicate.status).toBe(409)
    }

    const inquiryPayload = {
      source: 'inquiry',
      marketplaceId: TEST_MKT,
      referenceId: 'manual-inq-001',
      orderNumber: 'ORD-INQ-001',
      type: 'online',
      status: 'requested',
      originalText: '수기 문의 원문',
    }
    expect((await manualPost(req(inquiryPayload))).status).toBe(201)
    expect((await manualPost(req(inquiryPayload))).status).toBe(409)

    // Verify zero order rows were created and claims are unlinked
    const [orderCount] = await client`SELECT count(*)::int AS n FROM orders WHERE marketplace_id = ${TEST_MKT}`
    expect(orderCount.n).toBe(0)
    const [claimCount] = await client`SELECT count(*)::int AS n FROM claims WHERE marketplace_id = ${TEST_MKT} AND order_id IS NULL`
    expect(claimCount.n).toBe(3)
  })

  it('lists unlinked manual claims and inquiries in getClaims and getCsTickets', async () => {
    const claimResult = await getClaims(TEST_USER_A, {})
    const testClaims = claimResult.claims.filter((c) => c.marketplaceId === TEST_MKT)
    expect(testClaims).toHaveLength(3)
    expect(testClaims.map((c) => c.claimType).sort()).toEqual(['cancel', 'exchange', 'return'])
    expect(testClaims.every((c) => c.orderId === null && c.marketplaceOrderId?.startsWith('ORD-'))).toBe(true)

    const tickets = await getCsTickets(TEST_USER_A, { pageSize: 100 })
    const testClaimTickets = tickets.tickets.filter(
      (t) => t.source === 'claim' && t.marketplaceId === TEST_MKT,
    )
    // CS workbench filters out cancel claims, leaving return + exchange
    expect(testClaimTickets.map((t) => t.type).sort()).toEqual(['exchange', 'return'])
    expect(testClaimTickets.every((t) => t.orderId === null && t.marketplaceOrderId?.startsWith('ORD-'))).toBe(true)

    const testInquiryTickets = tickets.tickets.filter(
      (t) => t.source === 'inquiry' && t.marketplaceId === TEST_MKT,
    )
    expect(testInquiryTickets).toHaveLength(1)
    expect(testInquiryTickets[0].description).toBe('수기 문의 원문')
  })

  it('protects manual claims and inquiries during repeated and concurrent collection', async () => {
    // Attempt to overwrite manual return claim via collector
    const collectedClaim = await upsertClaim(
      {
        marketplaceClaimId: 'manual-return-001',
        marketplaceId: TEST_MKT,
        marketplaceOrderId: 'ORD-return-001',
        claimType: 'return',
        claimStatus: 'completed',
        reason: '수집기가 덮어쓰려는 사유',
        requestedAt: new Date(),
        rawData: { remote: true },
      },
      TEST_USER_A,
    )
    expect(collectedClaim).toBe(false)

    const [savedClaim] = await client`
      SELECT reason, claim_status, raw_data
      FROM claims
      WHERE marketplace_id = ${TEST_MKT} AND marketplace_claim_id = 'manual-return-001'
    `
    expect(savedClaim.reason).toBe('수기 return 원문')
    expect(savedClaim.claim_status).toBe('requested')
    expect(savedClaim.raw_data).toMatchObject({ source: 'manual-cs', originalText: '수기 return 원문' })

    // Concurrent collector attempts against manual inquiry (5x parallel)
    const manualInqResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        upsertInquiries(TEST_USER_A, TEST_MKT, [
          {
            marketplaceId: TEST_MKT,
            marketplaceInquiryId: 'manual-inq-001',
            marketplaceOrderId: 'ORD-INQ-001',
            inquiryType: 'online',
            question: '수집기가 덮어쓰려는 질문',
            requestedAt: new Date(),
            rawData: { remote: true },
          },
        ]),
      ),
    )
    expect(manualInqResults.every((r) => r.inserted === 0 && r.updated === 0)).toBe(true)
    const [savedInq] = await client`
      SELECT question, raw_data
      FROM inquiries
      WHERE user_id = ${TEST_USER_A} AND marketplace_id = ${TEST_MKT} AND marketplace_inquiry_id = 'manual-inq-001'
    `
    expect(savedInq.question).toBe('수기 문의 원문')
    expect(savedInq.raw_data).toMatchObject({ source: 'manual', originalText: '수기 문의 원문' })

    // Concurrent collector for a NEW non-manual inquiry (5x parallel): 1 insert, 4 updates, 1 row
    const concurrentResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        upsertInquiries(TEST_USER_A, TEST_MKT, [
          {
            marketplaceId: TEST_MKT,
            marketplaceInquiryId: 'parallel-auto-inq-001',
            inquiryType: 'online',
            question: '동시 수집 테스트 문의',
            requestedAt: new Date(),
            rawData: { source: 'collector' },
          },
        ]),
      ),
    )
    expect(concurrentResults.reduce((s, r) => s + r.inserted, 0)).toBe(1)
    expect(concurrentResults.reduce((s, r) => s + r.updated, 0)).toBe(4)
    const [parallelCount] = await client`
      SELECT count(*)::int AS n
      FROM inquiries
      WHERE user_id = ${TEST_USER_A} AND marketplace_id = ${TEST_MKT} AND marketplace_inquiry_id = 'parallel-auto-inq-001'
    `
    expect(parallelCount.n).toBe(1)

    // Unmatched non-manual claim saved as unlinked and refreshable
    expect(
      await upsertClaim(
        {
          marketplaceClaimId: 'auto-unlinked-001',
          marketplaceId: TEST_MKT,
          marketplaceOrderId: 'ORD-MISSING-001',
          claimType: 'cancel',
          claimStatus: 'requested',
          reason: '최초 수집',
          requestedAt: new Date(),
          rawData: { v: 1 },
        },
        TEST_USER_A,
      ),
    ).toBe(true)
    expect(
      await upsertClaim(
        {
          marketplaceClaimId: 'auto-unlinked-001',
          marketplaceId: TEST_MKT,
          marketplaceOrderId: 'ORD-MISSING-001',
          claimType: 'cancel',
          claimStatus: 'completed',
          reason: '재수집 갱신',
          requestedAt: new Date(),
          rawData: { v: 2 },
        },
        TEST_USER_A,
      ),
    ).toBe(true)
    const [autoClaim] = await client`
      SELECT order_id, claim_status, reason, raw_data->>'marketplaceOrderId' AS mkt_order
      FROM claims
      WHERE marketplace_id = ${TEST_MKT} AND marketplace_claim_id = 'auto-unlinked-001'
    `
    expect(autoClaim).toEqual({
      order_id: null,
      claim_status: 'completed',
      reason: '재수집 갱신',
      mkt_order: 'ORD-MISSING-001',
    })
  })

  it('handles unlinked claim status transitions, return inventory guard, and shipping safety cleanly', async () => {
    const [returnClaim] = await client`
      SELECT id FROM claims WHERE marketplace_id = ${TEST_MKT} AND marketplace_claim_id = 'manual-return-001'
    `
    expect(await getReturnableItemsForClaim(TEST_USER_A, returnClaim.id)).toEqual([])
    expect(await completeReturnClaim(TEST_USER_A, returnClaim.id, [])).toEqual({
      success: false,
      error: '연결된 주문이 없어 재고를 반영할 수 없습니다.',
    })

    // Unlinked claim PATCH -> completed works without order transition failure
    const patchRes = await claimPatch(
      new NextRequest(`http://localhost/api/claims/${returnClaim.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ claimStatus: 'completed' }),
      }),
      { params: Promise.resolve({ id: returnClaim.id }) },
    )
    expect(patchRes.status).toBe(200)

    // Unlinked claim PATCH -> withdrawn works without trying to update null orderId
    const withdrawRes = await claimPatch(
      new NextRequest(`http://localhost/api/claims/${returnClaim.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ claimStatus: 'withdrawn' }),
      }),
      { params: Promise.resolve({ id: returnClaim.id }) },
    )
    expect(withdrawRes.status).toBe(200)

    // Blocked claim order IDs helper returns clean Set<string> without nulls
    const blocked = await getBlockedClaimOrderIds([TEST_USER_B])
    expect(blocked.size).toBe(0)
  })

  it('enforces compatible pause rollback while preserving all existing unlinked claims and inquiries', async () => {
    process.env.CS_MANUAL_REGISTRATION_PAUSED = 'true'
    const res = await manualPost(
      new NextRequest('http://localhost/api/cs/manual', {
        method: 'POST',
        body: JSON.stringify({
          source: 'claim',
          marketplaceId: TEST_MKT,
          referenceId: 'paused-claim-999',
          orderNumber: 'ORD-PAUSED-999',
          type: 'cancel',
          status: 'requested',
          originalText: '중지 상태 등록 시도',
        }),
      }),
    )
    expect(res.status).toBe(503)
    expect(res.headers.get('cache-control')).toBe('no-store')

    // Existing unlinked claims remain fully visible and intact
    const claimsAfterPause = await getClaims(TEST_USER_A, {})
    const testClaims = claimsAfterPause.claims.filter((c) => c.marketplaceId === TEST_MKT)
    expect(testClaims.length).toBeGreaterThanOrEqual(4)

    const ticketsAfterPause = await getCsTickets(TEST_USER_A, { pageSize: 100 })
    expect(
      ticketsAfterPause.tickets.some(
        (t) => t.source === 'inquiry' && t.marketplaceReferenceId === 'manual-inq-001',
      ),
    ).toBe(true)
  })
})
