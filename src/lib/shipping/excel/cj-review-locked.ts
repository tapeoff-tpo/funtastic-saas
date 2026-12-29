import { parseLockedComponents } from '@/lib/orders/locked-components'
import type { CjOrderRow } from './cj-export'

/** Expand only immutable confirmation records; never consult current mapping rules. */
export function expandCjLockedItems(
  order: Omit<CjOrderRow, 'productName' | 'quantity'>,
  items: readonly { lockedAt: Date | string | null; lockedComponents: unknown; marketplaceItemId: string | null; productName: string | null }[],
): CjOrderRow[] {
  if (!items.length) throw new Error('주문 품목이 없습니다.')
  return items.flatMap((item) => {
    const snapshot = item.lockedAt && parseLockedComponents(item.lockedComponents)
    if (!snapshot) throw new Error('확정 구성품 기록이 없어 검토 파일을 생성할 수 없습니다.')
    return snapshot.components.map((component) => ({
      ...order,
      productName: component.productName,
      optionText: component.optionName ?? undefined,
      quantity: component.quantity,
      internalSku: component.sku,
      marketplaceItemId: item.marketplaceItemId ?? undefined,
      originalProductName: item.productName ?? undefined,
    }))
  })
}
