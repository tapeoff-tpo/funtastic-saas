/**
 * GET /api/orders/[id] — full order detail for the dialog.
 * Scoped by authenticated user.
 */

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { getOrderById } from '@/lib/orders/queries'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { db } from '@/lib/db'
import { inventory, orderItems, orders, products } from '@/lib/db/schema'
import { logOrderChange } from '@/lib/orders/change-log'
import { isPreMappingSetSourceParent } from '@/lib/orders/pre-mapping-set-split-meta'
import { and, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm'

const EDITABLE_CONFIRMED_ITEM_STATUSES = new Set(['new', 'confirmed', 'preparing', 'ready'])

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const order = await getOrderById(id, await getWorkspaceUserId(user.id))
  if (!order) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  return NextResponse.json({ order })
}

type ItemUpdate = {
  id?: unknown
  productName?: unknown
  optionName?: unknown
  quantity?: unknown
  sku?: unknown
  searchQuery?: unknown
}

type NormalizedItemUpdate = {
  id: string
  productName: string
  optionName: string | null
  sku: string | null
  quantity: number
  searchQuery: string
}

async function resolveProductForConfirmedItem(userId: string, query: string) {
  const q = query.trim()
  if (!q) return null

  const pattern = `%${q}%`
  const rows = await db
    .select({
      sku: products.internalSku,
      productName: products.name,
    })
    .from(products)
    .where(and(
      eq(products.userId, userId),
      ne(products.status, 'deleted'),
      or(
        eq(products.internalSku, q),
        ilike(products.internalSku, pattern),
        ilike(products.name, pattern),
      ),
    ))
    .orderBy(sql`CASE WHEN lower(${products.internalSku}) = lower(${q}) THEN 0 ELSE 1 END`, products.internalSku)
    .limit(2)

  const exact = rows.find((row) => row.sku.toLowerCase() === q.toLowerCase())
  const product = exact ?? (rows.length === 1 ? rows[0] : null)
  if (!product) return null

  const [inventoryRow] = await db
    .select({
      optionName: sql<string | null>`MAX(${inventory.optionName})`,
    })
    .from(inventory)
    .where(and(eq(inventory.userId, userId), eq(inventory.sku, product.sku)))

  return {
    ...product,
    optionName: inventoryRow?.optionName ?? null,
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const workspaceUserId = await getWorkspaceUserId(user.id)

  let body: { items?: ItemUpdate[] }
  try {
    body = await req.json() as { items?: ItemUpdate[] }
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const updates = Array.isArray(body.items) ? body.items : []
  if (updates.length === 0) {
    return NextResponse.json({ error: 'items must be a non-empty array' }, { status: 400 })
  }

  const normalized = updates.map((item) => {
    const itemId = typeof item.id === 'string' ? item.id.trim() : ''
    const productName = typeof item.productName === 'string' ? item.productName.trim() : ''
    const optionName = typeof item.optionName === 'string' ? item.optionName.trim() : ''
    const sku = typeof item.sku === 'string' ? item.sku.trim() : ''
    const searchQuery = typeof item.searchQuery === 'string' ? item.searchQuery.trim() : ''
    const quantity = Number(item.quantity)
    return {
      id: itemId,
      productName,
      optionName: optionName || null,
      sku: sku || null,
      quantity,
      searchQuery,
    }
  })

  const invalid = normalized.find((item) => (
    !item.id ||
    !item.productName ||
    !Number.isInteger(item.quantity) ||
    item.quantity < 1
  ))
  if (invalid) {
    return NextResponse.json(
      { error: '확정상품명과 1 이상의 정수 수량을 입력해주세요.' },
      { status: 400 },
    )
  }

  const [order] = await db
    .select({ id: orders.id, status: orders.status })
    .from(orders)
    .where(and(eq(orders.id, id), eq(orders.userId, workspaceUserId)))
    .limit(1)

  if (!order) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!EDITABLE_CONFIRMED_ITEM_STATUSES.has(order.status)) {
    return NextResponse.json(
      { error: '출고완료 이후 주문은 확정상품 정보를 수정할 수 없습니다.' },
      { status: 409 },
    )
  }

  const resolved: NormalizedItemUpdate[] = []
  for (const item of normalized) {
    const lookupQuery = item.searchQuery || item.sku || ''
    const product = lookupQuery ? await resolveProductForConfirmedItem(workspaceUserId, lookupQuery) : null
    if (item.searchQuery && !product) {
      return NextResponse.json(
        { error: '상품 검색 결과가 여러 개이거나 없습니다. 검색 결과에서 정확한 상품을 선택해주세요.' },
        { status: 400 },
      )
    }
    resolved.push(product
      ? {
          ...item,
          sku: product.sku,
          productName: product.productName,
          optionName: product.optionName,
        }
      : item)
  }

  const itemIds = resolved.map((item) => item.id)
  const existingItems = await db
    .select({
      id: orderItems.id,
      productName: orderItems.productName,
      optionText: orderItems.optionText,
      quantity: orderItems.quantity,
      sku: orderItems.sku,
      lockedProductName: orderItems.lockedProductName,
      lockedOptionName: orderItems.lockedOptionName,
      lockedQuantity: orderItems.lockedQuantity,
      lockedSku: orderItems.lockedSku,
    })
    .from(orderItems)
    .where(and(eq(orderItems.orderId, id), inArray(orderItems.id, itemIds)))

  if (existingItems.length !== resolved.length) {
    return NextResponse.json({ error: '주문에 포함되지 않은 상품이 있습니다.' }, { status: 400 })
  }

  const existingById = new Map(existingItems.map((item) => [item.id, item]))
  const before = resolved.map((item) => {
    const existing = existingById.get(item.id)!
    return {
      id: existing.id,
      productName: existing.lockedProductName ?? existing.productName,
      optionName: existing.lockedOptionName ?? existing.optionText,
      quantity: existing.lockedQuantity ?? existing.quantity,
      sku: existing.lockedSku ?? existing.sku,
    }
  })
  const after = resolved.map((item) => ({
    id: item.id,
    productName: item.productName,
    optionName: item.optionName,
    sku: item.sku,
    quantity: item.quantity,
  }))

  try {
    await db.transaction(async (tx) => {
      const [current] = await tx.select({ status: orders.status, rawData: orders.rawData }).from(orders)
        .where(and(eq(orders.id, id), eq(orders.userId, workspaceUserId))).for('update')
      if (!current || !EDITABLE_CONFIRMED_ITEM_STATUSES.has(current.status) || isPreMappingSetSourceParent(current.rawData)) {
        throw new Error('주문 상태가 변경되었거나 세트 분리 원본입니다.')
      }
      for (const item of resolved) {
        await tx
          .update(orderItems)
          .set({
            lockedProductName: item.productName,
            lockedOptionName: item.optionName,
            lockedQuantity: item.quantity,
            lockedSku: item.sku,
            lockedMappingCodeId: null,
            lockedMappingCode: null,
            lockedComponents: item.sku ? { version: 1, components: [{ sku: item.sku, quantity: item.quantity, productName: item.productName, optionName: item.optionName }] } : null,
            lockedAt: new Date(),
            lockedByUserId: user.id,
          })
          .where(and(eq(orderItems.id, item.id), eq(orderItems.orderId, id)))
      }

      await tx
        .update(orders)
        .set({ updatedAt: new Date() })
        .where(eq(orders.id, id))

      await logOrderChange({
        orderId: id,
        userId: workspaceUserId,
        actorId: user.id,
        action: 'items.confirmed_updated',
        title: '확정상품 수정',
        description: '주문 상세창에서 확정상품, 확정옵션, 수량을 수정했습니다.',
        before: { items: before },
        after: { items: after },
      }, tx)
    })
  } catch (error) {
    console.error('confirmed item update failed:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '확정상품 수정에 실패했습니다.' },
      { status: 500 },
    )
  }

  const refreshed = await getOrderById(id, workspaceUserId)
  return NextResponse.json({ order: refreshed })
}
