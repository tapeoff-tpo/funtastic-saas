import { and, desc, eq, inArray } from 'drizzle-orm'
import { db } from '@/lib/db'
import { inventory, orderItems, orders, products, shipments } from '@/lib/db/schema'

export interface LatestInquiryOrderEvidence {
  orderId: string
  internalNo: string | null
  marketplaceOrderId: string | null
  status: string | null
  marketplaceStatus: string | null
  orderedAt: string | null
  collectedAt: string | null
  updatedAt: string | null
  buyerName: string | null
  recipientName: string | null
  deliveryMessage: string | null
}

export interface LatestInquiryItemEvidence {
  name: string
  option: string | null
  quantity: number
  sku: string | null
  lockedProductName: string | null
  lockedOptionName: string | null
  lockedQuantity: number | null
}

export interface LatestInquiryProductEvidence {
  sku: string
  name: string
  description: string | null
  status: string | null
  purchasingStatus: string | null
  purchasingStatusNote: string | null
  warehouseLocation: string | null
  updatedAt: string
}

export interface LatestInquiryDeliveryEvidence {
  carrier: string
  tracking: string
  shippedAt: string | null
  updatedAt: string
}

export interface LatestInquiryInventoryEvidence {
  sku: string
  productName: string
  warehouseZone: string | null
  sectorCode: string | null
  optionName: string | null
  totalStock: number
  reservedStock: number
  availableStock: number
  defectiveStock: number
  updatedAt: string
}

/**
 * Latest-only inquiry evidence (product, order, delivery, inventory).
 * Past inquiry answers/history are intentionally excluded by policy.
 */
export interface LatestInquiryEvidence {
  orderId: string | null
  orderStatus: string | null
  collectedAt: string | null
  orderUpdatedAt: string | null
  marketplaceOrderId: string | null
  order: LatestInquiryOrderEvidence | null
  items: LatestInquiryItemEvidence[]
  masterProducts: LatestInquiryProductEvidence[]
  delivery: LatestInquiryDeliveryEvidence[]
  inventory: LatestInquiryInventoryEvidence[]
}

export interface InquiryEvidenceSourceInput {
  inquiryId: string
  orderId: string | null
  marketplaceOrderId: string | null
  rawData?: Record<string, unknown> | null
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null
  return value instanceof Date ? value.toISOString() : String(value)
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value)
}

function extractRawSkus(rawData: Record<string, unknown> | null | undefined): string[] {
  if (!rawData || typeof rawData !== 'object') return []
  const candidates = [
    rawData.sku,
    rawData.internalSku,
    rawData.internal_sku,
    rawData.productSku,
  ]
  const found: string[] = []
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) {
      found.push(val.trim())
    }
  }
  return found
}

function isUndefinedTableError(error: unknown, tableName: string): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const rec = current as { code?: unknown; message?: unknown; cause?: unknown }
    const msg = typeof rec.message === 'string' ? rec.message : ''
    if (msg.includes(`relation "${tableName}" does not exist`) || rec.code === '42P01') {
      return true
    }
    current = rec.cause
  }
  return false
}

/**
 * Loads ONLY latest product, order, delivery, and inventory evidence for a batch of inquiries.
 * Never queries past inquiries or past answers.
 */
export async function loadLatestInquiryEvidenceBatch(
  workspaceUserId: string,
  sources: InquiryEvidenceSourceInput[],
): Promise<Map<string, LatestInquiryEvidence>> {
  const result = new Map<string, LatestInquiryEvidence>()
  if (sources.length === 0) return result

  const orderIds = Array.from(
    new Set(sources.map((s) => s.orderId).filter((id): id is string => Boolean(id))),
  )

  const [orderRows, itemRows, shipmentRows] = orderIds.length > 0
    ? await Promise.all([
        db
          .select({
            id: orders.id,
            internalNo: orders.internalNo,
            marketplaceOrderId: orders.marketplaceOrderId,
            status: orders.status,
            marketplaceStatus: orders.marketplaceStatus,
            orderedAt: orders.orderedAt,
            collectedAt: orders.collectedAt,
            updatedAt: orders.updatedAt,
            buyerName: orders.buyerName,
            recipientName: orders.recipientName,
            deliveryMessage: orders.deliveryMessage,
          })
          .from(orders)
          .where(and(eq(orders.userId, workspaceUserId), inArray(orders.id, orderIds))),
        db
          .select({
            orderId: orderItems.orderId,
            productName: orderItems.productName,
            optionText: orderItems.optionText,
            quantity: orderItems.quantity,
            sku: orderItems.sku,
            lockedSku: orderItems.lockedSku,
            lockedProductName: orderItems.lockedProductName,
            lockedOptionName: orderItems.lockedOptionName,
            lockedQuantity: orderItems.lockedQuantity,
          })
          .from(orderItems)
          .where(inArray(orderItems.orderId, orderIds)),
        db
          .select({
            orderId: shipments.orderId,
            carrierName: shipments.carrierName,
            trackingNumber: shipments.trackingNumber,
            shippedAt: shipments.shippedAt,
            updatedAt: shipments.updatedAt,
          })
          .from(shipments)
          .where(and(eq(shipments.userId, workspaceUserId), inArray(shipments.orderId, orderIds)))
          .orderBy(desc(shipments.updatedAt)),
      ])
    : [[], [], []]

  const orderById = new Map(orderRows.map((row) => [row.id, row]))
  const itemsByOrderId = new Map<string, typeof itemRows>()
  for (const item of itemRows) {
    const list = itemsByOrderId.get(item.orderId) ?? []
    list.push(item)
    itemsByOrderId.set(item.orderId, list)
  }

  const shipmentsByOrderId = new Map<string, typeof shipmentRows>()
  for (const ship of shipmentRows) {
    const list = shipmentsByOrderId.get(ship.orderId) ?? []
    if (list.length < 5) {
      list.push(ship)
      shipmentsByOrderId.set(ship.orderId, list)
    }
  }

  const allSkus = new Set<string>()
  const skusByInquiryId = new Map<string, Set<string>>()

  for (const src of sources) {
    const skuSet = new Set<string>(extractRawSkus(src.rawData))
    if (src.orderId) {
      for (const item of itemsByOrderId.get(src.orderId) ?? []) {
        if (item.lockedSku?.trim()) skuSet.add(item.lockedSku.trim())
        if (item.sku?.trim()) skuSet.add(item.sku.trim())
      }
    }
    skusByInquiryId.set(src.inquiryId, skuSet)
    for (const sku of skuSet) allSkus.add(sku)
  }

  const skuList = Array.from(allSkus)
  const [productRows, inventoryRows] = skuList.length > 0
    ? await Promise.all([
        db
          .select({
            sku: products.internalSku,
            name: products.name,
            description: products.description,
            status: products.status,
            purchasingStatus: products.purchasingStatus,
            purchasingStatusNote: products.purchasingStatusNote,
            warehouseLocation: products.warehouseLocation,
            updatedAt: products.updatedAt,
          })
          .from(products)
          .where(and(eq(products.userId, workspaceUserId), inArray(products.internalSku, skuList))),
        db
          .select({
            sku: inventory.sku,
            productName: inventory.productName,
            warehouseZone: inventory.warehouseZone,
            sectorCode: inventory.sectorCode,
            optionName: inventory.optionName,
            totalStock: inventory.totalStock,
            reservedStock: inventory.reservedStock,
            availableStock: inventory.availableStock,
            defectiveStock: inventory.defectiveStock,
            updatedAt: inventory.updatedAt,
          })
          .from(inventory)
          .where(and(eq(inventory.userId, workspaceUserId), inArray(inventory.sku, skuList)))
          .orderBy(desc(inventory.updatedAt))
          .catch((error: unknown) => {
            if (isUndefinedTableError(error, 'inventory')) return []
            throw error
          }),
      ])
    : [[], []]

  const productBySku = new Map(productRows.map((p) => [p.sku, p]))
  const inventoryBySku = new Map<string, LatestInquiryInventoryEvidence[]>()
  for (const inv of inventoryRows) {
    const list = inventoryBySku.get(inv.sku) ?? []
    list.push({
      sku: inv.sku,
      productName: inv.productName,
      warehouseZone: inv.warehouseZone ?? null,
      sectorCode: inv.sectorCode ?? null,
      optionName: inv.optionName ?? null,
      totalStock: inv.totalStock,
      reservedStock: inv.reservedStock,
      availableStock: inv.availableStock,
      defectiveStock: inv.defectiveStock,
      updatedAt: toIsoString(inv.updatedAt),
    })
    inventoryBySku.set(inv.sku, list)
  }

  for (const src of sources) {
    const orderRow = src.orderId ? orderById.get(src.orderId) ?? null : null
    const matchedItems = (src.orderId ? itemsByOrderId.get(src.orderId) ?? [] : []).map((item) => ({
      name: item.productName,
      option: item.optionText ?? null,
      quantity: item.quantity,
      sku: item.lockedSku ?? item.sku ?? null,
      lockedProductName: item.lockedProductName ?? null,
      lockedOptionName: item.lockedOptionName ?? null,
      lockedQuantity: item.lockedQuantity ?? null,
    }))
    const matchedDelivery = (src.orderId ? shipmentsByOrderId.get(src.orderId) ?? [] : []).map((s) => ({
      carrier: s.carrierName,
      tracking: s.trackingNumber,
      shippedAt: toIsoOrNull(s.shippedAt),
      updatedAt: toIsoString(s.updatedAt),
    }))

    const inquirySkus = Array.from(skusByInquiryId.get(src.inquiryId) ?? [])
    const matchedProducts: LatestInquiryProductEvidence[] = []
    const matchedInventory: LatestInquiryInventoryEvidence[] = []
    for (const sku of inquirySkus) {
      const prod = productBySku.get(sku)
      if (prod) {
        matchedProducts.push({
          sku: prod.sku,
          name: prod.name,
          description: prod.description ?? null,
          status: prod.status ?? null,
          purchasingStatus: prod.purchasingStatus ?? null,
          purchasingStatusNote: prod.purchasingStatusNote ?? null,
          warehouseLocation: prod.warehouseLocation ?? null,
          updatedAt: toIsoString(prod.updatedAt),
        })
      }
      const invRows = inventoryBySku.get(sku)
      if (invRows) {
        matchedInventory.push(...invRows)
      }
    }

    const orderSummary: LatestInquiryOrderEvidence | null = orderRow
      ? {
          orderId: orderRow.id,
          internalNo: orderRow.internalNo ?? null,
          marketplaceOrderId: orderRow.marketplaceOrderId ?? src.marketplaceOrderId,
          status: orderRow.status ?? null,
          marketplaceStatus: orderRow.marketplaceStatus ?? null,
          orderedAt: toIsoOrNull(orderRow.orderedAt),
          collectedAt: toIsoOrNull(orderRow.collectedAt),
          updatedAt: toIsoOrNull(orderRow.updatedAt),
          buyerName: orderRow.buyerName ?? null,
          recipientName: orderRow.recipientName ?? null,
          deliveryMessage: orderRow.deliveryMessage ?? null,
        }
      : null

    result.set(src.inquiryId, {
      orderId: orderRow?.id ?? null,
      orderStatus: orderRow?.status ?? null,
      collectedAt: toIsoOrNull(orderRow?.collectedAt),
      orderUpdatedAt: toIsoOrNull(orderRow?.updatedAt),
      marketplaceOrderId: orderRow?.marketplaceOrderId ?? src.marketplaceOrderId,
      order: orderSummary,
      items: matchedItems,
      masterProducts: matchedProducts,
      delivery: matchedDelivery,
      inventory: matchedInventory,
    })
  }

  return result
}

export async function loadLatestInquiryEvidence(
  workspaceUserId: string,
  source: InquiryEvidenceSourceInput,
): Promise<LatestInquiryEvidence> {
  const batch = await loadLatestInquiryEvidenceBatch(workspaceUserId, [source])
  return (
    batch.get(source.inquiryId) ?? {
      orderId: null,
      orderStatus: null,
      collectedAt: null,
      orderUpdatedAt: null,
      marketplaceOrderId: source.marketplaceOrderId,
      order: null,
      items: [],
      masterProducts: [],
      delivery: [],
      inventory: [],
    }
  )
}
