import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { getTableColumns, getTableName } from 'drizzle-orm'
import { orders, orderItems, shipments, orderChangeLogs } from '@/lib/db/schema'

const state = vi.hoisted(() => ({ db: null as unknown, allowed: true }))
vi.mock('@/lib/db', () => ({ get db() { return state.db } }))
vi.mock('@/lib/auth/current-user', () => ({ getCurrentUser: async () => ({ id: '00000000-0000-4000-8000-000000000001', mustChangePassword: false }) }))
vi.mock('@/lib/auth/menu-access', () => ({ getUserMenuAccess: async () => state.allowed ? { superAdmin: true, allowedMenus: null } : null }))
vi.mock('@/lib/admin-accounts/queries', () => ({ getWorkspaceUserId: async () => '00000000-0000-4000-8000-000000000001' }))
import { POST } from '@/app/api/orders/repair-items/route'
const client = new PGlite()
const orderId = '00000000-0000-4000-8000-000000000002'
const itemId = '00000000-0000-4000-8000-000000000003'
const input = { orderId, itemId, orderNumber: 'fictional-1', marketplaceId: 'fixture', productName: 'fixture product', optionText: 'fixture option' }
async function post(data: object) { return POST(new Request('http://localhost/api/orders/repair-items', { method: 'POST', body: JSON.stringify(data) })) }

beforeAll(async () => {
  for (const table of [orders, orderItems, shipments, orderChangeLogs]) {
    const columns = Object.values(getTableColumns(table)).map(col => {
      let type = col.getSQLType()
      if (['order_status', 'upload_status'].includes(type)) type = 'text'
      return `"${col.name}" ${type}${col.name === 'id' ? ' DEFAULT gen_random_uuid()' : ''}`
    })
    await client.exec(`CREATE TABLE "${getTableName(table)}" (${columns.join(', ')})`)
  }
  state.db = drizzle(client)
})
beforeEach(async () => {
  state.allowed = true
  await client.exec(`TRUNCATE orders, order_items, shipments, order_change_logs;
    INSERT INTO orders (id, user_id, marketplace_id, marketplace_order_id, status, is_copy, recipient_name, shipping_address, raw_data) VALUES ('${orderId}', '00000000-0000-4000-8000-000000000001', 'fixture', 'fictional-1', 'new', false, 'private fixture', '{"address1":"private fixture"}', '{"unrelated":"preserve"}');
    INSERT INTO order_items (id, order_id, product_name, quantity, unit_price) VALUES ('${itemId}', '${orderId}', '상품명미확인', 2, 100);`)
})
afterAll(async () => { await client.close() })

describe('isolated repair API', () => {
  it('previews without writes, applies atomically, preserves unrelated data and refuses replay', async () => {
    const preview = await post(input)
    expect(preview.status).toBe(200)
    const data = await preview.json()
    expect(data.applied).toBe(false)
    expect(JSON.stringify(data)).not.toContain('private fixture')
    let row = await client.query('SELECT product_name FROM order_items')
    expect(row.rows[0]).toEqual({ product_name: '상품명미확인' })
    expect((await post({ ...input, apply: true, previewToken: data.previewToken })).status).toBe(200)
    row = await client.query('SELECT product_name, option_text, quantity, locked_sku FROM order_items')
    expect(row.rows[0]).toEqual({ product_name: 'fixture product', option_text: 'fixture option', quantity: 2, locked_sku: null })
    expect((await client.query('SELECT recipient_name, raw_data FROM orders')).rows[0]).toEqual({ recipient_name: 'private fixture', raw_data: { unrelated: 'preserve' } })
    expect((await client.query('SELECT count(*)::int AS n FROM order_change_logs')).rows[0]).toEqual({ n: 1 })
    expect((await post({ ...input, apply: true, previewToken: data.previewToken })).status).toBe(409)
  })
  it('rejects unauthorized, ambiguous, mapped, shipped, cancelled and changed orders', async () => {
    state.allowed = false; expect((await post(input)).status).toBe(403); state.allowed = true
    expect((await post({ ...input, orderNumber: 'other' })).status).toBe(409)
    const preview = await (await post(input)).json()
    await client.exec(`UPDATE orders SET mapped_at = now()`)
    expect((await post({ ...input, apply: true, previewToken: preview.previewToken })).status).toBe(409)
    await client.exec(`UPDATE orders SET mapped_at = null, status = 'shipped'`)
    expect((await post(input)).status).toBe(409)
    await client.exec(`UPDATE orders SET status = 'new', marketplace_status = 'cancelled'`)
    expect((await post(input)).status).toBe(409)
    await client.exec(`UPDATE orders SET marketplace_status = null; INSERT INTO order_items (id, order_id, product_name) VALUES (gen_random_uuid(), '${orderId}', '상품명미확인')`)
    expect((await post(input)).status).toBe(409)
  })
  it('rejects split copies, shipment rows, locked data and stale previews', async () => {
    const preview = await (await post(input)).json()
    await client.exec(`UPDATE orders SET recipient_name = 'changed fixture'`)
    expect((await post({ ...input, apply: true, previewToken: preview.previewToken })).status).toBe(409)
    await client.exec(`INSERT INTO orders (id, user_id, marketplace_id, marketplace_order_id, status, is_copy) VALUES (gen_random_uuid(), '00000000-0000-4000-8000-000000000001', 'fixture', 'fictional-1', 'new', true)`)
    expect((await post(input)).status).toBe(409)
    await client.exec(`DELETE FROM orders WHERE is_copy = true; INSERT INTO shipments (id, order_id) VALUES (gen_random_uuid(), '${orderId}')`)
    expect((await post(input)).status).toBe(409)
    await client.exec(`DELETE FROM shipments; UPDATE order_items SET locked_product_name = 'locked fixture'`)
    expect((await post(input)).status).toBe(409)
  })
  it('rolls back the item update when the audit insert fails', async () => {
    const preview = await (await post(input)).json()
    await client.exec('DROP TABLE order_change_logs')
    expect((await post({ ...input, apply: true, previewToken: preview.previewToken })).status).toBe(409)
    expect((await client.query('SELECT product_name FROM order_items')).rows[0]).toEqual({ product_name: '상품명미확인' })
  })
})
