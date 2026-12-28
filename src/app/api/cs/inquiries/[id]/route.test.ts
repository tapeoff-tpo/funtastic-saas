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
      user_id uuid NOT NULL,
      marketplace_id varchar(50) NOT NULL,
      marketplace_order_id varchar(255),
      status text,
      collected_at timestamptz,
      updated_at timestamptz
    );
    CREATE TABLE order_items (
      id uuid PRIMARY KEY,
      order_id uuid NOT NULL,
      product_name text NOT NULL,
      option_text text,
      quantity integer NOT NULL,
      sku varchar(100)
    );
    CREATE TABLE products (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL,
      internal_sku varchar(100) NOT NULL,
      name text NOT NULL,
      description text,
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
  `)
  const migration013 = readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/013_add_inquiries.sql'),
    'utf8',
  )
  const migration0070 = readFileSync(
    path.resolve(process.cwd(), 'src/lib/db/migrations/0070_inquiry_reply_jobs.sql'),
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
  await pg.exec('TRUNCATE inquiry_reply_events, inquiry_reply_jobs, inquiries, shipments, products, order_items, orders CASCADE')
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
    expect((await POST(postReq({ action: 'approve', text: '안내 [확인 필요: 일정]', draftVersion: 0 }), { params })).status).toBe(400)
    expect((await POST(postReq({ action: 'dispatch_to_mall', text: '답변', draftVersion: 0 }), { params })).status).toBe(400)
  })

  it('supports manual draft save, immutable approval snapshot, pre-claim cancel, re-edit, and re-approval while preserving original inquiry and revision history', async () => {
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
      botDispatchEnabled: false,
    })

    // 2. Attempting to approve unsaved edited text fails with 409 UNSAVED_DRAFT_MISMATCH
    const mismatchApprove = await POST(
      postReq({ action: 'approve', text: '저장 안 한 변경 본문', draftVersion: 1 }),
      { params },
    )
    expect(mismatchApprove.status).toBe(409)
    expect((await mismatchApprove.json()).code).toBe('UNSAVED_DRAFT_MISMATCH')

    // 3. Approve exact saved text (v1 -> v2)
    const approve1 = await POST(
      postReq({ action: 'approve', text: '안녕하세요. 내일 입고 예정입니다.', draftVersion: 1 }),
      { params },
    )
    expect(approve1.status).toBe(200)
    const approve1Json = await approve1.json()
    const firstRevision = approve1Json.reply.approvedRevision
    expect(firstRevision).toBeTruthy()
    expect(approve1Json.reply).toMatchObject({
      state: 'approved',
      draftVersion: 2,
      approvedText: '안녕하세요. 내일 입고 예정입니다.',
      approvedVersion: 2,
      botDispatchEnabled: false,
    })

    // 4. Direct save while approved is blocked (immutable snapshot lock)
    const blockedSave = await POST(
      postReq({ action: 'save', text: '승인 중 무단 덮어쓰기', draftVersion: 2 }),
      { params },
    )
    expect(blockedSave.status).toBe(409)
    expect((await blockedSave.json()).code).toBe('APPROVAL_LOCKED')

    // 5. Cancel approval before claim (v2 -> v3), edit & save (v3 -> v4), re-approve (v4 -> v5)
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
    const save2 = await POST(
      postReq({ action: 'save', text: '안녕하세요. 모레 입고 예정으로 확인되었습니다.', draftVersion: 3 }),
      { params },
    )
    expect(save2.status).toBe(200)
    expect((await save2.json()).reply).toMatchObject({
      state: 'drafted',
      draftVersion: 4,
      authorId: ACTOR_B,
    })

    const approve2 = await POST(
      postReq({ action: 'approve', text: '안녕하세요. 모레 입고 예정으로 확인되었습니다.', draftVersion: 4 }),
      { params },
    )
    expect(approve2.status).toBe(200)
    const approve2Json = await approve2.json()
    expect(approve2Json.reply.draftVersion).toBe(5)
    expect(approve2Json.reply.approvedRevision).not.toBe(firstRevision)

    // 6. Verify both immutable approval snapshots are preserved in append-only events,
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
      'draft_saved',
      'approved',
    ])
    const approvedEvents = allEvents.filter((e) => e.eventType === 'approved')
    expect(approvedEvents).toHaveLength(2)
    expect(approvedEvents[0].approvedBodySnapshot).toBe('안녕하세요. 내일 입고 예정입니다.')
    expect(approvedEvents[0].snapshotRevision).toBe(firstRevision)
    expect(approvedEvents[1].approvedBodySnapshot).toBe('안녕하세요. 모레 입고 예정으로 확인되었습니다.')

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
})
