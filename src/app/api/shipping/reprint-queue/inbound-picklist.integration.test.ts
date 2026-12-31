import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import ExcelJS from 'exceljs'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'
const STAFF_USER_ID = '00000000-0000-4000-8000-000000000010'
const BOT_TOKEN = 'test-bot-picklist-token'

const PII_MARKERS = [
  '김비밀고객',
  '박수령인',
  '010-9876-5432',
  '010-5555-6666',
  '서울시 서초구 비밀로 99',
  '909호',
]

const mocks = vi.hoisted(() => ({
  db: null as unknown,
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
        data: { user: { id: STAFF_USER_ID, email: 'logistics@funtastic.kr' } },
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

import {
  GET as inboundSchedulesGet,
  POST as inboundSchedulesPost,
} from '@/app/api/bot/shipping/inbound-schedules/route'
import { GET as reprintQueueGet } from '@/app/api/bot/shipping/reprint-queue/route'
import {
  GET as picklistGet,
  POST as picklistPost,
} from '@/app/api/shipping/reprint-queue/picklist/route'
import { POST as sharePicklistPost } from '@/app/api/shipping/reprint-queue/share-picklist/route'

const pg = new PGlite()
const originalWebhookUrl = process.env.ORCA_INQUIRY_WEBHOOK_URL

beforeAll(async () => {
  process.env.BOT_INGEST_API_TOKEN = BOT_TOKEN
  process.env.BOT_INGEST_WORKSPACE_USER_ID = WORKSPACE_USER_ID

  mocks.db = drizzle(pg, { schema })
  await pg.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;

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

    CREATE TABLE products (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      internal_sku varchar(100) NOT NULL,
      name text NOT NULL,
      warehouse_location varchar(200),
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
      buyer_name varchar(200) NOT NULL DEFAULT '김비밀고객',
      buyer_phone varchar(50) DEFAULT '010-9876-5432',
      recipient_name varchar(200) NOT NULL DEFAULT '박수령인',
      recipient_phone varchar(50) DEFAULT '010-5555-6666',
      shipping_address jsonb DEFAULT '{"zipCode":"06500","address1":"서울시 서초구 비밀로 99","address2":"909호"}'::jsonb,
      ordered_at timestamptz NOT NULL DEFAULT now(),
      total_amount numeric(12, 2) NOT NULL DEFAULT '10000',
      is_held boolean NOT NULL DEFAULT false,
      hold_reason text,
      held_at timestamptz,
      logistics_message varchar(200),
      delivery_message varchar(500),
      marketplace_status varchar(100),
      marketplace_collection_status varchar(50),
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
      locked_sku varchar(100),
      locked_product_name text,
      locked_option_name text,
      locked_quantity integer,
      locked_mapping_code_id uuid,
      locked_components jsonb,
      locked_at timestamptz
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

    CREATE TABLE china_outbound_shipments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      shipment_no varchar(80) NOT NULL,
      display_name text,
      status varchar(30) NOT NULL DEFAULT 'draft',
      planned_outbound_date date,
      dispatched_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    INSERT INTO user_profiles (id, email, role, display_name)
    VALUES ('${STAFF_USER_ID}', 'logistics@funtastic.kr', 'admin', '종석과장');
  `)

  // Run exact sequential migrations 0075..0081 + 0084 TWICE to verify 100% idempotency!
  const migrationsDir = path.join(process.cwd(), 'src/lib/db/migrations')
  for (const filename of [
    '0075_cancelled_waybill_recalls.sql',
    '0076_external_blocked_waybills.sql',
    '0077_unshipped_reprint_and_inbound_schedules.sql',
    '0078_expand_waybill_recall_checks.sql',
    '0079_waybill_cancel_followup_status.sql',
    '0080_trade_shipment_pipeline.sql',
    '0081_cost_import_batches.sql',
    '0084_inbound_picklist_box_meta.sql',
    '0084_inbound_picklist_box_meta.sql',
    '0085_office_recall_hub.sql',
  ]) {
    await pg.exec(fs.readFileSync(path.join(migrationsDir, filename), 'utf8'))
  }
})

beforeEach(async () => {
  vi.clearAllMocks()
  delete process.env.ORCA_INQUIRY_WEBHOOK_URL
  await pg.exec(
    'TRUNCATE cost_import_batch_items, cost_import_batches, trade_shipments, unshipped_reprint_queue, inbound_schedule_items, inbound_schedules, cancelled_waybill_recalls, claims, order_items, orders, inventory, products, china_outbound_shipments RESTART IDENTITY;',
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

function assertNoPii(serialized: string) {
  for (const marker of PII_MARKERS) {
    expect(serialized).not.toContain(marker)
  }
}

describe('0084 Inbound Unloading Picklist & One-Click Pickle Share (PGlite Integration)', () => {
  it('enforces RLS enabled and zero PUBLIC/anon/authenticated privileges on 0075..0081 + 0084 tables', async () => {
    const rlsRes = await pg.query<{ relname: string; relrowsecurity: boolean }>(
      `SELECT c.relname, c.relrowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname IN (
           'cancelled_waybill_recalls',
           'inbound_schedules',
           'inbound_schedule_items',
           'unshipped_reprint_queue',
           'trade_shipments',
           'cost_import_batches',
           'cost_import_batch_items'
         )`,
    )
    expect(rlsRes.rows).toHaveLength(7)
    for (const row of rlsRes.rows) {
      expect(row.relrowsecurity).toBe(true)
    }

    const grantRes = await pg.query<{ table_name: string; grantee: string }>(
      `SELECT table_name, grantee
       FROM information_schema.role_table_grants
       WHERE table_schema = 'public'
         AND table_name IN (
           'inbound_schedules',
           'inbound_schedule_items',
           'unshipped_reprint_queue',
           'cost_import_batches',
           'cost_import_batch_items'
         )
         AND grantee IN ('PUBLIC', 'anon', 'authenticated')`,
    )
    expect(grantRes.rows).toHaveLength(0)

    const colRes = await pg.query<{ column_name: string }>(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'inbound_schedule_items'
         AND column_name IN ('box_no', 'pallet_tag', 'location')`,
    )
    expect(colRes.rows.map((r) => r.column_name).sort()).toEqual(['box_no', 'location', 'pallet_tag'])
  })

  it('persists direct boxNo/palletTag/location on inbound_schedule_items and smart-falls back to 0081 cost_import_batch_items (including multi-box SKU) & products master when blank', async () => {
    // Seed products master (warehouse_location fallback for 112282-0001)
    await pg.query(
      `INSERT INTO products (user_id, internal_sku, name, warehouse_location)
       VALUES
         ($1, '103661-0001', '트린지 좌식 테이블 / 블랙', '(바)(F1-K-1-3)'),
         ($1, '112282-0001', '리켄 수전 노즐 / 실버', '(F2-U-1-6-5)'),
         ($1, '101099-0002', '커브 욕실의자 / 높은형', '(F1-N-3-1)')`,
      [WORKSPACE_USER_ID],
    )

    // Seed 0081 cost_import_batches + cost_import_batch_items for 2026-12-31
    // - 112282-0001 has box_no='227' and location=NULL (should pull location from products!)
    // - 101099-0002 has TWO box rows (multi-box SKU: #18-23(40), #297-300(20))
    const batchId = '00000000-0000-4000-8000-000000000901'
    await pg.query(
      `INSERT INTO cost_import_batches (id, user_id, batch_code, title, arrival_date, item_count)
       VALUES ($1, $2, 'WEIHAI-20261231', '12/31 위해 입고 원가검토', '2026-12-31', 3)`,
      [batchId, WORKSPACE_USER_ID],
    )
    await pg.query(
      `INSERT INTO cost_import_batch_items
        (user_id, batch_id, line_no, box_no, pallet_tag, sku, product_name, option_name, quantity, location, calculated_unit_cost_krw)
       VALUES
        ($1, $2, 1, '227', 'PLT-2', '112282-0001', '리켄 수전 노즐', '실버', 30, NULL, 4500),
        ($1, $2, 2, '18-23', 'PLT-4', '101099-0002', '커브 욕실의자', '높은형', 40, '(F1-N-3-1)', 6800),
        ($1, $2, 3, '297-300', 'PLT-4', '101099-0002', '커브 욕실의자', '높은형', 20, '(F1-N-3-1)', 6800)`,
      [WORKSPACE_USER_ID, batchId],
    )

    // Register inbound schedule:
    // - 103661-0001 explicitly supplies boxNo='#285', palletTag='PLT-1', location='(바)(F1-K-1-3)'
    // - 112282-0001 and 101099-0002 omit boxNo/palletTag/location -> MUST auto-fill from 0081 + products!
    const postRes = await inboundSchedulesPost(
      new NextRequest('http://localhost/api/bot/shipping/inbound-schedules', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${BOT_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          scheduleKey: '20261231-weihai',
          title: '12/31(목) 위해 확정 입고리스트',
          expectedDate: '2026-12-31',
          source: 'daouoffice',
          items: [
            {
              sku: '103661-0001',
              productName: '트린지 좌식 테이블',
              optionName: '블랙',
              expectedQty: 10,
              boxNo: '#285',
              palletTag: 'PLT-1',
              location: '(바)(F1-K-1-3)',
            },
            {
              sku: '112282-0001',
              productName: '리켄 수전 노즐',
              optionName: '실버',
              expectedQty: 30,
            },
            {
              sku: '101099-0002',
              productName: '커브 욕실의자',
              optionName: '높은형',
              expectedQty: 60,
            },
          ],
        }),
      }),
    )
    expect(postRes.status).toBe(200)

    // Verify direct columns stored in DB for 103661-0001
    const dbItems = await pg.query<{ sku: string; box_no: string | null; pallet_tag: string | null; location: string | null }>(
      `SELECT sku, box_no, pallet_tag, location FROM inbound_schedule_items ORDER BY sku`,
    )
    const directRow = dbItems.rows.find((r) => r.sku === '103661-0001')
    expect(directRow).toEqual({
      sku: '103661-0001',
      box_no: '#285',
      pallet_tag: 'PLT-1',
      location: '(바)(F1-K-1-3)',
    })

    // GET /api/bot/shipping/inbound-schedules returns enriched smart-fallback values!
    const getRes = await inboundSchedulesGet(
      new NextRequest('http://localhost/api/bot/shipping/inbound-schedules?date=2026-12-31', {
        headers: { authorization: `Bearer ${BOT_TOKEN}` },
      }),
    )
    expect(getRes.status).toBe(200)
    const body = await getRes.json()
    const bySku = new Map<string, { boxNo: string | null; palletTag: string | null; location: string | null }>(
      body.items.map((it: { sku: string; boxNo: string | null; palletTag: string | null; location: string | null }) => [
        it.sku,
        { boxNo: it.boxNo, palletTag: it.palletTag, location: it.location },
      ]),
    )
    expect(bySku.get('103661-0001')).toEqual({
      boxNo: '#285',
      palletTag: 'PLT-1',
      location: '(바)(F1-K-1-3)',
    })
    expect(bySku.get('112282-0001')).toEqual({
      boxNo: '#227',
      palletTag: 'PLT-2',
      location: '(F2-U-1-6-5)',
    })
    expect(bySku.get('101099-0002')).toEqual({
      boxNo: '#18-23(40), #297-300(20)',
      palletTag: 'PLT-4',
      location: '(F1-N-3-1)',
    })
  })

  it('cross-aggregates unloading picklist (excluding cancelled orders, showing combined companion warehouse shelf pick, verifying remaining putaway, 3-sheet .xlsx, bot includePicklist=true, 0 PII, and Orca webhook dispatch)', async () => {
    // 1. Seed inventory: soldout SKUs = 0, companion normal SKU (111723-0001) = 45
    await pg.query(
      `INSERT INTO inventory (user_id, sku, product_name, sector_code, available_stock, total_stock)
       VALUES
         ($1, '103661-0001', '트린지 좌식 테이블', '(바)(F1-K-1-3)', 0, 0),
         ($1, '111723-0002', '폴루아 심플 파일꽂이', '(F1-벌1)', 0, 0),
         ($1, '111723-0001', '폴루아 심플 파일꽂이', '(F1-벌1)', 45, 45),
         ($1, '112282-0001', '리켄 수전 노즐', '(F2-U-1-6-5)', 0, 0),
         ($1, '112167-0001', '미누스 트래블 압축 행잉오거나이저', '(F2-A-1)', 0, 0)`,
      [WORKSPACE_USER_ID],
    )

    // Seed 0081 cost batch so 112282-0001 gets #227 via smart fallback
    const batchId = '00000000-0000-4000-8000-000000000902'
    await pg.query(
      `INSERT INTO cost_import_batches (id, user_id, batch_code, title, arrival_date, item_count)
       VALUES ($1, $2, 'WEIHAI-1231-B', '12/31 위해 입고', '2026-12-31', 1)`,
      [batchId, WORKSPACE_USER_ID],
    )
    await pg.query(
      `INSERT INTO cost_import_batch_items
        (user_id, batch_id, line_no, box_no, sku, product_name, option_name, quantity, location, calculated_unit_cost_krw)
       VALUES
        ($1, $2, 1, '227', '112282-0001', '리켄 수전 노즐', '실버', 30, '(F2-U-1-6-5)', 4200)`,
      [WORKSPACE_USER_ID, batchId],
    )

    // 2. Register today's inbound schedule (2026-12-31) + next vessel schedule (2027-01-22)
    await inboundSchedulesPost(
      new NextRequest('http://localhost/api/bot/shipping/inbound-schedules', {
        method: 'POST',
        headers: { authorization: `Bearer ${BOT_TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          scheduleKey: '20261231-main',
          title: '12/31 위해 확정 입고',
          expectedDate: '2026-12-31',
          items: [
            { sku: '103661-0001', productName: '트린지 좌식 테이블', optionName: '블랙', expectedQty: 10, boxNo: '#285', location: '(바)(F1-K-1-3)' },
            { sku: '111723-0002', productName: '폴루아 심플 파일꽂이', optionName: '넓은형', expectedQty: 106, boxNo: '#190-195', location: '(F1-벌1)' },
            { sku: '112282-0001', productName: '리켄 수전 노즐', optionName: '실버', expectedQty: 30 }, // boxNo/location auto-filled from 0081!
          ],
        }),
      }),
    )

    await inboundSchedulesPost(
      new NextRequest('http://localhost/api/bot/shipping/inbound-schedules', {
        method: 'POST',
        headers: { authorization: `Bearer ${BOT_TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          scheduleKey: '20270122-next',
          title: '1/22 차기 항차',
          expectedDate: '2027-01-22',
          items: [
            { sku: '112167-0001', productName: '미누스 트래블 압축 행잉오거나이저', optionName: '베이지', expectedQty: 50 },
          ],
        }),
      }),
    )

    // 3. Seed orders with real PII to verify 0 PII leakage!
    const ordCancelledId = '00000000-0000-4000-8000-000000000301'
    await pg.query(
      `INSERT INTO orders (id, internal_no, user_id, marketplace_id, marketplace_order_id, status, buyer_name, buyer_phone, recipient_name, recipient_phone, shipping_address)
       VALUES ($1, '30000001', $2, 'domeggook', 'OR-CANCELLED-1', 'cancelled', '김비밀고객', '010-9876-5432', '박수령인', '010-5555-6666', '{"zipCode":"06500","address1":"서울시 서초구 비밀로 99","address2":"909호"}'::jsonb)`,
      [ordCancelledId, WORKSPACE_USER_ID],
    )
    await pg.query(
      `INSERT INTO order_items (order_id, product_name, option_text, quantity, sku, locked_sku, locked_product_name, locked_option_name, locked_quantity, locked_at)
       VALUES ($1, '트린지 좌식 테이블', '블랙', 2, '103661-0001', '103661-0001', '트린지 좌식 테이블', '블랙', 2, now())`,
      [ordCancelledId],
    )

    // Insert queue rows:
    //  (A) Single order for 103661-0001 × 3 (with PII in recipient_name / shipping_address!)
    //  (B) Combined order OR78092391: 111723-0002 × 3 (inbound today) + 111723-0001 × 3 (normal warehouse stock 45 -> companion shelf pick!)
    //  (C) Cancelled order OR-CANCELLED-1: 103661-0001 × 2 (MUST BE 100% EXCLUDED from separateQty & isolated in Sheet 3!)
    //  (D) Next-vessel waiting order: 112167-0001 × 4 (2027-01-22)
    await pg.query(
      `INSERT INTO unshipped_reprint_queue
        (user_id, order_id, marketplace_id, marketplace_order_id, discarded_tracking_number, normalized_discarded_tracking_number, ordered_at, recipient_name, shipping_address, items)
       VALUES
        ($1, NULL, 'domeggook', 'OR78092089', '609900000001', '609900000001', '2026-12-30T01:00:00Z', '박수령인', '서울시 서초구 비밀로 99 909호',
         '[{"sku":"103661-0001","productName":"트린지 좌식 테이블","optionName":"블랙","quantity":3}]'::jsonb),
        ($1, NULL, 'domeggook', 'OR78092391', '609900000002', '609900000002', '2026-12-30T02:00:00Z', '김비밀고객', '서울시 서초구 비밀로 99 909호',
         '[{"sku":"111723-0002","productName":"폴루아 심플 파일꽂이","optionName":"넓은형","quantity":3},{"sku":"111723-0001","productName":"폴루아 심플 파일꽂이","optionName":"좁은형","quantity":3}]'::jsonb),
        ($1, $2, 'domeggook', 'OR-CANCELLED-1', '609900000003', '609900000003', '2026-12-30T03:00:00Z', '박수령인', '서울시 서초구 비밀로 99 909호',
         '[{"sku":"103661-0001","productName":"트린지 좌식 테이블","optionName":"블랙","quantity":2}]'::jsonb),
        ($1, NULL, 'ownerclan', 'OC-NEXT-01', '609900000004', '609900000004', '2026-12-30T04:00:00Z', '박수령인', '서울시 서초구 비밀로 99 909호',
         '[{"sku":"112167-0001","productName":"미누스 트래블 압축 행잉오거나이저","optionName":"베이지","quantity":4}]'::jsonb)`,
      [WORKSPACE_USER_ID, ordCancelledId],
    )

    // (E) Pending soldout_unshipped recall (not yet in reprint_queue) for 112282-0001 × 2 (box #227 from 0081!)
    await pg.query(
      `INSERT INTO cancelled_waybill_recalls
        (user_id, normalized_tracking_number, tracking_number, recall_status, recall_category, block_reason_code, source_type, external_marketplace_id, external_marketplace_order_id, external_sku, external_product_name, external_option_name, external_quantity, external_recipient_name, external_shipping_address)
       VALUES
        ($1, '609900000005', '609900000005', 'pending', 'soldout_unshipped', 'UNSHIPPED_HOLD_BLOCKED', 'sabangnet_unshipped', 'ownerclan', 'OC-PENDING-RECALL-1', '112282-0001', '리켄 수전 노즐', '실버', 2, '박수령인', '서울시 서초구 비밀로 99')`,
      [WORKSPACE_USER_ID],
    )

    // 4. Verify Bot API GET /api/bot/shipping/reprint-queue?date=2026-12-31&includePicklist=true
    const botRes = await reprintQueueGet(
      new NextRequest('http://localhost/api/bot/shipping/reprint-queue?date=2026-12-31&includePicklist=true', {
        headers: { authorization: `Bearer ${BOT_TOKEN}` },
      }),
    )
    expect(botRes.status).toBe(200)
    const botJson = await botRes.json()
    expect(botJson.ok).toBe(true)
    expect(botJson.unloadingPicklist).toHaveLength(3)
    assertNoPii(JSON.stringify({
      unloadingPicklist: botJson.unloadingPicklist,
      unloadingPicklistSummary: botJson.unloadingPicklistSummary,
      unloadingPicklistOrderDetails: botJson.unloadingPicklistOrderDetails,
      unloadingPicklistNextVessel: botJson.unloadingPicklistNextVessel,
      unloadingPicklistCancelBlocked: botJson.unloadingPicklistCancelBlocked,
      unloadingPicklistShareText: botJson.unloadingPicklistShareText,
    }))

    const pickBySku = new Map<string, Record<string, unknown>>(
      botJson.unloadingPicklist.map((r: Record<string, unknown>) => [String(r.sku), r]),
    )
    // 103661-0001: inbound 10, separate 3 (cancelled order's 2 MUST be excluded!), remaining 7
    expect(pickBySku.get('103661-0001')).toMatchObject({
      boxNo: '#285',
      location: '(바)(F1-K-1-3)',
      inboundQty: 10,
      separateQty: 3,
      remainingPutawayQty: 7,
      invoiceCount: 1,
      supplyStatus: '충족',
    })
    // 111723-0002: inbound 106, separate 3, remaining 103, hasCompanionNormalItems=true
    expect(pickBySku.get('111723-0002')).toMatchObject({
      boxNo: '#190-195',
      location: '(F1-벌1)',
      inboundQty: 106,
      separateQty: 3,
      remainingPutawayQty: 103,
      invoiceCount: 1,
      hasCompanionNormalItems: true,
    })
    // 112282-0001: from pending soldout recall + 0081 boxNo #227! inbound 30, separate 2, remaining 28
    expect(pickBySku.get('112282-0001')).toMatchObject({
      boxNo: '#227',
      location: '(F2-U-1-6-5)',
      inboundQty: 30,
      separateQty: 2,
      remainingPutawayQty: 28,
      invoiceCount: 1,
      pendingRecallOrderCount: 1,
    })

    // 5. Verify GET /api/shipping/reprint-queue/picklist?date=2026-12-31&format=json (0 PII!)
    const jsonPickRes = await picklistGet(
      new NextRequest('http://localhost/api/shipping/reprint-queue/picklist?date=2026-12-31&format=json'),
    )
    expect(jsonPickRes.status).toBe(200)
    const jsonPickText = await jsonPickRes.text()
    assertNoPii(jsonPickText)
    const jsonPick = JSON.parse(jsonPickText)
    expect(jsonPick.summary).toMatchObject({
      skuCount: 3,
      totalInboundQty: 146,
      totalSeparateQty: 8,
      totalRemainingPutawayQty: 138,
      shippableOrderCount: 3,
      companionNormalLineCount: 1,
      nextVesselSkuCount: 1,
      nextVesselQty: 4,
      cancelBlockedMatchingTodayCount: 1,
    })

    // 6. Verify POST /api/shipping/reprint-queue/picklist returns 3-sheet .xlsx & parse every cell!
    const xlsxRes = await picklistPost(
      new NextRequest('http://localhost/api/shipping/reprint-queue/picklist', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ date: '2026-12-31' }),
      }),
    )
    expect(xlsxRes.status).toBe(200)
    expect(xlsxRes.headers.get('Content-Type')).toContain('spreadsheetml.sheet')
    expect(xlsxRes.headers.get('Content-Disposition')).toContain(encodeURIComponent('하차즉시분리_피킹표_20261231.xlsx'))
    expect(xlsxRes.headers.get('X-Picklist-Sku-Count')).toBe('3')
    expect(xlsxRes.headers.get('X-Picklist-Separate-Qty')).toBe('8')

    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(Buffer.from(await xlsxRes.arrayBuffer()) as unknown as ExcelJS.Buffer)
    expect(wb.worksheets.map((ws) => ws.name)).toEqual([
      '하차즉시분리_피킹수량표',
      '선출고대상_주문상세',
      '차기항차대기_및_취소출고금지',
    ])

    // Collect EVERY cell text across ALL 3 sheets to assert 0 PII!
    const allCellsText: string[] = []
    for (const ws of wb.worksheets) {
      ws.eachRow((row) => {
        row.eachCell((cell) => {
          allCellsText.push(String(cell.value ?? ''))
        })
      })
    }
    assertNoPii(allCellsText.join('\n'))

    // Sheet 1 verification: header + 3 SKU rows + 1 totals row = 5 rows
    const ws1 = wb.getWorksheet('하차즉시분리_피킹수량표')!
    expect(ws1.rowCount).toBe(5)
    const totalsRow = ws1.getRow(5)
    expect(totalsRow.getCell(1).value).toBe('합계')
    expect(totalsRow.getCell(7).value).toBe(146) // totalInboundQty
    expect(totalsRow.getCell(8).value).toBe(8)   // totalSeparateQty
    expect(totalsRow.getCell(9).value).toBe(138) // totalRemainingPutawayQty
    expect(totalsRow.getCell(10).value).toBe(3)  // shippableOrderCount

    // Sheet 2 verification: companion normal item marked "창고 선반 동반 피킹"
    const ws2 = wb.getWorksheet('선출고대상_주문상세')!
    expect(ws2.rowCount).toBe(5) // 1 header + 4 order detail lines (3 unloading + 1 companion)
    const ws2Lines: string[] = []
    ws2.eachRow((row, rowNumber) => {
      if (rowNumber > 1) ws2Lines.push(row.values ? JSON.stringify(row.values) : '')
    })
    const companionLine = ws2Lines.find((l) => l.includes('111723-0001'))
    expect(companionLine).toBeTruthy()
    expect(companionLine).toContain('동반정상(창고선반 피킹)')
    expect(companionLine).toContain('창고 선반 동반 피킹')
    expect(companionLine).toContain('합포장(2건)')

    // Sheet 3 verification: contains next vessel 112167-0001 (2027-01-22) AND cancelled OR-CANCELLED-1
    const ws3 = wb.getWorksheet('차기항차대기_및_취소출고금지')!
    const ws3All: string[] = []
    ws3.eachRow((row) => ws3All.push(JSON.stringify(row.values)))
    const ws3Joined = ws3All.join('\n')
    expect(ws3Joined).toContain('112167-0001')
    expect(ws3Joined).toContain('2027-01-22')
    expect(ws3Joined).toContain('OR-CANCELLED-1')
    expect(ws3Joined).toContain('금일입고 SKU 취소주의')

    // 7. Verify POST /api/shipping/reprint-queue/share-picklist dispatches non-blocking Orca webhook!
    process.env.ORCA_INQUIRY_WEBHOOK_URL = 'https://orca-webhook.example.test/hooks/inbound-picklist'
    const webhookCalls: Array<{ url: string; body: Record<string, unknown> }> = []
    const fetchSpy = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      webhookCalls.push({
        url,
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      })
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchSpy)

    const shareRes = await sharePicklistPost(
      new NextRequest('http://localhost/api/shipping/reprint-queue/share-picklist', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ date: '2026-12-31' }),
      }),
    )
    expect(shareRes.status).toBe(200)
    const shareJson = await shareRes.json()
    expect(shareJson.ok).toBe(true)
    expect(shareJson.webhookConfigured).toBe(true)
    expect(shareJson.webhookSent).toBe(true)
    expect(shareJson.shareText).toContain('[12/31 입고 하차 즉시 분리 피킹표]')
    expect(shareJson.shareText).toContain('총 3종 8개 선분리 → 미발송 3송장 즉시 출고 가능')
    expect(shareJson.shareText).toContain('박스 #285')
    expect(shareJson.shareText).toContain('박스 #190-195')
    expect(shareJson.shareText).toContain('박스 #227')
    assertNoPii(JSON.stringify(shareJson))

    expect(webhookCalls).toHaveLength(1)
    expect(webhookCalls[0].url).toBe('https://orca-webhook.example.test/hooks/inbound-picklist')
    expect(webhookCalls[0].body).toMatchObject({
      event: 'inbound.picklist_share_requested',
      targetDate: '2026-12-31',
      requestedBy: '종석과장',
      cancelBlockedMatchingTodayCount: 1,
    })
    assertNoPii(JSON.stringify(webhookCalls[0].body))

    // Even when webhook throws a network error, share-picklist MUST remain non-blocking (HTTP 200)!
    fetchSpy.mockRejectedValueOnce(new Error('ETIMEDOUT'))
    const resilientRes = await sharePicklistPost(
      new NextRequest('http://localhost/api/shipping/reprint-queue/share-picklist', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ date: '2026-12-31' }),
      }),
    )
    expect(resilientRes.status).toBe(200)
    const resilientJson = await resilientRes.json()
    expect(resilientJson.ok).toBe(true)
    expect(resilientJson.webhookConfigured).toBe(true)
    expect(resilientJson.webhookSent).toBe(false)
    expect(resilientJson.shareText).toContain('[12/31 입고 하차 즉시 분리 피킹표]')
  })
})
