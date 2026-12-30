import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: state.authUser }, error: null }),
    },
  }),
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
  getWorkspaceUserId: async () => WORKSPACE_USER_ID,
}))
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}))

import { revalidatePath, revalidateTag } from 'next/cache'
import { POST } from '@/app/api/orders/bulk/mark-external-shipped/route'

const pg = new PGlite()
const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'
const OTHER_USER_ID = '00000000-0000-4000-8000-000000000099'
const SESSION_STAFF_ID = '00000000-0000-4000-8000-000000000002'

const originalEnv = {
  BOT_INGEST_API_TOKEN: process.env.BOT_INGEST_API_TOKEN,
  BOT_INGEST_WORKSPACE_USER_ID: process.env.BOT_INGEST_WORKSPACE_USER_ID,
}

function makeReq(
  body: unknown,
  headers: Record<string, string> = {},
  url = 'http://localhost/api/orders/bulk/mark-external-shipped',
) {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

let internalCounter = 10000000
function nextInternalNo() {
  internalCounter += 1
  return String(internalCounter)
}

async function seedOrder(overrides: {
  id: string
  userId?: string
  marketplaceId?: string
  marketplaceOrderId?: string
  status?: 'new' | 'confirmed' | 'preparing' | 'ready' | 'shipped' | 'delivering' | 'delivered' | 'cancelled'
  isHeld?: boolean
  holdReason?: string | null
  isCopy?: boolean
  mappedAt?: string | null
  rawData?: Record<string, unknown> | null
}) {
  await pg.query(
    `INSERT INTO orders (
      id, internal_no, user_id, marketplace_id, marketplace_order_id,
      status, buyer_name, recipient_name, ordered_at, total_amount,
      is_held, hold_reason, is_copy, mapped_at, raw_data
    ) VALUES (
      $1, $2, $3, $4, $5,
      $6::order_status, '테스트구매자', '테스트수령인', now(), 15000,
      $7, $8, $9, $10::timestamptz, $11::jsonb
    )`,
    [
      overrides.id,
      nextInternalNo(),
      overrides.userId ?? WORKSPACE_USER_ID,
      overrides.marketplaceId ?? 'funtastic-b2b',
      overrides.marketplaceOrderId ?? `ORD-${overrides.id.slice(0, 8)}`,
      overrides.status ?? 'new',
      overrides.isHeld ?? false,
      overrides.holdReason ?? null,
      overrides.isCopy ?? false,
      overrides.mappedAt ?? null,
      overrides.rawData ? JSON.stringify(overrides.rawData) : null,
    ],
  )
}

async function seedOrderItem(params: {
  id: string
  orderId: string
  sku?: string | null
  fulfillmentCode?: string
  lockedComponents?: Record<string, unknown> | null
  lockedAt?: string | null
}) {
  await pg.query(
    `INSERT INTO order_items (
      id, order_id, product_name, option_text, quantity, unit_price,
      sku, sku_multiplier, fulfillment_code, locked_sku, locked_components, locked_at
    ) VALUES (
      $1, $2, '테스트상품', '옵션A', 2, 7500,
      $3, 1, $4, $3, $5::jsonb, $6::timestamptz
    )`,
    [
      params.id,
      params.orderId,
      params.sku ?? 'SKU-001',
      params.fulfillmentCode ?? 'normal',
      params.lockedComponents ? JSON.stringify(params.lockedComponents) : null,
      params.lockedAt ?? null,
    ],
  )
}

beforeAll(async () => {
  state.db = drizzle(pg, { schema })
  await pg.exec(`
    CREATE TYPE order_status AS ENUM ('new', 'confirmed', 'preparing', 'ready', 'shipped', 'delivering', 'delivered', 'cancelled');
    CREATE TYPE upload_status AS ENUM ('pending', 'uploading', 'uploaded', 'failed', 'confirmed');
    CREATE TYPE user_role AS ENUM ('super_admin', 'admin');

    CREATE TABLE user_profiles (
      id uuid PRIMARY KEY,
      email text NOT NULL,
      role user_role NOT NULL DEFAULT 'admin',
      display_name text,
      deactivated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE marketplace_connections (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      marketplace_id varchar(50) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE products (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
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

    CREATE TABLE order_memos (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      user_id uuid NOT NULL,
      content text NOT NULL,
      memo_type varchar(50) NOT NULL DEFAULT 'general',
      attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE shipments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL REFERENCES orders(id),
      user_id uuid NOT NULL,
      tracking_number varchar(100) NOT NULL,
      normalized_tracking_number varchar(100) NOT NULL DEFAULT '',
      carrier_id varchar(50) NOT NULL,
      carrier_name varchar(100) NOT NULL,
      upload_status upload_status NOT NULL DEFAULT 'pending',
      marketplace_upload_error text,
      upload_attempts integer NOT NULL DEFAULT 0,
      last_upload_at timestamptz,
      shipped_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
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

    CREATE TABLE inventory (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      sku varchar(100) NOT NULL,
      warehouse_zone varchar(50) NOT NULL DEFAULT '1창고',
      quantity integer NOT NULL DEFAULT 100
    );

    CREATE TABLE inventory_history (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      sku varchar(100) NOT NULL,
      delta integer NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    INSERT INTO user_profiles (id, email, role, display_name)
    VALUES ('${WORKSPACE_USER_ID}', 'admin123@funtastic.local', 'super_admin', 'admin123');
  `)
})

beforeEach(async () => {
  vi.clearAllMocks()
  state.authUser = null
  state.allowAccess = true
  state.allowEdit = true
  process.env.BOT_INGEST_API_TOKEN = 'test-bot-secret-token'
  process.env.BOT_INGEST_WORKSPACE_USER_ID = WORKSPACE_USER_ID

  await pg.exec(`
    TRUNCATE order_change_logs, shipments, order_memos, order_items, orders, inventory, inventory_history CASCADE;
  `)
  await pg.query(
    `INSERT INTO inventory (user_id, sku, warehouse_zone, quantity) VALUES ($1, 'SKU-001', '1창고', 100)`,
    [WORKSPACE_USER_ID],
  )
})

afterEach(() => {
  process.env.BOT_INGEST_API_TOKEN = originalEnv.BOT_INGEST_API_TOKEN
  process.env.BOT_INGEST_WORKSPACE_USER_ID = originalEnv.BOT_INGEST_WORKSPACE_USER_ID
})

afterAll(async () => {
  await pg.close()
})

describe('POST /api/orders/bulk/mark-external-shipped', () => {
  it('guarantees zero inventory deduction imports in service and route source files', () => {
    const serviceSource = readFileSync(
      join(process.cwd(), 'src/lib/orders/mark-external-shipped.ts'),
      'utf8',
    )
    const routeSource = readFileSync(
      join(process.cwd(), 'src/app/api/orders/bulk/mark-external-shipped/route.ts'),
      'utf8',
    )
    for (const src of [serviceSource, routeSource]) {
      expect(src).not.toMatch(/from\s+['"]@\/lib\/inventory/)
      expect(src).not.toMatch(/\bdeductForOrder\s*\(/)
      expect(src).not.toMatch(/\brestoreForOrder\s*\(/)
      expect(src).not.toMatch(/\badjustStockInTransaction\s*\(/)
    }
  })

  it('returns HTTP 401 JSON when unauthenticated (even with empty body) and rejects invalid bot tokens', async () => {
    const unauthRes = await POST(makeReq({}))
    expect(unauthRes.status).toBe(401)
    const unauthJson = await unauthRes.json()
    expect(unauthJson.error).toBeTruthy()

    const badTokenRes = await POST(
      makeReq(
        { skipInventoryDeduction: true, items: [{ orderId: '00000000-0000-4000-8000-000000000010' }] },
        { authorization: 'Bearer wrong-token' },
      ),
    )
    expect(badTokenRes.status).toBe(401)
  })

  it('rejects requests where skipInventoryDeduction is false or omitted with HTTP 400', async () => {
    const orderId = '00000000-0000-4000-8000-000000000010'
    await seedOrder({ id: orderId, status: 'new' })

    const omittedRes = await POST(
      makeReq(
        { dryRun: false, items: [{ orderId }] },
        { authorization: 'Bearer test-bot-secret-token' },
      ),
    )
    expect(omittedRes.status).toBe(400)

    const falseRes = await POST(
      makeReq(
        { dryRun: false, skipInventoryDeduction: false, items: [{ orderId }] },
        { 'x-bot-token': 'test-bot-secret-token' },
      ),
    )
    expect(falseRes.status).toBe(400)

    // Batch bounds: empty and > 500
    const emptyRes = await POST(
      makeReq(
        { dryRun: true, skipInventoryDeduction: true, items: [] },
        { authorization: 'Bearer test-bot-secret-token' },
      ),
    )
    expect(emptyRes.status).toBe(400)

    const tooManyRes = await POST(
      makeReq(
        {
          dryRun: true,
          skipInventoryDeduction: true,
          items: Array.from({ length: 501 }, () => ({ orderId })),
        },
        { authorization: 'Bearer test-bot-secret-token' },
      ),
    )
    expect(tooManyRes.status).toBe(400)

    const afterOrder = await pg.query<{ status: string }>('SELECT status FROM orders WHERE id = $1', [orderId])
    expect(afterOrder.rows[0].status).toBe('new')
  })

  it('supports session auth with /orders permission check and blocks read-only session on dryRun=false', async () => {
    const orderId = '00000000-0000-4000-8000-000000000011'
    await seedOrder({ id: orderId, status: 'confirmed' })

    state.authUser = { id: SESSION_STAFF_ID }
    state.allowEdit = false

    // Read-only user blocked on write
    const forbiddenWrite = await POST(
      makeReq({
        dryRun: false,
        skipInventoryDeduction: true,
        items: [{ orderId, targetStatus: 'shipped' }],
      }),
    )
    expect(forbiddenWrite.status).toBe(403)

    // Read-only user allowed on dryRun
    const allowedDryRun = await POST(
      makeReq({
        dryRun: true,
        skipInventoryDeduction: true,
        items: [{ orderId, targetStatus: 'shipped' }],
      }),
    )
    expect(allowedDryRun.status).toBe(200)

    // Editable session user allowed on write and actorId logged
    state.allowEdit = true
    const writeRes = await POST(
      makeReq({
        dryRun: false,
        skipInventoryDeduction: true,
        source: 'admin-ui',
        reason: '관리자 수동 동기화',
        items: [{ orderId, targetStatus: 'shipped' }],
      }),
    )
    expect(writeRes.status).toBe(200)
    const logs = await pg.query<{ actor_id: string | null; metadata: Record<string, unknown> }>(
      'SELECT actor_id, metadata FROM order_change_logs WHERE order_id = $1',
      [orderId],
    )
    expect(logs.rows).toHaveLength(1)
    expect(logs.rows[0].actor_id).toBe(SESSION_STAFF_ID)
    expect(logs.rows[0].metadata).toMatchObject({
      source: 'admin-ui',
      skipInventoryDeduction: true,
      authType: 'session',
    })
  })

  it('transitions active statuses to shipped and cancelled with zero inventory mutation, preserves items/memos/gifts, and skips terminal rows', async () => {
    const oNew = '00000000-0000-4000-8000-000000000101'
    const oConfirmed = '00000000-0000-4000-8000-000000000102'
    const oPreparing = '00000000-0000-4000-8000-000000000103'
    const oReady = '00000000-0000-4000-8000-000000000104'
    const oCancelTarget = '00000000-0000-4000-8000-000000000105'
    const oAlreadyShipped = '00000000-0000-4000-8000-000000000106'
    const oAlreadyDelivered = '00000000-0000-4000-8000-000000000107'
    const oAlreadyCancelled = '00000000-0000-4000-8000-000000000108'
    const oOtherWorkspace = '00000000-0000-4000-8000-000000000109'

    await seedOrder({ id: oNew, status: 'new', mappedAt: '2026-12-28T00:00:00Z' })
    await seedOrder({ id: oConfirmed, status: 'confirmed' })
    await seedOrder({ id: oPreparing, status: 'preparing' })
    await seedOrder({ id: oReady, status: 'ready' })
    await seedOrder({ id: oCancelTarget, status: 'new' })
    await seedOrder({ id: oAlreadyShipped, status: 'shipped' })
    await seedOrder({ id: oAlreadyDelivered, status: 'delivered' })
    await seedOrder({ id: oAlreadyCancelled, status: 'cancelled' })
    await seedOrder({ id: oOtherWorkspace, userId: OTHER_USER_ID, status: 'new' })

    const lockedSnapshot = {
      version: 1,
      components: [{ sku: 'SKU-001', quantity: 2, productName: '테스트상품', optionName: '옵션A' }],
    }
    await seedOrderItem({
      id: '00000000-0000-4000-8000-000000000201',
      orderId: oNew,
      sku: 'SKU-001',
      lockedComponents: lockedSnapshot,
      lockedAt: '2026-12-28T00:00:00Z',
    })
    await seedOrderItem({
      id: '00000000-0000-4000-8000-000000000202',
      orderId: oNew,
      sku: 'GIFT-001',
      fulfillmentCode: 'gift',
    })
    await pg.query(
      `INSERT INTO order_memos (order_id, user_id, content) VALUES ($1, $2, '보존되어야 하는 메모')`,
      [oNew, WORKSPACE_USER_ID],
    )

    const res = await POST(
      makeReq(
        {
          dryRun: false,
          skipInventoryDeduction: true,
          source: 'sabangnet-sync',
          reason: '사방넷 기출고·취소 동기화 (재고 차감 제외)',
          includeSetSourceParents: true,
          items: [
            {
              orderId: oNew,
              targetStatus: 'shipped',
              carrierId: 'cj-logistics',
              carrierName: 'CJ대한통운',
              trackingNumber: '6021-2345-6789',
              shippedAt: '2026-12-29T10:00:00+09:00',
            },
            // Duplicate orderId in same request -> safely skipped
            {
              orderId: oNew,
              targetStatus: 'shipped',
              carrierId: 'cj-logistics',
              trackingNumber: '6021-2345-6789',
            },
            { orderId: oConfirmed, targetStatus: 'shipped' },
            { orderId: oPreparing, targetStatus: 'shipped' },
            { orderId: oReady, targetStatus: 'shipped' },
            {
              orderId: oCancelTarget,
              targetStatus: 'cancelled',
              trackingNumber: '999999999', // must be ignored on cancelled
            },
            { orderId: oAlreadyShipped, targetStatus: 'shipped', trackingNumber: '111111111' },
            { orderId: oAlreadyDelivered, targetStatus: 'shipped' },
            { orderId: oAlreadyCancelled, targetStatus: 'cancelled' },
            { orderId: oOtherWorkspace, targetStatus: 'shipped' },
          ],
        },
        {
          authorization: 'Bearer test-bot-secret-token',
          'x-bot-id': 'sabangnet-sync-bot',
        },
      ),
    )

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.dryRun).toBe(false)
    expect(body.skipInventoryDeduction).toBe(true)
    expect(body.summary).toMatchObject({
      received: 10,
      uniqueOrderIds: 9,
      updated: 5,
      updatedParents: 0,
      shipmentsUpserted: 1,
      skipped: 4, // 1 duplicate + 3 terminal
      errors: 1, // other workspace order -> NOT_FOUND
      inventoryDeductions: 0,
    })
    expect(body.errors).toEqual([
      expect.objectContaining({ orderId: oOtherWorkspace, code: 'NOT_FOUND' }),
    ])

    // Inventory untouched!
    const inv = await pg.query<{ quantity: number }>(`SELECT quantity FROM inventory WHERE sku = 'SKU-001'`)
    expect(inv.rows[0].quantity).toBe(100)
    const invHist = await pg.query<{ count: string }>('SELECT count(*) FROM inventory_history')
    expect(Number(invHist.rows[0].count)).toBe(0)

    // Other workspace order completely untouched!
    const otherOrder = await pg.query<{ status: string }>('SELECT status FROM orders WHERE id = $1', [oOtherWorkspace])
    expect(otherOrder.rows[0].status).toBe('new')

    // Preserved locked_components, gift item, and memo on oNew
    const itemsAfter = await pg.query<{ fulfillment_code: string; locked_components: unknown }>(
      'SELECT fulfillment_code, locked_components FROM order_items WHERE order_id = $1 ORDER BY id',
      [oNew],
    )
    expect(itemsAfter.rows).toHaveLength(2)
    expect(itemsAfter.rows[0].locked_components).toEqual(lockedSnapshot)
    expect(itemsAfter.rows[1].fulfillment_code).toBe('gift')
    const memosAfter = await pg.query<{ content: string }>('SELECT content FROM order_memos WHERE order_id = $1', [oNew])
    expect(memosAfter.rows[0].content).toBe('보존되어야 하는 메모')

    // Shipment created with uploadStatus='uploaded' (never 'pending'), normalized tracking, carrierId='CJGLS'
    const ships = await pg.query<{
      order_id: string
      tracking_number: string
      normalized_tracking_number: string
      carrier_id: string
      carrier_name: string
      upload_status: string
      shipped_at: Date | null
      last_upload_at: Date | null
    }>('SELECT * FROM shipments')
    expect(ships.rows).toHaveLength(1)
    expect(ships.rows[0]).toMatchObject({
      order_id: oNew,
      tracking_number: '6021-2345-6789',
      normalized_tracking_number: '602123456789',
      carrier_id: 'CJGLS',
      carrier_name: 'CJ대한통운',
      upload_status: 'uploaded',
    })
    expect(ships.rows[0].shipped_at).not.toBeNull()
    expect(ships.rows[0].last_upload_at).not.toBeNull()

    // Audit logs recorded cleanly with botId and skipInventoryDeduction: true
    const logs = await pg.query<{ order_id: string; action: string; actor_id: string | null; metadata: Record<string, unknown> }>(
      'SELECT order_id, action, actor_id, metadata FROM order_change_logs ORDER BY order_id',
    )
    expect(logs.rows).toHaveLength(5)
    expect(logs.rows.every((row) => row.actor_id === null)).toBe(true)
    expect(logs.rows.find((row) => row.order_id === oNew)?.action).toBe('status.external_shipped')
    expect(logs.rows.find((row) => row.order_id === oCancelTarget)?.action).toBe('status.external_cancelled')
    expect(logs.rows[0].metadata).toMatchObject({
      source: 'sabangnet-sync',
      skipInventoryDeduction: true,
      botId: 'sabangnet-sync-bot',
    })

    // Cache invalidation invoked
    expect(revalidateTag).toHaveBeenCalledWith('orders', 'max')
    expect(revalidatePath).toHaveBeenCalledWith('/orders')
    expect(revalidatePath).toHaveBeenCalledWith('/analytics')
  })

  it('upserts shipments idempotently with uploadStatus=uploaded and never downgrades existing uploaded/confirmed rows to pending', async () => {
    const oPendingShip = '00000000-0000-4000-8000-000000000301'
    const oConfirmedShip = '00000000-0000-4000-8000-000000000302'
    await seedOrder({ id: oPendingShip, status: 'preparing' })
    await seedOrder({ id: oConfirmedShip, status: 'ready' })

    // Existing pending shipment (e.g., local invoice uploaded before Sabangnet sync)
    await pg.query(
      `INSERT INTO shipments (order_id, user_id, tracking_number, normalized_tracking_number, carrier_id, carrier_name, upload_status)
       VALUES ($1, $2, '602-111-222', '602111222', 'CJGLS', 'CJ대한통운', 'pending')`,
      [oPendingShip, WORKSPACE_USER_ID],
    )
    // Existing confirmed shipment
    await pg.query(
      `INSERT INTO shipments (order_id, user_id, tracking_number, normalized_tracking_number, carrier_id, carrier_name, upload_status)
       VALUES ($1, $2, '602-333-444', '602333444', 'CJGLS', 'CJ대한통운', 'confirmed')`,
      [oConfirmedShip, WORKSPACE_USER_ID],
    )

    const res = await POST(
      makeReq(
        {
          dryRun: false,
          skipInventoryDeduction: true,
          source: 'sabangnet-sync',
          items: [
            {
              orderId: oPendingShip,
              targetStatus: 'shipped',
              carrierId: 'CJGLS',
              trackingNumber: '602111222',
              shippedAt: '2026-12-29',
            },
            {
              orderId: oConfirmedShip,
              targetStatus: 'shipped',
              carrierId: 'CJGLS',
              trackingNumber: '602333444',
              shippedAt: '2026-12-29',
            },
          ],
        },
        { 'x-bot-token': 'test-bot-secret-token' },
      ),
    )

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.summary).toMatchObject({ updated: 2, shipmentsUpserted: 2 })
    expect(body.items[0]).toMatchObject({ shipmentAction: 'updated', uploadStatus: 'uploaded' })
    expect(body.items[1]).toMatchObject({ shipmentAction: 'updated', uploadStatus: 'confirmed' })

    const ships = await pg.query<{ order_id: string; upload_status: string }>(
      'SELECT order_id, upload_status FROM shipments ORDER BY order_id',
    )
    // No duplicate rows created!
    expect(ships.rows).toHaveLength(2)
    expect(ships.rows).toEqual([
      { order_id: oPendingShip, upload_status: 'uploaded' },
      { order_id: oConfirmedShip, upload_status: 'confirmed' },
    ])

    // Re-running the exact same payload is 100% idempotent (skipped as ALREADY_TERMINAL, 0 mutations)
    const replayRes = await POST(
      makeReq(
        {
          dryRun: false,
          skipInventoryDeduction: true,
          source: 'sabangnet-sync',
          items: [
            { orderId: oPendingShip, targetStatus: 'shipped', trackingNumber: '602111222' },
            { orderId: oConfirmedShip, targetStatus: 'shipped', trackingNumber: '602333444' },
          ],
        },
        { 'x-bot-token': 'test-bot-secret-token' },
      ),
    )
    const replayBody = await replayRes.json()
    expect(replayBody.summary).toMatchObject({ updated: 0, shipmentsUpserted: 0, skipped: 2, errors: 0 })
  })

  it('auto-transitions set source parent ONLY when all children become terminal (across chunks, cancelled, and partial-active hold)', async () => {
    const parentShip = '00000000-0000-4000-8000-000000000400'
    const childShipA = '00000000-0000-4000-8000-000000000401'
    const childShipB = '00000000-0000-4000-8000-000000000402'

    const parentCancel = '00000000-0000-4000-8000-000000000500'
    const childCancelA = '00000000-0000-4000-8000-000000000501'
    const childCancelB = '00000000-0000-4000-8000-000000000502'

    // Seed set 1 (shipped across 2 chunks)
    await seedOrder({
      id: parentShip,
      status: 'new',
      isHeld: true,
      holdReason: '세트 분리 원본 보존',
      rawData: {
        setSplit: { mode: 'mapped-snapshot', role: 'source-parent', sourceOrderId: parentShip },
        preMappingSetSplit: {
          version: 1,
          role: 'source-parent',
          sourceOrderId: parentShip,
          childOrderIds: [childShipA, childShipB],
        },
      },
    })
    for (const childId of [childShipA, childShipB]) {
      await seedOrder({
        id: childId,
        status: 'new',
        isCopy: true,
        rawData: {
          setSplit: { mode: 'mapped-snapshot', role: 'component', sourceOrderId: parentShip },
          preMappingSetSplit: { version: 1, role: 'component', sourceOrderId: parentShip },
        },
      })
    }

    // Seed set 2 (all children cancelled)
    await seedOrder({
      id: parentCancel,
      status: 'new',
      isHeld: true,
      holdReason: '세트 분리 원본 보존',
      rawData: {
        preMappingSetSplit: {
          version: 1,
          role: 'source-parent',
          sourceOrderId: parentCancel,
          childOrderIds: [childCancelA, childCancelB],
        },
      },
    })
    for (const childId of [childCancelA, childCancelB]) {
      await seedOrder({
        id: childId,
        status: 'new',
        isCopy: true,
        rawData: {
          preMappingSetSplit: { version: 1, role: 'component', sourceOrderId: parentCancel },
        },
      })
    }

    // Chunk 1: only childShipA is shipped (childShipB still 'new') -> parentShip MUST NOT transition!
    const chunk1Res = await POST(
      makeReq(
        {
          dryRun: false,
          skipInventoryDeduction: true,
          includeSetSourceParents: true,
          items: [
            { orderId: childShipA, targetStatus: 'shipped', carrierId: 'CJGLS', trackingNumber: '6020001' },
            // Even if caller explicitly includes parentShip while childShipB is active, parentShip must stay 'new'!
            { orderId: parentShip, targetStatus: 'shipped' },
          ],
        },
        { authorization: 'Bearer test-bot-secret-token' },
      ),
    )
    const chunk1Body = await chunk1Res.json()
    expect(chunk1Body.summary).toMatchObject({ updated: 1, updatedParents: 0, skipped: 1 })
    expect(chunk1Body.items[1]).toMatchObject({
      orderId: parentShip,
      outcome: 'skipped',
      code: 'SET_PARENT_HAS_ACTIVE_CHILDREN',
    })
    const parentAfterChunk1 = await pg.query<{ status: string; is_held: boolean }>(
      'SELECT status, is_held FROM orders WHERE id = $1',
      [parentShip],
    )
    expect(parentAfterChunk1.rows[0]).toEqual({ status: 'new', is_held: true })

    // Chunk 2: childShipB ships -> now ALL children of parentShip are shipped -> parentShip auto-transitions to 'shipped'!
    // Also cancel both children of parentCancel -> parentCancel auto-transitions to 'cancelled'!
    const chunk2Res = await POST(
      makeReq(
        {
          dryRun: false,
          skipInventoryDeduction: true,
          includeSetSourceParents: true,
          items: [
            { orderId: childShipB, targetStatus: 'shipped', carrierId: 'CJGLS', trackingNumber: '6020002' },
            { orderId: childCancelA, targetStatus: 'cancelled' },
            { orderId: childCancelB, targetStatus: 'cancelled' },
          ],
        },
        { authorization: 'Bearer test-bot-secret-token' },
      ),
    )
    const chunk2Body = await chunk2Res.json()
    expect(chunk2Body.summary).toMatchObject({
      updated: 3,
      updatedParents: 2,
      shipmentsUpserted: 1, // only childShipB; parentShip does NOT get duplicate shipment
      inventoryDeductions: 0,
    })
    expect(chunk2Body.updatedParentOrderIds).toEqual([parentShip, parentCancel])

    const parentsAfter = await pg.query<{ id: string; status: string; is_held: boolean; hold_reason: string | null }>(
      'SELECT id, status, is_held, hold_reason FROM orders WHERE id IN ($1, $2) ORDER BY id',
      [parentShip, parentCancel],
    )
    expect(parentsAfter.rows).toEqual([
      { id: parentShip, status: 'shipped', is_held: true, hold_reason: '세트 분리 원본 보존' },
      { id: parentCancel, status: 'cancelled', is_held: true, hold_reason: '세트 분리 원본 보존' },
    ])

    // Confirm parentShip has 0 shipments of its own
    const parentShips = await pg.query('SELECT * FROM shipments WHERE order_id = $1', [parentShip])
    expect(parentShips.rows).toHaveLength(0)
  })

  it('performs zero DB writes and returns accurate dryRun preview counts including wouldUpdateParents', async () => {
    const parentId = '00000000-0000-4000-8000-000000000600'
    const childId = '00000000-0000-4000-8000-000000000601'
    const activeOrderId = '00000000-0000-4000-8000-000000000602'
    const terminalOrderId = '00000000-0000-4000-8000-000000000603'
    const missingOrderId = '00000000-0000-4000-8000-000000000699'

    await seedOrder({
      id: parentId,
      status: 'new',
      isHeld: true,
      holdReason: '세트 분리 원본 보존',
      rawData: {
        preMappingSetSplit: {
          version: 1,
          role: 'source-parent',
          sourceOrderId: parentId,
          childOrderIds: [childId],
        },
      },
    })
    await seedOrder({
      id: childId,
      status: 'new',
      isCopy: true,
      rawData: {
        preMappingSetSplit: { version: 1, role: 'component', sourceOrderId: parentId },
      },
    })
    await seedOrder({ id: activeOrderId, status: 'confirmed' })
    await seedOrder({ id: terminalOrderId, status: 'shipped' })

    const res = await POST(
      makeReq(
        {
          dryRun: true,
          skipInventoryDeduction: true,
          source: 'sabangnet-sync',
          includeSetSourceParents: true,
          items: [
            { orderId: childId, targetStatus: 'shipped', carrierId: 'CJGLS', trackingNumber: '602999' },
            { orderId: activeOrderId, targetStatus: 'cancelled' },
            { orderId: terminalOrderId, targetStatus: 'shipped' },
            { orderId: missingOrderId, targetStatus: 'shipped' },
          ],
        },
        { authorization: 'Bearer test-bot-secret-token' },
      ),
    )

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.dryRun).toBe(true)
    expect(body.summary).toMatchObject({
      received: 4,
      uniqueOrderIds: 4,
      updated: 0,
      updatedParents: 0,
      wouldUpdate: 2,
      wouldUpdateParents: 1,
      shipmentsUpserted: 0,
      wouldUpsertShipments: 1,
      skipped: 1,
      errors: 1,
      inventoryDeductions: 0,
    })
    expect(body.updatedParentOrderIds).toEqual([])
    expect(body.wouldUpdateParentOrderIds).toEqual([parentId])

    // Zero writes to orders, shipments, order_change_logs, inventory
    const statuses = await pg.query<{ id: string; status: string }>(
      'SELECT id, status FROM orders ORDER BY id',
    )
    expect(statuses.rows).toEqual([
      { id: parentId, status: 'new' },
      { id: childId, status: 'new' },
      { id: activeOrderId, status: 'confirmed' },
      { id: terminalOrderId, status: 'shipped' },
    ])
    expect(Number((await pg.query<{ count: string }>('SELECT count(*) FROM shipments')).rows[0].count)).toBe(0)
    expect(Number((await pg.query<{ count: string }>('SELECT count(*) FROM order_change_logs')).rows[0].count)).toBe(0)
    expect(revalidatePath).not.toHaveBeenCalled()
    expect(revalidateTag).not.toHaveBeenCalled()
  })

  it('respects includeSetSourceParents=false and rejects conflicting duplicate orderIds in one batch', async () => {
    const parentId = '00000000-0000-4000-8000-000000000700'
    const childId = '00000000-0000-4000-8000-000000000701'
    const conflictId = '00000000-0000-4000-8000-000000000702'

    await seedOrder({
      id: parentId,
      status: 'new',
      isHeld: true,
      holdReason: '세트 분리 원본 보존',
      rawData: {
        preMappingSetSplit: {
          version: 1,
          role: 'source-parent',
          sourceOrderId: parentId,
          childOrderIds: [childId],
        },
      },
    })
    await seedOrder({
      id: childId,
      status: 'new',
      isCopy: true,
      rawData: {
        preMappingSetSplit: { version: 1, role: 'component', sourceOrderId: parentId },
      },
    })
    await seedOrder({ id: conflictId, status: 'new' })

    const res = await POST(
      makeReq(
        {
          dryRun: false,
          skipInventoryDeduction: true,
          includeSetSourceParents: false,
          items: [
            { orderId: childId, targetStatus: 'shipped' },
            { orderId: parentId, targetStatus: 'shipped' },
            { orderId: conflictId, targetStatus: 'shipped' },
            { orderId: conflictId, targetStatus: 'cancelled' },
          ],
        },
        { authorization: 'Bearer test-bot-secret-token' },
      ),
    )

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.summary).toMatchObject({
      updated: 1,
      updatedParents: 0,
      skipped: 1,
      errors: 2,
    })
    expect(body.items[1]).toMatchObject({
      orderId: parentId,
      outcome: 'skipped',
      code: 'SET_SOURCE_PARENT_EXCLUDED',
    })

    const rows = await pg.query<{ id: string; status: string }>('SELECT id, status FROM orders ORDER BY id')
    expect(rows.rows).toEqual([
      { id: parentId, status: 'new' },
      { id: childId, status: 'shipped' },
      { id: conflictId, status: 'new' },
    ])
  })
})
