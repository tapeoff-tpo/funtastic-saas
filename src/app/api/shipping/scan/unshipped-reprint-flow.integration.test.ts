import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import ExcelJS from 'exceljs'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'
const STAFF_USER_ID = '00000000-0000-4000-8000-000000000010'
const BOT_TOKEN = 'test-bot-reprint-queue-token'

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
vi.mock('@/lib/auth/menu-access', () => ({
  assertMenuAccess: async () => ({ superAdmin: true, allowedMenus: null }),
  assertMenuEdit: async () => ({ superAdmin: true, allowedMenus: null }),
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
import {
  GET as unshippedGet,
  POST as unshippedPost,
} from '@/app/api/bot/shipping/unshipped-waybills/route'
import {
  GET as inboundSchedulesGet,
  POST as inboundSchedulesPost,
} from '@/app/api/bot/shipping/inbound-schedules/route'
import { GET as reprintQueueGet } from '@/app/api/bot/shipping/reprint-queue/route'
import { POST as cjReprintExportPost } from '@/app/api/shipping/reprint-queue/cj-export/route'
import { POST as reprintActionPost } from '@/app/api/shipping/reprint-queue/action/route'
import { POST as cjReviewPost } from '@/app/api/shipping/cj/review/route'
import { markReprintQueueCompletedForTracking } from '@/lib/shipping/inbound-reprint-queue'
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

    CREATE TABLE products (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      internal_sku varchar(100) NOT NULL,
      name text NOT NULL,
      barcode varchar(120),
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
      buyer_name varchar(200) NOT NULL DEFAULT '구매자',
      buyer_phone varchar(50) DEFAULT '010-1111-2222',
      buyer_phone2 varchar(50),
      recipient_name varchar(200) NOT NULL DEFAULT '홍길동',
      recipient_phone varchar(50) DEFAULT '010-3333-4444',
      recipient_phone2 varchar(50),
      shipping_address jsonb DEFAULT '{"zipCode":"12345","address1":"서울시 강남구 테헤란로 1","address2":"101호"}'::jsonb,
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
      recall_status varchar(40) NOT NULL DEFAULT 'pending',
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

    CREATE TABLE inbound_schedules (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      schedule_key varchar(150) NOT NULL,
      title text NOT NULL,
      expected_date date NOT NULL,
      source varchar(40) NOT NULL DEFAULT 'daouoffice',
      status varchar(30) NOT NULL DEFAULT 'scheduled',
      notes text,
      registered_by varchar(120),
      raw_data jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX inbound_schedules_user_key_uniq ON inbound_schedules (user_id, schedule_key);

    CREATE TABLE inbound_schedule_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      schedule_id uuid NOT NULL REFERENCES inbound_schedules(id) ON DELETE CASCADE,
      user_id uuid NOT NULL,
      product_id uuid REFERENCES products(id) ON DELETE SET NULL,
      sku varchar(100),
      product_code varchar(100),
      barcode varchar(120),
      product_name text NOT NULL,
      normalized_product_name text NOT NULL DEFAULT '',
      option_name text,
      expected_qty integer NOT NULL,
      box_count integer,
      memo text,
      raw_data jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE unshipped_reprint_queue (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      status varchar(40) NOT NULL DEFAULT 'awaiting_inbound_reprint',
      origin_type varchar(40) NOT NULL DEFAULT 'soldout_unshipped',
      order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
      marketplace_id varchar(50) NOT NULL,
      marketplace_order_id varchar(200) NOT NULL,
      discarded_tracking_number varchar(100) NOT NULL,
      normalized_discarded_tracking_number varchar(100) NOT NULL,
      new_tracking_number varchar(100),
      ordered_at timestamptz,
      recalled_at timestamptz NOT NULL DEFAULT now(),
      recalled_by uuid,
      recalled_by_label varchar(120),
      ready_at timestamptz,
      reprinted_at timestamptz,
      cancelled_excluded_at timestamptz,
      recipient_name varchar(200),
      shipping_address text,
      items jsonb NOT NULL DEFAULT '[]'::jsonb,
      memo text,
      raw_data jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX unshipped_reprint_queue_user_waybill_order_uniq
      ON unshipped_reprint_queue (user_id, normalized_discarded_tracking_number, marketplace_id, marketplace_order_id);

    CREATE TABLE purchasing_inbound_posts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      shipment_id uuid NOT NULL,
      actor_id uuid NOT NULL,
      title text NOT NULL,
      expected_date date NOT NULL,
      received_date date,
      note text NOT NULL DEFAULT '',
      quantity integer NOT NULL,
      search_text text NOT NULL DEFAULT '',
      detail jsonb NOT NULL DEFAULT '{}'::jsonb,
      revision integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    INSERT INTO user_profiles (id, email, role, display_name)
    VALUES ('${STAFF_USER_ID}', 'office@funtastic.kr', 'admin', '사무실담당자');
  `)
})

beforeEach(async () => {
  vi.clearAllMocks()
  await pg.exec(
    'TRUNCATE unshipped_reprint_queue, inbound_schedule_items, inbound_schedules, purchasing_inbound_posts, cancelled_waybill_recalls, order_change_logs, claims, scan_logs, shipments, order_items, orders, inventory, products RESTART IDENTITY;',
  )
})

afterAll(async () => {
  await pg.close()
})

async function seedOrder(opts: {
  id: string
  internalNo: string
  marketplaceId: string
  marketplaceOrderId: string
  status?: string
  sku: string
  productName: string
  quantity: number
  trackingNumber?: string
  orderedAt?: string
}) {
  await pg.query(
    `INSERT INTO orders (id, internal_no, user_id, marketplace_id, marketplace_order_id, status, ordered_at, mapped_at, recipient_name)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now(), '김수령')`,
    [
      opts.id,
      opts.internalNo,
      WORKSPACE_USER_ID,
      opts.marketplaceId,
      opts.marketplaceOrderId,
      opts.status ?? 'preparing',
      opts.orderedAt ?? '2026-12-30T01:00:00Z',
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

describe('Unified office recall (cancel + soldout unshipped) & zero-stock FIFO inbound reprint queue', () => {
  it('handles 3-way office recall branching (Case A cancel, Case B soldout unshipped + logistics block on discarded waybill, Case C normal guard + forceSoldoutRecall)', async () => {
    // Seed inventory: SKU-SOLDOUT has stock 0; SKU-NORMAL has stock 50
    await pg.query(
      `INSERT INTO inventory (user_id, sku, product_name, available_stock, total_stock)
       VALUES ($1, 'SKU-SOLDOUT', '리켄 수전 노즐', 0, 0),
              ($1, 'SKU-NORMAL', '정상 재고 상품', 50, 50)`,
      [WORKSPACE_USER_ID],
    )

    // Case A: Cancelled order
    await seedOrder({
      id: '00000000-0000-4000-8000-000000000101',
      internalNo: '10000101',
      marketplaceId: 'naver',
      marketplaceOrderId: 'ORD-CANCEL-A',
      status: 'cancelled',
      sku: 'SKU-NORMAL',
      productName: '정상 재고 상품',
      quantity: 1,
      trackingNumber: '601000000001',
    })

    // Case B: Soldout unshipped order (available_stock = 0)
    await seedOrder({
      id: '00000000-0000-4000-8000-000000000102',
      internalNo: '10000102',
      marketplaceId: 'coupang',
      marketplaceOrderId: 'ORD-SOLDOUT-B',
      status: 'preparing',
      sku: 'SKU-SOLDOUT',
      productName: '리켄 수전 노즐',
      quantity: 2,
      trackingNumber: '601000000002',
    })

    // Case C: Normal order (available_stock = 50)
    await seedOrder({
      id: '00000000-0000-4000-8000-000000000103',
      internalNo: '10000103',
      marketplaceId: 'ohouse',
      marketplaceOrderId: 'ORD-NORMAL-C',
      status: 'preparing',
      sku: 'SKU-NORMAL',
      productName: '정상 재고 상품',
      quantity: 1,
      trackingNumber: '601000000003',
    })

    // 1) Case A: Cancel waybill scan -> cancelApprovalReady = true
    const resA = await recallPost(
      new NextRequest('http://localhost/api/shipping/scan/recall', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '6010-0000-0001' }),
      }),
    )
    expect(resA.status).toBe(200)
    const bodyA = await resA.json()
    expect(bodyA).toMatchObject({
      outcome: 'recalled_full',
      recallStatus: 'recalled_and_discarded',
      cancelApprovalReady: true,
    })
    expect(bodyA.message).toContain('쇼핑몰 취소 승인을 진행할 수 있습니다')

    // 2) Case B: Soldout unshipped waybill -> 1-scan discarded_unshipped_waybill + detach shipment + enqueue reprint queue
    const resB = await recallPost(
      new NextRequest('http://localhost/api/shipping/scan/recall', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '601000000002' }),
      }),
    )
    expect(resB.status).toBe(200)
    const bodyB = await resB.json()
    expect(bodyB).toMatchObject({
      outcome: 'recalled_soldout_unshipped',
      recallStatus: 'recalled_and_discarded',
      discardedWaybillKind: 'discarded_unshipped_waybill',
      cancelApprovalReady: false,
    })
    expect(bodyB.reprintQueueIds).toHaveLength(1)
    expect(bodyB.message).toContain('종이 송장을 폐기하세요')

    // Verify active shipment was detached & order restored to confirmed
    const remShipB = await pg.query(`SELECT * FROM shipments WHERE order_id = $1`, [
      '00000000-0000-4000-8000-000000000102',
    ])
    expect(remShipB.rows).toHaveLength(0)
    const ordB = (
      await pg.query<{ status: string }>(`SELECT status FROM orders WHERE id = $1`, [
        '00000000-0000-4000-8000-000000000102',
      ])
    ).rows[0]
    expect(ordB.status).toBe('confirmed')

    // Verify logistics re-scan of discarded old waybill copy is 100% hard-blocked with "오류입니다" & DISCARDED_WAYBILL_BLOCKED!
    const logisticsRescan = await scanPost(
      new NextRequest('http://localhost/api/shipping/scan', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '6010-0000-0002' }),
      }),
    )
    expect(logisticsRescan.status).toBe(409)
    const logisticsBody = await logisticsRescan.json()
    expect(logisticsBody).toMatchObject({
      status: 'blocked',
      blocked: true,
      errorCode: 'DISCARDED_WAYBILL_BLOCKED',
      ttsText: '오류입니다',
    })
    expect(logisticsBody.bannerTitle).toContain('이미 회수·폐기된 구 송장')

    // 3) Case C: Normal order safety guard on first scan -> 409 + canForceSoldoutRecall
    const resC1 = await recallPost(
      new NextRequest('http://localhost/api/shipping/scan/recall', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '601000000003' }),
      }),
    )
    expect(resC1.status).toBe(409)
    const bodyC1 = await resC1.json()
    expect(bodyC1).toMatchObject({
      outcome: 'normal_order_rejected',
      canForceSoldoutRecall: true,
      confirmPrompt: '일반 정상 주문입니다 — 품절 미발송 회수 처리할까요?',
    })

    // Confirming with forceSoldoutRecall: true transitions Case C to Case B cleanly!
    const resC2 = await recallPost(
      new NextRequest('http://localhost/api/shipping/scan/recall', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '601000000003', forceSoldoutRecall: true }),
      }),
    )
    expect(resC2.status).toBe(200)
    const bodyC2 = await resC2.json()
    expect(bodyC2.outcome).toBe('recalled_soldout_unshipped')
    expect(bodyC2.reprintQueueIds).toHaveLength(1)
  })

  it('registers Sabangnet unshipped waybills, blocks logistics scan, and enters reprint queue on office recall', async () => {
    const regRes = await unshippedPost(
      new NextRequest('http://localhost/api/bot/shipping/unshipped-waybills', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${BOT_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          items: [
            {
              trackingNumber: '602399990001',
              marketplace: 'ownerclan',
              marketplaceOrderId: 'OC-UNSHIP-1',
              sku: 'SKU-NOZZLE',
              productName: '리켄 수전 노즐',
              quantity: 5,
              alreadyRecalled: false,
            },
            {
              trackingNumber: '602399990002',
              marketplace: 'ownerclan',
              marketplaceOrderId: 'OC-UNSHIP-2',
              sku: 'SKU-NOZZLE',
              productName: '리켄 수전 노즐',
              quantity: 3,
              alreadyRecalled: true,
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
      enqueuedForReprint: 1, // OC-UNSHIP-2 immediately enqueued
    })

    // Logistics scan on pending unshipped waybill MUST block with "오류입니다"
    const logRes = await scanPost(
      new NextRequest('http://localhost/api/shipping/scan', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '602399990001' }),
      }),
    )
    expect(logRes.status).toBe(409)
    const logBody = await logRes.json()
    expect(logBody).toMatchObject({
      blocked: true,
      errorCode: 'UNSHIPPED_HOLD_BLOCKED',
      ttsText: '오류입니다',
    })

    // Pending recall list includes OC-UNSHIP-1
    const recallList = await (await recallGet()).json()
    expect(recallList.pendingCount).toBe(1)
    expect(recallList.pending[0].recallCategory).toBe('soldout_unshipped')

    // Office rescans OC-UNSHIP-1 -> transitions to discarded_unshipped_waybill + awaiting_inbound_reprint
    const offRes = await recallPost(
      new NextRequest('http://localhost/api/shipping/scan/recall', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '602399990001' }),
      }),
    )
    expect(offRes.status).toBe(200)
    const offBody = await offRes.json()
    expect(offBody.outcome).toBe('recalled_soldout_unshipped')
    expect(offBody.reprintQueueIds).toHaveLength(1)

    // GET /api/bot/shipping/unshipped-waybills lists both as recalled_and_discarded
    const listRes = await unshippedGet(
      new NextRequest('http://localhost/api/bot/shipping/unshipped-waybills', {
        headers: { authorization: `Bearer ${BOT_TOKEN}` },
      }),
    )
    const listBody = await listRes.json()
    expect(listBody.ok).toBe(true)
    expect(listBody.recalledCount).toBe(2)
  })

  it('allocates FIFO reprint queue with inventory=0 against DaouOffice + trade-tab schedules without double-counting, excludes cancelled orders, and generates zero-stock CJ reprint Excel on 발주서 sheet', async () => {
    // Inventory current stock is explicitly 0!
    await pg.query(
      `INSERT INTO inventory (user_id, sku, product_name, available_stock, total_stock)
       VALUES ($1, 'SKU-NOZZLE', '리켄 수전 노즐', 0, 0),
              ($1, 'SKU-NO-ETA', '입고미정 상품', 0, 0)`,
      [WORKSPACE_USER_ID],
    )

    // 1. Register DaouOffice inbound list for 2026-12-31: SKU-NOZZLE = 30
    const schedRes = await inboundSchedulesPost(
      new NextRequest('http://localhost/api/bot/shipping/inbound-schedules', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${BOT_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          scheduleKey: '20261231-weihai-internal',
          title: '2026-12-31 위해 입고리스트',
          expectedDate: '2026-12-31',
          source: 'daouoffice',
          status: 'scheduled',
          items: [
            { sku: 'SKU-NOZZLE', productName: '리켄 수전 노즐', expectedQty: 30, boxCount: 3 },
          ],
        }),
      }),
    )
    expect(schedRes.status).toBe(200)
    expect((await schedRes.json()).totalQty).toBe(30)

    // 2. Also insert a Trade Tab inbound board post for SAME date (2026-12-31, qty 30 — MUST NOT double-count!)
    //    AND a future Trade Tab inbound board post for 2027-01-08 (qty 50)
    await pg.query(
      `INSERT INTO purchasing_inbound_posts (user_id, shipment_id, actor_id, title, expected_date, quantity, detail)
       VALUES
         ($1, gen_random_uuid(), $2, '12/31 무역탭 중복항차', '2026-12-31', 30,
          '{"items":[{"id":"i1","sku":"SKU-NOZZLE","productName":"리켄 수전 노즐"}],"boxItems":[{"shipmentItemId":"i1","quantity":30}]}'::jsonb),
         ($1, gen_random_uuid(), $2, '1/8 무역탭 차기항차', '2027-01-08', 50,
          '{"items":[{"id":"i2","sku":"SKU-NOZZLE","productName":"리켄 수전 노즐"}],"boxItems":[{"shipmentItemId":"i2","quantity":50}]}'::jsonb)`,
      [WORKSPACE_USER_ID, STAFF_USER_ID],
    )

    // 3. Seed 5 orders (all recalled/enqueued into reprint queue in chronological ordered_at FIFO order)
    const ord1 = '00000000-0000-4000-8000-000000000201' // qty 15 -> FIFO #1 (fits in 30)
    const ord2 = '00000000-0000-4000-8000-000000000202' // qty 15 -> FIFO #2 (fits in 30, remaining 0)
    const ord3 = '00000000-0000-4000-8000-000000000203' // qty 10 -> CANCELLED while waiting!
    const ord4 = '00000000-0000-4000-8000-000000000204' // qty 10 -> FIFO #3 (overflow -> 2027-01-08)
    const ord5 = '00000000-0000-4000-8000-000000000205' // SKU-NO-ETA -> unscheduled

    await seedOrder({ id: ord1, internalNo: '20000001', marketplaceId: 'naver', marketplaceOrderId: 'FIFO-1', status: 'confirmed', sku: 'SKU-NOZZLE', productName: '리켄 수전 노즐', quantity: 15, orderedAt: '2026-12-28T01:00:00Z' })
    await seedOrder({ id: ord2, internalNo: '20000002', marketplaceId: 'coupang', marketplaceOrderId: 'FIFO-2', status: 'confirmed', sku: 'SKU-NOZZLE', productName: '리켄 수전 노즐', quantity: 15, orderedAt: '2026-12-28T02:00:00Z' })
    await seedOrder({ id: ord3, internalNo: '20000003', marketplaceId: 'naver', marketplaceOrderId: 'FIFO-CANCELLED', status: 'cancelled', sku: 'SKU-NOZZLE', productName: '리켄 수전 노즐', quantity: 10, orderedAt: '2026-12-28T01:30:00Z' })
    await seedOrder({ id: ord4, internalNo: '20000004', marketplaceId: 'ssgmall', marketplaceOrderId: 'FIFO-OVERFLOW', status: 'confirmed', sku: 'SKU-NOZZLE', productName: '리켄 수전 노즐', quantity: 10, orderedAt: '2026-12-28T03:00:00Z' })
    await seedOrder({ id: ord5, internalNo: '20000005', marketplaceId: 'ably', marketplaceOrderId: 'FIFO-NO-ETA', status: 'confirmed', sku: 'SKU-NO-ETA', productName: '입고미정 상품', quantity: 2, orderedAt: '2026-12-28T04:00:00Z' })

    // Insert all 5 into unshipped_reprint_queue
    await pg.query(
      `INSERT INTO unshipped_reprint_queue (user_id, order_id, marketplace_id, marketplace_order_id, discarded_tracking_number, normalized_discarded_tracking_number, ordered_at, items)
       VALUES
         ($1, $2, 'naver', 'FIFO-1', '609000000001', '609000000001', '2026-12-28T01:00:00Z', '[{"sku":"SKU-NOZZLE","productName":"리켄 수전 노즐","quantity":15}]'::jsonb),
         ($1, $3, 'coupang', 'FIFO-2', '609000000002', '609000000002', '2026-12-28T02:00:00Z', '[{"sku":"SKU-NOZZLE","productName":"리켄 수전 노즐","quantity":15}]'::jsonb),
         ($1, $4, 'naver', 'FIFO-CANCELLED', '609000000003', '609000000003', '2026-12-28T01:30:00Z', '[{"sku":"SKU-NOZZLE","productName":"리켄 수전 노즐","quantity":10}]'::jsonb),
         ($1, $5, 'ssgmall', 'FIFO-OVERFLOW', '609000000004', '609000000004', '2026-12-28T03:00:00Z', '[{"sku":"SKU-NOZZLE","productName":"리켄 수전 노즐","quantity":10}]'::jsonb),
         ($1, $6, 'ably', 'FIFO-NO-ETA', '609000000005', '609000000005', '2026-12-28T04:00:00Z', '[{"sku":"SKU-NO-ETA","productName":"입고미정 상품","quantity":2}]'::jsonb)`,
      [WORKSPACE_USER_ID, ord1, ord2, ord3, ord4, ord5],
    )

    // 4. Query GET /api/bot/shipping/reprint-queue?date=2026-12-31
    const qRes = await reprintQueueGet(
      new NextRequest('http://localhost/api/bot/shipping/reprint-queue?date=2026-12-31', {
        headers: { authorization: `Bearer ${BOT_TOKEN}` },
      }),
    )
    expect(qRes.status).toBe(200)
    const qBody = await qRes.json()
    expect(qBody.ok).toBe(true)

    // Anti-double-counting check: total today SKU-NOZZLE supply is 30 (NOT 60!)
    expect(qBody.todaySupplyBySku).toHaveLength(1)
    expect(qBody.todaySupplyBySku[0]).toMatchObject({
      sku: 'SKU-NOZZLE',
      expectedQty: 30,
      allocatedQty: 30,
      remainingQty: 0,
      sourceLabel: '다우오피스 입고리스트',
    })

    // FIFO allocation results:
    expect(qBody.todayMatched.map((r: { marketplaceOrderId: string }) => r.marketplaceOrderId)).toEqual([
      'FIFO-1',
      'FIFO-2',
    ])
    expect(qBody.cancelledExcluded.map((r: { marketplaceOrderId: string }) => r.marketplaceOrderId)).toEqual([
      'FIFO-CANCELLED',
    ])
    expect(qBody.futureOrOverflow.map((r: { marketplaceOrderId: string }) => r.marketplaceOrderId)).toEqual([
      'FIFO-OVERFLOW',
    ])
    expect(qBody.futureOrOverflow[0].nextExpectedDate).toBe('2027-01-08')
    expect(qBody.unscheduled.map((r: { marketplaceOrderId: string }) => r.marketplaceOrderId)).toEqual([
      'FIFO-NO-ETA',
    ])

    // 5. Download CJ Reprint Excel with inventory = 0 -> BOTH FIFO-1 & FIFO-2 MUST land on 발주서 sheet and 0 on 품절 sheet!
    const todayQueueIds = qBody.todayMatched.map((r: { id: string }) => r.id)
    const exportRes = await cjReprintExportPost(
      new NextRequest('http://localhost/api/shipping/reprint-queue/cj-export', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ queueIds: todayQueueIds }),
      }),
    )
    expect(exportRes.status).toBe(200)
    expect(exportRes.headers.get('X-Reprint-Included-Orders')).toBe('2')

    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(Buffer.from(await exportRes.arrayBuffer()) as unknown as ExcelJS.Buffer)
    const mainSheet = wb.getWorksheet('발주서')
    const soldoutSheet = wb.getWorksheet('품절')
    expect(mainSheet).toBeTruthy()
    expect(mainSheet!.rowCount).toBe(3) // 1 header + 2 reprint orders
    expect(soldoutSheet!.rowCount).toBe(1) // header only — 0 soldout rows!

    // Also verify POST /api/shipping/cj/review with mode: 'inbound_reprint' works with inventory = 0
    const reviewReprintRes = await cjReviewPost(
      new NextRequest('http://localhost/api/shipping/cj/review', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orderIds: [ord1, ord2], mode: 'inbound_reprint' }),
      }),
    )
    expect(reviewReprintRes.status).toBe(200)

    // 6. Mark ready_for_reprint & auto-complete when new tracking number is uploaded!
    const readyRes = await reprintActionPost(
      new NextRequest('http://localhost/api/shipping/reprint-queue/action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'mark_ready_for_reprint', queueIds: todayQueueIds }),
      }),
    )
    expect(readyRes.status).toBe(200)
    expect((await readyRes.json()).updatedQueueCount).toBe(2)

    const completedCount = await markReprintQueueCompletedForTracking(WORKSPACE_USER_ID, [
      { orderId: ord1, trackingNumber: '609988887777' },
    ])
    expect(completedCount).toBe(1)

    const afterCompleteRes = await reprintQueueGet(
      new NextRequest('http://localhost/api/bot/shipping/reprint-queue?date=2026-12-31', {
        headers: { authorization: `Bearer ${BOT_TOKEN}` },
      }),
    )
    const afterCompleteBody = await afterCompleteRes.json()
    expect(afterCompleteBody.reprinted).toHaveLength(1)
    expect(afterCompleteBody.reprinted[0].newTrackingNumber).toBe('609988887777')
  })

  it('passes all 3 new /api/bot/shipping/* endpoints through proxy without 307 and enforces 401 JSON when unauthenticated', async () => {
    const paths = [
      '/api/bot/shipping/inbound-schedules',
      '/api/bot/shipping/unshipped-waybills',
      '/api/bot/shipping/reprint-queue',
    ]
    for (const p of paths) {
      const pRes = await proxy(new NextRequest(`http://localhost${p}`, { method: 'GET' }))
      expect(pRes.status).not.toBe(307)
      expect(pRes.headers.get('location')).toBeNull()
    }

    const badHeaders = { authorization: 'Bearer invalid-token' }
    expect(
      (
        await inboundSchedulesGet(
          new NextRequest('http://localhost/api/bot/shipping/inbound-schedules', {
            headers: badHeaders,
          }),
        )
      ).status,
    ).toBe(401)
    expect(
      (
        await unshippedGet(
          new NextRequest('http://localhost/api/bot/shipping/unshipped-waybills', {
            headers: badHeaders,
          }),
        )
      ).status,
    ).toBe(401)
    expect(
      (
        await reprintQueueGet(
          new NextRequest('http://localhost/api/bot/shipping/reprint-queue', {
            headers: badHeaders,
          }),
        )
      ).status,
    ).toBe(401)
  })
})
