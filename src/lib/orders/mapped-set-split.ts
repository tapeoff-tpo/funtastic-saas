import { and, eq, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { orderItems, orders, shipmentGroups, shipmentGroupOrders } from '@/lib/db/schema'
import { hasAnySetSplit, isPreMappingSetHeld } from './pre-mapping-set-split-meta'
import { parseLockedComponents } from './locked-components'
import { generateInternalNo } from './internal-no'
import { logOrderChanges } from './change-log'

export class MappedSetSplitError extends Error {
  constructor(public code: string, message: string) { super(message) }
}

export async function splitMappedOrder(userId: string, actorId: string, orderId: string) {
  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.userId, userId))).for('update')
    if (!order) throw new MappedSetSplitError('not_found', '주문을 찾을 수 없습니다.')
    if (hasAnySetSplit(order.rawData)) return { split: false, copies: 0 }
    if (order.status !== 'new' || !order.mappedAt || order.isHeld || isPreMappingSetHeld(order.rawData)) {
      throw new MappedSetSplitError('invalid_status', '보류되지 않은 신규 매핑 완료 주문만 분리할 수 있습니다.')
    }
    await tx.execute(sql`SELECT id FROM order_items WHERE order_id = ${order.id}::uuid FOR UPDATE`)
    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id))
    if (items.length !== 1) throw new MappedSetSplitError('unsupported_items', '원본 품목이 하나인 주문만 분리할 수 있습니다.')
    const item = items[0]
    const snapshot = parseLockedComponents(item.lockedComponents)
    if (!item.lockedAt || !snapshot || snapshot.components.length < 2 || item.lockedSku ||
        snapshot.components.reduce((sum, c) => sum + c.quantity, 0) !== item.lockedQuantity ||
        !Number.isSafeInteger(item.quantity) || item.quantity < 1 || snapshot.components.some((c) => c.quantity % item.quantity !== 0)) {
      throw new MappedSetSplitError('mapped_component_snapshot_unavailable', '확정 시점의 구성품별 기록이 없거나 수동 확정값과 일치하지 않아 분리할 수 없습니다.')
    }
    const now = new Date()
    const groupKey = `pre-set-split|${order.id}`
    const existing = await tx.select({ id: shipmentGroups.id }).from(shipmentGroups)
      .where(and(eq(shipmentGroups.userId, userId), eq(shipmentGroups.groupKey, groupKey)))
    if (existing.length) throw new MappedSetSplitError('already_split', '이미 세트 분리 그룹이 존재합니다.')
    const children: Array<{ orderId: string; itemId: string; sku: string; quantity: number }> = []
    for (const [index, component] of snapshot.components.entries()) {
      const componentMeta = { version: 1, role: 'component', sourceOrderId: order.id,
        sourceOrderItemId: item.id, partIndex: index + 1, totalComponents: snapshot.components.length,
        splitAt: now.toISOString(), splitByUserId: actorId, sourceMarketplaceOrderId: order.marketplaceOrderId,
        sourceProductName: item.productName, sourceOptionText: item.optionText, sourceSetQuantity: item.quantity,
        componentName: component.productName, componentOptionText: component.optionName,
        unitQuantity: component.quantity / item.quantity, expandedQuantity: component.quantity,
        skuHint: component.sku, componentProductKey: '', definitionSource: 'existing-mapping-code',
        sourceMappingCodeId: item.lockedMappingCodeId, sourceMappingCode: item.lockedMappingCode }
      const [child] = await tx.insert(orders).values({
        internalNo: generateInternalNo(), userId, connectionId: order.connectionId,
        marketplaceId: order.marketplaceId, marketplaceOrderId: order.marketplaceOrderId,
        status: 'new', buyerName: order.buyerName, buyerPhone: order.buyerPhone,
        buyerPhone2: order.buyerPhone2, recipientName: order.recipientName,
        recipientPhone: order.recipientPhone, recipientPhone2: order.recipientPhone2,
        shippingAddress: order.shippingAddress, orderedAt: order.orderedAt, totalAmount: '0',
        logisticsMessage: order.logisticsMessage, deliveryMessage: order.deliveryMessage,
        rawData: { setSplit: { mode: 'mapped-snapshot', role: 'component', sourceOrderId: order.id }, preMappingSetSplit: componentMeta },
        marketplaceStatus: order.marketplaceStatus, marketplaceCollectionStatus: order.marketplaceCollectionStatus,
        collectedAt: order.collectedAt, shippingType: order.shippingType, isCopy: true,
        mappedAt: order.mappedAt, mappedByUserId: order.mappedByUserId, updatedAt: now,
      }).returning({ id: orders.id })
      const [childItem] = await tx.insert(orderItems).values({
        orderId: child.id, productName: component.productName, optionText: component.optionName,
        quantity: component.quantity, unitPrice: '0', sku: component.sku, skuMultiplier: 1,
        fulfillmentCode: 'pre-set-split', lockedSku: component.sku,
        lockedProductName: component.productName, lockedOptionName: component.optionName,
        lockedQuantity: component.quantity, lockedAt: item.lockedAt, lockedByUserId: item.lockedByUserId,
        lockedComponents: { version: 1, components: [component] },
      }).returning({ id: orderItems.id })
      children.push({ orderId: child.id, itemId: childItem.id, sku: component.sku, quantity: component.quantity })
    }
    const [group] = await tx.insert(shipmentGroups).values({ userId, groupKey, fulfillmentCode: 'pre-set-split', status: 'confirmed' }).returning({ id: shipmentGroups.id })
    await tx.insert(shipmentGroupOrders).values(children.map((child) => ({ shipmentGroupId: group.id, orderId: child.orderId })))
    await tx.update(orders).set({
      rawData: { ...(order.rawData ?? {}), setSplit: { mode: 'mapped-snapshot', role: 'source-parent', sourceOrderId: order.id },
        preMappingSetSplit: { version: 1, role: 'source-parent', sourceOrderId: order.id, sourceOrderItemId: item.id,
          childOrderIds: children.map((c) => c.orderId), splitAt: now.toISOString(), splitByUserId: actorId,
          setQuantity: item.quantity, totalComponents: children.length, definitionSource: 'existing-mapping-code',
          sourceMappingCodeId: item.lockedMappingCodeId, sourceMappingCode: item.lockedMappingCode,
          components: children.map((child, index) => ({ index: index + 1, componentName: snapshot.components[index].productName,
            optionText: snapshot.components[index].optionName, unitQuantity: child.quantity / item.quantity,
            expandedQuantity: child.quantity, skuHint: child.sku, childOrderId: child.orderId,
            childOrderItemId: child.itemId, componentProductKey: '' })) } },
      isHeld: true, holdReason: '세트 분리 원본 보존', heldAt: now, updatedAt: now,
    }).where(eq(orders.id, order.id))
    await logOrderChanges([{ orderId: order.id, userId, actorId, action: 'set.mapped_split', title: '확정 세트 분리', after: { children } },
      ...children.map((child) => ({ orderId: child.orderId, userId, actorId, action: 'set.mapped_split_component', title: '확정 세트 구성품 생성', after: { sourceOrderId: order.id, sku: child.sku, quantity: child.quantity } }))], tx)
    return { split: true, copies: children.length }
  })
}
