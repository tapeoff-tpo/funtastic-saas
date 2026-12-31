import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'

const state = vi.hoisted(() => ({
  db: null as unknown,
  authUser: null as { id: string } | null,
  allowAccess: true,
  allowEdit: true,
}))

vi.mock('@/lib/db', () => ({ get db() { return state.db } }))
vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.authUser }, error: null }) } }),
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
  getWorkspaceUserId: async (uid: string) => uid,
}))
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
}))

import { revalidatePath, revalidateTag } from 'next/cache'
import { GET as botGet, POST as botPost } from '@/app/api/bot/ingest/route'
import { POST as botOrdersPost } from '@/app/api/bot/ingest/orders/route'
import { getCsTickets } from '@/lib/cs/queries'
import { getClaims } from '@/lib/orders/claims-queries'
import { upsertClaim } from '@/lib/jobs/workers/order-collector'
import { upsertInquiries } from '@/lib/orders/inquiry-queries'

const pg = new PGlite()
const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'

function makeReq(body: unknown, headers: Record<string, string> = {}, url = 'http://localhost/api/bot/ingest') {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

beforeAll(async () => {
  state.db = drizzle(pg, { schema })
  await pg.exec(`
    CREATE TYPE order_status AS ENUM ('new', 'confirmed', 'preparing', 'ready', 'shipped', 'delivering', 'delivered', 'cancelled');
    CREATE TYPE claim_type AS ENUM ('cancel', 'return', 'exchange');
    CREATE TYPE claim_status AS ENUM ('requested', 'processing', 'completed', 'rejected', 'withdrawn');
    CREATE TYPE user_role AS ENUM ('super_admin', 'admin');

    CREATE TABLE user_profiles (
      id uuid PRIMARY KEY,
      email text NOT NULL,
      role user_role NOT NULL DEFAULT 'admin',
      display_name text,
      created_by uuid,
      deactivated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE marketplace_connections (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      marketplace_id varchar(50) NOT NULL,
      store_alias varchar(100) NOT NULL DEFAULT 'default',
      display_name varchar(100) NOT NULL,
      metadata jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      internal_no varchar(8) NOT NULL,
      user_id uuid NOT NULL,
      connection_id uuid,
      marketplace_id varchar(50) NOT NULL,
      marketplace_order_id varchar(200) NOT NULL,
      status order_status NOT NULL DEFAULT 'new',
      previous_status order_status,
      buyer_name varchar(200) NOT NULL,
      buyer_phone varchar(50),
      buyer_phone2 varchar(50),
      recipient_name varchar(200) NOT NULL,
      recipient_phone varchar(50),
      recipient_phone2 varchar(50),
      shipping_address jsonb,
      ordered_at timestamptz NOT NULL,
      total_amount numeric(12, 2) NOT NULL,
      is_held boolean NOT NULL DEFAULT false,
      hold_reason text,
      held_at timestamptz,
      logistics_message varchar(200),
      delivery_message varchar(500),
      raw_data jsonb,
      marketplace_status varchar(100),
      marketplace_collection_status varchar(50),
      collected_at timestamptz,
      shipping_type varchar(50),
      shipping_fee numeric(12, 2),
      is_copy boolean NOT NULL DEFAULT false,
      mapped_at timestamptz,
      mapped_by_user_id uuid,
      preparing_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX orders_marketplace_unique ON orders (marketplace_id, marketplace_order_id) WHERE is_copy = false;
    CREATE UNIQUE INDEX orders_user_internal_no_unique ON orders (user_id, internal_no);

    CREATE TABLE order_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      marketplace_item_id varchar(200),
      product_name text NOT NULL,
      option_text text,
      quantity integer NOT NULL DEFAULT 1,
      unit_price numeric(12, 2) NOT NULL,
      sku varchar(100),
      sku_multiplier integer NOT NULL DEFAULT 1,
      fulfillment_code varchar(50) DEFAULT 'normal',
      locked_sku varchar(100),
      locked_product_name text,
      locked_option_name text,
      locked_quantity integer,
      locked_mapping_code_id uuid,
      locked_mapping_code varchar(100),
      locked_components jsonb,
      locked_at timestamptz,
      locked_by_user_id uuid
    );

    CREATE TABLE inventory (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      sku varchar(100) NOT NULL,
      quantity integer NOT NULL DEFAULT 0
    );

    CREATE TABLE products (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      internal_sku varchar(100) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE claims (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid REFERENCES orders(id),
      user_id uuid NOT NULL,
      marketplace_id varchar(50) NOT NULL,
      marketplace_claim_id varchar(200) NOT NULL,
      claim_type claim_type NOT NULL,
      claim_status claim_status NOT NULL DEFAULT 'requested',
      reason text,
      raw_data jsonb,
      requested_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX claims_marketplace_unique ON claims (marketplace_id, marketplace_claim_id);

    CREATE TABLE inquiries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      marketplace_id varchar(50) NOT NULL,
      marketplace_inquiry_id varchar(255) NOT NULL,
      marketplace_order_id varchar(255),
      order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
      inquiry_type varchar(50) NOT NULL,
      question text NOT NULL,
      answered_at timestamptz,
      requested_at timestamptz NOT NULL,
      raw_data jsonb NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX inquiries_user_market_external_uniq ON inquiries (user_id, marketplace_id, marketplace_inquiry_id);
  `)

  await pg.query(
    `INSERT INTO user_profiles (id, email, role, display_name) VALUES ($1, 'admin123@funtastic.local', 'super_admin', 'admin123')`,
    [WORKSPACE_USER_ID],
  )
  await pg.query(
    `INSERT INTO inventory (user_id, sku, quantity) VALUES ($1, 'SKU-KEEP-1', 100)`,
    [WORKSPACE_USER_ID],
  )
})

afterEach(() => {
  delete process.env.BOT_INGEST_API_TOKEN
  delete process.env.BOT_INGEST_API_TOKENS
  delete process.env.BOT_INGEST_WORKSPACE_USER_ID
  state.authUser = null
  state.allowAccess = true
  state.allowEdit = true
})

afterAll(async () => {
  await pg.close()
})

describe('bot ingest API authentication & authorization', () => {
  it('enforces bot token auth, scoped marketplace permissions, and session auth', async () => {
    // No token & no session -> 401
    const unauth = await botPost(makeReq({ marketplaceId: 'ably', entityType: 'inquiry', inquiryId: 'a1', question: 'hi', requestedAt: '2026-12-20T10:00:00Z' }))
    expect(unauth.status).toBe(401)

    // Token sent when server not configured -> 503
    const unconfigured = await botPost(
      makeReq(
        { marketplaceId: 'ably', entityType: 'inquiry', inquiryId: 'a1', question: 'hi', requestedAt: '2026-12-20T10:00:00Z' },
        { authorization: 'Bearer test-secret-token' },
      ),
    )
    expect(unconfigured.status).toBe(503)

    // Wrong token when configured -> 401
    process.env.BOT_INGEST_API_TOKEN = 'test-secret-token'
    const badToken = await botPost(
      makeReq(
        { marketplaceId: 'ably', entityType: 'inquiry', inquiryId: 'a1', question: 'hi', requestedAt: '2026-12-20T10:00:00Z' },
        { authorization: 'Bearer wrong-token' },
      ),
    )
    expect(badToken.status).toBe(401)

    // GET /api/bot/ingest with valid token -> 200
    const getSpec = await botGet(
      new NextRequest('http://localhost/api/bot/ingest', {
        method: 'GET',
        headers: { authorization: 'Bearer test-secret-token' },
      }),
    )
    expect(getSpec.status).toBe(200)
    const specJson = await getSpec.json()
    expect(specJson.supportedMarketplaces.length).toBeGreaterThanOrEqual(30)

    // Scoped token denies disallowed marketplace per item
    process.env.BOT_INGEST_API_TOKENS = JSON.stringify({
      'ably-bot': { token: 'ably-only-token', marketplaces: ['ably'] },
    })
    const scopedRes = await botPost(
      makeReq(
        {
          dryRun: true,
          marketplaceId: 'toss-shopping',
          entityType: 'inquiry',
          inquiryId: 'q-denied',
          question: 'test',
          requestedAt: '2026-12-20T10:00:00Z',
        },
        { authorization: 'Bearer ably-only-token' },
      ),
    )
    expect(scopedRes.status).toBe(200)
    const scopedBody = await scopedRes.json()
    expect(scopedBody.results[0]).toMatchObject({ status: 'error', reasonCode: 'FORBIDDEN_MARKETPLACE' })

    // Session auth with edit denied -> 403
    state.authUser = { id: WORKSPACE_USER_ID }
    state.allowEdit = false
    const forbidden = await botPost(makeReq({ marketplaceId: 'ably', entityType: 'inquiry', inquiryId: 'a1', question: 'hi', requestedAt: '2026-12-20T10:00:00Z' }))
    expect(forbidden.status).toBe(403)
  })
})

describe('bot ingest non-destructive idempotency, conflict checks, and collector guards', () => {
  it('skips an existing copy-only order for dry run and concurrent commits', async () => {
    process.env.BOT_INGEST_API_TOKEN = 'bot-token-copy'
    await pg.query(`INSERT INTO orders (internal_no, user_id, marketplace_id, marketplace_order_id, status, buyer_name, recipient_name, ordered_at, total_amount, is_copy)
      VALUES ('COPY0001', $1, 'ably', 'COPY-ONLY', 'new', 'source', 'source', now(), '10', true)`, [WORKSPACE_USER_ID])
    const body = { marketplaceId: 'ably', orders: [{ marketplaceOrderId: 'COPY-ONLY', orderedAt: '2026-12-01T00:00:00Z', buyerName: 'buyer', items: [{ productName: 'item', quantity: 1, unitPrice: 10 }] }] }
    const headers = { authorization: 'Bearer bot-token-copy' }
    const dry = await botPost(makeReq({ ...body, dryRun: true }, headers))
    expect((await dry.json()).summary.skippedDuplicate).toBe(1)
    const responses = await Promise.all([botPost(makeReq(body, headers)), botPost(makeReq(body, headers))])
    for (const response of responses) expect((await response.json()).summary.skippedDuplicate).toBe(1)
    const rows = await pg.query(`SELECT is_copy FROM orders WHERE marketplace_order_id = 'COPY-ONLY'`)
    expect(rows.rows).toEqual([{ is_copy: true }])
    await pg.query(`DELETE FROM orders WHERE marketplace_order_id = 'COPY-ONLY'`)
  })

  it('supports dryRun with 0 DB writes, preserves existing orders/inventory, and creates no copy orders', async () => {
    process.env.BOT_INGEST_API_TOKEN = 'bot-token-1'

    // Seed an existing confirmed order
    const existingOrderInsert = await pg.query(
      `INSERT INTO orders (internal_no, user_id, marketplace_id, marketplace_order_id, status, buyer_name, recipient_name, ordered_at, total_amount)
       VALUES ('EXT00001', $1, 'ably', 'ABLY-EXIST-1', 'confirmed', '기존구매자', '기존수령자', '2026-12-01T00:00:00Z', '55000')
       RETURNING id`,
      [WORKSPACE_USER_ID],
    )
    const existingOrderId = (existingOrderInsert.rows[0] as { id: string }).id

    const payload = {
      marketplaceId: 'ably',
      orders: [
        {
          marketplaceOrderId: 'ABLY-EXIST-1',
          orderedAt: '2026-12-01T00:00:00Z',
          buyerName: '덮어쓰기시도',
          totalAmount: 99999,
          items: [{ marketplaceItemId: 'ITEM-EXIST-1', productName: '새상품명', quantity: 1, unitPrice: 99999 }],
        },
        {
          marketplaceOrderId: 'ABLY-NEW-1',
          orderedAt: '2026-12-20T09:00:00+09:00',
          buyerName: '신규구매자',
          recipientName: '신규수령자',
          totalAmount: 30000,
          items: [
            { marketplaceItemId: 'ITEM-NEW-1', productName: '상품1', quantity: 1, unitPrice: 10000, sku: 'SKU-KEEP-1' },
            { marketplaceItemId: 'ITEM-NEW-2', productName: '상품2', quantity: 2, unitPrice: 10000 },
          ],
        },
      ],
    }

    // Dry run -> 0 DB writes
    const dryRes = await botPost(makeReq({ ...payload, dryRun: true }, { authorization: 'Bearer bot-token-1' }))
    expect(dryRes.status).toBe(200)
    const dryJson = await dryRes.json()
    expect(dryJson.dryRun).toBe(true)
    expect(dryJson.summary).toMatchObject({ received: 2, wouldInsert: 1, skippedDuplicate: 1, conflict: 0, error: 0 })
    const countAfterDry = await pg.query(`SELECT count(*)::int AS n FROM orders WHERE marketplace_order_id = 'ABLY-NEW-1'`)
    expect((countAfterDry.rows[0] as { n: number }).n).toBe(0)

    // Commit
    const commitRes = await botPost(makeReq(payload, { authorization: 'Bearer bot-token-1' }))
    expect(commitRes.status).toBe(200)
    const commitJson = await commitRes.json()
    expect(commitJson.summary).toMatchObject({ received: 2, inserted: 1, skippedDuplicate: 1, conflict: 0, error: 0 })

    // Re-commit -> 100% skipped_duplicate
    const repeatRes = await botPost(makeReq(payload, { authorization: 'Bearer bot-token-1' }))
    const repeatJson = await repeatRes.json()
    expect(repeatJson.summary).toMatchObject({ received: 2, inserted: 0, skippedDuplicate: 2, conflict: 0, error: 0 })

    // Existing order untouched & zero copy orders created
    const existingCheck = await pg.query(`SELECT status, buyer_name, total_amount FROM orders WHERE id = $1`, [existingOrderId])
    expect(existingCheck.rows[0]).toMatchObject({ status: 'confirmed', buyer_name: '기존구매자', total_amount: '55000.00' })

    const copyCount = await pg.query(`SELECT count(*)::int AS n FROM orders WHERE is_copy = true`)
    expect((copyCount.rows[0] as { n: number }).n).toBe(0)

    // New multi-item order created 1 order row + 2 order_items rows
    const newItems = await pg.query(
      `SELECT oi.product_name FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.marketplace_order_id = 'ABLY-NEW-1' ORDER BY oi.product_name`,
    )
    expect(newItems.rows.map((r) => (r as { product_name: string }).product_name)).toEqual(['상품1', '상품2'])

    // Inventory untouched
    const inv = await pg.query(`SELECT quantity FROM inventory WHERE sku = 'SKU-KEEP-1'`)
    expect((inv.rows[0] as { quantity: number }).quantity).toBe(100)
  })

  it('ingests claims and orderless inquiries with timestamp/rawData preservation, collision checks, and collector guards', async () => {
    process.env.BOT_INGEST_API_TOKEN = 'bot-token-1'

    const res = await botPost(
      makeReq(
        {
          claims: [
            {
              marketplaceId: 'ably',
              claimId: 'CLM-LINKED-1',
              orderNumber: 'ABLY-EXIST-1',
              claimType: 'return',
              claimStatus: 'requested',
              reason: '상품 불량',
              productName: '에이블리 테스트 상품',
              requestedAt: '2026-12-10T03:00:00Z',
            },
            {
              marketplaceId: 'domeggook',
              no: 'DG-100',
              status: '반품접수',
              dateApply: '2026.12.11 10:00:00',
              reason: '부분 반품 1',
            },
            {
              marketplaceId: 'domeggook',
              no: 'DG-100',
              status: '반품완료',
              dateApply: '2026.12.12 10:00:00',
              reason: '부분 반품 2',
            },
          ],
          inquiries: [
            {
              marketplaceId: 'always',
              inquiryId: 'INQ-NO-ORDER-1',
              orderNumber: null,
              inquiryType: 'product',
              question: '주문번호 없는 문의 원문',
              requestedAt: '2026-11-01T00:00:00Z',
              answeredAt: null,
            },
            {
              marketplaceId: 'ownerclan',
              vidx: 'V1',
              board_idx: 'B99',
              orderNumber: 'OC-MISSING-ORD',
              inquiryType: 'online',
              question: '답변 완료 문의 원문',
              answer: '정상 출고 안내드렸습니다.',
              requestedAt: '2026-12-05 09:30:00',
              answeredAt: '2026-12-05 11:00:00',
            },
          ],
        },
        { authorization: 'Bearer bot-token-1', 'x-bot-id': 'cs-coordinator' },
      ),
    )

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.summary).toMatchObject({ received: 5, inserted: 5, skippedDuplicate: 0, conflict: 0, error: 0 })

    // Verify collision detection when same claimId is sent with different claimType
    const collisionRes = await botPost(
      makeReq(
        {
          marketplaceId: 'ably',
          entityType: 'claim',
          claimId: 'CLM-LINKED-1',
          orderNumber: 'ABLY-EXIST-1',
          claimType: 'exchange',
          claimStatus: 'requested',
          requestedAt: '2026-12-10T03:00:00Z',
        },
        { authorization: 'Bearer bot-token-1' },
      ),
    )
    const collisionBody = await collisionRes.json()
    expect(collisionBody.results[0]).toMatchObject({ status: 'conflict', reasonCode: 'CLAIM_ID_COLLISION' })

    // Verify timestamps, order_id nullability, and rawData preserved
    const inqRow = await pg.query(
      `SELECT order_id, marketplace_order_id, requested_at, answered_at, raw_data FROM inquiries WHERE marketplace_inquiry_id = 'INQ-NO-ORDER-1'`,
    )
    expect(inqRow.rows[0]).toMatchObject({
      order_id: null,
      marketplace_order_id: null,
      answered_at: null,
    })
    expect(new Date((inqRow.rows[0] as { requested_at: string }).requested_at).toISOString()).toBe('2026-11-01T00:00:00.000Z')

    const ocInq = await pg.query(
      `SELECT order_id, marketplace_order_id, answered_at, raw_data FROM inquiries WHERE marketplace_inquiry_id = 'V1:B99'`,
    )
    expect(ocInq.rows[0]).toMatchObject({
      order_id: null,
      marketplace_order_id: 'OC-MISSING-ORD',
    })
    expect((ocInq.rows[0] as { raw_data: Record<string, unknown> }).raw_data).toMatchObject({
      source: 'bot-ingest',
      botId: 'cs-coordinator',
      answer: '정상 출고 안내드렸습니다.',
    })

    // Verify collector guards protect bot-ingested claim and inquiry from overwrite
    const collectorClaim = await upsertClaim(
      {
        marketplaceClaimId: 'CLM-LINKED-1',
        marketplaceId: 'ably',
        marketplaceOrderId: 'ABLY-EXIST-1',
        claimType: 'return',
        claimStatus: 'completed',
        reason: '수집기 덮어쓰기 시도',
        requestedAt: new Date(),
        rawData: { overwritten: true },
      },
      WORKSPACE_USER_ID,
    )
    expect(collectorClaim).toBe(false)

    const collectorInq = await upsertInquiries(WORKSPACE_USER_ID, 'always', [
      {
        marketplaceId: 'always',
        marketplaceInquiryId: 'INQ-NO-ORDER-1',
        inquiryType: 'product',
        question: '수집기 덮어쓰기 시도',
        requestedAt: new Date(),
        answeredAt: new Date(),
        rawData: { overwritten: true },
      },
    ])
    expect(collectorInq).toEqual({ inserted: 0, updated: 0 })
  })
})

describe('CS & Claims queries beyond 300-row limit with open-first sorting and filtering', () => {
  it('surfaces old unanswered inquiries and open claims past 300 newer completed records', async () => {
    const queryUid = '00000000-0000-4000-8000-000000000099'

    // 320 newer completed inquiries
    for (let i = 0; i < 320; i += 1) {
      const ts = new Date(Date.UTC(2026, 11, 20, 0, 0, 0) - i * 60_000).toISOString()
      await pg.query(
        `INSERT INTO inquiries (user_id, marketplace_id, marketplace_inquiry_id, inquiry_type, question, requested_at, answered_at, raw_data)
         VALUES ($1, 'banana-b2b', $2, 'product', $3, $4, $4, $5)`,
        [queryUid, `COMP-INQ-${i}`, `완료 문의 ${i}`, ts, JSON.stringify({ answer: `답변 ${i}` })],
      )
    }

    // 320 newer completed return claims
    for (let i = 0; i < 320; i += 1) {
      const ts = new Date(Date.UTC(2026, 11, 20, 0, 0, 0) - i * 60_000).toISOString()
      await pg.query(
        `INSERT INTO claims (user_id, marketplace_id, marketplace_claim_id, claim_type, claim_status, reason, requested_at, raw_data)
         VALUES ($1, 'domeggook', $2, 'return', 'completed', $3, $4, $5)`,
        [queryUid, `COMP-CLM-${i}`, `완료 반품 ${i}`, ts, JSON.stringify({ marketplaceOrderId: `DG-COMP-${i}` })],
      )
    }

    // 320 newer completed cancel claims
    for (let i = 0; i < 320; i += 1) {
      const ts = new Date(Date.UTC(2026, 11, 20, 0, 0, 0) - i * 60_000).toISOString()
      await pg.query(
        `INSERT INTO claims (user_id, marketplace_id, marketplace_claim_id, claim_type, claim_status, reason, requested_at, raw_data)
         VALUES ($1, 'toss-shopping', $2, 'cancel', 'completed', $3, $4, $5)`,
        [queryUid, `COMP-CXL-${i}`, `완료 취소 ${i}`, ts, JSON.stringify({ marketplaceOrderId: `TOSS-COMP-${i}` })],
      )
    }

    // 3 OLD unanswered inquiries (from 6 months ago — would be invisible with LIMIT 300!)
    for (let i = 0; i < 3; i += 1) {
      const ts = new Date(Date.UTC(2026, 5, 1 + i, 10, 0, 0)).toISOString()
      await pg.query(
        `INSERT INTO inquiries (user_id, marketplace_id, marketplace_inquiry_id, marketplace_order_id, inquiry_type, question, requested_at, answered_at, raw_data)
         VALUES ($1, 'ably', $2, NULL, 'online', $3, $4, NULL, $5)`,
        [queryUid, `OLD-OPEN-INQ-${i}`, `과거 미답변 핵심문의 ${i}`, ts, JSON.stringify({ productName: `에이블리미답변상품${i}` })],
      )
    }

    // 2 OLD open return/exchange claims (from 6 months ago)
    await pg.query(
      `INSERT INTO claims (user_id, marketplace_id, marketplace_claim_id, claim_type, claim_status, reason, requested_at, raw_data)
       VALUES ($1, 'ownerclan', 'OLD-OPEN-RET-1', 'return', 'requested', '과거 미처리 반품 1', '2026-06-02T09:00:00Z', '{"marketplaceOrderId":"OC-RET-1"}')`,
      [queryUid],
    )
    await pg.query(
      `INSERT INTO claims (user_id, marketplace_id, marketplace_claim_id, claim_type, claim_status, reason, requested_at, raw_data)
       VALUES ($1, 'ownerclan', 'OLD-OPEN-EXC-1', 'exchange', 'processing', '과거 처리중 교환 1', '2026-06-01T09:00:00Z', '{"marketplaceOrderId":"OC-EXC-1"}')`,
      [queryUid],
    )

    // 2 OLD open cancel claims (from 6 months ago)
    await pg.query(
      `INSERT INTO claims (user_id, marketplace_id, marketplace_claim_id, claim_type, claim_status, reason, requested_at, raw_data)
       VALUES ($1, 'toss-shopping', 'OLD-OPEN-CXL-1', 'cancel', 'requested', '과거 미처리 취소 1', '2026-06-03T09:00:00Z', '{"marketplaceOrderId":"TOSS-OPEN-1"}')`,
      [queryUid],
    )

    // 1. /cs unified workbench (open_first default)
    const csPage1 = await getCsTickets(queryUid, { page: 1, pageSize: 25 })
    expect(csPage1.total).toBe(645) // 320 completed inq + 320 completed ret + 3 open inq + 2 open ret/exc
    expect(csPage1.stats).toEqual({
      total: 645,
      open: 5,
      logistics: 2,
      marketplaceReply: 5,
      completed: 640,
    })
    // First 5 items on page 1 MUST be the 5 open/unanswered tickets even though their requestedAt is 6 months older!
    const top5Ids = csPage1.tickets.slice(0, 5).map((t) => t.marketplaceReferenceId)
    expect(top5Ids).toEqual([
      'OLD-OPEN-INQ-2',
      'OLD-OPEN-INQ-1',
      'OLD-OPEN-RET-1',
      'OLD-OPEN-INQ-0',
      'OLD-OPEN-EXC-1',
    ])

    // 2. /cs/inquiries (source='inquiry', status='open', search for old orderless inquiry)
    const openInqOnly = await getCsTickets(queryUid, {
      source: 'inquiry',
      status: 'open',
      search: '핵심문의',
      page: 1,
      pageSize: 25,
    })
    expect(openInqOnly.total).toBe(3)
    expect(openInqOnly.tickets.map((t) => t.marketplaceReferenceId)).toEqual([
      'OLD-OPEN-INQ-2',
      'OLD-OPEN-INQ-1',
      'OLD-OPEN-INQ-0',
    ])
    expect(openInqOnly.tickets[0].productName).toBe('에이블리미답변상품2')
    expect(openInqOnly.tickets[0].orderId).toBeNull()

    // 3. /cs/cancel -> getClaims(claimType: 'cancel')
    const cancelClaimsPage1 = await getClaims(queryUid, {
      claimType: 'cancel',
      page: 1,
      pageSize: 50,
    })
    expect(cancelClaimsPage1.total).toBe(321)
    expect(cancelClaimsPage1.claims[0].marketplaceClaimId).toBe('OLD-OPEN-CXL-1')

    const cancelOpenOnly = await getClaims(queryUid, {
      claimType: 'cancel',
      claimStatus: 'open',
      search: 'TOSS-OPEN-1',
    })
    expect(cancelOpenOnly.total).toBe(1)
    expect(cancelOpenOnly.claims[0].marketplaceClaimId).toBe('OLD-OPEN-CXL-1')
  })
})

describe('orderless claims, verbatim reason, processing memo, and image URL safety', () => {
  it('ingests orderless funtastic-b2b claims with verbatim multiline reason, processingMemo, and images, blocks base64/javascript, and supports non-destructive enrichment', async () => {
    process.env.BOT_INGEST_API_TOKEN = 'bot-token-claims'
    const headers = { authorization: 'Bearer bot-token-claims', 'x-bot-id': 'funtastic-b2b-bot' }

    // 1. Reject dangerous base64 and javascript: image URLs with 0 DB writes
    const rejectedRes = await botPost(
      makeReq(
        {
          marketplaceId: 'funtastic-b2b',
          claims: [
            {
              returnId: 'ret-bad-base64',
              orderNo: 'ORD-BAD-1',
              claimType: 'return',
              claimStatus: 'requested',
              reason: '불량',
              images: ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='],
              requestedAt: '2026-12-30T01:00:00Z',
            },
            {
              returnId: 'ret-bad-js',
              orderNo: 'ORD-BAD-2',
              claimType: 'exchange',
              claimStatus: 'requested',
              reason: '오염',
              imageUrls: ['javascript:alert(1)'],
              requestedAt: '2026-12-30T01:05:00Z',
            },
          ],
        },
        headers,
      ),
    )
    expect(rejectedRes.status).toBe(200)
    const rejectedBody = await rejectedRes.json()
    expect(rejectedBody.summary).toMatchObject({ received: 2, inserted: 0, error: 2 })
    expect(rejectedBody.results.every((r: { reasonCode: string }) => r.reasonCode === 'INVALID_IMAGE_URL')).toBe(true)

    // 2. Insert orderless claims with verbatim multiline reason, processingMemo, and https images
    const verbatimReason = '첫 줄 상세 사유\n둘째 줄 상세 내용\n셋째 줄 참고'
    const img1 = 'https://pub-example.r2.dev/returns/photo-1.webp'
    const img2 = 'https://pub-example.r2.dev/returns/photo-2.webp'

    const createRes = await botPost(
      makeReq(
        {
          marketplaceId: 'funtastic-b2b',
          claims: [
            {
              returnId: 'ret-fb2b-001',
              orderNo: 'ORD-ORDERLESS-001',
              claimType: 'return',
              claimStatus: 'requested',
              reason: verbatimReason,
              productName: '리덴 벽걸이 원형 거울',
              optionName: '우드',
              buyerName: '에브리홈',
              images: [img1],
              requestedAt: '2026-12-29T22:23:26.133Z',
            },
          ],
        },
        headers,
      ),
    )
    expect(createRes.status).toBe(200)
    const createBody = await createRes.json()
    expect(createBody.summary).toMatchObject({ received: 1, inserted: 1, error: 0 })
    expect(createBody.results[0]).toMatchObject({
      externalId: 'return:ret-fb2b-001',
      marketplaceOrderId: 'ORD-ORDERLESS-001',
      linkedOrderId: null,
      status: 'inserted',
    })

    // 3. Re-send same claim with processing status, CJ pickup reservation memo, and additional image -> non-destructive update
    const enrichPayload = {
      marketplaceId: 'funtastic-b2b',
      claims: [
        {
          returnId: 'ret-fb2b-001',
          orderNo: 'ORD-ORDERLESS-001',
          claimType: 'return',
          claimStatus: 'APPROVED',
          reason: '덮어쓰기되면 안되는 사유',
          adminMemo: 'CJ반품수거접수 완료(예약번호: 26126813789852)',
          images: [img1, img2],
          requestedAt: '2026-12-29T22:23:26.133Z',
        },
      ],
    }

    const dryEnrichRes = await botPost(makeReq({ ...enrichPayload, dryRun: true }, headers))
    const dryEnrichBody = await dryEnrichRes.json()
    expect(dryEnrichBody.summary).toMatchObject({ received: 1, wouldUpdate: 1, skippedDuplicate: 0 })

    const enrichRes = await botPost(makeReq(enrichPayload, headers))
    const enrichBody = await enrichRes.json()
    expect(enrichBody.summary).toMatchObject({ received: 1, updated: 1, inserted: 0 })

    // 4. Re-send again with lower status (requested) -> must NOT downgrade or duplicate; skipped_duplicate
    const repeatRes = await botPost(
      makeReq(
        {
          marketplaceId: 'funtastic-b2b',
          claims: [
            {
              returnId: 'ret-fb2b-001',
              orderNo: 'ORD-ORDERLESS-001',
              claimType: 'return',
              claimStatus: 'requested',
              reason: '또 다른 덮어쓰기',
              adminMemo: '다른 메모로 덮어쓰기 시도',
              images: [img1],
              requestedAt: '2026-12-29T22:23:26.133Z',
            },
          ],
        },
        headers,
      ),
    )
    const repeatBody = await repeatRes.json()
    expect(repeatBody.summary).toMatchObject({ received: 1, skippedDuplicate: 1, updated: 0, inserted: 0 })

    // 5. Verify via getClaims query (used by /orders/claims) including search by reservation number
    const queried = await getClaims(WORKSPACE_USER_ID, {
      marketplace: 'funtastic-b2b',
      search: '26126813789852',
    })
    expect(queried.total).toBe(1)
    expect(queried.claims[0]).toMatchObject({
      orderId: null,
      marketplaceId: 'funtastic-b2b',
      marketplaceClaimId: 'return:ret-fb2b-001',
      marketplaceOrderId: 'ORD-ORDERLESS-001',
      claimType: 'return',
      claimStatus: 'processing',
      reason: verbatimReason,
      originalReason: verbatimReason,
      processingMemo: 'CJ반품수거접수 완료(예약번호: 26126813789852)',
      images: [img1, img2],
      productName: '리덴 벽걸이 원형 거울',
      optionName: '우드',
      buyerName: '에브리홈',
    })
  })
})

describe('bot order ingest masked-to-unmasked safe recipient enrichment', () => {
  it('safely upgrades masked (*) recipient/shipping fields across parent and split copy rows without mutating order state or downgrading', async () => {
    process.env.BOT_INGEST_API_TOKEN = 'bot-token-unmask'
    const headers = { authorization: 'Bearer bot-token-unmask', 'x-bot-id': 'order-sync-bot' }
    vi.mocked(revalidatePath).mockClear()
    vi.mocked(revalidateTag).mockClear()

    // Seed parent + split copy rows for the same marketplaceOrderId with masked recipient & shipping fields,
    // plus confirmed/held status, locked mapping snapshot, gift item, and raw_data that must NEVER be mutated.
    const parentInsert = await pg.query(
      `INSERT INTO orders (
        internal_no, user_id, marketplace_id, marketplace_order_id, status, is_held, hold_reason,
        buyer_name, recipient_name, recipient_phone2, shipping_address, ordered_at, total_amount, raw_data, is_copy
      ) VALUES (
        'UMK00001', $1, 'ohouse', 'OH-MASK-100', 'confirmed', true, '수동 보류 유지',
        '김*수', '김*수', '010-****-5678',
        '{"zipCode":"06234","address1":"가상시 가상구 테스트로 1","address2":"***호"}'::jsonb,
        '2026-12-29T01:00:00Z', '42000', '{"source":"ohouse-rpa","keep":true}'::jsonb, false
      ) RETURNING id`,
      [WORKSPACE_USER_ID],
    )
    const parentId = (parentInsert.rows[0] as { id: string }).id

    const copyInsert = await pg.query(
      `INSERT INTO orders (
        internal_no, user_id, marketplace_id, marketplace_order_id, status, is_held, hold_reason,
        buyer_name, recipient_name, recipient_phone2, shipping_address, ordered_at, total_amount, raw_data, is_copy
      ) VALUES (
        'UMK00002', $1, 'ohouse', 'OH-MASK-100', 'confirmed', false, NULL,
        '김*수', '김*수', '010-****-5678',
        '{"zipCode":"06234","address1":"가상시 가상구 테스트로 1","address2":"***호"}'::jsonb,
        '2026-12-29T01:00:00Z', '12000', '{"source":"ohouse-rpa","copy":true}'::jsonb, true
      ) RETURNING id`,
      [WORKSPACE_USER_ID],
    )
    const copyId = (copyInsert.rows[0] as { id: string }).id

    await pg.query(
      `INSERT INTO order_items (
        order_id, marketplace_item_id, product_name, quantity, unit_price, fulfillment_code,
        locked_sku, locked_product_name, locked_quantity, locked_at
      ) VALUES
        ($1, 'OH-ITEM-1', '원본상품1', 2, '15000', 'normal', '111723-0002', '확정상품1', 2, now()),
        ($1, 'gift:r1', '사은품', 1, '0', 'gift', NULL, NULL, NULL, NULL),
        ($2, 'OH-ITEM-2', '원본상품2', 1, '12000', 'normal', '111723-0001', '확정상품2', 1, now())`,
      [parentId, copyId],
    )

    const unmaskPayload = {
      marketplaceId: 'ohouse',
      orders: [
        {
          marketplaceOrderId: 'OH-MASK-100',
          orderedAt: '2026-12-29T01:00:00Z',
          buyerName: '김철수',
          recipientName: '김철수',
          recipientPhone: '010-1234-5678',
          shippingAddress: {
            zipCode: '06234',
            address1: '가상시 가상구 테스트로 1',
            address2: '101동 202호',
          },
          totalAmount: 999999,
          items: [{ marketplaceItemId: 'OH-ITEM-1', productName: '바뀌면안되는상품명', quantity: 99, unitPrice: 999 }],
        },
      ],
    }

    // 1. dryRun -> would_update with 0 DB writes
    const dryRes = await botOrdersPost(makeReq({ ...unmaskPayload, dryRun: true }, headers, 'http://localhost/api/bot/ingest/orders'))
    expect(dryRes.status).toBe(200)
    const dryBody = await dryRes.json()
    expect(dryBody.summary).toMatchObject({ received: 1, wouldUpdate: 1, updated: 0, skippedDuplicate: 0, error: 0 })
    expect(dryBody.summary.byEntity.order.wouldUpdate).toBe(1)
    expect(dryBody.results[0]).toMatchObject({
      status: 'would_update',
      recordId: parentId,
      reasonCode: 'WOULD_UNMASK_ORDER_RECIPIENT',
    })
    const afterDry = await pg.query(`SELECT recipient_name FROM orders WHERE id = $1`, [parentId])
    expect((afterDry.rows[0] as { recipient_name: string }).recipient_name).toBe('김*수')

    // 2. Commit -> updates BOTH parent & split copy rows, revalidates /orders cache, preserves all order state & mappings
    const commitRes = await botOrdersPost(makeReq(unmaskPayload, headers, 'http://localhost/api/bot/ingest/orders'))
    expect(commitRes.status).toBe(200)
    const commitBody = await commitRes.json()
    expect(commitBody.summary).toMatchObject({ received: 1, updated: 1, inserted: 0, skippedDuplicate: 0, error: 0 })
    expect(commitBody.summary.byEntity.order.updated).toBe(1)
    expect(commitBody.results[0]).toMatchObject({
      status: 'updated',
      recordId: parentId,
      reasonCode: 'UPDATED_ORDER_RECIPIENT',
    })
    expect(revalidatePath).toHaveBeenCalledWith('/orders')
    expect(revalidateTag).toHaveBeenCalledWith('orders', 'max')

    const updatedOrders = await pg.query(
      `SELECT id, status, is_held, hold_reason, is_copy, buyer_name, recipient_name, recipient_phone2, shipping_address, total_amount, raw_data
       FROM orders WHERE marketplace_order_id = 'OH-MASK-100' ORDER BY is_copy ASC`,
    )
    expect(updatedOrders.rows).toHaveLength(2)
    expect(updatedOrders.rows[0]).toMatchObject({
      id: parentId,
      status: 'confirmed',
      is_held: true,
      hold_reason: '수동 보류 유지',
      is_copy: false,
      buyer_name: '김철수',
      recipient_name: '김철수',
      recipient_phone2: '010-1234-5678',
      shipping_address: { zipCode: '06234', address1: '가상시 가상구 테스트로 1', address2: '101동 202호' },
      total_amount: '42000.00',
      raw_data: { source: 'ohouse-rpa', keep: true },
    })
    expect(updatedOrders.rows[1]).toMatchObject({
      id: copyId,
      status: 'confirmed',
      is_held: false,
      is_copy: true,
      buyer_name: '김철수',
      recipient_name: '김철수',
      recipient_phone2: '010-1234-5678',
      shipping_address: { zipCode: '06234', address1: '가상시 가상구 테스트로 1', address2: '101동 202호' },
      total_amount: '12000.00',
      raw_data: { source: 'ohouse-rpa', copy: true },
    })

    // Confirm order_items (locked mapping & gift) are 100% preserved
    const itemsAfter = await pg.query(
      `SELECT order_id, marketplace_item_id, product_name, quantity, fulfillment_code, locked_sku, locked_product_name, locked_quantity
       FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY marketplace_item_id`,
      [[parentId, copyId]],
    )
    expect(itemsAfter.rows).toEqual([
      expect.objectContaining({ order_id: parentId, marketplace_item_id: 'OH-ITEM-1', product_name: '원본상품1', quantity: 2, locked_sku: '111723-0002', locked_product_name: '확정상품1', locked_quantity: 2 }),
      expect.objectContaining({ order_id: copyId, marketplace_item_id: 'OH-ITEM-2', product_name: '원본상품2', quantity: 1, locked_sku: '111723-0001', locked_product_name: '확정상품2', locked_quantity: 1 }),
      expect.objectContaining({ order_id: parentId, marketplace_item_id: 'gift:r1', product_name: '사은품', fulfillment_code: 'gift' }),
    ])

    // 3. Anti-downgrade: masked (*) or blank or different real name must NEVER overwrite existing unmasked real name
    const downgradeRes = await botOrdersPost(
      makeReq(
        {
          marketplaceId: 'ohouse',
          orders: [
            {
              marketplaceOrderId: 'OH-MASK-100',
              orderedAt: '2026-12-29T01:00:00Z',
              buyerName: '김*수',
              recipientName: '김*수',
              recipientPhone: '010-****-9999',
              shippingAddress: { zipCode: '99999', address1: '덮어쓰면안됨', address2: '***' },
              items: [{ productName: '상품', quantity: 1, unitPrice: 1000 }],
            },
          ],
        },
        headers,
        'http://localhost/api/bot/ingest/orders',
      ),
    )
    const downgradeBody = await downgradeRes.json()
    expect(downgradeBody.summary).toMatchObject({ received: 1, updated: 0, skippedDuplicate: 1, error: 0 })
    const afterDowngrade = await pg.query(`SELECT buyer_name, recipient_name, recipient_phone2, shipping_address FROM orders WHERE id = $1`, [parentId])
    expect(afterDowngrade.rows[0]).toMatchObject({
      buyer_name: '김철수',
      recipient_name: '김철수',
      recipient_phone2: '010-1234-5678',
      shipping_address: { zipCode: '06234', address1: '가상시 가상구 테스트로 1', address2: '101동 202호' },
    })

    // 4. Lightweight unmask-only payload (without orderedAt/items):
    //    - Updates existing masked order
    //    - Rejects non-existent order with error (never inserts incomplete order)
    await pg.query(
      `INSERT INTO orders (internal_no, user_id, marketplace_id, marketplace_order_id, status, buyer_name, recipient_name, ordered_at, total_amount)
       VALUES ('UMK00003', $1, 'ohouse', 'OH-MASK-LIGHT', 'new', '박*영', '박*영', '2026-12-29T02:00:00Z', '15000')`,
      [WORKSPACE_USER_ID],
    )
    const lightRes = await botOrdersPost(
      makeReq(
        {
          marketplaceId: 'ohouse',
          orders: [
            { marketplaceOrderId: 'OH-MASK-LIGHT', recipientName: '박지영' },
            { marketplaceOrderId: 'OH-NONEXISTENT-999', recipientName: '신규불가' },
          ],
        },
        headers,
        'http://localhost/api/bot/ingest/orders',
      ),
    )
    const lightBody = await lightRes.json()
    expect(lightBody.summary).toMatchObject({ received: 2, updated: 1, inserted: 0, error: 1 })
    expect(lightBody.results[0]).toMatchObject({ marketplaceOrderId: 'OH-MASK-LIGHT', status: 'updated', reasonCode: 'UPDATED_ORDER_RECIPIENT' })
    expect(lightBody.results[1]).toMatchObject({ marketplaceOrderId: 'OH-NONEXISTENT-999', status: 'error', reasonCode: 'MISSING_ORDERED_AT' })

    const lightCheck = await pg.query(`SELECT buyer_name, recipient_name FROM orders WHERE marketplace_order_id = 'OH-MASK-LIGHT'`)
    // buyer_name was not explicitly supplied in lightweight payload, so only recipient_name is unmasked!
    expect(lightCheck.rows[0]).toEqual({ buyer_name: '박*영', recipient_name: '박지영' })

    const missingCheck = await pg.query(`SELECT count(*)::int AS n FROM orders WHERE marketplace_order_id = 'OH-NONEXISTENT-999'`)
    expect((missingCheck.rows[0] as { n: number }).n).toBe(0)
  })

  it('upgrades Kakao Gift pending-acceptance placeholders (배송지미입력, 카카오선물하기(배송지확인), 선물하기고객, etc.) to real address/recipient/phone/zip without residue, and blocks reverse overwrite', async () => {
    process.env.BOT_INGEST_API_TOKEN = 'bot-token-kakao-gift'
    const headers = { authorization: 'Bearer bot-token-kakao-gift', 'x-bot-id': 'kakao-gift-bot' }

    // 1. Seed exact production-like Kakao Gift 201 order:
    //    buyer_name = '선물하기고객', recipient_name = '배송지미입력',
    //    recipient_phone = NULL, recipient_phone2 = temporary pre-acceptance phone,
    //    shipping_address = { zipCode: '42123', address1: '카카오선물하기(배송지확인)' }
    const seedRes = await pg.query(
      `INSERT INTO orders (
        internal_no, user_id, marketplace_id, marketplace_order_id, status,
        buyer_name, recipient_name, recipient_phone, recipient_phone2, shipping_address, ordered_at, total_amount
      ) VALUES (
        'KKG00001', $1, 'kakao-gift', '3569775862', 'new',
        '선물하기고객', '배송지미입력', NULL, '010-1111-2222',
        '{"zipCode":"42123","address1":"카카오선물하기(배송지확인)"}'::jsonb,
        '2026-12-30T01:00:00Z', '25000'
      ) RETURNING id`,
      [WORKSPACE_USER_ID],
    )
    const kakaoOrderId = (seedRes.rows[0] as { id: string }).id

    const realGiftPayload = {
      marketplaceId: 'kakao-gift',
      orders: [
        {
          marketplaceOrderId: '3569775862',
          orderedAt: '2026-12-30T01:00:00Z',
          buyerName: '김보냄',
          recipientName: '이수령',
          recipientPhone: '010-5555-6666',
          shippingAddress: {
            zipCode: '06234',
            address1: '서울특별시 강남구 테헤란로 123',
            address2: '101동 502호',
          },
          totalAmount: 25000,
          items: [{ productName: '선물상품', quantity: 1, unitPrice: 25000 }],
        },
      ],
    }

    // dryRun must report would_update (NOT skipped_duplicate)
    const dryRes = await botOrdersPost(
      makeReq({ ...realGiftPayload, dryRun: true }, headers, 'http://localhost/api/bot/ingest/orders'),
    )
    expect(dryRes.status).toBe(200)
    const dryBody = await dryRes.json()
    expect(dryBody.summary).toMatchObject({ received: 1, wouldUpdate: 1, skippedDuplicate: 0, error: 0 })
    expect(dryBody.results[0]).toMatchObject({
      status: 'would_update',
      recordId: kakaoOrderId,
      reasonCode: 'WOULD_UNMASK_ORDER_RECIPIENT',
    })

    // Commit must update recipientName, buyerName, phone, zipCode, address1, and address2!
    const commitRes = await botOrdersPost(
      makeReq(realGiftPayload, headers, 'http://localhost/api/bot/ingest/orders'),
    )
    expect(commitRes.status).toBe(200)
    const commitBody = await commitRes.json()
    expect(commitBody.summary).toMatchObject({ received: 1, updated: 1, skippedDuplicate: 0, error: 0 })
    expect(commitBody.results[0]).toMatchObject({
      status: 'updated',
      recordId: kakaoOrderId,
      reasonCode: 'UPDATED_ORDER_RECIPIENT',
    })

    const updatedRow = await pg.query(
      `SELECT buyer_name, recipient_name, recipient_phone, recipient_phone2, shipping_address
       FROM orders WHERE id = $1`,
      [kakaoOrderId],
    )
    expect(updatedRow.rows[0]).toEqual({
      buyer_name: '김보냄',
      recipient_name: '이수령',
      recipient_phone: null,
      recipient_phone2: '010-5555-6666',
      shipping_address: {
        zipCode: '06234',
        address1: '서울특별시 강남구 테헤란로 123',
        address2: '101동 502호',
      },
    })

    // 2. Reverse overwrite protection: re-sending placeholders onto real order MUST be skipped_duplicate and preserve real data!
    const reverseRes = await botOrdersPost(
      makeReq(
        {
          marketplaceId: 'kakao-gift',
          orders: [
            {
              marketplaceOrderId: '3569775862',
              orderedAt: '2026-12-30T01:00:00Z',
              buyerName: '선물하기고객',
              recipientName: '배송지미입력',
              recipientPhone: '010-0000-0000',
              shippingAddress: {
                zipCode: '00000',
                address1: '카카오선물하기(배송지확인)',
                address2: '배송지확인',
              },
              items: [{ productName: '선물상품', quantity: 1, unitPrice: 25000 }],
            },
          ],
        },
        headers,
        'http://localhost/api/bot/ingest/orders',
      ),
    )
    expect(reverseRes.status).toBe(200)
    const reverseBody = await reverseRes.json()
    expect(reverseBody.summary).toMatchObject({ received: 1, updated: 0, skippedDuplicate: 1, error: 0 })

    const preservedRow = await pg.query(
      `SELECT buyer_name, recipient_name, recipient_phone, recipient_phone2, shipping_address
       FROM orders WHERE id = $1`,
      [kakaoOrderId],
    )
    expect(preservedRow.rows[0]).toEqual({
      buyer_name: '김보냄',
      recipient_name: '이수령',
      recipient_phone: null,
      recipient_phone2: '010-5555-6666',
      shipping_address: {
        zipCode: '06234',
        address1: '서울특별시 강남구 테헤란로 123',
        address2: '101동 502호',
      },
    })

    // 3. Other 5 placeholder variants + placeholder address2 residue cleanup when incoming real address has NO address2
    await pg.query(
      `INSERT INTO orders (
        internal_no, user_id, marketplace_id, marketplace_order_id, status,
        buyer_name, recipient_name, recipient_phone2, shipping_address, ordered_at, total_amount
      ) VALUES
        ('KKG00002', $1, 'kakao-gift', 'KG-PH-2', 'new', '선물하기 고객', '배송지 미입력', '010-0000-0000', '{"zipCode":"00000","address1":"카카오톡선물하기(배송지확인)","address2":"배송지미입력"}'::jsonb, '2026-12-30T02:00:00Z', '10000'),
        ('KKG00003', $1, 'kakao-gift', 'KG-PH-3', 'new', '선물하기고객', '배송지확인', NULL, '{"zipCode":"","address1":"배송지미확인"}'::jsonb, '2026-12-30T03:00:00Z', '10000'),
        ('KKG00004', $1, 'kakao-gift', 'KG-PH-4', 'new', '선물하기고객', '배송지 입력 전', NULL, '{"zipCode":"42000","address1":"배송지입력전"}'::jsonb, '2026-12-30T04:00:00Z', '10000')`,
      [WORKSPACE_USER_ID],
    )

    const variantsRes = await botOrdersPost(
      makeReq(
        {
          marketplaceId: 'kakao-gift',
          orders: [
            {
              marketplaceOrderId: 'KG-PH-2',
              recipientName: '박실명',
              recipientPhone: '010-8888-9999',
              shippingAddress: { zipCode: '13529', address1: '경기도 성남시 분당구 판교역로 166 1층' },
            },
            {
              marketplaceOrderId: 'KG-PH-3',
              recipientName: '최실명',
              shippingAddress: { zipCode: '04524', address1: '서울시 중구 세종대로 110', address2: '2층' },
            },
            {
              marketplaceOrderId: 'KG-PH-4',
              recipientName: '정실명',
              shippingAddress: { zipCode: '48058', address1: '부산시 해운대구 센텀중앙로 78' },
            },
          ],
        },
        headers,
        'http://localhost/api/bot/ingest/orders',
      ),
    )
    expect(variantsRes.status).toBe(200)
    const variantsBody = await variantsRes.json()
    expect(variantsBody.summary).toMatchObject({ received: 3, updated: 3, skippedDuplicate: 0, error: 0 })

    const variantRows = await pg.query(
      `SELECT marketplace_order_id, recipient_name, recipient_phone2, shipping_address
       FROM orders WHERE marketplace_order_id IN ('KG-PH-2', 'KG-PH-3', 'KG-PH-4')
       ORDER BY marketplace_order_id`,
    )
    expect(variantRows.rows).toEqual([
      {
        marketplace_order_id: 'KG-PH-2',
        recipient_name: '박실명',
        recipient_phone2: '010-8888-9999',
        // Placeholder address2 ("배송지미입력") MUST be cleanly removed when incoming real address has no address2!
        shipping_address: { zipCode: '13529', address1: '경기도 성남시 분당구 판교역로 166 1층' },
      },
      {
        marketplace_order_id: 'KG-PH-3',
        recipient_name: '최실명',
        recipient_phone2: null,
        shipping_address: { zipCode: '04524', address1: '서울시 중구 세종대로 110', address2: '2층' },
      },
      {
        marketplace_order_id: 'KG-PH-4',
        recipient_name: '정실명',
        recipient_phone2: null,
        shipping_address: { zipCode: '48058', address1: '부산시 해운대구 센텀중앙로 78' },
      },
    ])
  })
})
