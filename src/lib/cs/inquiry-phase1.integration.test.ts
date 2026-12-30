import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { eq, getTableColumns, getTableName } from 'drizzle-orm'
import {
  claims,
  inquiries,
  inquiryReplyEvents,
  inquiryReplyJobs,
  marketplaceConnections,
  orderItems,
  orders,
} from '@/lib/db/schema'

const state = vi.hoisted(() => ({
  db: null as unknown,
}))

vi.mock('@/lib/db', () => ({
  get db() {
    return state.db
  },
}))

import { upsertInquiries } from '@/lib/orders/inquiry-queries'
import { getInquiryWorkbenchData } from './inquiry-workbench-queries'
import { getCsTickets } from './queries'

const pg = new PGlite()
const db = drizzle(pg)
const WORKSPACE_MAIN = '00000000-0000-4000-8000-000000000001'
const WORKSPACE_OTHER = '00000000-0000-4000-8000-000000000002'

beforeAll(async () => {
  state.db = db
  for (const table of [marketplaceConnections, orders, orderItems, claims]) {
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
    await pg.exec(`CREATE TABLE "${getTableName(table)}" (${columns.join(', ')})`)
  }
  await pg.exec(
    readFileSync(path.resolve(process.cwd(), 'supabase/migrations/013_add_inquiries.sql'), 'utf8'),
  )
  await pg.exec(
    readFileSync(
      path.resolve(process.cwd(), 'src/lib/db/migrations/0072_inquiry_reply_jobs.sql'),
      'utf8',
    ),
  )
})

beforeEach(async () => {
  await pg.exec(
    'TRUNCATE inquiry_reply_events, inquiry_reply_jobs, inquiries, claims, order_items, orders, marketplace_connections CASCADE',
  )
})

afterAll(async () => {
  await pg.close()
})

describe('Phase 1 inquiry recollection protection', () => {
  it('never overwrites non-null answered_at with null and preserves approved/in-progress reply jobs on recollection', async () => {
    const existingAnsweredAt = new Date('2026-12-25T05:00:00.000Z')
    const [answeredRow] = await db
      .insert(inquiries)
      .values({
        userId: WORKSPACE_MAIN,
        marketplaceId: 'coupang',
        marketplaceInquiryId: 'CP-ANSWERED-1',
        inquiryType: 'online',
        question: '원본 질문 1',
        answeredAt: existingAnsweredAt,
        requestedAt: new Date('2026-12-24T01:00:00.000Z'),
        rawData: { v: 1 },
      })
      .returning()

    const [approvedInquiry] = await db
      .insert(inquiries)
      .values({
        userId: WORKSPACE_MAIN,
        marketplaceId: 'coupang',
        marketplaceInquiryId: 'CP-APPROVED-1',
        inquiryType: 'product',
        question: '원본 질문 2',
        answeredAt: null,
        requestedAt: new Date('2026-12-24T02:00:00.000Z'),
        rawData: {
          v: 1,
          _csDraft: { text: '승인 고정 본문', revision: 'v2', status: 'approved' },
          _botDraft: { text: '초기 봇 제안' },
        },
      })
      .returning()

    await db.insert(inquiryReplyJobs).values({
      inquiryId: approvedInquiry.id,
      workspaceId: WORKSPACE_MAIN,
      marketplaceId: 'coupang',
      state: 'approved',
      draftText: '승인 고정 본문',
      draftVersion: 2,
      approvedText: '승인 고정 본문',
      approvedVersion: 2,
      approvedRevision: 'rev-fixed-2',
    })

    // Collector re-fetches both inquiries with answeredAt: undefined/null and new raw payload
    const res = await upsertInquiries(WORKSPACE_MAIN, 'coupang', [
      {
        marketplaceId: 'coupang',
        marketplaceInquiryId: 'CP-ANSWERED-1',
        inquiryType: 'online',
        question: '수집기 변형 질문 시도',
        answeredAt: undefined,
        requestedAt: new Date('2026-12-26T00:00:00.000Z'),
        rawData: { v: 2 },
      },
      {
        marketplaceId: 'coupang',
        marketplaceInquiryId: 'CP-APPROVED-1',
        inquiryType: 'product',
        question: '원본 질문 2',
        answeredAt: undefined,
        requestedAt: new Date('2026-12-24T02:00:00.000Z'),
        rawData: { v: 2 },
      },
    ])

    expect(res).toEqual({ inserted: 0, updated: 2 })

    const [afterAnswered] = await db
      .select()
      .from(inquiries)
      .where(eq(inquiries.id, answeredRow.id))
    expect(afterAnswered.answeredAt?.toISOString()).toBe(existingAnsweredAt.toISOString())
    expect(afterAnswered.question).toBe('원본 질문 1')

    const [afterApprovedInq] = await db
      .select()
      .from(inquiries)
      .where(eq(inquiries.id, approvedInquiry.id))
    expect(afterApprovedInq.rawData).toMatchObject({
      v: 2,
      _csDraft: { text: '승인 고정 본문', revision: 'v2', status: 'approved' },
      _botDraft: { text: '초기 봇 제안' },
    })

    const [afterJob] = await db
      .select()
      .from(inquiryReplyJobs)
      .where(eq(inquiryReplyJobs.inquiryId, approvedInquiry.id))
    expect(afterJob.state).toBe('approved')
    expect(afterJob.approvedText).toBe('승인 고정 본문')
    expect(afterJob.draftVersion).toBe(2)
  })

  it('reconciles external answered_at discovery onto drafted/approved jobs while keeping processing jobs untouched', async () => {
    const [draftedInq] = await db
      .insert(inquiries)
      .values({
        userId: WORKSPACE_MAIN,
        marketplaceId: 'ohouse',
        marketplaceInquiryId: 'OH-DRAFT-EXT',
        inquiryType: 'product',
        question: '색상 문의',
        requestedAt: new Date('2026-12-27T01:00:00.000Z'),
        rawData: {},
      })
      .returning()

    await db.insert(inquiryReplyJobs).values({
      inquiryId: draftedInq.id,
      workspaceId: WORKSPACE_MAIN,
      marketplaceId: 'ohouse',
      state: 'approved',
      draftText: '사스 승인 본문',
      draftVersion: 2,
      approvedText: '사스 승인 본문',
      approvedVersion: 2,
      approvedRevision: 'rev-2',
    })

    const [processingInq] = await db
      .insert(inquiries)
      .values({
        userId: WORKSPACE_MAIN,
        marketplaceId: 'ohouse',
        marketplaceInquiryId: 'OH-PROC-EXT',
        inquiryType: 'product',
        question: '사이즈 문의',
        requestedAt: new Date('2026-12-27T02:00:00.000Z'),
        rawData: {},
      })
      .returning()

    await db.insert(inquiryReplyJobs).values({
      inquiryId: processingInq.id,
      workspaceId: WORKSPACE_MAIN,
      marketplaceId: 'ohouse',
      state: 'processing',
      draftText: '봇 등록 중 본문',
      draftVersion: 3,
      claimId: 'claim-live-1',
    })

    const externalAnsweredAt = new Date('2026-12-28T03:00:00.000Z')
    await upsertInquiries(WORKSPACE_MAIN, 'ohouse', [
      {
        marketplaceId: 'ohouse',
        marketplaceInquiryId: 'OH-DRAFT-EXT',
        inquiryType: 'product',
        question: '색상 문의',
        answeredAt: externalAnsweredAt,
        requestedAt: new Date('2026-12-27T01:00:00.000Z'),
        rawData: { ext: true },
      },
      {
        marketplaceId: 'ohouse',
        marketplaceInquiryId: 'OH-PROC-EXT',
        inquiryType: 'product',
        question: '사이즈 문의',
        answeredAt: externalAnsweredAt,
        requestedAt: new Date('2026-12-27T02:00:00.000Z'),
        rawData: { ext: true },
      },
    ])

    const [reconciledJob] = await db
      .select()
      .from(inquiryReplyJobs)
      .where(eq(inquiryReplyJobs.inquiryId, draftedInq.id))
    expect(reconciledJob.state).toBe('completed')
    expect(reconciledJob.completionSource).toBe('external')
    expect(reconciledJob.approvedText).toBe('사스 승인 본문')
    expect(reconciledJob.draftVersion).toBe(3)

    const events = await db
      .select()
      .from(inquiryReplyEvents)
      .where(eq(inquiryReplyEvents.inquiryId, draftedInq.id))
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      eventType: 'external_completed',
      fromState: 'approved',
      toState: 'completed',
      actorType: 'collector',
    })

    const [stillProcessingJob] = await db
      .select()
      .from(inquiryReplyJobs)
      .where(eq(inquiryReplyJobs.inquiryId, processingInq.id))
    expect(stillProcessingJob.state).toBe('processing')
    expect(stillProcessingJob.draftVersion).toBe(3)
  })
})

describe('Phase 1 inquiry summary GROUP BY & filters (claim separation + backward compatibility)', () => {

  it('hides completed inquiries by default, shows them with replyStatus=all or completed, and preserves open-first/latest ordering and marketplace answer details', async () => {
    await db.insert(inquiries).values([
      { userId: WORKSPACE_MAIN, marketplaceId: 'ohouse', marketplaceInquiryId: 'old-open', inquiryType: 'product', question: 'open', requestedAt: new Date('2026-12-01T00:00:00Z') },
      { userId: WORKSPACE_MAIN, marketplaceId: 'ohouse', marketplaceInquiryId: 'new-done', inquiryType: 'product', question: 'done', requestedAt: new Date('2026-12-02T00:00:00Z'), answeredAt: new Date('2026-12-03T00:00:00Z'), rawData: { answer: 'marketplace reply' } },
    ])
    // Default view (no replyStatus) hides completed inquiries while summary still counts all
    const defaultActive = await getInquiryWorkbenchData(WORKSPACE_MAIN)
    expect(defaultActive.normalizedReplyStatus).toBe('active')
    expect(defaultActive.total).toBe(1)
    expect(defaultActive.tickets.map((ticket) => ticket.marketplaceReferenceId)).toEqual(['old-open'])
    expect(defaultActive.summary.totals).toMatchObject({ total: 2, unanswered: 1, completed: 1 })

    // Explicit replyStatus='all' includes completed with open-first and latest ordering
    const openFirst = await getInquiryWorkbenchData(WORKSPACE_MAIN, { replyStatus: 'all' })
    expect(openFirst.normalizedReplyStatus).toBe('all')
    expect(openFirst.tickets.map((ticket) => ticket.marketplaceReferenceId)).toEqual(['old-open', 'new-done'])
    expect(openFirst.tickets[1]).toMatchObject({ answerText: 'marketplace reply', answeredAt: new Date('2026-12-03T00:00:00Z') })
    const latest = await getInquiryWorkbenchData(WORKSPACE_MAIN, { replyStatus: 'all', sort: 'latest' })
    expect(latest.tickets.map((ticket) => ticket.marketplaceReferenceId)).toEqual(['new-done', 'old-open'])

    // Explicit replyStatus='completed' returns only completed inquiries
    const completedOnly = await getInquiryWorkbenchData(WORKSPACE_MAIN, { replyStatus: 'completed' })
    expect(completedOnly.normalizedReplyStatus).toBe('completed')
    expect(completedOnly.total).toBe(1)
    expect(completedOnly.tickets.map((ticket) => ticket.marketplaceReferenceId)).toEqual(['new-done'])
  })

  it('separates inquiry summary/stats from claims, scopes to canonical workspace, and supports marketplace + replyStatus + legacy filters', async () => {
    const orderId = '00000000-0000-4000-8000-000000000501'
    await db.insert(orders).values({
      id: orderId,
      userId: WORKSPACE_MAIN,
      internalNo: '90001',
      marketplaceId: 'ohouse',
      marketplaceOrderId: 'OH-ORD-90001',
      buyerName: '가명고객A',
      recipientName: '가명수령인A',
      orderedAt: new Date('2026-12-27T00:00:00Z'),
      totalAmount: '59000',
    })
    await db.insert(orderItems).values({
      orderId,
      productName: '테스트 원목 테이블',
      quantity: 1,
      unitPrice: '59000',
    })

    // Add 3 claims in the SAME workspace — they must NOT pollute /cs/inquiries summary or stats!
    await db.insert(claims).values([
      {
        userId: WORKSPACE_MAIN,
        marketplaceId: 'coupang',
        marketplaceClaimId: 'CLM-1',
        claimType: 'return',
        claimStatus: 'requested',
        reason: '반품 사유',
        requestedAt: new Date('2026-12-28T05:00:00Z'),
      },
      {
        userId: WORKSPACE_MAIN,
        marketplaceId: 'ohouse',
        marketplaceClaimId: 'CLM-2',
        claimType: 'exchange',
        claimStatus: 'processing',
        reason: '교환 사유',
        requestedAt: new Date('2026-12-28T05:05:00Z'),
      },
    ])

    // Add an inquiry in ANOTHER workspace — must NOT appear in WORKSPACE_MAIN!
    await db.insert(inquiries).values({
      userId: WORKSPACE_OTHER,
      marketplaceId: 'zigzag',
      marketplaceInquiryId: 'OTHER-WS-1',
      inquiryType: 'online',
      question: '타 워크스페이스 문의',
      requestedAt: new Date('2026-12-28T04:00:00Z'),
    })

    // Add 7 inquiries across 3 marketplaces covering all 7 states + legacy answered_at
    const inserted = await db
      .insert(inquiries)
      .values([
        {
          userId: WORKSPACE_MAIN,
          marketplaceId: 'ohouse',
          marketplaceInquiryId: 'OH-1',
          orderId,
          inquiryType: 'product',
          question: '테이블 조립 문의',
          requestedAt: new Date('2026-12-28T01:00:00Z'),
        },
        {
          userId: WORKSPACE_MAIN,
          marketplaceId: 'ohouse',
          marketplaceInquiryId: 'OH-2',
          inquiryType: 'product',
          question: '초안 작성된 문의',
          requestedAt: new Date('2026-12-28T01:10:00Z'),
        },
        {
          userId: WORKSPACE_MAIN,
          marketplaceId: 'ohouse',
          marketplaceInquiryId: 'OH-3',
          inquiryType: 'product',
          question: '승인 대기 문의',
          requestedAt: new Date('2026-12-28T01:20:00Z'),
        },
        {
          userId: WORKSPACE_MAIN,
          marketplaceId: 'coupang',
          marketplaceInquiryId: 'CP-1',
          inquiryType: 'online',
          question: '처리중 상태 문의',
          requestedAt: new Date('2026-12-28T01:30:00Z'),
        },
        {
          userId: WORKSPACE_MAIN,
          marketplaceId: 'coupang',
          marketplaceInquiryId: 'CP-2',
          inquiryType: 'online',
          question: '레거시 외부 답변 완료 문의',
          answeredAt: new Date('2026-12-28T02:00:00Z'),
          requestedAt: new Date('2026-12-28T01:40:00Z'),
        },
        {
          userId: WORKSPACE_MAIN,
          marketplaceId: 'onchannel',
          marketplaceInquiryId: 'ON-1',
          inquiryType: 'callcenter',
          question: '보류된 문의',
          requestedAt: new Date('2026-12-28T01:50:00Z'),
        },
        {
          userId: WORKSPACE_MAIN,
          marketplaceId: 'onchannel',
          marketplaceInquiryId: 'ON-2',
          inquiryType: 'callcenter',
          question: '실패 기록 문의',
          requestedAt: new Date('2026-12-28T02:00:00Z'),
        },
      ])
      .returning()

    const byRef = Object.fromEntries(inserted.map((r) => [r.marketplaceInquiryId, r.id]))

    await db.insert(inquiryReplyJobs).values([
      {
        inquiryId: byRef['OH-2'],
        workspaceId: WORKSPACE_MAIN,
        marketplaceId: 'ohouse',
        state: 'drafted',
        draftText: '초안',
        draftVersion: 1,
      },
      {
        inquiryId: byRef['OH-3'],
        workspaceId: WORKSPACE_MAIN,
        marketplaceId: 'ohouse',
        state: 'approved',
        draftText: '승인본',
        approvedText: '승인본',
        draftVersion: 2,
        approvedVersion: 2,
      },
      {
        inquiryId: byRef['CP-1'],
        workspaceId: WORKSPACE_MAIN,
        marketplaceId: 'coupang',
        state: 'processing',
        draftText: '처리본',
        draftVersion: 3,
      },
      {
        inquiryId: byRef['ON-1'],
        workspaceId: WORKSPACE_MAIN,
        marketplaceId: 'onchannel',
        state: 'held',
        draftText: '',
        holdReason: '확인 대기',
        draftVersion: 1,
      },
      {
        inquiryId: byRef['ON-2'],
        workspaceId: WORKSPACE_MAIN,
        marketplaceId: 'onchannel',
        state: 'failed',
        draftText: '실패본',
        lastErrorCode: 'TIMEOUT',
        draftVersion: 2,
      },
    ])

    // 1. Unfiltered /cs/inquiries default view: excludes completed (6 active), while summary totals still report all 7 inquiries (0 claims mixed in!)
    const activeDefault = await getInquiryWorkbenchData(WORKSPACE_MAIN)
    expect(activeDefault.normalizedReplyStatus).toBe('active')
    expect(activeDefault.total).toBe(6)
    expect(activeDefault.tickets.some((t) => t.status === 'completed')).toBe(false)
    expect(activeDefault.stats).toEqual({
      total: 7,
      open: 6,
      logistics: 0,
      marketplaceReply: 6,
      completed: 1,
    })
    expect(activeDefault.summary.totals).toMatchObject({
      unanswered: 2,
      queued_processing: 2,
      completed: 1,
      failed_held: 2,
      pending: 1,
      drafted: 1,
      approved: 1,
      processing: 1,
      failed: 1,
      held: 1,
      total: 7,
    })
    expect(activeDefault.summary.rows.map((r) => r.marketplaceId).sort()).toEqual([
      'coupang',
      'ohouse',
      'onchannel',
    ])

    // 1b. Explicit replyStatus='all' returns all 7 including completed; 'queued' & 'attention' aliases map to buckets
    const allWithCompleted = await getInquiryWorkbenchData(WORKSPACE_MAIN, { replyStatus: 'all' })
    expect(allWithCompleted.normalizedReplyStatus).toBe('all')
    expect(allWithCompleted.total).toBe(7)

    const queuedAlias = await getInquiryWorkbenchData(WORKSPACE_MAIN, { replyStatus: 'queued' })
    expect(queuedAlias.normalizedReplyStatus).toBe('queued_processing')
    expect(queuedAlias.total).toBe(2)

    const attentionAlias = await getInquiryWorkbenchData(WORKSPACE_MAIN, { replyStatus: 'attention' })
    expect(attentionAlias.normalizedReplyStatus).toBe('failed_held')
    expect(attentionAlias.total).toBe(2)

    // Verify /cs mixed dashboard getCsTickets still includes claims + inquiries compatibly
    const mixed = await getCsTickets(WORKSPACE_MAIN)
    expect(mixed.stats.total).toBe(9) // 2 claims + 7 inquiries

    // 2. Click summary cell: ohouse + unanswered -> returns 2 rows (pending + drafted), while summary still shows all 7!
    const ohouseUnanswered = await getInquiryWorkbenchData(WORKSPACE_MAIN, {
      marketplace: 'ohouse',
      replyStatus: 'unanswered',
    })
    expect(ohouseUnanswered.total).toBe(2)
    expect(ohouseUnanswered.tickets.map((t) => t.status).sort()).toEqual(['drafted', 'pending'])
    expect(ohouseUnanswered.summary.totals.total).toBe(7)

    // 2b. Click summary cell: ohouse + queued_processing -> returns 1 row (approved)
    const ohouseQueued = await getInquiryWorkbenchData(WORKSPACE_MAIN, {
      marketplace: 'ohouse',
      replyStatus: 'queued_processing',
    })
    expect(ohouseQueued.total).toBe(1)
    expect(ohouseQueued.tickets.map((t) => t.status)).toEqual(['approved'])
    expect(ohouseQueued.summary.totals.total).toBe(7)

    // 3. Click 0-count cell: ohouse + processing -> returns 0 rows cleanly
    const zeroCell = await getInquiryWorkbenchData(WORKSPACE_MAIN, {
      marketplace: 'ohouse',
      replyStatus: 'processing',
    })
    expect(zeroCell.total).toBe(0)
    expect(zeroCell.tickets).toEqual([])
    expect(zeroCell.normalizedReplyStatus).toBe('processing')
    expect(zeroCell.summary.totals.total).toBe(7)

    // 4. Legacy status=requested and status=completed compatibility
    const legacyRequested = await getInquiryWorkbenchData(WORKSPACE_MAIN, {
      legacyStatus: 'requested',
    })
    expect(legacyRequested.normalizedReplyStatus).toBe('pending')
    expect(legacyRequested.total).toBe(1)
    expect(legacyRequested.tickets[0].marketplaceReferenceId).toBe('OH-1')
    expect(legacyRequested.tickets[0].productName).toBe('테스트 원목 테이블')

    const legacyCompleted = await getInquiryWorkbenchData(WORKSPACE_MAIN, {
      legacyStatus: 'completed',
    })
    expect(legacyCompleted.normalizedReplyStatus).toBe('completed')
    expect(legacyCompleted.total).toBe(1)
    expect(legacyCompleted.tickets[0].marketplaceReferenceId).toBe('CP-2')

    // 5. Search by linked order productName narrows both summary and list while keeping 0-count malls visible
    const searched = await getInquiryWorkbenchData(WORKSPACE_MAIN, {
      search: '원목 테이블',
    })
    expect(searched.total).toBe(1)
    expect(searched.summary.totals.total).toBe(1)
    expect(searched.summary.rows).toHaveLength(3)
  })
})
