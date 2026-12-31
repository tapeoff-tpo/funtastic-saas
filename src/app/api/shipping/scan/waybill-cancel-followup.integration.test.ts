import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'
const STAFF_USER_ID = '00000000-0000-4000-8000-000000000010'
const BOT_TOKEN = 'test-bot-cancel-followup-token'

const mocks = vi.hoisted(() => ({
  db: null as unknown,
  authUser: { id: '00000000-0000-4000-8000-000000000010', email: 'office@funtastic.kr' } as {
    id: string
    email: string
  } | null,
}))

vi.mock('@/lib/db', () => ({
  get db() {
    return mocks.db
  },
}))
vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({
        data: { user: mocks.authUser },
        error: null,
      }),
    },
  }),
}))
vi.mock('@/lib/auth/menu-access', () => ({
  assertMenuAccess: async () => ({ superAdmin: true, allowedMenus: null }),
  assertMenuEdit: async () => ({ superAdmin: true, allowedMenus: null }),
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async () => WORKSPACE_USER_ID,
}))
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
}))

import { GET as recallGet, POST as recallPost } from '@/app/api/shipping/scan/recall/route'
import {
  GET as blockedWaybillsGet,
  POST as blockedWaybillsPost,
} from '@/app/api/bot/shipping/blocked-waybills/route'
import { POST as cancelResultPost } from '@/app/api/bot/shipping/blocked-waybills/cancel-result/route'
import { GET as reprintQueueGet } from '@/app/api/bot/shipping/reprint-queue/route'
import { canAccessApi } from '@/lib/auth/menu-permissions'
import { proxy } from '@/proxy'

const pg = new PGlite()
const originalWebhookUrl = process.env.ORCA_INQUIRY_WEBHOOK_URL

beforeAll(async () => {
  process.env.BOT_INGEST_API_TOKEN = BOT_TOKEN
  process.env.BOT_INGEST_WORKSPACE_USER_ID = WORKSPACE_USER_ID

  mocks.db = drizzle(pg, { schema })
  await pg.exec(`
    CREATE TYPE order_status AS ENUM ('new', 'confirmed', 'preparing', 'ready', 'shipped', 'delivering', 'delivered', 'cancelled');
    CREATE TYPE claim_type AS ENUM ('cancel', 'return', 'exchange');
    CREATE TYPE claim_status AS ENUM ('requested', 'processing', 'completed', 'rejected', 'withdrawn');
    CREATE TYPE upload_status AS ENUM ('pending', 'uploading', 'uploaded', 'failed', 'confirmed');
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

    CREATE TABLE products (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      internal_sku varchar(100) NOT NULL,
      name text NOT NULL,
      metadata jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE inventory (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      sku varchar(100) NOT NULL,
      product_name text,
      option_name text,
      warehouse_zone varchar(50) NOT NULL DEFAULT '1창고',
      sector_code varchar(50),
      total_stock integer NOT NULL DEFAULT 0,
      reserved_stock integer NOT NULL DEFAULT 0,
      available_stock integer NOT NULL DEFAULT 0,
      defective_stock integer NOT NULL DEFAULT 0,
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
      buyer_name varchar(200) NOT NULL DEFAULT '김비밀구매자',
      buyer_phone varchar(50) DEFAULT '010-9999-8888',
      buyer_phone2 varchar(50),
      recipient_name varchar(200) NOT NULL DEFAULT '박개인정보',
      recipient_phone varchar(50) DEFAULT '010-7777-6666',
      recipient_phone2 varchar(50),
      shipping_address jsonb DEFAULT '{"zipCode":"06234","address1":"서울시 강남구 테헤란로 999","address2":"101호"}'::jsonb,
      ordered_at timestamptz NOT NULL DEFAULT now(),
      total_amount numeric(12, 2) NOT NULL DEFAULT '10000',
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

    CREATE TABLE order_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      marketplace_item_id varchar(200),
      product_name text NOT NULL,
      option_text text,
      quantity integer NOT NULL DEFAULT 1,
      unit_price numeric(12, 2) NOT NULL DEFAULT '10000',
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

    CREATE TABLE order_change_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      user_id uuid NOT NULL,
      actor_id uuid,
      action varchar(80) NOT NULL,
      title varchar(200) NOT NULL,
      description text,
      before jsonb,
      after jsonb,
      metadata jsonb,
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
      requested_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE shipments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL REFERENCES orders(id),
      user_id uuid NOT NULL,
      tracking_number varchar(100) NOT NULL,
      normalized_tracking_number varchar(100) NOT NULL,
      carrier_id varchar(50) NOT NULL DEFAULT 'CJGLS',
      carrier_name varchar(100) NOT NULL DEFAULT 'CJ대한통운',
      upload_status upload_status NOT NULL DEFAULT 'pending',
      marketplace_upload_error text,
      upload_attempts integer NOT NULL DEFAULT 0,
      last_upload_at timestamptz,
      shipped_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    INSERT INTO user_profiles (id, email, role, display_name)
    VALUES ('${STAFF_USER_ID}', 'office@funtastic.kr', 'admin', '사무실담당자');
  `)

  // Execute the EXACT sequential production migrations (0075 -> 0076 -> 0077 -> 0078 -> 0079)
  // AND verify 0079 is 100% idempotent when applied a second time!
  const migrationsDir = path.join(process.cwd(), 'src/lib/db/migrations')
  for (const filename of [
    '0075_cancelled_waybill_recalls.sql',
    '0076_external_blocked_waybills.sql',
    '0077_unshipped_reprint_and_inbound_schedules.sql',
    '0078_expand_waybill_recall_checks.sql',
    '0079_waybill_cancel_followup_status.sql',
    '0079_waybill_cancel_followup_status.sql',
    '0085_office_recall_hub.sql',
  ]) {
    await pg.exec(fs.readFileSync(path.join(migrationsDir, filename), 'utf8'))
  }
})

beforeEach(async () => {
  vi.clearAllMocks()
  mocks.authUser = { id: STAFF_USER_ID, email: 'office@funtastic.kr' }
  delete process.env.ORCA_INQUIRY_WEBHOOK_URL
  await pg.exec(
    'TRUNCATE unshipped_reprint_queue, inbound_schedule_items, inbound_schedules, cancelled_waybill_recalls, order_change_logs, claims, shipments, order_items, orders, inventory, products RESTART IDENTITY;',
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  if (originalWebhookUrl === undefined) {
    delete process.env.ORCA_INQUIRY_WEBHOOK_URL
  } else {
    process.env.ORCA_INQUIRY_WEBHOOK_URL = originalWebhookUrl
  }
})

afterAll(async () => {
  await pg.close()
})

async function seedOrder(opts: {
  id: string
  internalNo: string
  marketplaceId: string
  marketplaceOrderId: string
  status: string
  isHeld?: boolean
  marketplaceStatus?: string | null
  marketplaceCollectionStatus?: string | null
  sku: string
  productName: string
  quantity: number
  trackingNumber?: string
}) {
  await pg.query(
    `INSERT INTO orders (id, internal_no, user_id, marketplace_id, marketplace_order_id, status, is_held, marketplace_status, marketplace_collection_status, mapped_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())`,
    [
      opts.id,
      opts.internalNo,
      WORKSPACE_USER_ID,
      opts.marketplaceId,
      opts.marketplaceOrderId,
      opts.status,
      opts.isHeld ?? false,
      opts.marketplaceStatus ?? null,
      opts.marketplaceCollectionStatus ?? null,
    ],
  )
  await pg.query(
    `INSERT INTO order_items (order_id, product_name, quantity, sku, locked_sku, locked_product_name, locked_quantity, locked_at)
     VALUES ($1, $2, $3, $4, $4, $2, $3, now())`,
    [opts.id, opts.productName, opts.quantity, opts.sku],
  )
  if (opts.trackingNumber) {
    const norm = opts.trackingNumber.replace(/[^0-9A-Za-z]/g, '').toUpperCase()
    await pg.query(
      `INSERT INTO shipments (order_id, user_id, tracking_number, normalized_tracking_number)
       VALUES ($1, $2, $3, $4)`,
      [opts.id, WORKSPACE_USER_ID, opts.trackingNumber, norm],
    )
  }
}

describe('Office cancel recall webhook (waybill.cancel_recalled) & Sabangnet/Mall cancel-result API', () => {
  it('fires waybill.cancel_recalled exactly once on first cancel recall (zero PII), skips duplicate rescan & soldout recall, and succeeds even when webhook returns 500', async () => {
    const fetchSpy = vi.fn(async () => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)
    process.env.ORCA_INQUIRY_WEBHOOK_URL = 'https://orca.example.test/webhook'

    // 1. Register an external pre-printed cancelled waybill (Ownerclan, no SaaS order)
    const regReq = new NextRequest('http://localhost/api/bot/shipping/blocked-waybills', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${BOT_TOKEN}`,
      },
      body: JSON.stringify({
        trackingNumber: '602367773612',
        marketplace: 'ownerclan',
        marketplaceOrderId: '2026123008453958480A',
        productName: '컬린디 마사지 괄사 2종 SET',
        quantity: 3,
        cancelStatus: 'cancel_requested',
      }),
    })
    expect((await blockedWaybillsPost(regReq)).status).toBe(200)
    expect(fetchSpy).not.toHaveBeenCalled()

    // 2. First office recall scan -> MUST fire webhook exactly once with exact payload & NO PII
    const firstScanRes = await recallPost(
      new NextRequest('http://localhost/api/shipping/scan/recall', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumber: '6023-6777-3612' }),
      }),
    )
    expect(firstScanRes.status).toBe(200)
    const firstScanBody = await firstScanRes.json()
    expect(firstScanBody.outcome).toBe('recalled_full')
    expect(firstScanBody.cancelApprovalReady).toBe(true)
    expect(firstScanBody.sabangnetCancelStatus).toBe('pending')
    expect(firstScanBody.mallCancelStatus).toBe('pending')

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [calledUrl, calledInit] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit]
    expect(calledUrl).toBe('https://orca.example.test/webhook')
    expect(calledInit.method).toBe('POST')
    const sentBody = JSON.parse(String(calledInit.body))
    expect(sentBody).toEqual({
      event: 'waybill.cancel_recalled',
      trackingNumber: '602367773612',
      marketplaceId: 'ownerclan',
      marketplaceOrderId: '2026123008453958480A',
      orderId: null,
      recallType: 'external_preprint',
      cancelledOrders: [
        {
          marketplaceId: 'ownerclan',
          marketplaceOrderId: '2026123008453958480A',
          orderId: null,
        },
      ],
      recalledAt: expect.any(String),
    })
    // Ensure zero customer PII leaked into webhook payload
    expect(JSON.stringify(sentBody)).not.toContain('박개인정보')
    expect(JSON.stringify(sentBody)).not.toContain('010-')

    // 3. Duplicate rescan of the same waybill -> MUST NOT fire webhook again
    const dupRes = await recallPost(
      new NextRequest('http://localhost/api/shipping/scan/recall', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumber: '602367773612' }),
      }),
    )
    expect(dupRes.status).toBe(200)
    expect((await dupRes.json()).outcome).toBe('already_recalled')
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    // 4. Soldout unshipped waybill recall -> MUST NOT fire cancel webhook
    await pg.query(
      `INSERT INTO inventory (user_id, sku, product_name, available_stock, total_stock)
       VALUES ($1, 'SKU-ZERO', '품절상품', 0, 0)`,
      [WORKSPACE_USER_ID],
    )
    await seedOrder({
      id: '00000000-0000-4000-8000-000000000201',
      internalNo: '20000201',
      marketplaceId: 'coupang',
      marketplaceOrderId: 'CP-SOLDOUT-201',
      status: 'preparing',
      sku: 'SKU-ZERO',
      productName: '품절상품',
      quantity: 1,
      trackingNumber: '602300000201',
    })
    const soldoutRes = await recallPost(
      new NextRequest('http://localhost/api/shipping/scan/recall', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumber: '602300000201' }),
      }),
    )
    expect(soldoutRes.status).toBe(200)
    expect((await soldoutRes.json()).outcome).toBe('recalled_soldout_unshipped')
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    // 5. Webhook returns HTTP 500 -> recall scan STILL commits and returns HTTP 200!
    fetchSpy.mockImplementationOnce(async () => new Response('Internal Server Error', { status: 500 }))
    await seedOrder({
      id: '00000000-0000-4000-8000-000000000202',
      internalNo: '20000202',
      marketplaceId: 'naver',
      marketplaceOrderId: 'NV-CANCEL-202',
      status: 'preparing',
      isHeld: true,
      marketplaceStatus: '취소요청',
      marketplaceCollectionStatus: 'cancelled',
      sku: 'SKU-NORM',
      productName: '취소주문상품',
      quantity: 1,
      trackingNumber: '602300000202',
    })
    const failingWebhookScan = await recallPost(
      new NextRequest('http://localhost/api/shipping/scan/recall', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumber: '602300000202' }),
      }),
    )
    expect(failingWebhookScan.status).toBe(200)
    const failingBody = await failingWebhookScan.json()
    expect(failingBody.outcome).toBe('recalled_full')
    expect(failingBody.cancelApprovalReady).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    const [, secondInit] = fetchSpy.mock.calls[1] as unknown as [string, RequestInit]
    const secondPayload = JSON.parse(String(secondInit.body))
    expect(secondPayload.orderId).toBe('00000000-0000-4000-8000-000000000202')
    expect(secondPayload.marketplaceId).toBe('naver')
    expect(secondPayload.marketplaceOrderId).toBe('NV-CANCEL-202')
    expect(JSON.stringify(secondPayload)).not.toContain('박개인정보')
    expect(JSON.stringify(secondPayload)).not.toContain('김비밀구매자')
  })

  it('supports single & batch cancel-result partial updates, preserves earlier channel timestamps, records errors, syncs unshipped cancel_requested orders to cancelled while protecting shipped/normal orders, and filters ?followup=pending', async () => {
    // Seed 3 orders:
    // (a) Unshipped cancel_requested SaaS order
    await seedOrder({
      id: '00000000-0000-4000-8000-000000000301',
      internalNo: '30000301',
      marketplaceId: 'ssgmall',
      marketplaceOrderId: 'SSG-301',
      status: 'preparing',
      isHeld: true,
      marketplaceStatus: '취소요청',
      marketplaceCollectionStatus: 'cancelled',
      sku: 'SKU-301',
      productName: '미누스 베이지',
      quantity: 2,
      trackingNumber: '602367773656',
    })
    // (b) Partial-cancel combined waybill: one cancel_requested + one normal order
    await seedOrder({
      id: '00000000-0000-4000-8000-000000000302',
      internalNo: '30000302',
      marketplaceId: 'coupang',
      marketplaceOrderId: 'CP-CANCEL-302',
      status: 'preparing',
      isHeld: true,
      marketplaceStatus: '취소요청',
      marketplaceCollectionStatus: 'cancelled',
      sku: 'SKU-302A',
      productName: '취소된 A',
      quantity: 1,
      trackingNumber: '602367773999',
    })
    await seedOrder({
      id: '00000000-0000-4000-8000-000000000303',
      internalNo: '30000303',
      marketplaceId: 'coupang',
      marketplaceOrderId: 'CP-KEEP-303',
      status: 'preparing',
      isHeld: false,
      sku: 'SKU-302B',
      productName: '정상 유지 B',
      quantity: 1,
      trackingNumber: '602367773999',
    })
    // (c) Already-shipped order (must NEVER be mutated to cancelled)
    await seedOrder({
      id: '00000000-0000-4000-8000-000000000304',
      internalNo: '30000304',
      marketplaceId: 'ably',
      marketplaceOrderId: 'ABLY-SHIPPED-304',
      status: 'shipped',
      isHeld: true,
      marketplaceStatus: '취소요청',
      sku: 'SKU-304',
      productName: '기출고 상품',
      quantity: 1,
      trackingNumber: '602367773715',
    })

    // Recall all 3 waybills in office
    for (const tracking of ['602367773656', '602367773999', '602367773715']) {
      const res = await recallPost(
        new NextRequest('http://localhost/api/shipping/scan/recall', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ trackingNumber: tracking }),
        }),
      )
      expect(res.status).toBe(200)
    }

    // Step 1: Single-object call recording ONLY Sabangnet cancel completion for 602367773656
    const sabTimestamp = '2026-12-31T01:45:00.000Z'
    const step1Res = await cancelResultPost(
      new NextRequest('http://localhost/api/bot/shipping/blocked-waybills/cancel-result', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${BOT_TOKEN}`,
        },
        body: JSON.stringify({
          trackingNumber: '6023-6777-3656',
          sabangnetCancelStatus: 'completed',
          sabangnetCancelledAt: sabTimestamp,
        }),
      }),
    )
    expect(step1Res.status).toBe(200)
    const step1Json = await step1Res.json()
    expect(step1Json.ok).toBe(true)
    expect(step1Json.summary.updated).toBe(1)
    expect(step1Json.results[0].followup.sabangnetCancelStatus).toBe('completed')
    expect(step1Json.results[0].followup.sabangnetCancelledAt).toBe(sabTimestamp)
    expect(step1Json.results[0].followup.mallCancelStatus).toBe('pending')

    // Step 2: Second partial call recording ONLY Mall cancel approval for 602367773656
    // MUST preserve sabangnetCancelStatus='completed' and sabangnetCancelledAt=sabTimestamp!
    const mallTimestamp = '2026-12-31T01:47:00.000Z'
    const step2Res = await cancelResultPost(
      new NextRequest('http://localhost/api/bot/shipping/blocked-waybills/cancel-result', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${BOT_TOKEN}`,
        },
        body: JSON.stringify({
          trackingNumber: '602367773656',
          mallCancelApproved: true,
          mallCancelApprovedAt: mallTimestamp,
          cjCancelled: true,
        }),
      }),
    )
    expect(step2Res.status).toBe(200)
    const step2Json = await step2Res.json()
    expect(step2Json.ok).toBe(true)
    expect(step2Json.results[0].followup.sabangnetCancelStatus).toBe('completed')
    expect(step2Json.results[0].followup.sabangnetCancelledAt).toBe(sabTimestamp)
    expect(step2Json.results[0].followup.mallCancelStatus).toBe('completed')
    expect(step2Json.results[0].followup.mallCancelApprovedAt).toBe(mallTimestamp)
    expect(step2Json.results[0].followup.cjCancelStatus).toBe('completed')
    expect(step2Json.results[0].syncedCancelledOrderIds).toEqual([
      '00000000-0000-4000-8000-000000000301',
    ])

    // Verify linked unshipped SaaS order transitioned to `cancelled`
    const ssgOrder = await pg.query<{ status: string; marketplace_status: string }>(
      `SELECT status, marketplace_status FROM orders WHERE id = $1`,
      ['00000000-0000-4000-8000-000000000301'],
    )
    expect(ssgOrder.rows[0]?.status).toBe('cancelled')
    expect(ssgOrder.rows[0]?.marketplace_status).toBe('취소완료')

    // Step 3: Batch `items` call — (a) partial-cancel combined mall completed + sabangnet failed with errorMessage,
    // (b) shipped order mall completed (must NOT overwrite shipped status!)
    const batchRes = await cancelResultPost(
      new NextRequest('http://localhost/api/bot/shipping/blocked-waybills/cancel-result', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${BOT_TOKEN}`,
        },
        body: JSON.stringify({
          items: [
            {
              trackingNumber: '602367773999',
              sabangnetCancelStatus: 'failed',
              sabangnetErrorMessage: '사방넷 물류메세지 해제 실패',
              mallCancelStatus: 'completed',
              note: '쿠팡 취소승인 완료, 사방넷 재시도 필요',
            },
            {
              trackingNumber: '602367773715',
              sabangnetCancelStatus: 'completed',
              mallCancelStatus: 'completed',
            },
          ],
        }),
      }),
    )
    expect(batchRes.status).toBe(200)
    const batchJson = await batchRes.json()
    expect(batchJson.ok).toBe(true)
    expect(batchJson.summary.updated).toBe(2)
    expect(batchJson.results[0].followup.sabangnetCancelStatus).toBe('failed')
    expect(batchJson.results[0].followup.sabangnetCancelError).toBe('사방넷 물류메세지 해제 실패')
    expect(batchJson.results[0].followup.cancelFollowupError).toContain('사방넷 물류메세지 해제 실패')
    expect(batchJson.results[0].syncedCancelledOrderIds).toEqual([
      '00000000-0000-4000-8000-000000000302',
    ])
    expect(batchJson.results[1].preservedShippedOrder).toBe(true)
    expect(batchJson.results[1].syncedCancelledOrderIds).toEqual([])

    // Verify partial-cancel cancelled order -> cancelled, remaining normal order -> STILL preparing!
    const cpCancel = await pg.query<{ status: string }>(
      `SELECT status FROM orders WHERE id = $1`,
      ['00000000-0000-4000-8000-000000000302'],
    )
    const cpNormal = await pg.query<{ status: string }>(
      `SELECT status FROM orders WHERE id = $1`,
      ['00000000-0000-4000-8000-000000000303'],
    )
    const ablyShipped = await pg.query<{ status: string }>(
      `SELECT status FROM orders WHERE id = $1`,
      ['00000000-0000-4000-8000-000000000304'],
    )
    expect(cpCancel.rows[0]?.status).toBe('cancelled')
    expect(cpNormal.rows[0]?.status).toBe('preparing')
    expect(ablyShipped.rows[0]?.status).toBe('shipped')

    // Step 4: Verify `?followup=pending` across ALL 3 GET APIs returns ONLY 602367773999 (the one with sabangnet failed)
    const botBlockedPendingRes = await blockedWaybillsGet(
      new NextRequest('http://localhost/api/bot/shipping/blocked-waybills?followup=pending', {
        method: 'GET',
        headers: { Authorization: `Bearer ${BOT_TOKEN}` },
      }),
    )
    expect(botBlockedPendingRes.status).toBe(200)
    const botBlockedPending = await botBlockedPendingRes.json()
    expect(botBlockedPending.items.map((i: { trackingNumber: string }) => i.trackingNumber)).toEqual([
      '602367773999',
    ])
    expect(botBlockedPending.items[0].sabangnetCancelStatus).toBe('failed')
    expect(botBlockedPending.items[0].mallCancelStatus).toBe('completed')

    const reprintPendingRes = await reprintQueueGet(
      new NextRequest('http://localhost/api/bot/shipping/reprint-queue?followup=pending', {
        method: 'GET',
        headers: { Authorization: `Bearer ${BOT_TOKEN}` },
      }),
    )
    expect(reprintPendingRes.status).toBe(200)
    const reprintPending = await reprintPendingRes.json()
    expect(
      reprintPending.cancelApprovalReady.map((i: { trackingNumber: string }) => i.trackingNumber),
    ).toEqual(['602367773999'])
    expect(reprintPending.cancelApprovalReady[0].cancelFollowupError).toContain(
      '사방넷 물류메세지 해제 실패',
    )

    const recallPendingRes = await recallGet(
      new NextRequest('http://localhost/api/shipping/scan/recall?followup=pending', {
        method: 'GET',
      }),
    )
    expect(recallPendingRes.status).toBe(200)
    const recallPending = await recallPendingRes.json()
    expect(recallPending.completed.map((i: { trackingNumber: string }) => i.trackingNumber)).toEqual([
      '602367773999',
    ])
  })

  it('passes through src/proxy.ts without 307 redirect, rejects unauthenticated POST with 401 JSON, and grants authorized shipping sessions menu access', async () => {
    const unauthReq = new NextRequest(
      'http://localhost/api/bot/shipping/blocked-waybills/cancel-result',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumber: '602367773612', sabangnetCancelStatus: 'completed' }),
      },
    )
    const proxyRes = await proxy(unauthReq)
    expect(proxyRes.status).not.toBe(307)
    expect(proxyRes.headers.get('location')).toBeNull()

    mocks.authUser = null
    const routeRes = await cancelResultPost(unauthReq)
    expect(routeRes.status).toBe(401)
    const errBody = await routeRes.json()
    expect(errBody.error).toBeTruthy()

    // Session menu permission check for office staff
    expect(
      canAccessApi(
        { superAdmin: false, allowedMenus: ['/shipping/scan'] },
        '/api/bot/shipping/blocked-waybills/cancel-result',
        'POST',
      ),
    ).toBe(true)
  })
})
