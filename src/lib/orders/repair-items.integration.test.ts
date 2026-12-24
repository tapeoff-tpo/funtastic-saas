import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { getTableColumns, getTableName } from 'drizzle-orm'
import { orders, orderItems, shipments, orderChangeLogs, claims } from '@/lib/db/schema'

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
  for (const table of [orders, orderItems, shipments, orderChangeLogs, claims]) {
    const columns = Object.values(getTableColumns(table)).map(col => {
      let type = col.getSQLType()
      if (['order_status', 'upload_status', 'claim_type', 'claim_status'].includes(type)) type = 'text'
      return `"${col.name}" ${type}${col.name === 'id' ? ' DEFAULT gen_random_uuid()' : ''}`
    })
    await client.exec(`CREATE TABLE "${getTableName(table)}" (${columns.join(', ')})`)
  }
  state.db = drizzle(client)
})
beforeEach(async () => {
  state.allowed = true
  await client.exec(`TRUNCATE orders, order_items, shipments, order_change_logs, claims;
    INSERT INTO orders (id, user_id, marketplace_id, marketplace_order_id, status, is_copy, recipient_name, shipping_address, raw_data) VALUES ('${orderId}', '00000000-0000-4000-8000-000000000001', 'fixture', 'fictional-1', 'new', false, 'private fixture', '{"address1":"private fixture"}', '{"unrelated":"preserve"}');
    INSERT INTO order_items (id, order_id, product_name, quantity, unit_price) VALUES ('${itemId}', '${orderId}', '상품명미확인', 2, 100);`)
})
afterAll(async () => { await client.close() })

describe('isolated repair API', () => {
  it('previews without writes, applies one item with an audit, and rejects replay', async () => {
    await client.exec(`UPDATE orders SET marketplace_status = 'new'`)
    const preview = await post(input)
    expect(preview.status).toBe(200)
    const data = await preview.json()
    expect(data).toMatchObject({ applied: false, canApply: true, reasons: [] })
    expect(JSON.stringify(data)).not.toContain('private fixture')
    expect((await client.query('SELECT product_name FROM order_items')).rows[0]).toEqual({ product_name: '상품명미확인' })
    expect((await post({ ...input, apply: true, previewToken: data.previewToken })).status).toBe(200)
    expect((await client.query('SELECT product_name, option_text, quantity FROM order_items')).rows[0]).toEqual({ product_name: 'fixture product', option_text: 'fixture option', quantity: 2 })
    expect((await client.query('SELECT recipient_name, raw_data FROM orders')).rows[0]).toEqual({ recipient_name: 'private fixture', raw_data: { unrelated: 'preserve' } })
    expect((await client.query('SELECT count(*)::int AS n FROM order_change_logs')).rows[0]).toEqual({ n: 1 })
    expect((await post({ ...input, apply: true, previewToken: data.previewToken })).status).toBe(409)
  })
  it('rejects unauthorized and nonmatching requests and explains missing status', async () => {
    state.allowed = false; expect((await post(input)).status).toBe(403); state.allowed = true
    expect((await post({ ...input, orderNumber: 'other' })).status).toBe(409)
    const data = await (await post(input)).json()
    expect(data.canApply).toBe(false)
    expect(data.reasons).toContain('MARKETPLACE_STATUS_MISSING')
    expect((await post({ ...input, apply: true, previewToken: data.previewToken })).status).toBe(409)
  })
  it('blocks explicit split and shipment evidence', async () => {
    await client.exec(`UPDATE orders SET marketplace_status = 'new', raw_data = '{"itemSplit": {"partIndex": 1}}'; INSERT INTO shipments (id, order_id) VALUES (gen_random_uuid(), '${orderId}')`)
    const data = await (await post(input)).json()
    expect(data.reasons).toContain('SPLIT_EVIDENCE')
    expect(data.reasons).toContain('SHIPMENT_RECORD_PRESENT')
    expect(data.canApply).toBe(false)
  })
  it('rolls back item when audit insertion fails', async () => {
    await client.exec(`UPDATE orders SET marketplace_status = 'new'`)
    const data = await (await post(input)).json()
    await client.exec('DROP TABLE order_change_logs')
    expect((await post({ ...input, apply: true, previewToken: data.previewToken })).status).toBe(409)
    expect((await client.query('SELECT product_name FROM order_items')).rows[0]).toEqual({ product_name: '상품명미확인' })
  })
})
