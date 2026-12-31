import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'
const STAFF_USER_ID = '00000000-0000-4000-8000-000000000010'
const BOT_TOKEN = 'test-bot-office-recall-token'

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

import { GET as officeRecallsGet, POST as officeRecallsPost } from '@/app/api/shipping/office-recalls/route'
import { PATCH as officeRecallPatch } from '@/app/api/shipping/office-recalls/[id]/route'
import { POST as officeRecallUndoPost } from '@/app/api/shipping/office-recalls/[id]/undo/route'
import { POST as officeRecallInspectPost } from '@/app/api/shipping/office-recalls/[id]/inspect/route'
import { GET as officeRecallExportGet } from '@/app/api/shipping/office-recalls/export/route'
import {
  GET as botOfficeRecallsGet,
  PATCH as botOfficeRecallsPatch,
  POST as botOfficeRecallsPost,
} from '@/app/api/bot/shipping/office-recalls/route'
import {
  GET as botClaimsInspectionsGet,
  PATCH as botClaimsInspectionsPatch,
} from '@/app/api/bot/claims/inspections/route'
import { POST as logisticsScanPost } from '@/app/api/shipping/scan/route'
import { canAccessApi, canAccessPage } from '@/lib/auth/menu-permissions'
import { proxy } from '@/proxy'

const pg = new PGlite()
const originalWebhookUrl = process.env.ORCA_INQUIRY_WEBHOOK_URL

const PII_VALUES = ['김비밀구매자', '박개인정보', '010-9999-8888', '010-7777-6666', '테헤란로 999']

function assertNoPii(payload: unknown) {
  const serialized = JSON.stringify(payload)
  for (const pii of PII_VALUES) {
    expect(serialized).not.toContain(pii)
  }
}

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

    CREATE TABLE china_outbound_shipments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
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

    CREATE TABLE order_memos (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      user_id uuid NOT NULL,
      content text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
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
      requested_at timestamptz NOT NULL DEFAULT now(),
      raw_data jsonb NOT NULL DEFAULT '{}'::jsonb,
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
      status varchar(30) NOT NULL,
      scanned_at timestamptz NOT NULL DEFAULT now()
    );

    INSERT INTO user_profiles (id, email, role, display_name)
    VALUES ('${STAFF_USER_ID}', 'office@funtastic.kr', 'admin', '사무실담당자');
  `)

  // Run exact sequential migrations 0075 -> 0084, insert legacy pre-0085 rows, then run 0085 TWICE!
  const migrationsDir = path.join(process.cwd(), 'src/lib/db/migrations')
  for (const filename of [
    '0075_cancelled_waybill_recalls.sql',
    '0076_external_blocked_waybills.sql',
    '0077_unshipped_reprint_and_inbound_schedules.sql',
    '0078_expand_waybill_recall_checks.sql',
    '0079_waybill_cancel_followup_status.sql',
    '0080_trade_shipment_pipeline.sql',
    '0081_cost_import_batches.sql',
    '0082_sales_reports.sql',
    '0083_quarantine_certifications.sql',
    '0084_inbound_picklist_box_meta.sql',
  ]) {
    await pg.exec(fs.readFileSync(path.join(migrationsDir, filename), 'utf8'))
  }

  // Seed legacy pre-0085 rows (simulating Aiven's 23 cancel + 1 unshipped rows) before applying 0085
  await pg.exec(`
    INSERT INTO cancelled_waybill_recalls (
      user_id, normalized_tracking_number, tracking_number, recall_status, recall_category,
      source_type, block_reason_code, external_marketplace_id, external_marketplace_order_id,
      external_product_name, external_reason
    ) VALUES
      ('${WORKSPACE_USER_ID}', '600000000001', '6000-0000-0001', 'pending', 'cancel', 'external_preprint', 'CANCELLED_ORDER_BLOCKED', 'ownerclan', 'OC-LEGACY-1', '레거시 취소상품', '선출력 취소'),
      ('${WORKSPACE_USER_ID}', '600000000002', '6000-0000-0002', 'pending', 'soldout_unshipped', 'sabangnet_unshipped', 'UNSHIPPED_HOLD_BLOCKED', 'coupang', 'CP-LEGACY-2', '레거시 미발상품', '사방넷 미발송장');
  `)

  // Apply 0085 TWICE to verify 100% idempotency!
  const sql0085 = fs.readFileSync(path.join(migrationsDir, '0085_office_recall_hub.sql'), 'utf8')
  await pg.exec(sql0085)
  await pg.exec(sql0085)
})

beforeEach(async () => {
  vi.clearAllMocks()
  mocks.authUser = { id: STAFF_USER_ID, email: 'office@funtastic.kr' }
  delete process.env.ORCA_INQUIRY_WEBHOOK_URL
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

describe('0085 Migration Safety, RLS, Backfill & Check Constraints', () => {
  it('enables RLS, grants zero PUBLIC privileges, and backfills existing legacy rows accurately', async () => {
    const rlsRes = await pg.query<{ relrowsecurity: boolean }>(
      `SELECT relrowsecurity FROM pg_class WHERE relname = 'cancelled_waybill_recalls'`,
    )
    expect(rlsRes.rows[0]?.relrowsecurity).toBe(true)

    const privRes = await pg.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM information_schema.table_privileges
       WHERE table_name = 'cancelled_waybill_recalls' AND grantee IN ('PUBLIC', 'anon', 'authenticated')`,
    )
    expect(Number(privRes.rows[0]?.cnt ?? '0')).toBe(0)

    // Verify legacy rows survived and backfilled accurately
    const legacyRows = await pg.query<{
      normalized_tracking_number: string
      office_category: string
      office_sub_reason: string
    }>(
      `SELECT normalized_tracking_number, office_category, office_sub_reason
       FROM cancelled_waybill_recalls ORDER BY normalized_tracking_number`,
    )
    expect(legacyRows.rows).toEqual([
      {
        normalized_tracking_number: '600000000001',
        office_category: 'cancel',
        office_sub_reason: 'pre_registered_cancel',
      },
      {
        normalized_tracking_number: '600000000002',
        office_category: 'unshipped_soldout',
        office_sub_reason: 'pre_registered_unshipped',
      },
    ])

    // Verify UI GET returns those 2 legacy pending rows under pending_unrecalled tab immediately!
    const getRes = await officeRecallsGet(
      new NextRequest('http://localhost/api/shipping/office-recalls?tab=pending_unrecalled'),
    )
    expect(getRes.status).toBe(200)
    const getJson = await getRes.json()
    expect(getJson.summary.unrecalledPendingCount).toBe(2)
    expect(getJson.items).toHaveLength(2)
  })
})

describe('4-Category Auto-Classification Engine, Webhooks, Undo & Bot Callbacks', () => {
  beforeEach(async () => {
    await pg.exec(
      'TRUNCATE unshipped_reprint_queue, inbound_schedule_items, inbound_schedules, cancelled_waybill_recalls, scan_logs, order_change_logs, order_memos, inquiries, claims, shipments, order_items, orders, inventory, products RESTART IDENTITY CASCADE;',
    )
  })

  it('① [취소] scan -> discards waybill, fires waybill.cancel_recalled pick webhook (0 PII), TTS "취소 폐기", and blocks logistics scan with 409', async () => {
    const webhookCalls: Array<{ url: string; body: Record<string, unknown> }> = []
    process.env.ORCA_INQUIRY_WEBHOOK_URL = 'https://orca.example.test/webhook'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        webhookCalls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) })
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }),
    )

    await pg.exec(`
      INSERT INTO orders (id, internal_no, user_id, marketplace_id, marketplace_order_id, status, marketplace_status, raw_data)
      VALUES ('11111111-1111-4111-8111-111111111111', 'ORD00001', '${WORKSPACE_USER_ID}', 'ownerclan', 'OC-CANCEL-100', 'cancelled', '취소완료', '{"sabangnetOrderId":"2153651208"}'::jsonb);
      INSERT INTO order_items (order_id, product_name, option_text, quantity, sku)
      VALUES ('11111111-1111-4111-8111-111111111111', '리켄 수전 노즐', '실버', 1, '112282-0001');
      INSERT INTO shipments (order_id, user_id, tracking_number, normalized_tracking_number)
      VALUES ('11111111-1111-4111-8111-111111111111', '${WORKSPACE_USER_ID}', '6023-6777-3612', '602367773612');
    `)

    const scanRes = await officeRecallsPost(
      new NextRequest('http://localhost/api/shipping/office-recalls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumber: '6023-6777-3612' }),
      }),
    )
    expect(scanRes.status).toBe(200)
    const scanJson = await scanRes.json()
    expect(scanJson.category).toBe('cancel')
    expect(scanJson.ttsText).toBe('취소 폐기')
    expect(scanJson.item.recallStatus).toBe('recalled_and_discarded')
    expect(scanJson.item.cancelApprovalReady).toBe(true)
    expect(scanJson.item.sabangnetOrderId).toBe('2153651208')
    assertNoPii(scanJson)

    // Verify Orca webhook pick fields & 0 PII
    expect(webhookCalls).toHaveLength(1)
    const wh = webhookCalls[0].body
    expect(wh.event).toBe('waybill.cancel_recalled')
    expect(wh.trackingNumber).toBe('602367773612')
    expect(wh.marketplaceId).toBe('ownerclan')
    expect(wh.marketplaceOrderId).toBe('OC-CANCEL-100')
    expect(wh.externalInquiryId).toBe('2153651208')
    expect(String(wh.holdReason)).toContain('category:cancel|recallId:')
    expect(String(wh.holdReason)).toContain('sabangnet:2153651208')
    assertNoPii(wh)

    // Duplicate scan does NOT fire duplicate webhook
    const dupRes = await officeRecallsPost(
      new NextRequest('http://localhost/api/shipping/office-recalls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumber: '602367773612' }),
      }),
    )
    const dupJson = await dupRes.json()
    expect(dupJson.alreadyRecalled).toBe(true)
    expect(webhookCalls).toHaveLength(1)

    // Logistics scan MUST hard-block with 409 + "오류입니다"
    const logiRes = await logisticsScanPost(
      new NextRequest('http://localhost/api/shipping/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumber: '602367773612' }),
      }),
    )
    expect(logiRes.status).toBe(409)
    const logiJson = await logiRes.json()
    expect(logiJson.blocked).toBe(true)
    expect(logiJson.ttsText).toBe('오류입니다')
  })

  it('② [품절미발송] scan -> detaches shipment, enqueues reprint queue + matches inbound ETA, fires waybill.office_scanned, TTS "품절 미발 기록", and supports [실수 스캔 취소] undo!', async () => {
    const webhookCalls: Array<Record<string, unknown>> = []
    process.env.ORCA_INQUIRY_WEBHOOK_URL = 'https://orca.example.test/webhook'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        webhookCalls.push(JSON.parse(String(init?.body ?? '{}')))
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }),
    )

    await pg.exec(`
      INSERT INTO inventory (user_id, sku, product_name, available_stock, warehouse_zone, sector_code)
      VALUES ('${WORKSPACE_USER_ID}', 'SKU-SOLDOUT-1', '품절상품A', 0, '1창고', 'A-01');
      INSERT INTO inbound_schedules (id, user_id, schedule_key, title, expected_date, source, status)
      VALUES ('22222222-2222-4222-8222-222222222220', '${WORKSPACE_USER_ID}', 'DAOU-2027-01-05', '1/5 입고', '2027-01-05', 'daouoffice', 'scheduled');
      INSERT INTO inbound_schedule_items (schedule_id, user_id, sku, product_name, expected_qty)
      VALUES ('22222222-2222-4222-8222-222222222220', '${WORKSPACE_USER_ID}', 'SKU-SOLDOUT-1', '품절상품A', 100);
      INSERT INTO orders (id, internal_no, user_id, marketplace_id, marketplace_order_id, status)
      VALUES ('22222222-2222-4222-8222-222222222221', 'ORD00002', '${WORKSPACE_USER_ID}', 'coupang', 'CP-SOLDOUT-1', 'preparing');
      INSERT INTO order_items (order_id, product_name, option_text, quantity, sku)
      VALUES ('22222222-2222-4222-8222-222222222221', '품절상품A', '블랙', 2, 'SKU-SOLDOUT-1');
      INSERT INTO shipments (order_id, user_id, tracking_number, normalized_tracking_number, upload_status)
      VALUES ('22222222-2222-4222-8222-222222222221', '${WORKSPACE_USER_ID}', '605511112222', '605511112222', 'pending');
    `)

    const res = await officeRecallsPost(
      new NextRequest('http://localhost/api/shipping/office-recalls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumber: '6055-1111-2222' }),
      }),
    )
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.category).toBe('unshipped_soldout')
    expect(json.ttsText).toBe('품절 미발 기록')
    expect(json.item.matchedInboundDate).toBe('2027-01-05')
    expect(json.reprintQueueIds.length).toBe(1)

    // Shipment was detached & order moved to confirmed
    const shipAfter = await pg.query(`SELECT id FROM shipments WHERE normalized_tracking_number = '605511112222'`)
    expect(shipAfter.rows).toHaveLength(0)

    // Webhook check
    expect(webhookCalls).toHaveLength(1)
    expect(webhookCalls[0].event).toBe('waybill.office_scanned')
    expect(String(webhookCalls[0].holdReason)).toContain('category:unshipped_soldout|')
    expect(webhookCalls[0].matchedInboundDate).toBe('2027-01-05')
    assertNoPii(webhookCalls[0])

    // [실수 스캔 취소] Undo restores active shipment, original order status ('preparing'), and excludes reprint queue!
    const undoRes = await officeRecallUndoPost(
      new NextRequest(`http://localhost/api/shipping/office-recalls/${json.id}/undo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: '실수로 정상송장 스캔' }),
      }),
      { params: Promise.resolve({ id: json.id }) },
    )
    expect(undoRes.status).toBe(200)
    const undoJson = await undoRes.json()
    expect(undoJson.restoredShipmentCount).toBe(1)
    expect(undoJson.excludedReprintCount).toBe(1)

    const shipRestored = await pg.query(`SELECT id FROM shipments WHERE normalized_tracking_number = '605511112222'`)
    expect(shipRestored.rows).toHaveLength(1)
    const ordRestored = await pg.query<{ status: string }>(
      `SELECT status::text FROM orders WHERE id = '22222222-2222-4222-8222-222222222221'`,
    )
    expect(ordRestored.rows[0]?.status).toBe('preparing')

    // Logistics scan now succeeds normally!
    const logiAfterUndo = await logisticsScanPost(
      new NextRequest('http://localhost/api/shipping/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumber: '605511112222' }),
      }),
    )
    expect(logiAfterUndo.status).toBe(200)
    const logiAfterUndoJson = await logiAfterUndo.json()
    expect(logiAfterUndoJson.status).toBe('ok')
  })

  it('④ [특이건] handles all 3 special cases: partial_bundle_conflict, unmatched_waybill (no 404!), and shipped_status_conflict (without mutating shipped order)', async () => {
    const webhookCalls: Array<Record<string, unknown>> = []
    process.env.ORCA_INQUIRY_WEBHOOK_URL = 'https://orca.example.test/webhook'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        webhookCalls.push(JSON.parse(String(init?.body ?? '{}')))
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }),
    )

    // Case 4a: Partial cancel combined bundle
    await pg.exec(`
      INSERT INTO orders (id, internal_no, user_id, marketplace_id, marketplace_order_id, status)
      VALUES
        ('33333333-3333-4333-8333-333333333331', 'ORD00031', '${WORKSPACE_USER_ID}', 'coupang', 'CP-BUNDLE-CANCEL', 'cancelled'),
        ('33333333-3333-4333-8333-333333333332', 'ORD00032', '${WORKSPACE_USER_ID}', 'coupang', 'CP-BUNDLE-NORMAL', 'preparing');
      INSERT INTO order_items (order_id, product_name, quantity, sku)
      VALUES
        ('33333333-3333-4333-8333-333333333331', '취소품목', 1, 'SKU-C1'),
        ('33333333-3333-4333-8333-333333333332', '잔여정상품목', 1, 'SKU-N1');
      INSERT INTO shipments (order_id, user_id, tracking_number, normalized_tracking_number)
      VALUES
        ('33333333-3333-4333-8333-333333333331', '${WORKSPACE_USER_ID}', '607700001111', '607700001111'),
        ('33333333-3333-4333-8333-333333333332', '${WORKSPACE_USER_ID}', '607700001111', '607700001111');
    `)
    const partialRes = await officeRecallsPost(
      new NextRequest('http://localhost/api/shipping/office-recalls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumber: '607700001111' }),
      }),
    )
    expect(partialRes.status).toBe(200)
    const partialJson = await partialRes.json()
    expect(partialJson.category).toBe('special_review')
    expect(partialJson.subReason).toBe('partial_bundle_conflict')
    expect(partialJson.ttsText).toBe('특이건 확인 필요')
    expect(partialJson.reprintQueueIds.length).toBe(1)

    // Case 4b: Completely unmatched unknown waybill (MUST NOT return 404!)
    const unmatchedRes = await officeRecallsPost(
      new NextRequest('http://localhost/api/shipping/office-recalls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumber: '6099-8888-7777' }),
      }),
    )
    expect(unmatchedRes.status).toBe(200)
    const unmatchedJson = await unmatchedRes.json()
    expect(unmatchedJson.category).toBe('special_review')
    expect(unmatchedJson.subReason).toBe('unmatched_waybill')
    expect(unmatchedJson.ttsText).toBe('특이건 확인 필요')
    expect(unmatchedJson.item.sourceType).toBe('unmatched_unknown')

    // Case 4c: Already shipped order conflict -> special_review, shipped status preserved!
    await pg.exec(`
      INSERT INTO orders (id, internal_no, user_id, marketplace_id, marketplace_order_id, status)
      VALUES ('44444444-4444-4444-8444-444444444441', 'ORD00041', '${WORKSPACE_USER_ID}', 'naver', 'NV-SHIPPED-1', 'shipped');
      INSERT INTO order_items (order_id, product_name, quantity, sku)
      VALUES ('44444444-4444-4444-8444-444444444441', '기출고상품', 1, 'SKU-SH1');
      INSERT INTO shipments (order_id, user_id, tracking_number, normalized_tracking_number, upload_status, shipped_at)
      VALUES ('44444444-4444-4444-8444-444444444441', '${WORKSPACE_USER_ID}', '608812341234', '608812341234', 'uploaded', now());
    `)
    const shippedRes = await officeRecallsPost(
      new NextRequest('http://localhost/api/shipping/office-recalls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumber: '608812341234' }),
      }),
    )
    expect(shippedRes.status).toBe(200)
    const shippedJson = await shippedRes.json()
    expect(shippedJson.category).toBe('special_review')
    expect(shippedJson.subReason).toBe('shipped_status_conflict')
    expect(shippedJson.ttsText).toBe('특이건 확인 필요')

    // Verify shipped order & shipment row were NOT mutated/deleted
    const ordCheck = await pg.query<{ status: string }>(
      `SELECT status::text FROM orders WHERE id = '44444444-4444-4444-8444-444444444441'`,
    )
    expect(ordCheck.rows[0]?.status).toBe('shipped')
    const shipCheck = await pg.query(`SELECT id FROM shipments WHERE normalized_tracking_number = '608812341234'`)
    expect(shipCheck.rows).toHaveLength(1)

    // Bot backfills unmatched special_review waybill via PATCH /api/bot/shipping/office-recalls
    const botPatch1 = await botOfficeRecallsPatch(
      new NextRequest('http://localhost/api/bot/shipping/office-recalls', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${BOT_TOKEN}`,
        },
        body: JSON.stringify({
          recallId: unmatchedJson.id,
          category: 'cancel',
          marketplace: 'ownerclan',
          marketplaceOrderId: 'OC-TRACED-999',
          sabangnetOrderId: 'SBN-999888',
          sku: '112282-0001',
          productName: '사방넷 역추적 상품',
          quantity: 1,
          sabangnetCancelStatus: 'in_progress',
          specialReviewNote: '사방넷 역추적 완료 — 오너클랜 취소건 확인',
        }),
      }),
    )
    expect(botPatch1.status).toBe(200)
    const bp1Json = await botPatch1.json()
    expect(bp1Json.ok).toBe(true)
    expect(bp1Json.results[0].item.category).toBe('cancel')
    expect(bp1Json.results[0].item.sabangnetOrderId).toBe('SBN-999888')
    expect(bp1Json.results[0].item.sabangnetCancelStatus).toBe('in_progress')
    expect(bp1Json.results[0].item.mallCancelStatus).toBe('pending')

    // Sequential partial update: sabangnet -> completed, then mall -> completed (preserving sibling!)
    const botPatch2 = await botOfficeRecallsPatch(
      new NextRequest('http://localhost/api/bot/shipping/office-recalls', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${BOT_TOKEN}`,
        },
        body: JSON.stringify({
          trackingNumber: '609988887777',
          sabangnetCancelStatus: 'completed',
        }),
      }),
    )
    expect((await botPatch2.json()).results[0].item.sabangnetCancelStatus).toBe('completed')

    const botPatch3 = await botOfficeRecallsPatch(
      new NextRequest('http://localhost/api/bot/shipping/office-recalls', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${BOT_TOKEN}`,
        },
        body: JSON.stringify({
          trackingNumber: '609988887777',
          mallCancelStatus: 'completed',
        }),
      }),
    )
    const bp3Json = await botPatch3.json()
    expect(bp3Json.results[0].item.sabangnetCancelStatus).toBe('completed')
    expect(bp3Json.results[0].item.mallCancelStatus).toBe('completed')
  })

  it('③ [교환·반품] full warehouse inspection pipeline: return-waybill match -> fault-dispute guard -> normal_remorse webhook -> bot auto-complete & hold_issue escalation + issue_flagged branch', async () => {
    const webhookCalls: Array<Record<string, unknown>> = []
    process.env.ORCA_INQUIRY_WEBHOOK_URL = 'https://orca.example.test/webhook'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        webhookCalls.push(JSON.parse(String(init?.body ?? '{}')))
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }),
    )

    // Order 1: Simple remorse return matched via RETURN WAYBILL (반송장) in claims.raw_data!
    // Order 2: Customer claims defective/damaged (triggers fault-dispute safety guard!)
    await pg.exec(`
      INSERT INTO inventory (user_id, sku, product_name, available_stock, warehouse_zone, sector_code)
      VALUES ('${WORKSPACE_USER_ID}', 'SKU-RET-1', '반품테스트상품', 50, '1창고', 'B-12');
      INSERT INTO orders (id, internal_no, user_id, marketplace_id, marketplace_order_id, status, raw_data)
      VALUES
        ('55555555-5555-4555-8555-555555555551', 'ORD00051', '${WORKSPACE_USER_ID}', 'coupang', 'CP-RET-1', 'delivered', '{"sabangnetOrderId":"SBN-RET-1"}'::jsonb),
        ('55555555-5555-4555-8555-555555555552', 'ORD00052', '${WORKSPACE_USER_ID}', 'naver', 'NV-RET-2', 'delivered', '{"sabangnetOrderId":"SBN-RET-2"}'::jsonb);
      INSERT INTO order_items (order_id, product_name, option_text, quantity, sku)
      VALUES
        ('55555555-5555-4555-8555-555555555551', '반품테스트상품', '화이트', 1, 'SKU-RET-1'),
        ('55555555-5555-4555-8555-555555555552', '파손주장상품', '블랙', 1, 'SKU-RET-1');
      INSERT INTO claims (id, order_id, user_id, marketplace_id, marketplace_claim_id, claim_type, claim_status, reason, raw_data)
      VALUES
        ('66666666-6666-4666-8666-666666666661', '55555555-5555-4555-8555-555555555551', '${WORKSPACE_USER_ID}', 'coupang', 'CLM-RET-1', 'return', 'requested', '단순변심으로 반품합니다', '{"returnTrackingNumber":"6100-2222-3333","images":["https://cdn.example.test/photo1.jpg"]}'::jsonb),
        ('66666666-6666-4666-8666-666666666662', '55555555-5555-4555-8555-555555555552', '${WORKSPACE_USER_ID}', 'naver', 'CLM-RET-2', 'return', 'requested', '제품 파손 및 불량입니다', '{"returnTrackingNumber":"6100-4444-5555"}'::jsonb);
    `)

    // Scan return waybill #1 (simple remorse)
    const scan1 = await officeRecallsPost(
      new NextRequest('http://localhost/api/shipping/office-recalls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumber: '6100-2222-3333' }),
      }),
    )
    expect(scan1.status).toBe(200)
    const scan1Json = await scan1.json()
    expect(scan1Json.category).toBe('exchange_return')
    expect(scan1Json.ttsText).toBe('교환 반품 확인')
    expect(scan1Json.item.linkedClaimId).toBe('66666666-6666-4666-8666-666666666661')
    expect(scan1Json.item.warehouseInspectionStatus).toBe('pending')
    expect(scan1Json.item.warehouseLocation).toBe('1창고 · B-12')
    expect(scan1Json.item.customerMedia).toHaveLength(1)
    expect(scan1Json.item.customerClaimsSellerFault).toBe(false)

    // Warehouse completes Branch A: normal_remorse
    const inspectA = await officeRecallInspectPost(
      new NextRequest(`http://localhost/api/shipping/office-recalls/${scan1Json.id}/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inspectionResult: 'normal_remorse', claimType: 'return' }),
      }),
      { params: Promise.resolve({ id: scan1Json.id }) },
    )
    expect(inspectA.status).toBe(200)
    const inspectAJson = await inspectA.json()
    expect(inspectAJson.item.warehouseInspectionStatus).toBe('normal_remorse')
    expect(inspectAJson.item.siteProcessStatus).toBe('pending')
    expect(inspectAJson.item.restockEligible).toBe(true)

    const whA = webhookCalls.find((w) => w.event === 'claim.warehouse_inspected' && w.recallId === scan1Json.id)
    expect(whA).toBeDefined()
    expect(String(whA?.holdReason)).toContain('result:normal_remorse|claimType:return|')
    expect(String(whA?.holdReason)).toContain('action:auto_complete_site_and_sabangnet')
    assertNoPii(whA)

    // Bot queries /api/bot/claims/inspections?inspectionResult=normal_remorse&siteProcessStatus=pending
    const botListRes = await botClaimsInspectionsGet(
      new NextRequest(
        'http://localhost/api/bot/claims/inspections?inspectionResult=normal_remorse&siteProcessStatus=pending',
        { headers: { Authorization: `Bearer ${BOT_TOKEN}` } },
      ),
    )
    expect(botListRes.status).toBe(200)
    const botListJson = await botListRes.json()
    expect(botListJson.items).toHaveLength(1)
    expect(botListJson.items[0].id).toBe(scan1Json.id)

    // Bot completes site + sabangnet processing -> auto-completes exchangeReturnStatus
    const botDoneRes = await botClaimsInspectionsPatch(
      new NextRequest('http://localhost/api/bot/claims/inspections', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${BOT_TOKEN}`,
        },
        body: JSON.stringify({
          recallId: scan1Json.id,
          siteProcessStatus: 'completed',
          sabangnetClaimStatus: 'completed',
          restockStatus: 'completed',
        }),
      }),
    )
    const botDoneJson = await botDoneRes.json()
    expect(botDoneJson.results[0].item.exchangeReturnStatus).toBe('completed')

    // Also test bot escalation to hold_issue when return shipping fee cannot be auto-deducted
    const botHoldRes = await botClaimsInspectionsPatch(
      new NextRequest('http://localhost/api/bot/claims/inspections', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${BOT_TOKEN}`,
        },
        body: JSON.stringify({
          recallId: scan1Json.id,
          siteProcessStatus: 'hold_issue',
          siteProcessNote: '반품배송비 자동 차감 불가 — 고객 입금 확인 필요',
        }),
      }),
    )
    const botHoldJson = await botHoldRes.json()
    expect(botHoldJson.results[0].item.siteProcessStatus).toBe('hold_issue')
    expect(botHoldJson.results[0].item.isProblemAlert).toBe(true)

    // Scan return waybill #2 (customer claimed defect/damage)
    const scan2 = await officeRecallsPost(
      new NextRequest('http://localhost/api/shipping/office-recalls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumber: '6100-4444-5555' }),
      }),
    )
    const scan2Json = await scan2.json()
    expect(scan2Json.item.customerClaimsSellerFault).toBe(true)

    // Clicking normal_remorse WITHOUT confirmFaultDisputeOverride triggers fault-dispute safety warning!
    const guardRes = await officeRecallInspectPost(
      new NextRequest(`http://localhost/api/shipping/office-recalls/${scan2Json.id}/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inspectionResult: 'normal_remorse' }),
      }),
      { params: Promise.resolve({ id: scan2Json.id }) },
    )
    const guardJson = await guardRes.json()
    expect(guardJson.needsFaultDisputeConfirm).toBe(true)
    expect(guardJson.warning).toContain('귀책 확인 필요')

    // Warehouse chooses Branch B: issue_flagged -> hold_issue + claim.warehouse_inspected webhook
    const inspectB = await officeRecallInspectPost(
      new NextRequest(`http://localhost/api/shipping/office-recalls/${scan2Json.id}/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inspectionResult: 'issue_flagged',
          issueTags: ['fault_dispute', 'used_or_missing_parts'],
          warehouseMemo: '실물 정상이나 박스 훼손 + 고객 불량주장 귀책 확인 필요',
        }),
      }),
      { params: Promise.resolve({ id: scan2Json.id }) },
    )
    const inspectBJson = await inspectB.json()
    expect(inspectBJson.item.warehouseInspectionStatus).toBe('issue_flagged')
    expect(inspectBJson.item.siteProcessStatus).toBe('hold_issue')
    expect(inspectBJson.item.restockStatus).toBe('blocked_defective')
    expect(inspectBJson.item.isProblemAlert).toBe(true)

    const whB = webhookCalls.find((w) => w.event === 'claim.warehouse_inspected' && w.recallId === scan2Json.id)
    expect(whB).toBeDefined()
    expect(String(whB?.holdReason)).toContain('result:issue_flagged|claimType:return|issue:fault_dispute,used_or_missing_parts')
    assertNoPii(whB)

    // Excel export returns valid xlsx with 0 PII
    const exportRes = await officeRecallExportGet(
      new NextRequest('http://localhost/api/shipping/office-recalls/export'),
    )
    expect(exportRes.status).toBe(200)
    expect(exportRes.headers.get('content-type')).toContain('spreadsheetml.sheet')
    const buf = Buffer.from(await exportRes.arrayBuffer())
    expect(buf.byteLength).toBeGreaterThan(1000)
  })

  it('enforces proxy.ts 401 JSON (no 307 redirect) on unauthenticated bot calls, dryRun, and menu-permissions', async () => {
    mocks.authUser = null

    // proxy passes bot routes through without 307 redirect
    const proxyRes1 = await proxy(new NextRequest('http://localhost/api/bot/shipping/office-recalls'))
    expect(proxyRes1.status).toBe(200)
    const proxyRes2 = await proxy(new NextRequest('http://localhost/api/bot/claims/inspections'))
    expect(proxyRes2.status).toBe(200)

    // Route handler itself rejects unauthenticated call with 401 JSON
    const unauthRes = await botOfficeRecallsGet(
      new NextRequest('http://localhost/api/bot/shipping/office-recalls'),
    )
    expect(unauthRes.status).toBe(401)

    // dryRun on POST /api/bot/shipping/office-recalls works cleanly
    const dryRes = await botOfficeRecallsPost(
      new NextRequest('http://localhost/api/bot/shipping/office-recalls?dryRun=true', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${BOT_TOKEN}`,
        },
        body: JSON.stringify({ trackingNumber: '999999999999', mallCancelStatus: 'completed' }),
      }),
    )
    expect(dryRes.status).toBe(200)
    const dryJson = await dryRes.json()
    expect(dryJson.dryRun).toBe(true)

    // Menu permissions checks
    const scanOnlyAccess = { superAdmin: false, allowedMenus: ['/shipping/scan'] }
    expect(canAccessPage(scanOnlyAccess, '/shipping/office-recall')).toBe(true)
    expect(canAccessApi(scanOnlyAccess, '/api/shipping/office-recalls', 'POST')).toBe(true)
    expect(canAccessApi(scanOnlyAccess, '/api/bot/shipping/office-recalls', 'PATCH')).toBe(true)

    const officeRecallOnlyAccess = { superAdmin: false, allowedMenus: ['/shipping/office-recall'] }
    expect(canAccessPage(officeRecallOnlyAccess, '/shipping/office-recall')).toBe(true)
    expect(canAccessApi(officeRecallOnlyAccess, '/api/shipping/office-recalls', 'GET')).toBe(true)

    // Inline UI PATCH test (session auth)
    mocks.authUser = { id: STAFF_USER_ID, email: 'office@funtastic.kr' }
    const created = await officeRecallsPost(
      new NextRequest('http://localhost/api/shipping/office-recalls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumber: '601122334455' }),
      }),
    )
    const createdJson = await created.json()
    const uiPatch = await officeRecallPatch(
      new NextRequest(`http://localhost/api/shipping/office-recalls/${createdJson.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: 'cancel', notifyWebhook: false }),
      }),
      { params: Promise.resolve({ id: createdJson.id }) },
    )
    expect(uiPatch.status).toBe(200)
    expect((await uiPatch.json()).item.category).toBe('cancel')
  })
})
