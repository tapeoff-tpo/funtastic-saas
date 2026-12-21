import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/db', () => ({ get db() { return state.db } }))

import { getClaims } from './claims-queries'
import { POST as manualPost } from '@/app/api/cs/manual/route'

const client = new PGlite()

beforeAll(async () => {
  await client.exec(`
    CREATE TABLE orders (id uuid PRIMARY KEY, buyer_name text, recipient_name text, marketplace_order_id text);
    CREATE TABLE order_items (order_id uuid, product_name text);
    CREATE TABLE claims (
      id uuid PRIMARY KEY,
      order_id uuid,
      user_id uuid NOT NULL,
      marketplace_id text NOT NULL,
      marketplace_claim_id text NOT NULL,
      claim_type text NOT NULL,
      claim_status text NOT NULL,
      reason text,
      raw_data jsonb,
      requested_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL
    );
    INSERT INTO claims VALUES (
      '00000000-0000-0000-0000-000000000010',
      NULL,
      '00000000-0000-0000-0000-000000000001',
      'fixture',
      'fixture-ref',
      'cancel',
      'requested',
      'fixture',
      '{"source":"manual-cs","marketplaceOrderId":"fixture-order"}',
      now(),
      now(),
      now()
    );
  `)
  state.db = drizzle(client)
})

afterEach(() => {
  delete process.env.CS_MANUAL_REGISTRATION_PAUSED
})

afterAll(async () => {
  await client.close()
})

describe('compatible pause rollback preserves unlinked claims', () => {
  it('blocks new manual registration with 503 while listing and counting orderless claims unchanged', async () => {
    process.env.CS_MANUAL_REGISTRATION_PAUSED = 'true'
    const res = await manualPost(
      new NextRequest('http://localhost/api/cs/manual', {
        method: 'POST',
        body: JSON.stringify({
          source: 'claim',
          marketplaceId: 'fixture',
          referenceId: 'new-ref',
          orderNumber: 'new-order',
          type: 'return',
          status: 'requested',
          originalText: 'paused',
        }),
      }),
    )
    expect(res.status).toBe(503)
    expect(res.headers.get('cache-control')).toBe('no-store')

    const result = await getClaims('00000000-0000-0000-0000-000000000001', {})
    expect(result.total).toBe(1)
    expect(result.claims[0]).toMatchObject({
      orderId: null,
      marketplaceOrderId: 'fixture-order',
      claimType: 'cancel',
    })
    const row = await client.query('SELECT count(*)::int AS count FROM claims WHERE order_id IS NULL')
    expect(row.rows[0]).toEqual({ count: 1 })
  })
})
