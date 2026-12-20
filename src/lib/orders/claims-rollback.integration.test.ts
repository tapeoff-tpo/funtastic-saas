import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/db', () => ({ get db() { return state.db } }))
import { getClaims } from './claims-queries'

const client = new PGlite()
beforeAll(async () => {
  await client.exec(`
    CREATE TABLE orders (id uuid PRIMARY KEY, buyer_name text, recipient_name text, marketplace_order_id text);
    CREATE TABLE order_items (order_id uuid, product_name text);
    CREATE TABLE claims (id uuid PRIMARY KEY, order_id uuid, user_id uuid NOT NULL, marketplace_id text NOT NULL, marketplace_claim_id text NOT NULL, claim_type text NOT NULL, claim_status text NOT NULL, reason text, raw_data jsonb, requested_at timestamptz NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL);
    INSERT INTO claims VALUES ('00000000-0000-0000-0000-000000000010', NULL, '00000000-0000-0000-0000-000000000001', 'fixture', 'fixture-ref', 'cancel', 'requested', 'fixture', '{"marketplaceOrderId":"fixture-order"}', now(), now(), now());
  `)
  state.db = drizzle(client)
})
afterAll(async () => { await client.close() })
describe('registration pause preserves unlinked claims', () => {
  it('lists and counts an orderless claim without changing it', async () => {
    const result = await getClaims('00000000-0000-0000-0000-000000000001', {})
    expect(result.total).toBe(1)
    expect(result.claims[0]).toMatchObject({ orderId: null, marketplaceOrderId: 'fixture-order', claimType: 'cancel' })
    const row = await client.query('SELECT count(*)::int AS count FROM claims WHERE order_id IS NULL')
    expect(row.rows[0]).toEqual({ count: 1 })
  })
})
