import { and, eq, inArray } from 'drizzle-orm'
import { db } from '@/lib/db'
import { companySettings, giftRules, orderItems, orders } from '@/lib/db/schema'
import { getPreMappingSetSplitComponentMeta, getPreMappingSetSplitParentMeta, hasAnySetSplit } from '@/lib/orders/pre-mapping-set-split-meta'
import { primaryPhone } from '@/lib/orders/phone-normalize'
import { formatShippingAddress } from '@/lib/orders/shipping-address'
import { expandCjLockedItems } from './cj-review-locked'
import { previewGiftRules } from './cj-review-gifts'
import type { CjReviewSnapshot } from './cj-review-pipeline'

export type CjReviewExclusion = { orderId: string; reason: string }
export type CjReviewSelection = { snapshot: CjReviewSnapshot; excluded: CjReviewExclusion[] }

/** Read a consistent, workspace-scoped snapshot; never mutate operational data. */
export async function classifyCjReviewOrders(workspaceUserId: string, requestedIds: readonly string[]): Promise<CjReviewSelection> {
  const ids = [...new Set(requestedIds)]
  if (!ids.length || ids.length > 500) throw new Error('주문을 1건 이상 500건 이하로 선택하세요.')
  return db.transaction(async (tx) => {
    const selected = await tx.select().from(orders).where(and(eq(orders.userId, workspaceUserId), inArray(orders.id, ids)))
    if (selected.length !== ids.length) throw new Error('선택한 주문을 찾을 수 없습니다.')
    const [items, rules, settings] = await Promise.all([
      tx.select().from(orderItems).where(inArray(orderItems.orderId, selected.map((order) => order.id))),
      tx.select().from(giftRules).where(and(eq(giftRules.userId, workspaceUserId), eq(giftRules.isActive, true))),
      tx.select().from(companySettings).where(eq(companySettings.userId, workspaceUserId)).limit(1),
    ])
    const splitParents = [...new Set(selected.map((order) => getPreMappingSetSplitComponentMeta(order.rawData)?.sourceOrderId).filter((id): id is string => typeof id === 'string' && id.length > 0))]
    const parents = splitParents.length ? await tx.select().from(orders).where(and(eq(orders.userId, workspaceUserId), inArray(orders.id, splitParents))) : []
    const parentById = new Map(parents.map((parent) => [parent.id, parent]))
    const result: CjReviewSnapshot['orders'][number][] = []
    const excluded: CjReviewExclusion[] = []
    for (const order of selected) {
      const component = getPreMappingSetSplitComponentMeta(order.rawData)
      const parent = component ? parentById.get(component.sourceOrderId) : undefined
      const parentMeta = parent ? getPreMappingSetSplitParentMeta(parent.rawData) : null
      const completeSplit = Boolean(component && parent?.isHeld && parentMeta && Array.isArray(parentMeta.childOrderIds) &&
        parentMeta.childOrderIds.length > 1 && new Set(parentMeta.childOrderIds).size === parentMeta.childOrderIds.length &&
        parentMeta.childOrderIds.includes(order.id) && parentMeta.childOrderIds.every((id) => ids.includes(id)) &&
        parentMeta.childOrderIds.every((id) => {
          const sibling = selected.find((candidate) => candidate.id === id)
          const meta = sibling && getPreMappingSetSplitComponentMeta(sibling.rawData)
          return sibling?.status === 'new' && !sibling.isHeld && meta?.sourceOrderId === component.sourceOrderId
        }) && rules.length === 0)
      if (order.status !== 'new' || order.isHeld || (hasAnySetSplit(order.rawData) && !completeSplit)) {
        excluded.push({ orderId: order.id, reason: '보류 또는 세트 분리 주문은 아직 검토 파일을 생성할 수 없습니다.' })
        continue
      }
      const orderItems = items.filter((item) => item.orderId === order.id)
      let components: ReturnType<typeof expandCjLockedItems>
      try {
        components = expandCjLockedItems({
          orderId: order.id, marketplaceOrderId: order.marketplaceOrderId,
          recipientName: order.recipientName ?? '', recipientPhone: primaryPhone(order.recipientPhone2, order.recipientPhone),
          recipientAddress: formatShippingAddress(order.shippingAddress), senderName: settings[0]?.companyName ?? '',
          senderPhone: settings[0]?.phone ?? '', senderAddress: settings[0]?.address ?? '',
        }, orderItems)
      } catch {
        excluded.push({ orderId: order.id, reason: '확정 구성품 기록을 확인할 수 없습니다.' })
        continue
      }
      // An unpersisted gift would be absent from subsequent shipping and inventory operations.
      if (previewGiftRules(order.marketplaceId, orderItems, components.map((row) => row.internalSku!), rules).length) {
        excluded.push({ orderId: order.id, reason: '사은품 적용이 필요한 주문입니다. 주문 화면에서 사은품을 먼저 적용하세요.' })
        continue
      }
      result.push({ marketplaceId: order.marketplaceId, status: 'new', items: orderItems, components })
    }
    // A set must never be partially exported when any sibling fails validation.
    const excludedIds = new Set(excluded.map((entry) => entry.orderId))
    for (const parent of parents) {
      const children = getPreMappingSetSplitParentMeta(parent.rawData)?.childOrderIds
      if (!Array.isArray(children) || !children.some((id) => excludedIds.has(id))) continue
      for (const id of children) {
        const index = result.findIndex((entry) => entry.components[0]?.orderId === id)
        if (index < 0) continue
        result.splice(index, 1)
        excluded.push({ orderId: id, reason: '같은 세트의 다른 구성품을 확인할 수 없어 전체 세트를 제외했습니다.' })
      }
    }
    return { snapshot: { orders: result, activeGiftRules: [], giftProducts: new Map() }, excluded }
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
}

/** Strict compatibility wrapper: never silently omit selected orders. */
export async function readCjReviewSnapshot(workspaceUserId: string, requestedIds: readonly string[]): Promise<CjReviewSnapshot> {
  const result = await classifyCjReviewOrders(workspaceUserId, requestedIds)
  if (result.excluded.length) throw new Error(result.excluded[0].reason)
  return result.snapshot
}
