import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'
import {
  formatInquirySourceDomain,
  resolveInquirySourceUrl,
} from './inquiry-source-url'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'
const BOT_TOKEN = 'test-inquiry-source-url-token'

const state = vi.hoisted(() => ({
  db: null as unknown,
}))

vi.mock('@/lib/db', () => ({
  get db() {
    return state.db
  },
}))
vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null }, error: null }) } }),
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async () => WORKSPACE_USER_ID,
}))
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
}))

import { POST as botInquiriesPost } from '@/app/api/bot/ingest/inquiries/route'

describe('resolveInquirySourceUrl smart fallback & explicit precedence', () => {
  it('prefers explicit safe http/https sourceUrl or externalUrl and ignores unsafe schemes', () => {
    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'coupang',
        marketplaceInquiryId: 'coupang-165001',
        sourceUrl: 'https://wing.coupang.com/tenants/cs/product/inquiries/999',
      }),
    ).toBe('https://wing.coupang.com/tenants/cs/product/inquiries/999')

    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'naver',
        marketplaceInquiryId: 'naver-inq-1',
        rawData: { externalUrl: 'https://sell.smartstore.naver.com/#/custom/123' },
      }),
    ).toBe('https://sell.smartstore.naver.com/#/custom/123')

    // Unsafe javascript: scheme is ignored and safely falls back to marketplace URL
    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'naver',
        marketplaceInquiryId: 'naver-inq-1',
        sourceUrl: 'javascript:alert(1)',
        rawData: { sourceUrl: 'javascript:void(0)' },
      }),
    ).toBe('https://sell.smartstore.naver.com/#/naverpay/qna/customerInquiry')
  })

  it('resolves all supported marketplace fallback URLs accurately', () => {
    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'kakaobiz',
        marketplaceInquiryId: 'kakaobiz-_Lscuj-4887347955797021',
      }),
    ).toBe('https://business.kakao.com/_Lscuj/chats/4887347955797021')

    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'kakaobiz',
        marketplaceInquiryId: 'kakaobiz-funtastic-4887347955797021',
      }),
    ).toBe('https://business.kakao.com/_Lscuj/chats/4887347955797021')

    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'kakaobiz',
        marketplaceInquiryId: 'kakaobiz-unknown-only',
      }),
    ).toBe('https://business.kakao.com/dashboard/')

    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'funtastic-b2b',
        marketplaceInquiryId: 'funtastic-inq-101',
      }),
    ).toBe('https://funtasticb2b.com/admin/inquiries')
    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'funtastic_b2b',
        marketplaceInquiryId: '99',
      }),
    ).toBe('https://funtasticb2b.com/admin/inquiries')

    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'domeggook',
        marketplaceInquiryId: 'domeggook-5511',
      }),
    ).toBe('https://domeggook.com/sc/cs/qnaList')

    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'ownerclan',
        marketplaceInquiryId: 'ownerclan-13243',
      }),
    ).toBe('https://www.ownerclan.com/vender/shop_counsel_view.php?num=13243')
    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'ownerclan',
        marketplaceInquiryId: 'ownerclan-no-number',
      }),
    ).toBe('https://www.ownerclan.com/vender/shop_counsel.php')

    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'domesin',
        marketplaceInquiryId: 'domesin-talk-905778-full',
      }),
    ).toBe('https://www.domesin.com/scm/M_talk/talk_view.html?idx=905778')
    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'domesin',
        marketplaceInquiryId: 'domesin-no-id',
      }),
    ).toBe('https://www.domesin.com/scm/M_talk/talk_list.html')

    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'onchannel',
        marketplaceInquiryId: 'onchannel-req-88',
      }),
    ).toBe('https://www.onchannel.co.kr/admin_new/member_request.php')

    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'coupang',
        marketplaceInquiryId: 'coupang-qna-123',
      }),
    ).toBe('https://wing.coupang.com/tenants/cs/product/inquiries')
    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'coupang',
        marketplaceInquiryId: '1658881234',
      }),
    ).toBe('https://wing.coupang.com/tenants/cs/product/inquiries')
    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'coupang',
        marketplaceInquiryId: 'coupang-cs-555',
      }),
    ).toBe('https://wing.coupang.com/tenants/cs/customer/inquiries')
    expect(
      resolveInquirySourceUrl({
        marketplaceId: 'coupang',
        marketplaceInquiryId: '65112233',
      }),
    ).toBe('https://wing.coupang.com/tenants/cs/customer/inquiries')

    expect(resolveInquirySourceUrl({ marketplaceId: 'naver', marketplaceInquiryId: 'naver-inq-1' }))
      .toBe('https://sell.smartstore.naver.com/#/naverpay/qna/customerInquiry')
    expect(resolveInquirySourceUrl({ marketplaceId: 'smartstore' }))
      .toBe('https://sell.smartstore.naver.com/#/naverpay/qna/customerInquiry')
    expect(resolveInquirySourceUrl({ marketplaceId: 'hyundai-hmall', marketplaceInquiryId: 'hmall-1' }))
      .toBe('https://partner.hmall.com/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'ohouse', marketplaceInquiryId: 'ohouse-1' }))
      .toBe('https://orora.ohou.se/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'ably', marketplaceInquiryId: 'ably-1' }))
      .toBe('https://my.a-bly.com/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'toss-shopping' }))
      .toBe('https://partner-shopping.toss.im/product-qna')
    expect(resolveInquirySourceUrl({ marketplaceId: '11st' })).toBe('https://soffice.11st.co.kr/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'elevenst' })).toBe('https://soffice.11st.co.kr/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'esm' })).toBe('https://www.esmplus.com/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'gmarket' })).toBe('https://www.esmplus.com/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'auction' })).toBe('https://www.esmplus.com/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'ssgmall' })).toBe('https://po.ssgadm.com/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'shinsegae' })).toBe('https://po.shinsegaeadm.com/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'cjonestyle' })).toBe('https://partner.cjonstyle.com/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'gs-shop' })).toBe('https://with.gsshop.com/')
    expect(resolveInquirySourceUrl({ marketplaceId: '10x10' })).toBe('https://webadmin.10x10.co.kr/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'banana-b2b' })).toBe('https://bananab2b.com/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'zigzag' })).toBe('https://partner.kakaostyle.com/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'kakao-store' })).toBe('https://store-sell.kakao.com/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'kakao-gift' })).toBe('https://gift-biz.kakao.com/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'always' })).toBe('https://ilevit.alwayz.co/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'thirtymall' })).toBe('https://partner.thirtymall.com/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'tobizon' })).toBe('https://www.tobizon.co.kr/')
    expect(resolveInquirySourceUrl({ marketplaceId: 'nsmall' })).toBe('https://nicem.nsmall.com/')
  })

  it('formats safe domain labels cleanly', () => {
    expect(formatInquirySourceDomain('https://www.ownerclan.com/vender/shop_counsel_view.php?num=1')).toBe('ownerclan.com')
    expect(formatInquirySourceDomain('https://business.kakao.com/_Lscuj/chats/123')).toBe('business.kakao.com')
    expect(formatInquirySourceDomain('javascript:alert(1)')).toBeNull()
  })
})

describe('POST /api/bot/ingest/inquiries non-destructive sourceUrl / externalUrl upsert', () => {
  const pg = new PGlite()

  beforeAll(async () => {
    process.env.BOT_INGEST_API_TOKEN = BOT_TOKEN
    process.env.BOT_INGEST_WORKSPACE_USER_ID = WORKSPACE_USER_ID
    state.db = drizzle(pg, { schema })
    await pg.exec(`
      CREATE TYPE order_status AS ENUM ('new', 'confirmed', 'preparing', 'ready', 'shipped', 'delivering', 'delivered', 'cancelled');
      CREATE TABLE marketplace_connections (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        marketplace_id varchar(50) NOT NULL,
        store_alias varchar(100) NOT NULL DEFAULT 'default',
        display_name text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE orders (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        internal_no varchar(8) NOT NULL,
        user_id uuid NOT NULL,
        marketplace_id varchar(50) NOT NULL,
        marketplace_order_id varchar(200) NOT NULL,
        status order_status NOT NULL DEFAULT 'new',
        buyer_name varchar(200) NOT NULL DEFAULT '',
        recipient_name varchar(200) NOT NULL DEFAULT '',
        ordered_at timestamptz NOT NULL DEFAULT now(),
        total_amount numeric(12, 2) NOT NULL DEFAULT '0',
        is_copy boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE inquiries (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        order_id uuid REFERENCES orders(id),
        user_id uuid NOT NULL,
        marketplace_id varchar(50) NOT NULL,
        marketplace_inquiry_id varchar(255) NOT NULL,
        marketplace_order_id varchar(200),
        inquiry_type varchar(30) NOT NULL DEFAULT 'online',
        question text NOT NULL,
        requested_at timestamptz NOT NULL,
        answered_at timestamptz,
        raw_data jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX inquiries_user_market_ext_uniq
        ON inquiries (user_id, marketplace_id, marketplace_inquiry_id);
    `)
  })

  beforeEach(async () => {
    await pg.exec('TRUNCATE inquiries, orders RESTART IDENTITY;')
  })

  afterAll(async () => {
    await pg.close()
  })

  it('stores externalUrl on insert, updates non-destructively when new sourceUrl arrives, preserves existing URL when blank, and blocks javascript: URLs', async () => {
    // 1. Insert with externalUrl
    const res1 = await botInquiriesPost(
      new NextRequest('http://localhost/api/bot/ingest/inquiries', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${BOT_TOKEN}`,
        },
        body: JSON.stringify({
          marketplaceId: 'ownerclan',
          inquiries: [
            {
              inquiryId: 'ownerclan-13243',
              question: '배송 일정 문의드립니다.',
              requestedAt: '2026-12-31 09:00:00',
              externalUrl: 'https://www.ownerclan.com/vender/shop_counsel_view.php?num=13243',
            },
          ],
        }),
      }),
    )
    expect(res1.status).toBe(200)
    const body1 = await res1.json()
    expect(body1.results[0].status).toBe('inserted')

    let [row] = (
      await pg.query<{ raw_data: Record<string, unknown> }>(
        `SELECT raw_data FROM inquiries WHERE marketplace_inquiry_id = 'ownerclan-13243'`,
      )
    ).rows
    expect(row.raw_data.sourceUrl).toBe('https://www.ownerclan.com/vender/shop_counsel_view.php?num=13243')

    // 2. Re-upsert with empty sourceUrl -> MUST preserve existing stored sourceUrl!
    const res2 = await botInquiriesPost(
      new NextRequest('http://localhost/api/bot/ingest/inquiries', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${BOT_TOKEN}`,
        },
        body: JSON.stringify({
          marketplaceId: 'ownerclan',
          inquiries: [
            {
              inquiryId: 'ownerclan-13243',
              question: '배송 일정 문의드립니다.',
              requestedAt: '2026-12-31 09:00:00',
              sourceUrl: '',
            },
          ],
        }),
      }),
    )
    expect(res2.status).toBe(200)
    ;[row] = (
      await pg.query<{ raw_data: Record<string, unknown> }>(
        `SELECT raw_data FROM inquiries WHERE marketplace_inquiry_id = 'ownerclan-13243'`,
      )
    ).rows
    expect(row.raw_data.sourceUrl).toBe('https://www.ownerclan.com/vender/shop_counsel_view.php?num=13243')

    // 3. Re-upsert with a newer specific sourceUrl -> MUST non-destructively update!
    const res3 = await botInquiriesPost(
      new NextRequest('http://localhost/api/bot/ingest/inquiries', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${BOT_TOKEN}`,
        },
        body: JSON.stringify({
          marketplaceId: 'ownerclan',
          inquiries: [
            {
              inquiryId: 'ownerclan-13243',
              sourceUrl: 'https://www.ownerclan.com/vender/shop_counsel_view.php?num=13243&tab=detail',
            },
          ],
        }),
      }),
    )
    expect(res3.status).toBe(200)
    const body3 = await res3.json()
    expect(body3.results[0].status).toBe('updated')
    ;[row] = (
      await pg.query<{ raw_data: Record<string, unknown> }>(
        `SELECT raw_data FROM inquiries WHERE marketplace_inquiry_id = 'ownerclan-13243'`,
      )
    ).rows
    expect(row.raw_data.sourceUrl).toBe('https://www.ownerclan.com/vender/shop_counsel_view.php?num=13243&tab=detail')

    // 4. Reject javascript: URL
    const res4 = await botInquiriesPost(
      new NextRequest('http://localhost/api/bot/ingest/inquiries', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${BOT_TOKEN}`,
        },
        body: JSON.stringify({
          marketplaceId: 'ownerclan',
          inquiries: [
            {
              inquiryId: 'ownerclan-xss',
              question: '테스트',
              requestedAt: '2026-12-31 09:00:00',
              sourceUrl: 'javascript:alert(1)',
            },
          ],
        }),
      }),
    )
    expect(res4.status).toBe(200)
    const body4 = await res4.json()
    expect(body4.results[0]).toMatchObject({
      status: 'error',
      reasonCode: 'INVALID_SOURCE_URL',
    })
  })
})
