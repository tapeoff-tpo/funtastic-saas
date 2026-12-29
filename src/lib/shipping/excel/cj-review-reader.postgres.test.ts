// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { getTableColumns, getTableName } from 'drizzle-orm'
import * as schema from '@/lib/db/schema'
import { companySettings, giftRules, inventory, inventoryHistory, orderItems, orders } from '@/lib/db/schema'
const url = process.env.CJ_REVIEW_TEST_DATABASE_URL
const safe = (() => { try { const u = new URL(url ?? ''); return u.hostname === '127.0.0.1' && u.port === '55437' && u.pathname === '/cj_review_test' } catch { return false } })()
const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/db', () => ({ get db() { return state.db } }))
import { classifyCjReviewOrders, readCjReviewSnapshot } from './cj-review-reader'
import { deductForOrder, expandOrderItemsForDeduction } from '@/lib/inventory/actions'
import { NextRequest } from 'next/server'
vi.mock('@/lib/auth/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'synthetic' } } }) } }) }))
vi.mock('@/lib/auth/menu-access', () => ({ assertMenuAccess: async () => {} }))
vi.mock('@/lib/admin-accounts/queries', () => ({ getWorkspaceUserId: async () => '00000000-0000-4000-8000-000000000001' }))
import { POST as reviewPost } from '@/app/api/shipping/cj/review/route'
const owner = '00000000-0000-4000-8000-000000000001'
const other = '00000000-0000-4000-8000-000000000002'
const orderId = '00000000-0000-4000-8000-000000000003'
const itemId = '00000000-0000-4000-8000-000000000004'
;(safe ? describe : describe.skip)('CJ review isolated postgres', () => {
  const client = postgres(url!, { max: 5 })
  beforeAll(async () => {
    for (const table of [orders, orderItems, companySettings, giftRules, inventory, inventoryHistory]) {
      const columns = Object.values(getTableColumns(table)).map((col) => {
        const type = ['order_status', 'adjustment_reason'].includes(col.getSQLType()) ? 'text' : col.getSQLType()
        return `"${col.name}" ${type}${col.name === 'id' ? ' DEFAULT gen_random_uuid()' : ''}`
      })
      await client.unsafe(`CREATE TABLE IF NOT EXISTS "${getTableName(table)}" (${columns.join(', ')})`)
    }
    state.db = drizzle(client, { schema })
  })
  beforeEach(async () => {
    await client`TRUNCATE orders, order_items, company_settings, gift_rules, inventory, inventory_history`
    await client`INSERT INTO orders (id,user_id,marketplace_id,marketplace_order_id,status,is_held,raw_data,is_copy) VALUES (${orderId},${owner},'fictional','fictional','new',false,'{}',false)`
    await client`INSERT INTO order_items (id,order_id,product_name,quantity,unit_price,sku_multiplier,fulfillment_code,locked_at,locked_components) VALUES (${itemId},${orderId},'synthetic',1,100,1,'normal',now(),${JSON.stringify({ version: 1, components: [{ sku: 'SYN-A', quantity: 2, productName: '가상 A', optionName: null }, { sku: 'SYN-B', quantity: 1, productName: '가상 B', optionName: null }] })}::jsonb)`
  })
  afterAll(async () => { await client.end() })
  it('enforces workspace isolation and matches inventory deduction components', async () => {
    await expect(readCjReviewSnapshot(other, [orderId])).rejects.toThrow('찾을 수 없습니다')
    const snapshot = await readCjReviewSnapshot(owner, [orderId])
    const deduction = await (state.db as typeof import('@/lib/db').db).transaction((tx) => expandOrderItemsForDeduction(tx, owner, orderId))
    expect(snapshot.orders[0].components.map((r) => ({ sku: r.internalSku, quantity: r.quantity }))).toEqual(deduction)
  })
  it('rejects an actual download request when an order changes during stock lookup', async () => {
    const req = (body: unknown) => new NextRequest('http://localhost/api/shipping/cj/review', { method: 'POST', body: JSON.stringify(body) })
    const preview = await (await reviewPost(req({ orderIds: [orderId] }))).json()
    const oldFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async () => {
      await client`UPDATE orders SET recipient_name = 'changed synthetic' WHERE id = ${orderId}`
      return new Response('품절날짜,상품,옵션,코드,상품코드2,입고일정\n', { status: 200 })
    }) as typeof fetch
    try { expect((await reviewPost(req({ orderIds: [orderId], fingerprint: preview.fingerprint }))).status).toBe(409) }
    finally { globalThis.fetch = oldFetch }
  })
  it('handles concurrent review requests without changing the order', async () => {
    const outputs = await Promise.all(Array.from({ length: 6 }, () => readCjReviewSnapshot(owner, [orderId])))
    expect(outputs.every((output) => output.orders[0].components.length === 2)).toBe(true)
    const rows = await client`SELECT quantity, locked_components FROM order_items WHERE id = ${itemId}`
    expect(rows[0].quantity).toBe(1)
    expect(rows[0].locked_components.components).toHaveLength(2)
  })
  it('keeps a stable read-only database view during a concurrent change', async () => {
    await client.begin('isolation level repeatable read read only', async (tx) => {
      const before = await tx.unsafe('SELECT quantity FROM order_items WHERE id = $1', [itemId])
      await client`UPDATE order_items SET quantity = 9 WHERE id = ${itemId}`
      const after = await tx.unsafe('SELECT quantity FROM order_items WHERE id = $1', [itemId])
      expect(before[0].quantity).toBe(1)
      expect(after[0].quantity).toBe(1)
    })
    expect((await client`SELECT quantity FROM order_items WHERE id = ${itemId}`)[0].quantity).toBe(9)
  })
  it('includes a gift added after confirmation in both review and inventory', async () => {
    await client`INSERT INTO order_items (id,order_id,product_name,marketplace_item_id,quantity,unit_price,sku,sku_multiplier,fulfillment_code) VALUES ('00000000-0000-4000-8000-000000000006',${orderId},'synthetic gift','gift:rule',1,0,'GIFT',1,'gift')`
    const snapshot = await readCjReviewSnapshot(owner, [orderId])
    const deduction = await (state.db as typeof import('@/lib/db').db).transaction((tx) => expandOrderItemsForDeduction(tx, owner, orderId))
    expect(snapshot.orders[0].components.map((row) => ({ sku: row.internalSku, quantity: row.quantity }))).toEqual(deduction)
    expect(deduction).toContainEqual({ sku: 'GIFT', quantity: 1 })
  })
  it('deducts the actual component and added gift quantities in one transaction', async () => {
    await client`INSERT INTO order_items (id,order_id,product_name,marketplace_item_id,quantity,unit_price,sku,sku_multiplier,fulfillment_code) VALUES ('00000000-0000-4000-8000-000000000006',${orderId},'synthetic gift','gift:rule',1,0,'GIFT',1,'gift')`
    for (const sku of ['SYN-A', 'SYN-B', 'GIFT']) await client`INSERT INTO inventory (id,user_id,sku,product_name,total_stock,reserved_stock,available_stock,created_at) VALUES (gen_random_uuid(),${owner},${sku},${sku},10,0,10,now())`
    await (state.db as typeof import('@/lib/db').db).transaction((tx) => deductForOrder(tx, owner, orderId))
    const rows = await client`SELECT sku,total_stock FROM inventory ORDER BY sku`
    expect(rows.map((row) => [row.sku, row.total_stock])).toEqual([['GIFT', 9], ['SYN-A', 8], ['SYN-B', 9]])
    expect((await client`SELECT count(*)::int AS count FROM inventory_history`)[0].count).toBe(3)
  })
  it('deducts a split child and its applied gift without deducting the held parent', async () => {
    const child = '00000000-0000-4000-8000-000000000008'
    await client`UPDATE orders SET is_held = true, raw_data = '{"setSplit":{"role":"source-parent"}}'::jsonb WHERE id = ${orderId}`
    await client`INSERT INTO orders (id,user_id,marketplace_id,marketplace_order_id,status,is_held,raw_data,is_copy) VALUES (${child},${owner},'fictional','fictional','new',false,'{"setSplit":{"role":"component"}}',true)`
    await client`INSERT INTO order_items (id,order_id,product_name,quantity,unit_price,sku_multiplier,fulfillment_code,locked_at,locked_components) VALUES ('00000000-0000-4000-8000-000000000009',${child},'synthetic component',1,0,1,'pre-set-split',now(),${JSON.stringify({ version: 1, components: [{ sku: 'SYN-A', quantity: 2, productName: '가상 A', optionName: null }] })}::jsonb)`
    await client`INSERT INTO order_items (id,order_id,product_name,marketplace_item_id,quantity,unit_price,sku,sku_multiplier,fulfillment_code) VALUES ('00000000-0000-4000-8000-000000000010',${child},'synthetic gift','gift:rule',1,0,'GIFT',1,'gift')`
    for (const sku of ['SYN-A', 'SYN-B', 'GIFT']) await client`INSERT INTO inventory (id,user_id,sku,product_name,total_stock,reserved_stock,available_stock,created_at) VALUES (gen_random_uuid(),${owner},${sku},${sku},10,0,10,now())`
    await (state.db as typeof import('@/lib/db').db).transaction((tx) => deductForOrder(tx, owner, child))
    const rows = await client`SELECT sku,total_stock FROM inventory ORDER BY sku`
    expect(rows.map((row) => [row.sku, row.total_stock])).toEqual([['GIFT', 9], ['SYN-A', 8], ['SYN-B', 10]])
    expect((await client`SELECT is_held FROM orders WHERE id = ${orderId}`)[0].is_held).toBe(true)
  })
  it('rolls back all inventory and history when one component is missing', async () => {
    await client`INSERT INTO inventory (id,user_id,sku,product_name,total_stock,reserved_stock,available_stock,created_at) VALUES (gen_random_uuid(),${owner},'SYN-A','synthetic',10,0,10,now())`
    await expect((state.db as typeof import('@/lib/db').db).transaction((tx) => deductForOrder(tx, owner, orderId))).rejects.toThrow('출고 재고를 찾을 수 없습니다')
    expect((await client`SELECT total_stock FROM inventory WHERE sku = 'SYN-A'`)[0].total_stock).toBe(10)
    expect((await client`SELECT count(*)::int AS count FROM inventory_history`)[0].count).toBe(0)
  })
  it('continues to reject ambiguous non-gift mixed records', async () => {
    await client`INSERT INTO order_items (id,order_id,product_name,quantity,unit_price,sku,sku_multiplier,fulfillment_code) VALUES ('00000000-0000-4000-8000-000000000006',${orderId},'synthetic',1,0,'X',1,'normal')`
    await expect(readCjReviewSnapshot(owner, [orderId])).rejects.toThrow('확정 구성품')
    await expect((state.db as typeof import('@/lib/db').db).transaction((tx) => expandOrderItemsForDeduction(tx, owner, orderId))).rejects.toThrow('혼합된 주문')
  })
  it('blocks split parents and children before any export', async () => {
    for (const role of ['source-parent', 'component']) {
      await client`UPDATE orders SET raw_data = ${JSON.stringify({ setSplit: { role } })}::jsonb WHERE id = ${orderId}`
      await expect(readCjReviewSnapshot(owner, [orderId])).rejects.toThrow('세트 분리')
    }
  })
  it('returns safe orders and explains individual split exclusions without crossing workspace boundaries', async () => {
    const split = '00000000-0000-4000-8000-000000000007'
    await client`INSERT INTO orders (id,user_id,marketplace_id,marketplace_order_id,status,is_held,raw_data,is_copy) VALUES (${split},${owner},'fictional','split','new',false,'{"setSplit":{"role":"component"}}',true)`
    const result = await classifyCjReviewOrders(owner, [orderId, split])
    expect(result.snapshot.orders).toHaveLength(1)
    expect(result.excluded).toEqual([{ orderId: split, reason: expect.stringContaining('세트 분리') }])
    await expect(classifyCjReviewOrders(other, [orderId, split])).rejects.toThrow('찾을 수 없습니다')
  })
  it('exports complete frozen split children only when no gift rules are active', async () => {
    const a = '00000000-0000-4000-8000-000000000011'
    const b = '00000000-0000-4000-8000-000000000012'
    await client`UPDATE orders SET is_held=true, raw_data=${JSON.stringify({ preMappingSetSplit: { role: 'source-parent', childOrderIds: [a, b] } })}::jsonb WHERE id=${orderId}`
    for (const [child, sku] of [[a, 'A'], [b, 'B']]) {
      const raw = { setSplit: { role: 'component' }, preMappingSetSplit: { role: 'component', sourceOrderId: orderId } }
      const locked = { version: 1, components: [{ sku, quantity: 1, productName: 'synthetic', optionName: null }] }
      await client`INSERT INTO orders (id,user_id,marketplace_id,marketplace_order_id,status,is_held,raw_data,is_copy) VALUES (${child},${owner},'fictional','split','new',false,${JSON.stringify(raw)}::jsonb,true)`
      await client`INSERT INTO order_items (id,order_id,product_name,quantity,unit_price,sku_multiplier,fulfillment_code,locked_at,locked_components) VALUES (gen_random_uuid(),${child},'synthetic',1,0,1,'pre-set-split',now(),${JSON.stringify(locked)}::jsonb)`
    }
    expect((await classifyCjReviewOrders(owner, [a, b])).snapshot.orders).toHaveLength(2)
    expect((await classifyCjReviewOrders(owner, [a])).excluded).toHaveLength(1)
    await client`INSERT INTO gift_rules (id,user_id,condition_type,trigger_sku,conditions,gift_sku,gift_quantity,is_active) VALUES ('00000000-0000-4000-8000-000000000005',${owner},'sku','A','[]','GIFT',1,true)`
    expect((await classifyCjReviewOrders(owner, [a, b])).excluded).toHaveLength(2)
    await client`INSERT INTO order_items (id,order_id,product_name,marketplace_item_id,quantity,unit_price,sku,sku_multiplier,fulfillment_code) VALUES (gen_random_uuid(),${a},'synthetic gift','gift:00000000-0000-4000-8000-000000000005',1,0,'GIFT',1,'gift')`
    const withGift = await classifyCjReviewOrders(owner, [a, b])
    expect(withGift.snapshot.orders).toHaveLength(2)
    expect(withGift.snapshot.orders.flatMap((entry) => entry.components.map((row) => row.internalSku))).toContain('GIFT')
    await client`DELETE FROM gift_rules`
    await client`UPDATE order_items SET locked_components=null WHERE order_id=${b}`
    const incomplete = await classifyCjReviewOrders(owner, [a,b])
    expect(incomplete.snapshot.orders).toHaveLength(0)
    expect(incomplete.excluded).toHaveLength(2)
  })
  it('blocks unpersisted qualifying gifts', async () => {
    await client`INSERT INTO gift_rules (id,user_id,condition_type,trigger_sku,conditions,gift_sku,gift_quantity,is_active) VALUES ('00000000-0000-4000-8000-000000000005',${owner},'sku','SYN-A','[]','GIFT',1,true)`
    await expect(readCjReviewSnapshot(owner, [orderId])).rejects.toThrow('사은품을 먼저 적용')
  })
})
