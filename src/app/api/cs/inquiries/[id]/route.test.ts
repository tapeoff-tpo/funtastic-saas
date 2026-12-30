import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { asc, eq } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { inquiries, inquiryReplyEvents, inquiryReplyJobs } from '@/lib/db/schema'

const state = vi.hoisted(() => ({
  db: null as unknown,
  user: { id: '00000000-0000-4000-8000-000000000011' } as { id: string } | null,
  workspace: '00000000-0000-4000-8000-000000000001',
  canAccess: true,
  canEdit: true,
}))

vi.mock('@/lib/db', () => ({
  get db() {
    return state.db
  },
}))
vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: state.user } }),
    },
  }),
}))
vi.mock('@/lib/auth/menu-access', () => ({
  assertMenuAccess: async (menu: string) => {
    if (!state.canAccess || menu !== '/cs/inquiries') {
      throw new Error('이 메뉴에 접근할 권한이 없습니다.')
    }
  },
  assertMenuEdit: async (menu: string) => {
    if (!state.canEdit || menu !== '/cs/inquiries') {
      throw new Error('이 메뉴의 수정 권한이 없습니다.')
    }
  },
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async () => state.workspace,
}))

import { GET, POST } from './route'

const pg = new PGlite()
const db = drizzle(pg)
const WORKSPACE_A = '00000000-0000-4000-8000-000000000001'
const WORKSPACE_B = '00000000-0000-4000-8000-000000000099'
const ACTOR_A = '00000000-0000-4000-8000-000000000011'
const ACTOR_B = '00000000-0000-4000-8000-000000000012'
const INQUIRY_ID = '00000000-0000-4000-8000-000000000101'

function postReq(body: object) {
  return new NextRequest(`http://localhost/api/cs/inquiries/${INQUIRY_ID}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function getReq() {
  return new NextRequest(`http://localhost/api/cs/inquiries/${INQUIRY_ID}`)
}

beforeAll(async () => {
  state.db = db
  await pg.exec(`
    CREATE TABLE orders (
      id uuid PRIMARY KEY,
      internal_no varchar(8),
      user_id uuid NOT NULL,
      marketplace_id varchar(50) NOT NULL,
      marketplace_order_id varchar(255),
      status text,
      marketplace_status varchar(100),
      buyer_name varchar(200),
      recipient_name varchar(200),
      delivery_message varchar(500),
      ordered_at timestamptz,
      collected_at timestamptz,
      updated_at timestamptz
    );
    CREATE TABLE order_items (
      id uuid PRIMARY KEY,
      order_id uuid NOT NULL,
      product_name text NOT NULL,
      option_text text,
      quantity integer NOT NULL,
      sku varchar(100),
      locked_sku varchar(100),
      locked_product_name text,
      locked_option_name text,
      locked_quantity integer
    );
    CREATE TABLE products (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL,
      internal_sku varchar(100) NOT NULL,
      name text NOT NULL,
      description text,
      status text,
      purchasing_status varchar(50),
      purchasing_status_note text,
      warehouse_location varchar(200),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE shipments (
      id uuid PRIMARY KEY,
      order_id uuid NOT NULL,
      user_id uuid NOT NULL,
      carrier_name text NOT NULL,
      tracking_number text NOT NULL,
      shipped_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE inventory (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL,
      sku varchar(100) NOT NULL,
      product_name text NOT NULL,
      warehouse_zone varchar(100),
      sector_code varchar(100),
      option_name varchar(200),
      total_stock integer NOT NULL DEFAULT 0,
      reserved_stock integer NOT NULL DEFAULT 0,
      available_stock integer NOT NULL DEFAULT 0,
      defective_stock integer NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `)
  const migration013 = readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/013_add_inquiries.sql'),
    'utf8',
  )
  const migration0070 = readFileSync(
    path.resolve(process.cwd(), 'src/lib/db/migrations/0072_inquiry_reply_jobs.sql'),
    'utf8',
  )
  await pg.exec(migration013)
  await pg.exec(migration0070)
})

beforeEach(async () => {
  state.user = { id: ACTOR_A }
  state.workspace = WORKSPACE_A
  state.canAccess = true
  state.canEdit = true
  await pg.exec('TRUNCATE inquiry_reply_events, inquiry_reply_jobs, inquiries, inventory, shipments, products, order_items, orders CASCADE')
  await db.insert(inquiries).values({
    id: INQUIRY_ID,
    userId: WORKSPACE_A,
    marketplaceId: 'ohouse',
    marketplaceInquiryId: 'INQ-SYNTH-001',
    marketplaceOrderId: 'ORD-SYNTH-001',
    inquiryType: 'product',
    question: '가명 테스트 문의 원문: 재입고 일정이 언제인가요?',
    requestedAt: new Date('2026-12-28T01:00:00Z'),
    rawData: { source: 'api' },
  })
})

afterAll(async () => {
  await pg.close()
})

describe('/api/cs/inquiries/[id] Phase 1 reply workflow & CAS safety', () => {
  const params = Promise.resolve({ id: INQUIRY_ID })

  it('enforces authentication, menu access/edit permissions, and canonical workspace isolation', async () => {
    state.user = null
    expect((await GET(getReq(), { params })).status).toBe(401)
    expect((await POST(postReq({ action: 'save', text: '답변', draftVersion: 0 }), { params })).status).toBe(401)

    state.user = { id: ACTOR_A }
    state.canAccess = false
    expect((await GET(getReq(), { params })).status).toBe(403)

    state.canAccess = true
    state.canEdit = false
    const readOnlyGet = await GET(getReq(), { params })
    expect(readOnlyGet.status).toBe(200)
    expect((await readOnlyGet.json()).canEdit).toBe(false)
    expect((await POST(postReq({ action: 'save', text: '답변', draftVersion: 0 }), { params })).status).toBe(403)

    state.canEdit = true
    state.workspace = WORKSPACE_B
    expect((await GET(getReq(), { params })).status).toBe(404)
    expect((await POST(postReq({ action: 'save', text: '답변', draftVersion: 0 }), { params })).status).toBe(404)
  })

  it('rejects empty drafts, unconfirmed placeholders on approve, and invalid actions', async () => {
    expect((await POST(postReq({ action: 'save', text: '   ', draftVersion: 0 }), { params })).status).toBe(400)
    const closedPlaceholderRes = await POST(postReq({ action: 'approve', text: '안내 [확인 필요: 일정]', draftVersion: 0 }), { params })
    expect(closedPlaceholderRes.status).toBe(400)
    expect((await closedPlaceholderRes.json()).error).toBe(
      '답변 본문에 내부 메모([확인 필요])가 남아 있습니다. 제거 후 승인해 주세요.',
    )
    const unclosedPlaceholderRes = await POST(postReq({ action: 'approve', text: '안내 [확인 필요 미제거', draftVersion: 0 }), { params })
    expect(unclosedPlaceholderRes.status).toBe(400)
    expect((await unclosedPlaceholderRes.json()).error).toBe(
      '답변 본문에 내부 메모([확인 필요])가 남아 있습니다. 제거 후 승인해 주세요.',
    )
    // Save and hold remain allowed when [확인 필요] is still present
    expect((await POST(postReq({ action: 'save', text: '안내 [확인 필요: 임시저장]', draftVersion: 0 }), { params })).status).toBe(200)
    expect((await POST(postReq({ action: 'hold', text: '안내 [확인 필요: 보류]', reason: '재고 확인중', draftVersion: 1 }), { params })).status).toBe(200)
    expect((await POST(postReq({ action: 'dispatch_to_mall', text: '답변', draftVersion: 2 }), { params })).status).toBe(400)
  })

  it('returns latest order, product, delivery, and inventory evidence while completely excluding past answers', async () => {
    const ORDER_ID = '00000000-0000-4000-8000-000000000301'
    await pg.exec(`
      INSERT INTO orders (id, internal_no, user_id, marketplace_id, marketplace_order_id, status, marketplace_status, buyer_name, recipient_name, ordered_at, collected_at, updated_at)
      VALUES ('${ORDER_ID}', '88001', '${WORKSPACE_A}', 'ohouse', 'ORD-SYNTH-001', 'preparing', '배송준비중', '가명구매자', '가명수령인', now(), now(), now());
      INSERT INTO order_items (id, order_id, product_name, option_text, quantity, sku)
      VALUES ('00000000-0000-4000-8000-000000000302', '${ORDER_ID}', '원목 선반', '내추럴', 2, 'SKU-301');
      INSERT INTO products (id, user_id, internal_sku, name, description, status, purchasing_status, warehouse_location)
      VALUES ('00000000-0000-4000-8000-000000000303', '${WORKSPACE_A}', 'SKU-301', '원목 선반 내추럴', '국내출고 상품', 'active', 'active', '1창고');
      INSERT INTO shipments (id, order_id, user_id, carrier_name, tracking_number, shipped_at)
      VALUES ('00000000-0000-4000-8000-000000000304', '${ORDER_ID}', '${WORKSPACE_A}', 'CJ대한통운', '999888777', now());
      INSERT INTO inventory (id, user_id, sku, product_name, warehouse_zone, sector_code, total_stock, reserved_stock, available_stock, defective_stock)
      VALUES ('00000000-0000-4000-8000-000000000305', '${WORKSPACE_A}', 'SKU-301', '원목 선반 내추럴', '1창고', 'B-02', 30, 4, 26, 0);
    `)
    await db.update(inquiries).set({ orderId: ORDER_ID }).where(eq(inquiries.id, INQUIRY_ID))
    // Insert a past answered inquiry on the SAME order — must NOT be included in evidence!
    await db.insert(inquiries).values({
      id: '00000000-0000-4000-8000-000000000199',
      userId: WORKSPACE_A,
      marketplaceId: 'ohouse',
      marketplaceInquiryId: 'INQ-PAST-001',
      marketplaceOrderId: 'ORD-SYNTH-001',
      orderId: ORDER_ID,
      inquiryType: 'product',
      question: '과거에 했던 질문입니다',
      answeredAt: new Date('2026-12-20T00:00:00Z'),
      requestedAt: new Date('2026-12-19T00:00:00Z'),
      rawData: { answer: '과거 답변 본문은 절대 노출되면 안됨' },
    })

    const res = await GET(getReq(), { params })
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.reply.botDispatchEnabled).toBeUndefined()
    expect(json.evidence.history).toBeUndefined()
    expect(json.evidence.order.internalNo).toBe('88001')
    expect(json.evidence.items[0]).toMatchObject({ name: '원목 선반', sku: 'SKU-301', quantity: 2 })
    expect(json.evidence.masterProducts[0]).toMatchObject({ sku: 'SKU-301', name: '원목 선반 내추럴' })
    expect(json.evidence.delivery[0]).toMatchObject({ carrier: 'CJ대한통운', tracking: '999888777' })
    expect(json.evidence.inventory[0]).toMatchObject({ sku: 'SKU-301', warehouseZone: '1창고', availableStock: 26, totalStock: 30 })
    expect(JSON.stringify(json)).not.toContain('과거에 했던 질문')
    expect(JSON.stringify(json)).not.toContain('과거 답변 본문')
  })

  it('supports direct approve after editing without separate save, immutable approval snapshot, pre-claim cancel, and failed re-approval', async () => {
    // 1. Save draft (v0 -> v1)
    const save1 = await POST(
      postReq({ action: 'save', text: '안녕하세요. 내일 입고 예정입니다.', draftVersion: 0 }),
      { params },
    )
    expect(save1.status).toBe(200)
    const save1Json = await save1.json()
    expect(save1Json.reply).toMatchObject({
      state: 'drafted',
      draftText: '안녕하세요. 내일 입고 예정입니다.',
      draftVersion: 1,
      authorType: 'manual',
      approvedText: null,
    })

    // 2. Direct approve with edited text (no separate save needed!) (v1 -> v2)
    const approve1 = await POST(
      postReq({ action: 'approve', text: '안녕하세요. 내일 오전 입고 및 출고 예정입니다.', draftVersion: 1 }),
      { params },
    )
    expect(approve1.status).toBe(200)
    const approve1Json = await approve1.json()
    const firstRevision = approve1Json.reply.approvedRevision
    expect(firstRevision).toBeTruthy()
    expect(approve1Json.reply).toMatchObject({
      state: 'approved',
      draftText: '안녕하세요. 내일 오전 입고 및 출고 예정입니다.',
      draftVersion: 2,
      approvedText: '안녕하세요. 내일 오전 입고 및 출고 예정입니다.',
      approvedVersion: 2,
    })

    // 3. Direct save while approved is blocked (immutable snapshot lock)
    const blockedSave = await POST(
      postReq({ action: 'save', text: '승인 중 무단 덮어쓰기', draftVersion: 2 }),
      { params },
    )
    expect(blockedSave.status).toBe(409)
    expect((await blockedSave.json()).code).toBe('APPROVAL_LOCKED')

    // 4. Cancel approval before claim (v2 -> v3), then direct edit & re-approve (v3 -> v4)
    const cancelRes = await POST(
      postReq({ action: 'cancel_approval', reason: '입고일 하루 연기 확인', draftVersion: 2 }),
      { params },
    )
    expect(cancelRes.status).toBe(200)
    expect((await cancelRes.json()).reply).toMatchObject({
      state: 'drafted',
      draftVersion: 3,
      approvedText: null,
      approvedRevision: null,
    })

    state.user = { id: ACTOR_B }
    const approve2 = await POST(
      postReq({ action: 'approve', text: '안녕하세요. 모레 입고 예정으로 확인되었습니다.', draftVersion: 3 }),
      { params },
    )
    expect(approve2.status).toBe(200)
    const approve2Json = await approve2.json()
    expect(approve2Json.reply.draftVersion).toBe(4)
    expect(approve2Json.reply.approvedRevision).not.toBe(firstRevision)

    // 5. Simulate failed dispatch -> staff edits and directly re-approves (v4 -> v5)
    await db
      .update(inquiryReplyJobs)
      .set({
        state: 'failed',
        claimId: null,
        lastErrorCode: 'TIMEOUT',
        lastErrorSummary: '판매처 응답 시간 초과',
      })
      .where(eq(inquiryReplyJobs.inquiryId, INQUIRY_ID))

    const reapproveAfterFail = await POST(
      postReq({ action: 'approve', text: '안녕하세요. 모레 입고 예정으로 재안내드립니다.', draftVersion: 4 }),
      { params },
    )
    expect(reapproveAfterFail.status).toBe(200)
    const reapproveJson = await reapproveAfterFail.json()
    expect(reapproveJson.reply).toMatchObject({
      state: 'approved',
      draftVersion: 5,
      approvedText: '안녕하세요. 모레 입고 예정으로 재안내드립니다.',
      lastErrorCode: null,
      lastErrorSummary: null,
    })

    // 6. Verify immutable approval snapshots are preserved in append-only events,
    // and original inquiry question/answered_at are completely untouched!
    const allEvents = await db
      .select()
      .from(inquiryReplyEvents)
      .where(eq(inquiryReplyEvents.inquiryId, INQUIRY_ID))
      .orderBy(asc(inquiryReplyEvents.draftVersion))
    expect(allEvents.map((e) => e.eventType)).toEqual([
      'draft_saved',
      'approved',
      'approval_cancelled',
      'approved',
      'approved',
    ])
    const approvedEvents = allEvents.filter((e) => e.eventType === 'approved')
    expect(approvedEvents).toHaveLength(3)
    expect(approvedEvents[0].approvedBodySnapshot).toBe('안녕하세요. 내일 오전 입고 및 출고 예정입니다.')
    expect(approvedEvents[0].snapshotRevision).toBe(firstRevision)
    expect(approvedEvents[2].approvedBodySnapshot).toBe('안녕하세요. 모레 입고 예정으로 재안내드립니다.')

    const [inquiryRow] = await db.select().from(inquiries).where(eq(inquiries.id, INQUIRY_ID))
    expect(inquiryRow.question).toBe('가명 테스트 문의 원문: 재입고 일정이 언제인가요?')
    expect(inquiryRow.answeredAt).toBeNull()
    expect(inquiryRow.rawData.source).toBe('api')
  })

  it('loads and edits a bot-generated draft, supports hold and return_to_draft transitions', async () => {
    await db.insert(inquiryReplyJobs).values({
      inquiryId: INQUIRY_ID,
      workspaceId: WORKSPACE_A,
      marketplaceId: 'ohouse',
      state: 'drafted',
      draftText: '봇 초안: 기본 배송 기간은 2~3일입니다.',
      draftVersion: 1,
      authorType: 'bot',
    })

    const initialGet = await (await GET(getReq(), { params })).json()
    expect(initialGet.reply).toMatchObject({
      state: 'drafted',
      authorType: 'bot',
      draftVersion: 1,
    })

    // Edit bot draft manually (v1 -> v2)
    const editedRes = await POST(
      postReq({
        action: 'save',
        text: '수기 검수 완료: 출고 후 영업일 기준 1~2일 소요됩니다.',
        draftVersion: 1,
      }),
      { params },
    )
    expect(editedRes.status).toBe(200)
    expect((await editedRes.json()).reply).toMatchObject({
      state: 'drafted',
      authorType: 'manual',
      draftVersion: 2,
    })

    // Hold inquiry with reason (v2 -> v3)
    const holdRes = await POST(
      postReq({
        action: 'hold',
        reason: '물류팀 실재고 확인 대기',
        draftVersion: 2,
      }),
      { params },
    )
    expect(holdRes.status).toBe(200)
    expect((await holdRes.json()).reply).toMatchObject({
      state: 'held',
      holdReason: '물류팀 실재고 확인 대기',
      draftVersion: 3,
    })

    // Return to draft (v3 -> v4)
    const returnRes = await POST(
      postReq({
        action: 'return_to_draft',
        reason: '실재고 확인 완료',
        draftVersion: 3,
      }),
      { params },
    )
    expect(returnRes.status).toBe(200)
    expect((await returnRes.json()).reply).toMatchObject({
      state: 'drafted',
      holdReason: null,
      draftVersion: 4,
    })
  })

  it('enforces draft_version CAS (409 VERSION_CONFLICT with comparison data) and locks completed/processing/externally-answered inquiries', async () => {
    await POST(postReq({ action: 'save', text: '담당자 A 저장본', draftVersion: 0 }), { params })

    // Stale version 0 write fails with 409 and returns server text for diff comparison
    const staleRes = await POST(
      postReq({ action: 'save', text: '담당자 B 지연 저장본', draftVersion: 0 }),
      { params },
    )
    expect(staleRes.status).toBe(409)
    const staleJson = await staleRes.json()
    expect(staleJson.code).toBe('VERSION_CONFLICT')
    expect(staleJson.conflict).toMatchObject({
      expectedVersion: 0,
      currentVersion: 1,
      serverState: 'drafted',
      serverDraftText: '담당자 A 저장본',
    })

    // Lock when processing
    await db
      .update(inquiryReplyJobs)
      .set({ state: 'processing', claimId: 'claim-token-1' })
      .where(eq(inquiryReplyJobs.inquiryId, INQUIRY_ID))

    const lockedProcessing = await POST(
      postReq({ action: 'cancel_approval', draftVersion: 1 }),
      { params },
    )
    expect(lockedProcessing.status).toBe(409)
    expect((await lockedProcessing.json()).code).toBe('LOCKED_STATE')

    // Lock when completed
    await db
      .update(inquiryReplyJobs)
      .set({ state: 'completed', claimId: null, completedAt: new Date() })
      .where(eq(inquiryReplyJobs.inquiryId, INQUIRY_ID))

    const lockedCompleted = await POST(
      postReq({ action: 'save', text: '완료 후 수정 시도', draftVersion: 1 }),
      { params },
    )
    expect(lockedCompleted.status).toBe(409)
    expect((await lockedCompleted.json()).code).toBe('LOCKED_STATE')
  })

  it('supports manual complete action from /cs/inquiries and immediately locks the inquiry as completed', async () => {
    const completeRes = await POST(
      postReq({
        action: 'complete',
        text: '판매처에서 직접 답변 완료했습니다.',
        reason: '에이블리 수동 답변 확인',
        draftVersion: 0,
      }),
      { params },
    )
    expect(completeRes.status).toBe(200)
    const completeJson = await completeRes.json()
    expect(completeJson.reply).toMatchObject({
      state: 'completed',
      completionSource: 'external',
      draftVersion: 1,
    })
    expect(completeJson.answeredAt).toBeTruthy()

    const [inqAfter] = await db.select().from(inquiries).where(eq(inquiries.id, INQUIRY_ID))
    expect(inqAfter.answeredAt).not.toBeNull()
    expect(inqAfter.rawData.answer).toBe('판매처에서 직접 답변 완료했습니다.')

    const [jobAfter] = await db
      .select()
      .from(inquiryReplyJobs)
      .where(eq(inquiryReplyJobs.inquiryId, INQUIRY_ID))
    expect(jobAfter.state).toBe('completed')
    expect(jobAfter.completionSource).toBe('external')

    // Further edits are locked
    const editAfterComplete = await POST(
      postReq({ action: 'approve', text: '완료 후 재승인 시도', draftVersion: 1 }),
      { params },
    )
    expect(editAfterComplete.status).toBe(409)
    expect((await editAfterComplete.json()).code).toBe('LOCKED_STATE')
  })
})

describe('/api/cs/inquiries/[id] ORCA_INQUIRY_WEBHOOK_URL non-blocking notification', () => {
  const params = Promise.resolve({ id: INQUIRY_ID })
  const originalWebhookUrl = process.env.ORCA_INQUIRY_WEBHOOK_URL

  const restoreWebhookEnv = () => {
    if (originalWebhookUrl === undefined) {
      delete process.env.ORCA_INQUIRY_WEBHOOK_URL
    } else {
      process.env.ORCA_INQUIRY_WEBHOOK_URL = originalWebhookUrl
    }
    vi.unstubAllGlobals()
  }

  it('skips fetch when ORCA_INQUIRY_WEBHOOK_URL is unset, blank, or non-http(s)', async () => {
    const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchSpy)

    try {
      delete process.env.ORCA_INQUIRY_WEBHOOK_URL
      const res1 = await POST(
        postReq({ action: 'approve', text: '정상 승인 답변입니다.', draftVersion: 0 }),
        { params },
      )
      expect(res1.status).toBe(200)
      expect(fetchSpy).not.toHaveBeenCalled()

      process.env.ORCA_INQUIRY_WEBHOOK_URL = 'ftp://invalid.example.com/webhook'
      const res2 = await POST(
        postReq({ action: 'hold', reason: '재고 확인 대기', draftVersion: 1 }),
        { params },
      )
      expect(res2.status).toBe(200)
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      restoreWebhookEnv()
    }
  })

  it('POSTs inquiry.approved (without holdReason or PII/body) on approve and inquiry.held (with holdReason) on hold, and skips non-target/failed actions', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)
    process.env.ORCA_INQUIRY_WEBHOOK_URL = 'https://hooks.example.test/orca-inquiry'

    try {
      // 1. Validation error (400 placeholder guard) -> must NOT call webhook
      const blockedRes = await POST(
        postReq({ action: 'approve', text: '답변 [확인 필요: 일정]', draftVersion: 0 }),
        { params },
      )
      expect(blockedRes.status).toBe(400)
      expect(fetchSpy).not.toHaveBeenCalled()

      // 2. Draft save (200) -> must NOT call webhook
      const saveRes = await POST(
        postReq({ action: 'save', text: '임시 저장 답변입니다.', draftVersion: 0 }),
        { params },
      )
      expect(saveRes.status).toBe(200)
      expect(fetchSpy).not.toHaveBeenCalled()

      // 3. Approve (200) -> calls webhook with inquiry.approved and minimal metadata only
      const approveRes = await POST(
        postReq({ action: 'approve', text: '고객 실명 홍길동 010-1234-5678 답변 본문', draftVersion: 1 }),
        { params },
      )
      expect(approveRes.status).toBe(200)
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      const [approveUrl, approveInit] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit]
      expect(approveUrl).toBe('https://hooks.example.test/orca-inquiry')
      expect(approveInit.method).toBe('POST')
      const approveBody = JSON.parse(String(approveInit.body)) as Record<string, unknown>
      expect(approveBody).toEqual({
        event: 'inquiry.approved',
        inquiryId: INQUIRY_ID,
        marketplaceId: 'ohouse',
        externalInquiryId: 'INQ-SYNTH-001',
        triggeredAt: expect.any(String),
      })
      expect('holdReason' in approveBody).toBe(false)
      expect(JSON.stringify(approveBody)).not.toContain('홍길동')
      expect(JSON.stringify(approveBody)).not.toContain('답변 본문')

      // 4. CAS conflict (409) -> must NOT call webhook
      const conflictRes = await POST(
        postReq({ action: 'hold', reason: '충돌 보류', draftVersion: 1 }),
        { params },
      )
      expect(conflictRes.status).toBe(409)
      expect(fetchSpy).toHaveBeenCalledTimes(1)

      // 5. Hold (200) -> calls webhook with inquiry.held and holdReason (capped to 200 chars)
      const longReason = '재고 확인 중 '.repeat(40)
      const holdRes = await POST(
        postReq({ action: 'hold', reason: longReason, draftVersion: 2 }),
        { params },
      )
      expect(holdRes.status).toBe(200)
      expect(fetchSpy).toHaveBeenCalledTimes(2)
      const [, holdInit] = fetchSpy.mock.calls[1] as unknown as [string, RequestInit]
      const holdBody = JSON.parse(String(holdInit.body)) as Record<string, unknown>
      expect(holdBody).toMatchObject({
        event: 'inquiry.held',
        inquiryId: INQUIRY_ID,
        marketplaceId: 'ohouse',
        externalInquiryId: 'INQ-SYNTH-001',
        triggeredAt: expect.any(String),
      })
      expect(typeof holdBody.holdReason).toBe('string')
      expect((holdBody.holdReason as string).length).toBeLessThanOrEqual(200)

      // 6. Manual complete (200) -> must NOT call webhook
      const completeRes = await POST(
        postReq({ action: 'complete', text: '직접 완료', draftVersion: 3 }),
        { params },
      )
      expect(completeRes.status).toBe(200)
      expect(fetchSpy).toHaveBeenCalledTimes(2)
    } finally {
      restoreWebhookEnv()
    }
  })

  it('still returns HTTP 200 when webhook fails with 5xx or network error', async () => {
    process.env.ORCA_INQUIRY_WEBHOOK_URL = 'https://hooks.example.test/failing-endpoint'

    try {
      const rejectFetch = vi.fn(async () => {
        throw new Error('ECONNREFUSED')
      })
      vi.stubGlobal('fetch', rejectFetch)

      const approveRes = await POST(
        postReq({ action: 'approve', text: '네트워크 오류에도 200 반환', draftVersion: 0 }),
        { params },
      )
      expect(approveRes.status).toBe(200)
      expect(rejectFetch).toHaveBeenCalledTimes(1)

      const serverErrFetch = vi.fn(async () => new Response('upstream error', { status: 503 }))
      vi.stubGlobal('fetch', serverErrFetch)

      const holdRes = await POST(
        postReq({ action: 'hold', reason: '웹훅 503 무시 확인', draftVersion: 1 }),
        { params },
      )
      expect(holdRes.status).toBe(200)
      expect(serverErrFetch).toHaveBeenCalledTimes(1)
    } finally {
      restoreWebhookEnv()
    }
  })

  it('returns full verbatim multiline question and sanitized images from raw_data and question text', async () => {
    const multilineQuestion = [
      '■ 요청 사항',
      '교환 요청드립니다.',
      '첨부 URL: https://prs.ohouse.com/uploads/inline-check.jpg?w=1080',
      '■ 확인된 내용',
      '상세 내용 전문이 절삭 없이 반환되어야 합니다.',
    ].join('\n')

    await db
      .update(inquiries)
      .set({
        question: multilineQuestion,
        rawData: {
          source: 'bot-ingest',
          images: [
            'https://prs.ohouse.com/uploads/raw-check.webp',
            'javascript:alert(1)',
            'data:image/png;base64,AAAA',
          ],
        },
      })
      .where(eq(inquiries.id, INQUIRY_ID))

    const res = await GET(getReq(), { params })
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.inquiry.question).toBe(multilineQuestion)
    expect(json.inquiry.images).toEqual([
      'https://prs.ohouse.com/uploads/raw-check.webp',
      'https://prs.ohouse.com/uploads/inline-check.jpg?w=1080',
    ])
  })
})
