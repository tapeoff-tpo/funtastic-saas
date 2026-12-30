import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'
const ACTOR_USER_ID = '00000000-0000-4000-8000-000000000010'
const ORDER_ID = '00000000-0000-4000-8000-000000000100'
const CLAIM_ORDERLESS_ID = '00000000-0000-4000-8000-000000000201'
const CLAIM_LINKED_RETURN_ID = '00000000-0000-4000-8000-000000000202'
const CLAIM_LINKED_EXCHANGE_ID = '00000000-0000-4000-8000-000000000203'
const CLAIM_CANCEL_ID = '00000000-0000-4000-8000-000000000204'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/db', () => ({ get db() { return state.db } }))
vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: ACTOR_USER_ID } } }) },
  }),
}))
vi.mock('@/lib/auth/menu-access', () => ({
  getUserMenuAccess: async () => ({ superAdmin: true, allowedMenus: null }),
  assertMenuEdit: async () => undefined,
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async () => WORKSPACE_USER_ID,
}))
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
}))

import { GET as getInspectionRoute, POST as postInspectionRoute } from '@/app/api/claims/[id]/inspection/route'
import { PATCH as patchClaimRoute } from '@/app/api/claims/[id]/route'
import { GET as mobileLookupRoute } from '@/app/api/mobile/inspection/lookup/route'
import {
  INSPECTION_REQUIRED_CODE,
  INSPECTION_REQUIRED_MESSAGE,
  validateClaimInspectionInput,
} from './claim-inspection'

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
      is_held boolean NOT NULL DEFAULT false,
      hold_reason text,
      held_at timestamptz,
      logistics_message text,
      delivery_message text,
      buyer_name text NOT NULL DEFAULT '구매자',
      recipient_name text NOT NULL DEFAULT '수령인',
      recipient_phone text,
      recipient_phone2 text,
      ordered_at timestamptz NOT NULL DEFAULT now(),
      collected_at timestamptz,
      raw_data jsonb,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE order_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL,
      marketplace_item_id text,
      fulfillment_code text,
      product_name text NOT NULL,
      option_text text,
      quantity integer NOT NULL,
      sku text,
      sku_multiplier integer DEFAULT 1,
      locked_sku text,
      locked_quantity integer,
      locked_at timestamptz,
      locked_components jsonb
    );
    CREATE TABLE shipments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL,
      user_id uuid NOT NULL,
      tracking_number text NOT NULL,
      carrier_name text NOT NULL DEFAULT 'CJ대한통운',
      upload_status text NOT NULL DEFAULT 'pending',
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE mapping_codes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      code text NOT NULL,
      is_active boolean NOT NULL DEFAULT true
    );
    CREATE TABLE mapping_sources (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      mapping_code_id uuid NOT NULL,
      marketplace_id text NOT NULL,
      marketplace_product_id text NOT NULL,
      marketplace_option_id text NOT NULL
    );
    CREATE TABLE mapping_components (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      mapping_code_id uuid NOT NULL,
      sku text NOT NULL,
      quantity integer NOT NULL
    );
    CREATE TABLE claims (
      id uuid PRIMARY KEY,
      order_id uuid,
      user_id uuid NOT NULL,
      marketplace_id text NOT NULL,
      marketplace_claim_id text NOT NULL,
      claim_type text NOT NULL,
      claim_status text NOT NULL,
      reason text,
      raw_data jsonb,
      requested_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE inventory (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      sku text NOT NULL,
      product_name text NOT NULL,
      option_name text,
      warehouse_zone text,
      sector_code text,
      packaging_unit text,
      total_stock integer NOT NULL DEFAULT 0,
      reserved_stock integer NOT NULL DEFAULT 0,
      available_stock integer NOT NULL DEFAULT 0,
      defective_stock integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE inventory_history (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      inventory_id uuid NOT NULL,
      user_id uuid NOT NULL,
      adjustment_reason text NOT NULL,
      delta integer NOT NULL,
      previous_total integer NOT NULL,
      new_total integer NOT NULL,
      note text,
      order_id uuid,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE order_memos (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL,
      user_id uuid NOT NULL,
      content text NOT NULL,
      memo_type text NOT NULL DEFAULT 'general',
      attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `)
  state.db = drizzle(client)
})

beforeEach(async () => {
  await client.exec(`
    TRUNCATE order_memos, inventory_history, inventory, claims, shipments, order_items, orders RESTART IDENTITY;
    INSERT INTO orders (id, internal_no, user_id, marketplace_id, marketplace_order_id, status, buyer_name, recipient_name)
    VALUES ('${ORDER_ID}', 'INT-100', '${WORKSPACE_USER_ID}', 'funtastic-b2b', 'ORD-20261226-0020', 'shipped', '테스트구매자', '테스트수령인');

    INSERT INTO order_items (order_id, product_name, option_text, quantity, sku, locked_sku, locked_quantity, locked_at)
    VALUES ('${ORDER_ID}', '리덴 벽걸이 원형 거울', '우드', 2, 'SKU-MIRROR-1', 'SKU-MIRROR-1', 2, now());

    INSERT INTO inventory (user_id, sku, product_name, warehouse_zone, total_stock, reserved_stock, available_stock, defective_stock)
    VALUES ('${WORKSPACE_USER_ID}', 'SKU-MIRROR-1', '리덴 벽걸이 원형 거울', '1창고', 10, 0, 10, 0);

    INSERT INTO claims (id, order_id, user_id, marketplace_id, marketplace_claim_id, claim_type, claim_status, reason, raw_data)
    VALUES
      ('${CLAIM_ORDERLESS_ID}', NULL, '${WORKSPACE_USER_ID}', 'funtastic-b2b', 'return:orderless-1', 'return', 'requested', '거울 기스', '{"marketplaceOrderId":"ORD-20261222-0125","productName":"리덴 벽걸이 원형 거울","buyerName":"에브리홈"}'),
      ('${CLAIM_LINKED_RETURN_ID}', '${ORDER_ID}', '${WORKSPACE_USER_ID}', 'funtastic-b2b', 'return:linked-1', 'return', 'requested', '파손 반품', '{"marketplaceOrderId":"ORD-20261226-0020"}'),
      ('${CLAIM_LINKED_EXCHANGE_ID}', '${ORDER_ID}', '${WORKSPACE_USER_ID}', 'funtastic-b2b', 'exchange:linked-1', 'exchange', 'requested', '오배송 교환', '{"marketplaceOrderId":"ORD-20261226-0020"}'),
      ('${CLAIM_CANCEL_ID}', '${ORDER_ID}', '${WORKSPACE_USER_ID}', 'funtastic-b2b', 'cancel:linked-1', 'cancel', 'requested', '단순 취소', '{"marketplaceOrderId":"ORD-20261226-0020"}');
  `)
})

afterAll(async () => {
  await client.close()
})

describe('claim inspection validation & Aiven URL safety', () => {
  it('blocks data: base64, javascript:, and vbscript: URLs while accepting valid http/https URLs', () => {
    expect(
      validateClaimInspectionInput({
        verdict: 'damaged',
        faultParty: 'carrier',
        memo: '박스 파손',
        photos: ['data:image/jpeg;base64,/9j/4AAQSkZJRg=='],
      }),
    ).toMatchObject({ ok: false })

    expect(
      validateClaimInspectionInput({
        verdict: 'damaged',
        faultParty: 'carrier',
        memo: '박스 파손',
        photos: ['javascript:alert(1)'],
      }),
    ).toMatchObject({ ok: false })

    expect(
      validateClaimInspectionInput({
        verdict: 'damaged',
        faultParty: 'carrier',
        memo: '박스 파손',
        photos: ['vbscript:msgbox(1)'],
      }),
    ).toMatchObject({ ok: false })

    const ok = validateClaimInspectionInput({
      verdict: 'damaged',
      faultParty: 'carrier',
      memo: '모서리 파손 확인',
      photos: ['https://cdn.example.com/inspect/1.jpg', 'http://cdn.example.com/inspect/2.png'],
      inventoryAction: 'restock_defective',
    })
    expect(ok).toMatchObject({
      ok: true,
      value: {
        verdict: 'damaged',
        faultParty: 'carrier',
        memo: '모서리 파손 확인',
        photos: ['https://cdn.example.com/inspect/1.jpg', 'http://cdn.example.com/inspect/2.png'],
        inventoryAction: 'restock_defective',
      },
    })
  })
})

describe('orderless claim inspection, idempotent inventory reflection, and completion gate', () => {
  it('saves and reads structured inspection on an orderless claim (order_id IS NULL) and exposes it to mobile lookup', async () => {
    const saveRes = await postInspectionRoute(
      new NextRequest(`http://localhost/api/claims/${CLAIM_ORDERLESS_ID}/inspection`, {
        method: 'POST',
        body: JSON.stringify({
          verdict: 'defective',
          faultParty: 'seller',
          memo: '거울 표면 기스 실물 확인',
          photos: ['https://cdn.example.com/returns/orderless-1.webp'],
          inventoryAction: 'restock_usable', // orderless must safely default to no_inventory
        }),
      }),
      { params: Promise.resolve({ id: CLAIM_ORDERLESS_ID }) },
    )
    expect(saveRes.status).toBe(200)
    const saved = await saveRes.json()
    expect(saved.claimStatus).toBe('processing')
    expect(saved.inspection).toMatchObject({
      status: 'done',
      verdict: 'defective',
      faultParty: 'seller',
      memo: '거울 표면 기스 실물 확인',
      photos: ['https://cdn.example.com/returns/orderless-1.webp'],
      inventoryAction: 'no_inventory',
      inventoryReflectedAt: null,
      inspectedBy: ACTOR_USER_ID,
    })

    // Re-read via GET /api/claims/[id]/inspection
    const readRes = await getInspectionRoute(
      new NextRequest(`http://localhost/api/claims/${CLAIM_ORDERLESS_ID}/inspection`),
      { params: Promise.resolve({ id: CLAIM_ORDERLESS_ID }) },
    )
    expect(readRes.status).toBe(200)
    const readData = await readRes.json()
    expect(readData.orderId).toBeNull()
    expect(readData.inspection.verdict).toBe('defective')
    expect(readData.inspection.status).toBe('done')

    // Mobile lookup by orderless marketplaceOrderId returns the exact same saved _inspection
    const mobileRes = await mobileLookupRoute(
      new NextRequest('http://localhost/api/mobile/inspection/lookup?q=ORD-20261222-0125'),
    )
    expect(mobileRes.status).toBe(200)
    const mobileData = await mobileRes.json()
    expect(mobileData.order).toBeNull()
    expect(mobileData.standaloneClaim.id).toBe(CLAIM_ORDERLESS_ID)
    expect(mobileData.standaloneClaim.inspection.verdict).toBe('defective')
  })

  it('reflects usable/defective stock once and strictly prevents duplicate restocking on 2nd save', async () => {
    // 1st save: restock_usable (+2 available stock)
    const firstRes = await postInspectionRoute(
      new NextRequest(`http://localhost/api/claims/${CLAIM_LINKED_RETURN_ID}/inspection`, {
        method: 'POST',
        body: JSON.stringify({
          verdict: 'good',
          faultParty: 'customer',
          memo: '미개봉 양품 재입고',
          photos: ['https://cdn.example.com/inspect/good.jpg'],
          inventoryAction: 'restock_usable',
          warehouseZone: '1창고',
          quantities: [
            { sku: 'SKU-MIRROR-1', warehouseZone: '1창고', availableQuantity: 2, defectiveQuantity: 0 },
          ],
        }),
      }),
      { params: Promise.resolve({ id: CLAIM_LINKED_RETURN_ID }) },
    )
    expect(firstRes.status).toBe(200)
    const firstBody = await firstRes.json()
    expect(firstBody.inventoryReflectedNow).toBe(true)
    expect(firstBody.inventoryAlreadyReflected).toBe(false)
    expect(firstBody.inspection.inventoryReflectedAt).toBeTruthy()

    const invAfterFirst = await client.query<{ total_stock: number; available_stock: number; defective_stock: number }>(
      `SELECT total_stock, available_stock, defective_stock FROM inventory WHERE sku = 'SKU-MIRROR-1'`,
    )
    expect(invAfterFirst.rows[0]).toEqual({ total_stock: 12, available_stock: 12, defective_stock: 0 })

    // 2nd save: edit memo & verdict while keeping restock_usable -> MUST NOT increment stock again!
    const secondRes = await postInspectionRoute(
      new NextRequest(`http://localhost/api/claims/${CLAIM_LINKED_RETURN_ID}/inspection`, {
        method: 'POST',
        body: JSON.stringify({
          verdict: 'good',
          faultParty: 'customer',
          memo: '메모 보완 수정 (재고는 중복 반영되면 안됨)',
          photos: ['https://cdn.example.com/inspect/good.jpg'],
          inventoryAction: 'restock_usable',
          warehouseZone: '1창고',
          quantities: [
            { sku: 'SKU-MIRROR-1', warehouseZone: '1창고', availableQuantity: 2, defectiveQuantity: 0 },
          ],
        }),
      }),
      { params: Promise.resolve({ id: CLAIM_LINKED_RETURN_ID }) },
    )
    expect(secondRes.status).toBe(200)
    const secondBody = await secondRes.json()
    expect(secondBody.inventoryReflectedNow).toBe(false)
    expect(secondBody.inventoryAlreadyReflected).toBe(true)
    expect(secondBody.inspection.memo).toBe('메모 보완 수정 (재고는 중복 반영되면 안됨)')

    const invAfterSecond = await client.query<{ total_stock: number; available_stock: number; defective_stock: number }>(
      `SELECT total_stock, available_stock, defective_stock FROM inventory WHERE sku = 'SKU-MIRROR-1'`,
    )
    expect(invAfterSecond.rows[0]).toEqual({ total_stock: 12, available_stock: 12, defective_stock: 0 })

    const historyCount = await client.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM inventory_history`,
    )
    expect(historyCount.rows[0].cnt).toBe(1)

    // Defective restock on exchange claim increments defective_stock once
    const defRes = await postInspectionRoute(
      new NextRequest(`http://localhost/api/claims/${CLAIM_LINKED_EXCHANGE_ID}/inspection`, {
        method: 'POST',
        body: JSON.stringify({
          verdict: 'damaged',
          faultParty: 'carrier',
          memo: '배송 파손 불용 처리',
          photos: [],
          inventoryAction: 'restock_defective',
          warehouseZone: '1창고',
          quantities: [
            { sku: 'SKU-MIRROR-1', warehouseZone: '1창고', availableQuantity: 0, defectiveQuantity: 1 },
          ],
        }),
      }),
      { params: Promise.resolve({ id: CLAIM_LINKED_EXCHANGE_ID }) },
    )
    expect(defRes.status).toBe(200)
    const invAfterDefective = await client.query<{ total_stock: number; available_stock: number; defective_stock: number }>(
      `SELECT total_stock, available_stock, defective_stock FROM inventory WHERE sku = 'SKU-MIRROR-1'`,
    )
    expect(invAfterDefective.rows[0]).toEqual({ total_stock: 13, available_stock: 12, defective_stock: 1 })
  })

  it('enforces inspection completion gate on PATCH /api/claims/[id]: blocks uninspected return/exchange, allows after inspection and allows cancel/rejected/withdrawn', async () => {
    // Uninspected return -> 409 INSPECTION_REQUIRED
    const blockedReturn = await patchClaimRoute(
      new NextRequest(`http://localhost/api/claims/${CLAIM_LINKED_RETURN_ID}`, {
        method: 'PATCH',
        body: JSON.stringify({ claimStatus: 'completed' }),
      }),
      { params: Promise.resolve({ id: CLAIM_LINKED_RETURN_ID }) },
    )
    expect(blockedReturn.status).toBe(409)
    expect(await blockedReturn.json()).toEqual({
      error: INSPECTION_REQUIRED_MESSAGE,
      code: INSPECTION_REQUIRED_CODE,
    })

    // Uninspected exchange -> 409 INSPECTION_REQUIRED
    const blockedExchange = await patchClaimRoute(
      new NextRequest(`http://localhost/api/claims/${CLAIM_LINKED_EXCHANGE_ID}`, {
        method: 'PATCH',
        body: JSON.stringify({ claimStatus: 'completed' }),
      }),
      { params: Promise.resolve({ id: CLAIM_LINKED_EXCHANGE_ID }) },
    )
    expect(blockedExchange.status).toBe(409)

    // Cancel claim -> allowed without inspection
    const cancelRes = await patchClaimRoute(
      new NextRequest(`http://localhost/api/claims/${CLAIM_CANCEL_ID}`, {
        method: 'PATCH',
        body: JSON.stringify({ claimStatus: 'completed' }),
      }),
      { params: Promise.resolve({ id: CLAIM_CANCEL_ID }) },
    )
    expect(cancelRes.status).toBe(200)

    // Rejected / withdrawn without inspection -> allowed
    const rejectRes = await patchClaimRoute(
      new NextRequest(`http://localhost/api/claims/${CLAIM_LINKED_EXCHANGE_ID}`, {
        method: 'PATCH',
        body: JSON.stringify({ claimStatus: 'rejected' }),
      }),
      { params: Promise.resolve({ id: CLAIM_LINKED_EXCHANGE_ID }) },
    )
    expect(rejectRes.status).toBe(200)

    const withdrawRes = await patchClaimRoute(
      new NextRequest(`http://localhost/api/claims/${CLAIM_ORDERLESS_ID}`, {
        method: 'PATCH',
        body: JSON.stringify({ claimStatus: 'withdrawn' }),
      }),
      { params: Promise.resolve({ id: CLAIM_ORDERLESS_ID }) },
    )
    expect(withdrawRes.status).toBe(200)

    // After saving inspection on return claim -> completed is now allowed!
    await postInspectionRoute(
      new NextRequest(`http://localhost/api/claims/${CLAIM_LINKED_RETURN_ID}/inspection`, {
        method: 'POST',
        body: JSON.stringify({
          verdict: 'contaminated',
          faultParty: 'customer',
          memo: '오염 확인',
          photos: [],
          inventoryAction: 'no_inventory',
        }),
      }),
      { params: Promise.resolve({ id: CLAIM_LINKED_RETURN_ID }) },
    )

    const allowedReturn = await patchClaimRoute(
      new NextRequest(`http://localhost/api/claims/${CLAIM_LINKED_RETURN_ID}`, {
        method: 'PATCH',
        body: JSON.stringify({ claimStatus: 'completed' }),
      }),
      { params: Promise.resolve({ id: CLAIM_LINKED_RETURN_ID }) },
    )
    expect(allowedReturn.status).toBe(200)
    expect((await allowedReturn.json()).claim.claimStatus).toBe('completed')
  })
})
