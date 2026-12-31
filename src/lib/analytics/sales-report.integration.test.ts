import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'
const BOT_TOKEN = 'test-sales-report-bot-token'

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

import {
  GET as botSalesGet,
  POST as botSalesPost,
} from '@/app/api/bot/analytics/sales-reports/route'

const pg = new PGlite()
const migrationsDir = path.resolve(process.cwd(), 'src/lib/db/migrations')

function readMigration(filename: string): string {
  return fs.readFileSync(path.join(migrationsDir, filename), 'utf8')
}

function botHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    authorization: `Bearer ${BOT_TOKEN}`,
    'content-type': 'application/json',
    'x-bot-id': 'sales-report-bot',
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
      name text NOT NULL
    );
  `)

  // Apply 0081 (for SKU landed cost enrichment) and 0082 TWICE to prove idempotency
  await pg.exec(readMigration('0081_cost_import_batches.sql'))
  await pg.exec(readMigration('0082_sales_reports.sql'))
  await pg.exec(readMigration('0082_sales_reports.sql'))
})

afterAll(async () => {
  await pg.close()
})

beforeEach(async () => {
  mocks.authUser = null
  await pg.exec(`
    TRUNCATE TABLE
      sales_report_sku_rows,
      sales_report_channel_rows,
      sales_report_snapshots,
      sales_report_monthly_history,
      cost_import_batch_items,
      cost_import_batches
    CASCADE;
  `)
})

describe('0082 sales_reports migration & bot API integration', () => {
  it('enables RLS and grants zero privileges to PUBLIC/anon/authenticated on all 4 tables', async () => {
    const tables = [
      'sales_report_snapshots',
      'sales_report_channel_rows',
      'sales_report_sku_rows',
      'sales_report_monthly_history',
    ]

    const rlsRes = await pg.query<{ relname: string; relrowsecurity: boolean }>(
      `SELECT relname, relrowsecurity FROM pg_class WHERE relname = ANY($1::text[])`,
      [tables],
    )
    expect(rlsRes.rows).toHaveLength(4)
    for (const row of rlsRes.rows) {
      expect(row.relrowsecurity).toBe(true)
    }

    const grantRes = await pg.query<{ grantee: string; table_name: string }>(
      `SELECT grantee, table_name FROM information_schema.role_table_grants
       WHERE table_name = ANY($1::text[])
         AND grantee IN ('PUBLIC', 'anon', 'authenticated')`,
      [tables],
    )
    expect(grantRes.rows).toHaveLength(0)
  })

  it('enforces CHECK constraints on report_month, snapshot_type, channel_group, and contribution_grade', async () => {
    await expect(
      pg.exec(`
        INSERT INTO sales_report_snapshots (
          user_id, report_month, snapshot_key, snapshot_type, title,
          period_start, period_end, as_of_date, month_total_days, progress_days
        ) VALUES (
          '${WORKSPACE_USER_ID}', '2026-13', 'bad', 'excel_report', 'bad',
          '2026-12-01', '2026-12-31', '2026-12-31', 31, 31
        )
      `),
    ).rejects.toThrow()

    await expect(
      pg.exec(`
        INSERT INTO sales_report_snapshots (
          user_id, report_month, snapshot_key, snapshot_type, title,
          period_start, period_end, as_of_date, month_total_days, progress_days
        ) VALUES (
          '${WORKSPACE_USER_ID}', '2026-12', 'bad-type', 'unknown_type', 'bad',
          '2026-12-01', '2026-12-31', '2026-12-31', 31, 31
        )
      `),
    ).rejects.toThrow()

    await expect(
      pg.exec(`
        INSERT INTO sales_report_snapshots (
          user_id, report_month, snapshot_key, snapshot_type, title,
          period_start, period_end, as_of_date, month_total_days, progress_days
        ) VALUES (
          '${WORKSPACE_USER_ID}', '2026-12', 'bad-range', 'excel_report', 'bad',
          '2026-12-25', '2026-12-01', '2026-12-25', 31, 25
        )
      `),
    ).rejects.toThrow()
  })

  it('rejects unauthenticated requests with 401 JSON (never 307)', async () => {
    const getRes = await botSalesGet(
      new NextRequest('https://app.example/api/bot/analytics/sales-reports', { method: 'GET' }),
    )
    expect(getRes.status).toBe(401)
    expect((await getRes.json()).error).toBeTruthy()

    const postRes = await botSalesPost(
      new NextRequest('https://app.example/api/bot/analytics/sales-reports', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ snapshots: [] }),
      }),
    )
    expect(postRes.status).toBe(401)
  })

  it('supports dryRun, idempotent dual Dec snapshots, and latest 0081 landed cost enrichment', async () => {
    // Seed one 0081 cost batch item for SKU 102257-0001
    await pg.exec(`
      INSERT INTO cost_import_batches (id, user_id, batch_code, title, arrival_date, loading_type, item_count, status)
      VALUES ('11111111-1111-4111-8111-111111111111', '${WORKSPACE_USER_ID}', '261228-위해', '12/31 입고', '2026-12-31', 'bulk_manual', 1, 'pending_review');

      INSERT INTO cost_import_batch_items (user_id, batch_id, line_no, sku, product_name, quantity, calculated_unit_cost_krw)
      VALUES ('${WORKSPACE_USER_ID}', '11111111-1111-4111-8111-111111111111', 1, '102257-0001', '푸어드 쌀통2kg', 100, 1950);
    `)

    const payload = {
      monthlyHistory: [
        {
          reportMonth: '2026-11',
          b2bSalesKrw: 97_605_271,
          specialSalesKrw: 37_947_035,
          b2cSalesKrw: 44_550_431,
          shippingSalesKrw: 24_326_294,
          totalSalesKrw: 204_429_031,
          grossProfitKrw: 62_872_694,
          grossProfitRate: 0.3076,
          source: 'excel_report',
        },
      ],
      snapshots: [
        {
          reportMonth: '2026-12',
          snapshotKey: '2026-12-25_excel',
          snapshotType: 'excel_report',
          title: '2026년 12월 확정 보고본 (12/01~12/25)',
          periodStart: '2026-12-01',
          periodEnd: '2026-12-25',
          asOfDate: '2026-12-25',
          monthTotalDays: 31,
          progressDays: 25,
          generalProgressRate: 25 / 31,
          coupangRocketRoundsTotal: 9,
          coupangRocketRoundsDone: 7,
          coupangProgressRate: 7 / 9,
          isDefault: false,
          confirmedSalesKrw: 172_125_244,
          projectedMonthSalesKrw: 205_951_273,
          expectedSettlementKrw: 159_469_291,
          grossProfitKrw: 55_051_123,
          grossProfitRate: 0.3198,
          channels: [
            {
              rowOrder: 0,
              channelGroup: 'B2B',
              salesTypeLabel: 'B2B',
              siteName: '펀타스틱 B2B',
              generalSalesKrw: 41_643_506,
              paidShippingKrw: 8_715_000,
              confirmedSalesKrw: 50_358_506,
              projectedMonthSalesKrw: 62_444_547,
              feeRate: 0.04,
              platformFeeKrw: 2_014_340,
              expectedSettlementKrw: 48_344_166,
              productCostKrw: 24_934_425,
              grossProfitKrw: 15_892_378,
              grossProfitRate: 0.3156,
            },
          ],
          skus: [
            {
              sku: '102257-0001',
              productName: '푸어드 쌀통2kg',
              quantity: 50,
              orderCount: 25,
              salesKrw: 1_925_000,
              platformFeeKrw: 77_000,
              unitCostKrw: 1819,
              productCostKrw: 90_950,
              shippingAndBoxCostKrw: 50_000,
              netProfitKrw: 1_551_863,
              profitRate: 0.806,
              contributionShare: 0.0112,
              contributionGrade: 'S',
              marginAlert: 'high',
            },
          ],
        },
        {
          reportMonth: '2026-12',
          snapshotKey: '2026-12-31_final',
          snapshotType: 'final_combined',
          title: '2026년 12월 최종 마감 분석 (12/01~12/31)',
          periodStart: '2026-12-01',
          periodEnd: '2026-12-31',
          asOfDate: '2026-12-31',
          monthTotalDays: 31,
          progressDays: 31,
          generalProgressRate: 1,
          coupangRocketRoundsTotal: 9,
          coupangRocketRoundsDone: 7,
          coupangProgressRate: 7 / 9,
          isDefault: true,
          confirmedSalesKrw: 196_000_000,
          projectedMonthSalesKrw: 196_000_000,
          expectedSettlementKrw: 181_500_000,
          grossProfitKrw: 62_400_000,
          grossProfitRate: 0.3184,
          channels: [
            {
              rowOrder: 0,
              channelGroup: 'B2B',
              salesTypeLabel: 'B2B',
              siteName: '펀타스틱 B2B',
              generalSalesKrw: 49_000_000,
              paidShippingKrw: 9_800_000,
              confirmedSalesKrw: 58_800_000,
              projectedMonthSalesKrw: 58_800_000,
              feeRate: 0.04,
              platformFeeKrw: 2_352_000,
              expectedSettlementKrw: 56_448_000,
              productCostKrw: 28_500_000,
              grossProfitKrw: 18_500_000,
              grossProfitRate: 0.3146,
            },
          ],
          skus: [
            {
              sku: '102257-0001',
              productName: '푸어드 쌀통2kg',
              quantity: 62,
              orderCount: 31,
              salesKrw: 2_387_000,
              platformFeeKrw: 95_480,
              unitCostKrw: 1819,
              productCostKrw: 112_778,
              shippingAndBoxCostKrw: 62_000,
              netProfitKrw: 1_924_310,
              profitRate: 0.806,
              contributionShare: 0.0122,
              contributionGrade: 'S',
              marginAlert: 'high',
            },
          ],
        },
      ],
    }

    // 1. dryRun=true writes 0 rows
    const dryRes = await botSalesPost(
      new NextRequest('https://app.example/api/bot/analytics/sales-reports?dryRun=true', {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify(payload),
      }),
    )
    expect(dryRes.status).toBe(200)
    const dryJson = await dryRes.json()
    expect(dryJson.dryRun).toBe(true)
    expect(dryJson.snapshotsProcessed).toBe(2)

    const countAfterDry = await pg.query<{ cnt: string }>('SELECT count(*)::text AS cnt FROM sales_report_snapshots')
    expect(Number(countAfterDry.rows[0].cnt)).toBe(0)

    // 2. Real POST + idempotent second POST
    for (let attempt = 0; attempt < 2; attempt++) {
      const saveRes = await botSalesPost(
        new NextRequest('https://app.example/api/bot/analytics/sales-reports', {
          method: 'POST',
          headers: botHeaders(),
          body: JSON.stringify(payload),
        }),
      )
      expect(saveRes.status).toBe(200)
      const saveJson = await saveRes.json()
      expect(saveJson.dryRun).toBe(false)
      expect(saveJson.snapshotsProcessed).toBe(2)
    }

    // 3. GET default Dec snapshot -> returns 2026-12-31_final with 0081 landed cost enrichment!
    const detailRes = await botSalesGet(
      new NextRequest('https://app.example/api/bot/analytics/sales-reports?detail=1&month=2026-12', {
        method: 'GET',
        headers: botHeaders(),
      }),
    )
    expect(detailRes.status).toBe(200)
    const detailJson = await detailRes.json()
    expect(detailJson.detail.snapshot.snapshotKey).toBe('2026-12-31_final')
    expect(detailJson.detail.availableSnapshotsForMonth).toHaveLength(2)
    expect(detailJson.detail.skus[0].latestImportUnitCostKrw).toBe(1950)
    expect(detailJson.detail.skus[0].latestImportBatchCode).toBe('261228-위해')

    // 4. Switch to 12/25 confirmed snapshot
    const switchRes = await botSalesGet(
      new NextRequest(
        'https://app.example/api/bot/analytics/sales-reports?detail=1&month=2026-12&snapshotKey=2026-12-25_excel',
        { method: 'GET', headers: botHeaders() },
      ),
    )
    expect(switchRes.status).toBe(200)
    const switchJson = await switchRes.json()
    expect(switchJson.detail.snapshot.snapshotKey).toBe('2026-12-25_excel')
    expect(switchJson.detail.snapshot.confirmedSalesKrw).toBe(172_125_244)
  })

  it('aggregates 2026 annual cumulative view without double-counting Dec dual snapshots and matches Tapeoff+Belload=Total', async () => {
    const annualPayload = {
      snapshots: [
        {
          reportMonth: '2026-11',
          snapshotKey: '2026-11-30_excel',
          snapshotType: 'excel_report',
          title: '2026년 11월 마감',
          periodStart: '2026-11-01',
          periodEnd: '2026-11-30',
          asOfDate: '2026-11-30',
          monthTotalDays: 30,
          progressDays: 30,
          generalProgressRate: 1,
          coupangRocketRoundsTotal: 9,
          coupangRocketRoundsDone: 9,
          coupangProgressRate: 1,
          isDefault: true,
          confirmedSalesKrw: 110_000_000,
          projectedMonthSalesKrw: 110_000_000,
          expectedSettlementKrw: 104_000_000,
          grossProfitKrw: 35_000_000,
          grossProfitRate: 35_000_000 / 110_000_000,
          channels: [
            {
              rowOrder: 0,
              channelGroup: 'B2B',
              salesTypeLabel: 'B2B',
              siteName: '펀타스틱 B2B',
              ownerEntity: '테이포프',
              generalSalesKrw: 85_000_000,
              paidShippingKrw: 15_000_000,
              confirmedSalesKrw: 100_000_000,
              projectedMonthSalesKrw: 100_000_000,
              feeRate: 0.04,
              platformFeeKrw: 4_000_000,
              expectedSettlementKrw: 96_000_000,
              productCostKrw: 48_000_000,
              parcelCount: 5000,
              actualShippingCostKrw: 10_000_000,
              boxCostKrw: 400_000,
              vatNetKrw: 4_500_000,
              grossProfitKrw: 32_000_000,
              grossProfitRate: 0.32,
              profitExclShippingKrw: 24_000_000,
              profitRateExclShipping: 24_000_000 / 85_000_000,
            },
            {
              rowOrder: 1,
              channelGroup: 'B2C',
              salesTypeLabel: '입점몰',
              siteName: '스마트스토어_생활살림',
              ownerEntity: '벨로드',
              generalSalesKrw: 9_000_000,
              paidShippingKrw: 1_000_000,
              confirmedSalesKrw: 10_000_000,
              projectedMonthSalesKrw: 10_000_000,
              feeRate: 0.06,
              platformFeeKrw: 600_000,
              expectedSettlementKrw: 9_400_000,
              productCostKrw: 4_500_000,
              parcelCount: 400,
              actualShippingCostKrw: 780_000,
              boxCostKrw: 32_000,
              vatNetKrw: 500_000,
              grossProfitKrw: 3_000_000,
              grossProfitRate: 0.3,
              profitExclShippingKrw: 2_500_000,
              profitRateExclShipping: 2_500_000 / 9_000_000,
            },
          ],
          skus: [
            {
              sku: '102257-0001',
              productName: '푸어드 쌀통2kg',
              quantity: 100,
              orderCount: 50,
              salesKrw: 2_000_000,
              platformFeeKrw: 80_000,
              unitCostKrw: 1800,
              productCostKrw: 180_000,
              shippingAndBoxCostKrw: 100_000,
              netProfitKrw: 1_490_909,
              profitRate: 0.745,
              contributionShare: 0.02,
              contributionGrade: 'S',
              marginAlert: 'high',
            },
          ],
        },
        // Non-default 12/25 mid-month snapshot — MUST NOT be double-counted in annual mode!
        {
          reportMonth: '2026-12',
          snapshotKey: '2026-12-25_excel',
          snapshotType: 'excel_report',
          title: '2026년 12월 확정(12/25)',
          periodStart: '2026-12-01',
          periodEnd: '2026-12-25',
          asOfDate: '2026-12-25',
          monthTotalDays: 31,
          progressDays: 25,
          generalProgressRate: 25 / 31,
          coupangRocketRoundsTotal: 9,
          coupangRocketRoundsDone: 7,
          coupangProgressRate: 7 / 9,
          isDefault: false,
          confirmedSalesKrw: 99_999_999,
          projectedMonthSalesKrw: 99_999_999,
          expectedSettlementKrw: 90_000_000,
          grossProfitKrw: 30_000_000,
          grossProfitRate: 0.3,
          channels: [
            {
              rowOrder: 0,
              channelGroup: 'B2B',
              salesTypeLabel: 'B2B',
              siteName: '펀타스틱 B2B',
              ownerEntity: '테이포프',
              generalSalesKrw: 99_999_999,
              confirmedSalesKrw: 99_999_999,
              projectedMonthSalesKrw: 99_999_999,
              grossProfitKrw: 30_000_000,
              grossProfitRate: 0.3,
            },
          ],
          skus: [
            {
              sku: '102257-0001',
              productName: '푸어드 쌀통2kg',
              quantity: 999,
              orderCount: 999,
              salesKrw: 99_000_000,
              platformFeeKrw: 0,
              unitCostKrw: 1800,
              productCostKrw: 1_800_000,
              shippingAndBoxCostKrw: 0,
              netProfitKrw: 50_000_000,
              profitRate: 0.5,
              contributionShare: 0.9,
              contributionGrade: 'S',
              marginAlert: 'high',
            },
          ],
        },
        // Default 12/31 final snapshot — ONLY this one must be included for 2026-12!
        {
          reportMonth: '2026-12',
          snapshotKey: '2026-12-31_final',
          snapshotType: 'final_combined',
          title: '2026년 12월 최종 마감',
          periodStart: '2026-12-01',
          periodEnd: '2026-12-31',
          asOfDate: '2026-12-31',
          monthTotalDays: 31,
          progressDays: 31,
          generalProgressRate: 1,
          coupangRocketRoundsTotal: 9,
          coupangRocketRoundsDone: 9,
          coupangProgressRate: 1,
          isDefault: true,
          confirmedSalesKrw: 132_000_000,
          projectedMonthSalesKrw: 132_000_000,
          expectedSettlementKrw: 124_800_000,
          grossProfitKrw: 42_000_000,
          grossProfitRate: 42_000_000 / 132_000_000,
          channels: [
            {
              rowOrder: 0,
              channelGroup: 'B2B',
              salesTypeLabel: 'B2B',
              siteName: '펀타스틱 B2B',
              ownerEntity: '테이포프',
              generalSalesKrw: 102_000_000,
              paidShippingKrw: 18_000_000,
              confirmedSalesKrw: 120_000_000,
              projectedMonthSalesKrw: 120_000_000,
              feeRate: 0.04,
              platformFeeKrw: 4_800_000,
              expectedSettlementKrw: 115_200_000,
              productCostKrw: 58_000_000,
              parcelCount: 6000,
              actualShippingCostKrw: 12_000_000,
              boxCostKrw: 480_000,
              vatNetKrw: 5_400_000,
              grossProfitKrw: 38_400_000,
              grossProfitRate: 0.32,
              profitExclShippingKrw: 29_000_000,
              profitRateExclShipping: 29_000_000 / 102_000_000,
            },
            {
              rowOrder: 1,
              channelGroup: 'B2C',
              salesTypeLabel: '입점몰',
              siteName: '스마트스토어_생활살림',
              ownerEntity: '벨로드',
              generalSalesKrw: 10_800_000,
              paidShippingKrw: 1_200_000,
              confirmedSalesKrw: 12_000_000,
              projectedMonthSalesKrw: 12_000_000,
              feeRate: 0.06,
              platformFeeKrw: 720_000,
              expectedSettlementKrw: 11_280_000,
              productCostKrw: 5_400_000,
              parcelCount: 480,
              actualShippingCostKrw: 936_000,
              boxCostKrw: 38_400,
              vatNetKrw: 600_000,
              grossProfitKrw: 3_600_000,
              grossProfitRate: 0.3,
              profitExclShippingKrw: 3_000_000,
              profitRateExclShipping: 3_000_000 / 10_800_000,
            },
          ],
          skus: [
            {
              sku: '102257-0001',
              productName: '푸어드 쌀통2kg',
              quantity: 120,
              orderCount: 60,
              salesKrw: 2_400_000,
              platformFeeKrw: 96_000,
              unitCostKrw: 1800,
              productCostKrw: 216_000,
              shippingAndBoxCostKrw: 120_000,
              netProfitKrw: 1_789_091,
              profitRate: 0.745,
              contributionShare: 0.02,
              contributionGrade: 'S',
              marginAlert: 'high',
            },
          ],
        },
      ],
    }

    const postRes = await botSalesPost(
      new NextRequest('https://app.example/api/bot/analytics/sales-reports', {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify(annualPayload),
      }),
    )
    expect(postRes.status).toBe(200)

    const annualRes = await botSalesGet(
      new NextRequest('https://app.example/api/bot/analytics/sales-reports?mode=annual&year=2026', {
        method: 'GET',
        headers: botHeaders(),
      }),
    )
    expect(annualRes.status).toBe(200)
    const annualJson = await annualRes.json()
    expect(annualJson.mode).toBe('annual')
    expect(annualJson.detail.includedMonths).toEqual(['2026-11', '2026-12'])
    expect(annualJson.detail.snapshot.metadata.representativeSnapshotKeys).toEqual([
      '2026-11-30_excel',
      '2026-12-31_final',
    ])

    // Exact sum without double-counting 2026-12-25_excel:
    // Tapeoff = 100M + 120M = 220M, Belload = 10M + 12M = 22M, Total = 242M
    expect(annualJson.detail.grandTotal.confirmedSalesKrw).toBe(242_000_000)
    expect(annualJson.detail.entitySummary.tapeoff.confirmedSalesKrw).toBe(220_000_000)
    expect(annualJson.detail.entitySummary.belload.confirmedSalesKrw).toBe(22_000_000)
    expect(
      annualJson.detail.entitySummary.tapeoff.grossProfitKrw +
        annualJson.detail.entitySummary.belload.grossProfitKrw,
    ).toBe(annualJson.detail.entitySummary.all.grossProfitKrw)
    expect(annualJson.detail.annualMonthlyEntitySeries).toHaveLength(2)
    expect(annualJson.detail.channels.find((c: { siteName: string }) => c.siteName === '펀타스틱 B2B').activeMonths).toBe(2)

    // SKU summed strictly from 11/30 + 12/31 (100 + 120 = 220, NOT +999 from 12/25!)
    expect(annualJson.detail.skus).toHaveLength(1)
    expect(annualJson.detail.skus[0].quantity).toBe(220)
    expect(annualJson.detail.skus[0].salesKrw).toBe(4_400_000)

    // Entity-filtered Bot API query
    const belloadRes = await botSalesGet(
      new NextRequest(
        'https://app.example/api/bot/analytics/sales-reports?mode=annual&year=2026&entity=belload',
        { method: 'GET', headers: botHeaders() },
      ),
    )
    expect(belloadRes.status).toBe(200)
    const belloadJson = await belloadRes.json()
    expect(belloadJson.detail.grandTotal.confirmedSalesKrw).toBe(22_000_000)
    expect(belloadJson.detail.channels).toHaveLength(1)
    expect(belloadJson.detail.channels[0].siteName).toBe('스마트스토어_생활살림')
  })
})
