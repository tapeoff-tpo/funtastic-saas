import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { getTableColumns, getTableName } from 'drizzle-orm'
import * as schema from '@/lib/db/schema'

const url = process.env.BOT_INGEST_ISOLATED_DATABASE_URL
const safe = (() => { try { const u = new URL(url ?? ''); return ['127.0.0.1', 'localhost'].includes(u.hostname) && u.pathname === '/bot_ingest_test' } catch { return false } })()
const state = vi.hoisted(() => ({ db: null as unknown as typeof import('@/lib/db').db }))
vi.mock('@/lib/db', () => ({ get db() { return state.db } }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), updateTag: vi.fn() }))
import { runBotIngest } from './service'
import { saveNormalizedOrdersForConnection } from '@/lib/jobs/workers/order-collector'

const workspace = '00000000-0000-4000-8000-000000000001'
const connection = '00000000-0000-4000-8000-000000000002'
const order = { marketplaceId: 'ably', marketplaceOrderId: 'RACE-1', marketplaceStatus: 'new', status: 'new' as const, buyerName: 'buyer', recipientName: 'recipient', shippingAddress: { zipCode: '', address1: 'address' }, orderedAt: new Date('2026-01-01T00:00:00Z'), totalAmount: 10, items: [{ marketplaceItemId: 'line-1', productName: 'original', quantity: 1, unitPrice: 10 }], rawData: {} }
const bot = () => runBotIngest({ userId: workspace, botId: 'test', dryRun: false, entries: [{ index: 0, hintedEntityType: 'order', hintedMarketplaceId: 'ably', raw: { ...order, orderedAt: order.orderedAt.toISOString() } }] })
const collector = () => saveNormalizedOrdersForConnection({ userId: workspace, connectionId: connection, marketplaceId: 'ably', normalizedOrders: [order] })

;(safe ? describe : describe.skip)('PostgreSQL collection identity concurrency', () => {
  const client = postgres(url!, { max: 6 })
  beforeAll(async () => {
    for (const table of [schema.marketplaceConnections, schema.orders, schema.orderItems]) {
      const columns = Object.values(getTableColumns(table)).map((col) => {
        const enumTypes = ['order_status', 'auth_type', 'connection_status']
        const type = enumTypes.includes(col.getSQLType()) ? 'text' : col.getSQLType()
        const defaultValue = col.name === 'id' ? ' DEFAULT gen_random_uuid()' : col.name === 'is_copy' ? ' DEFAULT false' : ['created_at', 'updated_at'].includes(col.name) ? ' DEFAULT now()' : ''
        return `"${col.name}" ${type}${defaultValue}`
      })
      await client.unsafe(`CREATE TABLE "${getTableName(table)}" (${columns.join(', ')})`)
    }
    await client`CREATE TABLE shipments (order_id uuid)`
    await client`CREATE TABLE claims (order_id uuid)`
    await client`CREATE TABLE shipment_group_orders (order_id uuid)`
    await client`CREATE UNIQUE INDEX orders_marketplace_unique ON orders (marketplace_id, marketplace_order_id) WHERE is_copy = false`
    state.db = drizzle(client, { schema })
  })
  beforeEach(async () => {
    await client`TRUNCATE order_items, orders, marketplace_connections`
    await client`INSERT INTO marketplace_connections (id, user_id, marketplace_id, store_alias, display_name) VALUES (${connection}, ${workspace}, 'ably', 'default', 'test')`
  })
  afterAll(async () => { await client.end() })
  it('serializes independent bot requests', async () => {
    const reports = await Promise.all([bot(), bot()])
    expect(reports.map((r) => r.results[0].status).sort()).toEqual(['inserted', 'skipped_duplicate'])
    expect((await client`SELECT count(*)::int AS n FROM orders`)[0].n).toBe(1)
  })
  it('serializes bot and collector without changing source items', async () => {
    await Promise.all([bot(), collector()])
    const rows = await client`SELECT id FROM orders WHERE marketplace_id = 'ably' AND marketplace_order_id = 'RACE-1'`
    expect(rows).toHaveLength(1)
    expect((await client`SELECT product_name, quantity FROM order_items`)).toMatchObject([{ product_name: 'original', quantity: 1 }])
  })
  it('does not create a parent when only a split copy remains', async () => {
    await client`INSERT INTO orders (user_id, marketplace_id, marketplace_order_id, is_copy) VALUES (${workspace}, 'ably', 'RACE-1', true)`
    await Promise.all([bot(), collector()])
    expect(await client`SELECT is_copy FROM orders`).toEqual([{ is_copy: true }])
  })
})
