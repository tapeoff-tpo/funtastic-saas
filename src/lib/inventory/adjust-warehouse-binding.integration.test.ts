import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'
const ACTOR_USER_ID = '00000000-0000-4000-8000-000000000010'
const LEGACY_ZERO_ID = '00000000-0000-4000-8000-000000000101'
const ACTIVE_W1_ID = '00000000-0000-4000-8000-000000000102'
const ACTIVE_W2_ID = '00000000-0000-4000-8000-000000000103'
const ACTIVE_COUPANG_ID = '00000000-0000-4000-8000-000000000104'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/db', () => ({ get db() { return state.db } }))
vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: ACTOR_USER_ID, email: 'admin@test.local' } }, error: null }) },
  }),
}))
vi.mock('@/lib/auth/menu-access', () => ({
  assertMenuAccess: async () => undefined,
  assertMenuEdit: async () => undefined,
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async () => WORKSPACE_USER_ID,
  getProfile: async () => ({ displayName: '테스트관리자', email: 'admin@test.local' }),
}))
vi.mock('@/lib/purchasing/items', () => ({
  getSkuOutgoingMetrics: async () => new Map(),
}))
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}))

import { getInventoryList, getSkuWarehouseStocks } from '@/lib/inventory/queries'
import { adjustStockAction } from '@/app/(auth)/inventory/actions'
import { POST as confirmAdjustmentsRoute } from '@/app/api/inventory/adjustments/confirm/route'

const client = new PGlite()

beforeAll(async () => {
  await client.exec(`
    CREATE TABLE inventory (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      sku varchar(100) NOT NULL,
      product_name text NOT NULL,
      warehouse_zone varchar(100),
      sector_code varchar(100),
      option_name varchar(200),
      packaging_unit varchar(200),
      total_stock integer NOT NULL DEFAULT 0,
      reserved_stock integer NOT NULL DEFAULT 0,
      available_stock integer NOT NULL DEFAULT 0,
      defective_stock integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE inventory_history (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      inventory_id uuid NOT NULL REFERENCES inventory(id),
      user_id uuid NOT NULL,
      adjustment_reason text NOT NULL,
      delta integer NOT NULL,
      previous_total integer NOT NULL,
      new_total integer NOT NULL,
      note text,
      order_id uuid,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE inventory_adjustment_slips (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      inventory_id uuid NOT NULL REFERENCES inventory(id),
      user_id uuid NOT NULL,
      sku varchar(100) NOT NULL,
      product_name text NOT NULL,
      option_name varchar(200),
      warehouse_zone varchar(100),
      sector_code varchar(100),
      adjustment_reason text NOT NULL,
      delta integer NOT NULL,
      note text,
      status text NOT NULL DEFAULT 'pending',
      registered_by uuid,
      registered_by_name text,
      confirmed_by uuid,
      confirmed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `)
  state.db = drizzle(client)
})

beforeEach(async () => {
  await client.exec(`
    TRUNCATE inventory_adjustment_slips, inventory_history, inventory RESTART IDENTITY;
    INSERT INTO inventory (id, user_id, sku, product_name, warehouse_zone, sector_code, total_stock, reserved_stock, available_stock, defective_stock, created_at)
    VALUES
      ('${LEGACY_ZERO_ID}', '${WORKSPACE_USER_ID}', 'SKU-REAL-44', '실재고 상품', '1창고', 'OLD-LOC', 0, 0, 0, 0, '2026-01-01T00:00:00Z'),
      ('${ACTIVE_W1_ID}', '${WORKSPACE_USER_ID}', 'SKU-REAL-44', '실재고 상품', '1창고', 'NEW-LOC', 44, 0, 44, 0, '2026-06-01T00:00:00Z'),
      ('${ACTIVE_W2_ID}', '${WORKSPACE_USER_ID}', 'SKU-REAL-44', '실재고 상품', '2창고', 'B-01', 7, 0, 7, 0, '2026-06-02T00:00:00Z'),
      ('${ACTIVE_COUPANG_ID}', '${WORKSPACE_USER_ID}', 'SKU-REAL-44', '실재고 상품', '쿠팡창고', NULL, 5, 0, 5, 0, '2026-06-03T00:00:00Z');
  `)
})

afterAll(async () => {
  await client.close()
})

describe('inventory warehouse binding and adjustment confirmation (PGlite)', () => {
  it('selects the active 1창고 row (44) over an older zeroed 1창고 row and applies adjustment + history accurately', async () => {
    const list = await getInventoryList(WORKSPACE_USER_ID, { exactSku: 'SKU-REAL-44' })
    expect(list.items).toHaveLength(1)
    expect(list.items[0]).toMatchObject({
      id: ACTIVE_W1_ID,
      sku: 'SKU-REAL-44',
      oneWarehouseStock: 44,
      twoWarehouseStock: 7,
      coupangWarehouseStock: 5,
      availableStock: 56,
      primaryTotalStock: 44,
    })

    const perWarehouse = await getSkuWarehouseStocks(WORKSPACE_USER_ID, 'SKU-REAL-44')
    expect(perWarehouse).toEqual([
      { warehouseZone: '1창고', primaryInventoryId: ACTIVE_W1_ID, availableStock: 44, totalStock: 44, reservedStock: 0 },
      { warehouseZone: '2창고', primaryInventoryId: ACTIVE_W2_ID, availableStock: 7, totalStock: 7, reservedStock: 0 },
      { warehouseZone: '쿠팡', primaryInventoryId: ACTIVE_COUPANG_ID, availableStock: 5, totalStock: 5, reservedStock: 0 },
    ])

    // Rejects deduction exceeding real 1창고 stock
    const overDeduct = new FormData()
    overDeduct.set('sku', 'SKU-REAL-44')
    overDeduct.set('warehouseZone', '1창고')
    overDeduct.set('delta', '-50')
    overDeduct.set('reason', 'physical_count')
    const overRes = await adjustStockAction(overDeduct)
    expect(overRes.success).toBe(false)
    expect(overRes.error).toContain('44')

    // Even if a stale inventoryId was passed alongside warehouseZone='1창고', server resolves ACTIVE_W1_ID!
    const validDeduct = new FormData()
    validDeduct.set('inventoryId', LEGACY_ZERO_ID)
    validDeduct.set('sku', 'SKU-REAL-44')
    validDeduct.set('warehouseZone', '1창고')
    validDeduct.set('delta', '-4')
    validDeduct.set('reason', 'physical_count')
    validDeduct.set('note', '1창고 실사 조정')
    const createRes = await adjustStockAction(validDeduct)
    expect(createRes).toEqual({ success: true })

    const slips = await client.query<{ id: string; inventory_id: string; warehouse_zone: string; delta: number }>(
      `SELECT id, inventory_id, warehouse_zone, delta FROM inventory_adjustment_slips`,
    )
    expect(slips.rows).toHaveLength(1)
    expect(slips.rows[0]).toMatchObject({
      inventory_id: ACTIVE_W1_ID,
      warehouse_zone: '1창고',
      delta: -4,
    })

    // Confirm slip -> updates ACTIVE_W1_ID from 44 -> 40 and writes exact inventory_history
    const confirmRes = await confirmAdjustmentsRoute(
      new NextRequest('http://localhost/api/inventory/adjustments/confirm', {
        method: 'POST',
        body: JSON.stringify({ slipIds: [slips.rows[0].id] }),
      }),
    )
    expect(confirmRes.status).toBe(200)
    expect(await confirmRes.json()).toMatchObject({ total: 1, success: 1, failed: 0 })

    const invAfter = await client.query<{ id: string; total_stock: number; available_stock: number }>(
      `SELECT id, total_stock, available_stock FROM inventory WHERE id IN ('${LEGACY_ZERO_ID}', '${ACTIVE_W1_ID}') ORDER BY created_at ASC`,
    )
    expect(invAfter.rows).toEqual([
      { id: LEGACY_ZERO_ID, total_stock: 0, available_stock: 0 },
      { id: ACTIVE_W1_ID, total_stock: 40, available_stock: 40 },
    ])

    const hist = await client.query<{ inventory_id: string; delta: number; previous_total: number; new_total: number; note: string }>(
      `SELECT inventory_id, delta, previous_total, new_total, note FROM inventory_history`,
    )
    expect(hist.rows).toEqual([
      {
        inventory_id: ACTIVE_W1_ID,
        delta: -4,
        previous_total: 44,
        new_total: 40,
        note: '전표확정: 1창고 실사 조정',
      },
    ])
  })

  it('adjusts 2창고 independently without touching 1창고', async () => {
    const fd = new FormData()
    fd.set('sku', 'SKU-REAL-44')
    fd.set('warehouseZone', '2창고')
    fd.set('delta', '3')
    fd.set('reason', 'incoming')
    expect(await adjustStockAction(fd)).toEqual({ success: true })

    const slip = await client.query<{ id: string; inventory_id: string }>(`SELECT id, inventory_id FROM inventory_adjustment_slips`)
    expect(slip.rows[0].inventory_id).toBe(ACTIVE_W2_ID)

    await confirmAdjustmentsRoute(
      new NextRequest('http://localhost/api/inventory/adjustments/confirm', {
        method: 'POST',
        body: JSON.stringify({ slipIds: [slip.rows[0].id] }),
      }),
    )

    const inv = await client.query<{ warehouse_zone: string; total_stock: number; available_stock: number }>(
      `SELECT warehouse_zone, total_stock, available_stock FROM inventory WHERE id IN ('${ACTIVE_W1_ID}', '${ACTIVE_W2_ID}') ORDER BY warehouse_zone ASC`,
    )
    expect(inv.rows).toEqual([
      { warehouse_zone: '1창고', total_stock: 44, available_stock: 44 },
      { warehouse_zone: '2창고', total_stock: 10, available_stock: 10 },
    ])
  })
})
