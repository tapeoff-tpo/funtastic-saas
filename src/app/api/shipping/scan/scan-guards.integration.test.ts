import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'
const ACTOR_USER_ID = '00000000-0000-4000-8000-000000000010'

const mocks = vi.hoisted(() => ({
  db: null as unknown,
  lockOrderItemsForOrders: vi.fn(),
  deductForOrder: vi.fn(),
  logOrderChange: vi.fn(),
}))

vi.mock('@/lib/db', () => ({ get db() { return mocks.db } }))
vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: ACTOR_USER_ID } } }) },
  }),
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async () => WORKSPACE_USER_ID,
}))
vi.mock('@/lib/orders/locking', () => ({
  lockOrderItemsForOrders: mocks.lockOrderItemsForOrders,
}))
vi.mock('@/lib/inventory/actions', () => ({
  deductForOrder: mocks.deductForOrder,
}))
vi.mock('@/lib/orders/change-log', () => ({
  logOrderChange: mocks.logOrderChange,
}))
vi.mock('@/lib/jobs/queues', () => ({
  getMarketplaceScrapeQueue: () => ({ add: vi.fn() }),
  queueInvoiceUploadJob: vi.fn(),
}))

import { getKstStartOfDay } from '@/lib/shipping/kst-date'
import { GET as scanGet, POST as scanPost } from './route'
import { POST as uploadPost } from '@/app/api/shipping/upload/route'
import { markShipmentUploadedAndOrderShipped } from '@/lib/shipping/upload-status'

const client = new PGlite()

beforeAll(async () => {
  await client.exec(`
    CREATE TABLE orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      internal_no text NOT NULL,
      user_id uuid NOT NULL,
      connection_id uuid,
      marketplace_id text NOT NULL,
      marketplace_order_id text NOT NULL,
      status text NOT NULL,
      previous_status text,
      is_held boolean NOT NULL DEFAULT false,
      hold_reason text,
      logistics_message text,
      marketplace_status text,
      marketplace_collection_status text,
      recipient_name text NOT NULL DEFAULT '홍길동',
      recipient_phone text,
      raw_data jsonb,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE order_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL,
      marketplace_item_id text,
      product_name text NOT NULL,
      option_text text,
      quantity integer NOT NULL DEFAULT 1,
      sku text,
      locked_product_name text,
      locked_option_name text,
      locked_quantity integer,
      locked_sku text
    );
    CREATE TABLE claims (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid,
      user_id uuid NOT NULL,
      marketplace_id text NOT NULL,
      marketplace_claim_id text NOT NULL,
      claim_type text NOT NULL,
      claim_status text NOT NULL DEFAULT 'requested',
      reason text,
      raw_data jsonb,
      requested_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE shipments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL,
      user_id uuid NOT NULL,
      tracking_number text NOT NULL,
      normalized_tracking_number text NOT NULL,
      carrier_id text NOT NULL DEFAULT 'cj',
      carrier_name text NOT NULL DEFAULT 'CJ대한통운',
      shipped_at timestamptz,
      upload_status text NOT NULL DEFAULT 'pending',
      upload_attempts integer NOT NULL DEFAULT 0,
      last_upload_at timestamptz,
      marketplace_upload_error text,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE scan_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      shipment_id uuid,
      order_id uuid,
      tracking_number text NOT NULL,
      status text NOT NULL,
      scanned_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE cancelled_waybill_recalls (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      normalized_tracking_number text NOT NULL,
      tracking_number text NOT NULL,
      recall_status text NOT NULL DEFAULT 'pending',
      recall_category text NOT NULL DEFAULT 'cancel',
      cancel_approval_ready boolean NOT NULL DEFAULT false,
      discarded_waybill_kind text,
      block_reason_code text,
      external_sku text,
      external_recipient_name text,
      external_shipping_address text,
      logistics_blocked_at timestamptz,
      logistics_blocked_count integer NOT NULL DEFAULT 0,
      logistics_blocked_by uuid,
      recalled_at timestamptz,
      recalled_by uuid,
      recalled_by_label text,
      source_type text NOT NULL DEFAULT 'saas_order',
      external_marketplace_id text,
      external_marketplace_order_id text,
      external_order_id uuid,
      external_product_name text,
      external_option_name text,
      external_quantity integer,
      external_cancel_status text,
      external_reason text,
      registered_by text,
      registered_at timestamptz,
      snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (user_id, normalized_tracking_number)
    );
  `)
  await client.exec(
    fs.readFileSync(
      path.join(process.cwd(), 'src/lib/db/migrations/0079_waybill_cancel_followup_status.sql'),
      'utf8',
    ),
  )
  await client.exec(
    fs.readFileSync(
      path.join(process.cwd(), 'src/lib/db/migrations/0085_office_recall_hub.sql'),
      'utf8',
    ),
  )
  mocks.db = drizzle(client)
})

beforeEach(async () => {
  vi.clearAllMocks()
  await client.exec(
    'TRUNCATE cancelled_waybill_recalls, claims, scan_logs, shipments, order_items, orders RESTART IDENTITY;',
  )
})

afterAll(async () => {
  await client.close()
})

describe('KST Asia/Seoul day boundary helper', () => {
  it('computes KST 00:00:00+09:00 independently of process timezone', () => {
    // 2026-12-29 23:59:59 KST = 2026-12-29T14:59:59Z -> KST start is 2026-12-28T15:00:00Z
    expect(getKstStartOfDay(new Date('2026-12-29T14:59:59.000Z')).toISOString()).toBe(
      '2026-12-28T15:00:00.000Z',
    )
    // 2026-12-30 00:00:00 KST = 2026-12-29T15:00:00Z -> KST start is 2026-12-29T15:00:00Z
    expect(getKstStartOfDay(new Date('2026-12-29T15:00:00.000Z')).toISOString()).toBe(
      '2026-12-29T15:00:00.000Z',
    )
    // 2026-12-30 09:30:00 KST = 2026-12-30T00:30:00Z -> KST start is 2026-12-29T15:00:00Z
    expect(getKstStartOfDay(new Date('2026-12-30T00:30:00.000Z')).toISOString()).toBe(
      '2026-12-29T15:00:00.000Z',
    )
  })
})

describe('/api/shipping/scan & /api/shipping/upload safety guards', () => {
  it('never downgrades upload_status when rescanning an already shipped/uploaded tracking number', async () => {
    const shippedOrderId = '00000000-0000-4000-8000-000000001001'
    const shippedShipmentId = '00000000-0000-4000-8000-000000002001'
    const uploadedReadyOrderId = '00000000-0000-4000-8000-000000001002'
    const uploadedReadyShipmentId = '00000000-0000-4000-8000-000000002002'

    await client.exec(`
      INSERT INTO orders (id, internal_no, user_id, marketplace_id, marketplace_order_id, status)
      VALUES
        ('${shippedOrderId}', 'INT-1', '${WORKSPACE_USER_ID}', 'coupang', 'CP-1', 'shipped'),
        ('${uploadedReadyOrderId}', 'INT-2', '${WORKSPACE_USER_ID}', 'naver', 'NV-2', 'ready');

      INSERT INTO shipments (id, order_id, user_id, tracking_number, normalized_tracking_number, shipped_at, upload_status)
      VALUES
        ('${shippedShipmentId}', '${shippedOrderId}', '${WORKSPACE_USER_ID}', '111122223333', '111122223333', now() - interval '2 days', 'uploaded'),
        ('${uploadedReadyShipmentId}', '${uploadedReadyOrderId}', '${WORKSPACE_USER_ID}', '444455556666', '444455556666', now() - interval '2 days', 'confirmed');
    `)

    const res1 = await scanPost(
      new NextRequest('http://localhost/api/shipping/scan', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '111122223333' }),
      }),
    )
    expect(res1.status).toBe(200)
    const body1 = await res1.json()
    expect(body1).toMatchObject({
      status: 'duplicate',
      alreadyShipped: true,
      message: '이미 출고(송장 전송) 완료된 주문입니다',
    })

    const res2 = await scanPost(
      new NextRequest('http://localhost/api/shipping/scan', {
        method: 'POST',
        body: JSON.stringify({ trackingNumber: '444455556666' }),
      }),
    )
    expect(res2.status).toBe(200)
    const body2 = await res2.json()
    expect(body2).toMatchObject({
      status: 'duplicate',
      alreadyShipped: true,
      message: '이미 출고(송장 전송) 완료된 주문입니다',
    })

    // Verify DB states were NOT downgraded to 'pending'
    const rows = await client.query<{ id: string; upload_status: string }>(
      `SELECT id, upload_status FROM shipments ORDER BY tracking_number ASC`,
    )
    expect(rows.rows).toEqual([
      { id: shippedShipmentId, upload_status: 'uploaded' },
      { id: uploadedReadyShipmentId, upload_status: 'confirmed' },
    ])
  })

  it('loads only preparing/ready non-held shipments in GET /api/shipping/scan and includes yesterday ready+pending in POST /api/shipping/upload', async () => {
    const yesterday = new Date(getKstStartOfDay().getTime() - 2 * 60 * 60 * 1000).toISOString()
    await client.exec(`
      INSERT INTO orders (id, internal_no, user_id, connection_id, marketplace_id, marketplace_order_id, status, is_held)
      VALUES
        ('00000000-0000-4000-8000-000000003001', 'INT-P1', '${WORKSPACE_USER_ID}', NULL, 'excel', 'EX-PREP', 'preparing', false),
        ('00000000-0000-4000-8000-000000003002', 'INT-R1', '${WORKSPACE_USER_ID}', NULL, 'excel', 'EX-YEST-READY', 'ready', false),
        ('00000000-0000-4000-8000-000000003003', 'INT-H1', '${WORKSPACE_USER_ID}', NULL, 'excel', 'EX-HELD', 'preparing', true),
        ('00000000-0000-4000-8000-000000003004', 'INT-C1', '${WORKSPACE_USER_ID}', NULL, 'excel', 'EX-CANCEL', 'cancelled', false),
        ('00000000-0000-4000-8000-000000003005', 'INT-S1', '${WORKSPACE_USER_ID}', NULL, 'excel', 'EX-SHIPPED', 'shipped', false);

      INSERT INTO shipments (order_id, user_id, tracking_number, normalized_tracking_number, shipped_at, upload_status)
      VALUES
        ('00000000-0000-4000-8000-000000003001', '${WORKSPACE_USER_ID}', 'TRK-PREP', 'TRKPREP', NULL, 'pending'),
        ('00000000-0000-4000-8000-000000003002', '${WORKSPACE_USER_ID}', 'TRK-YEST-READY', 'TRKYESTREADY', '${yesterday}', 'pending'),
        ('00000000-0000-4000-8000-000000003003', '${WORKSPACE_USER_ID}', 'TRK-HELD', 'TRKHELD', NULL, 'pending'),
        ('00000000-0000-4000-8000-000000003004', '${WORKSPACE_USER_ID}', 'TRK-CANCEL', 'TRKCANCEL', NULL, 'pending'),
        ('00000000-0000-4000-8000-000000003005', '${WORKSPACE_USER_ID}', 'TRK-SHIPPED', 'TRKSHIPPED', '${yesterday}', 'uploaded');
    `)

    // GET cache must include only TRK-PREP and TRK-YEST-READY (excluding held, cancelled, shipped)
    const getRes = await scanGet()
    expect(getRes.status).toBe(200)
    const getBody = await getRes.json()
    const trackings = getBody.shipments.map((s: { trackingNumber: string }) => s.trackingNumber).sort()
    expect(trackings).toEqual(['TRK-PREP', 'TRK-YEST-READY'])
    expect(getBody.readyPendingCount).toBe(1)

    // POST /api/shipping/upload with empty body must include yesterday's ready+pending order!
    const uploadRes = await uploadPost(
      new NextRequest('http://localhost/api/shipping/upload', { method: 'POST' }),
    )
    expect(uploadRes.status).toBe(200)
    const uploadBody = await uploadRes.json()
    expect(uploadBody.uploaded).toBe(1)
    expect(uploadBody.results[0].trackingNumber).toBe('TRK-YEST-READY')
  })

  it('calls lockOrderItemsForOrders BEFORE deductForOrder inside markShipmentUploadedAndOrderShipped', async () => {
    const callOrder: string[] = []
    mocks.lockOrderItemsForOrders.mockImplementation(async () => {
      callOrder.push('lock')
      return 1
    })
    mocks.deductForOrder.mockImplementation(async () => {
      callOrder.push('deduct')
    })

    const orderId = '00000000-0000-4000-8000-000000004001'
    const shipmentId = '00000000-0000-4000-8000-000000005001'
    await client.exec(`
      INSERT INTO orders (id, internal_no, user_id, marketplace_id, marketplace_order_id, status)
      VALUES ('${orderId}', 'INT-LOCK', '${WORKSPACE_USER_ID}', 'coupang', 'CP-LOCK-1', 'ready');

      INSERT INTO shipments (id, order_id, user_id, tracking_number, normalized_tracking_number, upload_status)
      VALUES ('${shipmentId}', '${orderId}', '${WORKSPACE_USER_ID}', 'TRK-LOCK-1', 'TRKLOCK1', 'uploading');
    `)

    await markShipmentUploadedAndOrderShipped(shipmentId, orderId, 1)

    expect(mocks.lockOrderItemsForOrders).toHaveBeenCalledTimes(1)
    expect(mocks.lockOrderItemsForOrders).toHaveBeenCalledWith(
      expect.anything(),
      WORKSPACE_USER_ID,
      [orderId],
    )
    expect(mocks.deductForOrder).toHaveBeenCalledTimes(1)
    expect(callOrder).toEqual(['lock', 'deduct'])
  })
})
