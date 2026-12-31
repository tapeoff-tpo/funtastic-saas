import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'
import { eq } from 'drizzle-orm'
import * as schema from '@/lib/db/schema'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'
const STAFF_USER_ID = '00000000-0000-4000-8000-000000000002'
const BOT_TOKEN = 'test-inquiry-media-bot-token'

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

import { POST as ingestInquiriesPost } from '@/app/api/bot/ingest/inquiries/route'
import { GET as botInquiriesGet } from '@/app/api/bot/inquiries/route'
import { POST as shareMediaPost } from '@/app/api/cs/inquiries/[id]/share-media/route'

const pg = new PGlite()
const migrationsDir = path.resolve(process.cwd(), 'src/lib/db/migrations')

function botHeaders(): Record<string, string> {
  return {
    authorization: `Bearer ${BOT_TOKEN}`,
    'content-type': 'application/json',
    'x-bot-id': 'kakaobiz-cs-bot',
  }
}

beforeAll(async () => {
  process.env.BOT_INGEST_API_TOKEN = BOT_TOKEN
  process.env.BOT_INGEST_WORKSPACE_USER_ID = WORKSPACE_USER_ID
  mocks.db = drizzle(pg, { schema })

  await pg.exec(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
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

    CREATE TABLE IF NOT EXISTS marketplace_connections (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      marketplace_id varchar(50) NOT NULL,
      store_alias varchar(100) NOT NULL DEFAULT '',
      display_name varchar(100) NOT NULL DEFAULT '',
      credentials text NOT NULL DEFAULT '',
      status text NOT NULL DEFAULT 'connected',
      metadata jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      internal_no varchar(30) NOT NULL,
      user_id uuid NOT NULL,
      connection_id uuid,
      marketplace_id varchar(50) NOT NULL,
      marketplace_order_id varchar(200) NOT NULL,
      is_copy boolean NOT NULL DEFAULT false,
      status text NOT NULL DEFAULT 'new',
      ordered_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS inquiries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
      marketplace_id varchar(50) NOT NULL,
      marketplace_inquiry_id varchar(255) NOT NULL,
      marketplace_order_id varchar(200),
      inquiry_type varchar(50) NOT NULL DEFAULT 'online',
      question text NOT NULL,
      answered_at timestamptz,
      requested_at timestamptz NOT NULL DEFAULT now(),
      raw_data jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS inquiries_user_market_id_uniq
      ON inquiries (user_id, marketplace_id, marketplace_inquiry_id);
  `)

  await pg.exec(fs.readFileSync(path.join(migrationsDir, '0072_inquiry_reply_jobs.sql'), 'utf8'))

  await pg.exec(`
    INSERT INTO user_profiles (id, email, display_name, role)
    VALUES
      ('${WORKSPACE_USER_ID}', 'admin123@example.com', 'admin123', 'super_admin'),
      ('${STAFF_USER_ID}', 'cs@example.com', 'CS 담당자', 'admin')
    ON CONFLICT DO NOTHING;
  `)
})

afterAll(async () => {
  await pg.close()
})

beforeEach(async () => {
  mocks.authUser = null
  process.env.ORCA_INQUIRY_WEBHOOK_URL = 'https://webhook.example/orca'
  await pg.exec(`
    DELETE FROM inquiry_reply_events;
    DELETE FROM inquiry_reply_jobs;
    DELETE FROM inquiries;
  `)
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete process.env.ORCA_INQUIRY_WEBHOOK_URL
})

describe('inquiry follow-up media merge, reopen, webhook, bot query, and manual share', () => {
  it('merges follow-up photo + mp4 video non-destructively, reopens completed/held inquiry while preserving draft, dispatches inquiry.media_received webhook, and supports GET ?hasMedia=true + manual share', async () => {
    const webhookCalls: Array<{ url: string; body: Record<string, unknown> }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        webhookCalls.push({
          url: String(input),
          body: JSON.parse(String(init?.body ?? '{}')),
        })
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }),
    )

    // 1) Initial inquiry without media
    const initialRes = await ingestInquiriesPost(
      new NextRequest('https://app.example/api/bot/ingest/inquiries', {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify({
          items: [
            {
              marketplaceId: 'kakaobiz',
              inquiryId: 'kakaobiz-_Lscuj-video-case-1',
              question: '상품이 파손되어 왔습니다. 확인 부탁드려요.',
              requestedAt: '2026-12-31T01:00:00+09:00',
            },
          ],
        }),
      }),
    )
    expect(initialRes.status).toBe(200)
    const initialBody = await initialRes.json()
    expect(initialBody.summary.inserted).toBe(1)
    const inquiryId = initialBody.results[0].recordId as string
    expect(webhookCalls).toHaveLength(0)

    // Mark inquiry as completed with an existing draft to verify follow-up media re-exposes it while preserving draft
    const dbInstance = mocks.db as ReturnType<typeof drizzle<typeof schema>>
    await dbInstance
      .update(schema.inquiries)
      .set({
        answeredAt: new Date('2026-12-31T02:00:00Z'),
        rawData: {
          originalText: '상품이 파손되어 왔습니다. 확인 부탁드려요.',
          originalStatus: 'completed',
          answer: '사진 보내주시면 확인하겠습니다.',
        },
      })
      .where(eq(schema.inquiries.id, inquiryId))

    await dbInstance.insert(schema.inquiryReplyJobs).values({
      inquiryId,
      workspaceId: WORKSPACE_USER_ID,
      marketplaceId: 'kakaobiz',
      state: 'completed',
      draftText: '기존 작성해 둔 초안 본문 보존 확인',
      draftVersion: 2,
      authorType: 'manual',
    })

    // 2) dryRun follow-up photo + video -> must return would_update (NEVER skipped_duplicate!)
    const followUpPayload = {
      items: [
        {
          marketplaceId: 'kakaobiz',
          inquiryId: 'kakaobiz-_Lscuj-video-case-1',
          question: '파손 영상이랑 사진 지금 보냅니다.',
          attachments: [
            { url: 'https://cdn.kakao.example/damage-1.jpg', type: 'image' },
            {
              url: 'https://cdn.kakao.example/damage-clip.mp4',
              type: 'video',
              mimeType: 'video/mp4',
              fileName: 'damage-clip.mp4',
            },
          ],
        },
      ],
    }

    const dryRes = await ingestInquiriesPost(
      new NextRequest('https://app.example/api/bot/ingest/inquiries?dryRun=true', {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify(followUpPayload),
      }),
    )
    expect(dryRes.status).toBe(200)
    const dryBody = await dryRes.json()
    expect(dryBody.summary).toMatchObject({
      wouldUpdate: 1,
      skippedDuplicate: 0,
      newMediaAttachedCount: 1,
    })
    expect(dryBody.results[0]).toMatchObject({
      status: 'would_update',
      newMediaAttached: true,
      newMediaCount: 2,
      newMediaUrls: [
        'https://cdn.kakao.example/damage-1.jpg',
        'https://cdn.kakao.example/damage-clip.mp4',
      ],
    })
    expect(webhookCalls).toHaveLength(0)

    // 3) Real follow-up attach -> merges attachments, reopens inquiry, preserves draft, dispatches webhook!
    const followUpRes = await ingestInquiriesPost(
      new NextRequest('https://app.example/api/bot/ingest/inquiries', {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify(followUpPayload),
      }),
    )
    expect(followUpRes.status).toBe(200)
    const followUpBody = await followUpRes.json()
    expect(followUpBody.summary).toMatchObject({
      updated: 1,
      skippedDuplicate: 0,
      newMediaAttachedCount: 1,
    })
    expect(followUpBody.results[0]).toMatchObject({
      status: 'updated',
      newMediaAttached: true,
      newMediaCount: 2,
      mediaWebhookDispatched: true,
    })

    // Verify webhook payload format & zero PII
    expect(webhookCalls).toHaveLength(1)
    expect(webhookCalls[0].url).toBe('https://webhook.example/orca')
    expect(webhookCalls[0].body).toMatchObject({
      event: 'inquiry.media_received',
      inquiryId,
      marketplaceId: 'kakaobiz',
      externalId: 'kakaobiz-_Lscuj-video-case-1',
      isFollowUpAttachment: true,
      isDefectOrDamageCandidate: true,
      newMediaCount: 2,
      mediaTypes: ['image', 'video'],
      detailUrl: `https://funtastic-saas-vercel.vercel.app/cs/inquiries?inquiryId=${inquiryId}`,
    })

    // Verify DB state: reopened (answeredAt === null), draft preserved, followUpMessages saved, media metadata saved
    const [updatedInquiry] = await dbInstance
      .select()
      .from(schema.inquiries)
      .where(eq(schema.inquiries.id, inquiryId))
    expect(updatedInquiry.answeredAt).toBeNull()
    expect(updatedInquiry.question).toBe('상품이 파손되어 왔습니다. 확인 부탁드려요.')
    const rawData = updatedInquiry.rawData as Record<string, unknown>
    expect(rawData.mediaEvidenceReceived).toBe(true)
    expect(typeof rawData.lastMediaReceivedAt).toBe('string')
    expect(rawData.previousAnswer).toBe('사진 보내주시면 확인하겠습니다.')
    expect(Array.isArray(rawData.followUpMessages)).toBe(true)

    const [reopenedJob] = await dbInstance
      .select()
      .from(schema.inquiryReplyJobs)
      .where(eq(schema.inquiryReplyJobs.inquiryId, inquiryId))
    expect(reopenedJob.state).toBe('drafted')
    expect(reopenedJob.draftText).toBe('기존 작성해 둔 초안 본문 보존 확인')
    expect(reopenedJob.needsHumanReview).toBe(true)

    // 4) GET /api/bot/inquiries?hasMedia=true returns normalized attachments + hasVideo
    const mediaListRes = await botInquiriesGet(
      new NextRequest('https://app.example/api/bot/inquiries?hasMedia=true', {
        headers: botHeaders(),
      }),
    )
    expect(mediaListRes.status).toBe(200)
    const mediaListBody = await mediaListRes.json()
    expect(mediaListBody.ok).toBe(true)
    expect(mediaListBody.count).toBe(1)
    expect(mediaListBody.items[0]).toMatchObject({
      id: inquiryId,
      hasMedia: true,
      hasVideo: true,
    })
    expect(mediaListBody.items[0].attachments).toHaveLength(2)
    expect(mediaListBody.items[0].attachments[1].type).toBe('video')

    // 5) Manual share action from UI -> dispatches inquiry.media_share_requested
    mocks.authUser = { id: STAFF_USER_ID, email: 'cs@example.com' }
    const shareRes = await shareMediaPost(
      new NextRequest(`https://app.example/api/cs/inquiries/${inquiryId}/share-media`, {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: inquiryId }) },
    )
    expect(shareRes.status).toBe(200)
    const shareBody = await shareRes.json()
    expect(shareBody).toMatchObject({
      ok: true,
      webhookSent: true,
      mediaCount: 2,
      mediaTypes: ['image', 'video'],
    })
    expect(webhookCalls).toHaveLength(2)
    expect(webhookCalls[1].body).toMatchObject({
      event: 'inquiry.media_share_requested',
      inquiryId,
      marketplaceId: 'kakaobiz',
      externalId: 'kakaobiz-_Lscuj-video-case-1',
      mediaCount: 2,
      mediaTypes: ['image', 'video'],
    })
  })
})
