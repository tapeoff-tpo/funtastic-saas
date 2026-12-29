import { and, eq, inArray } from 'drizzle-orm'
import { db } from '@/lib/db'
import { companySettings, giftRules, orderItems, orders } from '@/lib/db/schema'
import { hasAnySetSplit } from '@/lib/orders/pre-mapping-set-split-meta'
import { primaryPhone } from '@/lib/orders/phone-normalize'
import { formatShippingAddress } from '@/lib/orders/shipping-address'
import { expandCjLockedItems } from './cj-review-locked'
import { previewGiftRules } from './cj-review-gifts'
import type { CjReviewSnapshot } from './cj-review-pipeline'

/** Read a consistent, workspace-scoped snapshot; never mutate operational data. */
export async function readCjReviewSnapshot(workspaceUserId: string, requestedIds: readonly string[]): Promise<CjReviewSnapshot> {
  const ids = [...new Set(requestedIds)]
  if (!ids.length || ids.length > 500) throw new Error('주문을 1건 이상 500건 이하로 선택하세요.')
  return db.transaction(async (tx) => {
    const selected = await tx.select().from(orders).where(and(eq(orders.userId, workspaceUserId), inArray(orders.id, ids)))
    if (selected.length !== ids.length) throw new Error('선택한 주문을 찾을 수 없습니다.')
    if (selected.some((order) => order.status !== 'new' || order.isHeld || hasAnySetSplit(order.rawData))) {
      throw new Error('보류 또는 세트 분리 주문은 아직 검토 파일을 생성할 수 없습니다.')
    }
    const [items, rules, settings] = await Promise.all([
      tx.select().from(orderItems).where(inArray(orderItems.orderId, selected.map((order) => order.id))),
      tx.select().from(giftRules).where(and(eq(giftRules.userId, workspaceUserId), eq(giftRules.isActive, true))),
      tx.select().from(companySettings).where(eq(companySettings.userId, workspaceUserId)).limit(1),
    ])
    const result: CjReviewSnapshot['orders'][number][] = []
    for (const order of selected) {
      const orderItems = items.filter((item) => item.orderId === order.id)
      const components = expandCjLockedItems({
        orderId: order.id, marketplaceOrderId: order.marketplaceOrderId,
        recipientName: order.recipientName ?? '', recipientPhone: primaryPhone(order.recipientPhone2, order.recipientPhone),
        recipientAddress: formatShippingAddress(order.shippingAddress), senderName: settings[0]?.companyName ?? '',
        senderPhone: settings[0]?.phone ?? '', senderAddress: settings[0]?.address ?? '',
      }, orderItems)
      // An unpersisted gift would be absent from subsequent shipping and inventory operations.
      if (previewGiftRules(order.marketplaceId, orderItems, components.map((row) => row.internalSku!), rules).length) {
        throw new Error('사은품 적용이 필요한 주문입니다. 주문 화면에서 사은품을 먼저 적용하세요.')
      }
      result.push({ marketplaceId: order.marketplaceId, status: 'new', items: orderItems, components })
    }
    return { orders: result, activeGiftRules: [], giftProducts: new Map() }
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
}
