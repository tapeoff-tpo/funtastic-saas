import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { getTableColumns, getTableName } from 'drizzle-orm'
import { orders, orderItems, shipmentGroups, shipmentGroupOrders, orderChangeLogs } from '@/lib/db/schema'

const url = process.env.SET_SPLIT_ISOLATED_DATABASE_URL
const safe = (() => { try { const u = new URL(url ?? ''); return ['127.0.0.1', 'localhost'].includes(u.hostname) && u.pathname === '/terrapin_split_test' } catch { return false } })()
const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/db', () => ({ get db() { return state.db } }))
import { commitPreMappingSetSplit } from './pre-mapping-set-split'
import { forceBulkUpdateStatus, releaseOrder } from './actions'

const workspace = '00000000-0000-4000-8000-000000000001'
const orderId = '00000000-0000-4000-8000-000000000002'
const itemId = '00000000-0000-4000-8000-000000000003'
const components = [
  { componentName: '가상 구성품 A', unitQuantity: 1 },
  { componentName: '가상 구성품 B', unitQuantity: 2 },
  { componentName: '가상 구성품 C', unitQuantity: 3 },
]

;(safe ? describe : describe.skip)('isolated postgres set split', () => {
  const client = postgres(url!, { max: 5 })
  beforeAll(async () => {
    for (const table of [orders, orderItems, shipmentGroups, shipmentGroupOrders, orderChangeLogs]) {
      const columns = Object.values(getTableColumns(table)).map(col => {
        const type = ['order_status', 'shipment_group_status'].includes(col.getSQLType()) ? 'text' : col.getSQLType()
        return `"${col.name}" ${type}${col.name === 'id' ? ' DEFAULT gen_random_uuid()' : ''}`
      })
      await client.unsafe(`CREATE TABLE "${getTableName(table)}" (${columns.join(', ')})`)
    }
    state.db = drizzle(client)
  })
  beforeEach(async () => {
    await client`TRUNCATE order_change_logs, shipment_group_orders, shipment_groups, order_items, orders`
    await client`INSERT INTO orders (id,user_id,marketplace_id,marketplace_order_id,status,raw_data,is_copy) VALUES (${orderId},${workspace},'fictional','fictional-order','new','{"source":"preserved"}',false)`
    await client`INSERT INTO order_items (id,order_id,product_name,quantity,unit_price,sku_multiplier) VALUES (${itemId},${orderId},'fictional set',2,100,1)`
  })
  afterAll(async () => { await client.end() })

  it('serializes concurrent splits, preserves original and records all three components', async () => {
    const input = { orderId, orderItemId: itemId, components }
    const results = await Promise.allSettled([commitPreMappingSetSplit(workspace, workspace, input), commitPreMappingSetSplit(workspace, workspace, input)])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1)
    const source = await client`SELECT product_name,quantity,unit_price FROM order_items WHERE id = ${itemId}`
    expect(source[0]).toMatchObject({ product_name: 'fictional set', quantity: 2 })
    const children = await client`SELECT quantity FROM order_items WHERE order_id <> ${orderId} ORDER BY quantity`
    expect(children.map((row) => row.quantity)).toEqual([2, 4, 6])
    expect((await client`SELECT count(*)::int AS n FROM order_change_logs`)[0].n).toBe(4)
    expect((await client`SELECT count(*)::int AS n FROM shipment_groups`)[0].n).toBe(1)
  })
  it('prevents releasing or forcibly changing the preserved parent', async () => {
    await commitPreMappingSetSplit(workspace, workspace, { orderId, components })
    expect(await releaseOrder(orderId)).toMatchObject({ success: false })
    expect(await forceBulkUpdateStatus(workspace, [orderId], 'confirmed')).toMatchObject({ updated: 0 })
    expect((await client`SELECT is_held, status FROM orders WHERE id = ${orderId}`)[0]).toMatchObject({ is_held: true, status: 'new' })
  })
  it('blocks mapped and locked orders and keeps their source item', async () => {
    await client`UPDATE orders SET mapped_at = now() WHERE id = ${orderId}`
    await client`UPDATE order_items SET locked_at = now(), locked_quantity = 12 WHERE id = ${itemId}`
    await expect(commitPreMappingSetSplit(workspace, workspace, { orderId, components })).rejects.toMatchObject({ code: 'already_mapped' })
    expect((await client`SELECT locked_quantity FROM order_items WHERE id = ${itemId}`)[0].locked_quantity).toBe(12)
    expect((await client`SELECT count(*)::int AS n FROM orders`)[0].n).toBe(1)
  })
  it('rolls back all writes if audit creation fails', async () => {
    await client`ALTER TABLE order_change_logs ADD CONSTRAINT audit_failure CHECK (false) NOT VALID`
    try {
      await expect(commitPreMappingSetSplit(workspace, workspace, { orderId, components })).rejects.toThrow()
      expect((await client`SELECT count(*)::int AS n FROM orders`)[0].n).toBe(1)
      expect((await client`SELECT raw_data FROM orders WHERE id = ${orderId}`)[0].raw_data).toEqual({ source: 'preserved' })
    } finally { await client`ALTER TABLE order_change_logs DROP CONSTRAINT audit_failure` }
  })
})
