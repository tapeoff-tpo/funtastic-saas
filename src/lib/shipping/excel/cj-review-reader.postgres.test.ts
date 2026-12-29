// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { getTableColumns, getTableName, sql } from 'drizzle-orm'
import ExcelJS from 'exceljs'
import * as schema from '@/lib/db/schema'
import {
  carrierTemplates,
  companySettings,
  giftRules,
  inventory,
  inventoryHistory,
  mappingCodes,
  mappingComponents,
  marketplaceBusinessSettings,
  marketplaceConnections,
  orderItems,
  orderMemos,
  orders,
  products,
} from '@/lib/db/schema'

const url = process.env.CJ_REVIEW_TEST_DATABASE_URL
const safe = (() => {
  try {
    const u = new URL(url ?? '')
    return u.hostname === '127.0.0.1' && u.port === '55437' && u.pathname === '/cj_review_test'
  } catch {
    return false
  }
})()

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/db', () => ({ get db() { return state.db } }))

import { classifyCjReviewOrders, readCjReviewSnapshot } from './cj-review-reader'
import { generateCjReviewFromSnapshot } from './cj-review-pipeline'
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

const ALL_TABLES = [
  orders,
  orderItems,
  companySettings,
  giftRules,
  inventory,
  inventoryHistory,
  carrierTemplates,
  marketplaceBusinessSettings,
  marketplaceConnections,
  orderMemos,
  mappingCodes,
  mappingComponents,
  products,
]

;(safe ? describe : describe.skip)('CJ review isolated postgres', () => {
  const client = postgres(url!, { max: 5 })
  const maxOneClient = postgres(url!, { prepare: false, max: 1 })
  let maxOneDb: ReturnType<typeof drizzle<typeof schema>>
  let poolDb: ReturnType<typeof drizzle<typeof schema>>

  beforeAll(async () => {
    for (const table of ALL_TABLES) {
      const columns = Object.values(getTableColumns(table)).map((col) => {
        const type = ['order_status', 'adjustment_reason', 'product_status', 'auth_type', 'connection_status'].includes(col.getSQLType())
          ? 'text'
          : col.getSQLType()
        return `"${col.name}" ${type}${col.name === 'id' ? ' DEFAULT gen_random_uuid()' : ''}`
      })
      await client.unsafe(`CREATE TABLE IF NOT EXISTS "${getTableName(table)}" (${columns.join(', ')})`)
    }
    poolDb = drizzle(client, { schema })
    maxOneDb = drizzle(maxOneClient, { schema })
    state.db = poolDb
  })

  beforeEach(async () => {
    state.db = poolDb
    await client.unsafe(`TRUNCATE ${ALL_TABLES.map((t) => `"${getTableName(t)}"`).join(', ')}`)
    await client`INSERT INTO orders (id,internal_no,user_id,marketplace_id,marketplace_order_id,status,is_held,raw_data,is_copy) VALUES (${orderId},'12345678',${owner},'fictional','fictional','new',false,'{}',false)`
    await client`INSERT INTO order_items (id,order_id,product_name,quantity,unit_price,sku_multiplier,fulfillment_code,locked_at,locked_components) VALUES (${itemId},${orderId},'synthetic',1,100,1,'normal',now(),${JSON.stringify({ version: 1, components: [{ sku: 'SYN-A', quantity: 2, productName: '가상 A', optionName: null }, { sku: 'SYN-B', quantity: 1, productName: '가상 B', optionName: null }] })}::jsonb)`
  })

  afterAll(async () => {
    await maxOneClient.end()
    await client.end()
  })

  it('enforces workspace isolation and matches inventory deduction components', async () => {
    await expect(readCjReviewSnapshot(other, [orderId])).rejects.toThrow('찾을 수 없습니다')
    const snapshot = await readCjReviewSnapshot(owner, [orderId])
    const deduction = await poolDb.transaction((tx) => expandOrderItemsForDeduction(tx, owner, orderId))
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

  it('keeps a stable repeatable-read database view during a concurrent change', async () => {
    await client.begin('isolation level repeatable read', async (tx) => {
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
    const deduction = await poolDb.transaction((tx) => expandOrderItemsForDeduction(tx, owner, orderId))
    expect(snapshot.orders[0].components.map((row) => ({ sku: row.internalSku, quantity: row.quantity }))).toEqual(deduction)
    expect(deduction).toContainEqual({ sku: 'GIFT', quantity: 1 })
  })

  it('deducts the actual component and added gift quantities in one transaction', async () => {
    await client`INSERT INTO order_items (id,order_id,product_name,marketplace_item_id,quantity,unit_price,sku,sku_multiplier,fulfillment_code) VALUES ('00000000-0000-4000-8000-000000000006',${orderId},'synthetic gift','gift:rule',1,0,'GIFT',1,'gift')`
    for (const sku of ['SYN-A', 'SYN-B', 'GIFT']) await client`INSERT INTO inventory (id,user_id,sku,product_name,total_stock,reserved_stock,available_stock,created_at) VALUES (gen_random_uuid(),${owner},${sku},${sku},10,0,10,now())`
    await poolDb.transaction((tx) => deductForOrder(tx, owner, orderId))
    const rows = await client`SELECT sku,total_stock FROM inventory ORDER BY sku`
    expect(rows.map((row) => [row.sku, row.total_stock])).toEqual([['GIFT', 9], ['SYN-A', 8], ['SYN-B', 9]])
    expect((await client`SELECT count(*)::int AS count FROM inventory_history`)[0].count).toBe(3)
  })

  it('deducts a split child and its applied gift without deducting the held parent', async () => {
    const child = '00000000-0000-4000-8000-000000000008'
    await client`UPDATE orders SET is_held = true, raw_data = '{"setSplit":{"role":"source-parent"}}'::jsonb WHERE id = ${orderId}`
    await client`INSERT INTO orders (id,internal_no,user_id,marketplace_id,marketplace_order_id,status,is_held,raw_data,is_copy) VALUES (${child},'12345679',${owner},'fictional','fictional','new',false,'{"setSplit":{"role":"component"}}',true)`
    await client`INSERT INTO order_items (id,order_id,product_name,quantity,unit_price,sku_multiplier,fulfillment_code,locked_at,locked_components) VALUES ('00000000-0000-4000-8000-000000000009',${child},'synthetic component',1,0,1,'pre-set-split',now(),${JSON.stringify({ version: 1, components: [{ sku: 'SYN-A', quantity: 2, productName: '가상 A', optionName: null }] })}::jsonb)`
    await client`INSERT INTO order_items (id,order_id,product_name,marketplace_item_id,quantity,unit_price,sku,sku_multiplier,fulfillment_code) VALUES ('00000000-0000-4000-8000-000000000010',${child},'synthetic gift','gift:rule',1,0,'GIFT',1,'gift')`
    for (const sku of ['SYN-A', 'SYN-B', 'GIFT']) await client`INSERT INTO inventory (id,user_id,sku,product_name,total_stock,reserved_stock,available_stock,created_at) VALUES (gen_random_uuid(),${owner},${sku},${sku},10,0,10,now())`
    await poolDb.transaction((tx) => deductForOrder(tx, owner, child))
    const rows = await client`SELECT sku,total_stock FROM inventory ORDER BY sku`
    expect(rows.map((row) => [row.sku, row.total_stock])).toEqual([['GIFT', 9], ['SYN-A', 8], ['SYN-B', 10]])
    expect((await client`SELECT is_held FROM orders WHERE id = ${orderId}`)[0].is_held).toBe(true)
  })

  it('rolls back all inventory and history when one component is missing', async () => {
    await client`INSERT INTO inventory (id,user_id,sku,product_name,total_stock,reserved_stock,available_stock,created_at) VALUES (gen_random_uuid(),${owner},'SYN-A','synthetic',10,0,10,now())`
    await expect(poolDb.transaction((tx) => deductForOrder(tx, owner, orderId))).rejects.toThrow('출고 재고를 찾을 수 없습니다')
    expect((await client`SELECT total_stock FROM inventory WHERE sku = 'SYN-A'`)[0].total_stock).toBe(10)
    expect((await client`SELECT count(*)::int AS count FROM inventory_history`)[0].count).toBe(0)
  })

  it('continues to reject ambiguous non-gift mixed records', async () => {
    await client`INSERT INTO order_items (id,order_id,product_name,quantity,unit_price,sku,sku_multiplier,fulfillment_code) VALUES ('00000000-0000-4000-8000-000000000006',${orderId},'synthetic',1,0,'X',1,'normal')`
    await expect(readCjReviewSnapshot(owner, [orderId])).rejects.toThrow('확정 구성품')
    await expect(poolDb.transaction((tx) => expandOrderItemsForDeduction(tx, owner, orderId))).rejects.toThrow('혼합된 주문')
  })

  it('blocks split parents and children before any export', async () => {
    for (const role of ['source-parent', 'component']) {
      await client`UPDATE orders SET raw_data = ${JSON.stringify({ setSplit: { role } })}::jsonb WHERE id = ${orderId}`
      await expect(readCjReviewSnapshot(owner, [orderId])).rejects.toThrow('세트 분리')
    }
  })

  it('returns safe orders and explains individual split exclusions without crossing workspace boundaries', async () => {
    const split = '00000000-0000-4000-8000-000000000007'
    await client`INSERT INTO orders (id,internal_no,user_id,marketplace_id,marketplace_order_id,status,is_held,raw_data,is_copy) VALUES (${split},'12345680',${owner},'fictional','split','new',false,'{"setSplit":{"role":"component"}}',true)`
    const result = await classifyCjReviewOrders(owner, [orderId, split])
    expect(result.snapshot.orders).toHaveLength(1)
    expect(result.excluded).toEqual([{ orderId: split, reason: expect.stringContaining('세트 분리') }])
    await expect(classifyCjReviewOrders(other, [orderId, split])).rejects.toThrow('찾을 수 없습니다')
  })

  it('exports complete frozen split children only when no gift rules are active', async () => {
    const a = '00000000-0000-4000-8000-000000000011'
    const b = '00000000-0000-4000-8000-000000000012'
    await client`UPDATE orders SET is_held=true, raw_data=${JSON.stringify({ preMappingSetSplit: { role: 'source-parent', childOrderIds: [a, b] } })}::jsonb WHERE id=${orderId}`
    for (const [child, sku, no] of [[a, 'A', '12345681'], [b, 'B', '12345682']]) {
      const raw = { setSplit: { role: 'component' }, preMappingSetSplit: { role: 'component', sourceOrderId: orderId } }
      const locked = { version: 1, components: [{ sku, quantity: 1, productName: 'synthetic', optionName: null }] }
      await client`INSERT INTO orders (id,internal_no,user_id,marketplace_id,marketplace_order_id,status,is_held,raw_data,is_copy) VALUES (${child},${no},${owner},'fictional','split','new',false,${JSON.stringify(raw)}::jsonb,true)`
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
    const incomplete = await classifyCjReviewOrders(owner, [a, b])
    expect(incomplete.snapshot.orders).toHaveLength(0)
    expect(incomplete.excluded).toHaveLength(2)
  })

  it('blocks unpersisted qualifying gifts', async () => {
    await client`INSERT INTO gift_rules (id,user_id,condition_type,trigger_sku,conditions,gift_sku,gift_quantity,is_active) VALUES ('00000000-0000-4000-8000-000000000005',${owner},'sku','SYN-A','[]','GIFT',1,true)`
    await expect(readCjReviewSnapshot(owner, [orderId])).rejects.toThrow('사은품을 먼저 적용')
  })

  it('P0 SQLSTATE 25006 regression: max:1 pool stays read-write after CJ review success, error, and route calls', async () => {
    state.db = maxOneDb
    const assertWritableOnMaxOnePool = async (tag: string) => {
      const [ro] = await maxOneClient`SHOW transaction_read_only`
      expect(ro.transaction_read_only).toBe('off')

      // Simulate subsequent production write operations on the exact same max:1 pool
      await maxOneDb.transaction(async (tx) => {
        const [txRo] = await tx.execute<{ transaction_read_only: string }>(sql`SHOW transaction_read_only`)
        expect(txRo.transaction_read_only).toBe('off')
        // 1. UPDATE orders (like split-sets / hold / confirm)
        await tx.execute(sql`UPDATE orders SET recipient_name = ${`written-${tag}`} WHERE id = ${orderId}::uuid`)
        // 2. UPDATE order_items (like apply-mappings / unapply-mappings)
        await tx.execute(sql`UPDATE order_items SET sku_multiplier = 1 WHERE id = ${itemId}::uuid`)
        // 3. INSERT + UPDATE mapping_codes (like PATCH /api/products/mapping-codes/[id])
        await tx.execute(sql`
          INSERT INTO mapping_codes (id, user_id, code, name, is_active)
          VALUES (gen_random_uuid(), ${owner}::uuid, ${`MC-${tag}`}, ${`name-${tag}`}, true)
        `)
      })
    }

    // 1. After successful classifyCjReviewOrders
    const ok = await classifyCjReviewOrders(owner, [orderId])
    expect(ok.snapshot.orders).toHaveLength(1)
    await assertWritableOnMaxOnePool('after-classify-ok')

    // 2. After failing/throwing readCjReviewSnapshot (missing order -> throws inside tx)
    await expect(readCjReviewSnapshot(owner, ['00000000-0000-4000-8000-000000009999'])).rejects.toThrow('찾을 수 없습니다')
    await assertWritableOnMaxOnePool('after-missing-error')

    // 3. After excluded order throwing in readCjReviewSnapshot
    await maxOneClient`UPDATE orders SET is_held = true WHERE id = ${orderId}`
    await expect(readCjReviewSnapshot(owner, [orderId])).rejects.toThrow('보류')
    await assertWritableOnMaxOnePool('after-excluded-error')
    await maxOneClient`UPDATE orders SET is_held = false WHERE id = ${orderId}`

    // 4. After full /api/shipping/cj/review preview + 409 conflict + download route calls on max:1 pool
    const req = (body: unknown) => new NextRequest('http://localhost/api/shipping/cj/review', { method: 'POST', body: JSON.stringify(body) })
    const previewRes = await reviewPost(req({ orderIds: [orderId] }))
    expect(previewRes.status).toBe(200)
    const stalePreview = await previewRes.json()
    await assertWritableOnMaxOnePool('after-route-preview')

    // Stale fingerprint after write returns 409 and must keep max:1 pool writable
    const conflictRes = await reviewPost(req({ orderIds: [orderId], fingerprint: stalePreview.fingerprint }))
    expect(conflictRes.status).toBe(409)
    await assertWritableOnMaxOnePool('after-route-409')

    // Fresh preview -> actual Excel download -> max:1 pool stays writable
    const freshPreview = await (await reviewPost(req({ orderIds: [orderId] }))).json()
    const oldFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async () => new Response('품절날짜,상품,옵션,코드,상품코드2,입고일정\n', { status: 200 })) as typeof fetch
    try {
      const downloadRes = await reviewPost(req({ orderIds: [orderId], fingerprint: freshPreview.fingerprint }))
      expect(downloadRes.status).toBe(200)
    } finally {
      globalThis.fetch = oldFetch
    }
    await assertWritableOnMaxOnePool('after-route-download')
  })

  it('includes legacy locked_components=NULL mapped orders and fills C/I/M/N/O/T/X/Y columns in workbook', async () => {
    const legacyDirectOrder = '00000000-0000-4000-8000-000000000021'
    const legacySetOrder = '00000000-0000-4000-8000-000000000022'
    const unmappedOrder = '00000000-0000-4000-8000-000000000023'
    const heldOrder = '00000000-0000-4000-8000-000000000024'
    const setCodeId = '00000000-0000-4000-8000-000000000031'

    await client`INSERT INTO carrier_templates (id,user_id,carrier_id,name,columns,is_default) VALUES (gen_random_uuid(),${owner},'cj','CJ대한통운 발주서 양식',${JSON.stringify([
      { field: 'senderPhone', fixedValue: '070-7525-7771' },
      { field: 'senderAddress', fixedValue: '경기 광주시 직동로 8(직동) 물류창고' },
      { field: 'adminMemo', fixedValue: 'S' },
    ])}::jsonb,true)`
    await client`INSERT INTO marketplace_business_settings (id,user_id,marketplace_id,system_marketplace_name,sales_export_marketplace_id) VALUES (gen_random_uuid(),${owner},'ably','에이블리','id')`
    await client`INSERT INTO mapping_codes (id,user_id,code,name,is_active) VALUES (${setCodeId},${owner},'SET-MC','세트코드',true)`
    await client`INSERT INTO mapping_components (id,user_id,mapping_code_id,sku,quantity) VALUES (gen_random_uuid(),${owner},${setCodeId},'SKU-SET-1',2), (gen_random_uuid(),${owner},${setCodeId},'SKU-SET-2',1)`
    await client`INSERT INTO inventory (id,user_id,sku,product_name,option_name,total_stock,reserved_stock,available_stock,warehouse_zone,sector_code) VALUES
      (gen_random_uuid(),${owner},'SKU-DIRECT','직접상품','민트',25,0,25,'1창고','(F1-B-2-3)'),
      (gen_random_uuid(),${owner},'SKU-SET-1','세트구성1','화이트',47,0,47,'1창고','(F1-E-2-2)'),
      (gen_random_uuid(),${owner},'SKU-SET-2','세트구성2','블랙',0,0,0,'1창고',NULL)`
    await client`INSERT INTO products (id,user_id,internal_sku,name,base_price,metadata) VALUES
      (gen_random_uuid(),${owner},'SKU-SET-2','세트구성2',1000,${JSON.stringify({ esa009m: { '한국창고기준 위치': '(F1-G-2-2)' } })}::jsonb)`

    await client`INSERT INTO orders (id,internal_no,user_id,marketplace_id,marketplace_order_id,status,is_held,recipient_name,recipient_phone,recipient_phone2,shipping_address,delivery_message,raw_data,is_copy) VALUES
      (${legacyDirectOrder},'aa112233',${owner},'domeggook','DM-1','new',false,'홍길동','031-555-6666','010-1111-2222',${JSON.stringify({ address1: '경기 포천시', address2: '101호' })}::jsonb,'부재 시 문 앞',${JSON.stringify({ mallName: '도매꾹' })}::jsonb,false),
      (${legacySetOrder},'bb445566',${owner},'ably','AB-1','new',false,'김철수',NULL,'010-3333-4444',${JSON.stringify({ address1: '서울 강남구', address2: '202호' })}::jsonb,NULL,'{}'::jsonb,false),
      (${unmappedOrder},'cc778899',${owner},'domeggook','DM-UN','new',false,'미매핑',NULL,'010-5555-6666','{}'::jsonb,NULL,'{}'::jsonb,false),
      (${heldOrder},'dd001122',${owner},'domeggook','DM-HELD','new',true,'보류자',NULL,'010-7777-8888','{}'::jsonb,NULL,'{}'::jsonb,false)`
    await client`INSERT INTO order_items (id,order_id,product_name,option_text,quantity,unit_price,sku_multiplier,fulfillment_code,locked_at,locked_sku,locked_product_name,locked_option_name,locked_quantity,locked_mapping_code_id,locked_components) VALUES
      (gen_random_uuid(),${legacyDirectOrder},'수집리드줄','민트',2,1000,1,'normal',now(),'SKU-DIRECT','직접상품','민트',2,NULL,NULL),
      (gen_random_uuid(),${legacySetOrder},'수집세트','세트',1,2000,1,'normal',now(),NULL,NULL,NULL,NULL,${setCodeId},NULL),
      (gen_random_uuid(),${unmappedOrder},'미매핑상품',NULL,1,1000,1,'normal',NULL,NULL,NULL,NULL,NULL,NULL,NULL),
      (gen_random_uuid(),${heldOrder},'보류상품',NULL,1,1000,1,'normal',now(),'SKU-DIRECT','직접상품','민트',1,NULL,NULL)`
    await client`INSERT INTO order_memos (id,order_id,user_id,content) VALUES (gen_random_uuid(),${legacyDirectOrder},${owner},'직접메모')`

    const selection = await classifyCjReviewOrders(owner, [legacyDirectOrder, legacySetOrder, unmappedOrder, heldOrder])
    expect(selection.snapshot.orders).toHaveLength(2)
    expect(selection.excluded.map((e) => e.orderId).sort()).toEqual([unmappedOrder, heldOrder].sort())

    const buffer = await generateCjReviewFromSnapshot(selection.snapshot, async () => new Map())
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(buffer as unknown as ExcelJS.Buffer)
    const ws = wb.getWorksheet('발주서')!
    expect(ws.rowCount).toBe(4) // header + 1 direct + 2 set components

    const rowsBySku = new Map<string, Record<string, unknown>>()
    for (let r = 2; r <= ws.rowCount; r++) {
      const row = ws.getRow(r)
      rowsBySku.set(String(row.getCell(16).value), {
        C: row.getCell(3).value,
        E: row.getCell(5).value,
        I: row.getCell(9).value,
        K: row.getCell(11).value,
        M: row.getCell(13).value,
        N: row.getCell(14).value,
        O: row.getCell(15).value,
        T: row.getCell(20).value,
        X: row.getCell(24).value,
        Y: row.getCell(25).value,
      })
    }

    expect(rowsBySku.get('SKU-DIRECT')).toEqual({
      C: '031-555-6666',
      E: '(F1-B-2-3) 직접상품',
      I: '[aa112233]부재 시 문 앞',
      K: 2,
      M: '도매꾹',
      N: '070-7525-7771',
      O: '경기 광주시 직동로 8(직동) 물류창고',
      T: 25,
      X: '(F1-B-2-3)',
      Y: '직접메모',
    })
    expect(rowsBySku.get('SKU-SET-1')).toEqual({
      C: '010-3333-4444',
      E: '(F1-E-2-2) 세트구성1',
      I: '[bb445566]',
      K: 2,
      M: '에이블리',
      N: '070-7525-7771',
      O: '경기 광주시 직동로 8(직동) 물류창고',
      T: 47,
      X: '(F1-E-2-2)',
      Y: 'S',
    })
    expect(rowsBySku.get('SKU-SET-2')).toEqual({
      C: '010-3333-4444',
      E: '(F1-G-2-2) 세트구성2',
      I: '[bb445566]',
      K: 1,
      M: '에이블리',
      N: '070-7525-7771',
      O: '경기 광주시 직동로 8(직동) 물류창고',
      T: 0,
      X: '(F1-G-2-2)',
      Y: 'S',
    })
  })

  it('handles 1,350 orders end-to-end with chunked DB queries and workbook generation', async () => {
    const count = 1350
    const bulkIds: string[] = []
    for (let i = 1; i <= count; i++) {
      bulkIds.push(`00000000-0000-4000-9000-${String(i).padStart(12, '0')}`)
    }
    await client`INSERT INTO inventory (id,user_id,sku,product_name,option_name,total_stock,reserved_stock,available_stock,warehouse_zone,sector_code)
      VALUES (gen_random_uuid(),${owner},'BULK-SKU','대량상품','기본',100,0,100,'1창고','(F1-A-1-1)')`

    // Insert 1,350 orders + legacy order_items in batches
    for (let offset = 0; offset < bulkIds.length; offset += 250) {
      const slice = bulkIds.slice(offset, offset + 250)
      const orderValues = slice.map((id, idx) => ({
        id,
        internalNo: `b${String(offset + idx).padStart(7, '0')}`,
        userId: owner,
        marketplaceId: 'domeggook',
        marketplaceOrderId: `BULK-${offset + idx}`,
        status: 'new' as const,
        isHeld: false,
        buyerName: '구매자',
        recipientName: `수령인${offset + idx}`,
        recipientPhone2: '010-9999-8888',
        shippingAddress: { zipCode: '12345', address1: `경기 광주시 테스트길 ${offset + idx}` },
        orderedAt: new Date(),
        totalAmount: '10000',
        rawData: { mallName: '도매꾹' },
        isCopy: false,
      }))
      await poolDb.insert(orders).values(orderValues)
      await poolDb.insert(orderItems).values(slice.map((id) => ({
        orderId: id,
        productName: '대량수집상품',
        quantity: 1,
        unitPrice: '10000',
        skuMultiplier: 1,
        fulfillmentCode: 'normal',
        lockedAt: new Date(),
        lockedSku: 'BULK-SKU',
        lockedProductName: '대량상품',
        lockedQuantity: 1,
      })))
    }

    const started = Date.now()
    const selection = await classifyCjReviewOrders(owner, bulkIds)
    expect(selection.snapshot.orders).toHaveLength(count)
    expect(selection.excluded).toHaveLength(0)

    const workbookBuffer = await generateCjReviewFromSnapshot(selection.snapshot, async () => new Map())
    const elapsedMs = Date.now() - started
    expect(workbookBuffer.byteLength).toBeGreaterThan(10_000)
    expect(elapsedMs).toBeLessThan(30_000)

    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(workbookBuffer as unknown as ExcelJS.Buffer)
    expect(wb.getWorksheet('발주서')!.rowCount).toBe(count + 1)
  }, 60_000)
})
