import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { getTableColumns, getTableName } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'
import { orders, orderItems, shipmentGroups, shipmentGroupOrders, orderChangeLogs, mappingCodes, mappingComponents, mappingSources, inventory, products, productVariants, orderItemSourceIdentifiers } from '@/lib/db/schema'

const url = process.env.SET_SPLIT_ISOLATED_DATABASE_URL
const safe = (() => { try { const u = new URL(url ?? ''); return ['127.0.0.1', 'localhost'].includes(u.hostname) && u.pathname === '/terrapin_split_test' } catch { return false } })()
const state = vi.hoisted(() => ({ db: null as unknown as typeof import('@/lib/db').db }))
vi.mock('@/lib/db', () => ({ get db() { return state.db } }))
vi.mock('@/lib/auth/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: '00000000-0000-4000-8000-000000000001' } } }) } }) }))
vi.mock('@/lib/admin-accounts/queries', () => ({ getWorkspaceUserId: async () => '00000000-0000-4000-8000-000000000001' }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }))
vi.mock('@/lib/orders/queries', () => ({ getOrderById: async () => ({}) }))
import { commitPreMappingSetSplit } from './pre-mapping-set-split'
import { forceBulkUpdateStatus, releaseOrder } from './actions'
import { splitMappedOrder } from './mapped-set-split'
import { lockOrderItemsForOrders } from './locking'
import { expandOrderItemsWithMapping } from './mapping-expand'
import { expandOrderItemsForDeduction } from '@/lib/inventory/actions'
import { POST as unapply } from '@/app/api/orders/unapply-mappings/route'
import { PATCH as editOrder } from '@/app/api/orders/[id]/route'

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
    for (const table of [orders, orderItems, shipmentGroups, shipmentGroupOrders, orderChangeLogs, mappingCodes, mappingComponents, mappingSources, inventory, products, productVariants, orderItemSourceIdentifiers]) {
      const columns = Object.values(getTableColumns(table)).map(col => {
        const type = ['order_status', 'shipment_group_status', 'product_status'].includes(col.getSQLType()) ? 'text' : col.getSQLType()
        return `"${col.name}" ${type}${col.name === 'id' ? ' DEFAULT gen_random_uuid()' : ''}`
      })
      await client.unsafe(`CREATE TABLE "${getTableName(table)}" (${columns.join(', ')})`)
    }
    state.db = drizzle(client, { schema })
  })
  beforeEach(async () => {
    await client`TRUNCATE order_change_logs, shipment_group_orders, shipment_groups, order_items, orders, mapping_codes, mapping_components, mapping_sources, inventory, products, product_variants, order_item_source_identifiers`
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
  it('captures components at lock time and keeps expansion and inventory independent of later rule edits', async () => {
    const codeId = '00000000-0000-4000-8000-000000000004'
    await client`UPDATE order_items SET marketplace_item_id = 'fictional-product' WHERE id = ${itemId}`
    await client`INSERT INTO mapping_codes (id,user_id,code,is_active) VALUES (${codeId},${workspace},'SET-FIXTURE',true)`
    await client`INSERT INTO mapping_sources (id,user_id,marketplace_id,marketplace_product_id,marketplace_option_id,mapping_code_id) VALUES (gen_random_uuid(),${workspace},'fictional','fictional-product','',${codeId})`
    await client`INSERT INTO mapping_components (id,user_id,mapping_code_id,sku,quantity) VALUES (gen_random_uuid(),${workspace},${codeId},'A',1),(gen_random_uuid(),${workspace},${codeId},'B',2),(gen_random_uuid(),${workspace},${codeId},'C',3)`
    await state.db.transaction(async (tx) => { await lockOrderItemsForOrders(tx, workspace, [orderId], workspace) })
    const [locked] = await client`SELECT locked_components FROM order_items WHERE id = ${itemId}`
    expect(locked.locked_components.components.map((c: { quantity: number }) => c.quantity).sort()).toEqual([2, 4, 6])
    await client`UPDATE mapping_components SET quantity = 10 WHERE mapping_code_id = ${codeId}`
    const dbItems = await state.db.select().from(orderItems)
    const expanded = await expandOrderItemsWithMapping(workspace, [{ id: orderId, marketplaceId: 'fictional' }], dbItems)
    expect(expanded.map((row) => row.quantity).sort()).toEqual([2, 4, 6])
    const deducted = await state.db.transaction(async (tx) => expandOrderItemsForDeduction(tx, workspace, orderId))
    expect(deducted.map((row: { quantity: number }) => row.quantity).sort()).toEqual([2, 4, 6])
  })
  it('splits a frozen mapped three-component set once despite concurrent requests', async () => {
    const snapshot = { version: 1, components: [
      { sku: 'fictional-A', quantity: 2, productName: 'A', optionName: null },
      { sku: 'fictional-B', quantity: 4, productName: 'B', optionName: null },
      { sku: 'fictional-C', quantity: 6, productName: 'C', optionName: null },
    ] }
    await client`UPDATE orders SET mapped_at = now() WHERE id = ${orderId}`
    await client`UPDATE order_items SET locked_at = now(), locked_quantity = 12, locked_components = ${JSON.stringify(snapshot)}::jsonb WHERE id = ${itemId}`
    const original = await client`SELECT * FROM order_items WHERE id = ${itemId}`
    const results = await Promise.all([splitMappedOrder(workspace, workspace, orderId), splitMappedOrder(workspace, workspace, orderId)])
    expect(results.filter((r) => r.split)).toHaveLength(1)
    expect(results.filter((r) => !r.split)).toHaveLength(1)
    expect(await client`SELECT * FROM order_items WHERE id = ${itemId}`).toEqual(original)
    expect((await client`SELECT locked_sku, locked_quantity FROM order_items WHERE order_id <> ${orderId} ORDER BY locked_sku`).map((r) => [r.locked_sku, r.locked_quantity])).toEqual([['fictional-A', 2], ['fictional-B', 4], ['fictional-C', 6]])
    expect((await client`SELECT count(*)::int AS n FROM order_change_logs`)[0].n).toBe(4)
  })
  it('keeps a manual per-order confirmation independent of the mapping rule', async () => {
    const codeId = '00000000-0000-4000-8000-000000000004'
    await client`UPDATE orders SET mapped_at = now() WHERE id = ${orderId}`
    await client`UPDATE order_items SET locked_at = now(), locked_mapping_code_id = ${codeId}, locked_quantity = 6 WHERE id = ${itemId}`
    await client`INSERT INTO mapping_sources (id,user_id,marketplace_id,marketplace_product_id,marketplace_option_id,mapping_code_id) VALUES (gen_random_uuid(),${workspace},'fictional','fictional-product','',${codeId})`
    const req = new NextRequest('http://localhost/api/orders/' + orderId, { method: 'PATCH', body: JSON.stringify({ items: [{ id: itemId, productName: 'manual', sku: 'MANUAL', quantity: 7 }] }) })
    expect((await editOrder(req, { params: Promise.resolve({ id: orderId }) })).status).toBe(200)
    const [item] = await client`SELECT product_name,quantity,locked_mapping_code_id,locked_components FROM order_items WHERE id = ${itemId}`
    expect(item.product_name).toBe('fictional set')
    expect(item.quantity).toBe(2)
    expect(item.locked_mapping_code_id).toBeNull()
    expect(item.locked_components.components).toEqual([{ sku: 'MANUAL', quantity: 7, productName: 'manual', optionName: null }])
    expect((await client`SELECT count(*)::int AS n FROM mapping_sources`)[0].n).toBe(1)
    await expect(splitMappedOrder(workspace, workspace, orderId)).rejects.toMatchObject({ code: 'mapped_component_snapshot_unavailable' })
  })
  it('serializes manual confirmation changes against splitting', async () => {
    const snapshot = { version: 1, components: [
      { sku: 'A', quantity: 2, productName: 'A', optionName: null },
      { sku: 'B', quantity: 2, productName: 'B', optionName: null },
    ] }
    await client`UPDATE orders SET mapped_at = now() WHERE id = ${orderId}`
    await client`UPDATE order_items SET locked_at = now(), locked_quantity = 4, locked_components = ${JSON.stringify(snapshot)}::jsonb WHERE id = ${itemId}`
    const req = new NextRequest('http://localhost/api/orders/' + orderId, { method: 'PATCH', body: JSON.stringify({ items: [{ id: itemId, productName: 'manual', sku: 'MANUAL', quantity: 7 }] }) })
    const [splitResult, editResult] = await Promise.allSettled([splitMappedOrder(workspace, workspace, orderId), editOrder(req, { params: Promise.resolve({ id: orderId }) })])
    expect(editResult.status).toBe('fulfilled')
    const editResponse = (editResult as PromiseFulfilledResult<Response>).value
    if (splitResult.status === 'fulfilled' && splitResult.value.split) {
      expect(editResponse.status).not.toBe(200)
      expect((await client`SELECT locked_components FROM order_items WHERE id = ${itemId}`)[0].locked_components).toEqual(snapshot)
    } else {
      expect(editResponse.status).toBe(200)
      expect((await client`SELECT count(*)::int AS n FROM orders`)[0].n).toBe(1)
    }
  })
  it('serializes mapping removal against a mapped split and preserves the mapping rule', async () => {
    const codeId = '00000000-0000-4000-8000-000000000004'
    const snapshot = { version: 1, components: [
      { sku: 'A', quantity: 1, productName: 'A', optionName: null },
      { sku: 'B', quantity: 1, productName: 'B', optionName: null },
    ] }
    await client`UPDATE orders SET mapped_at = now() WHERE id = ${orderId}`
    await client`UPDATE order_items SET quantity = 1, locked_at = now(), locked_quantity = 2, locked_components = ${JSON.stringify(snapshot)}::jsonb WHERE id = ${itemId}`
    await client`INSERT INTO mapping_sources (id,user_id,marketplace_id,marketplace_product_id,marketplace_option_id,mapping_code_id) VALUES (gen_random_uuid(),${workspace},'fictional','fictional-product','',${codeId})`
    const request = new NextRequest('http://localhost/api/orders/unapply-mappings', { method: 'POST', body: JSON.stringify({ orderIds: [orderId] }) })
    const [splitResult, unapplyResult] = await Promise.allSettled([splitMappedOrder(workspace, workspace, orderId), unapply(request)])
    expect(unapplyResult.status).toBe('fulfilled')
    if (splitResult.status === 'fulfilled' && splitResult.value.split) expect((unapplyResult as PromiseFulfilledResult<Response>).value.status).toBe(409)
    else expect((unapplyResult as PromiseFulfilledResult<Response>).value.status).toBe(200)
    expect((await client`SELECT count(*)::int AS n FROM mapping_sources`)[0].n).toBe(1)
  })
  it('rolls back a mapped split if audit creation fails', async () => {
    const snapshot = { version: 1, components: [
      { sku: 'A', quantity: 1, productName: 'A', optionName: null },
      { sku: 'B', quantity: 1, productName: 'B', optionName: null },
    ] }
    await client`UPDATE orders SET mapped_at = now() WHERE id = ${orderId}`
    await client`UPDATE order_items SET locked_at = now(), locked_quantity = 2, locked_components = ${JSON.stringify(snapshot)}::jsonb WHERE id = ${itemId}`
    await client`ALTER TABLE order_change_logs ADD CONSTRAINT audit_failure CHECK (false) NOT VALID`
    try {
      await expect(splitMappedOrder(workspace, workspace, orderId)).rejects.toThrow()
      expect((await client`SELECT count(*)::int AS n FROM orders`)[0].n).toBe(1)
      expect((await client`SELECT raw_data FROM orders WHERE id = ${orderId}`)[0].raw_data).toEqual({ source: 'preserved' })
    } finally { await client`ALTER TABLE order_change_logs DROP CONSTRAINT audit_failure` }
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
