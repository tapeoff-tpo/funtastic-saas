import { parseLockedComponents } from '@/lib/orders/locked-components'
import type { CjOrderRow } from './cj-export'

export type LegacyCjComponentRule = {
  sku: string
  quantity: number
}

export type LegacyCjSkuMeta = {
  productName: string | null
  optionName: string | null
  currentStock?: number | null
  pickingLocation?: string | null
}

export type LegacyCjLockedContext = {
  componentsByMappingCodeId?: ReadonlyMap<string, readonly LegacyCjComponentRule[]>
  skuMeta?: ReadonlyMap<string, LegacyCjSkuMeta>
}

export type CjReviewLockableItem = {
  lockedAt: Date | string | null
  lockedComponents: unknown
  marketplaceItemId: string | null
  productName: string | null
  fulfillmentCode?: string | null
  sku?: string | null
  quantity?: number
  skuMultiplier?: number | null
  optionText?: string | null
  lockedSku?: string | null
  lockedProductName?: string | null
  lockedOptionName?: string | null
  lockedQuantity?: number | null
  lockedMappingCodeId?: string | null
}

function withSkuMeta(
  row: CjOrderRow,
  skuMeta?: ReadonlyMap<string, LegacyCjSkuMeta>,
): CjOrderRow {
  const sku = row.internalSku?.trim()
  if (!sku || !skuMeta) return row
  const meta = skuMeta.get(sku)
  if (!meta) return row
  return {
    ...row,
    currentStock: row.currentStock !== undefined ? row.currentStock : meta.currentStock,
    pickingLocation: row.pickingLocation ?? (meta.pickingLocation || undefined),
  }
}

/**
 * Expand confirmed order items into CJ rows.
 *
 * - Prefers immutable `lockedComponents` snapshots when present (failing closed if malformed).
 * - Supports non-destructive read compatibility for legacy mapped orders locked before
 *   `lockedComponents` existed (`lockedAt != null && lockedComponents == null`), using
 *   their locked mapping code components or locked SKU.
 * - Rejects unlocked non-gift items and pre-set-split items without `lockedComponents`.
 */
export function expandCjLockedItems(
  order: Omit<CjOrderRow, 'productName' | 'quantity'>,
  items: readonly CjReviewLockableItem[],
  context?: LegacyCjLockedContext,
): CjOrderRow[] {
  if (!items.length) throw new Error('주문 품목이 없습니다.')
  const skuMeta = context?.skuMeta

  return items.flatMap((item) => {
    if (item.lockedAt) {
      if (item.lockedComponents != null) {
        const snapshot = parseLockedComponents(item.lockedComponents)
        if (!snapshot) {
          throw new Error('확정 구성품 기록이 없어 검토 파일을 생성할 수 없습니다.')
        }
        return snapshot.components.map((component) => withSkuMeta({
          ...order,
          productName: component.productName,
          optionText: component.optionName ?? undefined,
          quantity: component.quantity,
          internalSku: component.sku,
          marketplaceItemId: item.marketplaceItemId ?? undefined,
          originalProductName: item.productName ?? undefined,
        }, skuMeta))
      }

      // Pre-mapping split children must always carry an explicit lockedComponents snapshot.
      if (item.fulfillmentCode === 'pre-set-split') {
        throw new Error('확정 구성품 기록이 없어 검토 파일을 생성할 수 없습니다.')
      }

      const baseQuantity = (item.quantity ?? 0) * (item.skuMultiplier ?? 1)
      const mappedComponents = item.lockedMappingCodeId
        ? context?.componentsByMappingCodeId?.get(item.lockedMappingCodeId)
        : undefined

      if (mappedComponents && mappedComponents.length > 0) {
        if (mappedComponents.length === 1) {
          const single = mappedComponents[0]
          const sku = item.lockedSku?.trim() || single.sku.trim()
          const quantity = item.lockedQuantity != null && Number.isSafeInteger(item.lockedQuantity) && item.lockedQuantity > 0
            ? item.lockedQuantity
            : baseQuantity * single.quantity
          if (!sku || !Number.isSafeInteger(quantity) || quantity <= 0) {
            throw new Error('확정 구성품 기록이 없어 검토 파일을 생성할 수 없습니다.')
          }
          const meta = skuMeta?.get(sku)
          const productName = item.lockedProductName?.trim() || meta?.productName?.trim() || item.productName?.trim() || sku
          const optionText = item.lockedOptionName?.trim() || meta?.optionName?.trim() || item.optionText?.trim() || undefined
          return [withSkuMeta({
            ...order,
            productName,
            optionText,
            quantity,
            internalSku: sku,
            marketplaceItemId: item.marketplaceItemId ?? undefined,
            originalProductName: item.productName ?? undefined,
          }, skuMeta)]
        }

        if (!Number.isSafeInteger(baseQuantity) || baseQuantity <= 0) {
          throw new Error('확정 구성품 기록이 없어 검토 파일을 생성할 수 없습니다.')
        }
        return mappedComponents.map((component) => {
          const sku = component.sku.trim()
          const quantity = baseQuantity * component.quantity
          if (!sku || !Number.isSafeInteger(quantity) || quantity <= 0) {
            throw new Error('확정 구성품 기록이 없어 검토 파일을 생성할 수 없습니다.')
          }
          const meta = skuMeta?.get(sku)
          return withSkuMeta({
            ...order,
            productName: meta?.productName?.trim() || sku,
            optionText: meta?.optionName?.trim() || undefined,
            quantity,
            internalSku: sku,
            marketplaceItemId: item.marketplaceItemId ?? undefined,
            originalProductName: item.productName ?? undefined,
          }, skuMeta)
        })
      }

      const lockedSku = item.lockedSku?.trim()
      if (lockedSku) {
        const quantity = item.lockedQuantity != null && Number.isSafeInteger(item.lockedQuantity) && item.lockedQuantity > 0
          ? item.lockedQuantity
          : baseQuantity
        if (!Number.isSafeInteger(quantity) || quantity <= 0) {
          throw new Error('확정 구성품 기록이 없어 검토 파일을 생성할 수 없습니다.')
        }
        const meta = skuMeta?.get(lockedSku)
        const productName = item.lockedProductName?.trim() || meta?.productName?.trim() || item.productName?.trim() || ''
        if (!productName) {
          throw new Error('확정 구성품 기록이 없어 검토 파일을 생성할 수 없습니다.')
        }
        const optionText = item.lockedOptionName?.trim() || meta?.optionName?.trim() || item.optionText?.trim() || undefined
        return [withSkuMeta({
          ...order,
          productName,
          optionText,
          quantity,
          internalSku: lockedSku,
          marketplaceItemId: item.marketplaceItemId ?? undefined,
          originalProductName: item.productName ?? undefined,
        }, skuMeta)]
      }

      throw new Error('확정 구성품 기록이 없어 검토 파일을 생성할 수 없습니다.')
    }

    const quantity = (item.quantity ?? 0) * (item.skuMultiplier ?? 1)
    if (item.fulfillmentCode !== 'gift' || !item.sku?.trim() || !Number.isSafeInteger(quantity) || quantity <= 0 || !item.productName) {
      throw new Error('확정 구성품 기록이 없어 검토 파일을 생성할 수 없습니다.')
    }
    return [withSkuMeta({
      ...order,
      productName: item.productName,
      optionText: item.optionText ?? undefined,
      quantity,
      internalSku: item.sku.trim(),
      marketplaceItemId: item.marketplaceItemId ?? undefined,
      originalProductName: item.productName,
    }, skuMeta)]
  })
}
