import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  inventory,
  mappingCodes,
  mappingComponents,
  mappingSources,
  orders,
  products,
  productVariants,
} from '@/lib/db/schema'
import {
  isIgnoredMappingCandidate,
  lookupCompatibleMappingRef,
  normalizeMappingOptionText,
  type MappingSource,
} from './mapping-match'
import type { ParsedOrderRow } from './excel-import'

export interface ImportPreviewMarketplaceSummary {
  marketplaceId: string
  marketplaceName: string
  orders: number
  items: number
  wouldInsertOrders: number
  skippedOrders: number
  mappedItems: number
  unmappedItems: number
  conflictItems: number
  setItems: number
}

export interface ImportPreviewSummary {
  totalOrders: number
  totalItems: number
  wouldInsertOrders: number
  wouldInsertItems: number
  skippedOrders: number
  skippedItems: number
  mappingSummary: {
    mappedItems: number
    unmappedItems: number
    conflictItems: number
    mappedOrders: number
    partialMappedOrders: number
    unmappedOrders: number
    conflictOrders: number
    setItems: number
  }
  marketplaces: ImportPreviewMarketplaceSummary[]
}

export interface GroupedImportOrder {
  marketplaceId: string
  marketplaceName: string
  orderNumber: string
  items: ParsedOrderRow[]
}

type SkuInfo = {
  productName: string | null
  optionName: string | null
}

function optionMatchesOrder(skuInfo: SkuInfo | undefined, orderOptionText: string | null | undefined) {
  const orderOption = normalizeMappingOptionText(orderOptionText)
  const skuOption = normalizeMappingOptionText(skuInfo?.optionName)
  if (!orderOption || !skuOption) return true
  return orderOption === skuOption || orderOption.includes(skuOption) || skuOption.includes(orderOption)
}

function findDirectSkuForOrder(
  candidateIds: string[],
  skuInfoBySku: Map<string, SkuInfo>,
  optionText: string | null | undefined,
): string | null {
  return candidateIds.find((candidateId) =>
    skuInfoBySku.has(candidateId) && optionMatchesOrder(skuInfoBySku.get(candidateId), optionText),
  ) ?? null
}

/**
 * Read-only preview of an Excel order import batch.
 * Never mutates the database and never returns customer PII.
 */
export async function buildOrderImportPreview(
  userId: string,
  groupedOrders: GroupedImportOrder[],
): Promise<ImportPreviewSummary> {
  if (groupedOrders.length === 0) {
    return {
      totalOrders: 0,
      totalItems: 0,
      wouldInsertOrders: 0,
      wouldInsertItems: 0,
      skippedOrders: 0,
      skippedItems: 0,
      mappingSummary: {
        mappedItems: 0,
        unmappedItems: 0,
        conflictItems: 0,
        mappedOrders: 0,
        partialMappedOrders: 0,
        unmappedOrders: 0,
        conflictOrders: 0,
        setItems: 0,
      },
      marketplaces: [],
    }
  }

  const orderNumbersByMarketplace = new Map<string, Set<string>>()
  for (const group of groupedOrders) {
    const set = orderNumbersByMarketplace.get(group.marketplaceId) ?? new Set<string>()
    set.add(group.orderNumber)
    orderNumbersByMarketplace.set(group.marketplaceId, set)
  }

  const existingOrderKeys = new Set<string>()
  for (const [marketplaceId, orderNumbers] of orderNumbersByMarketplace) {
    const list = [...orderNumbers]
    if (list.length === 0) continue
    const existingRows = await db
      .select({ marketplaceOrderId: orders.marketplaceOrderId })
      .from(orders)
      .where(and(
        eq(orders.marketplaceId, marketplaceId),
        inArray(orders.marketplaceOrderId, list),
      ))
    for (const row of existingRows) {
      existingOrderKeys.add(`${marketplaceId}\0${row.marketplaceOrderId}`)
    }
  }

  const [productRows, variantRows, inventoryRows, sourceRows, componentRows] = await Promise.all([
    db
      .select({ sku: products.internalSku, productName: products.name, optionName: sql<string | null>`NULL` })
      .from(products)
      .where(eq(products.userId, userId)),
    db
      .select({ sku: productVariants.sku, productName: products.name, optionName: productVariants.optionName })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(eq(products.userId, userId)),
    db
      .select({
        sku: inventory.sku,
        productName: sql<string | null>`MAX(${inventory.productName})`,
        optionName: sql<string | null>`MAX(${inventory.optionName})`,
      })
      .from(inventory)
      .where(eq(inventory.userId, userId))
      .groupBy(inventory.sku),
    db
      .select({
        mappingCodeId: mappingSources.mappingCodeId,
        marketplaceId: mappingSources.marketplaceId,
        marketplaceProductId: mappingSources.marketplaceProductId,
        marketplaceOptionId: mappingSources.marketplaceOptionId,
        productNameSnapshot: mappingSources.productNameSnapshot,
        optionNameSnapshot: mappingSources.optionNameSnapshot,
      })
      .from(mappingSources)
      .innerJoin(mappingCodes, eq(mappingCodes.id, mappingSources.mappingCodeId))
      .where(and(eq(mappingSources.userId, userId), eq(mappingCodes.isActive, true))),
    db
      .select({
        mappingCodeId: mappingComponents.mappingCodeId,
        sku: mappingComponents.sku,
        quantity: mappingComponents.quantity,
      })
      .from(mappingComponents)
      .innerJoin(mappingCodes, eq(mappingCodes.id, mappingComponents.mappingCodeId))
      .where(and(eq(mappingComponents.userId, userId), eq(mappingCodes.isActive, true))),
  ])

  const validSkus = new Set<string>()
  const skuInfoBySku = new Map<string, SkuInfo>()
  for (const row of [...productRows, ...variantRows, ...inventoryRows]) {
    const sku = row.sku.trim()
    if (!sku) continue
    validSkus.add(sku)
    const current = skuInfoBySku.get(sku)
    skuInfoBySku.set(sku, {
      productName: current?.productName ?? row.productName,
      optionName: current?.optionName ?? row.optionName,
    })
  }

  const mappingSourcesForLookup: MappingSource[] = sourceRows.map((row) => ({
    marketplaceId: row.marketplaceId,
    marketplaceProductId: row.marketplaceProductId,
    marketplaceOptionId: row.marketplaceOptionId,
    productNameSnapshot: row.productNameSnapshot,
    optionNameSnapshot: row.optionNameSnapshot,
    ref: row.mappingCodeId,
  }))

  const componentsByCode = new Map<string, Array<{ sku: string; quantity: number }>>()
  for (const row of componentRows) {
    const list = componentsByCode.get(row.mappingCodeId) ?? []
    list.push({ sku: row.sku.trim(), quantity: row.quantity })
    componentsByCode.set(row.mappingCodeId, list)
  }

  let totalItems = 0
  let wouldInsertOrders = 0
  let wouldInsertItems = 0
  let skippedOrders = 0
  let skippedItems = 0

  let mappedItems = 0
  let unmappedItems = 0
  let conflictItems = 0
  let mappedOrders = 0
  let partialMappedOrders = 0
  let unmappedOrders = 0
  let conflictOrders = 0
  let setItems = 0

  const byMarketplace = new Map<string, ImportPreviewMarketplaceSummary>()

  for (const group of groupedOrders) {
    const mktEntry = byMarketplace.get(group.marketplaceId) ?? {
      marketplaceId: group.marketplaceId,
      marketplaceName: group.marketplaceName,
      orders: 0,
      items: 0,
      wouldInsertOrders: 0,
      skippedOrders: 0,
      mappedItems: 0,
      unmappedItems: 0,
      conflictItems: 0,
      setItems: 0,
    }
    mktEntry.orders += 1
    mktEntry.items += group.items.length
    totalItems += group.items.length

    const isExisting = existingOrderKeys.has(`${group.marketplaceId}\0${group.orderNumber}`)
    if (isExisting) {
      skippedOrders += 1
      skippedItems += group.items.length
      mktEntry.skippedOrders += 1
    } else {
      wouldInsertOrders += 1
      wouldInsertItems += group.items.length
      mktEntry.wouldInsertOrders += 1
    }

    let orderMappedCount = 0
    let orderConflictCount = 0

    for (const item of group.items) {
      const candidateIds = Array.from(new Set(
        [item.marketplaceItemId, item.sku]
          .map((id) => id?.trim())
          .filter((id): id is string => Boolean(id))
          .filter((id) => !isIgnoredMappingCandidate(group.marketplaceId, id)),
      ))

      const directSku = findDirectSkuForOrder(candidateIds, skuInfoBySku, item.optionText)
      if (directSku) {
        mappedItems += 1
        orderMappedCount += 1
        mktEntry.mappedItems += 1
        continue
      }

      const mappingCodeId = lookupCompatibleMappingRef(
        mappingSourcesForLookup,
        group.marketplaceId,
        candidateIds,
        item.optionText ?? null,
        item.productName,
      )

      if (!mappingCodeId) {
        unmappedItems += 1
        mktEntry.unmappedItems += 1
        continue
      }

      const components = componentsByCode.get(mappingCodeId) ?? []
      const hasInvalidComponent = components.length === 0 || components.some((component) => !validSkus.has(component.sku))
      if (hasInvalidComponent) {
        conflictItems += 1
        orderConflictCount += 1
        mktEntry.conflictItems += 1
        continue
      }

      mappedItems += 1
      orderMappedCount += 1
      mktEntry.mappedItems += 1

      if (components.length > 1 || components.some((component) => component.quantity > 1)) {
        setItems += 1
        mktEntry.setItems += 1
      }
    }

    if (orderConflictCount > 0) {
      conflictOrders += 1
    } else if (orderMappedCount === group.items.length) {
      mappedOrders += 1
    } else if (orderMappedCount > 0) {
      partialMappedOrders += 1
    } else {
      unmappedOrders += 1
    }

    byMarketplace.set(group.marketplaceId, mktEntry)
  }

  return {
    totalOrders: groupedOrders.length,
    totalItems,
    wouldInsertOrders,
    wouldInsertItems,
    skippedOrders,
    skippedItems,
    mappingSummary: {
      mappedItems,
      unmappedItems,
      conflictItems,
      mappedOrders,
      partialMappedOrders,
      unmappedOrders,
      conflictOrders,
      setItems,
    },
    marketplaces: [...byMarketplace.values()].sort((a, b) => b.items - a.items),
  }
}
