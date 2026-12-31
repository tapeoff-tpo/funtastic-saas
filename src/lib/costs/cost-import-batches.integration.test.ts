import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'
import { eq } from 'drizzle-orm'
import * as schema from '@/lib/db/schema'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'
const STAFF_USER_ID = '00000000-0000-4000-8000-000000000002'
const BOT_TOKEN = 'test-cost-batch-bot-token'

const mocks = vi.hoisted(() => ({
  db: null as unknown,
  authUser: null as { id: string; email: string } | null,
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
}))

import { GET as botCostsGet, POST as botCostsPost } from '@/app/api/bot/costs/batches/route'
import { POST as confirmCostsPost } from '@/app/api/costs/batches/confirm/route'
import { deriveCostBatchArrivalDate } from '@/lib/costs/cost-import-batches'

const pg = new PGlite()
const migrationsDir = path.resolve(process.cwd(), 'src/lib/db/migrations')

function readMigration(filename: string): string {
  return fs.readFileSync(path.join(migrationsDir, filename), 'utf8')
}

function botHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    authorization: `Bearer ${BOT_TOKEN}`,
    'content-type': 'application/json',
    'x-bot-id': 'scm-cost-bot',
    ...extra,
  }
}

beforeAll(async () => {
  process.env.BOT_INGEST_API_TOKEN = BOT_TOKEN
  process.env.BOT_INGEST_WORKSPACE_USER_ID = WORKSPACE_USER_ID
  mocks.db = drizzle(pg, { schema })

  await pg.exec(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated;
      END IF;
    END $$;

    CREATE TABLE IF NOT EXISTS user_profiles (
      id uuid PRIMARY KEY,
      email text NOT NULL,
      display_name text,
      role text NOT NULL DEFAULT 'admin',
      deactivated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS products (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      internal_sku varchar(100) NOT NULL,
      name text NOT NULL,
      description text,
      base_price numeric(12, 2) NOT NULL DEFAULT 0,
      cost_price numeric(12, 2),
      category_id varchar(100),
      status text NOT NULL DEFAULT 'active',
      images jsonb,
      metadata jsonb,
      warehouse_location text,
      default_carrier_id varchar(50),
      shipping_cost integer,
      manage_inventory boolean NOT NULL DEFAULT true,
      purchasing_status text DEFAULT 'active',
      purchasing_status_note text,
      purchasing_status_updated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE UNIQUE INDEX IF NOT EXISTS products_user_sku ON products (user_id, internal_sku);

    CREATE TABLE IF NOT EXISTS product_change_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      user_id uuid NOT NULL,
      field_name varchar(100) NOT NULL,
      old_value text,
      new_value text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `)

  // Apply 0081 twice to verify 100% idempotency!
  const sql0081 = readMigration('0081_cost_import_batches.sql')
  await pg.exec(sql0081)
  await pg.exec(sql0081)

  await pg.exec(`
    INSERT INTO user_profiles (id, email, display_name, role)
    VALUES
      ('${WORKSPACE_USER_ID}', 'admin123@example.com', 'admin123', 'super_admin'),
      ('${STAFF_USER_ID}', 'staff@example.com', '최종석 과장', 'admin')
    ON CONFLICT DO NOTHING;
  `)
})

afterAll(async () => {
  await pg.close()
})

beforeEach(async () => {
  mocks.authUser = null
  await pg.exec(`
    DELETE FROM cost_import_batch_items;
    DELETE FROM cost_import_batches;
    DELETE FROM product_change_logs;
    DELETE FROM products;
  `)
})

describe('0081 cost_import_batches migration, security, CHECK constraints, and 567-row 12월 batch lifecycle', () => {
  it('enforces RLS, zero PUBLIC/anon/authenticated privileges, and CHECK constraints', async () => {
    const rlsRes = await pg.query<{ relname: string; relrowsecurity: boolean }>(`
      SELECT relname, relrowsecurity
      FROM pg_class
      WHERE relname IN ('cost_import_batches', 'cost_import_batch_items')
      ORDER BY relname
    `)
    expect(rlsRes.rows).toEqual([
      { relname: 'cost_import_batch_items', relrowsecurity: true },
      { relname: 'cost_import_batches', relrowsecurity: true },
    ])

    const grantsRes = await pg.query<{ cnt: string }>(`
      SELECT COUNT(*)::text AS cnt
      FROM information_schema.role_table_grants
      WHERE table_name IN ('cost_import_batches', 'cost_import_batch_items')
        AND grantee IN ('PUBLIC', 'anon', 'authenticated')
    `)
    expect(Number(grantsRes.rows[0].cnt)).toBe(0)

    await expect(
      pg.exec(`
        INSERT INTO cost_import_batches (user_id, batch_code, title, loading_type)
        VALUES ('${WORKSPACE_USER_ID}', 'BAD-1', 'Bad loading', 'air_invalid')
      `),
    ).rejects.toThrow()

    await expect(
      pg.exec(`
        INSERT INTO cost_import_batches (user_id, batch_code, title, loading_type, status)
        VALUES ('${WORKSPACE_USER_ID}', 'BAD-2', 'Bad status', 'pallet', 'unknown_status')
      `),
    ).rejects.toThrow()

    const batchRes = await pg.query<{ id: string }>(`
      INSERT INTO cost_import_batches (user_id, batch_code, title, loading_type)
      VALUES ('${WORKSPACE_USER_ID}', 'CHECK-OK', 'Valid batch', 'pallet')
      RETURNING id
    `)
    const batchId = batchRes.rows[0].id

    await expect(
      pg.exec(`
        INSERT INTO cost_import_batch_items (
          user_id, batch_id, line_no, sku, product_name, quantity, calculated_unit_cost_krw, confirm_status
        ) VALUES (
          '${WORKSPACE_USER_ID}', '${batchId}', 1, 'SKU-1', 'Test', 10, 1000, 'invalid_confirm'
        )
      `),
    ).rejects.toThrow()
  })

  it('extracts arrivalDate accurately from title MM/DD + batchCode year prefix', () => {
    expect(
      deriveCostBatchArrivalDate(null, '12/08 입고리스트 - 261202-위해 (파레트)', '261202-위해'),
    ).toBe('2026-12-08')
    expect(
      deriveCostBatchArrivalDate(
        undefined,
        '12/31 입고리스트 - 261228-위해 (무파레트(벌크))',
        '261228-위해',
      ),
    ).toBe('2026-12-31')
    expect(
      deriveCostBatchArrivalDate('2026-12-20', '12/08 입고리스트', '261202-위해'),
    ).toBe('2026-12-20')
  })

  it('rejects unauthenticated requests with 401 JSON', async () => {
    const res = await botCostsGet(new NextRequest('https://app.example/api/bot/costs/batches'))
    expect(res.status).toBe(401)
    const body = await res.json()
    expect(body.error).toBeTruthy()
  })

  it('ingests all 7 batches / 567 items (including 6 same-SKU multi-box pairs) from /tmp/scm_cost_202612_batches.json without mutating products master cost', async () => {
    const rawJsonPath = '/tmp/scm_cost_202612_batches.json'
    if (!fs.existsSync(rawJsonPath)) {
      return
    }
    const payload = JSON.parse(fs.readFileSync(rawJsonPath, 'utf8'))

    // Seed two existing master products (one single-line SKU, one same-batch duplicate SKU)
    const dbInstance = mocks.db as ReturnType<typeof drizzle<typeof schema>>
    await dbInstance.insert(schema.products).values([
      {
        userId: WORKSPACE_USER_ID,
        internalSku: '111659-0001',
        name: '레브로 뜯는 메모지',
        basePrice: '0',
        costPrice: '840',
        metadata: { esa009m: { '품목코드': '111659-0001', '품목명': '레브로 뜯는 메모지', 'works 신규 원가': '840' } },
      },
      {
        userId: WORKSPACE_USER_ID,
        internalSku: '112129-0001',
        name: '중복박스 테스트 상품',
        basePrice: '0',
        costPrice: '5000',
        metadata: { esa009m: { '품목코드': '112129-0001', '품목명': '중복박스 테스트 상품', 'works 신규 원가': '5000' } },
      },
    ])

    // 1) dryRun=true -> writes 0 rows
    const dryRes = await botCostsPost(
      new NextRequest('https://app.example/api/bot/costs/batches?dryRun=true', {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify(payload),
      }),
    )
    expect(dryRes.status).toBe(200)
    const dryBody = await dryRes.json()
    expect(dryBody).toMatchObject({
      ok: true,
      dryRun: true,
      batchCount: 7,
      totalItems: 567,
      masterProductsModified: 0,
    })

    const countAfterDry = await pg.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM cost_import_batch_items')
    expect(Number(countAfterDry.rows[0].cnt)).toBe(0)

    // 2) Real ingest -> 7 batches, 567 items, ALL pending, ZERO master product mutations
    const ingestRes = await botCostsPost(
      new NextRequest('https://app.example/api/bot/costs/batches', {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify(payload),
      }),
    )
    expect(ingestRes.status).toBe(200)
    const ingestBody = await ingestRes.json()
    expect(ingestBody).toMatchObject({
      ok: true,
      dryRun: false,
      batchCount: 7,
      totalItems: 567,
      insertedBatches: 7,
      insertedItems: 567,
      masterProductsModified: 0,
    })

    // Compute expected summary dynamically from the latest JSON on disk
    let expectedSpike = 0
    let expectedDrop = 0
    let expectedNewProduct = 0
    let expectedNormal = 0
    const skuBatches = new Map<string, Set<string>>()
    for (const b of payload.batches as Array<{
      batchCode: string
      items: Array<{ sku: string; anomalyFlags?: string[] }>
    }>) {
      for (const it of b.items) {
        const flags = new Set(it.anomalyFlags ?? [])
        const isSpike = flags.has('cost_spike_10pct')
        const isDrop = flags.has('cost_drop_10pct')
        const isNew = flags.has('new_product_no_prev_cost')
        if (isSpike) expectedSpike += 1
        if (isDrop) expectedDrop += 1
        if (isNew) expectedNewProduct += 1
        if (!isSpike && !isDrop && !isNew) expectedNormal += 1
        const set = skuBatches.get(it.sku) ?? new Set<string>()
        set.add(b.batchCode)
        skuBatches.set(it.sku, set)
      }
    }
    const expectedMultiBatchSkuCount = [...skuBatches.values()].filter((s) => s.size > 1).length
    const sourceBatch1228 = (
      payload.batches as Array<{
        batchCode: string
        isProvisional: boolean
        namhwaTotalKrw: number
        allocatedLogisticsAd1Krw: number
      }>
    ).find((b) => b.batchCode === '261228-위해')!

    // Verify GET summary & counts match exact latest JSON figures
    const listRes = await botCostsGet(
      new NextRequest('https://app.example/api/bot/costs/batches?includeItems=true', {
        headers: botHeaders(),
      }),
    )
    expect(listRes.status).toBe(200)
    const listBody = await listRes.json()
    expect(listBody.summary).toMatchObject({
      batchCount: 7,
      totalItems: 567,
      pendingCount: 567,
      confirmedCount: 0,
      heldCount: 0,
      spikeCount: expectedSpike,
      dropCount: expectedDrop,
      newProductCount: expectedNewProduct,
      normalCount: expectedNormal,
      multiBatchSkuCount: expectedMultiBatchSkuCount,
    })
    expect(listBody.items).toHaveLength(567)

    // Verify arrivalDate auto-extraction & latest confirmed Namhwa values on 261228-위해
    const batch1202 = listBody.batches.find((b: { batchCode: string }) => b.batchCode === '261202-위해')
    const batch1228 = listBody.batches.find((b: { batchCode: string }) => b.batchCode === '261228-위해')
    expect(batch1202.arrivalDate).toBe('2026-12-08')
    expect(batch1228.arrivalDate).toBe('2026-12-31')
    expect(batch1228.isProvisional).toBe(sourceBatch1228.isProvisional)
    expect(batch1228.namhwaTotalKrw).toBe(sourceBatch1228.namhwaTotalKrw)
    expect(batch1228.allocatedLogisticsAd1Krw).toBe(sourceBatch1228.allocatedLogisticsAd1Krw)

    // Verify master products are UNCHANGED after ingest!
    const [prodAfterIngest] = await dbInstance
      .select()
      .from(schema.products)
      .where(eq(schema.products.internalSku, '111659-0001'))
    expect(Number(prodAfterIngest.costPrice)).toBe(840)
    expect((prodAfterIngest.metadata as { esa009m?: Record<string, string> })?.esa009m?.['works 신규 원가']).toBe('840')

    // 3) Confirm single item (111659-0001 in 261202-위해 -> calculatedUnitCostKrw = 767)
    mocks.authUser = { id: STAFF_USER_ID, email: 'staff@example.com' }
    const targetItem = listBody.items.find(
      (it: { batchCode: string; sku: string }) =>
        it.batchCode === '261202-위해' && it.sku === '111659-0001',
    )
    expect(targetItem).toBeTruthy()
    expect(targetItem.calculatedUnitCostKrw).toBe(767)

    const confirmOneRes = await confirmCostsPost(
      new NextRequest('https://app.example/api/costs/batches/confirm', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'confirm', itemIds: [targetItem.id] }),
      }),
    )
    expect(confirmOneRes.status).toBe(200)
    const confirmOneBody = await confirmOneRes.json()
    expect(confirmOneBody).toMatchObject({
      ok: true,
      action: 'confirm',
      affectedItemCount: 1,
      masterUpdatedCount: 1,
    })

    // Verify master product cost updated to 767 and snapshot preserved!
    const [prodAfterConfirm] = await dbInstance
      .select()
      .from(schema.products)
      .where(eq(schema.products.internalSku, '111659-0001'))
    expect(Number(prodAfterConfirm.costPrice)).toBe(767)
    expect((prodAfterConfirm.metadata as { esa009m?: Record<string, string> })?.esa009m?.['works 신규 원가']).toBe('767')

    const [confirmedItemRow] = await dbInstance
      .select()
      .from(schema.costImportBatchItems)
      .where(eq(schema.costImportBatchItems.id, targetItem.id))
    expect(confirmedItemRow.confirmStatus).toBe('confirmed')
    expect(Number(confirmedItemRow.appliedMasterCostBeforeKrw)).toBe(840)
    expect(confirmedItemRow.confirmedBy).toBe('최종석 과장')

    // Verify parent batch status became partially_confirmed
    const [batchAfterOne] = await dbInstance
      .select()
      .from(schema.costImportBatches)
      .where(eq(schema.costImportBatches.id, batch1202.id))
    expect(batchAfterOne.status).toBe('partially_confirmed')

    // 4) Re-ingest same payload -> must NOT downgrade confirmed row!
    const reingestRes = await botCostsPost(
      new NextRequest('https://app.example/api/bot/costs/batches', {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify(payload),
      }),
    )
    expect(reingestRes.status).toBe(200)
    const reingestBody = await reingestRes.json()
    expect(reingestBody.preservedConfirmedOrHeldItems).toBe(1)

    const [stillConfirmed] = await dbInstance
      .select()
      .from(schema.costImportBatchItems)
      .where(eq(schema.costImportBatchItems.id, targetItem.id))
    expect(stillConfirmed.confirmStatus).toBe('confirmed')
    expect(Number(stillConfirmed.appliedMasterCostBeforeKrw)).toBe(840)

    // 5) Confirm entire batch 261207-위해 (which contains duplicate SKU 112129-0001 across 2 boxes + unregistered new SKUs)
    const batch1207 = listBody.batches.find((b: { batchCode: string }) => b.batchCode === '261207-위해')
    const confirmBatchRes = await confirmCostsPost(
      new NextRequest('https://app.example/api/costs/batches/confirm', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'confirm', batchId: batch1207.id }),
      }),
    )
    expect(confirmBatchRes.status).toBe(200)
    const confirmBatchBody = await confirmBatchRes.json()
    expect(confirmBatchBody.ok).toBe(true)
    expect(confirmBatchBody.affectedItemCount).toBe(69)
    expect(confirmBatchBody.unregisteredMasterSkus.length).toBeGreaterThan(0)
    expect(confirmBatchBody.weightedDuplicateSkus.some((d: { sku: string }) => d.sku === '112129-0001')).toBe(true)

    const [batch1207After] = await dbInstance
      .select()
      .from(schema.costImportBatches)
      .where(eq(schema.costImportBatches.id, batch1207.id))
    expect(batch1207After.status).toBe('confirmed')

    // 6) Verify SKU timeline query returns multi-batch entries
    const timelineRes = await botCostsGet(
      new NextRequest('https://app.example/api/bot/costs/batches?timelineSku=111659-0001', {
        headers: botHeaders(),
      }),
    )
    expect(timelineRes.status).toBe(200)
    const timelineBody = await timelineRes.json()
    expect(timelineBody.ok).toBe(true)
    expect(timelineBody.timeline.length).toBeGreaterThanOrEqual(1)
  })
})
