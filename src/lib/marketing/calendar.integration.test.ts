import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'
import { INITIAL_MARKETING_CALENDAR_SEED_ITEMS } from './calendar-seed'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000010'
const ADMIN_USER_ID = '00000000-0000-4000-8000-000000000011'
const BOT_TOKEN = 'test-marketing-calendar-bot-token'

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
} from '@/app/api/bot/marketing/calendar/route'
import {
  DELETE as webDelete,
  GET as webGet,
  PATCH as webPatch,
  POST as webPost,
} from '@/app/api/marketing/calendar/route'

const pg = new PGlite()
const migrationsDir = path.resolve(process.cwd(), 'src/lib/db/migrations')

function botHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    authorization: `Bearer ${BOT_TOKEN}`,
    'content-type': 'application/json',
    'x-bot-id': 'marketing-bot',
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

  // Run 0086 migration twice to prove 100% idempotency
  const sql0086 = fs.readFileSync(path.join(migrationsDir, '0086_marketing_calendar.sql'), 'utf8')
  await pg.exec(sql0086)
  await pg.exec(sql0086)
})

afterAll(async () => {
  await pg.close()
})

beforeEach(async () => {
  mocks.authUser = null
  await pg.exec('DELETE FROM marketing_calendar_events;')
})

describe('0086 marketing_calendar_events migration, 6-item seed idempotency, and Bot/Web CRUD APIs', () => {
  it('enforces RLS and zero PUBLIC/anon/authenticated grants on marketing_calendar_events', async () => {
    const rlsRes = await pg.query<{ relname: string; relrowsecurity: boolean }>(`
      SELECT relname, relrowsecurity
      FROM pg_class
      WHERE relname = 'marketing_calendar_events'
    `)
    expect(rlsRes.rows).toEqual([{ relname: 'marketing_calendar_events', relrowsecurity: true }])

    const grantsRes = await pg.query<{ cnt: string }>(`
      SELECT COUNT(*)::text AS cnt
      FROM information_schema.role_table_grants
      WHERE table_name = 'marketing_calendar_events'
        AND grantee IN ('PUBLIC', 'anon', 'authenticated')
    `)
    expect(Number(grantsRes.rows[0].cnt)).toBe(0)
  })

  it('rejects unauthenticated requests with 401 JSON across GET/POST/PATCH/DELETE', async () => {
    const base = 'https://app.example/api/bot/marketing/calendar'
    expect((await botGet(new NextRequest(base, { method: 'GET' }))).status).toBe(401)
    expect(
      (
        await botPost(
          new NextRequest(base, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ title: 'x', channel: 'naver', startDate: '2026-12-31' }),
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
            body: JSON.stringify({ externalKey: 'k', status: 'active' }),
          }),
        )
      ).status,
    ).toBe(401)
    expect(
      (await botDelete(new NextRequest(`${base}?externalKey=k`, { method: 'DELETE' }))).status,
    ).toBe(401)

    // Invalid token also yields 401
    const badTokenRes = await botGet(
      new NextRequest(base, {
        method: 'GET',
        headers: { 'x-bot-token': 'wrong-token' },
      }),
    )
    expect(badTokenRes.status).toBe(401)
  })

  it('supports dryRun=true without writing, then upserts all 6 seed events idempotently', async () => {
    const base = 'https://app.example/api/bot/marketing/calendar'

    // 1. dryRun=true preview
    const dryRes = await botPost(
      new NextRequest(base, {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify({
          dryRun: true,
          items: INITIAL_MARKETING_CALENDAR_SEED_ITEMS,
        }),
      }),
    )
    expect(dryRes.status).toBe(200)
    const dryJson = await dryRes.json()
    expect(dryJson.dryRun).toBe(true)
    expect(dryJson.createdCount).toBe(6)
    expect(dryJson.updatedCount).toBe(0)

    const afterDry = await pg.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM marketing_calendar_events')
    expect(Number(afterDry.rows[0].cnt)).toBe(0)

    // 2. Real bulk upsert of all 6 seed items
    const firstRes = await botPost(
      new NextRequest(base, {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify({ items: INITIAL_MARKETING_CALENDAR_SEED_ITEMS }),
      }),
    )
    expect(firstRes.status).toBe(200)
    const firstJson = await firstRes.json()
    expect(firstJson.ok).toBe(true)
    expect(firstJson.dryRun).toBe(false)
    expect(firstJson.createdCount).toBe(6)
    expect(firstJson.updatedCount).toBe(0)
    expect(firstJson.events).toHaveLength(6)

    // 3. Re-upsert the exact same 6 items -> 0 created, 6 updated, total rows still 6
    const secondRes = await botPost(
      new NextRequest(base, {
        method: 'POST',
        headers: {
          'x-bot-token': BOT_TOKEN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ events: INITIAL_MARKETING_CALENDAR_SEED_ITEMS }),
      }),
    )
    expect(secondRes.status).toBe(200)
    const secondJson = await secondRes.json()
    expect(secondJson.createdCount).toBe(0)
    expect(secondJson.updatedCount).toBe(6)

    const countRes = await pg.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM marketing_calendar_events')
    expect(Number(countRes.rows[0].cnt)).toBe(6)
  })

  it('filters GET queries by month, date range, channel, Korean/English status, externalKey, and q', async () => {
    const base = 'https://app.example/api/bot/marketing/calendar'
    await botPost(
      new NextRequest(base, {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify({ items: INITIAL_MARKETING_CALENDAR_SEED_ITEMS }),
      }),
    )

    // month=2027-01 includes Naver (12/31~1/2 overlaps Jan!), Zigzag 33963, SSG, Zigzag 34243, ESM (1/18~2/3) = 5 events
    const janRes = await botGet(new NextRequest(`${base}?month=2027-01`, { headers: botHeaders() }))
    expect(janRes.status).toBe(200)
    const janJson = await janRes.json()
    expect(janJson.count).toBe(5)

    // from=2026-12-31&to=2026-12-31 -> Naver + All-channels restock = 2 events
    const dec31Res = await botGet(
      new NextRequest(`${base}?from=2026-12-31&to=2026-12-31`, { headers: botHeaders() }),
    )
    const dec31Json = await dec31Res.json()
    expect(dec31Json.count).toBe(2)

    // channel=zigzag -> 2 weekend promo events
    const zzRes = await botGet(new NextRequest(`${base}?channel=zigzag`, { headers: botHeaders() }))
    const zzJson = await zzRes.json()
    expect(zzJson.count).toBe(2)

    // Korean status filter: 신청완료(승인대기) -> Naver mileage
    const stRes = await botGet(
      new NextRequest(`${base}?status=${encodeURIComponent('신청완료(승인대기)')}`, {
        headers: botHeaders(),
      }),
    )
    const stJson = await stRes.json()
    expect(stJson.count).toBe(1)
    expect(stJson.events[0].externalKey).toBe('naver-sallimdeal-mileage-20261231')

    // externalKey filter
    const ekRes = await botGet(
      new NextRequest(`${base}?externalKey=esm-2027-seolbigsale-365`, { headers: botHeaders() }),
    )
    const ekJson = await ekRes.json()
    expect(ekJson.count).toBe(1)
    expect(ekJson.events[0].participatingSkuCount).toBe(10)

    // q search filter
    const qRes = await botGet(
      new NextRequest(`${base}?q=${encodeURIComponent('조현하')}`, { headers: botHeaders() }),
    )
    const qJson = await qRes.json()
    expect(qJson.count).toBe(1)
    expect(qJson.events[0].externalKey).toBe('ssg-jan3w-kitchen-free')
  })

  it('performs non-destructive PATCH (preserving omitted fields) and safe DELETE with dryRun support', async () => {
    const base = 'https://app.example/api/bot/marketing/calendar'
    await botPost(
      new NextRequest(base, {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify({ items: INITIAL_MARKETING_CALENDAR_SEED_ITEMS }),
      }),
    )

    // PATCH dryRun does not mutate DB
    const patchDry = await botPatch(
      new NextRequest(base, {
        method: 'PATCH',
        headers: botHeaders(),
        body: JSON.stringify({
          externalKey: 'naver-sallimdeal-mileage-20261231',
          status: '진행중',
          dryRun: true,
        }),
      }),
    )
    expect(patchDry.status).toBe(200)
    const patchDryJson = await patchDry.json()
    expect(patchDryJson.dryRun).toBe(true)
    expect(patchDryJson.event.status).toBe('active')

    // Real PATCH only updates status, preserving title, sellerBurdenText, marginGuardrailText, description
    const patchReal = await botPatch(
      new NextRequest(base, {
        method: 'PATCH',
        headers: botHeaders(),
        body: JSON.stringify({
          externalKey: 'naver-sallimdeal-mileage-20261231',
          status: '반영완료',
        }),
      }),
    )
    expect(patchReal.status).toBe(200)
    const patchRealJson = await patchReal.json()
    expect(patchRealJson.updated).toBe(true)
    expect(patchRealJson.event.status).toBe('completed')
    expect(patchRealJson.event.statusLabel).toBe('반영완료')
    expect(patchRealJson.event.externalEventId).toBe('applyId 200013952')
    expect(patchRealJson.event.sellerBurdenText).toContain('300,000원')
    expect(patchRealJson.event.marginGuardrailText).toContain('TACoS')

    // DELETE dryRun does not remove row
    const delDry = await botDelete(
      new NextRequest(`${base}?externalKey=zigzag-weekend-34243&dryRun=true`, {
        method: 'DELETE',
        headers: botHeaders(),
      }),
    )
    expect(delDry.status).toBe(200)
    expect((await delDry.json()).deleted).toBe(false)

    // Real DELETE via query param externalKey
    const delReal = await botDelete(
      new NextRequest(`${base}?externalKey=zigzag-weekend-34243`, {
        method: 'DELETE',
        headers: botHeaders(),
      }),
    )
    expect(delReal.status).toBe(200)
    expect((await delReal.json()).deleted).toBe(true)

    // Real DELETE via JSON body
    const delBody = await botDelete(
      new NextRequest(base, {
        method: 'DELETE',
        headers: botHeaders(),
        body: JSON.stringify({ externalKey: 'zigzag-weekend-33963' }),
      }),
    )
    expect(delBody.status).toBe(200)
    expect((await delBody.json()).deleted).toBe(true)

    const remain = await pg.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM marketing_calendar_events')
    expect(Number(remain.rows[0].cnt)).toBe(4)
  })

  it('supports manual CRUD via admin session on /api/marketing/calendar (nullable external_key)', async () => {
    mocks.authUser = { id: ADMIN_USER_ID, email: 'admin123@funtastic.local' }
    const base = 'https://app.example/api/marketing/calendar'

    // Create two manual events without externalKey (NULL uniqueness check!)
    const c1 = await webPost(
      new NextRequest(base, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: '수동 등록 테스트 1',
          channel: '오늘의집',
          eventType: '쿠폰/할인행사',
          startDate: '2027-02-05',
          endDate: '2027-02-10',
          status: '예정',
          participatingSkuCount: 4,
        }),
      }),
    )
    expect(c1.status).toBe(200)
    const c1Json = await c1.json()
    expect(c1Json.events[0].channelCode).toBe('ohouse')
    expect(c1Json.events[0].externalKey).toBeNull()

    const c2 = await webPost(
      new NextRequest(base, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: '수동 등록 테스트 2',
          channel: '토스쇼핑',
          eventType: '쿠폰/할인행사',
          startDate: '2027-02-11',
          endDate: '2027-02-12',
          status: 'scheduled',
        }),
      }),
    )
    expect(c2.status).toBe(200)

    const id1 = c1Json.events[0].id as string
    const patched = await webPatch(
      new NextRequest(base, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: id1, title: '수동 등록 테스트 1 (수정)' }),
      }),
    )
    expect(patched.status).toBe(200)
    expect((await patched.json()).event.title).toBe('수동 등록 테스트 1 (수정)')

    const listRes = await webGet(new NextRequest(base, { method: 'GET' }))
    expect(listRes.status).toBe(200)
    expect((await listRes.json()).count).toBe(2)

    const delRes = await webDelete(new NextRequest(`${base}?id=${id1}`, { method: 'DELETE' }))
    expect(delRes.status).toBe(200)
    expect((await delRes.json()).deleted).toBe(true)
  })

  it('keeps scripts/seed-marketing-calendar.mjs in sync with all 6 required seed keys', async () => {
    const seedScriptPath = path.resolve(process.cwd(), 'scripts/seed-marketing-calendar.mjs')
    const seedMod = (await import(seedScriptPath)) as {
      SEED_MARKETING_CALENDAR_EVENTS: Array<{ externalKey: string }>
    }
    expect(seedMod.SEED_MARKETING_CALENDAR_EVENTS.map((e) => e.externalKey)).toEqual([
      'naver-sallimdeal-mileage-20261231',
      'zigzag-weekend-33963',
      'ssg-jan3w-kitchen-free',
      'zigzag-weekend-34243',
      'esm-2027-seolbigsale-365',
      'all-channels-restock-showcase-20261231',
    ])
  })
})
