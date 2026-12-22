import { createHash } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'

const dbUrl = process.env.NAVER_SAFE_TEST_DATABASE_URL ?? process.env.AIVEN_TEST_DATABASE_URL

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

const TEST_PREFIX = 'NVSAFE_IT_20261222_'

const state = vi.hoisted(() => ({
  db: null as unknown,
  authUser: null as { id: string } | null,
  workspaceUserId: '',
  allowAccess: true,
  allowEdit: true,
}))

vi.mock('@/lib/db', () => ({ get db() { return state.db } }))
vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: state.authUser }, error: null }),
    },
  }),
}))
vi.mock('@/lib/auth/menu-access', () => ({
  assertMenuAccess: async () => {
    if (!state.allowAccess) throw new Error('이 메뉴에 접근할 권한이 없습니다.')
  },
  assertMenuEdit: async () => {
    if (!state.allowEdit) throw new Error('이 메뉴의 수정 권한이 없습니다.')
  },
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async () => state.workspaceUserId,
}))
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
}))

import { POST as naverSafePost } from '@/app/api/orders/naver-safe-import/route'
import {
  saveNormalizedOrdersForConnection,
  upsertClaim,
} from '@/lib/jobs/workers/order-collector'
import { upsertInquiries } from './inquiry-queries'
import { getClaims } from './claims-queries'
import { getCsTickets } from '@/lib/cs/queries'
import type { NaverSafeIngestReport } from './naver-safe-ingest'

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function makePostRequest(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/orders/naver-safe-import', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

// Pseudonymized PII tokens that must NEVER appear in any API response.
const PII_SENTINELS = [
  '가명주문자_갑',
  '가명수취인_을',
  '010-7777-8881',
  '010-7777-8882',
  '가명로 123번길 45',
  '비밀상세주소 101호',
  '가명문의원문_전화번호_010-9999-0001',
  '가명클레임사유_비밀메모_홍길동',
]

function assertNoPiiLeaked(payload: unknown) {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload)
  for (const sentinel of PII_SENTINELS) {
    expect(serialized).not.toContain(sentinel)
  }
}

run('Naver safe ingest PG18.6 restored DB integration verification', () => {
  const client = postgres(dbUrl!, { max: 10 })
  let workspaceUserId = ''
  let storeA: { id: string; store_alias: string; display_name: string }
  let storeB: { id: string; store_alias: string; display_name: string }

  const cleanupTestData = async () => {
    await client`DELETE FROM claims WHERE marketplace_claim_id LIKE ${`${TEST_PREFIX}%`}`
    await client`DELETE FROM inquiries WHERE marketplace_inquiry_id LIKE ${`${TEST_PREFIX}%`}`
    await client`DELETE FROM orders WHERE marketplace_order_id LIKE ${`${TEST_PREFIX}%`}`
  }

  const snapshotPreExistingHash = async () => {
    const existingOrders = await client`
      SELECT id, user_id, connection_id, marketplace_id, marketplace_order_id, status,
             buyer_name, buyer_phone, buyer_phone2, recipient_name, recipient_phone, recipient_phone2,
             shipping_address, ordered_at, total_amount, is_copy, marketplace_status, raw_data, updated_at
      FROM orders
      WHERE marketplace_order_id = ${`${TEST_PREFIX}EXISTING_ORD_1`}
      ORDER BY is_copy, id
    `
    const existingItems = await client`
      SELECT oi.id, oi.order_id, oi.marketplace_item_id, oi.product_name, oi.option_text, oi.quantity, oi.unit_price
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      WHERE o.marketplace_order_id = ${`${TEST_PREFIX}EXISTING_ORD_1`}
      ORDER BY oi.id
    `
    const existingClaims = await client`
      SELECT id, order_id, user_id, marketplace_id, marketplace_claim_id, claim_type, claim_status, reason, raw_data, updated_at
      FROM claims
      WHERE marketplace_claim_id = ${`${TEST_PREFIX}EXISTING_MANUAL_CLM_1`}
      ORDER BY id
    `
    const existingInquiries = await client`
      SELECT id, user_id, marketplace_id, marketplace_inquiry_id, marketplace_order_id, order_id,
             inquiry_type, question, answered_at, requested_at, raw_data, updated_at
      FROM inquiries
      WHERE marketplace_inquiry_id = ${`${TEST_PREFIX}EXISTING_MANUAL_INQ_1`}
         OR marketplace_id = 'funtastic-b2b'
      ORDER BY id
    `
    return sha256({ existingOrders, existingItems, existingClaims, existingInquiries })
  }

  beforeAll(async () => {
    state.db = drizzle(client, { schema })

    // Verify restored Aiven Naver connections exist and claims.order_id is nullable.
    const [colInfo] = await client`
      SELECT is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'claims' AND column_name = 'order_id'
    `
    expect(colInfo?.is_nullable).toBe('YES')

    const naverConns = await client<Array<{
      id: string
      user_id: string
      store_alias: string
      display_name: string
    }>>`
      SELECT id, user_id, store_alias, display_name
      FROM marketplace_connections
      WHERE marketplace_id = 'naver'
      ORDER BY store_alias
    `
    expect(naverConns.length).toBeGreaterThanOrEqual(2)
    workspaceUserId = naverConns[0].user_id
    storeA = naverConns[0]
    storeB = naverConns[1]
    state.workspaceUserId = workspaceUserId
    state.authUser = { id: workspaceUserId }

    await cleanupTestData()

    // Seed pre-existing records representing existing Naver order + manual-cs claim + manual inquiry.
    const [existingOrder] = await client<Array<{ id: string }>>`
      INSERT INTO orders (
        internal_no, user_id, connection_id, marketplace_id, marketplace_order_id,
        status, marketplace_status, buyer_name, buyer_phone2, recipient_name, recipient_phone2,
        shipping_address, ordered_at, total_amount, raw_data, collected_at, is_copy
      ) VALUES (
        'nvex0001', ${workspaceUserId}, ${storeA.id}, 'naver', ${`${TEST_PREFIX}EXISTING_ORD_1`},
        'confirmed', '발주확인', '기존주문자', '010-1111-2222', '기존수취인', '010-1111-3333',
        '{"zipCode":"06234","address1":"서울시 강남구 기존로 1","address2":"101호"}'::jsonb,
        '2026-12-19T01:00:00Z', '25000.00',
        ${JSON.stringify({ source: 'naver-api', storeAlias: storeA.store_alias })}::jsonb,
        '2026-12-19T01:05:00Z', false
      )
      RETURNING id
    `
    await client`
      INSERT INTO order_items (order_id, marketplace_item_id, product_name, option_text, quantity, unit_price)
      VALUES (${existingOrder.id}, ${`${TEST_PREFIX}EXISTING_PO_1`}, '기존상품', '기존옵션', 1, '25000.00')
    `
    await client`
      INSERT INTO claims (
        order_id, user_id, marketplace_id, marketplace_claim_id,
        claim_type, claim_status, reason, raw_data, requested_at
      ) VALUES (
        NULL, ${workspaceUserId}, 'naver', ${`${TEST_PREFIX}EXISTING_MANUAL_CLM_1`},
        'return', 'requested', '수기 클레임 원본',
        '{"source":"manual-cs","marketplaceOrderId":"NVSAFE_MANUAL_ORD"}'::jsonb,
        '2026-12-19T02:00:00Z'
      )
    `
    await client`
      INSERT INTO inquiries (
        user_id, marketplace_id, marketplace_inquiry_id, marketplace_order_id,
        inquiry_type, question, raw_data, requested_at
      ) VALUES (
        ${workspaceUserId}, 'naver', ${`${TEST_PREFIX}EXISTING_MANUAL_INQ_1`}, ${`${TEST_PREFIX}EXISTING_ORD_1`},
        'online', '수기 문의 원본',
        '{"source":"manual","originalText":"수기 문의 원본"}'::jsonb,
        '2026-12-19T03:00:00Z'
      )
    `
  })

  afterEach(() => {
    state.authUser = { id: workspaceUserId }
    state.allowAccess = true
    state.allowEdit = true
  })

  afterAll(async () => {
    await cleanupTestData()
    await client.end()
  })

  it('preserves 100% hash of existing Naver order, manual-cs claim, manual inquiry, and restored DB rows', async () => {
    const hashBefore = await snapshotPreExistingHash()

    const overlapPayload = {
      dryRun: false,
      store: storeA.store_alias,
      기간: '2026-12-18~2026-12-21',
      조건: '중복대조테스트',
      total: 3,
      rows: [
        {
          recordType: 'order',
          order_id: `${TEST_PREFIX}EXISTING_ORD_1`,
          product_order_id: `${TEST_PREFIX}EXISTING_PO_1`,
          productName: '변경시도상품',
          optionText: '변경시도옵션',
          quantity: 5,
          unitPrice: 99000,
          buyerName: '가명주문자_갑',
          buyerPhone: '010-7777-8881',
          recipientName: '가명수취인_을',
          recipientPhone: '010-7777-8882',
          shippingAddress: { zipCode: '06234', address1: '가명로 123번길 45', address2: '비밀상세주소 101호' },
          orderedAt: '2026-12-19 10:00:00',
          status: 'PAYED',
        },
        {
          recordType: 'claim',
          claimId: `${TEST_PREFIX}EXISTING_MANUAL_CLM_1`,
          order_id: `${TEST_PREFIX}EXISTING_ORD_1`,
          product_order_id: `${TEST_PREFIX}EXISTING_PO_1`,
          status: '반품완료',
          requestedAt: '2026-12-19 11:00:00',
          reason: '가명클레임사유_비밀메모_홍길동',
        },
        {
          recordType: 'inquiry',
          marketplaceInquiryId: `${TEST_PREFIX}EXISTING_MANUAL_INQ_1`,
          order_id: `${TEST_PREFIX}EXISTING_ORD_1`,
          inquiryType: 'online',
          question: '가명문의원문_전화번호_010-9999-0001',
          requestedAt: '2026-12-19 12:00:00',
        },
      ],
    }

    const dryRes = await naverSafePost(makePostRequest({ ...overlapPayload, dryRun: true }))
    expect(dryRes.status).toBe(200)
    const dryReport = (await dryRes.json()) as NaverSafeIngestReport
    assertNoPiiLeaked(dryReport)
    expect(dryReport.summary.readyToInsert.total).toBe(0)
    expect(dryReport.summary.skippedExisting.total).toBe(3)
    expect(dryReport.summary.inserted.total).toBe(0)

    const commitRes = await naverSafePost(makePostRequest(overlapPayload))
    expect(commitRes.status).toBe(200)
    const commitReport = (await commitRes.json()) as NaverSafeIngestReport
    assertNoPiiLeaked(commitReport)
    expect(commitReport.summary.inserted.total).toBe(0)
    expect(commitReport.summary.skippedExisting.total).toBe(3)

    const hashAfter = await snapshotPreExistingHash()
    expect(hashAfter).toBe(hashBefore)
  })

  it('inserts 0 rows and holds 100% on incomplete orders, ID-less claims/inquiries, conflicting statuses, unidentified store, and cross-store collisions', async () => {
    const hashBefore = await snapshotPreExistingHash()
    const [countsBefore] = await client`
      SELECT
        (SELECT count(*)::int FROM orders WHERE marketplace_id = 'naver') AS orders,
        (SELECT count(*)::int FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.marketplace_id = 'naver') AS items,
        (SELECT count(*)::int FROM claims WHERE marketplace_id = 'naver') AS claims,
        (SELECT count(*)::int FROM inquiries WHERE marketplace_id = 'naver') AS inquiries
    `

    const badBatches = {
      dryRun: false,
      batches: [
        {
          store: storeA.store_alias,
          기간: '2026-12-20~2026-12-21',
          조건: '불완전/상충 테스트',
          total: 7,
          rows: [
            // 1. Order missing option, unitPrice=0, missing address/phones/orderedAt
            {
              recordType: 'order',
              order_id: `${TEST_PREFIX}INCOMPLETE_ORD_1`,
              product_order_id: `${TEST_PREFIX}INCOMPLETE_PO_1`,
              productName: '불완전상품',
              quantity: 1,
              unitPrice: 0,
              buyerName: '가명주문자_갑',
              status: 'PAYED',
            },
            // 2. Claim without claimId (must NOT generate synthetic ID)
            {
              order_id: `${TEST_PREFIX}NOID_ORD_1`,
              product_order_id: `${TEST_PREFIX}NOID_PO_1`,
              status: '반품완료',
              requestedAt: '2026-12-20 10:00:00',
              reason: '가명클레임사유_비밀메모_홍길동',
            },
            // 3 & 4. Conflicting claim statuses on SAME product_order_id (반품완료 vs 취소완료)
            // Even with distinct claimIds and timestamps, NEVER guess latest!
            {
              recordType: 'claim',
              claimId: `${TEST_PREFIX}CONFLICT_CLM_A`,
              order_id: `${TEST_PREFIX}CONFLICT_ORD_1`,
              product_order_id: `${TEST_PREFIX}CONFLICT_PO_1`,
              status: '반품완료',
              requestedAt: '2026-12-20 10:00:00',
            },
            {
              recordType: 'claim',
              claimId: `${TEST_PREFIX}CONFLICT_CLM_B`,
              order_id: `${TEST_PREFIX}CONFLICT_ORD_1`,
              product_order_id: `${TEST_PREFIX}CONFLICT_PO_1`,
              status: '취소완료',
              requestedAt: '2026-12-20 11:00:00',
            },
            // 5. Inquiry without marketplaceInquiryId
            {
              recordType: 'inquiry',
              inquiryType: 'online',
              question: '가명문의원문_전화번호_010-9999-0001',
              requestedAt: '2026-12-20 12:00:00',
            },
            // 6. Inquiry without question content
            {
              recordType: 'inquiry',
              marketplaceInquiryId: `${TEST_PREFIX}INCOMPLETE_INQ_1`,
              inquiryType: 'online',
              requestedAt: '2026-12-20 12:05:00',
            },
            // 7. Cross-store collision (store A side)
            {
              recordType: 'order',
              order_id: `${TEST_PREFIX}CROSS_STORE_ORD_1`,
              product_order_id: `${TEST_PREFIX}CROSS_STORE_PO_1`,
              productName: '교차스토어상품',
              optionText: '옵션1',
              quantity: 1,
              unitPrice: 12000,
              buyerName: '가명주문자_갑',
              buyerPhone: '010-7777-8881',
              recipientName: '가명수취인_을',
              recipientPhone: '010-7777-8882',
              shippingAddress: { zipCode: '06234', address1: '가명로 123번길 45', address2: '비밀상세주소 101호' },
              orderedAt: '2026-12-20 13:00:00',
              status: 'PAYED',
            },
          ],
        },
        {
          // Cross-store collision (store B side)
          store: storeB.store_alias,
          기간: '2026-12-20~2026-12-21',
          total: 1,
          rows: [
            {
              recordType: 'order',
              order_id: `${TEST_PREFIX}CROSS_STORE_ORD_1`,
              product_order_id: `${TEST_PREFIX}CROSS_STORE_PO_1`,
              productName: '교차스토어상품',
              optionText: '옵션1',
              quantity: 1,
              unitPrice: 12000,
              buyerName: '가명주문자_갑',
              buyerPhone: '010-7777-8881',
              recipientName: '가명수취인_을',
              recipientPhone: '010-7777-8882',
              shippingAddress: { zipCode: '06234', address1: '가명로 123번길 45', address2: '비밀상세주소 101호' },
              orderedAt: '2026-12-20 13:00:00',
              status: 'PAYED',
            },
          ],
        },
        {
          // Unidentified store
          store: '미등록네이버스토어_UNKNOWN',
          기간: '2026-12-20~2026-12-21',
          total: 1,
          rows: [
            {
              recordType: 'order',
              order_id: `${TEST_PREFIX}UNKNOWN_STORE_ORD_1`,
              product_order_id: `${TEST_PREFIX}UNKNOWN_STORE_PO_1`,
              productName: '미등록스토어상품',
              optionText: '옵션1',
              quantity: 1,
              unitPrice: 15000,
              buyerName: '가명주문자_갑',
              buyerPhone: '010-7777-8881',
              recipientName: '가명수취인_을',
              recipientPhone: '010-7777-8882',
              shippingAddress: { zipCode: '06234', address1: '가명로 123번길 45' },
              orderedAt: '2026-12-20 14:00:00',
              status: 'PAYED',
            },
          ],
        },
      ],
    }

    const res = await naverSafePost(makePostRequest(badBatches))
    expect(res.status).toBe(200)
    const report = (await res.json()) as NaverSafeIngestReport
    assertNoPiiLeaked(report)

    expect(report.summary.readyToInsert.total).toBe(0)
    expect(report.summary.inserted.total).toBe(0)
    expect(report.summary.heldInsufficientData.total).toBe(4)
    expect(report.summary.heldConflicts.total).toBe(5)
    expect(report.heldItems).toHaveLength(9)
    expect(report.heldItems.filter((h) => h.category === 'conflict')).toHaveLength(5)
    expect(report.heldItems.filter((h) => h.category === 'insufficient_data')).toHaveLength(4)

    // Verify conflict reasons explicitly
    expect(report.heldConflicts.some((h) => h.reasonCode === 'CONFLICTING_PRODUCT_ORDER_CLAIM_STATUS')).toBe(true)
    expect(report.heldConflicts.some((h) => h.reasonCode === 'CROSS_STORE_ORDER_CONFLICT')).toBe(true)
    expect(report.heldConflicts.some((h) => h.reasonCode === 'UNIDENTIFIED_STORE')).toBe(true)

    // Verify insufficient missing fields explicitly
    const incompleteOrder = report.heldInsufficientData.find((h) => h.orderId === `${TEST_PREFIX}INCOMPLETE_ORD_1`)
    expect(incompleteOrder?.missingFields).toEqual(
      expect.arrayContaining(['optionText', 'unitPrice', 'buyerPhone', 'recipientName', 'recipientPhone', 'shippingAddress.zipCode', 'shippingAddress.address1', 'orderedAt']),
    )
    const noIdClaim = report.heldInsufficientData.find((h) => h.productOrderIds.includes(`${TEST_PREFIX}NOID_PO_1`))
    expect(noIdClaim?.missingFields).toContain('claimId')

    const [countsAfter] = await client`
      SELECT
        (SELECT count(*)::int FROM orders WHERE marketplace_id = 'naver') AS orders,
        (SELECT count(*)::int FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.marketplace_id = 'naver') AS items,
        (SELECT count(*)::int FROM claims WHERE marketplace_id = 'naver') AS claims,
        (SELECT count(*)::int FROM inquiries WHERE marketplace_id = 'naver') AS inquiries
    `
    expect(countsAfter).toEqual(countsBefore)
    expect(await snapshotPreExistingHash()).toBe(hashBefore)
  })

  it('matches dryRun with insert-only commit for complete pseudonymized multi-item orders, linked/unlinked claims, and inquiries, then 100% skips re-submission and protects against collector overwrites', async () => {
    const newOrderId = `${TEST_PREFIX}NEW_MULTI_ORD_1`
    const po1 = `${TEST_PREFIX}NEW_MULTI_PO_1`
    const po2 = `${TEST_PREFIX}NEW_MULTI_PO_2`
    const linkedClaimId = `${TEST_PREFIX}NEW_LINKED_CLM_1`
    const unlinkedClaimId = `${TEST_PREFIX}NEW_UNLINKED_CLM_1`
    const newInquiryId = `${TEST_PREFIX}NEW_INQ_1`

    const validPayload = {
      store: storeA.display_name,
      기간: { from: '2026-12-20', to: '2026-12-21' },
      조건: '완전가명신규테스트',
      total: 5,
      rows: [
        {
          recordType: 'order',
          order_id: newOrderId,
          product_order_id: po1,
          productName: '가명 멀티상품 A',
          optionText: '블랙 / M',
          quantity: 2,
          unitPrice: 15000,
          shippingFee: 3000,
          buyerName: '가명주문자_갑',
          buyerPhone: '010-7777-8881',
          recipientName: '가명수취인_을',
          recipientPhone: '010-7777-8882',
          shippingAddress: { zipCode: '06234', address1: '가명로 123번길 45', address2: '비밀상세주소 101호' },
          orderedAt: '2026-12-20 15:30:00',
          status: 'PAYED',
        },
        {
          recordType: 'order',
          order_id: newOrderId,
          product_order_id: po2,
          productName: '가명 멀티상품 B',
          optionText: '화이트 / L',
          quantity: 1,
          unitPrice: 22000,
          shippingFee: 0,
          buyerName: '가명주문자_갑',
          buyerPhone: '010-7777-8881',
          recipientName: '가명수취인_을',
          recipientPhone: '010-7777-8882',
          shippingAddress: { zipCode: '06234', address1: '가명로 123번길 45', address2: '비밀상세주소 101호' },
          orderedAt: '2026-12-20 15:30:00',
          status: 'PAYED',
        },
        {
          recordType: 'claim',
          claimId: linkedClaimId,
          order_id: newOrderId,
          product_order_id: po2,
          status: '반품요청',
          requestedAt: '2026-12-21 09:00:00',
          reason: '가명클레임사유_비밀메모_홍길동',
        },
        {
          recordType: 'claim',
          claimId: unlinkedClaimId,
          order_id: `${TEST_PREFIX}UNLINKED_ORD_ONLY`,
          product_order_id: `${TEST_PREFIX}UNLINKED_PO_ONLY`,
          status: '교환요청',
          requestedAt: '2026-12-21 09:30:00',
          reason: '가명클레임사유_비밀메모_홍길동',
        },
        {
          recordType: 'inquiry',
          marketplaceInquiryId: newInquiryId,
          order_id: newOrderId,
          inquiryType: '상품문의',
          question: '가명문의원문_전화번호_010-9999-0001',
          requestedAt: '2026-12-21 10:00:00',
        },
      ],
    }

    // 1. dryRun: true -> 0 writes, exact preview counts
    const dryRes = await naverSafePost(makePostRequest({ ...validPayload, dryRun: true }))
    expect(dryRes.status).toBe(200)
    const dryReport = (await dryRes.json()) as NaverSafeIngestReport
    assertNoPiiLeaked(dryReport)
    expect(dryReport.dryRun).toBe(true)
    expect(dryReport.stores[0].resolutionStatus).toBe('resolved')
    expect(dryReport.stores[0].resolvedConnectionId).toBe(storeA.id)
    expect(dryReport.summary.readyToInsert).toEqual({
      total: 4,
      orders: 1,
      orderItems: 2,
      claims: 2,
      inquiries: 1,
    })
    expect(dryReport.summary.inserted.total).toBe(0)

    const [dryOrderCount] = await client`SELECT count(*)::int AS n FROM orders WHERE marketplace_order_id = ${newOrderId}`
    expect(dryOrderCount.n).toBe(0)

    // 2. dryRun: false -> atomic insert-only matching dryRun 1:1
    const commitRes = await naverSafePost(makePostRequest({ ...validPayload, dryRun: false }))
    expect(commitRes.status).toBe(200)
    const commitReport = (await commitRes.json()) as NaverSafeIngestReport
    assertNoPiiLeaked(commitReport)
    expect(commitReport.summary.inserted).toEqual({
      total: 4,
      orders: 1,
      orderItems: 2,
      splitOrderCopies: 1,
      claims: 2,
      inquiries: 1,
    })

    // Verify DB storage: 1 base (is_copy=false) + 1 copy (is_copy=true), 2 order_items, linked & unlinked claims, inquiry
    const savedOrders = await client`
      SELECT id, is_copy, connection_id, status, total_amount, raw_data, updated_at
      FROM orders
      WHERE marketplace_id = 'naver' AND marketplace_order_id = ${newOrderId}
      ORDER BY is_copy, id
    `
    expect(savedOrders).toHaveLength(2)
    expect(savedOrders[0].is_copy).toBe(false)
    expect(savedOrders[1].is_copy).toBe(true)
    expect(savedOrders[0].connection_id).toBe(storeA.id)
    expect(savedOrders[1].connection_id).toBe(storeA.id)
    expect(savedOrders[0].raw_data).toMatchObject({ source: 'naver-safe-import', naverSafeProtected: true })
    expect(savedOrders[1].raw_data).toMatchObject({ source: 'naver-safe-import', naverSafeProtected: true })

    const savedItems = await client`
      SELECT oi.order_id, oi.marketplace_item_id, oi.product_name, oi.option_text, oi.quantity, oi.unit_price
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      WHERE o.marketplace_order_id = ${newOrderId}
      ORDER BY oi.marketplace_item_id
    `
    expect(savedItems).toHaveLength(2)
    expect(savedItems.map((i) => i.marketplace_item_id)).toEqual([po1, po2])

    const savedClaims = await client`
      SELECT id, order_id, marketplace_claim_id, claim_type, claim_status, reason, raw_data, updated_at
      FROM claims
      WHERE marketplace_claim_id IN (${linkedClaimId}, ${unlinkedClaimId})
      ORDER BY marketplace_claim_id
    `
    expect(savedClaims).toHaveLength(2)
    const linkedClaimRow = savedClaims.find((c) => c.marketplace_claim_id === linkedClaimId)!
    const unlinkedClaimRow = savedClaims.find((c) => c.marketplace_claim_id === unlinkedClaimId)!
    expect(linkedClaimRow.order_id).toBe(savedOrders[1].id) // Linked to po2's split order row
    expect(unlinkedClaimRow.order_id).toBeNull() // Nullable order_id preserved!

    // Verify unlinked & linked claims are readable in getClaims & getCsTickets without errors
    const claimList = await getClaims(workspaceUserId, { pageSize: 100 })
    expect(claimList.claims.some((c) => c.marketplaceClaimId === unlinkedClaimId && c.orderId === null)).toBe(true)
    const csTickets = await getCsTickets(workspaceUserId, { pageSize: 100 })
    expect(csTickets.tickets.some((t) => t.source === 'inquiry' && t.marketplaceReferenceId === newInquiryId)).toBe(true)

    const savedInquiries = await client`
      SELECT id, order_id, marketplace_inquiry_id, question, answered_at, raw_data, updated_at
      FROM inquiries
      WHERE marketplace_inquiry_id = ${newInquiryId}
    `
    expect(savedInquiries).toHaveLength(1)
    expect(savedInquiries[0].order_id).toBe(savedOrders[0].id)

    const insertedSnapshotBefore = sha256({ savedOrders, savedItems, savedClaims, savedInquiries })

    // 3. Re-submit the exact same payload -> 100% skip, 0 inserted
    const retryRes = await naverSafePost(makePostRequest({ ...validPayload, dryRun: false }))
    expect(retryRes.status).toBe(200)
    const retryReport = (await retryRes.json()) as NaverSafeIngestReport
    assertNoPiiLeaked(retryReport)
    expect(retryReport.summary.inserted.total).toBe(0)
    expect(retryReport.summary.skippedExisting.total).toBe(4)

    // 4. Existing collector paths (order-collector + upsertClaim + upsertInquiries) MUST NOT overwrite naver-safe-import rows!
    const collectorResult = await saveNormalizedOrdersForConnection({
      marketplaceId: 'naver',
      connectionId: storeA.id,
      userId: workspaceUserId,
      normalizedOrders: [
        {
          marketplaceOrderId: newOrderId,
          marketplaceId: 'naver',
          marketplaceStatus: 'DELIVERED',
          status: 'delivered',
          buyerName: '수집기덮어쓰기주문자',
          buyerPhone: '010-0000-0000',
          recipientName: '수집기덮어쓰기수취인',
          recipientPhone: '010-0000-0000',
          shippingAddress: { zipCode: '99999', address1: '덮어쓰기 주소' },
          items: [
            {
              marketplaceItemId: po1,
              productName: '수집기덮어쓰기상품',
              optionText: '덮어쓰기옵션',
              quantity: 99,
              unitPrice: 1,
            },
          ],
          orderedAt: new Date('2026-12-20T06:30:00Z'),
          totalAmount: 99,
          rawData: { source: 'naver-api-recollect' },
        },
      ],
    })
    expect(collectorResult.ordersCollected).toBe(0)
    expect(collectorResult.ordersSkipped).toBe(1)

    expect(
      await upsertClaim(
        {
          marketplaceClaimId: linkedClaimId,
          marketplaceId: 'naver',
          marketplaceOrderId: newOrderId,
          claimType: 'return',
          claimStatus: 'completed',
          reason: '수집기 클레임 덮어쓰기',
          requestedAt: new Date('2026-12-21T01:00:00Z'),
          rawData: { remote: true },
        },
        workspaceUserId,
      ),
    ).toBe(false)

    expect(
      await upsertInquiries(workspaceUserId, 'naver', [
        {
          marketplaceId: 'naver',
          marketplaceInquiryId: newInquiryId,
          marketplaceOrderId: newOrderId,
          inquiryType: 'online',
          question: '수집기 문의 덮어쓰기',
          answeredAt: new Date('2026-12-22T00:00:00Z'),
          requestedAt: new Date('2026-12-21T01:00:00Z'),
          rawData: { remote: true },
        },
      ]),
    ).toEqual({ inserted: 0, updated: 0 })

    // Re-read everything and verify 100% hash equality & zero orphan is_copy rows!
    const savedOrdersAfter = await client`
      SELECT id, is_copy, connection_id, status, total_amount, raw_data, updated_at
      FROM orders
      WHERE marketplace_id = 'naver' AND marketplace_order_id = ${newOrderId}
      ORDER BY is_copy, id
    `
    const savedItemsAfter = await client`
      SELECT oi.order_id, oi.marketplace_item_id, oi.product_name, oi.option_text, oi.quantity, oi.unit_price
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      WHERE o.marketplace_order_id = ${newOrderId}
      ORDER BY oi.marketplace_item_id
    `
    const savedClaimsAfter = await client`
      SELECT id, order_id, marketplace_claim_id, claim_type, claim_status, reason, raw_data, updated_at
      FROM claims
      WHERE marketplace_claim_id IN (${linkedClaimId}, ${unlinkedClaimId})
      ORDER BY marketplace_claim_id
    `
    const savedInquiriesAfter = await client`
      SELECT id, order_id, marketplace_inquiry_id, question, answered_at, raw_data, updated_at
      FROM inquiries
      WHERE marketplace_inquiry_id = ${newInquiryId}
    `
    expect(
      sha256({
        savedOrders: savedOrdersAfter,
        savedItems: savedItemsAfter,
        savedClaims: savedClaimsAfter,
        savedInquiries: savedInquiriesAfter,
      }),
    ).toBe(insertedSnapshotBefore)
  })

  it('handles parallel concurrent safe-import and collector race without duplicates or orphan is_copy rows', async () => {
    const concOrderId = `${TEST_PREFIX}CONC_ORD_1`
    const concPo1 = `${TEST_PREFIX}CONC_PO_1`
    const concPo2 = `${TEST_PREFIX}CONC_PO_2`
    const concClaimId = `${TEST_PREFIX}CONC_CLM_1`
    const concInqId = `${TEST_PREFIX}CONC_INQ_1`

    const concurrentPayload = {
      dryRun: false,
      store: storeB.store_alias,
      기간: '2026-12-21~2026-12-21',
      total: 4,
      rows: [
        {
          recordType: 'order',
          order_id: concOrderId,
          product_order_id: concPo1,
          productName: '동시성상품 A',
          optionText: '레드',
          quantity: 1,
          unitPrice: 10000,
          buyerName: '가명주문자_갑',
          buyerPhone: '010-7777-8881',
          recipientName: '가명수취인_을',
          recipientPhone: '010-7777-8882',
          shippingAddress: { zipCode: '06234', address1: '가명로 123번길 45', address2: '비밀상세주소 101호' },
          orderedAt: '2026-12-21 11:00:00',
          status: 'PAYED',
        },
        {
          recordType: 'order',
          order_id: concOrderId,
          product_order_id: concPo2,
          productName: '동시성상품 B',
          optionText: '블루',
          quantity: 1,
          unitPrice: 20000,
          buyerName: '가명주문자_갑',
          buyerPhone: '010-7777-8881',
          recipientName: '가명수취인_을',
          recipientPhone: '010-7777-8882',
          shippingAddress: { zipCode: '06234', address1: '가명로 123번길 45', address2: '비밀상세주소 101호' },
          orderedAt: '2026-12-21 11:00:00',
          status: 'PAYED',
        },
        {
          recordType: 'claim',
          claimId: concClaimId,
          order_id: concOrderId,
          product_order_id: concPo1,
          status: '취소요청',
          requestedAt: '2026-12-21 11:30:00',
        },
        {
          recordType: 'inquiry',
          marketplaceInquiryId: concInqId,
          order_id: concOrderId,
          inquiryType: 'online',
          question: '가명문의원문_전화번호_010-9999-0001',
          requestedAt: '2026-12-21 11:45:00',
        },
      ],
    }

    // 6x parallel safe-import requests
    const responses = await Promise.all(
      Array.from({ length: 6 }, () => naverSafePost(makePostRequest(concurrentPayload))),
    )
    const reports = await Promise.all(
      responses.map(async (res) => {
        expect(res.status).toBe(200)
        const json = (await res.json()) as NaverSafeIngestReport
        assertNoPiiLeaked(json)
        return json
      }),
    )

    expect(reports.reduce((s, r) => s + r.summary.inserted.orders, 0)).toBe(1)
    expect(reports.reduce((s, r) => s + r.summary.inserted.claims, 0)).toBe(1)
    expect(reports.reduce((s, r) => s + r.summary.inserted.inquiries, 0)).toBe(1)

    const [orderCounts] = await client`
      SELECT
        count(*) FILTER (WHERE is_copy = false)::int AS base_cnt,
        count(*) FILTER (WHERE is_copy = true)::int AS copy_cnt
      FROM orders
      WHERE marketplace_id = 'naver' AND marketplace_order_id = ${concOrderId}
    `
    expect(orderCounts).toEqual({ base_cnt: 1, copy_cnt: 1 })

    // Direct head-to-head race between safe-import and order-collector on a brand new order
    const raceOrderId = `${TEST_PREFIX}RACE_ORD_1`
    const racePo1 = `${TEST_PREFIX}RACE_PO_1`
    const racePo2 = `${TEST_PREFIX}RACE_PO_2`

    const [safeRes, collectorRes] = await Promise.all([
      naverSafePost(
        makePostRequest({
          dryRun: false,
          store: storeA.store_alias,
          rows: [
            {
              recordType: 'order',
              order_id: raceOrderId,
              product_order_id: racePo1,
              productName: '경쟁상품 1',
              optionText: '옵션 1',
              quantity: 1,
              unitPrice: 11000,
              buyerName: '가명주문자_갑',
              buyerPhone: '010-7777-8881',
              recipientName: '가명수취인_을',
              recipientPhone: '010-7777-8882',
              shippingAddress: { zipCode: '06234', address1: '가명로 123번길 45' },
              orderedAt: '2026-12-21 12:00:00',
              status: 'PAYED',
            },
            {
              recordType: 'order',
              order_id: raceOrderId,
              product_order_id: racePo2,
              productName: '경쟁상품 2',
              optionText: '옵션 2',
              quantity: 1,
              unitPrice: 12000,
              buyerName: '가명주문자_갑',
              buyerPhone: '010-7777-8881',
              recipientName: '가명수취인_을',
              recipientPhone: '010-7777-8882',
              shippingAddress: { zipCode: '06234', address1: '가명로 123번길 45' },
              orderedAt: '2026-12-21 12:00:00',
              status: 'PAYED',
            },
          ],
        }),
      ),
      saveNormalizedOrdersForConnection({
        marketplaceId: 'naver',
        connectionId: storeA.id,
        userId: workspaceUserId,
        normalizedOrders: [
          {
            marketplaceOrderId: raceOrderId,
            marketplaceId: 'naver',
            marketplaceStatus: 'PAYED',
            status: 'new',
            buyerName: '수집기주문자',
            buyerPhone: '010-2222-3333',
            recipientName: '수집기수취인',
            recipientPhone: '010-2222-3333',
            shippingAddress: { zipCode: '06234', address1: '수집기 주소' },
            items: [
              { marketplaceItemId: racePo1, productName: '경쟁상품 1', optionText: '옵션 1', quantity: 1, unitPrice: 11000 },
              { marketplaceItemId: racePo2, productName: '경쟁상품 2', optionText: '옵션 2', quantity: 1, unitPrice: 12000 },
            ],
            orderedAt: new Date('2026-12-21T03:00:00Z'),
            totalAmount: 23000,
            rawData: { source: 'naver-api' },
          },
        ],
      }),
    ])
    expect(safeRes.status).toBe(200)
    const safeRaceReport = (await safeRes.json()) as NaverSafeIngestReport
    assertNoPiiLeaked(safeRaceReport)

    // Whichever writer won the global advisory lock, the DB must have strictly 1 base + 1 copy + 2 items (no orphans!)
    const [raceCounts] = await client`
      SELECT
        count(*) FILTER (WHERE is_copy = false)::int AS base_cnt,
        count(*) FILTER (WHERE is_copy = true)::int AS copy_cnt
      FROM orders
      WHERE marketplace_id = 'naver' AND marketplace_order_id = ${raceOrderId}
    `
    const [raceItemCount] = await client`
      SELECT count(*)::int AS item_cnt
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      WHERE o.marketplace_id = 'naver' AND o.marketplace_order_id = ${raceOrderId}
    `
    expect(raceCounts).toEqual({ base_cnt: 1, copy_cnt: 1 })
    expect(raceItemCount.item_cnt).toBe(2)
    // Exactly one writer won cleanly (either safe-import inserted & collector skipped, or collector won & safe-import skipped)
    expect(safeRaceReport.summary.inserted.orders + collectorRes.ordersCollected).toBe(1)
  })

  it('enforces 401/403 authentication and edit permissions with zero DB writes', async () => {
    const authOrderId = `${TEST_PREFIX}AUTH_BLOCKED_ORD_1`
    const payload = {
      dryRun: false,
      store: storeA.store_alias,
      rows: [
        {
          recordType: 'order',
          order_id: authOrderId,
          product_order_id: `${TEST_PREFIX}AUTH_BLOCKED_PO_1`,
          productName: '권한차단상품',
          optionText: '옵션',
          quantity: 1,
          unitPrice: 10000,
          buyerName: '가명주문자_갑',
          buyerPhone: '010-7777-8881',
          recipientName: '가명수취인_을',
          recipientPhone: '010-7777-8882',
          shippingAddress: { zipCode: '06234', address1: '가명로 123번길 45' },
          orderedAt: '2026-12-21 15:00:00',
          status: 'PAYED',
        },
      ],
    }

    state.authUser = null
    const res401 = await naverSafePost(makePostRequest(payload))
    expect(res401.status).toBe(401)

    state.authUser = { id: workspaceUserId }
    state.allowEdit = false
    const res403 = await naverSafePost(makePostRequest(payload))
    expect(res403.status).toBe(403)

    const [blockedCount] = await client`
      SELECT count(*)::int AS n FROM orders WHERE marketplace_order_id = ${authOrderId}
    `
    expect(blockedCount.n).toBe(0)
  })

  it('handles real Naver bot row shape, keeps status=new for delivered orders, blocks PO claim collisions by marketplace_claim_id, and holds ambiguous-store orders without PII leaks', async () => {
    const botOrderId = `${TEST_PREFIX}BOT_INCOMPLETE_ORD_1`
    const botPoId = `${TEST_PREFIX}BOT_INCOMPLETE_PO_1`
    const deliveredOrderId = `${TEST_PREFIX}NEW_DELIVERED_ORD_1`
    const deliveredPoId = `${TEST_PREFIX}NEW_DELIVERED_PO_1`
    const existingApiClaimPo = `${TEST_PREFIX}API_CLAIM_PO_1`
    const ambiguousStoreOrderId = `${TEST_PREFIX}AMBIG_STORE_ORD_1`
    const ambiguousStorePoId = `${TEST_PREFIX}AMBIG_STORE_PO_1`

    // Seed an existing claim created in NaverAdapter.getClaimsOrders style (marketplace_claim_id = productOrderId, no rawData.productOrderId)
    await client`
      INSERT INTO claims (
        order_id, user_id, marketplace_id, marketplace_claim_id,
        claim_type, claim_status, reason, raw_data, requested_at
      ) VALUES (
        NULL, ${workspaceUserId}, 'naver', ${existingApiClaimPo},
        'return', 'requested', '기존 API 클레임',
        '{"source":"naver-api"}'::jsonb,
        '2026-12-20T01:00:00Z'
      )
    `
    // Seed an existing Naver order with NULL connection_id and no storeAlias in raw_data (ambiguous store)
    const [ambigOrder] = await client<Array<{ id: string }>>`
      INSERT INTO orders (
        internal_no, user_id, connection_id, marketplace_id, marketplace_order_id,
        status, marketplace_status, buyer_name, buyer_phone2, recipient_name, recipient_phone2,
        shipping_address, ordered_at, total_amount, raw_data, collected_at, is_copy
      ) VALUES (
        'nvamb001', ${workspaceUserId}, NULL, 'naver', ${ambiguousStoreOrderId},
        'new', '결제완료', '모호주문자', '010-1234-0001', '모호수취인', '010-1234-0002',
        '{"zipCode":"06234","address1":"서울시 모호로 1","address2":""}'::jsonb,
        '2026-12-20T02:00:00Z', '10000.00',
        '{"source":"legacy-excel"}'::jsonb,
        '2026-12-20T02:05:00Z', false
      )
      RETURNING id
    `
    await client`
      INSERT INTO order_items (order_id, marketplace_item_id, product_name, option_text, quantity, unit_price)
      VALUES (${ambigOrder.id}, ${ambiguousStorePoId}, '모호상품', '모호옵션', 1, '10000.00')
    `

    const res = await naverSafePost(
      makePostRequest({
        dryRun: false,
        store: storeA.store_alias,
        기간: '2026-12-20~2026-12-22',
        조건: '전체주문',
        rows: [
          // 1. Real Naver bot incomplete order row (has claim_status: '' -> must classify as 'order', heldInsufficientData)
          {
            product_order_id: botPoId,
            order_id: botOrderId,
            ordered_at: '2026-12-20 10:00:00',
            status: '배송완료',
            claim_status: '',
            product_id: '123456',
            quantity: 1,
          },
          // 2. Complete new order whose marketplace status is '배송완료' -> MUST be inserted with status='new'
          {
            product_order_id: deliveredPoId,
            order_id: deliveredOrderId,
            ordered_at: '2026-12-20 11:00:00',
            status: '배송완료',
            claim_status: '',
            productName: '가명 배송완료 신규상품',
            optionText: '기본옵션',
            quantity: 1,
            unitPrice: 18000,
            buyerName: '가명주문자_갑',
            buyerPhone: '010-7777-8881',
            recipientName: '가명수취인_을',
            recipientPhone: '010-7777-8882',
            shippingAddress: { zipCode: '06234', address1: '가명로 123번길 45' },
          },
          // 3. New claim with distinct claimId targeting existingApiClaimPo -> MUST hold (EXISTING_PRODUCT_ORDER_CLAIM_CONFLICT)
          {
            recordType: 'claim',
            claimId: `${TEST_PREFIX}NEW_CLM_DUP_PO`,
            order_id: `${TEST_PREFIX}SOME_ORD_1`,
            product_order_id: existingApiClaimPo,
            status: '반품요청',
            requestedAt: '2026-12-20 12:00:00',
          },
          // 4. Order colliding with store-ambiguous existing order -> MUST hold as conflict (not silently skip)
          {
            recordType: 'order',
            order_id: ambiguousStoreOrderId,
            product_order_id: ambiguousStorePoId,
            productName: '모호충돌상품',
            optionText: '모호옵션',
            quantity: 1,
            unitPrice: 10000,
            buyerName: '가명주문자_갑',
            buyerPhone: '010-7777-8881',
            recipientName: '가명수취인_을',
            recipientPhone: '010-7777-8882',
            shippingAddress: { zipCode: '06234', address1: '가명로 123번길 45' },
            orderedAt: '2026-12-20 11:00:00',
            status: 'PAYED',
          },
          // 5. New claim referencing store-ambiguous existing order -> inserted with order_id = NULL (no unverified link)
          {
            recordType: 'claim',
            claimId: `${TEST_PREFIX}CLM_FOR_AMBIG_ORD`,
            order_id: ambiguousStoreOrderId,
            product_order_id: ambiguousStorePoId,
            status: '취소요청',
            requestedAt: '2026-12-20 13:00:00',
          },
          // 6. Row store mismatch containing PII sentinel -> must hold and NOT echo raw PII
          {
            recordType: 'order',
            store: '가명주문자_갑 010-7777-8881',
            order_id: `${TEST_PREFIX}PII_STORE_ORD`,
            product_order_id: `${TEST_PREFIX}PII_STORE_PO`,
            status: 'PAYED',
          },
        ],
      }),
    )
    expect(res.status).toBe(200)
    const report = (await res.json()) as NaverSafeIngestReport
    assertNoPiiLeaked(report)

    const botHeld = report.heldInsufficientData.find((h) => h.orderId === botOrderId)
    expect(botHeld?.entityType).toBe('order')
    expect(botHeld?.reasonCode).toBe('INSUFFICIENT_ORDER_DATA')

    expect(
      report.heldConflicts.some(
        (h) => h.claimId === `${TEST_PREFIX}NEW_CLM_DUP_PO` && h.reasonCode === 'EXISTING_PRODUCT_ORDER_CLAIM_CONFLICT',
      ),
    ).toBe(true)
    expect(
      report.heldConflicts.some(
        (h) => h.orderId === ambiguousStoreOrderId && h.reasonCode === 'EXISTING_ORDER_STORE_OR_WORKSPACE_CONFLICT',
      ),
    ).toBe(true)
    expect(
      report.heldConflicts.some(
        (h) => h.orderId === `${TEST_PREFIX}PII_STORE_ORD` && h.reasonCode === 'ROW_STORE_MISMATCH',
      ),
    ).toBe(true)

    // Verify deliveredOrderId was inserted with status='new' and marketplace_status='배송완료'
    const [savedDelivered] = await client`
      SELECT status, marketplace_status, marketplace_collection_status
      FROM orders
      WHERE marketplace_id = 'naver' AND marketplace_order_id = ${deliveredOrderId}
    `
    expect(savedDelivered).toEqual({
      status: 'new',
      marketplace_status: '배송완료',
      marketplace_collection_status: 'delivered',
    })

    // Verify claim referencing store-ambiguous existing order has order_id = NULL
    const [savedAmbigClaim] = await client`
      SELECT order_id
      FROM claims
      WHERE marketplace_id = 'naver' AND marketplace_claim_id = ${`${TEST_PREFIX}CLM_FOR_AMBIG_ORD`}
    `
    expect(savedAmbigClaim?.order_id).toBeNull()
  })
})
