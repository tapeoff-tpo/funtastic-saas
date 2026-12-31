import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'
const STAFF_USER_ID = '00000000-0000-4000-8000-000000000010'
const BOT_TOKEN = 'test-bot-cancel-sync-token'

const mocks = vi.hoisted(() => ({
  db: null as unknown,
  deductForOrder: vi.fn(),
  lockOrderItemsForOrders: vi.fn(),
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
        data: { user: { id: STAFF_USER_ID, email: 'office@funtastic.kr' } },
        error: null,
      }),
    },
  }),
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async () => WORKSPACE_USER_ID,
}))
vi.mock('@/lib/inventory/actions', () => ({
  deductForOrder: mocks.deductForOrder,
}))
vi.mock('@/lib/orders/locking', () => ({
  lockOrderItemsForOrders: mocks.lockOrderItemsForOrders,
}))
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
}))

import { POST as scanPost } from '@/app/api/shipping/scan/route'
import { GET as recallGet, POST as recallPost } from '@/app/api/shipping/scan/recall/route'
import { POST as botOrdersPost } from '@/app/api/bot/ingest/orders/route'
import { POST as botClaimsPost } from '@/app/api/bot/ingest/claims/route'
import {
  GET as botBlockedWaybillsGet,
  POST as botBlockedWaybillsPost,
} from '@/app/api/bot/shipping/blocked-waybills/route'
import { proxy } from '@/proxy'

const pg = new PGlite()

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

    CREATE TABLE marketplace_connections (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      marketplace_id varchar(50) NOT NULL,
      store_alias varchar(100) NOT NULL DEFAULT 'default',
      display_name text NOT NULL,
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
      buyer_name varchar(200) NOT NULL DEFAULT '구매자',
      buyer_phone varchar(50),
      buyer_phone2 varchar(50),
      recipient_name varchar(200) NOT NULL DEFAULT '홍길동',
      recipient_phone varchar(50),
      recipient_phone2 varchar(50),
      shipping_address jsonb,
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
    CREATE UNIQUE INDEX orders_marketplace_unique ON orders (marketplace_id, marketplace_order_id) WHERE is_copy = false;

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
    CREATE UNIQUE INDEX claims_marketplace_unique ON claims (marketplace_id, marketplace_claim_id);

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

    CREATE TABLE scan_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      shipment_id uuid,
      order_id uuid,
      tracking_number varchar(100) NOT NULL,
      status varchar(20) NOT NULL,
      scanned_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE cancelled_waybill_recalls (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      normalized_tracking_number varchar(100) NOT NULL,
      tracking_number varchar(100) NOT NULL,
      recall_status varchar(40) NOT NULL DEFAULT 'pending'
        CHECK (recall_status IN ('pending', 'recalled_and_discarded')),
      recall_category varchar(40) NOT NULL DEFAULT 'cancel',
      cancel_approval_ready boolean NOT NULL DEFAULT false,
      discarded_waybill_kind varchar(40),
      block_reason_code varchar(40),
      source_type varchar(40) NOT NULL DEFAULT 'saas_order',
      external_marketplace_id varchar(50),
      external_marketplace_order_id varchar(200),
      external_order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
      external_sku varchar(100),
      external_product_name text,
      external_option_name text,
      external_quantity integer,
      external_recipient_name varchar(200),
      external_shipping_address text,
      external_cancel_status varchar(60),
      external_reason text,
      registered_by varchar(120),
      registered_at timestamptz,
      logistics_blocked_at timestamptz,
      logistics_blocked_count integer NOT NULL DEFAULT 0,
      logistics_blocked_by uuid,
      recalled_at timestamptz,
      recalled_by uuid,
      recalled_by_label varchar(120),
      snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX cancelled_waybill_recalls_user_tracking_uniq
      ON cancelled_waybill_recalls (user_id, normalized_tracking_number);

    INSERT INTO user_profiles (id, email, role, display_name)
    VALUES ('${STAFF_USER_ID}', 'office@funtastic.kr', 'admin', '사무실담당자');
  `)
  await pg.exec(
    fs.readFileSync(
      path.join(process.cwd(), 'src/lib/db/migrations/0079_waybill_cancel_followup_status.sql'),
      'utf8',
    ),
  )
  await pg.exec(
    fs.readFileSync(
      path.join(process.cwd(), 'src/lib/db/migrations/0085_office_recall_hub.sql'),
      'utf8',
    ),
  )
})

beforeEach(async () => {
  vi.clearAllMocks()
  await pg.exec(
    'TRUNCATE cancelled_waybill_recalls, order_change_logs, claims, scan_logs, shipments, order_items, orders RESTART IDENTITY;',
  )
})

afterAll(async () => {
  await pg.close()
})

async function seedOrderWithShipment(opts: {
  id: string
  internalNo: string
  marketplaceId: string
  marketplaceOrderId: string
  status: string
  isHeld?: boolean
  holdReason?: string | null
  marketplaceStatus?: string | null
  trackingNumber: string
  normalizedTrackingNumber: string
  productName: string
  optionText?: string | null
  quantity?: number
  marketplaceItemId?: string | null
  uploadStatus?: string
  shippedAt?: string | null
}) {
  await pg.exec(`
    INSERT INTO orders (
      id, internal_no, user_id, marketplace_id, marketplace_order_id,
      status, is_held, hold_reason, marketplace_status, recipient_name, mapped_at
    ) VALUES (
      '${opts.id}',
      '${opts.internalNo}',
      '${WORKSPACE_USER_ID}',
      '${opts.marketplaceId}',
      '${opts.marketplaceOrderId}',
      '${opts.status}',
      ${opts.isHeld ? 'true' : 'false'},
      ${opts.holdReason ? `'${opts.holdReason}'` : 'NULL'},
      ${opts.marketplaceStatus ? `'${opts.marketplaceStatus}'` : 'NULL'},
      '김고객',
      now()
    );

    INSERT INTO order_items (order_id, marketplace_item_id, product_name, option_text, quantity, sku)
    VALUES (
      '${opts.id}',
      ${opts.marketplaceItemId ? `'${opts.marketplaceItemId}'` : 'NULL'},
      '${opts.productName}',
      ${opts.optionText ? `'${opts.optionText}'` : 'NULL'},
      ${opts.quantity ?? 1},
      'SKU-TEST-1'
    );

    INSERT INTO shipments (order_id, user_id, tracking_number, normalized_tracking_number, upload_status, shipped_at)
    VALUES (
      '${opts.id}',
      '${WORKSPACE_USER_ID}',
      '${opts.trackingNumber}',
      '${opts.normalizedTrackingNumber}',
      '${opts.uploadStatus ?? 'pending'}',
      ${opts.shippedAt ? `'${opts.shippedAt}'` : 'NULL'}
    );
  `)
}

describe('Cancelled waybill scan hard-block, bot sync, and 2-stage office recall', () => {
  it('1) Hard-blocks cancelled, cancel_requested, manual hold, and active cancel claim waybills regardless of hyphens with 0 state/inventory mutations', async () => {
    await seedOrderWithShipment({
      id: '00000000-0000-4000-8000-000000010001',
      internalNo: 'INT-C001',
      marketplaceId: 'coupang',
      marketplaceOrderId: 'CP-CANCEL-1',
      status: 'cancelled',
      trackingNumber: '6023-6883-6956',
      normalizedTrackingNumber: '602368836956',
      productName: '테피 USB 캔들라이터',
      optionText: '화이트',
      quantity: 2,
    })

    await seedOrderWithShipment({
      id: '00000000-0000-4000-8000-000000010002',
      internalNo: 'INT-C002',
      marketplaceId: 'naver',
      marketplaceOrderId: 'NV-HOLD-1',
      status: 'preparing',
      isHeld: true,
      holdReason: '전화 취소 요청',
      trackingNumber: '602368839999',
      normalizedTrackingNumber: '602368839999',
      productName: '미니 스텝퍼',
      quantity: 1,
    })

    await seedOrderWithShipment({
      id: '00000000-0000-4000-8000-000000010003',
      internalNo: 'INT-C003',
      marketplaceId: 'ably',
      marketplaceOrderId: 'AB-CLAIM-1',
      status: 'preparing',
      trackingNumber: '602368837777',
      normalizedTrackingNumber: '602368837777',
      productName: '실링스티커 세트',
      marketplaceItemId: 'AB-ITEM-77',
      quantity: 1,
    })
    await pg.exec(`
      INSERT INTO claims (order_id, user_id, marketplace_id, marketplace_claim_id, claim_type, claim_status, reason, raw_data)
      VALUES (
        NULL,
        '${WORKSPACE_USER_ID}',
        'ably',
        'cancel:AB-77',
        'cancel',
        'requested',
        '고객 변심 취소승인요청',
        '{"productOrderId": "AB-ITEM-77", "originalStatus": "취소승인요청"}'::jsonb
      );
    `)

    // Scan cancelled waybill WITHOUT hyphens (stored WITH hyphens)
    const res1 = await scanPost(
      new NextRequest('http://localhost/api/shipping/scan', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '602368836956' }),
      }),
    )
    expect(res1.status).toBe(409)
    const body1 = await res1.json()
    expect(body1).toMatchObject({
      blocked: true,
      errorCode: 'CANCELLED_ORDER_BLOCKED',
      ttsText: '오류입니다',
      waybillRecallStatus: 'pending',
    })
    expect(body1.actionInstruction).toContain('현장에서 폐기하지 말고 송장을 사무실로 전달해 주세요!')
    expect(body1.logisticsBlockedAt).toBeTruthy()
    expect(body1.blockedOrders).toHaveLength(1)
    expect(body1.blockedOrders[0].marketplaceOrderId).toBe('CP-CANCEL-1')

    // Scan manual hold waybill WITH hyphens (stored WITHOUT hyphens)
    const res2 = await scanPost(
      new NextRequest('http://localhost/api/shipping/scan', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '6023-6883-9999' }),
      }),
    )
    expect(res2.status).toBe(409)
    const body2 = await res2.json()
    expect(body2).toMatchObject({
      blocked: true,
      errorCode: 'CANCELLED_ORDER_BLOCKED',
      ttsText: '오류입니다',
      recallType: 'manual_hold',
    })

    // Scan waybill with unlinked active cancel claim matched by productOrderId
    const res3 = await scanPost(
      new NextRequest('http://localhost/api/shipping/scan', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '602368837777' }),
      }),
    )
    expect(res3.status).toBe(409)
    const body3 = await res3.json()
    expect(body3).toMatchObject({
      blocked: true,
      errorCode: 'CANCELLED_ORDER_BLOCKED',
      ttsText: '오류입니다',
    })

    // Verify 0 shipments got shippedAt updated, 0 orders moved to 'ready', 0 inventory deductions
    const shipCheck = await pg.query<{ shipped_at: string | null }>(
      `SELECT shipped_at FROM shipments`,
    )
    expect(shipCheck.rows.every((r) => r.shipped_at === null)).toBe(true)
    const orderCheck = await pg.query<{ id: string; status: string }>(
      `SELECT id, status FROM orders ORDER BY internal_no`,
    )
    expect(orderCheck.rows.map((r) => r.status)).toEqual(['cancelled', 'preparing', 'preparing'])
    expect(mocks.deductForOrder).not.toHaveBeenCalled()

    // Verify logistics_blocked_at was persisted in cancelled_waybill_recalls
    const recallCheck = await pg.query<{
      normalized_tracking_number: string
      recall_status: string
      logistics_blocked_at: string | null
    }>(`SELECT normalized_tracking_number, recall_status, logistics_blocked_at FROM cancelled_waybill_recalls ORDER BY normalized_tracking_number`)
    expect(recallCheck.rows).toHaveLength(3)
    expect(recallCheck.rows.every((r) => r.recall_status === 'pending' && r.logistics_blocked_at !== null)).toBe(true)
  })

  it('2) Hard-blocks partial-cancel combined waybill (1 cancelled + 1 normal on same tracking number) with PARTIAL_CANCEL_BLOCKED and remaining normal items', async () => {
    await seedOrderWithShipment({
      id: '00000000-0000-4000-8000-000000020001',
      internalNo: 'INT-P001',
      marketplaceId: 'coupang',
      marketplaceOrderId: 'CP-COMB-CANCEL',
      status: 'cancelled',
      trackingNumber: '609911112222',
      normalizedTrackingNumber: '609911112222',
      productName: '취소된 A상품',
      optionText: '블랙',
      quantity: 1,
    })
    await seedOrderWithShipment({
      id: '00000000-0000-4000-8000-000000020002',
      internalNo: 'INT-P002',
      marketplaceId: 'coupang',
      marketplaceOrderId: 'CP-COMB-NORMAL',
      status: 'preparing',
      trackingNumber: '609911112222',
      normalizedTrackingNumber: '609911112222',
      productName: '정상 B상품',
      optionText: '그린',
      quantity: 3,
    })

    const res = await scanPost(
      new NextRequest('http://localhost/api/shipping/scan', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '6099-1111-2222' }),
      }),
    )
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body).toMatchObject({
      blocked: true,
      errorCode: 'PARTIAL_CANCEL_BLOCKED',
      ttsText: '오류입니다',
      isPartialCancelCombined: true,
    })
    expect(body.actionInstruction).toContain('합포장 내 취소건 포함')
    expect(body.blockedOrders).toHaveLength(1)
    expect(body.blockedOrders[0].marketplaceOrderId).toBe('CP-COMB-CANCEL')
    expect(body.remainingNormalOrders).toHaveLength(1)
    expect(body.remainingNormalOrders[0].marketplaceOrderId).toBe('CP-COMB-NORMAL')
    expect(body.remainingNormalOrders[0].items[0].productName).toBe('정상 B상품')

    // Neither order transitioned to ready or shippedAt
    const orderRows = await pg.query<{ marketplace_order_id: string; status: string }>(
      `SELECT marketplace_order_id, status FROM orders ORDER BY marketplace_order_id`,
    )
    expect(orderRows.rows).toEqual([
      { marketplace_order_id: 'CP-COMB-CANCEL', status: 'cancelled' },
      { marketplace_order_id: 'CP-COMB-NORMAL', status: 'preparing' },
    ])
  })

  it('3) Allows normal waybill scan (including orders whose cancel claim was withdrawn) to proceed normally', async () => {
    await seedOrderWithShipment({
      id: '00000000-0000-4000-8000-000000030001',
      internalNo: 'INT-N001',
      marketplaceId: 'naver',
      marketplaceOrderId: 'NV-NORMAL-1',
      status: 'preparing',
      trackingNumber: '605500001111',
      normalizedTrackingNumber: '605500001111',
      productName: '정상 출고 상품',
      quantity: 2,
    })
    // A withdrawn cancel claim must NOT block a normal order
    await pg.exec(`
      INSERT INTO claims (order_id, user_id, marketplace_id, marketplace_claim_id, claim_type, claim_status, reason)
      VALUES (
        '00000000-0000-4000-8000-000000030001',
        '${WORKSPACE_USER_ID}',
        'naver',
        'cancel:NV-WITHDRAWN',
        'cancel',
        'withdrawn',
        '고객 철회'
      );
    `)

    const res = await scanPost(
      new NextRequest('http://localhost/api/shipping/scan', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '6055-0000-1111' }),
      }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({
      status: 'ok',
      message: '정상입니다',
      tts: '정상입니다',
    })

    const [ord] = (
      await pg.query<{ status: string }>(
        `SELECT status FROM orders WHERE id = '00000000-0000-4000-8000-000000030001'`,
      )
    ).rows
    expect(ord.status).toBe('ready')
  })

  it('4) Bot ingest (/api/bot/ingest/orders & /claims) immediately blocks existing waybilled orders and surfaces them in unrecalled list while preserving already-shipped orders', async () => {
    // Existing mapped & waybilled order (waiting for shipment)
    await seedOrderWithShipment({
      id: '00000000-0000-4000-8000-000000040001',
      internalNo: 'INT-B001',
      marketplaceId: 'coupang',
      marketplaceOrderId: 'CP-BOT-1',
      status: 'preparing',
      trackingNumber: '608800001111',
      normalizedTrackingNumber: '608800001111',
      productName: '봇취소요청 상품',
      quantity: 1,
    })
    // Second existing waybilled order targeted by cancel claim
    await seedOrderWithShipment({
      id: '00000000-0000-4000-8000-000000040002',
      internalNo: 'INT-B002',
      marketplaceId: 'naver',
      marketplaceOrderId: 'NV-BOT-2',
      status: 'preparing',
      trackingNumber: '608800002222',
      normalizedTrackingNumber: '608800002222',
      productName: '봇취소클레임 상품',
      quantity: 1,
    })
    // Third order already shipped -> must NOT mutate status or inventory
    await seedOrderWithShipment({
      id: '00000000-0000-4000-8000-000000040003',
      internalNo: 'INT-B003',
      marketplaceId: 'coupang',
      marketplaceOrderId: 'CP-SHIPPED-3',
      status: 'shipped',
      uploadStatus: 'uploaded',
      shippedAt: new Date().toISOString(),
      trackingNumber: '608800003333',
      normalizedTrackingNumber: '608800003333',
      productName: '기출고 보호 상품',
      quantity: 1,
    })

    // Bot sends compact cancel_requested for CP-BOT-1 and cancelled for already-shipped CP-SHIPPED-3
    const orderBotRes = await botOrdersPost(
      new NextRequest('http://localhost/api/bot/ingest/orders', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${BOT_TOKEN}`,
          'x-bot-id': 'coupang-cancel-bot',
        },
        body: JSON.stringify({
          marketplaceId: 'coupang',
          orders: [
            {
              marketplaceOrderId: 'CP-BOT-1',
              status: 'cancel_requested',
              cancelReason: '구매자 취소요청',
            },
            {
              marketplaceOrderId: 'CP-SHIPPED-3',
              status: 'cancelled',
              cancelReason: '출고후 사후취소',
            },
          ],
        }),
      }),
    )
    expect(orderBotRes.status).toBe(200)
    const orderBotBody = await orderBotRes.json()
    expect(orderBotBody.results[0]).toMatchObject({
      status: 'updated',
      reasonCode: 'SYNCED_ORDER_CANCEL_BLOCK',
    })
    expect(orderBotBody.results[1]).toMatchObject({
      status: 'skipped_duplicate',
      reasonCode: 'ALREADY_SHIPPED_PRESERVED',
    })

    // Bot sends cancel claim (completed) for NV-BOT-2
    const claimBotRes = await botClaimsPost(
      new NextRequest('http://localhost/api/bot/ingest/claims', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${BOT_TOKEN}`,
          'x-bot-id': 'naver-claim-bot',
        },
        body: JSON.stringify({
          marketplaceId: 'naver',
          claims: [
            {
              claimId: 'NV-CLAIM-CANCEL-2',
              marketplaceOrderId: 'NV-BOT-2',
              claimType: 'cancel',
              claimStatus: '취소완료',
              reason: '고객 취소 승인',
              requestedAt: '2026-12-31 09:00:00',
            },
          ],
        }),
      }),
    )
    expect(claimBotRes.status).toBe(200)
    const claimBotBody = await claimBotRes.json()
    expect(claimBotBody.results[0]).toMatchObject({
      status: 'inserted',
      reasonCode: 'INSERTED_AND_ORDER_BLOCKED',
    })

    // Verify CP-SHIPPED-3 remained 'shipped'
    const shippedRow = (
      await pg.query<{ status: string; is_held: boolean }>(
        `SELECT status, is_held FROM orders WHERE marketplace_order_id = 'CP-SHIPPED-3'`,
      )
    ).rows[0]
    expect(shippedRow).toEqual({ status: 'shipped', is_held: false })

    // Verify both CP-BOT-1 and NV-BOT-2 automatically appear in GET /api/shipping/scan/recall (even before logistics scan!)
    const recallListRes = await recallGet()
    expect(recallListRes.status).toBe(200)
    const recallList = await recallListRes.json()
    expect(recallList.pendingCount).toBe(2)
    expect(
      recallList.pending.map((p: { normalizedTrackingNumber: string }) => p.normalizedTrackingNumber).sort(),
    ).toEqual(['608800001111', '608800002222'])
    expect(recallList.pending.every((p: { logisticsBlockedAt: string | null }) => p.logisticsBlockedAt === null)).toBe(true)

    // Verify logistics scan immediately hard-blocks CP-BOT-1
    const scanRes = await scanPost(
      new NextRequest('http://localhost/api/shipping/scan', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '608800001111' }),
      }),
    )
    expect(scanRes.status).toBe(409)
    expect(await scanRes.json()).toMatchObject({
      blocked: true,
      errorCode: 'CANCELLED_ORDER_BLOCKED',
      ttsText: '오류입니다',
    })
  })

  it('5) Office 2-stage recall mode: lists unscanned+blocked waybills, confirms full & partial-combined recalls, rejects normal waybills, and handles duplicate rescans idempotently', async () => {
    // 1. Full cancelled waybill (unscanned by logistics)
    await seedOrderWithShipment({
      id: '00000000-0000-4000-8000-000000050001',
      internalNo: 'INT-R001',
      marketplaceId: 'coupang',
      marketplaceOrderId: 'CP-FULL-RECALL',
      status: 'cancelled',
      trackingNumber: '6011-2222-3333',
      normalizedTrackingNumber: '601122223333',
      productName: '전체취소 텀블러',
      optionText: '실버',
      quantity: 1,
    })

    // 2. Partial-cancel combined waybill (1 cancelled + 1 normal)
    await seedOrderWithShipment({
      id: '00000000-0000-4000-8000-000000050002',
      internalNo: 'INT-R002',
      marketplaceId: 'naver',
      marketplaceOrderId: 'NV-PART-CANCEL',
      status: 'cancelled',
      trackingNumber: '6022-3333-4444',
      normalizedTrackingNumber: '602233334444',
      productName: '부분취소 컵',
      quantity: 1,
    })
    await seedOrderWithShipment({
      id: '00000000-0000-4000-8000-000000050003',
      internalNo: 'INT-R003',
      marketplaceId: 'naver',
      marketplaceOrderId: 'NV-PART-KEEP',
      status: 'preparing',
      trackingNumber: '6022-3333-4444',
      normalizedTrackingNumber: '602233334444',
      productName: '잔여 정상 머그컵',
      optionText: '베이지',
      quantity: 2,
    })

    // 3. Normal order waybill (must NEVER be discarded!)
    await seedOrderWithShipment({
      id: '00000000-0000-4000-8000-000000050004',
      internalNo: 'INT-R004',
      marketplaceId: 'coupang',
      marketplaceOrderId: 'CP-SAFE-NORMAL',
      status: 'preparing',
      trackingNumber: '6033-4444-5555',
      normalizedTrackingNumber: '603344445555',
      productName: '정상 출고 상품',
      quantity: 1,
    })

    // Initial unrecalled list should have 2 items (full cancel + partial combined), NOT the normal order
    const list1 = await (await recallGet()).json()
    expect(list1.pendingCount).toBe(2)

    // Office scans FULL CANCEL waybill without hyphens
    const fullRes = await recallPost(
      new NextRequest('http://localhost/api/shipping/scan/recall', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '601122223333' }),
      }),
    )
    expect(fullRes.status).toBe(200)
    const fullBody = await fullRes.json()
    expect(fullBody).toMatchObject({
      outcome: 'recalled_full',
      recallStatus: 'recalled_and_discarded',
      recalledByLabel: '사무실담당자',
    })
    expect(fullBody.message).toContain('정상 회수 확인되었습니다 — 이제 송장을 폐기하세요')

    // Pending count decremented from 2 -> 1
    const list2 = await (await recallGet()).json()
    expect(list2.pendingCount).toBe(1)
    expect(list2.completed).toHaveLength(1)

    // Office scans PARTIAL-CANCEL COMBINED waybill
    const partRes = await recallPost(
      new NextRequest('http://localhost/api/shipping/scan/recall', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '602233334444' }),
      }),
    )
    expect(partRes.status).toBe(200)
    const partBody = await partRes.json()
    expect(partBody).toMatchObject({
      outcome: 'recalled_partial_combined',
      recallStatus: 'recalled_and_discarded',
      isPartialCancelCombined: true,
    })
    expect(partBody.message).toContain('잔여 정상 품목')
    expect(partBody.message).toContain('새 송장 재출력 대상입니다')
    expect(partBody.remainingNormalOrders).toHaveLength(1)
    expect(partBody.remainingNormalOrders[0].marketplaceOrderId).toBe('NV-PART-KEEP')

    // Verify remaining normal order was NOT mutated to cancelled!
    const keptOrder = (
      await pg.query<{ status: string }>(
        `SELECT status FROM orders WHERE marketplace_order_id = 'NV-PART-KEEP'`,
      )
    ).rows[0]
    expect(keptOrder.status).toBe('preparing')

    // Pending count is now 0, completed is 2
    const list3 = await (await recallGet()).json()
    expect(list3.pendingCount).toBe(0)
    expect(list3.completed).toHaveLength(2)

    // Safety guard: scanning a NORMAL order waybill in office discard mode MUST be rejected (HTTP 409)
    const normalRes = await recallPost(
      new NextRequest('http://localhost/api/shipping/scan/recall', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '603344445555' }),
      }),
    )
    expect(normalRes.status).toBe(409)
    const normalBody = await normalRes.json()
    expect(normalBody).toMatchObject({
      outcome: 'normal_order_rejected',
      rejected: true,
      errorCode: 'NORMAL_ORDER_DO_NOT_DISCARD',
      message: '정상 주문 송장입니다! 취소건이 아니니 폐기하지 마세요',
    })

    // Duplicate rescan of already-recalled waybill returns idempotent guidance
    const dupRes = await recallPost(
      new NextRequest('http://localhost/api/shipping/scan/recall', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '6011-2222-3333' }),
      }),
    )
    expect(dupRes.status).toBe(200)
    const dupBody = await dupRes.json()
    expect(dupBody.outcome).toBe('already_recalled')
    expect(dupBody.message).toContain('이미 회수·폐기 확인이 완료된 송장입니다')
  })

  it('allows /api/bot/shipping/blocked-waybills through proxy without 307 and enforces auth (401 JSON when unauthenticated)', async () => {
    const proxyRes = await proxy(
      new NextRequest('http://localhost/api/bot/shipping/blocked-waybills', {
        method: 'POST',
      }),
    )
    expect(proxyRes.status).not.toBe(307)
    expect(proxyRes.headers.get('location')).toBeNull()

    // Route itself returns 401 JSON when no valid bot token and no session
    const unauthReq = new NextRequest('http://localhost/api/bot/shipping/blocked-waybills', {
      method: 'POST',
      headers: {
        authorization: 'Bearer wrong-token-value',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        trackingNumber: '602367773612',
        marketplace: 'ownerclan',
        productName: '컬린디 마사지 괄사 2종 SET',
      }),
    })
    const unauthRes = await botBlockedWaybillsPost(unauthReq)
    expect(unauthRes.status).toBe(401)
    const unauthBody = await unauthRes.json()
    expect(unauthBody.error).toBeTruthy()
  })

  it('blocks orderless & shipmentless external pre-printed waybill (Ownerclan 602367773612) before not_found and completes office recall', async () => {
    const regRes = await botBlockedWaybillsPost(
      new NextRequest('http://localhost/api/bot/shipping/blocked-waybills', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${BOT_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          items: [
            {
              trackingNumber: '6023-6777-3612',
              marketplace: 'ownerclan',
              marketplaceOrderId: '2026123008453958480A',
              productName: '컬린디 마사지 괄사 2종 SET',
              quantity: 3,
              cancelStatus: 'cancel_requested',
              reason: '사방넷 선출력 취소송장 — 사무실 회수 대상',
            },
          ],
        }),
      }),
    )
    expect(regRes.status).toBe(200)
    const regBody = await regRes.json()
    expect(regBody.ok).toBe(true)
    expect(regBody.summary).toMatchObject({
      inserted: 1,
      updated: 0,
      linkedOrders: 0,
      syncedOrders: 0,
    })

    // 1. Logistics scan MUST hard-block with 409 CANCELLED_ORDER_BLOCKED (NOT 404 not_found)
    const scanRes = await scanPost(
      new NextRequest('http://localhost/api/shipping/scan', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '602367773612' }),
      }),
    )
    expect(scanRes.status).toBe(409)
    const scanBody = await scanRes.json()
    expect(scanBody).toMatchObject({
      status: 'blocked',
      blocked: true,
      errorCode: 'CANCELLED_ORDER_BLOCKED',
      ttsText: '오류입니다',
      normalizedTrackingNumber: '602367773612',
      waybillRecallStatus: 'pending',
    })
    expect(scanBody.bannerTitle).toContain('출고 금지')
    expect(scanBody.actionInstruction).toContain(
      '현장에서 폐기하지 말고 송장을 사무실로 전달해 주세요!',
    )
    expect(scanBody.blockedOrders).toHaveLength(1)
    expect(scanBody.blockedOrders[0]).toMatchObject({
      marketplaceId: 'ownerclan',
      marketplaceName: '오너클랜',
      marketplaceOrderId: '2026123008453958480A',
    })
    expect(scanBody.blockedOrders[0].items[0]).toMatchObject({
      productName: '컬린디 마사지 괄사 2종 SET',
      quantity: 3,
    })
    expect(scanBody.logisticsBlockedAt).toBeTruthy()
    expect(mocks.deductForOrder).not.toHaveBeenCalled()

    // 2. Office recall list includes the external pre-printed waybill with logisticsBlockedAt recorded
    const list1 = await (await recallGet()).json()
    expect(list1.pendingCount).toBe(1)
    expect(list1.pending[0]).toMatchObject({
      normalizedTrackingNumber: '602367773612',
      sourceType: 'external_preprint',
      recallStatus: 'pending',
      logisticsBlockedCount: 1,
    })
    expect(list1.pending[0].logisticsBlockedAt).toBeTruthy()
    expect(list1.pending[0].blockedOrders[0]).toMatchObject({
      marketplaceName: '오너클랜',
      marketplaceOrderId: '2026123008453958480A',
    })

    // 3. Office rescans the waybill -> recalled_and_discarded, pendingCount decrements 1 -> 0
    const recallRes = await recallPost(
      new NextRequest('http://localhost/api/shipping/scan/recall', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '6023-6777-3612' }),
      }),
    )
    expect(recallRes.status).toBe(200)
    const recallBody = await recallRes.json()
    expect(recallBody).toMatchObject({
      outcome: 'recalled_full',
      recallStatus: 'recalled_and_discarded',
    })
    expect(recallBody.message).toContain('정상 회수 확인되었습니다 — 이제 송장을 폐기하세요')

    const list2 = await (await recallGet()).json()
    expect(list2.pendingCount).toBe(0)
    expect(list2.completed).toHaveLength(1)

    // 4. Re-sending the same waybill via bot API preserves recalled_and_discarded (no downgrade)
    const dupRegRes = await botBlockedWaybillsPost(
      new NextRequest('http://localhost/api/bot/shipping/blocked-waybills', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${BOT_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          trackingNumber: '602367773612',
          marketplace: 'ownerclan',
          marketplaceOrderId: '2026123008453958480A',
          productName: '컬린디 마사지 괄사 2종 SET',
          quantity: 3,
        }),
      }),
    )
    expect(dupRegRes.status).toBe(200)
    const dupRegBody = await dupRegRes.json()
    expect(dupRegBody.summary.preservedRecalled).toBe(1)

    const list3 = await (await recallGet()).json()
    expect(list3.pendingCount).toBe(0)
    expect(list3.completed).toHaveLength(1)

    // 5. GET /api/bot/shipping/blocked-waybills lists registered external waybills
    const botListRes = await botBlockedWaybillsGet(
      new NextRequest('http://localhost/api/bot/shipping/blocked-waybills?status=all', {
        method: 'GET',
        headers: { authorization: `Bearer ${BOT_TOKEN}` },
      }),
    )
    expect(botListRes.status).toBe(200)
    const botListBody = await botListRes.json()
    expect(botListBody.ok).toBe(true)
    expect(botListBody.items).toHaveLength(1)
    expect(botListBody.items[0].recallStatus).toBe('recalled_and_discarded')
  })

  it('auto-links shipmentless SaaS order on blocked-waybills register, syncs unshipped order, and preserves already-shipped ledger', async () => {
    // Seed an unshipped SSG order WITHOUT any shipments row
    const unshippedOrderId = '00000000-0000-4000-8000-000000000901'
    await pg.query(
      `INSERT INTO orders (id, internal_no, user_id, marketplace_id, marketplace_order_id, status, marketplace_status)
       VALUES ($1, '9901', $2, 'ssgmall', '20261230025227', 'preparing', '상품준비중')`,
      [unshippedOrderId, WORKSPACE_USER_ID],
    )
    await pg.query(
      `INSERT INTO order_items (order_id, product_name, quantity) VALUES ($1, '미누스 베이지', 7)`,
      [unshippedOrderId],
    )

    // Seed an already-shipped order WITHOUT changing its ledger
    const shippedOrderId = '00000000-0000-4000-8000-000000000902'
    await pg.query(
      `INSERT INTO orders (id, internal_no, user_id, marketplace_id, marketplace_order_id, status, marketplace_status)
       VALUES ($1, '9902', $2, 'coupang', '14105203743607', 'shipped', '배송중')`,
      [shippedOrderId, WORKSPACE_USER_ID],
    )

    const regRes = await botBlockedWaybillsPost(
      new NextRequest('http://localhost/api/bot/shipping/blocked-waybills', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${BOT_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          items: [
            {
              trackingNumber: '602367773656',
              marketplace: 'SSG.COM',
              marketplaceOrderId: '20261230025227',
              productName: '미누스 베이지',
              quantity: 7,
              cancelStatus: 'cancelled',
              reason: '사방넷 선출력 SSG 취소',
            },
            {
              trackingNumber: '602292007104',
              marketplace: 'coupang',
              marketplaceOrderId: '14105203743607',
              productName: '올트 강화유리 식판 대',
              quantity: 1,
              cancelStatus: 'cancel_requested',
              reason: '사방넷 선출력 쿠팡 취소',
            },
          ],
        }),
      }),
    )
    expect(regRes.status).toBe(200)
    const regBody = await regRes.json()
    expect(regBody.ok).toBe(true)
    expect(regBody.summary).toMatchObject({
      inserted: 2,
      linkedOrders: 2,
      syncedOrders: 1, // Only unshipped SSG order synced; shipped Coupang order preserved
    })

    const ssgRow = (
      await pg.query<{ status: string; is_held: boolean; marketplace_status: string }>(
        `SELECT status, is_held, marketplace_status FROM orders WHERE id = $1`,
        [unshippedOrderId],
      )
    ).rows[0]
    expect(ssgRow.status).toBe('cancelled')

    const coupangRow = (
      await pg.query<{ status: string; is_held: boolean }>(
        `SELECT status, is_held FROM orders WHERE id = $1`,
        [shippedOrderId],
      )
    ).rows[0]
    expect(coupangRow.status).toBe('shipped')
    expect(coupangRow.is_held).toBe(false)

    // Scanning shipmentless SSG waybill is still 100% blocked before not_found
    const scanRes = await scanPost(
      new NextRequest('http://localhost/api/shipping/scan', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '602367773656' }),
      }),
    )
    expect(scanRes.status).toBe(409)
    const scanBody = await scanRes.json()
    expect(scanBody.errorCode).toBe('CANCELLED_ORDER_BLOCKED')
    expect(scanBody.ttsText).toBe('오류입니다')
    expect(scanBody.blockedOrders[0].marketplaceId).toBe('ssgmall')
  })
})
