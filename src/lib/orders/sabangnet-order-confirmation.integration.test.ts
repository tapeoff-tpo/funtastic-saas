// @vitest-environment node
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { NextRequest } from 'next/server'
import { and, eq, inArray, sql as drizzleSql } from 'drizzle-orm'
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

function findDownloadsWorkbook(): string | null {
  const downloadsDir = '/Users/tapeoff/Downloads'
  if (!fs.existsSync(downloadsDir)) return null
  const target = '주문서확정관리_다운로드 (2).xlsx'.normalize('NFC')
  const match = fs.readdirSync(downloadsDir).find((name) => name.normalize('NFC') === target)
  return match ? path.join(downloadsDir, match) : null
}

const workbookPath = findDownloadsWorkbook()
const enabled = isSafeLocalPostgresUrl(dbUrl) && Boolean(workbookPath)
const run = enabled ? describe : describe.skip

const WORKSPACE_USER_ID = 'aad08ee7-a0dc-422f-8bb6-da243fe59b1b'

const state = vi.hoisted(() => ({
  db: null as unknown,
  authUser: { id: 'aad08ee7-a0dc-422f-8bb6-da243fe59b1b' } as { id: string } | null,
}))

vi.mock('@/lib/db', () => ({ get db() { return state.db } }))
vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.authUser }, error: null }) } }),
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
import { POST as applyMappingsPost } from '@/app/api/orders/apply-mappings/route'
import { POST as splitSetsPost } from '@/app/api/orders/split-sets/route'
import { buildOrderWhereClause } from './queries'

function makeUploadRequest(buffer: Buffer, options: { dryRun?: boolean; marketplaceId?: string } = {}) {
  const formData = new FormData()
  const file = new File([new Uint8Array(buffer)], '주문서확정관리_다운로드 (2).xlsx', {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
  formData.append('file', file)
  formData.append('marketplaceId', options.marketplaceId ?? 'auto')
  if (options.dryRun) formData.append('dryRun', 'true')

  return new NextRequest('http://localhost/api/orders/import', {
    method: 'POST',
    body: formData,
  })
}

run('Aiven PG18 isolated E2E: Sabangnet order confirmation Excel upload & mapping', () => {
  const client = postgres(dbUrl!, { max: 5 })
  let workbookBuffer: Buffer
  let outboundLinesBefore = 0

  async function cleanupInsertedConfirmationOrders() {
    await client`
      DELETE FROM shipment_groups
      WHERE user_id = ${WORKSPACE_USER_ID}
        AND fulfillment_code = 'set-split'
        AND id IN (
          SELECT sgo.shipment_group_id
          FROM shipment_group_orders sgo
          JOIN orders o ON o.id = sgo.order_id
          WHERE o.raw_data->>'source' = 'sabangnet-order-confirmation'
        )
    `
    await client`
      DELETE FROM order_change_logs
      WHERE order_id IN (
        SELECT id FROM orders WHERE raw_data->>'source' = 'sabangnet-order-confirmation'
      )
    `
    await client`
      UPDATE order_items
      SET locked_at = NULL, locked_sku = NULL, locked_mapping_code_id = NULL,
          locked_mapping_code = NULL, locked_product_name = NULL, locked_option_name = NULL,
          locked_quantity = NULL, locked_by_user_id = NULL
      WHERE order_id IN (
        SELECT id FROM orders WHERE raw_data->>'source' = 'sabangnet-order-confirmation'
      )
    `
    await client`
      DELETE FROM order_items
      WHERE order_id IN (
        SELECT id FROM orders WHERE raw_data->>'source' = 'sabangnet-order-confirmation'
      )
    `
    await client`
      DELETE FROM orders
      WHERE raw_data->>'source' = 'sabangnet-order-confirmation'
    `
  }

  beforeAll(async () => {
    state.db = drizzle(client, { schema })
    workbookBuffer = fs.readFileSync(workbookPath!)
    await cleanupInsertedConfirmationOrders()
    const [row] = await client`SELECT count(*)::int AS cnt FROM outbound_reflection_lines`
    outboundLinesBefore = row?.cnt ?? 0
  })

  afterAll(async () => {
    await cleanupInsertedConfirmationOrders()
    await client.end()
  })

  it('previews non-destructively, imports 235 orders/259 items safely, deduplicates re-upload, maps 173 items, and preserves set quantities', async () => {
    // 1. Dry-run preview (zero DB writes)
    const previewRes = await importOrdersPost(makeUploadRequest(workbookBuffer, { dryRun: true }))
    const preview = await previewRes.json()
    expect(previewRes.status, JSON.stringify(preview)).toBe(200)

    expect(preview.dryRun).toBe(true)
    expect(preview.detectedFormat).toBe('sabangnet-order-confirmation')
    expect(preview.errors).toEqual([])
    expect(preview.totalOrders).toBe(235)
    expect(preview.totalItems).toBe(259)
    expect(preview.wouldInsertOrders).toBe(235)
    expect(preview.wouldInsertItems).toBe(259)
    expect(preview.skippedOrders).toBe(0)
    expect(preview.mappingSummary).toEqual({
      mappedItems: 173,
      unmappedItems: 86,
      conflictItems: 0,
      mappedOrders: 158,
      partialMappedOrders: 5,
      unmappedOrders: 72,
      conflictOrders: 0,
      setItems: 8,
    })

    const [ordersAfterPreview] = await client`SELECT count(*)::int AS cnt FROM orders WHERE raw_data->>'source' = 'sabangnet-order-confirmation'`
    expect(ordersAfterPreview.cnt).toBe(0)

    // 2. Actual upload (non-destructive status='new', connectionId=null)
    const importRes = await importOrdersPost(makeUploadRequest(workbookBuffer))
    expect(importRes.status).toBe(200)
    const imported = await importRes.json()

    expect(imported.dryRun).toBe(false)
    expect(imported.detectedFormat).toBe('sabangnet-order-confirmation')
    expect(imported.inserted).toBe(235)
    expect(imported.insertedItems).toBe(259)
    expect(imported.skipped).toBe(0)
    expect(imported.errors).toEqual([])

    const [orderStats] = await client`
      SELECT
        count(*)::int AS total_rows,
        count(*) FILTER (WHERE is_copy = false)::int AS original_orders,
        count(*) FILTER (WHERE is_copy = true)::int AS split_copy_orders,
        count(*) FILTER (WHERE status = 'new')::int AS new_status_rows,
        count(*) FILTER (WHERE connection_id IS NULL)::int AS no_connection_rows,
        count(*) FILTER (WHERE mapped_at IS NULL)::int AS unmapped_rows
      FROM orders
      WHERE raw_data->>'source' = 'sabangnet-order-confirmation'
    `
    expect(orderStats).toEqual({
      total_rows: 259,
      original_orders: 235,
      split_copy_orders: 24,
      new_status_rows: 259,
      no_connection_rows: 259,
      unmapped_rows: 259,
    })

    // Verify large quantity & option preservation on order_items
    const [qtyCheck] = await client`
      SELECT MAX(oi.quantity)::int AS max_qty, SUM(oi.quantity)::int AS sum_qty
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      WHERE o.raw_data->>'source' = 'sabangnet-order-confirmation'
    `
    expect(qtyCheck.max_qty).toBe(200)
    expect(qtyCheck.sum_qty).toBeGreaterThan(259)

    // 3. Re-upload same file -> 100% deduplicated
    const dupRes = await importOrdersPost(makeUploadRequest(workbookBuffer))
    expect(dupRes.status).toBe(200)
    const dupJson = await dupRes.json()
    expect(dupJson.inserted).toBe(0)
    expect(dupJson.insertedItems).toBe(0)
    expect(dupJson.skipped).toBe(235)
    expect(dupJson.skippedItems).toBe(259)

    // 4. Apply mappings (scope: all-unmapped) -> 173 mapped, 86 unmapped, all stay status='new'
    const mapReq = new NextRequest('http://localhost/api/orders/apply-mappings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope: 'all-unmapped' }),
    })
    const mapRes = await applyMappingsPost(mapReq)
    expect(mapRes.status).toBe(200)
    const mapJson = await mapRes.json()
    expect(mapJson.applied).toBe(173)
    expect(mapJson.failed).toBe(86)

    const [postMapStats] = await client`
      SELECT
        count(*) FILTER (WHERE status = 'new')::int AS still_new,
        count(*) FILTER (WHERE mapped_at IS NOT NULL)::int AS mapped_rows,
        count(*) FILTER (WHERE mapped_at IS NULL)::int AS unmapped_rows
      FROM orders
      WHERE raw_data->>'source' = 'sabangnet-order-confirmation'
    `
    expect(postMapStats).toEqual({
      still_new: 259,
      mapped_rows: 173,
      unmapped_rows: 86,
    })

    // Verify set locked_quantity preservation (OR77831303: 42 * 10 = 420; 2026121714223635102A: 2 * 2 = 4)
    const setLockedRows = await client`
      SELECT o.id, o.marketplace_id, o.marketplace_order_id, oi.quantity, oi.locked_quantity, oi.locked_mapping_code_id
      FROM orders o
      JOIN order_items oi ON oi.order_id = o.id
      WHERE o.raw_data->>'source' = 'sabangnet-order-confirmation'
        AND oi.locked_sku IS NULL
        AND oi.locked_mapping_code_id IS NOT NULL
      ORDER BY o.marketplace_order_id
    `
    expect(setLockedRows).toHaveLength(8)
    const cardSet = setLockedRows.find((r) => r.marketplace_order_id === 'OR77831303')
    expect(cardSet?.quantity).toBe(42)
    expect(cardSet?.locked_quantity).toBe(420)
    const lightSet = setLockedRows.find((r) => r.marketplace_order_id === '2026121714223635102A')
    expect(lightSet?.quantity).toBe(2)
    expect(lightSet?.locked_quantity).toBe(4)

    // 5. Verify mapped orders stay visible in default workflow (NOT hidden into legacy archive)
    const d = drizzle(client, { schema })
    const defaultConditions = buildOrderWhereClause({ userId: WORKSPACE_USER_ID })
    const [visibleMapped] = await d
      .select({ cnt: drizzleSql<number>`count(*)::int` })
      .from(schema.orders)
      .where(and(
        ...defaultConditions,
        drizzleSql`${schema.orders.rawData}->>'source' = 'sabangnet-order-confirmation'`,
        drizzleSql`${schema.orders.mappedAt} IS NOT NULL`,
      ))
    expect(visibleMapped.cnt).toBe(173)

    // 6. Verify split-sets expands the 8 set orders with preserved component quantities
    // First unlock the 8 set items' locked_at? Wait: test actual split-sets route behavior on locked set orders!
    const splitReq = new NextRequest('http://localhost/api/orders/split-sets', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderIds: setLockedRows.map((r) => r.id) }),
    })
    const splitRes = await splitSetsPost(splitReq)
    expect(splitRes.status).toBe(200)
    const splitJson = await splitRes.json()
    // Note: if prevent_locked_order_item_changes trigger blocks delete on locked order_items, we want to detect that right here!
    expect(splitJson.splitOrders).toBe(8)

    const splitCardRows = await client`
      SELECT oi.sku, oi.quantity
      FROM orders o
      JOIN order_items oi ON oi.order_id = o.id
      WHERE o.marketplace_order_id = 'OR77831303'
        AND o.raw_data->>'source' = 'sabangnet-order-confirmation'
    `
    expect(splitCardRows).toHaveLength(10)
    expect(splitCardRows.every((row) => row.quantity === 42)).toBe(true)

    // 7. Verify outbound_reflection_lines completely untouched
    const [outboundAfter] = await client`SELECT count(*)::int AS cnt FROM outbound_reflection_lines`
    expect(outboundAfter.cnt).toBe(outboundLinesBefore)
  })
})
