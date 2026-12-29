import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { and, eq, inArray, or, sql } from 'drizzle-orm'
import { createClient } from '@/lib/auth/server'
import { assertMenuEdit } from '@/lib/auth/menu-access'
import { db } from '@/lib/db'
import { giftRules, inventory, orderItems, orders } from '@/lib/db/schema'
import { expandOrderItemsWithMapping } from '@/lib/orders/mapping-expand'
import { ensureGiftRulesTable, type GiftRuleCondition } from '@/lib/orders/gift-rules'
import { logOrderChanges } from '@/lib/orders/change-log'
import type { AppliedGiftItem } from '@/lib/orders/gift-item'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'

interface ApplyGiftsBody {
  orderIds?: string[]
}

type GiftRuleRow = typeof giftRules.$inferSelect

interface PendingGiftCandidate {
  key: string
  marker: string
  order: {
    id: string
    internalNo: string
    marketplaceId: string
    marketplaceOrderId: string
  }
  rule: {
    id: string
    name: string
    giftSku: string
    giftQuantity: number
  }
  giftProductName: string
  giftOptionName: string | null
  insertValue: typeof orderItems.$inferInsert
}

function getRuleConditions(rule: GiftRuleRow): GiftRuleCondition[] {
  if (Array.isArray(rule.conditions) && rule.conditions.length > 0) {
    return rule.conditions
      .map((condition) => ({
        type: condition.type,
        value: String(condition.value ?? '').trim(),
      }))
      .filter((condition): condition is GiftRuleCondition => (
        (condition.type === 'amount' || condition.type === 'sku' || condition.type === 'marketplaceProductCode') &&
        condition.value.length > 0
      ))
  }

  if (rule.conditionType === 'amount' && rule.minAmount) return [{ type: 'amount', value: String(rule.minAmount) }]
  if (rule.conditionType === 'sku' && rule.triggerSku) return [{ type: 'sku', value: rule.triggerSku }]
  return []
}

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  try {
    await assertMenuEdit('/orders')
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '이 메뉴의 수정 권한이 없습니다.' },
      { status: 403 },
    )
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)

  let body: ApplyGiftsBody
  try {
    body = await req.json() as ApplyGiftsBody
  } catch {
    return NextResponse.json({ error: 'invalid JSON' }, { status: 400 })
  }

  const orderIds = Array.isArray(body.orderIds)
    ? Array.from(new Set(body.orderIds.filter((id): id is string => typeof id === 'string' && id.length > 0)))
    : []
  if (orderIds.length === 0) {
    return NextResponse.json({ error: 'orderIds must be a non-empty array' }, { status: 400 })
  }

  await ensureGiftRulesTable()

  const [targetOrders, rules] = await Promise.all([
    db
      .select()
      .from(orders)
      .where(and(eq(orders.userId, workspaceUserId), eq(orders.status, 'new'), inArray(orders.id, orderIds))),
    db
      .select()
      .from(giftRules)
      .where(and(eq(giftRules.userId, workspaceUserId), eq(giftRules.isActive, true))),
  ])

  if (targetOrders.length === 0) {
    return NextResponse.json({ applied: 0, skipped: orderIds.length, appliedItems: [] as AppliedGiftItem[] })
  }
  if (rules.length === 0) {
    return NextResponse.json({
      applied: 0,
      skipped: targetOrders.length,
      appliedItems: [] as AppliedGiftItem[],
      message: '사은품 규칙이 없습니다.',
    })
  }

  const targetOrderIds = targetOrders.map((order) => order.id)
  const sourceItems = await db.select().from(orderItems).where(inArray(orderItems.orderId, targetOrderIds))
  const merchandiseAmountByOrder = new Map<string, number>()
  const marketplaceCodesByOrder = new Map<string, Set<string>>()
  for (const item of sourceItems) {
    if (item.fulfillmentCode === 'gift') continue
    const current = merchandiseAmountByOrder.get(item.orderId) ?? 0
    merchandiseAmountByOrder.set(item.orderId, current + (Number(item.unitPrice) || 0) * item.quantity)
    if (item.marketplaceItemId) {
      const set = marketplaceCodesByOrder.get(item.orderId) ?? new Set<string>()
      set.add(item.marketplaceItemId)
      set.add(item.marketplaceItemId.split('-')[0])
      marketplaceCodesByOrder.set(item.orderId, set)
    }
  }

  const expandedRows = await expandOrderItemsWithMapping(
    workspaceUserId,
    targetOrders.map((order) => ({ id: order.id, marketplaceId: order.marketplaceId, rawData: order.rawData })),
    sourceItems,
  )

  const skusByOrder = new Map<string, Set<string>>()
  for (const row of expandedRows) {
    if (!row.sku) continue
    const set = skusByOrder.get(row.orderId) ?? new Set<string>()
    set.add(row.sku)
    set.add(row.sku.split('-')[0])
    skusByOrder.set(row.orderId, set)
  }

  const giftSkus = Array.from(new Set(rules.map((rule) => rule.giftSku)))
  const giftInventoryRows = giftSkus.length > 0
    ? await db
        .select({
          sku: inventory.sku,
          productName: sql<string | null>`MAX(${inventory.productName})`,
          optionName: sql<string | null>`MAX(${inventory.optionName})`,
        })
        .from(inventory)
        .where(and(eq(inventory.userId, workspaceUserId), inArray(inventory.sku, giftSkus)))
        .groupBy(inventory.sku)
    : []
  const giftInventory = new Map(giftInventoryRows.map((row) => [row.sku, row]))

  const existingGiftRows = await db
    .select({
      orderId: orderItems.orderId,
      marketplaceItemId: orderItems.marketplaceItemId,
    })
    .from(orderItems)
    .where(
      and(
        inArray(orderItems.orderId, targetOrderIds),
        or(...rules.map((rule) => eq(orderItems.marketplaceItemId, `gift:${rule.id}`)))!,
      ),
    )
  const existingGiftKeys = new Set(existingGiftRows.map((row) => `${row.orderId}:${row.marketplaceItemId}`))

  const candidates: PendingGiftCandidate[] = []
  for (const order of targetOrders) {
    const orderSkuSet = skusByOrder.get(order.id) ?? new Set<string>()
    const marketplaceCodeSet = marketplaceCodesByOrder.get(order.id) ?? new Set<string>()
    for (const rule of rules) {
      if (rule.marketplaceId && rule.marketplaceId !== order.marketplaceId) continue
      const merchandiseAmount = merchandiseAmountByOrder.get(order.id) ?? Math.max(0, Number(order.totalAmount) - Number(order.shippingFee ?? 0))
      const conditions = getRuleConditions(rule)
      const matches = conditions.length > 0 && conditions.every((condition) => {
        if (condition.type === 'amount') return merchandiseAmount >= Number(condition.value)
        if (condition.type === 'sku') return orderSkuSet.has(condition.value)
        if (condition.type === 'marketplaceProductCode') return marketplaceCodeSet.has(condition.value)
        return false
      })
      if (!matches) continue

      const marker = `gift:${rule.id}`
      const key = `${order.id}:${marker}`
      if (existingGiftKeys.has(key)) continue
      existingGiftKeys.add(key)

      const gift = giftInventory.get(rule.giftSku)
      const giftProductName = gift?.productName ?? rule.giftSku
      const giftOptionName = gift?.optionName ?? null
      candidates.push({
        key,
        marker,
        order: {
          id: order.id,
          internalNo: order.internalNo,
          marketplaceId: order.marketplaceId,
          marketplaceOrderId: order.marketplaceOrderId,
        },
        rule: {
          id: rule.id,
          name: rule.name,
          giftSku: rule.giftSku,
          giftQuantity: rule.giftQuantity,
        },
        giftProductName,
        giftOptionName,
        insertValue: {
          orderId: order.id,
          marketplaceItemId: marker,
          productName: giftProductName,
          optionText: giftOptionName,
          quantity: rule.giftQuantity,
          unitPrice: '0',
          sku: rule.giftSku,
          skuMultiplier: 1,
          fulfillmentCode: 'gift',
        },
      })
    }
  }

  if (candidates.length === 0) {
    return NextResponse.json({
      applied: 0,
      skipped: targetOrders.length,
      appliedItems: [] as AppliedGiftItem[],
    })
  }

  const candidateOrderIds = Array.from(new Set(candidates.map((c) => c.order.id)))
  const candidateMarkers = Array.from(new Set(candidates.map((c) => c.marker)))

  const appliedItems = await db.transaction(async (tx) => {
    // Serialize applications for the same orders and recheck their state after locking.
    const lockedOrders = await tx.select({ id: orders.id, status: orders.status })
      .from(orders)
      .where(and(eq(orders.userId, workspaceUserId), inArray(orders.id, candidateOrderIds)))
      .orderBy(orders.id)
      .for('update')
    const eligibleIds = new Set(lockedOrders.filter((order) => order.status === 'new').map((order) => order.id))
    const txExistingRows = await tx
      .select({
        orderId: orderItems.orderId,
        marketplaceItemId: orderItems.marketplaceItemId,
      })
      .from(orderItems)
      .where(
        and(
          inArray(orderItems.orderId, candidateOrderIds),
          inArray(orderItems.marketplaceItemId, candidateMarkers),
        ),
      )
    const txExistingKeys = new Set(txExistingRows.map((row) => `${row.orderId}:${row.marketplaceItemId}`))
    const toInsert = candidates.filter((candidate) => eligibleIds.has(candidate.order.id) && !txExistingKeys.has(candidate.key))
    if (toInsert.length === 0) return [] as AppliedGiftItem[]

    const insertedRows = await tx
      .insert(orderItems)
      .values(toInsert.map((candidate) => candidate.insertValue))
      .returning({
        id: orderItems.id,
        orderId: orderItems.orderId,
        marketplaceItemId: orderItems.marketplaceItemId,
      })

    const insertedByKey = new Map(
      insertedRows.map((row) => [`${row.orderId}:${row.marketplaceItemId ?? ''}`, row.id]),
    )

    const items: AppliedGiftItem[] = toInsert.map((candidate, idx) => ({
      orderId: candidate.order.id,
      internalNo: candidate.order.internalNo,
      marketplaceId: candidate.order.marketplaceId,
      marketplaceOrderId: candidate.order.marketplaceOrderId,
      itemId: insertedByKey.get(candidate.key) ?? insertedRows[idx]!.id,
      ruleId: candidate.rule.id,
      ruleName: candidate.rule.name,
      giftSku: candidate.rule.giftSku,
      giftProductName: candidate.giftProductName,
      giftOptionName: candidate.giftOptionName,
      giftQuantity: candidate.rule.giftQuantity,
    }))

    const affectedOrderIds = Array.from(new Set(items.map((item) => item.orderId)))
    await tx
      .update(orders)
      .set({ updatedAt: new Date() })
      .where(and(eq(orders.userId, workspaceUserId), inArray(orders.id, affectedOrderIds)))

    await logOrderChanges(
      items.map((applied) => ({
        orderId: applied.orderId,
        userId: workspaceUserId,
        actorId: user.id,
        action: 'gift.applied',
        title: '사은품 적용',
        description: `규칙 "${applied.ruleName}" 적용 — ${applied.giftProductName}${applied.giftOptionName ? ` (${applied.giftOptionName})` : ''} [${applied.giftSku}] × ${applied.giftQuantity}`,
        before: null,
        after: {
          itemId: applied.itemId,
          ruleId: applied.ruleId,
          ruleName: applied.ruleName,
          giftSku: applied.giftSku,
          giftProductName: applied.giftProductName,
          giftOptionName: applied.giftOptionName,
          giftQuantity: applied.giftQuantity,
        },
        metadata: {
          ruleId: applied.ruleId,
          ruleName: applied.ruleName,
          marketplaceItemId: `gift:${applied.ruleId}`,
        },
      })),
      tx,
    )

    return items
  })

  revalidateTag('orders', 'max')
  revalidatePath('/orders')

  const affectedOrderCount = new Set(appliedItems.map((item) => item.orderId)).size
  return NextResponse.json({
    applied: appliedItems.length,
    skipped: targetOrders.length - affectedOrderCount,
    appliedItems,
  })
}
