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
import {
  claimBotDispatchJobs,
  completeInquiryExternally,
  reportBotDispatchResult,
} from './inquiry-bot-service'
import { runBotIngest } from '@/lib/bot-ingest/service'

run('PostgreSQL 18.6 isolated non-destructive schema, RLS, CAS concurrency & FOR UPDATE SKIP LOCKED verification', () => {
  const sqlClient = postgres(pgUrl!, { max: 12 })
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
      schema.inventory,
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
      'TRUNCATE inquiry_reply_events, inquiry_reply_jobs, inquiries, inventory, claims, shipments, products, order_items, orders, marketplace_connections CASCADE',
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

  it('prevents duplicate claims under 10-way parallel FOR UPDATE SKIP LOCKED contention and safely reclaims expired leases on PostgreSQL 18', async () => {
    // Seed 6 approved inquiries + 1 expired processing + 1 active non-expired processing
    const inquiryValues = Array.from({ length: 8 }, (_, idx) => ({
      userId: WORKSPACE,
      marketplaceId: 'ohouse',
      marketplaceInquiryId: `PG18-SKIP-${idx + 1}`,
      inquiryType: 'product',
      question: `병렬 선점 테스트 질문 ${idx + 1}`,
      requestedAt: new Date(Date.now() - (10 - idx) * 60_000),
      rawData: {},
    }))
    const insertedInquiries = await (state.db as ReturnType<typeof drizzle<typeof schema>>)
      .insert(schema.inquiries)
      .values(inquiryValues)
      .returning()

    const now = Date.now()
    const jobValues = insertedInquiries.map((inq, idx) => {
      if (idx < 6) {
        return {
          inquiryId: inq.id,
          workspaceId: WORKSPACE,
          marketplaceId: 'ohouse',
          state: 'approved',
          draftText: `승인 답변 ${idx + 1}`,
          approvedText: `승인 답변 ${idx + 1}`,
          draftVersion: 1,
          approvedVersion: 1,
          approvedRevision: `rev-${idx + 1}`,
          approvedAt: new Date(now - (10 - idx) * 1000),
        }
      }
      if (idx === 6) {
        // Expired lease -> MUST be reclaimed cleanly!
        return {
          inquiryId: inq.id,
          workspaceId: WORKSPACE,
          marketplaceId: 'ohouse',
          state: 'processing',
          draftText: '만료 선점 답변',
          approvedText: '만료 선점 답변',
          draftVersion: 1,
          approvedVersion: 1,
          approvedRevision: 'rev-expired',
          approvedAt: new Date(now - 60_000),
          claimId: 'old-dead-claim-token',
          lastClaimId: 'old-dead-claim-token',
          workerId: 'crashed-bot',
          claimedAt: new Date(now - 600_000),
          leaseExpiresAt: new Date(now - 10_000),
          attempts: 1,
        }
      }
      // Active non-expired lease -> MUST NOT be stolen!
      return {
        inquiryId: inq.id,
        workspaceId: WORKSPACE,
        marketplaceId: 'ohouse',
        state: 'processing',
        draftText: '활성 처리중 답변',
        approvedText: '활성 처리중 답변',
        draftVersion: 1,
        approvedVersion: 1,
        approvedRevision: 'rev-active',
        approvedAt: new Date(now - 30_000),
        claimId: 'live-active-claim-token',
        lastClaimId: 'live-active-claim-token',
        workerId: 'live-bot',
        claimedAt: new Date(now - 5_000),
        leaseExpiresAt: new Date(now + 300_000),
        attempts: 1,
      }
    })
    await (state.db as ReturnType<typeof drizzle<typeof schema>>)
      .insert(schema.inquiryReplyJobs)
      .values(jobValues)

    // Fire 10 parallel bot claim requests simultaneously (limit=1 each)
    const parallelClaims = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        claimBotDispatchJobs({
          workspaceUserId: WORKSPACE,
          marketplace: 'ohouse',
          limit: 1,
          claimedBy: `parallel-bot-${idx + 1}`,
          leaseSeconds: 300,
        }),
      ),
    )

    const allClaimed = parallelClaims.flatMap((res) => (res.ok ? res.data.items : []))
    expect(allClaimed).toHaveLength(7) // 6 approved + 1 expired lease reclaimed

    const claimedInquiryIds = new Set(allClaimed.map((item) => item.inquiryId))
    const claimedTokens = new Set(allClaimed.map((item) => item.claimToken))
    expect(claimedInquiryIds.size).toBe(7) // Zero duplicates!
    expect(claimedTokens.size).toBe(7)
    // Active non-expired job was NOT touched
    expect(claimedInquiryIds.has(insertedInquiries[7].id)).toBe(false)
    // Expired job WAS reclaimed with attempts=2
    const reclaimedItem = allClaimed.find((item) => item.inquiryId === insertedInquiries[6].id)
    expect(reclaimedItem).toBeDefined()
    expect(reclaimedItem?.reclaimed).toBe(true)
    expect(reclaimedItem?.attempts).toBe(2)

    // Stale token from crashed-bot is rejected with 403
    const staleReject = await reportBotDispatchResult({
      workspaceUserId: WORKSPACE,
      inquiryId: insertedInquiries[6].id,
      claimToken: 'old-dead-claim-token',
      status: 'completed',
      botId: 'crashed-bot',
    })
    expect(staleReject.ok).toBe(false)
    if (!staleReject.ok) {
      expect(staleReject.status).toBe(403)
      expect(staleReject.code).toBe('CLAIM_TOKEN_MISMATCH')
    }

    // Valid parallel completion on all 7 claimed jobs + idempotent retry
    const completed = await Promise.all(
      allClaimed.map((item) =>
        reportBotDispatchResult({
          workspaceUserId: WORKSPACE,
          inquiryId: item.inquiryId,
          claimToken: item.claimToken,
          status: 'completed',
          botId: item.claimedBy,
          externalAnswerId: `EXT-${item.inquiryId.slice(0, 8)}`,
        }),
      ),
    )
    expect(completed.every((r) => r.ok && !r.data.idempotent && r.data.state === 'completed')).toBe(
      true,
    )

    const idempotentRetry = await reportBotDispatchResult({
      workspaceUserId: WORKSPACE,
      inquiryId: allClaimed[0].inquiryId,
      claimToken: allClaimed[0].claimToken,
      status: 'completed',
      botId: allClaimed[0].claimedBy,
    })
    expect(idempotentRetry.ok).toBe(true)
    if (idempotentRetry.ok) {
      expect(idempotentRetry.data.idempotent).toBe(true)
    }
  })

  it('non-destructively updates unanswered -> answered via runBotIngest on PostgreSQL 18.6, prevents downgrades, and handles external completion idempotently', async () => {
    const first = await runBotIngest({
      userId: WORKSPACE,
      dryRun: false,
      botId: 'ably-bot',
      entries: [
        {
          index: 0,
          hintedEntityType: 'inquiry',
          hintedMarketplaceId: 'ably',
          raw: {
            inquiryId: 'ably-room-98833420',
            question: 'PG18 에이블리 배송 문의',
            requestedAt: '2026-12-28T01:00:00.000Z',
            status: '대기',
          },
        },
      ],
    })
    expect(first.summary.inserted).toBe(1)
    const inquiryId = first.results[0].recordId!

    // Resend with answeredAt + answer -> updated!
    const second = await runBotIngest({
      userId: WORKSPACE,
      dryRun: false,
      botId: 'ably-bot',
      entries: [
        {
          index: 0,
          hintedEntityType: 'inquiry',
          hintedMarketplaceId: 'ably',
          raw: {
            inquiryId: 'ably-room-98833420',
            question: '변형 원문 무시',
            requestedAt: '2026-12-28T01:00:00.000Z',
            answeredAt: '2026-12-28T06:00:00.000Z',
            answer: 'PG18 답변 완료 본문',
          },
        },
      ],
    })
    expect(second.summary.updated).toBe(1)
    expect(second.results[0]).toMatchObject({
      status: 'updated',
      reasonCode: 'UPDATED_ANSWERED',
    })

    // Downgrade attempt with answeredAt: null -> skipped_duplicate, data preserved!
    const third = await runBotIngest({
      userId: WORKSPACE,
      dryRun: false,
      botId: 'ably-bot',
      entries: [
        {
          index: 0,
          hintedEntityType: 'inquiry',
          hintedMarketplaceId: 'ably',
          raw: {
            inquiryId: 'ably-room-98833420',
            question: 'PG18 에이블리 배송 문의',
            requestedAt: '2026-12-28T01:00:00.000Z',
            answeredAt: null,
            answer: '',
            status: '대기',
          },
        },
      ],
    })
    expect(third.summary.skippedDuplicate).toBe(1)
    expect(third.summary.updated).toBe(0)

    // External complete endpoint on already-completed inquiry -> idempotent 200 without overwrite
    const extIdempotent = await completeInquiryExternally({
      workspaceUserId: WORKSPACE,
      inquiryId,
      botId: 'saas-coordinator',
      answeredAt: '2026-12-29T10:00:00.000Z',
      answer: '덮어쓰면 안됨',
    })
    expect(extIdempotent.ok).toBe(true)
    if (extIdempotent.ok) {
      expect(extIdempotent.data.idempotent).toBe(true)
      expect(extIdempotent.data.answeredAt).toBe('2026-12-28T06:00:00.000Z')
    }

    const row = await sqlClient`SELECT question, answered_at, raw_data->>'answer' AS answer FROM inquiries WHERE id = ${inquiryId}::uuid`
    expect(row[0].question).toBe('PG18 에이블리 배송 문의')
    expect(new Date(row[0].answered_at).toISOString()).toBe('2026-12-28T06:00:00.000Z')
    expect(row[0].answer).toBe('PG18 답변 완료 본문')
  })
})
