import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'
const STAFF_USER_ID = '00000000-0000-4000-8000-000000000002'
const BOT_TOKEN = 'test-quarantine-bot-token'
const MASTER_PAYLOAD_PATH = '/Users/tapeoff/Desktop/TPO/outputs/food_quarantine_20261231/quarantine_master_payload.json'
const AS_OF_DATE = '2026-12-31'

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

import { GET as botQuarantineGet, POST as botQuarantinePost } from '@/app/api/bot/quarantine/sync/route'
import {
  PATCH as certPatch,
  POST as certPost,
} from '@/app/api/purchasing/quarantine/certifications/route'
import { PATCH as mfrPatch } from '@/app/api/purchasing/quarantine/manufacturers/route'
import { POST as skuMappingPost } from '@/app/api/purchasing/quarantine/sku-mappings/route'

const pg = new PGlite()
const migrationsDir = path.resolve(process.cwd(), 'src/lib/db/migrations')

function readMigration(filename: string): string {
  return fs.readFileSync(path.join(migrationsDir, filename), 'utf8')
}

function botHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    authorization: `Bearer ${BOT_TOKEN}`,
    'content-type': 'application/json',
    'x-bot-id': 'quarantine-sync-bot',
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

    CREATE TABLE IF NOT EXISTS products (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      internal_sku varchar(100) NOT NULL,
      name text NOT NULL,
      base_price numeric(12, 2) NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'active',
      manage_inventory boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS products_user_sku ON products (user_id, internal_sku);
  `)

  // Execute 0083 twice to verify 100% idempotency
  const sql0083 = readMigration('0083_quarantine_certifications.sql')
  await pg.exec(sql0083)
  await pg.exec(sql0083)
})

afterAll(async () => {
  await pg.close()
})

beforeEach(async () => {
  mocks.authUser = null
  await pg.exec(`
    DELETE FROM quarantine_sku_mappings;
    DELETE FROM quarantine_certifications;
    DELETE FROM quarantine_manufacturers;
    DELETE FROM quarantine_prohibited_items;
    DELETE FROM quarantine_unipass_non_mfds;
    DELETE FROM products;
  `)
})

describe('0083 quarantine certifications migration, master sync, +5y auto-extension, and CRUD cascade', () => {
  it('enforces RLS and zero PUBLIC/anon/authenticated grants across all 5 tables', async () => {
    const tables = [
      'quarantine_certifications',
      'quarantine_manufacturers',
      'quarantine_prohibited_items',
      'quarantine_sku_mappings',
      'quarantine_unipass_non_mfds',
    ]

    const rlsRes = await pg.query<{ relname: string; relrowsecurity: boolean }>(`
      SELECT relname, relrowsecurity
      FROM pg_class
      WHERE relname IN (
        'quarantine_certifications',
        'quarantine_manufacturers',
        'quarantine_prohibited_items',
        'quarantine_sku_mappings',
        'quarantine_unipass_non_mfds'
      )
      ORDER BY relname
    `)
    expect(rlsRes.rows).toEqual(tables.map((relname) => ({ relname, relrowsecurity: true })))

    const grantsRes = await pg.query<{ cnt: string }>(`
      SELECT COUNT(*)::text AS cnt
      FROM information_schema.role_table_grants
      WHERE table_name IN (
        'quarantine_certifications',
        'quarantine_manufacturers',
        'quarantine_prohibited_items',
        'quarantine_sku_mappings',
        'quarantine_unipass_non_mfds'
      )
        AND grantee IN ('PUBLIC', 'anon', 'authenticated')
    `)
    expect(Number(grantsRes.rows[0].cnt)).toBe(0)
  })

  it('rejects unauthenticated requests to /api/bot/quarantine/sync with 401 JSON', async () => {
    const getRes = await botQuarantineGet(new NextRequest('https://app.example/api/bot/quarantine/sync'))
    expect(getRes.status).toBe(401)
    const getJson = await getRes.json()
    expect(getJson.error).toBeTruthy()

    const postRes = await botQuarantinePost(
      new NextRequest('https://app.example/api/bot/quarantine/sync', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ manufacturers: [] }),
      }),
    )
    expect(postRes.status).toBe(401)
  })

  it('ingests full quarantine_master_payload.json losslessly with header stripping, multi-row SKU preservation, and idempotency', async () => {
    expect(fs.existsSync(MASTER_PAYLOAD_PATH)).toBe(true)
    const payload = JSON.parse(fs.readFileSync(MASTER_PAYLOAD_PATH, 'utf8'))

    // Seed one matching master product to verify product_id linking
    await pg.exec(`
      INSERT INTO products (user_id, internal_sku, name, base_price)
      VALUES ('${WORKSPACE_USER_ID}', '110344-0001', '베비오 조미료 보관통', 0)
    `)

    // 1) dryRun=true writes 0 rows
    const dryRes = await botQuarantinePost(
      new NextRequest(`https://app.example/api/bot/quarantine/sync?dryRun=true&asOf=${AS_OF_DATE}`, {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify(payload),
      }),
    )
    expect(dryRes.status).toBe(200)
    const dryJson = await dryRes.json()
    expect(dryJson).toMatchObject({
      ok: true,
      dryRun: true,
      filteredOut: {
        skuMappingHeaders: 1,
        prohibitedHeaders: 1,
      },
      counts: {
        manufacturers: 11,
        certifications: 93,
        randomExtendedCertifications: 7,
        skuMappings: 290,
        uniqueSkus: 256,
        prohibitedItems: 81,
        nonMfdsUnipassCerts: 202,
      },
    })

    const countAfterDry = await pg.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM quarantine_sku_mappings')
    expect(Number(countAfterDry.rows[0].cnt)).toBe(0)

    // 2) Real sync
    const syncRes = await botQuarantinePost(
      new NextRequest(`https://app.example/api/bot/quarantine/sync?asOf=${AS_OF_DATE}`, {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify(payload),
      }),
    )
    expect(syncRes.status).toBe(200)
    const syncJson = await syncRes.json()
    expect(syncJson.ok).toBe(true)
    expect(syncJson.dryRun).toBe(false)
    expect(syncJson.counts).toEqual({
      manufacturers: 11,
      certifications: 93,
      randomExtendedCertifications: 7,
      skuMappings: 290,
      uniqueSkus: 256,
      prohibitedItems: 81,
      nonMfdsUnipassCerts: 202,
    })

    // 3) Re-sync same payload -> 100% idempotent, zero duplicates
    const resyncRes = await botQuarantinePost(
      new NextRequest(`https://app.example/api/bot/quarantine/sync?asOf=${AS_OF_DATE}`, {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify(payload),
      }),
    )
    expect(resyncRes.status).toBe(200)

    // Verify exact DB row counts across all 5 tables
    const [mfrCnt, certCnt, skuCnt, prohCnt, uniCnt] = await Promise.all([
      pg.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM quarantine_manufacturers'),
      pg.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM quarantine_certifications'),
      pg.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM quarantine_sku_mappings'),
      pg.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM quarantine_prohibited_items'),
      pg.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM quarantine_unipass_non_mfds'),
    ])
    expect(Number(mfrCnt.rows[0].cnt)).toBe(11)
    expect(Number(certCnt.rows[0].cnt)).toBe(93)
    expect(Number(skuCnt.rows[0].cnt)).toBe(290)
    expect(Number(prohCnt.rows[0].cnt)).toBe(81)
    expect(Number(uniCnt.rows[0].cnt)).toBe(202)

    // Verify no header row ('품목코드') leaked into DB
    const leakedHeaders = await pg.query<{ cnt: string }>(
      "SELECT COUNT(*)::text AS cnt FROM quarantine_sku_mappings WHERE sku = '품목코드'",
    )
    expect(Number(leakedHeaders.rows[0].cnt)).toBe(0)

    // 4) GET full overview & verify CN000013686 urgent alert + 7 random-extended certs + 34 multi-part rows
    const getAllRes = await botQuarantineGet(
      new NextRequest(`https://app.example/api/bot/quarantine/sync?section=all&asOf=${AS_OF_DATE}`, {
        headers: botHeaders(),
      }),
    )
    expect(getAllRes.status).toBe(200)
    const getAll = await getAllRes.json()
    expect(getAll.summary).toMatchObject({
      asOfDateKst: AS_OF_DATE,
      manufacturersTotal: 11,
      manufacturersExpiringSoonCount: 1,
      manufacturersRenewalWindowCount: 0,
      manufacturersExpiredCount: 2,
      certificationsTotal: 93,
      randomExtendedCertCount: 7,
      skuMappingsTotal: 290,
      uniqueSkuCount: 256,
      prohibitedItemsTotal: 81,
      nonMfdsUnipassTotal: 202,
    })
    // 290 - 256 = 34 extra multi-part rows preserved!
    expect(getAll.skuMappings.length - getAll.summary.uniqueSkuCount).toBe(34)

    const hubei = getAll.manufacturers.find(
      (m: { manufacturerCode: string }) => m.manufacturerCode === 'CN000013686',
    )
    expect(hubei).toMatchObject({
      manufacturerCode: 'CN000013686',
      expiresAt: '2027-01-19',
      daysRemaining: 19,
      status: '갱신필요(30일내)',
    })
    const ruian = getAll.manufacturers.find(
      (m: { manufacturerCode: string }) => m.manufacturerCode === 'CN000021299',
    )
    expect(ruian).toMatchObject({
      manufacturerCode: 'CN000021299',
      expiresAt: '2027-05-18',
      daysRemaining: 138,
      status: '유효',
    })
    expect(getAll.summary.urgentManufacturers[0].manufacturerCode).toBe('CN000013686')
    expect(
      getAll.summary.urgentManufacturers.some(
        (m: { manufacturerCode: string }) => m.manufacturerCode === 'CN000021299',
      ),
    ).toBe(false)

    // Verify product_id was linked for 110344-0001
    const linkedSkuRes = await botQuarantineGet(
      new NextRequest(
        `https://app.example/api/bot/quarantine/sync?section=skuMappings&sku=110344-0001&asOf=${AS_OF_DATE}`,
        { headers: botHeaders() },
      ),
    )
    expect(linkedSkuRes.status).toBe(200)
    const linkedSkuJson = await linkedSkuRes.json()
    expect(linkedSkuJson.skuMappings.length).toBeGreaterThanOrEqual(1)
    expect(linkedSkuJson.skuMappings[0].productId).toBeTruthy()
    expect(linkedSkuJson.skuMappings[0].hasRandomExtension).toBe(true)

    // Verify alertOnly=true returns only <=30d renewal + expired manufacturers (3 total, NOT D-138 RUIAN)
    const alertRes = await botQuarantineGet(
      new NextRequest(`https://app.example/api/bot/quarantine/sync?section=manufacturers&alertOnly=true&asOf=${AS_OF_DATE}`, {
        headers: botHeaders(),
      }),
    )
    expect(alertRes.status).toBe(200)
    const alertJson = await alertRes.json()
    expect(alertJson.manufacturers.length).toBe(3) // 1 within 30d + 2 expired
    expect(alertJson.manufacturers.some((m: { manufacturerCode: string }) => m.manufacturerCode === 'CN000013686')).toBe(true)
    expect(alertJson.manufacturers.some((m: { manufacturerCode: string }) => m.manufacturerCode === 'CN000021299')).toBe(false)
  })

  it('auto-extends effectiveExpiresAt by +5 years (2031-12-31) on randomApprovedAt=2026-12-31 and cascades to linked SKUs', async () => {
    mocks.authUser = { id: STAFF_USER_ID, email: 'staff@example.com' }

    // 1) Create an expired initial certification (2020-05-10 -> initialExpiresAt 2025-05-10)
    const createRes = await certPost(
      new NextRequest(`https://app.example/api/purchasing/quarantine/certifications?asOf=${AS_OF_DATE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          receiptNo: '202099990001',
          inspectionType: '정밀',
          manufacturerCode: 'CN000021299',
          materialColorGroup: '흰색 PP',
          approvedAt: '2020-05-10',
          is100kgQualified: true,
        }),
      }),
    )
    expect(createRes.status).toBe(200)
    const createJson = await createRes.json()
    expect(createJson.certification).toMatchObject({
      receiptNo: '202099990001',
      initialExpiresAt: '2025-05-10',
      effectiveExpiresAt: '2025-05-10',
      isExtendedByRandom: false,
      status: '만료',
    })

    // 2) Create a SKU mapping referencing that expired certification -> starts as 실적만료(신규정밀필요)
    const skuRes = await skuMappingPost(
      new NextRequest(`https://app.example/api/purchasing/quarantine/sku-mappings?asOf=${AS_OF_DATE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sku: 'TEST-SKU-001',
          productName: '테스트 용기',
          quarantineType: '식품검역(기구·용기)',
          certReceiptNos: ['202099990001'],
          customsPhotoAndSpecialNotes: '커버 분리 촬영 필수',
        }),
      }),
    )
    expect(skuRes.status).toBe(200)
    const skuJson = await skuRes.json()
    expect(skuJson.skuMapping.overallClearanceStatus).toBe('실적만료(신규정밀필요)')
    expect(skuJson.skuMapping.hasRandomExtension).toBe(false)

    // 3) PATCH certification with randomApprovedAt = '2026-12-31' -> auto-extends to 2031-12-31!
    const patchRes = await certPatch(
      new NextRequest(`https://app.example/api/purchasing/quarantine/certifications?asOf=${AS_OF_DATE}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: createJson.certification.id,
          receiptNo: '202099990001',
          randomInspectionRcno: '202699990002',
          randomApprovedAt: '2026-12-31',
        }),
      }),
    )
    expect(patchRes.status).toBe(200)
    const patchJson = await patchRes.json()
    expect(patchJson.certification).toMatchObject({
      receiptNo: '202099990001',
      initialExpiresAt: '2025-05-10',
      randomInspectionRcno: '202699990002',
      randomApprovedAt: '2026-12-31',
      effectiveExpiresAt: '2031-12-31',
      isExtendedByRandom: true,
      status: '유효',
    })
    expect(patchJson.recalculatedSkuRows).toBe(1)

    // Verify linked SKU mapping automatically updated to 통관가능(유효) + hasRandomExtension = true!
    const updatedSku = patchJson.overview.skuMappings.find(
      (s: { sku: string }) => s.sku === 'TEST-SKU-001',
    )
    expect(updatedSku.overallClearanceStatus).toBe('통관가능(유효)')
    expect(updatedSku.hasRandomExtension).toBe(true)
    expect(updatedSku.earliestCertExpiresAt).toBe('2031-12-31')

    // 4) PATCH manufacturer with expired date and verify SKU mapping updates to 제조업소만료(수입불가)
    await skuMappingPost(
      new NextRequest(`https://app.example/api/purchasing/quarantine/sku-mappings?asOf=${AS_OF_DATE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: skuJson.skuMapping.id,
          sku: 'TEST-SKU-001',
          productName: '테스트 용기',
          manufacturerCode: 'CN000013686',
          certReceiptNos: ['202099990001'],
        }),
      }),
    )
    const mfrRes = await mfrPatch(
      new NextRequest(`https://app.example/api/purchasing/quarantine/manufacturers?asOf=${AS_OF_DATE}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          manufacturerCode: 'CN000013686',
          manufacturerNameEn: 'HUBEI SPORTMAN CUP&POT MANUFACTUERING CO.,LTD',
          expiresAt: '2026-12-01',
        }),
      }),
    )
    expect(mfrRes.status).toBe(200)
    const mfrJson = await mfrRes.json()
    expect(mfrJson.manufacturer.status).toBe('만료')
    expect(mfrJson.recalculatedSkuRows).toBe(1)
    const skuAfterMfrExpire = mfrJson.overview.skuMappings.find(
      (s: { sku: string }) => s.sku === 'TEST-SKU-001',
    )
    expect(skuAfterMfrExpire.overallClearanceStatus).toBe('제조업소만료(수입불가)')
  })
})
