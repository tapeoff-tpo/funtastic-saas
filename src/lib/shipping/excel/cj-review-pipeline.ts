import { getShortMeetingStockList } from '@/lib/analytics/short-meeting-stock-list'
import { generateCjReviewDraft } from './cj-review-draft'
import { previewGiftRules, type ReviewGiftItem, type ReviewGiftRule } from './cj-review-gifts'
import type { CjOrderRow } from './cj-export'

/**
 * Internal interface for a future trusted, workspace-scoped snapshot reader. It must
 * resolve mapping and split state without consulting mutable rules for locked sets.
 * No production reader implements this interface yet; never accept it from a client.
 */
export interface CjReviewOrderSnapshot {
  marketplaceId: string
  status: 'new'
  items: readonly ReviewGiftItem[]
  components: readonly CjOrderRow[]
}
export interface CjReviewSnapshot {
  orders: readonly CjReviewOrderSnapshot[]
  activeGiftRules: readonly ReviewGiftRule[]
  giftProducts: ReadonlyMap<string, { productName: string; optionName?: string; pickingLocation?: string }>
}

export async function generateCjReviewFromSnapshot(
  snapshot: CjReviewSnapshot,
  loadStock: () => Promise<ReadonlyMap<string, string>> = getShortMeetingStockList,
): Promise<Buffer> {
  if (!snapshot.orders.length) throw new Error('검토할 주문이 없습니다.')
  const rows: CjOrderRow[] = []
  for (const order of snapshot.orders) {
    if (order.status !== 'new' || !order.items.length || !order.components.length) throw new Error('검토할 수 없는 주문 또는 품목입니다.')
    const first = order.components[0]
    if (order.components.some((item) => item.orderId !== first.orderId || !item.internalSku || !Number.isInteger(item.quantity) || item.quantity <= 0)) {
      throw new Error('주문 구성품 스냅샷을 확인할 수 없습니다.')
    }
    rows.push(...order.components)
    const rules = previewGiftRules(order.marketplaceId, order.items, order.components.map((item) => item.internalSku!), snapshot.activeGiftRules)
    for (const rule of rules) {
      const product = snapshot.giftProducts.get(rule.giftSku)
      if (!product || !product.productName || !Number.isInteger(rule.giftQuantity) || rule.giftQuantity <= 0) throw new Error('사은품 정보가 누락되었거나 잘못되었습니다.')
      rows.push({
        ...first,
        productName: product.productName,
        optionText: product.optionName,
        quantity: rule.giftQuantity,
        internalSku: rule.giftSku,
        marketplaceItemId: `gift:${rule.id}`,
        originalProductName: product.productName,
        pickingLocation: product.pickingLocation,
      })
    }
  }
  // A failed fetch or invalid response must fail the whole workbook generation.
  const soldOutBySku = await loadStock()
  return generateCjReviewDraft(rows, soldOutBySku)
}
