import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { getTableColumns, getTableName } from 'drizzle-orm'
import { orders, orderItems } from '@/lib/db/schema'
import { NextRequest } from 'next/server'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/db', () => ({ get db() { return state.db } }))
vi.mock('@/lib/auth/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: '00000000-0000-4000-8000-000000000001' } } }) } }) }))
vi.mock('@/lib/admin-accounts/queries', () => ({ getWorkspaceUserId: async () => '00000000-0000-4000-8000-000000000001' }))
import { POST } from '@/app/api/orders/split-sets/route'

const client = new PGlite()
const id = '00000000-0000-4000-8000-000000000002'
const itemId = '00000000-0000-4000-8000-000000000003'
async function post() { return POST(new NextRequest('http://localhost/api/orders/split-sets', { method: 'POST', body: JSON.stringify({ orderIds: [id] }) })) }

beforeAll(async () => {
  for (const table of [orders, orderItems]) {
    const columns = Object.values(getTableColumns(table)).map(col => `"${col.name}" ${col.getSQLType() === 'order_status' ? 'text' : col.getSQLType()}${col.name === 'id' ? ' DEFAULT gen_random_uuid()' : ''}`)
    await client.exec(`CREATE TABLE "${getTableName(table)}" (${columns.join(', ')})`)
  }
  state.db = drizzle(client)
})
beforeEach(async () => {
  await client.exec(`TRUNCATE orders, order_items;
    INSERT INTO orders (id,user_id,marketplace_id,marketplace_order_id,status,mapped_at,raw_data) VALUES ('${id}','00000000-0000-4000-8000-000000000001','fictional','fictional-3-set','new',now(),'{"original":"preserve"}');
    INSERT INTO order_items (id,order_id,product_name,quantity,unit_price,locked_mapping_code_id,locked_quantity,locked_at) VALUES ('${itemId}','${id}','fictional 3-component set',2,100,'00000000-0000-4000-8000-000000000004',6,now())`)
})
afterAll(async () => { await client.close() })

describe('mapped set split safety guard', () => {
  it('rejects repeated mapped splits without changing the source or locked snapshot', async () => {
    const before = await client.query('SELECT * FROM order_items')
    for (let i = 0; i < 2; i++) {
      const res = await post()
      expect(res.status).toBe(409)
      expect((await res.json()).code).toBe('mapped_component_snapshot_unavailable')
    }
    expect((await client.query('SELECT * FROM order_items')).rows).toEqual(before.rows)
    expect((await client.query('SELECT count(*)::int AS n FROM orders')).rows[0]).toEqual({ n: 1 })
    expect((await client.query('SELECT raw_data FROM orders')).rows[0]).toEqual({ raw_data: { original: 'preserve' } })
  })
  it('leaves an already split order untouched', async () => {
    await client.exec(`UPDATE orders SET raw_data = '{"setSplit":{"original":true}}'`)
    expect(await (await post()).json()).toMatchObject({ splitOrders: 0, skipped: 1 })
  })
})
