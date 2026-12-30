import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'

const WORKSPACE_A = '00000000-0000-4000-8000-000000000001'
const WORKSPACE_B = '00000000-0000-4000-8000-000000000002'
const ORDER_A_ID = '00000000-0000-4000-8000-000000000501'

const state = vi.hoisted(() => ({
  db: null as unknown,
  workspace: '00000000-0000-4000-8000-000000000001',
  allowedMenus: ['/cs'] as string[] | null,
}))

vi.mock('@/lib/db', () => ({ get db() { return state.db } }))
vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'actor-1' } } }) },
  }),
}))
vi.mock('@/lib/auth/menu-access', () => ({
  getUserMenuAccess: async () => ({
    superAdmin: false,
    allowedMenus: state.allowedMenus,
  }),
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async () => state.workspace,
}))

import { GET } from './route'

const client = new PGlite()

beforeAll(async () => {
  await client.exec(`
    CREATE TABLE orders (
      id uuid PRIMARY KEY,
      internal_no text NOT NULL,
      user_id uuid NOT NULL,
      marketplace_id text NOT NULL,
      marketplace_order_id text NOT NULL,
      status text NOT NULL,
      marketplace_status text,
      ordered_at timestamptz NOT NULL DEFAULT now(),
      total_amount numeric NOT NULL DEFAULT 0,
      shipping_fee numeric,
      buyer_name text NOT NULL,
      recipient_name text NOT NULL,
      delivery_message text,
      logistics_message text,
      is_held boolean NOT NULL DEFAULT false,
      hold_reason text
    );
    CREATE TABLE order_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL,
      product_name text NOT NULL,
      option_text text,
      quantity integer NOT NULL,
      unit_price numeric NOT NULL DEFAULT 0,
      sku text,
      locked_product_name text,
      locked_option_name text,
      locked_quantity integer,
      locked_sku text
    );
    CREATE TABLE shipments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL,
      user_id uuid NOT NULL,
      carrier_name text NOT NULL,
      tracking_number text NOT NULL,
      upload_status text NOT NULL,
      shipped_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE claims (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid,
      user_id uuid NOT NULL,
      claim_type text NOT NULL,
      claim_status text NOT NULL,
      reason text,
      raw_data jsonb,
      requested_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE order_memos (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL,
      user_id uuid NOT NULL,
      memo_type text NOT NULL,
      content text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `)
  state.db = drizzle(client)
})

beforeEach(async () => {
  state.workspace = WORKSPACE_A
  state.allowedMenus = ['/cs']
  await client.exec(`
    TRUNCATE order_memos, claims, shipments, order_items, orders RESTART IDENTITY;
    INSERT INTO orders (id, internal_no, user_id, marketplace_id, marketplace_order_id, status, marketplace_status, total_amount, shipping_fee, buyer_name, recipient_name, delivery_message)
    VALUES ('${ORDER_A_ID}', 'INT-501', '${WORKSPACE_A}', 'ohouse', 'OH-501', 'shipped', '배송중', 29800, 3000, '구매자A', '수령인A', '경비실 보관');

    INSERT INTO order_items (order_id, product_name, option_text, quantity, unit_price, sku, locked_sku, locked_quantity)
    VALUES ('${ORDER_A_ID}', '접이식 선반', '화이트', 1, 26800, 'SKU-SHELF-W', 'SKU-SHELF-W', 1);

    INSERT INTO shipments (order_id, user_id, carrier_name, tracking_number, upload_status, shipped_at)
    VALUES ('${ORDER_A_ID}', '${WORKSPACE_A}', 'CJ대한통운', '695555111222', 'uploaded', now());
  `)
})

afterAll(async () => {
  await client.close()
})

describe('GET /api/cs/orders/[id]/summary', () => {
  it('returns compact order summary for CS menu users and enforces menu + workspace isolation', async () => {
    const okRes = await GET(new NextRequest(`http://localhost/api/cs/orders/${ORDER_A_ID}/summary`), {
      params: Promise.resolve({ id: ORDER_A_ID }),
    })
    expect(okRes.status).toBe(200)
    const body = await okRes.json()
    expect(body.order).toMatchObject({
      id: ORDER_A_ID,
      marketplaceOrderId: 'OH-501',
      statusLabel: '출고완료',
      totalAmount: 29800,
      deliveryMessage: '경비실 보관',
    })
    expect(body.order.items[0]).toMatchObject({ sku: 'SKU-SHELF-W', quantity: 1 })
    expect(body.order.shipments[0]).toMatchObject({ trackingNumber: '695555111222' })

    // Invalid UUID -> 400
    const badRes = await GET(new NextRequest('http://localhost/api/cs/orders/not-a-uuid/summary'), {
      params: Promise.resolve({ id: 'not-a-uuid' }),
    })
    expect(badRes.status).toBe(400)

    // Unrelated menu -> 403
    state.allowedMenus = ['/purchasing/orders']
    const forbiddenRes = await GET(
      new NextRequest(`http://localhost/api/cs/orders/${ORDER_A_ID}/summary`),
      { params: Promise.resolve({ id: ORDER_A_ID }) },
    )
    expect(forbiddenRes.status).toBe(403)

    // Different workspace -> 404
    state.allowedMenus = ['/cs/inquiries']
    state.workspace = WORKSPACE_B
    const crossWorkspaceRes = await GET(
      new NextRequest(`http://localhost/api/cs/orders/${ORDER_A_ID}/summary`),
      { params: Promise.resolve({ id: ORDER_A_ID }) },
    )
    expect(crossWorkspaceRes.status).toBe(404)
  })
})
