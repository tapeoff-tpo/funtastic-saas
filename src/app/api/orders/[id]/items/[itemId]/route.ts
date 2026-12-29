import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { and, eq } from 'drizzle-orm'
import { createClient } from '@/lib/auth/server'
import { assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { db } from '@/lib/db'
import { giftRules, orderItems, orders, shipmentItems } from '@/lib/db/schema'
import { logOrderChange } from '@/lib/orders/change-log'
import { canRemoveGiftInOrderStatus, extractGiftRuleId, isGiftOrderItem } from '@/lib/orders/gift-item'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

class GiftRemovalConflictError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; itemId: string }> },
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  try {
    await assertMenuEdit('/orders')
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '이 메뉴의 수정 권한이 없습니다.' },
      { status: 403 },
    )
  }

  const { id: orderId, itemId } = await params
  if (!orderId?.trim() || !itemId?.trim()) {
    return NextResponse.json({ error: '주문 ID와 품목 ID가 필요합니다.' }, { status: 400 })
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)

  const [order] = await db
    .select({
      id: orders.id,
      status: orders.status,
    })
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.userId, workspaceUserId)))
    .limit(1)

  if (!order) {
    return NextResponse.json({ error: '주문을 찾을 수 없습니다.' }, { status: 404 })
  }

  if (!canRemoveGiftInOrderStatus(order.status)) {
    return NextResponse.json(
      { error: '출고 전 상태(신규·확인·출고대기·출고준비)의 주문에서만 사은품을 삭제할 수 있습니다.' },
      { status: 409 },
    )
  }

  const [targetItem] = await db
    .select({
      id: orderItems.id,
      orderId: orderItems.orderId,
      marketplaceItemId: orderItems.marketplaceItemId,
      productName: orderItems.productName,
      optionText: orderItems.optionText,
      quantity: orderItems.quantity,
      sku: orderItems.sku,
      fulfillmentCode: orderItems.fulfillmentCode,
    })
    .from(orderItems)
    .where(and(eq(orderItems.id, itemId), eq(orderItems.orderId, orderId)))
    .limit(1)

  if (!targetItem) {
    return NextResponse.json({ error: '주문 품목을 찾을 수 없습니다.' }, { status: 404 })
  }

  if (!isGiftOrderItem(targetItem)) {
    return NextResponse.json(
      { error: '사은품 품목만 개별 삭제할 수 있습니다. 일반 주문 품목은 삭제할 수 없습니다.' },
      { status: 400 },
    )
  }

  const ruleId = extractGiftRuleId(targetItem.marketplaceItemId)
  let ruleName: string | null = null
  if (ruleId && UUID_PATTERN.test(ruleId)) {
    const [ruleRow] = await db
      .select({ name: giftRules.name })
      .from(giftRules)
      .where(and(eq(giftRules.userId, workspaceUserId), eq(giftRules.id, ruleId)))
      .limit(1)
      .catch(() => [])
    ruleName = ruleRow?.name ?? null
  }

  try {
    await db.transaction(async (tx) => {
      const [currentOrder] = await tx
        .select({ id: orders.id, status: orders.status })
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.userId, workspaceUserId)))
        .limit(1)
        .for('update')

      if (!currentOrder) {
        throw new GiftRemovalConflictError('주문을 찾을 수 없습니다.', 404)
      }
      if (!canRemoveGiftInOrderStatus(currentOrder.status)) {
        throw new GiftRemovalConflictError(
          '출고 전 상태(신규·확인·출고대기·출고준비)의 주문에서만 사은품을 삭제할 수 있습니다.',
          409,
        )
      }

      await tx.delete(shipmentItems).where(eq(shipmentItems.orderItemId, itemId))

      const deletedRows = await tx
        .delete(orderItems)
        .where(
          and(
            eq(orderItems.id, itemId),
            eq(orderItems.orderId, orderId),
            eq(orderItems.fulfillmentCode, 'gift'),
          ),
        )
        .returning({ id: orderItems.id })

      if (deletedRows.length === 0) {
        throw new GiftRemovalConflictError('삭제할 사은품 품목을 찾을 수 없습니다.', 404)
      }

      await tx
        .update(orders)
        .set({ updatedAt: new Date() })
        .where(eq(orders.id, orderId))

      const itemSummary = `${targetItem.productName}${targetItem.optionText ? ` (${targetItem.optionText})` : ''}${targetItem.sku ? ` [${targetItem.sku}]` : ''} × ${targetItem.quantity}`
      await logOrderChange(
        {
          orderId,
          userId: workspaceUserId,
          actorId: user.id,
          action: 'gift.removed',
          title: '사은품 삭제',
          description: ruleName
            ? `규칙 "${ruleName}" 사은품 삭제 — ${itemSummary}`
            : `사은품 삭제 — ${itemSummary}`,
          before: {
            itemId: targetItem.id,
            ruleId,
            ruleName,
            sku: targetItem.sku,
            productName: targetItem.productName,
            optionText: targetItem.optionText,
            quantity: targetItem.quantity,
            fulfillmentCode: targetItem.fulfillmentCode,
          },
          after: null,
          metadata: {
            ruleId,
            ruleName,
            marketplaceItemId: targetItem.marketplaceItemId,
          },
        },
        tx,
      )
    })
  } catch (error) {
    if (error instanceof GiftRemovalConflictError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    console.error('gift item delete failed:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '사은품 삭제에 실패했습니다.' },
      { status: 500 },
    )
  }

  revalidateTag('orders', 'max')
  revalidatePath('/orders')
  revalidatePath(`/orders/${orderId}`)

  return NextResponse.json({
    deleted: true,
    orderId,
    itemId,
  })
}
