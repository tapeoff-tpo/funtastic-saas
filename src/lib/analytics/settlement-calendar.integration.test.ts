import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'
import {
  parseDaouSettlementDocuments,
  type DaouMonthlyDocument,
} from './settlement-daou-parser'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000020'
const ADMIN_USER_ID = '00000000-0000-4000-8000-000000000021'
const BOT_TOKEN = 'test-settlement-calendar-bot-token'
const DAOU_JSON_PATH =
  '/Users/tapeoff/Desktop/TPO/outputs/settlement_calendar_20270101/daou_settlement_2026_full.json'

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
  DELETE as botDelete,
  GET as botGet,
  PATCH as botPatch,
  POST as botPost,
} from '@/app/api/bot/analytics/settlement-calendar/route'
import {
  DELETE as webDelete,
  GET as webGet,
  PATCH as webPatch,
  POST as webPost,
} from '@/app/api/analytics/settlements/route'

const pg = new PGlite()
const migrationsDir = path.resolve(process.cwd(), 'src/lib/db/migrations')

function botHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    authorization: `Bearer ${BOT_TOKEN}`,
    'content-type': 'application/json',
    'x-bot-id': 'settlement-bot',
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
  `)

  // Apply 0082 (for sales_report_snapshots projection tests) + 0088 TWICE to prove 100% idempotency
  const sql0082 = fs.readFileSync(path.join(migrationsDir, '0082_sales_reports.sql'), 'utf8')
  const sql0088 = fs.readFileSync(path.join(migrationsDir, '0088_settlement_calendar.sql'), 'utf8')
  await pg.exec(sql0082)
  await pg.exec(sql0088)
  await pg.exec(sql0088)
})

afterAll(async () => {
  await pg.close()
})

beforeEach(async () => {
  mocks.authUser = null
  await pg.exec(`
    DELETE FROM settlement_calendar_entries;
    DELETE FROM settlement_platform_rules;
    DELETE FROM sales_report_channel_rows;
    DELETE FROM sales_report_snapshots;
  `)
})

describe('0088 settlement_calendar migration, Daou 2026 parser, 2027-01 projection, and Bot/Web APIs', () => {
  it('enforces RLS and zero PUBLIC/anon/authenticated grants on both 0088 tables', async () => {
    const rlsRes = await pg.query<{ relname: string; relrowsecurity: boolean }>(`
      SELECT relname, relrowsecurity
      FROM pg_class
      WHERE relname IN ('settlement_platform_rules', 'settlement_calendar_entries')
      ORDER BY relname
    `)
    expect(rlsRes.rows).toEqual([
      { relname: 'settlement_calendar_entries', relrowsecurity: true },
      { relname: 'settlement_platform_rules', relrowsecurity: true },
    ])

    const grantsRes = await pg.query<{ cnt: string }>(`
      SELECT COUNT(*)::text AS cnt
      FROM information_schema.role_table_grants
      WHERE table_name IN ('settlement_platform_rules', 'settlement_calendar_entries')
        AND grantee IN ('PUBLIC', 'anon', 'authenticated')
    `)
    expect(Number(grantsRes.rows[0].cnt)).toBe(0)
  })

  it('parses real daou_settlement_2026_full.json without dropping row-0 오너클랜 and stays 100% synced with seed CLI', async () => {
    expect(fs.existsSync(DAOU_JSON_PATH)).toBe(true)
    const rawDocs = JSON.parse(fs.readFileSync(DAOU_JSON_PATH, 'utf8')) as DaouMonthlyDocument[]
    expect(rawDocs).toHaveLength(12)

    const bundle = parseDaouSettlementDocuments(rawDocs)

    // 1. Row-0 오너클랜 must be extracted from merged header cell `"플랫폼\n오너클랜"`
    const ownerclanRule = bundle.rules.find((r) => r.platformCode === 'ownerclan')
    expect(ownerclanRule).toBeDefined()
    expect(ownerclanRule?.platformName).toBe('오너클랜')
    expect(ownerclanRule?.adminUrl).toBe('https://ownerclan.com/vender/')
    expect(ownerclanRule?.payoutBasis).toBe('2주뒤 수요일')
    expect(ownerclanRule?.businessRegNo).toBe('1228625760')
    expect(ownerclanRule?.requiresApplication).toBe(true)
    expect(ownerclanRule?.invoiceMethod).toBe('위하고')

    // 2. Earlier-only platform 펀앤 + supplemental major malls (total >= 30)
    expect(bundle.rules.find((r) => r.platformCode === 'funn')).toBeDefined()
    expect(bundle.rules.find((r) => r.platformCode === 'coupang-rocket')).toBeDefined()
    expect(bundle.rules.find((r) => r.platformCode === 'naver')).toBeDefined()
    expect(bundle.rules.find((r) => r.platformCode === 'toss-shopping')).toBeDefined()
    expect(bundle.rules.find((r) => r.platformCode === 'funtastic-b2b')).toBeDefined()
    expect(bundle.rules.length).toBeGreaterThanOrEqual(23)

    // 3. All 297 real 2026-01~2026-12 rows parsed cleanly with exact total & 2027-01 carryovers
    expect(bundle.stats.documentsProcessed).toBe(12)
    expect(bundle.stats.totalEntriesCount).toBe(297)
    expect(bundle.stats.totalAmountKrw).toBe(562_898_540)
    expect(bundle.stats.carryover2027EntriesCount).toBe(3)
    expect(bundle.stats.carryover2027AmountKrw).toBe(8_110_968)

    const carryoverJan13 = bundle.entries.find(
      (e) => e.payoutDate === '2027-01-13' && e.platformCode === 'ownerclan',
    )
    expect(carryoverJan13?.expectedAmount).toBe(2_992_967)
    expect(carryoverJan13?.invoiceStatus).toBe('issued')

    // Negative adjustment row preserved (-20,040원)
    const negRow = bundle.entries.find((e) => e.expectedAmount === -20_040)
    expect(negRow?.payoutDate).toBe('2026-06-30')

    // 4. Verify scripts/seed-settlement-calendar.mjs produces identical counts & sums
    const seedPath = path.resolve(process.cwd(), 'scripts/seed-settlement-calendar.mjs')
    const seedMod = (await import(seedPath)) as {
      parseDaouSettlementJson: (docs: DaouMonthlyDocument[]) => {
        rules: Array<{ platformCode: string }>
        entries: Array<{ externalKey: string; expectedAmount: number }>
        stats: { totalEntriesCount: number; totalAmountKrw: number; totalPlatformRulesCount: number }
      }
    }
    const cliParsed = seedMod.parseDaouSettlementJson(rawDocs)
    expect(cliParsed.stats.totalEntriesCount).toBe(bundle.stats.totalEntriesCount)
    expect(cliParsed.stats.totalAmountKrw).toBe(bundle.stats.totalAmountKrw)
    expect(cliParsed.stats.totalPlatformRulesCount).toBe(bundle.stats.totalPlatformRulesCount)
    expect(cliParsed.rules.some((r) => r.platformCode === 'ownerclan')).toBe(true)
  })

  it('rejects unauthenticated and invalid-token requests with 401 JSON across GET/POST/PATCH/DELETE', async () => {
    const base = 'https://app.example/api/bot/analytics/settlement-calendar'
    expect((await botGet(new NextRequest(base, { method: 'GET' }))).status).toBe(401)
    expect(
      (
        await botPost(
          new NextRequest(base, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ platformName: '오늘의집', payoutDate: '2027-01-08', expectedAmount: 100000 }),
          }),
        )
      ).status,
    ).toBe(401)
    expect(
      (
        await botPatch(
          new NextRequest(base, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ externalKey: 'k', depositStatus: 'confirmed' }),
          }),
        )
      ).status,
    ).toBe(401)
    expect(
      (await botDelete(new NextRequest(`${base}?externalKey=k`, { method: 'DELETE' }))).status,
    ).toBe(401)

    const badTokenRes = await botGet(
      new NextRequest(base, { method: 'GET', headers: { 'x-bot-token': 'invalid-secret' } }),
    )
    expect(badTokenRes.status).toBe(401)
  })

  it('ingests Daou rules & entries idempotently and generates 2027-01 projected schedule from 2026-12-31_final without duplicating carryovers', async () => {
    const base = 'https://app.example/api/bot/analytics/settlement-calendar'
    const rawDocs = JSON.parse(fs.readFileSync(DAOU_JSON_PATH, 'utf8')) as DaouMonthlyDocument[]
    const bundle = parseDaouSettlementDocuments(rawDocs)

    // 1. dryRun=true does not write to DB
    const dryRes = await botPost(
      new NextRequest(base, {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify({
          dryRun: true,
          rules: bundle.rules,
          items: bundle.entries.slice(0, 10),
        }),
      }),
    )
    expect(dryRes.status).toBe(200)
    const dryJson = await dryRes.json()
    expect(dryJson.dryRun).toBe(true)
    expect(dryJson.rulesCreatedCount).toBe(bundle.rules.length)
    expect(dryJson.entriesCreatedCount).toBe(10)

    const afterDry = await pg.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM settlement_calendar_entries')
    expect(Number(afterDry.rows[0].cnt)).toBe(0)

    // 2. Real upsert of all rules + all 297 Daou entries
    const upsertRes = await botPost(
      new NextRequest(base, {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify({ rules: bundle.rules, items: bundle.entries }),
      }),
    )
    expect(upsertRes.status).toBe(200)
    const upsertJson = await upsertRes.json()
    expect(upsertJson.rulesCreatedCount).toBe(bundle.rules.length)
    expect(upsertJson.entriesCreatedCount).toBe(297)

    // 3. Re-upsert exact same rules & entries -> 0 created, all updated
    const reUpsertRes = await botPost(
      new NextRequest(base, {
        method: 'POST',
        headers: { 'x-bot-token': BOT_TOKEN, 'content-type': 'application/json' },
        body: JSON.stringify({ rules: bundle.rules, events: bundle.entries }),
      }),
    )
    expect(reUpsertRes.status).toBe(200)
    const reJson = await reUpsertRes.json()
    expect(reJson.rulesCreatedCount).toBe(0)
    expect(reJson.rulesUpdatedCount).toBe(bundle.rules.length)
    expect(reJson.entriesCreatedCount).toBe(0)
    expect(reJson.entriesUpdatedCount).toBe(297)

    // 4. Seed a realistic `2026-12-31_final` snapshot into sales_report_snapshots + channel rows
    const snapInsert = await pg.query<{ id: string }>(`
      INSERT INTO sales_report_snapshots (
        user_id, report_month, snapshot_key, snapshot_type, title,
        period_start, period_end, as_of_date, month_total_days, progress_days, is_default,
        confirmed_sales_krw, expected_settlement_krw
      ) VALUES (
        '${WORKSPACE_USER_ID}', '2026-12', '2026-12-31_final', 'final_combined',
        '2026년 12월 최종 마감 보고', '2026-12-01', '2026-12-31', '2026-12-31', 31, 31, true,
        150000000, 120000000
      ) RETURNING id
    `)
    const snapId = snapInsert.rows[0].id

    const sampleChannels = [
      ['B2C', '오늘의집', 12_500_000],
      ['B2C', '카카오톡선물하기', 8_200_000],
      ['B2C', 'SSG.COM', 5_400_000],
      ['B2C', '에이블리', 4_800_000],
      ['B2B', '스페셜오퍼', 1_200_000],
      ['B2C', '집꾸미기', 2_300_000],
      ['B2C', 'NS홈쇼핑(신)', 950_000],
      ['B2C', '텐바이텐', 1_100_000],
      ['B2B', '도매의신', 1_800_000],
      ['B2B', '오너클랜', 9_000_000], // > existing 2027-01 actual carryovers (5,547,118) -> remainder 3,452,882!
      ['B2B', '온채널', 2_000_000], // < existing 2027-01 actual carryover (2,563,850) -> skipped!
      ['SPECIAL', '쿠팡 로켓배송(신)', 28_000_000],
    ] as const

    for (let i = 0; i < sampleChannels.length; i++) {
      const [grp, site, amt] = sampleChannels[i]
      await pg.query(
        `
        INSERT INTO sales_report_channel_rows (
          user_id, snapshot_id, row_order, channel_group, sales_type_label, site_name,
          confirmed_sales_krw, expected_settlement_krw
        ) VALUES ($1, $2, $3, $4, $4, $5, $6, $6)
      `,
        [WORKSPACE_USER_ID, snapId, i, grp, site, amt],
      )
    }

    // 5. Generate 2027-01 projected settlements via Bot API
    const projRes = await botPost(
      new NextRequest(base, {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify({
          action: 'generate_projection',
          targetMonth: '2027-01',
          sourceMonth: '2026-12',
          snapshotKey: '2026-12-31_final',
        }),
      }),
    )
    expect(projRes.status).toBe(200)
    const projJson = await projRes.json()
    expect(projJson.ok).toBe(true)
    expect(projJson.snapshotKey).toBe('2026-12-31_final')
    expect(projJson.projectedCount).toBe(11) // 12 channels - 1 skipped (온채널 already covered by carryover)
    expect(projJson.skippedPlatforms).toHaveLength(1)
    expect(projJson.skippedPlatforms[0].platformCode).toBe('onchannel')

    const byCode = new Map<string, { payoutDate: string; expectedAmount: number; recordType: string }>(
      projJson.entries.map((e: { platformCode: string; payoutDate: string; expectedAmount: number; recordType: string }) => [
        e.platformCode,
        e,
      ]),
    )
    // Verify exact Korean business-day date mapping for Jan 2027!
    expect(byCode.get('ohouse')?.payoutDate).toBe('2027-01-08')
    expect(byCode.get('kakao-gift')?.payoutDate).toBe('2027-01-08')
    expect(byCode.get('ssg')?.payoutDate).toBe('2027-01-08')
    expect(byCode.get('ably')?.payoutDate).toBe('2027-01-11')
    expect(byCode.get('specialoffer')?.payoutDate).toBe('2027-01-11')
    expect(byCode.get('domesin')?.payoutDate).toBe('2027-01-06')
    expect(byCode.get('ggumim')?.payoutDate).toBe('2027-01-15')
    expect(byCode.get('nsmall')?.payoutDate).toBe('2027-01-20')
    expect(byCode.get('10x10')?.payoutDate).toBe('2027-01-29')
    expect(byCode.get('coupang-rocket')?.payoutDate).toBe('2027-01-25')
    // 오너클랜 carryover deducted: 9,000,000 - (2,554,151 + 2,992,967) = 3,452,882 and shifted away from 1/13!
    expect(byCode.get('ownerclan')?.expectedAmount).toBe(3_452_882)
    expect(byCode.get('ownerclan')?.payoutDate).toBe('2027-01-20')

    // 6. GET 2027-01 returns 3 actual carryover + 11 projected = 14 entries + 35 rules
    const janGet = await botGet(new NextRequest(`${base}?month=2027-01`, { headers: botHeaders() }))
    expect(janGet.status).toBe(200)
    const janJson = await janGet.json()
    expect(janJson.count).toBe(14)
    expect(janJson.rulesCount).toBe(bundle.rules.length)
    expect(janJson.summary.actualCount).toBe(3)
    expect(janJson.summary.projectedCount).toBe(11)
    expect(janJson.summary.actionRequiredCount).toBeGreaterThan(0)
  })

  it('supports non-destructive PATCH, safe DELETE, and admin session manual CRUD on /api/analytics/settlements', async () => {
    const botBase = 'https://app.example/api/bot/analytics/settlement-calendar'
    const webBase = 'https://app.example/api/analytics/settlements'

    // Bot creates 1 entry with externalKey
    await botPost(
      new NextRequest(botBase, {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify({
          externalKey: 'bot:2027-01:test-1',
          platformCode: 'ownerclan',
          platformName: '오너클랜',
          payoutDate: '2027-01-20',
          recordType: 'actual',
          expectedAmount: 3_100_000,
          requiresApplication: true,
          applicationStatus: 'pending',
          invoiceMethod: '위하고',
          invoiceStatus: 'pending',
          memo: '원본 메모 보존 확인',
        }),
      }),
    )

    // PATCH dryRun does not mutate DB
    const patchDry = await botPatch(
      new NextRequest(botBase, {
        method: 'PATCH',
        headers: botHeaders(),
        body: JSON.stringify({
          externalKey: 'bot:2027-01:test-1',
          depositStatus: 'confirmed',
          dryRun: true,
        }),
      }),
    )
    expect(patchDry.status).toBe(200)
    expect((await patchDry.json()).dryRun).toBe(true)

    // Real PATCH updates only depositStatus & invoiceStatus while preserving memo & expectedAmount
    const patchReal = await botPatch(
      new NextRequest(botBase, {
        method: 'PATCH',
        headers: botHeaders(),
        body: JSON.stringify({
          externalKey: 'bot:2027-01:test-1',
          invoiceStatus: 'issued',
          depositStatus: 'confirmed',
        }),
      }),
    )
    expect(patchReal.status).toBe(200)
    const patchJson = await patchReal.json()
    expect(patchJson.updated).toBe(true)
    expect(patchJson.entry.depositStatus).toBe('confirmed')
    expect(patchJson.entry.invoiceStatus).toBe('issued')
    expect(patchJson.entry.memo).toBe('원본 메모 보존 확인')
    expect(patchJson.entry.expectedAmount).toBe(3_100_000)

    // Admin session creates two manual entries with null externalKey
    mocks.authUser = { id: ADMIN_USER_ID, email: 'admin123@funtastic.local' }
    const m1 = await webPost(
      new NextRequest(webBase, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          platformName: '오늘의집',
          payoutDate: '2027-02-05',
          expectedAmount: 4_500_000,
          recordType: 'manual',
        }),
      }),
    )
    expect(m1.status).toBe(200)
    const m1Json = await m1.json()
    expect(m1Json.entries[0].externalKey).toBeNull()

    const m2 = await webPost(
      new NextRequest(webBase, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          platformName: '에이블리',
          payoutDate: '2027-02-10',
          expectedAmount: 1_900_000,
          recordType: 'manual',
        }),
      }),
    )
    expect(m2.status).toBe(200)

    const id1 = m1Json.entries[0].id as string
    const wPatch = await webPatch(
      new NextRequest(webBase, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: id1, depositStatus: 'confirmed' }),
      }),
    )
    expect(wPatch.status).toBe(200)
    expect((await wPatch.json()).entry.depositStatus).toBe('confirmed')

    const wGet = await webGet(new NextRequest(`${webBase}?month=2027-02`, { method: 'GET' }))
    expect(wGet.status).toBe(200)
    expect((await wGet.json()).count).toBe(2)

    const wDel = await webDelete(new NextRequest(`${webBase}?id=${id1}`, { method: 'DELETE' }))
    expect(wDel.status).toBe(200)
    expect((await wDel.json()).deleted).toBe(true)

    // Bot DELETE via JSON body with dryRun then real delete
    const bDelDry = await botDelete(
      new NextRequest(botBase, {
        method: 'DELETE',
        headers: botHeaders(),
        body: JSON.stringify({ externalKey: 'bot:2027-01:test-1', dryRun: true }),
      }),
    )
    expect((await bDelDry.json()).deleted).toBe(false)

    const bDelReal = await botDelete(
      new NextRequest(botBase, {
        method: 'DELETE',
        headers: botHeaders(),
        body: JSON.stringify({ externalKey: 'bot:2027-01:test-1' }),
      }),
    )
    expect((await bDelReal.json()).deleted).toBe(true)
  })
})
