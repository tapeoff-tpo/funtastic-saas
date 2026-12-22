import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'
import { eq } from 'drizzle-orm'
import { claims, inquiries, orders } from '@/lib/db/schema'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/db', () => ({ get db() { return state.db } }))
vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: '00000000-0000-0000-0000-000000000001' } } }) },
  }),
}))
vi.mock('@/lib/auth/menu-access', () => ({
  assertMenuEdit: async () => undefined,
  assertMenuAccess: async () => undefined,
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async () => '00000000-0000-0000-0000-000000000001',
}))

import { POST } from './route'
import { PATCH as patchClaim } from '@/app/api/claims/[id]/route'
import { upsertClaim } from '@/lib/jobs/workers/order-collector'
import { upsertInquiries } from '@/lib/orders/inquiry-queries'
import { GET as getInquiryEvidence, POST as saveInquiryDraft } from '@/app/api/cs/inquiries/[id]/route'

const pg = new PGlite()
const db = drizzle(pg)
const userId = '00000000-0000-0000-0000-000000000001'
const claimId = '00000000-0000-0000-0000-000000000002'
const params = Promise.resolve({ id: claimId })
const values = {
  logistics: 'done',
  staff: 'processing',
  assignee: '담당자',
  marketplace: 'confirmed',
  resultNote: '판매처 화면에서 완료 확인',
}

function request(body: object, method = 'POST') {
  return new NextRequest('http://localhost/api', { method, body: JSON.stringify(body) })
}

beforeAll(async () => {
  state.db = db
  await pg.exec(`
    CREATE TABLE orders (
      id uuid PRIMARY KEY,
      user_id uuid,
      marketplace_id text,
      marketplace_order_id text,
      status text,
      marketplace_status text,
      collected_at timestamptz,
      updated_at timestamptz
    );
    CREATE TABLE order_items (
      id uuid PRIMARY KEY,
      order_id uuid,
      marketplace_item_id text,
      product_name text,
      option_text text,
      quantity integer,
      sku text
    );
    CREATE TABLE products (
      id uuid PRIMARY KEY,
      user_id uuid,
      internal_sku text,
      name text,
      description text,
      updated_at timestamptz
    );
    CREATE TABLE shipments (
      id uuid PRIMARY KEY,
      order_id uuid,
      user_id uuid,
      carrier_name text,
      tracking_number text,
      shipped_at timestamptz,
      updated_at timestamptz
    );
    CREATE TABLE claims (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid,
      user_id uuid NOT NULL,
      marketplace_id text NOT NULL,
      marketplace_claim_id text NOT NULL,
      claim_type text NOT NULL,
      claim_status text NOT NULL,
      reason text,
      raw_data jsonb,
      requested_at timestamptz NOT NULL,
      created_at timestamptz DEFAULT now() NOT NULL,
      updated_at timestamptz DEFAULT now() NOT NULL,
      UNIQUE(marketplace_id, marketplace_claim_id)
    );
    CREATE TABLE inquiries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      marketplace_id text NOT NULL,
      marketplace_inquiry_id text NOT NULL,
      marketplace_order_id text,
      order_id uuid,
      inquiry_type text NOT NULL,
      question text NOT NULL,
      answered_at timestamptz,
      requested_at timestamptz NOT NULL,
      raw_data jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(user_id, marketplace_id, marketplace_inquiry_id)
    );
  `)
  await db.insert(claims).values({
    id: claimId,
    userId,
    marketplaceId: 'coupang',
    marketplaceClaimId: 'ref',
    claimType: 'return',
    claimStatus: 'requested',
    reason: 'original',
    requestedAt: new Date(),
    rawData: { source: 'market' },
  })
})

afterAll(async () => pg.close())

describe('claim workflow persistence', () => {
  it('requires evidence for a manual mall result', async () => {
    expect((await POST(request({ ...values, resultNote: '' }), { params })).status).toBe(400)
  })

  it('persists separate stages, rejects stale changes and preserves them through recollection', async () => {
    const response = await POST(request(values), { params })
    expect(response.status).toBe(200)
    const { workflow } = await response.json()
    expect(workflow).toMatchObject(values)
    expect((await POST(request({ ...values, revision: 'stale' }), { params })).status).toBe(409)
    expect(
      await upsertClaim(
        {
          marketplaceClaimId: 'ref',
          marketplaceId: 'coupang',
          marketplaceOrderId: 'order',
          claimType: 'return',
          claimStatus: 'completed',
          reason: 'changed',
          requestedAt: new Date(),
          rawData: { source: 'new' },
        },
        userId,
      ),
    ).toBe(false)
    const [stored] = await db.select().from(claims).where(eq(claims.id, claimId))
    expect(stored.reason).toBe('original')
    expect(stored.claimStatus).toBe('requested')
    expect(stored.rawData).toMatchObject({ source: 'market', _csWorkflow: values })
  })

  it('registers an unmatched claim with its marketplace order reference', async () => {
    expect(
      await upsertClaim(
        {
          marketplaceClaimId: 'unlinked',
          marketplaceId: 'coupang',
          marketplaceOrderId: 'missing',
          claimType: 'cancel',
          claimStatus: 'requested',
          reason: 'reason',
          requestedAt: new Date(),
          rawData: { source: 'market' },
        },
        userId,
      ),
    ).toBe(true)
    const [stored] = await db.select().from(claims).where(eq(claims.marketplaceClaimId, 'unlinked'))
    expect(stored.orderId).toBeNull()
    expect(stored.rawData).toMatchObject({ marketplaceOrderId: 'missing', source: 'market' })
  })

  it('completes a cancel claim via PATCH without cancelling the linked SaaS order', async () => {
    const shippedOrderId = '00000000-0000-0000-0000-000000000020'
    const cancelClaimId = '00000000-0000-0000-0000-000000000021'
    await pg.query(
      `INSERT INTO orders (id, user_id, marketplace_id, marketplace_order_id, status, collected_at, updated_at)
       VALUES ($1, $2, 'coupang', 'order-cancel-1', 'shipped', now(), now())`,
      [shippedOrderId, userId],
    )
    await db.insert(claims).values({
      id: cancelClaimId,
      orderId: shippedOrderId,
      userId,
      marketplaceId: 'coupang',
      marketplaceClaimId: 'cancel-claim-1',
      claimType: 'cancel',
      claimStatus: 'requested',
      reason: '고객 취소 요청',
      requestedAt: new Date(),
      rawData: { source: 'market' },
    })

    const res = await patchClaim(request({ claimStatus: 'completed' }, 'PATCH'), {
      params: Promise.resolve({ id: cancelClaimId }),
    })
    expect(res.status).toBe(200)

    const [claimRow] = await db.select().from(claims).where(eq(claims.id, cancelClaimId))
    const [orderRow] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, shippedOrderId))
    expect(claimRow.claimStatus).toBe('completed')
    expect(orderRow.status).toBe('shipped')
  })
})

describe('inquiry recollection', () => {
  it('preserves the saved draft while refreshing source fields and supports internal approval', async () => {
    const inquiryId = '00000000-0000-0000-0000-000000000003'
    await db.insert(inquiries).values({
      id: inquiryId,
      userId,
      marketplaceId: 'coupang',
      marketplaceInquiryId: 'inq',
      inquiryType: 'online',
      question: '배송 문의',
      requestedAt: new Date(),
      rawData: { source: 'old' },
    })
    const inquiryParams = Promise.resolve({ id: inquiryId })
    const saveRes = await saveInquiryDraft(
      request({ action: 'save', text: '확인 후 안내하겠습니다.' }),
      { params: inquiryParams },
    )
    expect(saveRes.status).toBe(200)
    const { draft: savedDraft } = await saveRes.json()

    await upsertInquiries(userId, 'coupang', [
      {
        marketplaceId: 'coupang',
        marketplaceInquiryId: 'inq',
        inquiryType: 'online',
        question: '배송 문의',
        requestedAt: new Date(),
        rawData: { source: 'new' },
      },
    ])
    const [stored] = await db.select().from(inquiries).where(eq(inquiries.id, inquiryId))
    expect(stored.rawData).toMatchObject({
      source: 'new',
      _csDraft: { text: '확인 후 안내하겠습니다.', status: 'draft' },
    })
    expect(
      (await saveInquiryDraft(request({ action: 'approve', text: '[확인 필요: 답변]' }), { params: inquiryParams }))
        .status,
    ).toBe(400)

    const approveRes = await saveInquiryDraft(
      request({ action: 'approve', text: '확인 후 안내하겠습니다.', revision: savedDraft.revision }),
      { params: inquiryParams },
    )
    expect(approveRes.status).toBe(200)
    const [approvedRow] = await db.select().from(inquiries).where(eq(inquiries.id, inquiryId))
    expect(approvedRow.answeredAt).toBeNull()
    expect(approvedRow.rawData).toMatchObject({
      source: 'new',
      _csDraft: { text: '확인 후 안내하겠습니다.', status: 'approved' },
    })
  })
})

describe('inquiry evidence', () => {
  it('returns matching workspace order, exact SKU master, shipment and answered inquiry history', async () => {
    const orderId = '00000000-0000-0000-0000-000000000010'
    const inquiryId = '00000000-0000-0000-0000-000000000011'
    await pg.query(
      `INSERT INTO orders (id,user_id,marketplace_id,marketplace_order_id,status,collected_at,updated_at) VALUES ($1,$2,'coupang','order-1','shipped',now(),now())`,
      [orderId, userId],
    )
    await pg.query(
      `INSERT INTO order_items VALUES ('00000000-0000-0000-0000-000000000012',$1,'item','주문 상품','옵션',2,'sku-1')`,
      [orderId],
    )
    await pg.query(
      `INSERT INTO products VALUES ('00000000-0000-0000-0000-000000000013',$1,'sku-1','마스터 상품','설명',now())`,
      [userId],
    )
    await pg.query(
      `INSERT INTO shipments VALUES ('00000000-0000-0000-0000-000000000014',$1,$2,'택배','123',now(),now())`,
      [orderId, userId],
    )
    await pg.query(
      `INSERT INTO inquiries (id,user_id,marketplace_id,marketplace_inquiry_id,order_id,inquiry_type,question,answered_at,requested_at) VALUES ($1,$2,'coupang','current',$3,'online','현재',null,now()), ('00000000-0000-0000-0000-000000000015',$2,'coupang','prior',$3,'online','과거 질문',now(),now())`,
      [inquiryId, userId, orderId],
    )
    const response = await getInquiryEvidence(new NextRequest('http://localhost/api'), {
      params: Promise.resolve({ id: inquiryId }),
    })
    expect(response.status).toBe(200)
    const { evidence } = await response.json()
    expect(evidence.items[0]).toMatchObject({ name: '주문 상품', quantity: 2 })
    expect(evidence.masterProducts[0]).toMatchObject({ sku: 'sku-1', name: '마스터 상품' })
    expect(evidence.delivery[0]).toMatchObject({ tracking: '123' })
    expect(evidence.history[0]).toMatchObject({ question: '과거 질문' })
  })
})
