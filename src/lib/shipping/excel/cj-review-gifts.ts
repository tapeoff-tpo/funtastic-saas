/** Pure preview of the matching rules in /api/orders/apply-gifts; never writes order items. */
export interface ReviewGiftRule {
  id: string
  marketplaceId: string | null
  conditionType: string
  minAmount: string | null
  triggerSku: string | null
  conditions: Array<{ type: string; value: string }>
  giftSku: string
  giftQuantity: number
}
export interface ReviewGiftItem {
  marketplaceItemId: string | null
  unitPrice: string | null
  quantity: number
  fulfillmentCode: string | null
}
export function previewGiftRules(
  marketplaceId: string,
  items: readonly ReviewGiftItem[],
  expandedSkus: readonly string[],
  rules: readonly ReviewGiftRule[],
): ReviewGiftRule[] {
  const merchandise = items.filter((item) => item.fulfillmentCode !== 'gift')
  const amount = merchandise.reduce((total, item) => total + (Number(item.unitPrice) || 0) * item.quantity, 0)
  const codes = new Set(merchandise.flatMap((item) => item.marketplaceItemId ? [item.marketplaceItemId, item.marketplaceItemId.split('-')[0]] : []))
  const skus = new Set(expandedSkus.flatMap((sku) => [sku, sku.split('-')[0]]))
  const existing = new Set(items.map((item) => item.marketplaceItemId))
  return rules.filter((rule) => {
    if (rule.marketplaceId && rule.marketplaceId !== marketplaceId) return false
    if (existing.has(`gift:${rule.id}`)) return false
    const conditions = rule.conditions.length > 0
      ? rule.conditions.map((condition) => ({ type: condition.type, value: String(condition.value ?? '').trim() })).filter((condition) => ['amount', 'sku', 'marketplaceProductCode'].includes(condition.type) && condition.value)
      : rule.conditionType === 'amount' && rule.minAmount ? [{ type: 'amount', value: rule.minAmount }]
        : rule.conditionType === 'sku' && rule.triggerSku ? [{ type: 'sku', value: rule.triggerSku }] : []
    return conditions.length > 0 && conditions.every((condition) => {
      if (condition.type === 'amount') return amount >= Number(condition.value)
      if (condition.type === 'sku') return skus.has(condition.value)
      return codes.has(condition.value)
    })
  })
}
