import type { OrderStatus } from './types'

export interface AppliedGiftItem {
  orderId: string
  internalNo: string
  marketplaceId: string
  marketplaceOrderId: string
  itemId: string
  ruleId: string
  ruleName: string
  giftSku: string
  giftProductName: string
  giftOptionName: string | null
  giftQuantity: number
}

export const PRE_SHIPMENT_GIFT_REMOVABLE_STATUSES: ReadonlySet<OrderStatus> = new Set<OrderStatus>([
  'new',
  'confirmed',
  'preparing',
  'ready',
])

export function canRemoveGiftInOrderStatus(status: string | null | undefined): boolean {
  if (!status) return false
  return PRE_SHIPMENT_GIFT_REMOVABLE_STATUSES.has(status as OrderStatus)
}

export function isGiftOrderItem(item: {
  fulfillmentCode?: string | null
}): boolean {
  return item.fulfillmentCode === 'gift'
}

export function isRawGiftMarker(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.trim().startsWith('gift:')
}

export function extractGiftRuleId(marketplaceItemId: string | null | undefined): string | null {
  if (!isRawGiftMarker(marketplaceItemId)) return null
  const ruleId = marketplaceItemId!.trim().slice('gift:'.length).trim()
  return ruleId.length > 0 ? ruleId : null
}
