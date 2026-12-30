import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { asc, eq, getTableColumns, getTableName } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'

const state = vi.hoisted(() => ({
  db: null as unknown,
  workspace: '00000000-0000-4000-8000-000000000001',
  user: { id: '00000000-0000-4000-8000-000000000011' } as { id: string } | null,
}))

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}))
vi.mock('@/lib/db', () => ({
  get db() {
    return state.db
  },
}))
vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: state.user }, error: null }),
    },
  }),
}))
vi.mock('@/lib/auth/menu-access', () => ({
  assertMenuAccess: async () => undefined,
  assertMenuEdit: async () => undefined,
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async () => state.workspace,
}))

import { revalidatePath } from 'next/cache'
import { GET as getBotIndex } from '@/app/api/bot/inquiries/route'
import { GET as getDraftTargets } from '@/app/api/bot/inquiries/draft-targets/route'
import { POST as postBotDraft } from '@/app/api/bot/inquiries/[id]/draft/route'
import { GET as getDispatchQueue } from '@/app/api/bot/inquiries/dispatch-queue/route'
import { POST as postDispatchClaim } from '@/app/api/bot/inquiries/dispatch/claim/route'
import { POST as postDispatchResult } from '@/app/api/bot/inquiries/[id]/result/route'
import { POST as postBotComplete } from '@/app/api/bot/inquiries/[id]/complete/route'
import { POST as postBotIngest } from '@/app/api/bot/ingest/route'
import { POST as postBotIngestInquiries } from '@/app/api/bot/ingest/inquiries/route'
import { GET as getStaffInquiry, POST as postStaffInquiry } from '@/app/api/cs/inquiries/[id]/route'
import { getInquiryWorkbenchData } from '@/lib/cs/inquiry-workbench-queries'
import { upsertInquiries } from '@/lib/orders/inquiry-queries'

const pg = new PGlite()
const db = drizzle(pg, { schema })
const WORKSPACE = '00000000-0000-4000-8000-000000000001'
const TOKEN_ALL = 'test-bot-token-all'
const TOKEN_OHOUSE_ONLY = 'test-bot-token-ohouse'

const originalEnv = {
  BOT_INGEST_API_TOKEN: process.env.BOT_INGEST_API_TOKEN,
  BOT_INGEST_API_TOKENS: process.env.BOT_INGEST_API_TOKENS,
  BOT_INGEST_WORKSPACE_USER_ID: process.env.BOT_INGEST_WORKSPACE_USER_ID,
}

beforeAll(async () => {
  state.db = db
  for (const table of [
    schema.marketplaceConnections,
    schema.orders,
    schema.orderItems,
    schema.products,
    schema.shipments,
    schema.inventory,
    schema.claims,
    schema.userProfiles,
  ]) {
    const columns = Object.values(getTableColumns(table)).map((col) => {
      let type = col.getSQLType()
      if (
        [
          'order_status',
          'upload_status',
          'claim_type',
          'claim_status',
          'product_status',
          'auth_type',
          'connection_status',
          'user_role',
        ].includes(type)
      ) {
        type = 'text'
      }
      return `"${col.name}" ${type}${col.name === 'id' ? ' PRIMARY KEY DEFAULT gen_random_uuid()' : ''}`
    })
    await pg.exec(`CREATE TABLE IF NOT EXISTS "${getTableName(table)}" (${columns.join(', ')})`)
  }
  await pg.exec(
    readFileSync(path.resolve(process.cwd(), 'supabase/migrations/013_add_inquiries.sql'), 'utf8'),
  )
  await pg.exec(
    readFileSync(
      path.resolve(process.cwd(), 'src/lib/db/migrations/0072_inquiry_reply_jobs.sql'),
      'utf8',
    ),
  )
})

beforeEach(async () => {
  state.workspace = WORKSPACE
  state.user = { id: '00000000-0000-4000-8000-000000000011' }
  process.env.BOT_INGEST_API_TOKEN = TOKEN_ALL
  process.env.BOT_INGEST_API_TOKENS = JSON.stringify({
    'ohouse-bot': { token: TOKEN_OHOUSE_ONLY, marketplaces: ['ohouse'] },
  })
  process.env.BOT_INGEST_WORKSPACE_USER_ID = WORKSPACE

  await pg.exec(
    'TRUNCATE inquiry_reply_events, inquiry_reply_jobs, inquiries, inventory, shipments, products, order_items, orders, marketplace_connections, claims, user_profiles CASCADE',
  )
})

afterEach(() => {
  process.env.BOT_INGEST_API_TOKEN = originalEnv.BOT_INGEST_API_TOKEN
  process.env.BOT_INGEST_API_TOKENS = originalEnv.BOT_INGEST_API_TOKENS
  process.env.BOT_INGEST_WORKSPACE_USER_ID = originalEnv.BOT_INGEST_WORKSPACE_USER_ID
})

afterAll(async () => {
  await pg.close()
})

function botHeaders(token = TOKEN_ALL, botId?: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    ...(botId ? { 'X-Bot-Id': botId } : {}),
  }
}

describe('3-stage Bot Inquiry Workflow (Stage 1 ingest/draft + Stage 2 approve + Stage 3 claim/result)', () => {
  it('enforces bot token authentication and marketplace scoping across inquiry endpoints', async () => {
    state.user = null
    const unauth = await getBotIndex(new NextRequest('http://localhost/api/bot/inquiries'))
    expect(unauth.status).toBe(401)

    const badToken = await getDraftTargets(
      new NextRequest('http://localhost/api/bot/inquiries/draft-targets', {
        headers: botHeaders('wrong-token'),
      }),
    )
    expect(badToken.status).toBe(401)

    const validIndex = await getBotIndex(
      new NextRequest('http://localhost/api/bot/inquiries', {
        headers: botHeaders(TOKEN_ALL),
      }),
    )
    expect(validIndex.status).toBe(200)
    const indexJson = await validIndex.json()
    expect(indexJson.policy.pastAnswersExcluded).toBe(true)

    const forbiddenMall = await getDraftTargets(
      new NextRequest('http://localhost/api/bot/inquiries/draft-targets?marketplace=coupang', {
        headers: botHeaders(TOKEN_OHOUSE_ONLY),
      }),
    )
    expect(forbiddenMall.status).toBe(403)
  })

  it('Stage 1: deduplicates bot inquiry ingest, returns ONLY latest product/order/delivery/inventory (excluding past answers), and saves bot drafts with [확인 필요] & state guards', async () => {
    const orderId = '00000000-0000-4000-8000-000000000501'
    await db.insert(schema.orders).values({
      id: orderId,
      userId: WORKSPACE,
      internalNo: '50001',
      marketplaceId: 'ohouse',
      marketplaceOrderId: 'OH-ORD-50001',
      status: 'preparing',
      marketplaceStatus: '배송준비중',
      buyerName: '가명고객',
      recipientName: '가명수령인',
      orderedAt: new Date('2026-12-28T01:00:00Z'),
      totalAmount: '39000',
      isCopy: false,
    })
    await db.insert(schema.orderItems).values({
      orderId,
      productName: '캠핑 의자',
      optionText: '베이지',
      quantity: 2,
      unitPrice: '19500',
      sku: 'CAMP-CHAIR-BG',
    })
    await db.insert(schema.products).values({
      userId: WORKSPACE,
      internalSku: 'CAMP-CHAIR-BG',
      name: '캠핑 의자 베이지',
      description: '초경량 접이식',
      basePrice: '19500',
      status: 'active',
      purchasingStatus: 'active',
      warehouseLocation: '1창고',
    })
    await db.insert(schema.shipments).values({
      orderId,
      userId: WORKSPACE,
      carrierId: 'cj',
      carrierName: 'CJ대한통운',
      trackingNumber: '111222333444',
      shippedAt: new Date('2026-12-28T05:00:00Z'),
    })
    await db.insert(schema.inventory).values({
      userId: WORKSPACE,
      sku: 'CAMP-CHAIR-BG',
      productName: '캠핑 의자 베이지',
      warehouseZone: '1창고',
      sectorCode: 'C-01',
      totalStock: 40,
      reservedStock: 5,
      availableStock: 35,
      defectiveStock: 0,
    })

    // Seed an older ANSWERED inquiry on the exact same order — MUST NEVER be returned as past answer!
    await db.insert(schema.inquiries).values({
      userId: WORKSPACE,
      marketplaceId: 'ohouse',
      marketplaceInquiryId: 'OH-PAST-ANSWERED',
      marketplaceOrderId: 'OH-ORD-50001',
      orderId,
      inquiryType: 'product',
      question: '이전 문의 질문입니다',
      answeredAt: new Date('2026-12-25T00:00:00Z'),
      requestedAt: new Date('2026-12-24T00:00:00Z'),
      rawData: { answer: '이전 과거 답변 본문 절대 제외' },
    })

    // 1. Register new inquiry via /api/bot/ingest/inquiries twice -> second is skipped_duplicate
    const ingestPayload = {
      items: [
        {
          marketplaceId: 'ohouse',
          marketplaceInquiryId: 'OH-NEW-101',
          marketplaceOrderId: 'OH-ORD-50001',
          inquiryType: 'product',
          question: '오늘 출고되나요? 재고도 있나요?',
          requestedAt: '2026-12-29T01:00:00.000Z',
        },
      ],
    }
    const ingest1 = await postBotIngestInquiries(
      new NextRequest('http://localhost/api/bot/ingest/inquiries', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'ohouse-collector'),
        body: JSON.stringify(ingestPayload),
      }),
    )
    expect(ingest1.status).toBe(200)
    const ingest1Json = await ingest1.json()
    expect(ingest1Json.summary.inserted).toBe(1)
    const newInquiryId = ingest1Json.results[0].recordId as string
    expect(newInquiryId).toBeTruthy()

    const ingest2 = await postBotIngestInquiries(
      new NextRequest('http://localhost/api/bot/ingest/inquiries', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'ohouse-collector'),
        body: JSON.stringify(ingestPayload),
      }),
    )
    expect((await ingest2.json()).summary.skippedDuplicate).toBe(1)

    // 2. Reply bot queries draft-targets -> gets latest product, order, delivery, inventory ONLY (no past answers!)
    const targetsRes = await getDraftTargets(
      new NextRequest('http://localhost/api/bot/inquiries/draft-targets?marketplace=ohouse', {
        headers: botHeaders(TOKEN_ALL, 'reply-bot-1'),
      }),
    )
    expect(targetsRes.status).toBe(200)
    const targetsJson = await targetsRes.json()
    expect(targetsJson.count).toBe(1)
    const target = targetsJson.items[0]
    expect(target.inquiry.id).toBe(newInquiryId)
    expect(target.evidence.order.internalNo).toBe('50001')
    expect(target.evidence.masterProducts[0]).toMatchObject({ sku: 'CAMP-CHAIR-BG', name: '캠핑 의자 베이지' })
    expect(target.evidence.delivery[0]).toMatchObject({ carrier: 'CJ대한통운', tracking: '111222333444' })
    expect(target.evidence.inventory[0]).toMatchObject({ sku: 'CAMP-CHAIR-BG', availableStock: 35, totalStock: 40 })
    expect(target.evidence.history).toBeUndefined()
    expect(JSON.stringify(targetsJson)).not.toContain('이전 과거 답변 본문')
    expect(JSON.stringify(targetsJson)).not.toContain('이전 문의 질문')

    // 3. Reply bot saves draft containing [확인 필요] -> structured needsHumanReview=true + reviewReason populated
    const saveDraftRes = await postBotDraft(
      new NextRequest(`http://localhost/api/bot/inquiries/${newInquiryId}/draft`, {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'reply-bot-1'),
        body: JSON.stringify({
          draftText: '안녕하세요. 현재 재고 35개 보유 중입니다. [확인 필요: 당일 택배 마감 여부 확인]',
          needsHumanReview: true,
        }),
      }),
      { params: Promise.resolve({ id: newInquiryId }) },
    )
    expect(saveDraftRes.status).toBe(200)
    const saveDraftJson = await saveDraftRes.json()
    expect(saveDraftJson.reply).toMatchObject({
      state: 'drafted',
      authorType: 'bot',
      botDraftBy: 'reply-bot-1',
      needsHumanReview: true,
      reviewReason: '당일 택배 마감 여부 확인',
      draftVersion: 1,
    })

    // 4. Default draft-targets no longer returns the already-drafted inquiry
    const targetsAfter = await (
      await getDraftTargets(
        new NextRequest('http://localhost/api/bot/inquiries/draft-targets?marketplace=ohouse', {
          headers: botHeaders(TOKEN_ALL),
        }),
      )
    ).json()
    expect(targetsAfter.count).toBe(0)

    // 5. Recollection via upsertInquiries preserves bot draft and does not downgrade state
    await upsertInquiries(WORKSPACE, 'ohouse', [
      {
        marketplaceId: 'ohouse',
        marketplaceInquiryId: 'OH-NEW-101',
        inquiryType: 'product',
        question: '변형된 질문 시도',
        answeredAt: undefined,
        requestedAt: new Date(),
        rawData: { recollected: true },
      },
    ])
    const [jobAfterRecollect] = await db
      .select()
      .from(schema.inquiryReplyJobs)
      .where(eq(schema.inquiryReplyJobs.inquiryId, newInquiryId))
    expect(jobAfterRecollect.state).toBe('drafted')
    expect(jobAfterRecollect.needsHumanReview).toBe(true)

    // 6. Staff edits draft manually -> subsequent bot draft attempt is BLOCKED (409 MANUAL_DRAFT_PROTECTED)!
    const manualSave = await postStaffInquiry(
      new NextRequest(`http://localhost/api/cs/inquiries/${newInquiryId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save',
          text: '담당자가 직접 수정 중인 초안입니다.',
          draftVersion: 1,
        }),
      }),
      { params: Promise.resolve({ id: newInquiryId }) },
    )
    expect(manualSave.status).toBe(200)

    const botOverwriteAttempt = await postBotDraft(
      new NextRequest(`http://localhost/api/bot/inquiries/${newInquiryId}/draft`, {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'reply-bot-1'),
        body: JSON.stringify({
          draftText: '봇이 덮어쓰려는 본문',
          overwriteBotDraft: true,
        }),
      }),
      { params: Promise.resolve({ id: newInquiryId }) },
    )
    expect(botOverwriteAttempt.status).toBe(409)
    expect((await botOverwriteAttempt.json()).code).toBe('MANUAL_DRAFT_PROTECTED')
  })

  it('Stage 3: queues approved jobs, claims atomically, handles stale lease reclaim, enforces claimToken, handles failed->reapprove->completed idempotently', async () => {
    const [inq] = await db
      .insert(schema.inquiries)
      .values({
        userId: WORKSPACE,
        marketplaceId: 'ohouse',
        marketplaceInquiryId: 'OH-DISPATCH-1',
        marketplaceOrderId: 'OH-ORD-77',
        inquiryType: 'product',
        question: '배송 출발 언제인가요?',
        requestedAt: new Date('2026-12-29T01:00:00Z'),
        rawData: { productCode: 'P-77' },
      })
      .returning()

    // 1. Owner directly approves from pending state (v0 -> v1)
    const approveRes = await postStaffInquiry(
      new NextRequest(`http://localhost/api/cs/inquiries/${inq.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'approve',
          text: '안녕하세요. 오늘 오후 CJ대한통운으로 출고 예정입니다.',
          draftVersion: 0,
        }),
      }),
      { params: Promise.resolve({ id: inq.id }) },
    )
    expect(approveRes.status).toBe(200)

    // 2. Bot cannot overwrite an approved inquiry with a draft (409 LOCKED_STATE)
    const draftOnApproved = await postBotDraft(
      new NextRequest(`http://localhost/api/bot/inquiries/${inq.id}/draft`, {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL),
        body: JSON.stringify({ draftText: '승인 건 덮어쓰기 시도' }),
      }),
      { params: Promise.resolve({ id: inq.id }) },
    )
    expect(draftOnApproved.status).toBe(409)
    expect((await draftOnApproved.json()).code).toBe('LOCKED_STATE')

    // 3. Dispatch queue preview shows 1 approved item for ohouse
    const queueRes = await getDispatchQueue(
      new NextRequest('http://localhost/api/bot/inquiries/dispatch-queue?marketplace=ohouse', {
        headers: botHeaders(TOKEN_OHOUSE_ONLY),
      }),
    )
    expect(queueRes.status).toBe(200)
    const queueJson = await queueRes.json()
    expect(queueJson.count).toBe(1)
    expect(queueJson.summaryByMarketplace[0]).toMatchObject({
      marketplaceId: 'ohouse',
      approved: 1,
      processing: 0,
      reclaimableExpired: 0,
    })

    // 4. Bot A claims the approved job -> transitions to processing with claimToken
    const claim1Res = await postDispatchClaim(
      new NextRequest('http://localhost/api/bot/inquiries/dispatch/claim', {
        method: 'POST',
        headers: botHeaders(TOKEN_OHOUSE_ONLY, 'ohouse-bot-A'),
        body: JSON.stringify({ marketplace: 'ohouse', limit: 5, leaseSeconds: 120 }),
      }),
    )
    expect(claim1Res.status).toBe(200)
    const claim1Json = await claim1Res.json()
    expect(claim1Json.claimedCount).toBe(1)
    const claimed1 = claim1Json.items[0]
    expect(claimed1).toMatchObject({
      inquiryId: inq.id,
      marketplaceId: 'ohouse',
      marketplaceInquiryId: 'OH-DISPATCH-1',
      approvedText: '안녕하세요. 오늘 오후 CJ대한통운으로 출고 예정입니다.',
      claimedBy: 'ohouse-bot-A',
      attempts: 1,
      reclaimed: false,
    })
    const staleToken = claimed1.claimToken as string

    // 5. Bot B tries to claim immediately while lease is active -> gets 0 items
    const claimActiveEmpty = await (
      await postDispatchClaim(
        new NextRequest('http://localhost/api/bot/inquiries/dispatch/claim', {
          method: 'POST',
          headers: botHeaders(TOKEN_OHOUSE_ONLY, 'ohouse-bot-B'),
          body: JSON.stringify({ marketplace: 'ohouse', limit: 5 }),
        }),
      )
    ).json()
    expect(claimActiveEmpty.claimedCount).toBe(0)

    // 6. Expire lease -> Bot B reclaims safely with a BRAND NEW claimToken!
    await db
      .update(schema.inquiryReplyJobs)
      .set({ leaseExpiresAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.inquiryReplyJobs.inquiryId, inq.id))

    const claim2Json = await (
      await postDispatchClaim(
        new NextRequest('http://localhost/api/bot/inquiries/dispatch/claim', {
          method: 'POST',
          headers: botHeaders(TOKEN_OHOUSE_ONLY, 'ohouse-bot-B'),
          body: JSON.stringify({ marketplace: 'ohouse', limit: 5 }),
        }),
      )
    ).json()
    expect(claim2Json.claimedCount).toBe(1)
    expect(claim2Json.items[0].reclaimed).toBe(true)
    expect(claim2Json.items[0].attempts).toBe(2)
    const freshToken = claim2Json.items[0].claimToken as string
    expect(freshToken).not.toBe(staleToken)

    // 7. Stale Bot A attempts to report result with old claimToken -> REJECTED with 403 CLAIM_TOKEN_MISMATCH!
    const staleReport = await postDispatchResult(
      new NextRequest(`http://localhost/api/bot/inquiries/${inq.id}/result`, {
        method: 'POST',
        headers: botHeaders(TOKEN_OHOUSE_ONLY, 'ohouse-bot-A'),
        body: JSON.stringify({ claimToken: staleToken, status: 'completed' }),
      }),
      { params: Promise.resolve({ id: inq.id }) },
    )
    expect(staleReport.status).toBe(403)
    expect((await staleReport.json()).code).toBe('CLAIM_TOKEN_MISMATCH')

    // 8. Bot B reports failure -> state='failed', errorMessage saved, duplicate failure retry is idempotent!
    const failReport1 = await postDispatchResult(
      new NextRequest(`http://localhost/api/bot/inquiries/${inq.id}/result`, {
        method: 'POST',
        headers: botHeaders(TOKEN_OHOUSE_ONLY, 'ohouse-bot-B'),
        body: JSON.stringify({
          claimToken: freshToken,
          status: 'failed',
          errorCode: 'LOGIN_EXPIRED',
          failureReason: '오늘의집 로그인 세션이 만료되었습니다.',
        }),
      }),
      { params: Promise.resolve({ id: inq.id }) },
    )
    expect(failReport1.status).toBe(200)
    expect(await failReport1.json()).toMatchObject({
      ok: true,
      idempotent: false,
      state: 'failed',
      errorCode: 'LOGIN_EXPIRED',
      errorMessage: '오늘의집 로그인 세션이 만료되었습니다.',
    })

    const failReportRetry = await postDispatchResult(
      new NextRequest(`http://localhost/api/bot/inquiries/${inq.id}/result`, {
        method: 'POST',
        headers: botHeaders(TOKEN_OHOUSE_ONLY, 'ohouse-bot-B'),
        body: JSON.stringify({
          claimToken: freshToken,
          status: 'failed',
          errorCode: 'LOGIN_EXPIRED',
          failureReason: '오늘의집 로그인 세션이 만료되었습니다.',
        }),
      }),
      { params: Promise.resolve({ id: inq.id }) },
    )
    expect(failReportRetry.status).toBe(200)
    expect((await failReportRetry.json()).idempotent).toBe(true)

    // 9. Owner edits & re-approves failed inquiry -> Bot C claims -> reports completed!
    const reapprove = await postStaffInquiry(
      new NextRequest(`http://localhost/api/cs/inquiries/${inq.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'approve',
          text: '안녕하세요. 오늘 오후 출고 완료 예정입니다. 감사합니다.',
          draftVersion: 1,
        }),
      }),
      { params: Promise.resolve({ id: inq.id }) },
    )
    expect(reapprove.status).toBe(200)

    const claim3Json = await (
      await postDispatchClaim(
        new NextRequest('http://localhost/api/bot/inquiries/dispatch/claim', {
          method: 'POST',
          headers: botHeaders(TOKEN_OHOUSE_ONLY, 'ohouse-bot-C'),
          body: JSON.stringify({ marketplace: 'ohouse', limit: 1 }),
        }),
      )
    ).json()
    expect(claim3Json.claimedCount).toBe(1)
    const finalToken = claim3Json.items[0].claimToken as string
    expect(claim3Json.items[0].approvedText).toBe(
      '안녕하세요. 오늘 오후 출고 완료 예정입니다. 감사합니다.',
    )

    const complete1 = await postDispatchResult(
      new NextRequest(`http://localhost/api/bot/inquiries/${inq.id}/result`, {
        method: 'POST',
        headers: botHeaders(TOKEN_OHOUSE_ONLY, 'ohouse-bot-C'),
        body: JSON.stringify({
          claimToken: finalToken,
          status: 'completed',
          externalAnswerId: 'OH-ANS-9901',
          externalAnsweredAt: '2026-12-29T06:00:00.000Z',
        }),
      }),
      { params: Promise.resolve({ id: inq.id }) },
    )
    expect(complete1.status).toBe(200)
    expect(await complete1.json()).toMatchObject({
      ok: true,
      idempotent: false,
      state: 'completed',
      externalAnswerId: 'OH-ANS-9901',
      answeredAt: '2026-12-29T06:00:00.000Z',
      workerId: 'ohouse-bot-C',
    })

    // Idempotent duplicate completion retry -> 200 idempotent: true
    const completeRetry = await postDispatchResult(
      new NextRequest(`http://localhost/api/bot/inquiries/${inq.id}/result`, {
        method: 'POST',
        headers: botHeaders(TOKEN_OHOUSE_ONLY, 'ohouse-bot-C'),
        body: JSON.stringify({
          claimToken: finalToken,
          status: 'completed',
          externalAnswerId: 'OH-ANS-9901',
        }),
      }),
      { params: Promise.resolve({ id: inq.id }) },
    )
    expect(completeRetry.status).toBe(200)
    expect((await completeRetry.json()).idempotent).toBe(true)

    // Contradictory retry (failed after completed) -> 409 INVALID_STATE_TRANSITION
    const contradictory = await postDispatchResult(
      new NextRequest(`http://localhost/api/bot/inquiries/${inq.id}/result`, {
        method: 'POST',
        headers: botHeaders(TOKEN_OHOUSE_ONLY, 'ohouse-bot-C'),
        body: JSON.stringify({
          claimToken: finalToken,
          status: 'failed',
          errorMessage: '뒤늦은 실패',
        }),
      }),
      { params: Promise.resolve({ id: inq.id }) },
    )
    expect(contradictory.status).toBe(409)
    expect((await contradictory.json()).code).toBe('INVALID_STATE_TRANSITION')

    // Verify inquiry answered_at and full audit event log!
    const [finalInquiry] = await db
      .select()
      .from(schema.inquiries)
      .where(eq(schema.inquiries.id, inq.id))
    expect(finalInquiry.answeredAt?.toISOString()).toBe('2026-12-29T06:00:00.000Z')

    const events = await db
      .select()
      .from(schema.inquiryReplyEvents)
      .where(eq(schema.inquiryReplyEvents.inquiryId, inq.id))
      .orderBy(asc(schema.inquiryReplyEvents.createdAt))
    expect(events.map((e) => e.eventType)).toEqual([
      'approved',
      'processing_started',
      'lease_expired_reclaimed',
      'failed',
      'approved',
      'processing_started',
      'completed',
    ])
  })

  it('non-destructively updates unanswered -> answered on /api/bot/ingest re-submission, blocks downgrades, and supports bot external completion sync', async () => {
    // 1. Ingest an unanswered Ably room inquiry (modeled after ably-room-98833420)
    const initialIngest = await postBotIngest(
      new NextRequest('http://localhost/api/bot/ingest', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'ably-bot'),
        body: JSON.stringify({
          marketplaceId: 'ably',
          entityType: 'inquiry',
          items: [
            {
              inquiryId: 'ably-room-98833420',
              question: '배송 언제 출발하나요?',
              requestedAt: '2026-12-28T01:00:00.000Z',
              status: '대기',
            },
          ],
        }),
      }),
    )
    expect(initialIngest.status).toBe(200)
    const initJson = await initialIngest.json()
    expect(initJson.summary.inserted).toBe(1)
    const ablyInquiryId = initJson.results[0].recordId as string

    // Save a bot draft on this inquiry first (to prove resync preserves draft & transitions job to completed)
    const draftRes = await postBotDraft(
      new NextRequest(`http://localhost/api/bot/inquiries/${ablyInquiryId}/draft`, {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'reply-bot'),
        body: JSON.stringify({ draftText: '봇이 미리 작성해둔 초안입니다.' }),
      }),
      { params: Promise.resolve({ id: ablyInquiryId }) },
    )
    expect(draftRes.status).toBe(200)

    // 2. Dry-run re-submission with answeredAt & answer -> status 'would_update'
    const dryRunRes = await postBotIngest(
      new NextRequest('http://localhost/api/bot/ingest?dryRun=true', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'ably-bot'),
        body: JSON.stringify({
          marketplaceId: 'ably',
          entityType: 'inquiry',
          items: [
            {
              inquiryId: 'ably-room-98833420',
              question: '변형된 원문 시도',
              requestedAt: '2026-12-28T01:00:00.000Z',
              answeredAt: '2026-12-28T05:30:00.000Z',
              answer: '에이블리 톡방에서 직접 답변 완료했습니다.',
            },
          ],
        }),
      }),
    )
    expect(dryRunRes.status).toBe(200)
    const dryRunJson = await dryRunRes.json()
    expect(dryRunJson.summary.wouldUpdate).toBe(1)
    expect(dryRunJson.results[0]).toMatchObject({
      status: 'would_update',
      reasonCode: 'WOULD_MARK_ANSWERED',
    })

    // 3. Live re-submission with answeredAt & answer -> non-destructively updates answered_at + answer + job!
    const liveUpdateRes = await postBotIngest(
      new NextRequest('http://localhost/api/bot/ingest', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'ably-bot'),
        body: JSON.stringify({
          marketplaceId: 'ably',
          entityType: 'inquiry',
          items: [
            {
              inquiryId: 'ably-room-98833420',
              question: '변형된 원문 시도',
              requestedAt: '2026-12-28T01:00:00.000Z',
              answeredAt: '2026-12-28T05:30:00.000Z',
              answer: '에이블리 톡방에서 직접 답변 완료했습니다.',
            },
          ],
        }),
      }),
    )
    expect(liveUpdateRes.status).toBe(200)
    const liveUpdateJson = await liveUpdateRes.json()
    expect(liveUpdateJson.summary.updated).toBe(1)
    expect(liveUpdateJson.summary.byEntity.inquiry.updated).toBe(1)
    expect(liveUpdateJson.results[0]).toMatchObject({
      status: 'updated',
      reasonCode: 'UPDATED_ANSWERED',
      recordId: ablyInquiryId,
    })

    const [afterUpdateInq] = await db
      .select()
      .from(schema.inquiries)
      .where(eq(schema.inquiries.id, ablyInquiryId))
    expect(afterUpdateInq.question).toBe('배송 언제 출발하나요?')
    expect(afterUpdateInq.answeredAt?.toISOString()).toBe('2026-12-28T05:30:00.000Z')
    expect(afterUpdateInq.rawData.answer).toBe('에이블리 톡방에서 직접 답변 완료했습니다.')
    expect(afterUpdateInq.rawData._botDraft).toBeTruthy()

    const [afterUpdateJob] = await db
      .select()
      .from(schema.inquiryReplyJobs)
      .where(eq(schema.inquiryReplyJobs.inquiryId, ablyInquiryId))
    expect(afterUpdateJob).toMatchObject({
      state: 'completed',
      completionSource: 'external',
      draftText: '봇이 미리 작성해둔 초안입니다.',
    })

    // 4. Downgrade protection: re-sending answeredAt: null / empty answer NEVER clears answered_at or answer!
    const downgradeAttempt = await postBotIngest(
      new NextRequest('http://localhost/api/bot/ingest', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'ably-bot'),
        body: JSON.stringify({
          marketplaceId: 'ably',
          entityType: 'inquiry',
          items: [
            {
              inquiryId: 'ably-room-98833420',
              question: '배송 언제 출발하나요?',
              requestedAt: '2026-12-28T01:00:00.000Z',
              answeredAt: null,
              answer: '',
              status: '대기',
            },
          ],
        }),
      }),
    )
    expect(downgradeAttempt.status).toBe(200)
    const downgradeJson = await downgradeAttempt.json()
    expect(downgradeJson.summary.skippedDuplicate).toBe(1)
    expect(downgradeJson.summary.updated).toBe(0)

    const [stillAnswered] = await db
      .select()
      .from(schema.inquiries)
      .where(eq(schema.inquiries.id, ablyInquiryId))
    expect(stillAnswered.answeredAt?.toISOString()).toBe('2026-12-28T05:30:00.000Z')
    expect(stillAnswered.rawData.answer).toBe('에이블리 톡방에서 직접 답변 완료했습니다.')

    // 5. Dedicated bot external complete endpoint: POST /api/bot/inquiries/:id/complete (+ idempotency + active processing guard)
    const [extInq] = await db
      .insert(schema.inquiries)
      .values({
        userId: WORKSPACE,
        marketplaceId: 'ably',
        marketplaceInquiryId: 'ably-room-ext-2',
        inquiryType: 'online',
        question: '외부 완료 테스트 문의',
        requestedAt: new Date('2026-12-29T01:00:00Z'),
        rawData: {},
      })
      .returning()

    const extComplete1 = await postBotComplete(
      new NextRequest(`http://localhost/api/bot/inquiries/${extInq.id}/complete`, {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'saas-coordinator'),
        body: JSON.stringify({
          answeredAt: '2026-12-29T04:00:00.000Z',
          answer: '쇼핑몰에서 이미 답변 완료 확인',
          note: '외부 완료 수동 동기화',
        }),
      }),
      { params: Promise.resolve({ id: extInq.id }) },
    )
    expect(extComplete1.status).toBe(200)
    expect(await extComplete1.json()).toMatchObject({
      ok: true,
      idempotent: false,
      state: 'completed',
      completionSource: 'external',
      answeredAt: '2026-12-29T04:00:00.000Z',
    })

    // Idempotent second call via /result mode=external_sync
    const extComplete2 = await postDispatchResult(
      new NextRequest(`http://localhost/api/bot/inquiries/${extInq.id}/result`, {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'saas-coordinator'),
        body: JSON.stringify({
          status: 'completed',
          mode: 'external_sync',
          answeredAt: '2026-12-29T09:00:00.000Z',
          answer: '덮어쓰면 안되는 본문',
        }),
      }),
      { params: Promise.resolve({ id: extInq.id }) },
    )
    expect(extComplete2.status).toBe(200)
    expect(await extComplete2.json()).toMatchObject({
      ok: true,
      idempotent: true,
      answeredAt: '2026-12-29T04:00:00.000Z',
    })

    // Active processing guard: cannot externally complete while another bot holds active lease
    const [activeProcInq] = await db
      .insert(schema.inquiries)
      .values({
        userId: WORKSPACE,
        marketplaceId: 'ohouse',
        marketplaceInquiryId: 'ohouse-active-proc-1',
        inquiryType: 'product',
        question: '처리중 충돌 테스트',
        requestedAt: new Date('2026-12-29T01:00:00Z'),
        rawData: {},
      })
      .returning()
    await db.insert(schema.inquiryReplyJobs).values({
      inquiryId: activeProcInq.id,
      workspaceId: WORKSPACE,
      marketplaceId: 'ohouse',
      state: 'processing',
      draftText: '등록 중',
      approvedText: '등록 중',
      draftVersion: 1,
      claimId: 'live-claim-token',
      workerId: 'ohouse-bot-1',
      leaseExpiresAt: new Date(Date.now() + 300_000),
    })

    const conflictExt = await postBotComplete(
      new NextRequest(`http://localhost/api/bot/inquiries/${activeProcInq.id}/complete`, {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'saas-coordinator'),
        body: JSON.stringify({ answeredAt: '2026-12-29T05:00:00.000Z' }),
      }),
      { params: Promise.resolve({ id: activeProcInq.id }) },
    )
    expect(conflictExt.status).toBe(409)
    expect((await conflictExt.json()).code).toBe('ACTIVE_PROCESSING_CONFLICT')

    // Ingest re-submission while active processing also safely returns conflict
    const ingestConflict = await postBotIngest(
      new NextRequest('http://localhost/api/bot/ingest', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'ohouse-bot'),
        body: JSON.stringify({
          marketplaceId: 'ohouse',
          entityType: 'inquiry',
          items: [
            {
              inquiryId: 'ohouse-active-proc-1',
              question: '처리중 충돌 테스트',
              requestedAt: '2026-12-29T01:00:00Z',
              answeredAt: '2026-12-29T05:00:00Z',
              answer: '외부 답변',
            },
          ],
        }),
      }),
    )
    expect((await ingestConflict.json()).results[0]).toMatchObject({
      status: 'conflict',
      reasonCode: 'ACTIVE_BOT_PROCESSING',
    })
  })

  it('supports kakaobiz official channel end-to-end: ingest, XSS guard, workbench summary/filter, draft, approve, dispatch-queue, claim, and result', async () => {
    // 1. Ingest kakaobiz inquiries (valid + XSS sourceUrl rejected)
    const ingestRes = await postBotIngestInquiries(
      new NextRequest('http://localhost/api/bot/ingest/inquiries', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'kakaobiz-collector'),
        body: JSON.stringify({
          marketplaceId: 'kakaobiz',
          items: [
            {
              inquiryId: 'kakaobiz-bulk-90001',
              channelName: '펀타스틱#대량구매 상담',
              sourceUrl: 'https://center-pf.kakao.com/_bulk/chats/90001',
              question: '[카카오비즈니스] [대량구매] 100개 견적 부탁드립니다.',
              requestedAt: '2026-12-30T01:00:00.000Z',
            },
            {
              inquiryId: 'kakaobiz-cs1-90002',
              subChannel: '펀타스틱cs 1',
              sourceUrl: 'https://center-pf.kakao.com/_cs1/chats/90002',
              question: '[카카오비즈니스] [펀타스틱cs 1] 배송 일정 확인 부탁드립니다.',
              requestedAt: '2026-12-30T01:10:00.000Z',
            },
            {
              inquiryId: 'kakaobiz-bad-url',
              channelName: '펀타스틱',
              sourceUrl: 'javascript:alert(1)',
              question: '차단되어야 하는 요청',
              requestedAt: '2026-12-30T01:15:00.000Z',
            },
          ],
        }),
      }),
    )
    expect(ingestRes.status).toBe(200)
    const ingestJson = await ingestRes.json()
    expect(ingestJson.summary.inserted).toBe(2)
    expect(ingestJson.summary.error).toBe(1)
    expect(ingestJson.results[2]).toMatchObject({
      status: 'error',
      reasonCode: 'INVALID_SOURCE_URL',
    })

    const bulkInquiryId = ingestJson.results[0].recordId as string
    const cs1InquiryId = ingestJson.results[1].recordId as string

    // 2. Workbench summary & filtering show 카카오비즈니스 (kakaobiz) cleanly
    const workbench = await getInquiryWorkbenchData(WORKSPACE, {
      marketplace: 'kakaobiz',
      page: 1,
      pageSize: 25,
    })
    expect(workbench.total).toBe(2)
    expect(workbench.tickets.map((t) => t.marketplaceId)).toEqual(['kakaobiz', 'kakaobiz'])
    expect(workbench.tickets.map((t) => t.marketplaceName)).toEqual(['카카오비즈니스', '카카오비즈니스'])
    const bulkTicket = workbench.tickets.find((t) => t.id === bulkInquiryId)
    expect(bulkTicket).toMatchObject({
      channelName: '펀타스틱#대량구매 상담',
      sourceUrl: 'https://center-pf.kakao.com/_bulk/chats/90001',
    })
    const kakaobizSummaryRow = workbench.summary.rows.find((r) => r.marketplaceId === 'kakaobiz')
    expect(kakaobizSummaryRow).toMatchObject({
      marketplaceId: 'kakaobiz',
      marketplaceName: '카카오비즈니스',
      counts: expect.objectContaining({
        total: 2,
        unanswered: 2,
      }),
    })

    // 3. Staff detail API exposes channelName & sourceUrl
    const detailRes = await getStaffInquiry(
      new NextRequest(`http://localhost/api/cs/inquiries/${bulkInquiryId}`),
      { params: Promise.resolve({ id: bulkInquiryId }) },
    )
    expect(detailRes.status).toBe(200)
    const detailJson = await detailRes.json()
    expect(detailJson.inquiry).toMatchObject({
      marketplaceId: 'kakaobiz',
      marketplaceInquiryId: 'kakaobiz-bulk-90001',
      channelName: '펀타스틱#대량구매 상담',
      sourceUrl: 'https://center-pf.kakao.com/_bulk/chats/90001',
    })

    // 4. Reply bot polls draft-targets?marketplace=kakaobiz and saves drafts
    const targetsRes = await getDraftTargets(
      new NextRequest('http://localhost/api/bot/inquiries/draft-targets?marketplace=kakaobiz', {
        headers: botHeaders(TOKEN_ALL, 'reply-bot'),
      }),
    )
    expect(targetsRes.status).toBe(200)
    const targetsJson = await targetsRes.json()
    expect(targetsJson.count).toBe(2)
    expect(targetsJson.items[0].inquiry).toMatchObject({
      marketplaceId: 'kakaobiz',
      marketplaceName: '카카오비즈니스',
      marketplaceInquiryId: 'kakaobiz-bulk-90001',
      channelName: '펀타스틱#대량구매 상담',
      sourceUrl: 'https://center-pf.kakao.com/_bulk/chats/90001',
    })

    for (const [id, text] of [
      [bulkInquiryId, '안녕하세요. 대량구매 견적 안내드립니다.'],
      [cs1InquiryId, '안녕하세요. 오늘 오후 출고 예정입니다.'],
    ] as const) {
      const saveRes = await postBotDraft(
        new NextRequest(`http://localhost/api/bot/inquiries/${id}/draft`, {
          method: 'POST',
          headers: botHeaders(TOKEN_ALL, 'reply-bot'),
          body: JSON.stringify({ draftText: text }),
        }),
        { params: Promise.resolve({ id }) },
      )
      expect(saveRes.status).toBe(200)

      // 5. Staff approves draft
      const approveRes = await postStaffInquiry(
        new NextRequest(`http://localhost/api/cs/inquiries/${id}`, {
          method: 'POST',
          body: JSON.stringify({ action: 'approve', text, draftVersion: 1 }),
        }),
        { params: Promise.resolve({ id }) },
      )
      expect(approveRes.status).toBe(200)
    }

    // 6. Dispatch bot checks queue for kakaobiz
    const queueRes = await getDispatchQueue(
      new NextRequest('http://localhost/api/bot/inquiries/dispatch-queue?marketplace=kakaobiz', {
        headers: botHeaders(TOKEN_ALL, 'kakao-sender-bot'),
      }),
    )
    expect(queueRes.status).toBe(200)
    const queueJson = await queueRes.json()
    expect(queueJson.count).toBe(2)
    expect(queueJson.summaryByMarketplace).toEqual([
      {
        marketplaceId: 'kakaobiz',
        marketplaceName: '카카오비즈니스',
        approved: 2,
        processing: 0,
        reclaimableExpired: 0,
      },
    ])
    expect(queueJson.items[0]).toMatchObject({
      marketplaceId: 'kakaobiz',
      marketplaceName: '카카오비즈니스',
      marketplaceInquiryId: 'kakaobiz-bulk-90001',
      channelName: '펀타스틱#대량구매 상담',
      sourceUrl: 'https://center-pf.kakao.com/_bulk/chats/90001',
      approvedText: '안녕하세요. 대량구매 견적 안내드립니다.',
    })

    // 7. Dispatch bot claims kakaobiz jobs
    const claimRes = await postDispatchClaim(
      new NextRequest('http://localhost/api/bot/inquiries/dispatch/claim', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'kakao-sender-bot'),
        body: JSON.stringify({ marketplace: 'kakaobiz', limit: 2 }),
      }),
    )
    expect(claimRes.status).toBe(200)
    const claimJson = await claimRes.json()
    expect(claimJson.claimedCount).toBe(2)
    const claimedBulk = claimJson.items.find((item: { inquiryId: string }) => item.inquiryId === bulkInquiryId)
    const claimedCs1 = claimJson.items.find((item: { inquiryId: string }) => item.inquiryId === cs1InquiryId)
    expect(claimedBulk).toMatchObject({
      marketplaceId: 'kakaobiz',
      marketplaceName: '카카오비즈니스',
      marketplaceInquiryId: 'kakaobiz-bulk-90001',
      channelName: '펀타스틱#대량구매 상담',
      sourceUrl: 'https://center-pf.kakao.com/_bulk/chats/90001',
      approvedText: '안녕하세요. 대량구매 견적 안내드립니다.',
      claimToken: expect.any(String),
    })

    // 8. Dispatch bot reports completed for item 1 and failed for item 2
    const completeRes = await postDispatchResult(
      new NextRequest(`http://localhost/api/bot/inquiries/${bulkInquiryId}/result`, {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'kakao-sender-bot'),
        body: JSON.stringify({
          claimToken: claimedBulk.claimToken,
          status: 'completed',
          externalAnswerId: 'kakao-msg-1001',
        }),
      }),
      { params: Promise.resolve({ id: bulkInquiryId }) },
    )
    expect(completeRes.status).toBe(200)
    expect(await completeRes.json()).toMatchObject({
      ok: true,
      state: 'completed',
      externalAnswerId: 'kakao-msg-1001',
    })

    const failRes = await postDispatchResult(
      new NextRequest(`http://localhost/api/bot/inquiries/${cs1InquiryId}/result`, {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'kakao-sender-bot'),
        body: JSON.stringify({
          claimToken: claimedCs1.claimToken,
          status: 'failed',
          errorCode: 'SESSION_EXPIRED',
          errorMessage: '카카오비즈니스 채널 세션이 만료되었습니다.',
        }),
      }),
      { params: Promise.resolve({ id: cs1InquiryId }) },
    )
    expect(failRes.status).toBe(200)
    expect(await failRes.json()).toMatchObject({
      ok: true,
      state: 'failed',
      errorCode: 'SESSION_EXPIRED',
    })
  })

  it('bulk-syncs externally answered/closed inquiries via POST /api/bot/ingest/inquiries across job states, preserves answers, prevents downgrades, and guards active processing', async () => {
    // Seed 6 existing unanswered inquiries across states:
    // 1) no job row yet, 2) approved, 3) held, 4) failed, 5) expired processing, 6) active non-expired processing
    const seeded = await db
      .insert(schema.inquiries)
      .values([
        {
          userId: WORKSPACE,
          marketplaceId: 'ohouse',
          marketplaceInquiryId: 'OH-SYNC-NOJOB',
          inquiryType: 'product',
          question: '오늘의집 기존 미답변 1',
          requestedAt: new Date('2026-12-10T01:00:00Z'),
          rawData: {},
        },
        {
          userId: WORKSPACE,
          marketplaceId: 'ohouse',
          marketplaceInquiryId: 'OH-SYNC-APPROVED',
          inquiryType: 'product',
          question: '오늘의집 기존 승인대기 2',
          requestedAt: new Date('2026-12-10T02:00:00Z'),
          rawData: {},
        },
        {
          userId: WORKSPACE,
          marketplaceId: 'ohouse',
          marketplaceInquiryId: 'OH-SYNC-HELD',
          inquiryType: 'product',
          question: '오늘의집 기존 보류 3',
          requestedAt: new Date('2026-12-10T03:00:00Z'),
          rawData: {},
        },
        {
          userId: WORKSPACE,
          marketplaceId: 'ohouse',
          marketplaceInquiryId: 'OH-SYNC-FAILED',
          inquiryType: 'product',
          question: '오늘의집 기존 실패 4',
          requestedAt: new Date('2026-12-10T04:00:00Z'),
          rawData: {},
        },
        {
          userId: WORKSPACE,
          marketplaceId: 'ohouse',
          marketplaceInquiryId: 'OH-SYNC-EXPIRED-PROC',
          inquiryType: 'product',
          question: '오늘의집 만료 처리중 5',
          requestedAt: new Date('2026-12-10T05:00:00Z'),
          rawData: {},
        },
        {
          userId: WORKSPACE,
          marketplaceId: 'ohouse',
          marketplaceInquiryId: 'OH-SYNC-ACTIVE-PROC',
          inquiryType: 'product',
          question: '오늘의집 활성 처리중 6',
          requestedAt: new Date('2026-12-10T06:00:00Z'),
          rawData: {},
        },
      ])
      .returning()

    const byExtId = Object.fromEntries(seeded.map((r) => [r.marketplaceInquiryId, r]))

    await db.insert(schema.inquiryReplyJobs).values([
      {
        inquiryId: byExtId['OH-SYNC-APPROVED'].id,
        workspaceId: WORKSPACE,
        marketplaceId: 'ohouse',
        state: 'approved',
        draftText: '승인대기 초안',
        approvedText: '승인대기 초안',
        draftVersion: 2,
        approvedVersion: 2,
        approvedRevision: 'rev-oh-2',
      },
      {
        inquiryId: byExtId['OH-SYNC-HELD'].id,
        workspaceId: WORKSPACE,
        marketplaceId: 'ohouse',
        state: 'held',
        draftText: '보류 초안',
        holdReason: '확인 중',
        draftVersion: 1,
      },
      {
        inquiryId: byExtId['OH-SYNC-FAILED'].id,
        workspaceId: WORKSPACE,
        marketplaceId: 'ohouse',
        state: 'failed',
        draftText: '실패 초안',
        lastErrorCode: 'TIMEOUT',
        lastErrorSummary: '타임아웃',
        draftVersion: 2,
      },
      {
        inquiryId: byExtId['OH-SYNC-EXPIRED-PROC'].id,
        workspaceId: WORKSPACE,
        marketplaceId: 'ohouse',
        state: 'processing',
        draftText: '만료 처리중 초안',
        draftVersion: 3,
        claimId: 'expired-claim',
        leaseExpiresAt: new Date(Date.now() - 60_000),
      },
      {
        inquiryId: byExtId['OH-SYNC-ACTIVE-PROC'].id,
        workspaceId: WORKSPACE,
        marketplaceId: 'ohouse',
        state: 'processing',
        draftText: '활성 처리중 초안',
        draftVersion: 3,
        claimId: 'active-claim',
        leaseExpiresAt: new Date(Date.now() + 300_000),
      },
    ])

    const batchPayload = {
      marketplaceId: 'ohouse',
      inquiries: [
        // Lightweight completion without answeredAt/question/requestedAt
        { inquiryId: 'OH-SYNC-NOJOB', status: 'answered', answer: '몰에서 이미 답변 완료했습니다.' },
        // Status variants without answeredAt or answer
        { inquiryId: 'OH-SYNC-APPROVED', inquiryStatus: 'closed' },
        { inquiryId: 'OH-SYNC-HELD', replyStatus: 'completed', answer: '보류 건 외부 답변' },
        { inquiryId: 'OH-SYNC-FAILED', state: '종결' },
        { inquiryId: 'OH-SYNC-EXPIRED-PROC', status: '처리완료', answeredAt: '2026-12-20T05:00:00Z' },
        // Active processing -> must be protected as conflict
        { inquiryId: 'OH-SYNC-ACTIVE-PROC', status: 'answered' },
        // Brand new already-closed inquiry -> inserted directly as completed (never enters queue)
        {
          inquiryId: 'OH-SYNC-NEW-CLOSED',
          question: '신규 기종결 문의',
          requestedAt: '2026-12-15T01:00:00Z',
          status: 'closed',
          answer: '신규 기답변 본문',
        },
        // Non-existent inquiry with lightweight payload (missing question) -> error, never inserted
        { inquiryId: 'OH-SYNC-NONEXISTENT', status: 'answered' },
      ],
    }

    // 1. dryRun preview: 5 would_update, 1 would_insert, 1 conflict, 1 error; 0 DB mutations
    const dryRes = await postBotIngestInquiries(
      new NextRequest('http://localhost/api/bot/ingest/inquiries?dryRun=true', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'ohouse-sync-bot'),
        body: JSON.stringify(batchPayload),
      }),
    )
    expect(dryRes.status).toBe(200)
    const dryJson = await dryRes.json()
    expect(dryJson.summary).toMatchObject({
      received: 8,
      wouldUpdate: 5,
      wouldInsert: 1,
      conflict: 1,
      error: 1,
      updated: 0,
      inserted: 0,
    })
    expect(dryJson.results[0]).toMatchObject({ status: 'would_update', reasonCode: 'WOULD_MARK_ANSWERED' })
    expect(dryJson.results[5]).toMatchObject({ status: 'conflict', reasonCode: 'ACTIVE_BOT_PROCESSING' })
    expect(dryJson.results[6]).toMatchObject({ status: 'would_insert', reasonCode: 'READY' })
    expect(dryJson.results[7]).toMatchObject({ status: 'error', reasonCode: 'MISSING_QUESTION' })

    // 2. Live sync commit
    const liveRes = await postBotIngestInquiries(
      new NextRequest('http://localhost/api/bot/ingest/inquiries', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'ohouse-sync-bot'),
        body: JSON.stringify(batchPayload),
      }),
    )
    expect(liveRes.status).toBe(200)
    const liveJson = await liveRes.json()
    expect(liveJson.summary).toMatchObject({
      received: 8,
      updated: 5,
      inserted: 1,
      conflict: 1,
      error: 1,
    })
    expect(liveJson.results[0]).toMatchObject({ status: 'updated', reasonCode: 'UPDATED_ANSWERED' })
    expect(liveJson.results[1]).toMatchObject({ status: 'updated', reasonCode: 'UPDATED_ANSWERED' })
    expect(liveJson.results[2]).toMatchObject({ status: 'updated', reasonCode: 'UPDATED_ANSWERED' })
    expect(liveJson.results[3]).toMatchObject({ status: 'updated', reasonCode: 'UPDATED_ANSWERED' })
    expect(liveJson.results[4]).toMatchObject({ status: 'updated', reasonCode: 'UPDATED_ANSWERED' })
    expect(liveJson.results[5]).toMatchObject({ status: 'conflict', reasonCode: 'ACTIVE_BOT_PROCESSING' })
    expect(liveJson.results[6]).toMatchObject({ status: 'inserted', reasonCode: 'INSERTED' })
    expect(liveJson.results[7]).toMatchObject({ status: 'error', reasonCode: 'MISSING_QUESTION' })

    // Verify no-job inquiry got BOTH answered_at, rawData.answer, inquiry_reply_jobs(completed/external), and inquiry_reply_events(external_completed)
    const [noJobInq] = await db
      .select()
      .from(schema.inquiries)
      .where(eq(schema.inquiries.id, byExtId['OH-SYNC-NOJOB'].id))
    expect(noJobInq.answeredAt).not.toBeNull()
    expect(noJobInq.rawData.answer).toBe('몰에서 이미 답변 완료했습니다.')

    const [noJobRecord] = await db
      .select()
      .from(schema.inquiryReplyJobs)
      .where(eq(schema.inquiryReplyJobs.inquiryId, byExtId['OH-SYNC-NOJOB'].id))
    expect(noJobRecord).toMatchObject({
      state: 'completed',
      completionSource: 'external',
      workerId: 'ohouse-sync-bot',
    })
    expect(noJobRecord.externalAnsweredAt).not.toBeNull()

    const noJobEvents = await db
      .select()
      .from(schema.inquiryReplyEvents)
      .where(eq(schema.inquiryReplyEvents.inquiryId, byExtId['OH-SYNC-NOJOB'].id))
    expect(noJobEvents).toHaveLength(1)
    expect(noJobEvents[0]).toMatchObject({
      eventType: 'external_completed',
      fromState: 'pending',
      toState: 'completed',
    })

    // Verify failed job was cleared of error fields and marked completed
    const [failedJobAfter] = await db
      .select()
      .from(schema.inquiryReplyJobs)
      .where(eq(schema.inquiryReplyJobs.inquiryId, byExtId['OH-SYNC-FAILED'].id))
    expect(failedJobAfter).toMatchObject({
      state: 'completed',
      completionSource: 'external',
      lastErrorCode: null,
      lastErrorSummary: null,
    })

    // Verify active processing inquiry was NOT mutated
    const [activeProcInq] = await db
      .select()
      .from(schema.inquiries)
      .where(eq(schema.inquiries.id, byExtId['OH-SYNC-ACTIVE-PROC'].id))
    expect(activeProcInq.answeredAt).toBeNull()

    // Verify default /cs/inquiries hides all 6 completed items and only shows the 1 active processing item!
    const workbenchActive = await getInquiryWorkbenchData(WORKSPACE, { marketplace: 'ohouse' })
    expect(workbenchActive.normalizedReplyStatus).toBe('active')
    expect(workbenchActive.total).toBe(1)
    expect(workbenchActive.tickets[0].marketplaceReferenceId).toBe('OH-SYNC-ACTIVE-PROC')

    const workbenchCompleted = await getInquiryWorkbenchData(WORKSPACE, {
      marketplace: 'ohouse',
      replyStatus: 'completed',
    })
    expect(workbenchCompleted.total).toBe(6)

    // 3. Idempotent re-run & downgrade protection: re-sending completed OR unanswered must return skipped_duplicate and NEVER downgrade!
    const repeatAndDowngrade = await postBotIngestInquiries(
      new NextRequest('http://localhost/api/bot/ingest/inquiries', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'ohouse-sync-bot'),
        body: JSON.stringify({
          marketplaceId: 'ohouse',
          inquiries: [
            { inquiryId: 'OH-SYNC-NOJOB', status: 'answered', answer: '덮어쓰면 안됨' },
            {
              inquiryId: 'OH-SYNC-HELD',
              question: '오늘의집 기존 보류 3',
              requestedAt: '2026-12-10T03:00:00Z',
              status: 'unanswered',
              answeredAt: null,
              answer: '',
            },
          ],
        }),
      }),
    )
    expect(repeatAndDowngrade.status).toBe(200)
    const repeatJson = await repeatAndDowngrade.json()
    expect(repeatJson.summary).toMatchObject({
      received: 2,
      skippedDuplicate: 2,
      updated: 0,
      inserted: 0,
    })

    const [heldAfterDowngrade] = await db
      .select()
      .from(schema.inquiries)
      .where(eq(schema.inquiries.id, byExtId['OH-SYNC-HELD'].id))
    expect(heldAfterDowngrade.answeredAt).not.toBeNull()
    expect(heldAfterDowngrade.rawData.answer).toBe('보류 건 외부 답변')
  })

  it('non-destructively upgrades short inquiry summaries to full multiline text & images via POST /api/bot/ingest/inquiries, blocks downgrades & unsafe URLs, and preserves reply jobs', async () => {
    vi.mocked(revalidatePath).mockClear()

    // 1. Reject unsafe image URLs (base64 & javascript:) and >15 images with 0 DB writes
    const unsafeRes = await postBotIngestInquiries(
      new NextRequest('http://localhost/api/bot/ingest/inquiries', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'ohouse-detail-bot'),
        body: JSON.stringify({
          marketplaceId: 'ohouse',
          inquiries: [
            {
              inquiryId: 'OH-BAD-IMG-1',
              question: '사진 첨부 문의',
              requestedAt: '2026-12-30T01:00:00Z',
              images: ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='],
            },
            {
              inquiryId: 'OH-BAD-IMG-2',
              question: '사진 첨부 문의 2',
              requestedAt: '2026-12-30T01:05:00Z',
              imageUrls: ['javascript:alert(1)'],
            },
          ],
        }),
      }),
    )
    expect(unsafeRes.status).toBe(200)
    const unsafeJson = await unsafeRes.json()
    expect(unsafeJson.summary).toMatchObject({ received: 2, inserted: 0, error: 2 })
    expect(unsafeJson.results.every((r: { reasonCode: string }) => r.reasonCode === 'INVALID_IMAGE_URL')).toBe(true)

    // 2. Seed initial inquiry with short 50-char summary + active drafted reply job with needsHumanReview
    const shortSummary = '■ 요청 사항: 오늘의집 고객센터 파손 교환 요청드립니다. 상세 확인 필요...'
    const initialRes = await postBotIngestInquiries(
      new NextRequest('http://localhost/api/bot/ingest/inquiries', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'ohouse-list-bot'),
        body: JSON.stringify({
          marketplaceId: 'ohouse',
          inquiries: [
            {
              inquiryId: 'OH-ENRICH-100',
              inquiryType: 'callcenter',
              question: shortSummary,
              requestedAt: '2026-12-30T01:00:00Z',
              status: 'unanswered',
            },
          ],
        }),
      }),
    )
    expect(initialRes.status).toBe(200)
    const initialJson = await initialRes.json()
    expect(initialJson.summary.inserted).toBe(1)
    const inquiryId = initialJson.results[0].recordId as string

    // Create an existing bot draft + approved job state to verify 100% preservation
    await db.insert(schema.inquiryReplyJobs).values({
      inquiryId,
      workspaceId: WORKSPACE,
      marketplaceId: 'ohouse',
      state: 'approved',
      draftText: '기존 승인된 답변 초안 본문',
      approvedText: '기존 승인된 답변 초안 본문',
      draftVersion: 2,
      approvedVersion: 2,
      authorType: 'manual',
      needsHumanReview: true,
      reviewReason: '파손 사진 재확인 필요',
    })

    const fullDetailedQuestion = [
      '■ 요청 사항',
      '오늘의집 고객센터 파손 교환 요청드립니다.',
      '■ 확인된 내용',
      '수령 직후 개봉 시 모서리 깨짐 발견되어 사진 2장 첨부했습니다.',
      '■ 회신 부탁드릴 내용',
      '교환 출고 가능 일정과 회수 진행 방법 회신 부탁드립니다.',
    ].join('\n')
    const img1 = 'https://prs.ohouse.com/uploads/cs-100-1.jpg'
    const img2 = 'https://prs.ohouse.com/uploads/cs-100-2.webp'

    const enrichPayload = {
      marketplaceId: 'ohouse',
      inquiries: [
        {
          inquiryId: 'OH-ENRICH-100',
          content: fullDetailedQuestion,
          attachments: [img1, { url: img2 }],
        },
      ],
    }

    // 3. dryRun preview -> would_update (WOULD_ENRICH_INQUIRY) with 0 DB mutations
    const dryRes = await postBotIngestInquiries(
      new NextRequest('http://localhost/api/bot/ingest/inquiries?dryRun=true', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'ohouse-detail-bot'),
        body: JSON.stringify(enrichPayload),
      }),
    )
    expect(dryRes.status).toBe(200)
    const dryJson = await dryRes.json()
    expect(dryJson.summary).toMatchObject({ received: 1, wouldUpdate: 1, updated: 0, skippedDuplicate: 0, error: 0 })
    expect(dryJson.results[0]).toMatchObject({
      status: 'would_update',
      reasonCode: 'WOULD_ENRICH_INQUIRY',
      recordId: inquiryId,
    })

    const [beforeCommit] = await db
      .select()
      .from(schema.inquiries)
      .where(eq(schema.inquiries.id, inquiryId))
    expect(beforeCommit.question).toBe(shortSummary)

    // 4. Live commit -> updated (UPDATED_INQUIRY_ENRICHED), revalidates /cs/inquiries, preserves reply job & answeredAt!
    vi.mocked(revalidatePath).mockClear()
    const liveRes = await postBotIngestInquiries(
      new NextRequest('http://localhost/api/bot/ingest/inquiries', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'ohouse-detail-bot'),
        body: JSON.stringify(enrichPayload),
      }),
    )
    expect(liveRes.status).toBe(200)
    const liveJson = await liveRes.json()
    expect(liveJson.summary).toMatchObject({ received: 1, updated: 1, inserted: 0, skippedDuplicate: 0, error: 0 })
    expect(liveJson.results[0]).toMatchObject({
      status: 'updated',
      reasonCode: 'UPDATED_INQUIRY_ENRICHED',
      recordId: inquiryId,
    })
    expect(revalidatePath).toHaveBeenCalledWith('/cs/inquiries')

    const [afterCommit] = await db
      .select()
      .from(schema.inquiries)
      .where(eq(schema.inquiries.id, inquiryId))
    expect(afterCommit.question).toBe(fullDetailedQuestion)
    expect(afterCommit.answeredAt).toBeNull()
    expect(afterCommit.rawData.images).toEqual([img1, img2])

    // Verify inquiry_reply_jobs untouched (state, draftText, approvedText, needsHumanReview)
    const [jobAfterCommit] = await db
      .select()
      .from(schema.inquiryReplyJobs)
      .where(eq(schema.inquiryReplyJobs.inquiryId, inquiryId))
    expect(jobAfterCommit).toMatchObject({
      state: 'approved',
      draftText: '기존 승인된 답변 초안 본문',
      approvedText: '기존 승인된 답변 초안 본문',
      draftVersion: 2,
      needsHumanReview: true,
      reviewReason: '파손 사진 재확인 필요',
    })

    // 5. Anti-downgrade: re-sending short summary MUST be skipped_duplicate and NEVER overwrite full text or images
    const downgradeRes = await postBotIngestInquiries(
      new NextRequest('http://localhost/api/bot/ingest/inquiries', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'ohouse-list-bot'),
        body: JSON.stringify({
          marketplaceId: 'ohouse',
          inquiries: [
            {
              inquiryId: 'OH-ENRICH-100',
              question: shortSummary,
              requestedAt: '2026-12-30T01:00:00Z',
              images: [img1],
            },
          ],
        }),
      }),
    )
    expect(downgradeRes.status).toBe(200)
    const downgradeJson = await downgradeRes.json()
    expect(downgradeJson.summary).toMatchObject({ received: 1, updated: 0, skippedDuplicate: 1, error: 0 })
    expect(downgradeJson.results[0]).toMatchObject({
      status: 'skipped_duplicate',
      reasonCode: 'DUPLICATE_INQUIRY',
    })

    const [afterDowngrade] = await db
      .select()
      .from(schema.inquiries)
      .where(eq(schema.inquiries.id, inquiryId))
    expect(afterDowngrade.question).toBe(fullDetailedQuestion)
    expect(afterDowngrade.rawData.images).toEqual([img1, img2])

    // 6. Additional photo + external answered completion together -> merges photo + marks answered
    const img3 = 'https://prs.ohouse.com/uploads/cs-100-3.png'
    const combinedRes = await postBotIngestInquiries(
      new NextRequest('http://localhost/api/bot/ingest/inquiries', {
        method: 'POST',
        headers: botHeaders(TOKEN_ALL, 'ohouse-detail-bot'),
        body: JSON.stringify({
          marketplaceId: 'ohouse',
          inquiries: [
            {
              inquiryId: 'OH-ENRICH-100',
              status: 'answered',
              answer: '교환 출고 안내드렸습니다.',
              photos: [img2, img3],
            },
          ],
        }),
      }),
    )
    expect(combinedRes.status).toBe(200)
    const combinedJson = await combinedRes.json()
    expect(combinedJson.results[0]).toMatchObject({
      status: 'updated',
      reasonCode: 'UPDATED_ANSWERED',
    })

    const [afterCombined] = await db
      .select()
      .from(schema.inquiries)
      .where(eq(schema.inquiries.id, inquiryId))
    expect(afterCombined.question).toBe(fullDetailedQuestion)
    expect(afterCombined.answeredAt).not.toBeNull()
    expect(afterCombined.rawData.images).toEqual([img1, img2, img3])
    expect(afterCombined.rawData.answer).toBe('교환 출고 안내드렸습니다.')

    // Verify workbench query surfaces full question and all 3 images cleanly
    const workbench = await getInquiryWorkbenchData(WORKSPACE, {
      marketplace: 'ohouse',
      replyStatus: 'completed',
    })
    const enrichedTicket = workbench.tickets.find((t) => t.id === inquiryId)
    expect(enrichedTicket?.description).toBe(fullDetailedQuestion)
    expect(enrichedTicket?.images).toEqual([img1, img2, img3])
  })
})
