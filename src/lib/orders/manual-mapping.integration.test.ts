// @vitest-environment node
import ExcelJS from 'exceljs'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'

const dbUrl = process.env.AIVEN_TEST_DATABASE_URL
function isSafeLocalPostgresUrl(url: string | undefined): url is string {
  if (!url) return false
  try {
    const parsed = new URL(url)
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'
  } catch {
    return false
  }
}

const enabled = isSafeLocalPostgresUrl(dbUrl)
const run = enabled ? describe : describe.skip

const WORKSPACE_USER_ID = 'aad08ee7-a0dc-422f-8bb6-da243fe59b1b'
const TEST_PREFIX = 'MMTEST20261221'
const SENTINEL_BUYER = '가명구매자홍길동'
const SENTINEL_RECIPIENT = '가명수령인김철수'
const SENTINEL_PHONE = '010-9999-8888'

const state = vi.hoisted(() => ({
  db: null as unknown,
  authUser: { id: 'aad08ee7-a0dc-422f-8bb6-da243fe59b1b' } as { id: string } | null,
  allowAccess: true,
  allowEdit: true,
}))

vi.mock('@/lib/db', () => ({ get db() { return state.db } }))
vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.authUser }, error: null }) } }),
}))
vi.mock('@/lib/auth/menu-access', () => ({
  assertMenuAccess: async () => {
    if (!state.allowAccess) throw new Error('이 메뉴에 접근할 권한이 없습니다.')
  },
  assertMenuEdit: async () => {
    if (!state.allowEdit) throw new Error('이 메뉴의 수정 권한이 없습니다.')
  },
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async () => WORKSPACE_USER_ID,
}))
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}))

import { POST as importOrdersPost } from '@/app/api/orders/import/route'
import { GET as unmappedGet } from '@/app/api/orders/manual-mapping/unmapped/route'
import { POST as checkPost } from '@/app/api/orders/manual-mapping/check/route'
import { POST as savePost } from '@/app/api/orders/manual-mapping/route'
import { POST as rematchPost } from '@/app/api/orders/manual-mapping/rematch/route'
import { expandOrderItemsWithMapping } from './mapping-expand'

interface SampleRow {
  mallName: string
  orderNumber: string
  productCode: string
  productName: string
  optionText?: string
  quantity: number
  amount: number
}

async function buildConfirmationWorkbook(rows: SampleRow[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('주문서확정관리')

  ws.getRow(1).getCell(1).value = '주문서확정관리'
  ws.getRow(2).getCell(2).value = '쇼핑몰'
  ws.getRow(2).getCell(4).value = '쇼핑몰 주문번호\n사방넷 주문번호'
  ws.getRow(2).getCell(6).value = '쇼핑몰 수집 데이터'
  ws.getRow(2).getCell(9).value = '사방넷 확정 데이터'
  ws.getRow(3).getCell(6).value = '쇼핑몰상품코드'
  ws.getRow(3).getCell(7).value = '상품명'

  let r = 4
  rows.forEach((row, idx) => {
    const upper = ws.getRow(r)
    const lower = ws.getRow(r + 1)
    upper.getCell(1).value = idx + 1
    upper.getCell(2).value = row.mallName
    lower.getCell(2).value = 'dummy_account'
    upper.getCell(3).value = '2026-12-21 12:00:00'
    upper.getCell(4).value = row.orderNumber
    lower.getCell(4).value = `SB-${row.orderNumber}`
    upper.getCell(5).value = SENTINEL_BUYER
    lower.getCell(5).value = SENTINEL_RECIPIENT
    upper.getCell(6).value = row.productCode
    upper.getCell(7).value = row.productName
    lower.getCell(7).value = row.optionText ?? ''
    upper.getCell(8).value = row.quantity
    lower.getCell(8).value = row.amount
    r += 2
  })

  const arrayBuffer = await wb.xlsx.writeBuffer()
  return Buffer.from(arrayBuffer)
}

function makeUploadReq(buffer: Buffer, filename = 'manual-mapping-test.xlsx') {
  const formData = new FormData()
  formData.append('file', new File([new Uint8Array(buffer)], filename, {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }))
  formData.append('marketplaceId', 'auto')
  return new NextRequest('http://localhost/api/orders/import', {
    method: 'POST',
    body: formData,
  })
}

function assertNoPii(payload: unknown) {
  const serialized = JSON.stringify(payload)
  expect(serialized).not.toContain(SENTINEL_BUYER)
  expect(serialized).not.toContain(SENTINEL_RECIPIENT)
  expect(serialized).not.toContain(SENTINEL_PHONE)
  expect(serialized).not.toContain('buyerName')
  expect(serialized).not.toContain('buyerPhone')
  expect(serialized).not.toContain('recipientName')
  expect(serialized).not.toContain('recipientPhone')
  expect(serialized).not.toContain('shippingAddress')
}

run('Local PG18.6 isolated E2E: Excel upload -> manual mapping -> set -> conflict blocking -> rematch', () => {
  const client = postgres(dbUrl!, { max: 5 })
  let skuA = ''
  let skuB = ''
  let skuC = ''
  let outboundBefore = 0
  let shipmentsBefore = 0

  async function cleanup() {
    await client`
      DELETE FROM order_change_logs
      WHERE order_id IN (
        SELECT id FROM orders WHERE marketplace_order_id LIKE ${`${TEST_PREFIX}%`}
      )
    `
    await client`
      UPDATE order_items
      SET locked_at = NULL, locked_sku = NULL, locked_mapping_code_id = NULL,
          locked_mapping_code = NULL, locked_product_name = NULL, locked_option_name = NULL,
          locked_quantity = NULL, locked_by_user_id = NULL
      WHERE order_id IN (
        SELECT id FROM orders WHERE marketplace_order_id LIKE ${`${TEST_PREFIX}%`}
      )
    `
    await client`
      DELETE FROM order_items
      WHERE order_id IN (
        SELECT id FROM orders WHERE marketplace_order_id LIKE ${`${TEST_PREFIX}%`}
      )
    `
    await client`
      DELETE FROM orders
      WHERE marketplace_order_id LIKE ${`${TEST_PREFIX}%`}
    `
    await client`
      DELETE FROM mapping_sources
      WHERE user_id = ${WORKSPACE_USER_ID}
        AND marketplace_product_id LIKE ${`${TEST_PREFIX}%`}
    `
    await client`
      DELETE FROM mapping_codes
      WHERE user_id = ${WORKSPACE_USER_ID}
        AND (code LIKE ${`%${TEST_PREFIX}%`} OR name LIKE ${`%${TEST_PREFIX}%`})
    `
  }

  beforeAll(async () => {
    state.db = drizzle(client, { schema })
    await cleanup()

    const skus = await client<{ sku: string }[]>`
      SELECT i.sku
      FROM inventory i
      INNER JOIN product_variants pv ON pv.sku = i.sku AND pv.is_active = true
      INNER JOIN products p ON p.id = pv.product_id AND p.user_id = i.user_id AND p.status <> 'deleted'
      WHERE i.user_id = ${WORKSPACE_USER_ID}
      GROUP BY i.sku
      ORDER BY i.sku
      LIMIT 5
    `
    expect(skus.length).toBeGreaterThanOrEqual(3)
    skuA = skus[0].sku
    skuB = skus[1].sku
    skuC = skus[2].sku

    const [outRow] = await client`SELECT count(*)::int AS cnt FROM outbound_reflection_lines`
    const [shipRow] = await client`SELECT count(*)::int AS cnt FROM shipments`
    outboundBefore = outRow?.cnt ?? 0
    shipmentsBefore = shipRow?.cnt ?? 0
  })

  afterEach(() => {
    state.authUser = { id: WORKSPACE_USER_ID }
    state.allowAccess = true
    state.allowEdit = true
  })

  afterAll(async () => {
    await cleanup()
    await client.end()
  })

  it('supports single-SKU manual mapping (create + attach), multi-SKU set quantity preservation, and zero PII leakage', async () => {
    const workbook = await buildConfirmationWorkbook([
      {
        mallName: '스마트스토어',
        orderNumber: `${TEST_PREFIX}-SINGLE-01`,
        productCode: `${TEST_PREFIX}-P-SINGLE`,
        productName: `${TEST_PREFIX} 단품 테스트 상품`,
        optionText: '화이트',
        quantity: 2,
        amount: 20000,
      },
      {
        mallName: '스마트스토어',
        orderNumber: `${TEST_PREFIX}-SINGLE-02`,
        productCode: `${TEST_PREFIX}-P-SINGLE`,
        productName: `${TEST_PREFIX} 단품 테스트 상품`,
        optionText: '화이트',
        quantity: 5,
        amount: 50000,
      },
      {
        mallName: '쿠팡',
        orderNumber: `${TEST_PREFIX}-SINGLE-ATTACH-01`,
        productCode: `${TEST_PREFIX}-P-ATTACH`,
        productName: `${TEST_PREFIX} 동일SKU 연결 상품`,
        optionText: '기본',
        quantity: 1,
        amount: 10000,
      },
      {
        mallName: '스마트스토어',
        orderNumber: `${TEST_PREFIX}-SET-01`,
        productCode: `${TEST_PREFIX}-P-SET`,
        productName: `${TEST_PREFIX} 다중 세트 테스트 상품`,
        optionText: '2+3세트',
        quantity: 3,
        amount: 90000,
      },
      {
        mallName: '스마트스토어',
        orderNumber: `${TEST_PREFIX}-REMAIN-01`,
        productCode: `${TEST_PREFIX}-P-REMAIN`,
        productName: `${TEST_PREFIX} 잔여 미매핑 상품`,
        optionText: '블랙',
        quantity: 1,
        amount: 15000,
      },
    ])

    // 1. Excel upload
    const importRes = await importOrdersPost(makeUploadReq(workbook))
    expect(importRes.status).toBe(200)
    const imported = await importRes.json()
    expect(imported.inserted).toBe(5)
    expect(imported.insertedItems).toBe(5)
    expect(imported.insertedOrderIds).toHaveLength(5)
    assertNoPii(imported)

    const batchOrderIds: string[] = imported.insertedOrderIds

    // 2. Fetch unmapped items for uploaded batch (verify zero PII)
    const unmappedRes = await unmappedGet(
      new NextRequest(`http://localhost/api/orders/manual-mapping/unmapped?orderIds=${batchOrderIds.join(',')}`),
    )
    expect(unmappedRes.status).toBe(200)
    const unmappedJson = await unmappedRes.json()
    assertNoPii(unmappedJson)
    expect(unmappedJson.summary.totalUnmappedOrders).toBe(5)
    expect(unmappedJson.items).toHaveLength(5)

    const singleItem = unmappedJson.items.find(
      (row: { marketplaceOrderId: string }) => row.marketplaceOrderId === `${TEST_PREFIX}-SINGLE-01`,
    )
    expect(singleItem).toBeTruthy()
    expect(singleItem.relatedOrderCount).toBe(2)
    expect(singleItem.mappingState).toBe('unmapped')

    // 3. Pre-save conflict check for single SKU
    const checkSingleRes = await checkPost(new NextRequest('http://localhost/api/orders/manual-mapping/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderItemId: singleItem.orderItemId,
        marketplaceId: 'naver',
        marketplaceProductId: `${TEST_PREFIX}-P-SINGLE`,
        marketplaceOptionId: '화이트',
        matchMode: 'option',
        productNameSnapshot: `${TEST_PREFIX} 단품 테스트 상품`,
        optionNameSnapshot: '화이트',
        components: [{ sku: skuA, quantity: 1 }],
      }),
    }))
    expect(checkSingleRes.status).toBe(200)
    const checkSingle = await checkSingleRes.json()
    assertNoPii(checkSingle)
    expect(checkSingle.canSave).toBe(true)
    expect(checkSingle.conflicts.filter((c: { severity: string }) => c.severity === 'blocking')).toEqual([])
    expect(checkSingle.matchingUnmappedOrderCount).toBe(2)

    // 4. Save single-SKU mapping & rematch both matching orders
    const saveSingleRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderItemId: singleItem.orderItemId,
        marketplaceId: 'naver',
        marketplaceProductId: `${TEST_PREFIX}-P-SINGLE`,
        marketplaceOptionId: '화이트',
        matchMode: 'option',
        productNameSnapshot: `${TEST_PREFIX} 단품 테스트 상품`,
        optionNameSnapshot: '화이트',
        name: `${TEST_PREFIX} 단품 매핑`,
        components: [{ sku: skuA, quantity: 1 }],
        rematch: true,
        rematchOrderIds: batchOrderIds,
      }),
    }))
    expect(saveSingleRes.status).toBe(201)
    const savedSingle = await saveSingleRes.json()
    assertNoPii(savedSingle)
    expect(savedSingle.ok).toBe(true)
    expect(['created', 'attached']).toContain(savedSingle.action)
    expect(savedSingle.rematch.matchedOrders).toBe(2)
    expect(savedSingle.rematch.failedOrders).toBe(3)

    // Verify original product/option/quantity preserved & status stays 'new'
    const singleOrdersInDb = await client`
      SELECT o.marketplace_order_id, o.status, o.mapped_at, o.connection_id,
             oi.product_name, oi.option_text, oi.quantity, oi.locked_sku, oi.locked_quantity
      FROM orders o
      INNER JOIN order_items oi ON oi.order_id = o.id
      WHERE o.marketplace_order_id IN (${`${TEST_PREFIX}-SINGLE-01`}, ${`${TEST_PREFIX}-SINGLE-02`})
      ORDER BY o.marketplace_order_id
    `
    expect(singleOrdersInDb).toHaveLength(2)
    expect(singleOrdersInDb[0]).toMatchObject({
      status: 'new',
      connection_id: null,
      product_name: `${TEST_PREFIX} 단품 테스트 상품`,
      option_text: '화이트',
      quantity: 2,
      locked_sku: skuA,
      locked_quantity: 2,
    })
    expect(singleOrdersInDb[0].mapped_at).not.toBeNull()
    expect(singleOrdersInDb[1]).toMatchObject({
      status: 'new',
      quantity: 5,
      locked_sku: skuA,
      locked_quantity: 5,
    })

    // 5. Save second marketplace product with same SKU -> must attach to existing mapping_code!
    const attachRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        marketplaceId: 'coupang',
        marketplaceProductId: `${TEST_PREFIX}-P-ATTACH`,
        marketplaceOptionId: '기본',
        matchMode: 'option',
        productNameSnapshot: `${TEST_PREFIX} 동일SKU 연결 상품`,
        optionNameSnapshot: '기본',
        components: [{ sku: skuA, quantity: 1 }],
        rematch: true,
      }),
    }))
    expect(attachRes.status).toBe(201)
    const attached = await attachRes.json()
    expect(attached.action).toBe('attached')
    expect(attached.rematch.matchedOrders).toBe(1)

    // 6. Multi-SKU set composition (skuA x 2 + skuB x 3) on order with quantity = 3
    const saveSetRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        marketplaceId: 'naver',
        marketplaceProductId: `${TEST_PREFIX}-P-SET`,
        marketplaceOptionId: '2+3세트',
        matchMode: 'option',
        productNameSnapshot: `${TEST_PREFIX} 다중 세트 테스트 상품`,
        optionNameSnapshot: '2+3세트',
        name: `${TEST_PREFIX} 다중 세트 매핑`,
        components: [
          { sku: skuA, quantity: 2 },
          { sku: skuB, quantity: 3 },
        ],
        rematch: true,
      }),
    }))
    expect(saveSetRes.status).toBe(201)
    const savedSet = await saveSetRes.json()
    assertNoPii(savedSet)
    expect(savedSet.rematch.matchedOrders).toBe(1)

    const [setOrderDb] = await client`
      SELECT o.id, o.status, o.mapped_at, o.marketplace_id, o.raw_data,
             oi.id AS item_id, oi.product_name, oi.option_text, oi.quantity,
             oi.marketplace_item_id, oi.sku, oi.sku_multiplier, oi.unit_price,
             oi.locked_sku, oi.locked_quantity, oi.locked_mapping_code_id, oi.locked_at
      FROM orders o
      INNER JOIN order_items oi ON oi.order_id = o.id
      WHERE o.marketplace_order_id = ${`${TEST_PREFIX}-SET-01`}
    `
    expect(setOrderDb.status).toBe('new')
    expect(setOrderDb.mapped_at).not.toBeNull()
    expect(setOrderDb.product_name).toBe(`${TEST_PREFIX} 다중 세트 테스트 상품`)
    expect(setOrderDb.option_text).toBe('2+3세트')
    expect(setOrderDb.quantity).toBe(3) // original order quantity preserved!
    expect(setOrderDb.locked_sku).toBeNull()
    expect(setOrderDb.locked_mapping_code_id).toBe(savedSet.mappingCode.id)
    expect(setOrderDb.locked_quantity).toBe(15) // 3 * (2 + 3) = 15

    // Verify expansion preserves individual component quantities: 3*2=6 and 3*3=9
    const expanded = await expandOrderItemsWithMapping(
      WORKSPACE_USER_ID,
      [{ id: setOrderDb.id, marketplaceId: setOrderDb.marketplace_id, rawData: setOrderDb.raw_data }],
      [{
        id: setOrderDb.item_id,
        orderId: setOrderDb.id,
        marketplaceItemId: setOrderDb.marketplace_item_id,
        sku: setOrderDb.sku,
        productName: setOrderDb.product_name,
        optionText: setOrderDb.option_text,
        quantity: setOrderDb.quantity,
        skuMultiplier: setOrderDb.sku_multiplier,
        unitPrice: setOrderDb.unit_price,
        lockedSku: setOrderDb.locked_sku,
        lockedQuantity: setOrderDb.locked_quantity,
        lockedMappingCodeId: setOrderDb.locked_mapping_code_id,
        lockedAt: setOrderDb.locked_at,
      }],
    )
    expect(expanded).toHaveLength(2)
    const expandedBySku = Object.fromEntries(expanded.map((row) => [row.sku, row.quantity]))
    expect(expandedBySku).toEqual({ [skuA]: 6, [skuB]: 9 })

    // 7. Rematch remaining unmapped order -> fails cleanly with reason and preserves status='new'
    const remainUnmappedRes = await unmappedGet(
      new NextRequest(`http://localhost/api/orders/manual-mapping/unmapped?orderIds=${batchOrderIds.join(',')}`),
    )
    const remainUnmapped = await remainUnmappedRes.json()
    expect(remainUnmapped.summary.totalUnmappedOrders).toBe(1)
    expect(remainUnmapped.items[0].marketplaceOrderId).toBe(`${TEST_PREFIX}-REMAIN-01`)

    const rematchRemainRes = await rematchPost(new NextRequest('http://localhost/api/orders/manual-mapping/rematch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderIds: [remainUnmapped.items[0].orderId], scope: 'batch' }),
    }))
    expect(rematchRemainRes.status).toBe(200)
    const rematchRemain = await rematchRemainRes.json()
    assertNoPii(rematchRemain)
    expect(rematchRemain.matchedOrders).toBe(0)
    expect(rematchRemain.failedOrders).toBe(1)
    expect(rematchRemain.failures[0].marketplaceOrderId).toBe(`${TEST_PREFIX}-REMAIN-01`)
  })

  it('blocks duplicate/overwrite, snapshot mismatch, opt="" conflict, legacy marketplace conflict, and mapping_code conflict', async () => {
    // 1) Duplicate exact source overwrite attempt -> 409 blocked, existing rule untouched
    const dupRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        marketplaceId: 'naver',
        marketplaceProductId: `${TEST_PREFIX}-P-SINGLE`,
        marketplaceOptionId: '화이트',
        matchMode: 'option',
        productNameSnapshot: `${TEST_PREFIX} 단품 테스트 상품`,
        optionNameSnapshot: '화이트',
        components: [{ sku: skuB, quantity: 1 }],
      }),
    }))
    expect(dupRes.status).toBe(409)
    const dupJson = await dupRes.json()
    expect(dupJson.saveStrategy).toBe('blocked')
    expect(dupJson.conflicts.some((c: { code: string }) => c.code === 'exact_source_exists')).toBe(true)

    // Verify existing rule still maps to skuA (NOT overwritten with skuB)
    const existingSingleComponents = await client`
      SELECT mcp.sku, mcp.quantity
      FROM mapping_sources ms
      INNER JOIN mapping_components mcp ON mcp.mapping_code_id = ms.mapping_code_id
      WHERE ms.user_id = ${WORKSPACE_USER_ID}
        AND ms.marketplace_id = 'naver'
        AND ms.marketplace_product_id = ${`${TEST_PREFIX}-P-SINGLE`}
        AND ms.marketplace_option_id = '화이트'
    `
    expect(existingSingleComponents).toEqual([{ sku: skuA, quantity: 1 }])

    // 2) Snapshot mismatch detection & blocking
    const snapCheckRes = await checkPost(new NextRequest('http://localhost/api/orders/manual-mapping/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        marketplaceId: 'naver',
        marketplaceProductId: `${TEST_PREFIX}-P-SINGLE`,
        marketplaceOptionId: '화이트',
        matchMode: 'option',
        productNameSnapshot: `${TEST_PREFIX} 전혀 다른 상품명`,
        optionNameSnapshot: '화이트',
        components: [{ sku: skuC, quantity: 1 }],
      }),
    }))
    expect(snapCheckRes.status).toBe(200)
    const snapCheck = await snapCheckRes.json()
    expect(snapCheck.canSave).toBe(false)
    expect(snapCheck.conflicts.some((c: { code: string }) => c.code === 'snapshot_mismatch')).toBe(true)

    // 3) Product-level (opt="") rule conflicts
    // 3a) Create a clean opt="" rule first (optionless product)
    const optEmptyCreateRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        marketplaceId: 'naver',
        marketplaceProductId: `${TEST_PREFIX}-P-OPTEMPTY`,
        matchMode: 'product',
        productNameSnapshot: `${TEST_PREFIX} 품번 전용 상품`,
        optionNameSnapshot: null,
        requestedCode: `${TEST_PREFIX}-CODE-OPTEMPTY`,
        name: `${TEST_PREFIX} 품번 매핑`,
        components: [{ sku: skuC, quantity: 1 }],
        rematch: false,
      }),
    }))
    expect(optEmptyCreateRes.status).toBe(201)

    // 3b) Trying to save __exact__ on the same product must be blocked by product_level_rule_conflict
    const optEmptyConflictRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        marketplaceId: 'naver',
        marketplaceProductId: `${TEST_PREFIX}-P-OPTEMPTY`,
        matchMode: 'option',
        productNameSnapshot: `${TEST_PREFIX} 품번 전용 상품`,
        optionNameSnapshot: null,
        components: [{ sku: skuA, quantity: 1 }],
        rematch: false,
      }),
    }))
    expect(optEmptyConflictRes.status).toBe(409)
    const optEmptyConflict = await optEmptyConflictRes.json()
    expect(optEmptyConflict.conflicts.some((c: { code: string }) => c.code === 'product_level_rule_conflict')).toBe(true)

    // 3c) Trying to save opt="" on a product that already has option rules -> blocked
    const reverseOptEmptyRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        marketplaceId: 'naver',
        marketplaceProductId: `${TEST_PREFIX}-P-SINGLE`,
        matchMode: 'product',
        productNameSnapshot: `${TEST_PREFIX} 단품 테스트 상품`,
        optionNameSnapshot: null,
        components: [{ sku: skuA, quantity: 1 }],
        rematch: false,
      }),
    }))
    expect(reverseOptEmptyRes.status).toBe(409)
    const reverseOptEmpty = await reverseOptEmptyRes.json()
    expect(reverseOptEmpty.conflicts.some((c: { code: string }) => c.code === 'product_level_rule_conflict')).toBe(true)

    // 4) Legacy marketplace ID conflict: seed a legacy rule on manual-LM7Qj9 (legacy onchannel)
    const legacySeedRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        marketplaceId: 'manual-LM7Qj9',
        marketplaceProductId: `${TEST_PREFIX}-P-LEGACY`,
        marketplaceOptionId: '실버',
        matchMode: 'option',
        productNameSnapshot: `${TEST_PREFIX} 레거시 온채널 상품`,
        optionNameSnapshot: '실버',
        requestedCode: `${TEST_PREFIX}-CODE-LEGACY`,
        name: `${TEST_PREFIX} 레거시 매핑`,
        components: [{ sku: skuB, quantity: 1 }],
        rematch: false,
      }),
    }))
    expect(legacySeedRes.status).toBe(201)

    // 4a) Different SKU on canonical 'onchannel' -> BLOCKED (409) with legacy_marketplace_conflict
    const legacyBlockRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        marketplaceId: 'onchannel',
        marketplaceProductId: `${TEST_PREFIX}-P-LEGACY`,
        marketplaceOptionId: '실버',
        matchMode: 'option',
        productNameSnapshot: `${TEST_PREFIX} 레거시 온채널 상품`,
        optionNameSnapshot: '실버',
        components: [{ sku: skuC, quantity: 1 }],
        rematch: false,
      }),
    }))
    expect(legacyBlockRes.status).toBe(409)
    const legacyBlock = await legacyBlockRes.json()
    expect(legacyBlock.conflicts.some((c: { code: string; severity: string }) =>
      c.code === 'legacy_marketplace_conflict' && c.severity === 'blocking',
    )).toBe(true)

    // 4b) Same SKU on canonical 'onchannel' -> allowed with warning & attaches to legacy mapping_code without mutating legacy source
    const legacyAttachRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        marketplaceId: 'onchannel',
        marketplaceProductId: `${TEST_PREFIX}-P-LEGACY`,
        marketplaceOptionId: '실버',
        matchMode: 'option',
        productNameSnapshot: `${TEST_PREFIX} 레거시 온채널 상품`,
        optionNameSnapshot: '실버',
        components: [{ sku: skuB, quantity: 1 }],
        rematch: false,
      }),
    }))
    expect(legacyAttachRes.status).toBe(201)
    const legacyAttach = await legacyAttachRes.json()
    expect(legacyAttach.action).toBe('attached')
    expect(legacyAttach.warnings.some((w: { code: string }) => w.code === 'legacy_marketplace_conflict')).toBe(true)

    const legacySourceStillExists = await client`
      SELECT id FROM mapping_sources
      WHERE user_id = ${WORKSPACE_USER_ID}
        AND marketplace_id = 'manual-LM7Qj9'
        AND marketplace_product_id = ${`${TEST_PREFIX}-P-LEGACY`}
    `
    expect(legacySourceStillExists).toHaveLength(1)

    // 5) Existing mapping_codes conflict (requestedCode already used for different components) -> 409
    const codeConflictRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        marketplaceId: 'naver',
        marketplaceProductId: `${TEST_PREFIX}-P-CODECOL`,
        marketplaceOptionId: '블루',
        matchMode: 'option',
        productNameSnapshot: `${TEST_PREFIX} 코드충돌 상품`,
        optionNameSnapshot: '블루',
        requestedCode: `${TEST_PREFIX}-CODE-OPTEMPTY`,
        components: [{ sku: skuA, quantity: 2 }],
        rematch: false,
      }),
    }))
    expect(codeConflictRes.status).toBe(409)
    const codeConflict = await codeConflictRes.json()
    expect(codeConflict.conflicts.some((c: { code: string }) => c.code === 'mapping_code_conflict')).toBe(true)

    // 6) Blocked source key (order number) & nonexistent SKU -> 400
    const blockedKeyRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        marketplaceId: 'onchannel',
        marketplaceProductId: 'MO_999888777',
        marketplaceOptionId: '기본',
        components: [{ sku: skuA, quantity: 1 }],
      }),
    }))
    expect(blockedKeyRes.status).toBe(400)

    const invalidSkuRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        marketplaceId: 'naver',
        marketplaceProductId: `${TEST_PREFIX}-P-BADSKU`,
        marketplaceOptionId: '기본',
        components: [{ sku: 'NON-EXISTENT-SKU-999999', quantity: 1 }],
      }),
    }))
    expect(invalidSkuRes.status).toBe(400)
  })

  it('enforces authentication (401), menu edit permissions (403), and leaves outbound/shipments completely untouched', async () => {
    state.authUser = null
    expect((await unmappedGet(new NextRequest('http://localhost/api/orders/manual-mapping/unmapped'))).status).toBe(401)
    expect((await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        marketplaceId: 'naver',
        marketplaceProductId: `${TEST_PREFIX}-P-NOAUTH`,
        components: [{ sku: skuA, quantity: 1 }],
      }),
    }))).status).toBe(401)

    state.authUser = { id: WORKSPACE_USER_ID }
    state.allowEdit = false
    const forbiddenSave = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        marketplaceId: 'naver',
        marketplaceProductId: `${TEST_PREFIX}-P-FORBIDDEN`,
        components: [{ sku: skuA, quantity: 1 }],
      }),
    }))
    expect(forbiddenSave.status).toBe(403)

    const forbiddenRematch = await rematchPost(new NextRequest('http://localhost/api/orders/manual-mapping/rematch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope: 'batch', orderIds: [] }),
    }))
    expect(forbiddenRematch.status).toBe(403)

    // Verify outbound_reflection_lines and shipments were NEVER touched
    const [outAfter] = await client`SELECT count(*)::int AS cnt FROM outbound_reflection_lines`
    const [shipAfter] = await client`SELECT count(*)::int AS cnt FROM shipments`
    expect(outAfter.cnt).toBe(outboundBefore)
    expect(shipAfter.cnt).toBe(shipmentsBefore)
  })
})
