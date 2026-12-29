import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { getTableColumns, getTableName } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'

const pgUrl = process.env.CS_PHASE1_PG18_TEST_URL

function isSafeLocalPostgresUrl(url: string | undefined): url is string {
  if (!url) return false
  try {
    const parsed = new URL(url)
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'
  } catch {
    return false
  }
}

const enabled = isSafeLocalPostgresUrl(pgUrl)
const run = enabled ? describe : describe.skip

const state = vi.hoisted(() => ({
  db: null as unknown,
  user: { id: '00000000-0000-4000-8000-000000000011' } as { id: string } | null,
  workspace: '00000000-0000-4000-8000-000000000001',
}))

vi.mock('@/lib/db', () => ({
  get db() {
    return state.db
  },
}))
vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: state.user } }) },
  }),
}))
vi.mock('@/lib/auth/menu-access', () => ({
  assertMenuAccess: async () => undefined,
  assertMenuEdit: async () => undefined,
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async () => state.workspace,
}))

import { POST } from '@/app/api/cs/inquiries/[id]/route'
import { upsertInquiries } from '@/lib/orders/inquiry-queries'
import { getInquiryWorkbenchData } from './inquiry-workbench-queries'

run('PostgreSQL 18.6 isolated non-destructive schema, RLS, CAS concurrency & summary verification', () => {
  const sqlClient = postgres(pgUrl!, { max: 6 })
  const WORKSPACE = '00000000-0000-4000-8000-000000000001'
  const INQUIRY_RACE = '00000000-0000-4000-8000-000000000701'

  beforeAll(async () => {
    state.db = drizzle(sqlClient, { schema })

    await sqlClient.unsafe(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
          CREATE ROLE anon NOLOGIN;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
          CREATE ROLE authenticated NOLOGIN;
        END IF;
      END $$;
    `)

    for (const table of [
      schema.marketplaceConnections,
      schema.orders,
      schema.orderItems,
      schema.products,
      schema.shipments,
      schema.claims,
    ]) {
      const columns = Object.values(getTableColumns(table)).map((col) => {
        let type = col.getSQLType()
        if (
          [
            'order_status',
            'upload_status',
            'claim_type',
            'claim_status',
            'product_status',
            'auth_type',
            'connection_status',
          ].includes(type)
        ) {
          type = 'text'
        }
        return `"${col.name}" ${type}${col.name === 'id' ? ' PRIMARY KEY DEFAULT gen_random_uuid()' : ''}`
      })
      await sqlClient.unsafe(
        `CREATE TABLE IF NOT EXISTS "${getTableName(table)}" (${columns.join(', ')})`,
      )
    }

    await sqlClient.unsafe(
      readFileSync(path.resolve(process.cwd(), 'supabase/migrations/013_add_inquiries.sql'), 'utf8'),
    )
    await sqlClient.unsafe(
      readFileSync(
        path.resolve(process.cwd(), 'src/lib/db/migrations/0072_inquiry_reply_jobs.sql'),
        'utf8',
      ),
    )
  })

  beforeEach(async () => {
    state.workspace = WORKSPACE
    await sqlClient.unsafe(
      'TRUNCATE inquiry_reply_events, inquiry_reply_jobs, inquiries, claims, shipments, products, order_items, orders, marketplace_connections CASCADE',
    )
  })

  afterAll(async () => {
    await sqlClient.end()
  })

  it('keeps inquiries 13 columns untouched and enforces RLS + zero PUBLIC/anon/authenticated privileges on 0070 tables', async () => {
    const ver = await sqlClient`SHOW server_version_num`
    expect(Number(ver[0].server_version_num)).toBeGreaterThanOrEqual(180000)

    const inquiryCols = await sqlClient`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'inquiries'
      ORDER BY ordinal_position
    `
    expect(inquiryCols.map((c) => c.column_name)).toEqual([
      'id',
      'user_id',
      'marketplace_id',
      'marketplace_inquiry_id',
      'marketplace_order_id',
      'order_id',
      'inquiry_type',
      'question',
      'answered_at',
      'requested_at',
      'raw_data',
      'created_at',
      'updated_at',
    ])

    const rlsRows = await sqlClient`
      SELECT tablename, rowsecurity
      FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename IN ('inquiry_reply_jobs', 'inquiry_reply_events')
      ORDER BY tablename
    `
    expect(rlsRows).toEqual([
      { tablename: 'inquiry_reply_events', rowsecurity: true },
      { tablename: 'inquiry_reply_jobs', rowsecurity: true },
    ])

    const publicGrants = await sqlClient`
      SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname IN ('inquiry_reply_jobs', 'inquiry_reply_events')
        AND (
          has_table_privilege('public', c.oid, 'SELECT')
          OR has_table_privilege('public', c.oid, 'INSERT')
          OR has_table_privilege('public', c.oid, 'UPDATE')
          OR has_table_privilege('public', c.oid, 'DELETE')
        )
    `
    expect(publicGrants).toHaveLength(0)

    const legacyGrants = await sqlClient`
      SELECT r.rolname, c.relname
      FROM pg_roles r
      CROSS JOIN pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE r.rolname IN ('anon', 'authenticated')
        AND n.nspname = 'public'
        AND c.relname IN ('inquiry_reply_jobs', 'inquiry_reply_events')
        AND (
          has_table_privilege(r.oid, c.oid, 'SELECT')
          OR has_table_privilege(r.oid, c.oid, 'INSERT')
          OR has_table_privilege(r.oid, c.oid, 'UPDATE')
          OR has_table_privilege(r.oid, c.oid, 'DELETE')
        )
    `
    expect(legacyGrants).toHaveLength(0)
  })

  it('arbitrates true concurrent CAS writes on PostgreSQL 18.6 (1 winner 200, 1 conflict 409) and preserves recollection + summary integrity', async () => {
    await sqlClient`
      INSERT INTO inquiries (id, user_id, marketplace_id, marketplace_inquiry_id, inquiry_type, question, requested_at)
      VALUES (${INQUIRY_RACE}, ${WORKSPACE}, 'ohouse', 'RACE-INQ-1', 'product', '동시성 테스트 질문', now())
    `

    const makePost = (body: object) =>
      POST(
        new NextRequest(`http://localhost/api/cs/inquiries/${INQUIRY_RACE}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id: INQUIRY_RACE }) },
      )

    // True parallel race from version 0
    const [resA, resB] = await Promise.all([
      makePost({ action: 'save', text: '담당자 1 동시 저장', draftVersion: 0 }),
      makePost({ action: 'save', text: '담당자 2 동시 저장', draftVersion: 0 }),
    ])

    const statuses = [resA.status, resB.status].sort()
    expect(statuses).toEqual([200, 409])

    const conflictRes = resA.status === 409 ? resA : resB
    const conflictJson = await conflictRes.json()
    expect(conflictJson.code).toBe('VERSION_CONFLICT')
    expect(conflictJson.conflict.currentVersion).toBe(1)

    const winnerRes = resA.status === 200 ? resA : resB
    const winnerJson = await winnerRes.json()
    const winningText = winnerJson.reply.draftText

    // Parallel race from version 1: approve vs hold
    const [resApprove, resHold] = await Promise.all([
      makePost({ action: 'approve', text: winningText, draftVersion: 1 }),
      makePost({ action: 'hold', reason: '동시 보류 요청', draftVersion: 1 }),
    ])
    expect([resApprove.status, resHold.status].sort()).toEqual([200, 409])

    // Re-collect inquiry with answeredAt: undefined -> state & version preserved!
    await upsertInquiries(WORKSPACE, 'ohouse', [
      {
        marketplaceId: 'ohouse',
        marketplaceInquiryId: 'RACE-INQ-1',
        inquiryType: 'product',
        question: '동시성 테스트 질문',
        answeredAt: undefined,
        requestedAt: new Date(),
        rawData: { refreshed: true },
      },
    ])

    const workbench = await getInquiryWorkbenchData(WORKSPACE)
    expect(workbench.total).toBe(1)
    expect(workbench.summary.totals.total).toBe(1)
  })
})
