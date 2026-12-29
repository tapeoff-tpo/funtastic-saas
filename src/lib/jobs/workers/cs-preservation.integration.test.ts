import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/db', () => ({ get db() { return state.db } }))

import { upsertClaim } from './order-collector'
import { upsertInquiries } from '@/lib/orders/inquiry-queries'

const pg = new PGlite()
const uid = '00000000-0000-0000-0000-000000000001'
const otherUid = '00000000-0000-0000-0000-000000000099'
const claim = {
  marketplaceClaimId: 'ref',
  marketplaceId: 'fixture',
  marketplaceOrderId: 'order',
  claimType: 'cancel' as const,
  claimStatus: 'completed' as const,
  reason: 'remote',
  requestedAt: new Date(),
  rawData: { remote: true },
}
const inquiry = {
  marketplaceId: 'fixture',
  marketplaceInquiryId: 'inq',
  marketplaceOrderId: 'order',
  inquiryType: 'online' as const,
  question: 'remote',
  requestedAt: new Date(),
  rawData: { remote: true },
}

beforeAll(async () => {
  state.db = drizzle(pg)
  await pg.exec(`
    CREATE TABLE orders (
      id uuid PRIMARY KEY,
      user_id uuid,
      marketplace_id text,
      marketplace_order_id text
    );
    CREATE TABLE order_items (
      order_id uuid,
      marketplace_item_id text
    );
    CREATE TABLE claims (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid,
      user_id uuid NOT NULL,
      marketplace_id text NOT NULL,
      marketplace_claim_id text NOT NULL,
      claim_type text NOT NULL,
      claim_status text NOT NULL,
      reason text,
      raw_data jsonb,
      requested_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(marketplace_id, marketplace_claim_id)
    );
    CREATE TABLE inquiries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      marketplace_id text NOT NULL,
      marketplace_inquiry_id text NOT NULL,
      marketplace_order_id text,
      order_id uuid,
      inquiry_type text NOT NULL,
      question text NOT NULL,
      answered_at timestamptz,
      requested_at timestamptz NOT NULL,
      raw_data jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(user_id, marketplace_id, marketplace_inquiry_id)
    );
  `)
})

afterAll(async () => pg.close())

describe('CS collection source preservation', () => {
  it('retains unmatched claim without creating an order', async () => {
    expect(
      await upsertClaim({ ...claim, marketplaceClaimId: 'unlinked', marketplaceOrderId: 'missing' }, uid),
    ).toBe(true)
    const r = await pg.query(
      "SELECT order_id, raw_data->>'marketplaceOrderId' AS source_order FROM claims WHERE marketplace_claim_id='unlinked'",
    )
    expect(r.rows).toEqual([{ order_id: null, source_order: 'missing' }])
  })

  it('preserves manual claim on duplicate collection', async () => {
    await pg.query(
      "INSERT INTO orders VALUES ('00000000-0000-0000-0000-000000000002', $1, 'fixture', 'order')",
      [uid],
    )
    await pg.query(
      "INSERT INTO claims(user_id, marketplace_id, marketplace_claim_id, claim_type, claim_status, reason, raw_data, requested_at) VALUES ($1, 'fixture', 'ref', 'cancel', 'requested', 'original', '{\"source\":\"manual-cs\",\"originalText\":\"original\"}', now())",
      [uid],
    )
    expect(await upsertClaim(claim, uid)).toBe(false)
    const r = await pg.query(
      "SELECT reason, claim_status, raw_data FROM claims WHERE marketplace_claim_id='ref'",
    )
    expect(r.rows[0]).toMatchObject({
      reason: 'original',
      claim_status: 'requested',
      raw_data: { source: 'manual-cs', originalText: 'original' },
    })
  })

  it('preserves manual inquiry on duplicate collection', async () => {
    await pg.query(
      "INSERT INTO inquiries(user_id, marketplace_id, marketplace_inquiry_id, inquiry_type, question, raw_data, requested_at) VALUES ($1, 'fixture', 'inq', 'online', 'original', '{\"source\":\"manual\",\"originalText\":\"original\"}', now())",
      [uid],
    )
    expect(await upsertInquiries(uid, 'fixture', [inquiry])).toEqual({ inserted: 0, updated: 0 })
    const r = await pg.query(
      "SELECT question, raw_data FROM inquiries WHERE marketplace_inquiry_id='inq'",
    )
    expect(r.rows[0]).toMatchObject({
      question: 'original',
      raw_data: { source: 'manual', originalText: 'original' },
    })
  })

  it('continues refreshing non-manual claim and inquiry results while keeping order reference', async () => {
    await pg.query(
      "INSERT INTO claims(user_id, marketplace_id, marketplace_claim_id, claim_type, claim_status, reason, raw_data, requested_at) VALUES ($1, 'fixture', 'normal', 'cancel', 'requested', 'old', '{}', now())",
      [uid],
    )
    expect(await upsertClaim({ ...claim, marketplaceClaimId: 'normal', marketplaceOrderId: 'missing-2' }, uid)).toBe(true)
    const c = await pg.query(
      "SELECT reason, claim_status, raw_data->>'marketplaceOrderId' AS source_order FROM claims WHERE marketplace_claim_id='normal'",
    )
    expect(c.rows[0]).toMatchObject({ reason: 'remote', claim_status: 'completed', source_order: 'missing-2' })

    await pg.query(
      "INSERT INTO inquiries(user_id, marketplace_id, marketplace_inquiry_id, inquiry_type, question, raw_data, requested_at) VALUES ($1, 'fixture', 'normal-inquiry', 'online', 'old', '{}', now())",
      [uid],
    )
    expect(
      await upsertInquiries(uid, 'fixture', [
        { ...inquiry, marketplaceInquiryId: 'normal-inquiry', answeredAt: new Date('2026-01-01') },
      ]),
    ).toEqual({ inserted: 0, updated: 1 })
  })

  it('never links an order or overwrites a claim owned by another workspace', async () => {
    await pg.query(
      "INSERT INTO orders VALUES ('00000000-0000-0000-0000-000000000003', $1, 'fixture', 'other-workspace')",
      [otherUid],
    )
    expect(
      await upsertClaim(
        { ...claim, marketplaceClaimId: 'cross-workspace', marketplaceOrderId: 'other-workspace' },
        uid,
      ),
    ).toBe(true)
    const r = await pg.query("SELECT order_id FROM claims WHERE marketplace_claim_id='cross-workspace'")
    expect(r.rows).toEqual([{ order_id: null }])

    expect(
      await upsertClaim(
        { ...claim, marketplaceClaimId: 'cross-workspace', reason: 'hijack', claimStatus: 'rejected' },
        otherUid,
      ),
    ).toBe(false)
    const r2 = await pg.query("SELECT reason, claim_status FROM claims WHERE marketplace_claim_id='cross-workspace'")
    expect(r2.rows[0]).toMatchObject({ reason: 'remote', claim_status: 'completed' })
  })

  it('preserves naver-safe-import claims and inquiries on duplicate collection', async () => {
    await pg.query(
      "INSERT INTO claims(user_id, marketplace_id, marketplace_claim_id, claim_type, claim_status, reason, raw_data, requested_at) VALUES ($1, 'naver', 'naver-safe-clm-1', 'return', 'requested', '원본 사유', '{\"source\":\"naver-safe-import\",\"naverSafeProtected\":true}', now())",
      [uid],
    )
    expect(
      await upsertClaim(
        {
          ...claim,
          marketplaceId: 'naver',
          marketplaceClaimId: 'naver-safe-clm-1',
          claimType: 'return',
          claimStatus: 'completed',
          reason: '덮어쓰기 시도',
        },
        uid,
      ),
    ).toBe(false)
    const claimRow = await pg.query(
      "SELECT claim_status, reason, raw_data FROM claims WHERE marketplace_id='naver' AND marketplace_claim_id='naver-safe-clm-1'",
    )
    expect(claimRow.rows[0]).toMatchObject({
      claim_status: 'requested',
      reason: '원본 사유',
      raw_data: { source: 'naver-safe-import', naverSafeProtected: true },
    })

    await pg.query(
      "INSERT INTO inquiries(user_id, marketplace_id, marketplace_inquiry_id, inquiry_type, question, raw_data, requested_at) VALUES ($1, 'naver', 'naver-safe-inq-1', 'online', '원본 문의', '{\"source\":\"naver-safe-import\",\"naverSafeProtected\":true}', now())",
      [uid],
    )
    expect(
      await upsertInquiries(uid, 'naver', [
        {
          ...inquiry,
          marketplaceId: 'naver',
          marketplaceInquiryId: 'naver-safe-inq-1',
          question: '덮어쓰기 문의',
          answeredAt: new Date('2026-12-22T00:00:00Z'),
        },
      ]),
    ).toEqual({ inserted: 0, updated: 0 })
    const inqRow = await pg.query(
      "SELECT question, answered_at, raw_data FROM inquiries WHERE marketplace_id='naver' AND marketplace_inquiry_id='naver-safe-inq-1'",
    )
    expect(inqRow.rows[0]).toMatchObject({
      question: '원본 문의',
      answered_at: null,
      raw_data: { source: 'naver-safe-import', naverSafeProtected: true },
    })
  })
})
