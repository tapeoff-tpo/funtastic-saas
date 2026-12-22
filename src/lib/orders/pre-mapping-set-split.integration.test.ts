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
const TEST_PREFIX = 'PRESETSPLIT20261221'
const SENTINEL_BUYER = '가명세트구매자'
const SENTINEL_RECIPIENT = '가명세트수령인'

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
import { POST as splitPreviewPost } from '@/app/api/orders/manual-mapping/set-split/preview/route'
import { POST as splitCommitPost } from '@/app/api/orders/manual-mapping/set-split/route'
import { POST as setHoldPost } from '@/app/api/orders/manual-mapping/set-hold/route'
import { POST as legacySplitSetsPost } from '@/app/api/orders/split-sets/route'
import { POST as applyMappingsPost } from '@/app/api/orders/apply-mappings/route'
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
    upper.getCell(3).value = '2026-12-21 15:00:00'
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

function makeUploadReq(buffer: Buffer, filename = 'pre-set-split-test.xlsx') {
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
  expect(serialized).not.toContain('buyerName')
  expect(serialized).not.toContain('buyerPhone')
  expect(serialized).not.toContain('recipientName')
  expect(serialized).not.toContain('recipientPhone')
  expect(serialized).not.toContain('shippingAddress')
}

run('Local PG18.6 isolated E2E: Pre-mapping set split -> preview -> commit -> hold -> component mapping', () => {
  const client = postgres(dbUrl!, { max: 5 })
  let skuTeapot = ''
  let skuTeacup = ''
  let outboundBefore = 0
  let shipmentsBefore = 0

  async function cleanup() {
    await client`
      DELETE FROM shipment_groups
      WHERE group_key LIKE 'pre-set-split|%'
        AND id IN (
          SELECT sgo.shipment_group_id
          FROM shipment_group_orders sgo
          INNER JOIN orders o ON o.id = sgo.order_id
          WHERE o.marketplace_order_id LIKE ${`${TEST_PREFIX}%`}
        )
    `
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
    await client`DELETE FROM orders WHERE marketplace_order_id LIKE ${`${TEST_PREFIX}%`}`
    await client`
      DELETE FROM mapping_sources
      WHERE user_id = ${WORKSPACE_USER_ID}::uuid
        AND (
          marketplace_product_id LIKE ${`${TEST_PREFIX}%`}
          OR marketplace_product_id LIKE 'SETCOMP_%'
          OR product_name_snapshot LIKE ${`${TEST_PREFIX}%`}
        )
    `
    await client`
      DELETE FROM mapping_components
      WHERE mapping_code_id IN (
        SELECT id FROM mapping_codes
        WHERE user_id = ${WORKSPACE_USER_ID}::uuid
          AND (code LIKE ${`${TEST_PREFIX}%`} OR name LIKE ${`${TEST_PREFIX}%`})
      )
    `
    await client`
      DELETE FROM mapping_codes
      WHERE user_id = ${WORKSPACE_USER_ID}::uuid
        AND (code LIKE ${`${TEST_PREFIX}%`} OR name LIKE ${`${TEST_PREFIX}%`})
    `
  }

  beforeAll(async () => {
    state.db = drizzle(client, { schema })
    await cleanup()

    const catalogSkus = await client<Array<{ sku: string }>>`
      SELECT DISTINCT sku
      FROM inventory
      WHERE user_id = ${WORKSPACE_USER_ID}::uuid
        AND sku IS NOT NULL
        AND sku <> ''
      ORDER BY sku
      LIMIT 5
    `
    expect(catalogSkus.length).toBeGreaterThanOrEqual(2)
    skuTeapot = catalogSkus[0].sku
    skuTeacup = catalogSkus[1].sku

    const [outRow] = await client`SELECT count(*)::int AS cnt FROM outbound_reflection_lines`
    const [shipRow] = await client`SELECT count(*)::int AS cnt FROM shipments`
    outboundBefore = outRow.cnt
    shipmentsBefore = shipRow.cnt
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

  it('splits teapot set (1 teapot + 2 teacups x 3 sets -> 3 & 6), preserves original, blocks re-split/split-sets double expansion, holds unconfirmed sets, and maps components cleanly', async () => {
    const wbBuffer = await buildConfirmationWorkbook([
      {
        mallName: '쿠팡',
        orderNumber: `${TEST_PREFIX}-TEAPOT-01`,
        productCode: `${TEST_PREFIX}-SET-TP`,
        productName: `${TEST_PREFIX} 티포트 세트`,
        optionText: '화이트 1+2 세트',
        quantity: 3,
        amount: 135000,
      },
      {
        mallName: '쿠팡',
        orderNumber: `${TEST_PREFIX}-TEAPOT-02`,
        productCode: `${TEST_PREFIX}-SET-TP`,
        productName: `${TEST_PREFIX} 티포트 세트`,
        optionText: '화이트 1+2 세트',
        quantity: 2,
        amount: 90000,
      },
      {
        mallName: '스마트스토어',
        orderNumber: `${TEST_PREFIX}-UNCONFIRMED-01`,
        productCode: `${TEST_PREFIX}-SET-UNKNOWN`,
        productName: `${TEST_PREFIX} 미확정 선물 세트`,
        optionText: '구성 미확인',
        quantity: 2,
        amount: 60000,
      },
    ])

    // 1. Upload Excel
    const uploadRes = await importOrdersPost(makeUploadReq(wbBuffer))
    expect(uploadRes.status).toBe(200)
    const uploadJson = await uploadRes.json()
    expect(uploadJson.inserted).toBe(3)
    const batchOrderIds = uploadJson.insertedOrderIds as string[]
    expect(batchOrderIds).toHaveLength(3)

    // 2. Verify unmapped list flags setSuspect without guessing
    const initialListRes = await unmappedGet(
      new NextRequest(`http://localhost/api/orders/manual-mapping/unmapped?orderIds=${batchOrderIds.join(',')}`),
    )
    expect(initialListRes.status).toBe(200)
    const initialList = await initialListRes.json()
    assertNoPii(initialList)

    const teapotOrder1 = initialList.items.find((i: { marketplaceOrderId: string }) => i.marketplaceOrderId === `${TEST_PREFIX}-TEAPOT-01`)
    const teapotOrder2 = initialList.items.find((i: { marketplaceOrderId: string }) => i.marketplaceOrderId === `${TEST_PREFIX}-TEAPOT-02`)
    const unconfirmedOrder = initialList.items.find((i: { marketplaceOrderId: string }) => i.marketplaceOrderId === `${TEST_PREFIX}-UNCONFIRMED-01`)
    expect(teapotOrder1).toBeTruthy()
    expect(teapotOrder1.setSuspect).toBe(true)
    expect(teapotOrder1.quantity).toBe(3)
    expect(unconfirmedOrder).toBeTruthy()
    expect(unconfirmedOrder.setSuspect).toBe(true)

    // 3. Preview pre-mapping set split: 티포트 1 + 티컵 2 × 3세트 -> 티포트 3개, 티컵 6개
    const previewRes = await splitPreviewPost(new NextRequest('http://localhost/api/orders/manual-mapping/set-split/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderId: teapotOrder1.orderId,
        orderItemId: teapotOrder1.orderItemId,
        components: [
          { componentName: `${TEST_PREFIX} 티포트`, optionText: '화이트', unitQuantity: 1, skuHint: skuTeapot },
          { componentName: `${TEST_PREFIX} 티컵`, optionText: '화이트', unitQuantity: 2, skuHint: skuTeacup },
        ],
      }),
    }))
    expect(previewRes.status).toBe(200)
    const preview = await previewRes.json()
    assertNoPii(preview)
    expect(preview.canSplit).toBe(true)
    expect(preview.totalExpandedQuantity).toBe(9)
    expect(preview.previewRows).toHaveLength(2)
    expect(preview.previewRows[0].expandedQuantity).toBe(3)
    expect(preview.previewRows[0].skuHintValid).toBe(true)
    expect(preview.previewRows[1].expandedQuantity).toBe(6)
    expect(preview.previewRows[1].skuHintValid).toBe(true)

    // 4. Commit pre-mapping set split
    const commitRes = await splitCommitPost(new NextRequest('http://localhost/api/orders/manual-mapping/set-split', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderId: teapotOrder1.orderId,
        orderItemId: teapotOrder1.orderItemId,
        components: [
          { componentName: `${TEST_PREFIX} 티포트`, optionText: '화이트', unitQuantity: 1, skuHint: skuTeapot },
          { componentName: `${TEST_PREFIX} 티컵`, optionText: '화이트', unitQuantity: 2, skuHint: skuTeacup },
        ],
      }),
    }))
    expect(commitRes.status).toBe(201)
    const committed = await commitRes.json()
    assertNoPii(committed)
    expect(committed.children).toHaveLength(2)
    expect(committed.children[0].expandedQuantity).toBe(3)
    expect(committed.children[1].expandedQuantity).toBe(6)

    const [childTeapot, childTeacup] = committed.children

    // 5. Verify original order & order_item are completely preserved (NOT deleted/overwritten)
    const [origDb] = await client`
      SELECT o.id, o.is_copy, o.status, o.mapped_at, o.is_held, o.raw_data,
             oi.id AS item_id, oi.product_name, oi.option_text, oi.quantity, oi.marketplace_item_id
      FROM orders o
      INNER JOIN order_items oi ON oi.order_id = o.id
      WHERE o.id = ${teapotOrder1.orderId}::uuid
    `
    expect(origDb.is_copy).toBe(false)
    expect(origDb.status).toBe('new')
    expect(origDb.mapped_at).toBeNull()
    expect(origDb.is_held).toBe(true)
    expect(origDb.product_name).toBe(`${TEST_PREFIX} 티포트 세트`)
    expect(origDb.option_text).toBe('화이트 1+2 세트')
    expect(origDb.quantity).toBe(3)
    expect(origDb.marketplace_item_id).toBe(`${TEST_PREFIX}-SET-TP`)
    expect(origDb.raw_data?.preMappingSetSplit?.role).toBe('source-parent')

    // Re-uploading the same Excel file still skips the preserved original order (dedupe intact!)
    const reuploadRes = await importOrdersPost(makeUploadReq(wbBuffer))
    const reuploadJson = await reuploadRes.json()
    expect(reuploadJson.inserted).toBe(0)
    expect(reuploadJson.skipped).toBe(3)

    // 6. Verify duplicate split attempts are blocked with 409 (both on original parent AND on split child!)
    const resplitParentRes = await splitCommitPost(new NextRequest('http://localhost/api/orders/manual-mapping/set-split', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderId: teapotOrder1.orderId,
        components: [
          { componentName: `${TEST_PREFIX} 티포트`, unitQuantity: 1 },
          { componentName: `${TEST_PREFIX} 티컵`, unitQuantity: 2 },
        ],
      }),
    }))
    expect(resplitParentRes.status).toBe(409)

    const resplitChildRes = await splitCommitPost(new NextRequest('http://localhost/api/orders/manual-mapping/set-split', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderId: childTeapot.orderId,
        components: [
          { componentName: '하위A', unitQuantity: 1 },
          { componentName: '하위B', unitQuantity: 1 },
        ],
      }),
    }))
    expect(resplitChildRes.status).toBe(409)

    // Also verify parent cannot be manually mapped directly (409) or rematched/applied
    const mapParentRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderItemId: origDb.item_id,
        marketplaceId: 'coupang',
        marketplaceProductId: `${TEST_PREFIX}-SET-TP`,
        marketplaceOptionId: '화이트 1+2 세트',
        productNameSnapshot: `${TEST_PREFIX} 티포트 세트`,
        optionNameSnapshot: '화이트 1+2 세트',
        components: [{ sku: skuTeapot, quantity: 1 }],
      }),
    }))
    expect(mapParentRes.status).toBe(409)

    const applyParentRes = await applyMappingsPost(new NextRequest('http://localhost/api/orders/apply-mappings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderIds: [teapotOrder1.orderId] }),
    }))
    expect(applyParentRes.status).toBe(409)

    // 7. Verify batch unmapped list automatically shows split children & splitParents summary
    const afterSplitListRes = await unmappedGet(
      new NextRequest(`http://localhost/api/orders/manual-mapping/unmapped?orderIds=${batchOrderIds.join(',')}`),
    )
    expect(afterSplitListRes.status).toBe(200)
    const afterSplitList = await afterSplitListRes.json()
    assertNoPii(afterSplitList)
    expect(afterSplitList.summary.splitSourceOrders).toBe(1)
    expect(afterSplitList.summary.splitComponentItems).toBe(2)
    expect(afterSplitList.splitParents).toHaveLength(1)
    expect(afterSplitList.splitParents[0].quantity).toBe(3)

    const teapotChildItem = afterSplitList.items.find((i: { orderId: string }) => i.orderId === childTeapot.orderId)
    const teacupChildItem = afterSplitList.items.find((i: { orderId: string }) => i.orderId === childTeacup.orderId)
    expect(teapotChildItem.setWorkflowState).toBe('split_component')
    expect(teapotChildItem.quantity).toBe(3)
    expect(teacupChildItem.setWorkflowState).toBe('split_component')
    expect(teacupChildItem.quantity).toBe(6)

    // 8. Verify double-multiplication guard on split components (quantity > 1 blocked with 409!)
    const doubleMultCheckRes = await checkPost(new NextRequest('http://localhost/api/orders/manual-mapping/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderItemId: teacupChildItem.orderItemId,
        marketplaceId: teacupChildItem.marketplaceId,
        marketplaceProductId: teacupChildItem.derivedProductId,
        marketplaceOptionId: teacupChildItem.derivedOptionId,
        productNameSnapshot: teacupChildItem.productName,
        optionNameSnapshot: teacupChildItem.optionText,
        components: [{ sku: skuTeacup, quantity: 2 }],
      }),
    }))
    const doubleMultCheck = await doubleMultCheckRes.json()
    expect(doubleMultCheck.canSave).toBe(false)
    expect(doubleMultCheck.conflicts.some((c: { code: string }) => c.code === 'split_component_single_sku_only')).toBe(true)

    const doubleMultSaveRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderItemId: teacupChildItem.orderItemId,
        marketplaceId: teacupChildItem.marketplaceId,
        marketplaceProductId: teacupChildItem.derivedProductId,
        marketplaceOptionId: teacupChildItem.derivedOptionId,
        productNameSnapshot: teacupChildItem.productName,
        optionNameSnapshot: teacupChildItem.optionText,
        components: [{ sku: skuTeacup, quantity: 2 }],
      }),
    }))
    expect(doubleMultSaveRes.status).toBe(409)

    // 9. Map split component #1 (티포트 3개) and #2 (티컵 6개) with 1:1 SKU -> verify preflight check, conflict guard, and exact locked & expanded quantities
    const validTeapotCheckRes = await checkPost(new NextRequest('http://localhost/api/orders/manual-mapping/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderItemId: teapotChildItem.orderItemId,
        marketplaceId: teapotChildItem.marketplaceId,
        marketplaceProductId: teapotChildItem.derivedProductId,
        marketplaceOptionId: teapotChildItem.derivedOptionId,
        productNameSnapshot: teapotChildItem.productName,
        optionNameSnapshot: teapotChildItem.optionText,
        components: [{ sku: skuTeapot, quantity: 1 }],
      }),
    }))
    expect(validTeapotCheckRes.status).toBe(200)
    const validTeapotCheck = await validTeapotCheckRes.json()
    expect(validTeapotCheck.canSave).toBe(true)

    const mapTeapotRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderItemId: teapotChildItem.orderItemId,
        marketplaceId: teapotChildItem.marketplaceId,
        marketplaceProductId: teapotChildItem.derivedProductId,
        marketplaceOptionId: teapotChildItem.derivedOptionId,
        productNameSnapshot: teapotChildItem.productName,
        optionNameSnapshot: teapotChildItem.optionText,
        name: `${TEST_PREFIX} 티포트 단품`,
        components: [{ sku: skuTeapot, quantity: 1 }],
        rematch: true,
      }),
    }))
    expect(mapTeapotRes.status).toBe(201)
    const mappedTeapot = await mapTeapotRes.json()
    expect(mappedTeapot.rematch.matchedOrders).toBe(1)

    // Trying to overwrite the saved component rule with a different SKU MUST be blocked (409)
    const conflictTeapotRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderItemId: teapotChildItem.orderItemId,
        marketplaceId: teapotChildItem.marketplaceId,
        marketplaceProductId: teapotChildItem.derivedProductId,
        marketplaceOptionId: teapotChildItem.derivedOptionId,
        productNameSnapshot: teapotChildItem.productName,
        optionNameSnapshot: teapotChildItem.optionText,
        components: [{ sku: skuTeacup, quantity: 1 }],
      }),
    }))
    expect(conflictTeapotRes.status).toBe(409)
    const conflictTeapotJson = await conflictTeapotRes.json()
    expect(conflictTeapotJson.conflicts.some((c: { code: string }) => c.code === 'exact_source_exists')).toBe(true)

    const mapTeacupRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderItemId: teacupChildItem.orderItemId,
        marketplaceId: teacupChildItem.marketplaceId,
        marketplaceProductId: teacupChildItem.derivedProductId,
        marketplaceOptionId: teacupChildItem.derivedOptionId,
        productNameSnapshot: teacupChildItem.productName,
        optionNameSnapshot: teacupChildItem.optionText,
        name: `${TEST_PREFIX} 티컵 단품`,
        components: [{ sku: skuTeacup, quantity: 1 }],
        rematch: true,
      }),
    }))
    expect(mapTeacupRes.status).toBe(201)
    const mappedTeacup = await mapTeacupRes.json()
    expect(mappedTeacup.rematch.matchedOrders).toBe(1)

    // Verify locked DB values & expandOrderItemsWithMapping produce exact 3 and 6 (ZERO double multiplication)
    const childDbRows = await client`
      SELECT o.id, o.status, o.mapped_at, o.is_copy, o.marketplace_id, o.raw_data,
             oi.id AS item_id, oi.product_name, oi.option_text, oi.quantity, oi.marketplace_item_id,
             oi.sku, oi.sku_multiplier, oi.unit_price,
             oi.locked_sku, oi.locked_quantity, oi.locked_mapping_code_id, oi.locked_at
      FROM orders o
      INNER JOIN order_items oi ON oi.order_id = o.id
      WHERE o.id IN (${childTeapot.orderId}::uuid, ${childTeacup.orderId}::uuid)
      ORDER BY oi.quantity ASC
    `
    expect(childDbRows).toHaveLength(2)
    expect(childDbRows[0].status).toBe('new')
    expect(childDbRows[0].mapped_at).not.toBeNull()
    expect(childDbRows[0].quantity).toBe(3)
    expect(childDbRows[0].locked_sku).toBe(skuTeapot)
    expect(childDbRows[0].locked_quantity).toBe(3)

    expect(childDbRows[1].status).toBe('new')
    expect(childDbRows[1].mapped_at).not.toBeNull()
    expect(childDbRows[1].quantity).toBe(6)
    expect(childDbRows[1].locked_sku).toBe(skuTeacup)
    expect(childDbRows[1].locked_quantity).toBe(6)

    const expandedRows = await expandOrderItemsWithMapping(
      WORKSPACE_USER_ID,
      childDbRows.map((r) => ({ id: r.id, marketplaceId: r.marketplace_id, rawData: r.raw_data })),
      childDbRows.map((r) => ({
        id: r.item_id,
        orderId: r.id,
        marketplaceItemId: r.marketplace_item_id,
        sku: r.sku,
        productName: r.product_name,
        optionText: r.option_text,
        quantity: r.quantity,
        skuMultiplier: r.sku_multiplier,
        unitPrice: r.unit_price,
        lockedSku: r.locked_sku,
        lockedQuantity: r.locked_quantity,
        lockedMappingCodeId: r.locked_mapping_code_id,
        lockedAt: r.locked_at,
      })),
    )
    expect(expandedRows).toHaveLength(2)
    expect(expandedRows.map((r) => ({ sku: r.sku, quantity: r.quantity }))).toEqual([
      { sku: skuTeapot, quantity: 3 },
      { sku: skuTeacup, quantity: 6 },
    ])

    // 10. Calling existing POST /api/orders/split-sets on parent + mapped children MUST skip all (0 split, 0 copies)
    const legacySplitRes = await legacySplitSetsPost(new NextRequest('http://localhost/api/orders/split-sets', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderIds: [teapotOrder1.orderId, childTeapot.orderId, childTeacup.orderId],
      }),
    }))
    expect(legacySplitRes.status).toBe(200)
    const legacySplitJson = await legacySplitRes.json()
    expect(legacySplitJson.splitOrders).toBe(0)
    expect(legacySplitJson.createdCopies).toBe(0)
    expect(legacySplitJson.skipped).toBe(3)

    // 11. Second order of same set (`TEAPOT-02`, qty=2) sees previous split template AND reuses saved component rules!
    const secondPreviewRes = await splitPreviewPost(new NextRequest('http://localhost/api/orders/manual-mapping/set-split/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderId: teapotOrder2.orderId,
        orderItemId: teapotOrder2.orderItemId,
      }),
    }))
    expect(secondPreviewRes.status).toBe(200)
    const secondPreview = await secondPreviewRes.json()
    expect(secondPreview.existingSetTemplates.some((t: { source: string }) => t.source === 'previous-split')).toBe(true)

    const secondCommitRes = await splitCommitPost(new NextRequest('http://localhost/api/orders/manual-mapping/set-split', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderId: teapotOrder2.orderId,
        orderItemId: teapotOrder2.orderItemId,
        definitionSource: 'previous-split',
        components: [
          { componentName: `${TEST_PREFIX} 티포트`, optionText: '화이트', unitQuantity: 1, skuHint: skuTeapot },
          { componentName: `${TEST_PREFIX} 티컵`, optionText: '화이트', unitQuantity: 2, skuHint: skuTeacup },
        ],
      }),
    }))
    expect(secondCommitRes.status).toBe(201)
    const secondCommitted = await secondCommitRes.json()
    expect(secondCommitted.children[0].expandedQuantity).toBe(2)
    expect(secondCommitted.children[1].expandedQuantity).toBe(4)

    // Rematching the 2nd split children immediately succeeds via the reusable SETCOMP_ mapping rules!
    const rematchSecondRes = await rematchPost(new NextRequest('http://localhost/api/orders/manual-mapping/rematch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderIds: secondCommitted.children.map((c: { orderId: string }) => c.orderId),
        scope: 'batch',
      }),
    }))
    expect(rematchSecondRes.status).toBe(200)
    const rematchSecond = await rematchSecondRes.json()
    expect(rematchSecond.matchedOrders).toBe(2)

    // 12. Unconfirmed set hold: mark `UNCONFIRMED-01` as held -> blocks single-SKU mapping, rematch, and apply-mappings!
    const holdRes = await setHoldPost(new NextRequest('http://localhost/api/orders/manual-mapping/set-hold', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderId: unconfirmedOrder.orderId,
        action: 'hold',
        reason: '선물 세트 구성품 확인 대기',
      }),
    }))
    expect(holdRes.status).toBe(200)
    const held = await holdRes.json()
    assertNoPii(held)
    expect(held.status).toBe('held')

    // List reflects held_set state
    const heldListRes = await unmappedGet(
      new NextRequest(`http://localhost/api/orders/manual-mapping/unmapped?orderIds=${batchOrderIds.join(',')}`),
    )
    const heldList = await heldListRes.json()
    expect(heldList.summary.heldUnconfirmedSetOrders).toBe(1)
    const heldItem = heldList.items.find((i: { orderId: string }) => i.orderId === unconfirmedOrder.orderId)
    expect(heldItem.mappingState).toBe('held_set')
    expect(heldItem.setWorkflowState).toBe('unconfirmed_set_hold')

    // Attempting to map held order as single item MUST fail with 409!
    const mapHeldRes = await savePost(new NextRequest('http://localhost/api/orders/manual-mapping', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderItemId: unconfirmedOrder.orderItemId,
        marketplaceId: unconfirmedOrder.marketplaceId,
        marketplaceProductId: unconfirmedOrder.derivedProductId,
        marketplaceOptionId: unconfirmedOrder.derivedOptionId,
        productNameSnapshot: unconfirmedOrder.productName,
        optionNameSnapshot: unconfirmedOrder.optionText,
        components: [{ sku: skuTeapot, quantity: 1 }],
      }),
    }))
    expect(mapHeldRes.status).toBe(409)
    const mapHeldJson = await mapHeldRes.json()
    expect(mapHeldJson.conflicts.some((c: { code: string }) => c.code === 'unconfirmed_set_held')).toBe(true)

    // Attempting rematch or apply-mappings on held order MUST NOT map it
    const rematchHeldRes = await rematchPost(new NextRequest('http://localhost/api/orders/manual-mapping/rematch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderIds: [unconfirmedOrder.orderId], scope: 'batch' }),
    }))
    const rematchHeld = await rematchHeldRes.json()
    expect(rematchHeld.matchedOrders).toBe(0)
    expect(rematchHeld.failedOrders).toBe(1)

    const applyHeldRes = await applyMappingsPost(new NextRequest('http://localhost/api/orders/apply-mappings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderIds: [unconfirmedOrder.orderId] }),
    }))
    expect(applyHeldRes.status).toBe(409)

    // Once set composition is confirmed, splitting the held order transitions cleanly into active component orders!
    const splitHeldRes = await splitCommitPost(new NextRequest('http://localhost/api/orders/manual-mapping/set-split', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderId: unconfirmedOrder.orderId,
        orderItemId: unconfirmedOrder.orderItemId,
        components: [
          { componentName: `${TEST_PREFIX} 선물A`, unitQuantity: 1 },
          { componentName: `${TEST_PREFIX} 선물B`, unitQuantity: 3 },
        ],
      }),
    }))
    expect(splitHeldRes.status).toBe(201)
    const splitHeldJson = await splitHeldRes.json()
    expect(splitHeldJson.children[0].expandedQuantity).toBe(2) // 1 * 2
    expect(splitHeldJson.children[1].expandedQuantity).toBe(6) // 3 * 2

    // 13. Auth (401) and Edit permission (403) checks on new endpoints
    state.authUser = null
    expect((await splitPreviewPost(new NextRequest('http://localhost/api/orders/manual-mapping/set-split/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderId: teapotOrder1.orderId }),
    }))).status).toBe(401)
    expect((await splitCommitPost(new NextRequest('http://localhost/api/orders/manual-mapping/set-split', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderId: teapotOrder1.orderId, components: [{ componentName: 'A', unitQuantity: 2 }] }),
    }))).status).toBe(401)
    expect((await setHoldPost(new NextRequest('http://localhost/api/orders/manual-mapping/set-hold', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderId: teapotOrder1.orderId, action: 'hold' }),
    }))).status).toBe(401)

    state.authUser = { id: WORKSPACE_USER_ID }
    state.allowEdit = false
    expect((await splitCommitPost(new NextRequest('http://localhost/api/orders/manual-mapping/set-split', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderId: teapotOrder1.orderId, components: [{ componentName: 'A', unitQuantity: 2 }] }),
    }))).status).toBe(403)
    expect((await setHoldPost(new NextRequest('http://localhost/api/orders/manual-mapping/set-hold', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderId: teapotOrder1.orderId, action: 'hold' }),
    }))).status).toBe(403)

    // 14. Verify outbound_reflection_lines and shipments are completely untouched
    const [outAfter] = await client`SELECT count(*)::int AS cnt FROM outbound_reflection_lines`
    const [shipAfter] = await client`SELECT count(*)::int AS cnt FROM shipments`
    expect(outAfter.cnt).toBe(outboundBefore)
    expect(shipAfter.cnt).toBe(shipmentsBefore)
  })
})
