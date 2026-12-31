import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import * as schema from '@/lib/db/schema'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'

const mocks = vi.hoisted(() => ({
  db: null as unknown,
}))

vi.mock('@/lib/db', () => ({
  get db() {
    return mocks.db
  },
}))

import { getInquiryWorkbenchData } from './inquiry-workbench-queries'
import { isRawInquiryDataCompleted } from './inquiry-reply'

const pg = new PGlite()

beforeAll(async () => {
  mocks.db = drizzle(pg, { schema })
  await pg.exec(`
    CREATE TYPE order_status AS ENUM ('new', 'confirmed', 'preparing', 'ready', 'shipped', 'delivering', 'delivered', 'cancelled');

    CREATE TABLE marketplace_connections (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      marketplace_id varchar(50) NOT NULL,
      store_alias varchar(100) NOT NULL DEFAULT 'default',
      display_name text NOT NULL,
      metadata jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      internal_no varchar(8) NOT NULL,
      user_id uuid NOT NULL,
      connection_id uuid,
      marketplace_id varchar(50) NOT NULL,
      marketplace_order_id varchar(200) NOT NULL,
      status order_status NOT NULL DEFAULT 'new',
      buyer_name varchar(200) NOT NULL DEFAULT '구매자',
      recipient_name varchar(200) NOT NULL DEFAULT '수령자',
      ordered_at timestamptz NOT NULL DEFAULT now(),
      total_amount numeric(12, 2) NOT NULL DEFAULT '10000',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE order_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_name text NOT NULL,
      quantity integer NOT NULL DEFAULT 1,
      unit_price numeric(12, 2) NOT NULL DEFAULT '10000'
    );

    CREATE TABLE inquiries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid REFERENCES orders(id),
      user_id uuid NOT NULL,
      marketplace_id varchar(50) NOT NULL,
      marketplace_inquiry_id varchar(200) NOT NULL,
      marketplace_order_id varchar(200),
      inquiry_type varchar(50) NOT NULL DEFAULT 'product',
      question text NOT NULL,
      answered_at timestamptz,
      raw_data jsonb,
      requested_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX inquiries_marketplace_unique ON inquiries (marketplace_id, marketplace_inquiry_id);

    CREATE TABLE inquiry_reply_jobs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      inquiry_id uuid NOT NULL UNIQUE REFERENCES inquiries(id) ON DELETE CASCADE,
      workspace_id uuid NOT NULL,
      marketplace_id varchar(50) NOT NULL,
      state varchar(30) NOT NULL DEFAULT 'pending',
      draft_text text NOT NULL DEFAULT '',
      draft_version integer NOT NULL DEFAULT 0,
      author_type varchar(20) NOT NULL DEFAULT 'manual',
      author_id uuid,
      bot_draft_by varchar(120),
      needs_human_review boolean NOT NULL DEFAULT false,
      review_reason text,
      draft_updated_at timestamptz,
      approved_text text,
      approved_version integer,
      approved_revision varchar(64),
      approved_by uuid,
      approved_at timestamptz,
      hold_reason text,
      completion_source varchar(20),
      completed_at timestamptz,
      external_answered_at timestamptz,
      marketplace_receipt_id varchar(200),
      claim_id varchar(120),
      worker_id varchar(120),
      lease_expires_at timestamptz,
      last_error_code varchar(64),
      last_error_summary text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `)
})

beforeEach(async () => {
  await pg.exec('TRUNCATE inquiry_reply_jobs, inquiries, order_items, orders RESTART IDENTITY;')
})

afterAll(async () => {
  await pg.close()
})

describe('/cs/inquiries hide completed & already-answered inquiries (12/23, 12/30 etc.)', () => {
  it('detects all raw_data completed/answered patterns accurately while keeping open rows active', () => {
    expect(isRawInquiryDataCompleted({ originalStatus: '답변완료' })).toBe(true)
    expect(isRawInquiryDataCompleted({ answerStatus: 'ANSWERED' })).toBe(true)
    expect(isRawInquiryDataCompleted({ status: 'closed' })).toBe(true)
    expect(isRawInquiryDataCompleted({ isAnswered: 'true' })).toBe(true)
    expect(isRawInquiryDataCompleted({ answer: '이미 답변 완료했습니다.' })).toBe(true)

    expect(isRawInquiryDataCompleted({ originalStatus: 'requested', answer: null })).toBe(false)
    expect(isRawInquiryDataCompleted({ status: 'PENDING', isAnswered: false })).toBe(false)
    expect(isRawInquiryDataCompleted(null)).toBe(false)
  })

  it('excludes 12/23 & 12/30 completed/answered inquiries (job completed, answered_at, raw_data completed) from default list, mall filter, and active counts', async () => {
    // 1. 12/23 completed via inquiry_reply_jobs.state = 'completed'
    const [dec23JobCompleted] = await pg
      .query<{ id: string }>(
        `INSERT INTO inquiries (user_id, marketplace_id, marketplace_inquiry_id, question, requested_at, answered_at, raw_data)
         VALUES ($1, 'onchannel', 'onchannel-req-194407', '12/23 완료 온채널 문의', '2026-12-23T08:38:46Z', '2026-12-23T11:06:37Z', '{"originalStatus":"completed"}'::jsonb)
         RETURNING id`,
        [WORKSPACE_USER_ID],
      )
      .then((r) => r.rows)
    await pg.query(
      `INSERT INTO inquiry_reply_jobs (inquiry_id, workspace_id, marketplace_id, state, draft_text)
       VALUES ($1, $2, 'onchannel', 'completed', '답변 완료')`,
      [dec23JobCompleted.id, WORKSPACE_USER_ID],
    )

    // 2. 12/23 legacy answered_at IS NOT NULL with NO inquiry_reply_jobs row
    await pg.query(
      `INSERT INTO inquiries (user_id, marketplace_id, marketplace_inquiry_id, question, requested_at, answered_at, raw_data)
       VALUES ($1, 'ownerclan', 'ownerclan-inq-63259439', '12/23 기답변 오너클랜 문의', '2026-12-23T08:39:11Z', '2026-12-23T07:31:00Z', '{"originalStatus":"completed","answer":"공급사 답변 완료"}'::jsonb)`,
      [WORKSPACE_USER_ID],
    )

    // 3. 12/30 raw_data indicates already answered (no answered_at & no reply job row!)
    await pg.query(
      `INSERT INTO inquiries (user_id, marketplace_id, marketplace_inquiry_id, question, requested_at, answered_at, raw_data)
       VALUES ($1, 'ohouse', 'ohouse-cx-1000744086', '12/30 raw_data 답변완료 오늘의집 문의', '2026-12-30T02:43:00Z', NULL, '{"answerStatus":"답변완료"}'::jsonb)`,
      [WORKSPACE_USER_ID],
    )

    // 4. 12/30 raw_data has non-empty answer text (no answered_at & no reply job row!)
    await pg.query(
      `INSERT INTO inquiries (user_id, marketplace_id, marketplace_inquiry_id, question, requested_at, answered_at, raw_data)
       VALUES ($1, 'kakaobiz', 'kakaobiz-_Lscuj-4898741806019832', '12/30 answer 텍스트 보유 카카오 문의', '2026-12-30T08:10:51Z', NULL, '{"answer":"처리 완료 안내드렸습니다."}'::jsonb)`,
      [WORKSPACE_USER_ID],
    )

    // 5. Genuine active inquiry (drafted, unanswered)
    const [activeRow] = await pg
      .query<{ id: string }>(
        `INSERT INTO inquiries (user_id, marketplace_id, marketplace_inquiry_id, question, requested_at, answered_at, raw_data)
         VALUES ($1, 'kakaobiz', 'kakaobiz-_Lscuj-4887347955797021', '12/31 미답변 활성 문의', '2026-12-31T00:19:26Z', NULL, '{"originalStatus":"requested"}'::jsonb)
         RETURNING id`,
        [WORKSPACE_USER_ID],
      )
      .then((r) => r.rows)
    await pg.query(
      `INSERT INTO inquiry_reply_jobs (inquiry_id, workspace_id, marketplace_id, state, draft_text)
       VALUES ($1, $2, 'kakaobiz', 'drafted', '초안 준비중')`,
      [activeRow.id, WORKSPACE_USER_ID],
    )

    // Default active view: ONLY the 1 active inquiry is returned; ALL 4 completed/answered rows are excluded
    const defaultResult = await getInquiryWorkbenchData(WORKSPACE_USER_ID, {})
    expect(defaultResult.normalizedReplyStatus).toBe('active')
    expect(defaultResult.total).toBe(1)
    expect(defaultResult.tickets.map((t) => t.marketplaceReferenceId)).toEqual([
      'kakaobiz-_Lscuj-4887347955797021',
    ])

    // Active summary counts exclude all 4 completed rows
    expect(
      defaultResult.summary.totals.unanswered
        + defaultResult.summary.totals.queued_processing
        + defaultResult.summary.totals.failed_held,
    ).toBe(1)
    expect(defaultResult.summary.totals.completed).toBe(4)

    // Completed-only malls (onchannel, ownerclan, ohouse) are excluded from default marketplaces dropdown
    expect(defaultResult.marketplaces.map((m) => m.value)).toEqual(['kakaobiz'])

    // Filtering by kakaobiz in default active mode STILL excludes the 12/30 completed kakaobiz inquiry
    const mallFiltered = await getInquiryWorkbenchData(WORKSPACE_USER_ID, {
      marketplace: 'kakaobiz',
    })
    expect(mallFiltered.total).toBe(1)
    expect(mallFiltered.tickets[0].marketplaceReferenceId).toBe('kakaobiz-_Lscuj-4887347955797021')

    // Explicitly toggling [완료 내역 보기] (replyStatus='completed') reveals all 4 completed rows
    const completedHistory = await getInquiryWorkbenchData(WORKSPACE_USER_ID, {
      replyStatus: 'completed',
    })
    expect(completedHistory.total).toBe(4)
    expect(completedHistory.tickets.map((t) => t.marketplaceReferenceId).sort()).toEqual([
      'kakaobiz-_Lscuj-4898741806019832',
      'ohouse-cx-1000744086',
      'onchannel-req-194407',
      'ownerclan-inq-63259439',
    ])
  })
})
