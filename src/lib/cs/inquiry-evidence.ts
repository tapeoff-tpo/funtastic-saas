import { sql } from 'drizzle-orm'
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
  const rawSkus = Array.from(
    new Set(sources.flatMap((s) => extractRawSkus(s.rawData))),
  )

  type EvidenceOrderRow = {
    id: string
    internalNo: string | null
    marketplaceOrderId: string | null
    status: string | null
    marketplaceStatus: string | null
    orderedAt: Date | string | null
    collectedAt: Date | string | null
    updatedAt: Date | string | null
    buyerName: string | null
    recipientName: string | null
    deliveryMessage: string | null
  }
  type EvidenceItemRow = {
    orderId: string
    productName: string
    optionText: string | null
    quantity: number
    sku: string | null
    lockedSku: string | null
    lockedProductName: string | null
    lockedOptionName: string | null
    lockedQuantity: number | null
  }
  type EvidenceShipmentRow = {
    orderId: string
    carrierName: string
    trackingNumber: string
    shippedAt: Date | string | null
    updatedAt: Date | string
  }
  type EvidenceProductRow = {
    sku: string
    name: string
    description: string | null
    status: string | null
    purchasingStatus: string | null
    purchasingStatusNote: string | null
    warehouseLocation: string | null
    updatedAt: Date | string
  }
  type EvidenceInventoryRow = {
    sku: string
    productName: string
    warehouseZone: string | null
    sectorCode: string | null
    optionName: string | null
    totalStock: number
    reservedStock: number
    availableStock: number
    defectiveStock: number
    updatedAt: Date | string
  }
  type CombinedEvidenceRow = {
    orders: EvidenceOrderRow[] | null
    items: EvidenceItemRow[] | null
    shipments: EvidenceShipmentRow[] | null
    products: EvidenceProductRow[] | null
    inventory: EvidenceInventoryRow[] | null
  }

  let orderRows: EvidenceOrderRow[] = []
  let itemRows: EvidenceItemRow[] = []
  let shipmentRows: EvidenceShipmentRow[] = []
  let productRows: EvidenceProductRow[] = []
  let inventoryRows: EvidenceInventoryRow[] = []

  if (orderIds.length > 0 || rawSkus.length > 0) {
    const orderIdParams = orderIds.length > 0 ? sql.join(orderIds.map((id) => sql`${id}::uuid`), sql`, `) : null
    const rawSkuParams = rawSkus.length > 0 ? sql.join(rawSkus.map((sku) => sql`${sku}`), sql`, `) : null

    const runEvidenceQuery = async (includeInventory: boolean) => {
      const raw = await db.execute<CombinedEvidenceRow>(sql`
        WITH matched_items AS (
          SELECT
            ${orderItems.orderId} AS "orderId",
            ${orderItems.productName} AS "productName",
            ${orderItems.optionText} AS "optionText",
            ${orderItems.quantity} AS quantity,
            ${orderItems.sku} AS sku,
            ${orderItems.lockedSku} AS "lockedSku",
            ${orderItems.lockedProductName} AS "lockedProductName",
            ${orderItems.lockedOptionName} AS "lockedOptionName",
            ${orderItems.lockedQuantity} AS "lockedQuantity"
          FROM ${orderItems}
          WHERE ${orderIdParams ? sql`${orderItems.orderId} IN (${orderIdParams})` : sql`false`}
        ),
        target_skus AS (
          SELECT DISTINCT sku FROM (
            SELECT NULLIF(btrim("lockedSku"), '') AS sku FROM matched_items
            UNION ALL
            SELECT NULLIF(btrim(sku), '') AS sku FROM matched_items
            ${rawSkuParams ? sql`UNION ALL SELECT unnest(ARRAY[${rawSkuParams}]::text[]) AS sku` : sql``}
          ) s
          WHERE sku IS NOT NULL
        )
        SELECT
          COALESCE(
            (
              SELECT json_agg(o) FROM (
                SELECT
                  ${orders.id} AS id,
                  ${orders.internalNo} AS "internalNo",
                  ${orders.marketplaceOrderId} AS "marketplaceOrderId",
                  ${orders.status} AS status,
                  ${orders.marketplaceStatus} AS "marketplaceStatus",
                  ${orders.orderedAt} AS "orderedAt",
                  ${orders.collectedAt} AS "collectedAt",
                  ${orders.updatedAt} AS "updatedAt",
                  ${orders.buyerName} AS "buyerName",
                  ${orders.recipientName} AS "recipientName",
                  ${orders.deliveryMessage} AS "deliveryMessage"
                FROM ${orders}
                WHERE ${orderIdParams ? sql`${orders.userId} = ${workspaceUserId}::uuid AND ${orders.id} IN (${orderIdParams})` : sql`false`}
              ) o
            ),
            '[]'::json
          ) AS orders,
          COALESCE((SELECT json_agg(mi) FROM matched_items mi), '[]'::json) AS items,
          COALESCE(
            (
              SELECT json_agg(sh) FROM (
                SELECT
                  ${shipments.orderId} AS "orderId",
                  ${shipments.carrierName} AS "carrierName",
                  ${shipments.trackingNumber} AS "trackingNumber",
                  ${shipments.shippedAt} AS "shippedAt",
                  ${shipments.updatedAt} AS "updatedAt"
                FROM ${shipments}
                WHERE ${orderIdParams ? sql`${shipments.userId} = ${workspaceUserId}::uuid AND ${shipments.orderId} IN (${orderIdParams})` : sql`false`}
                ORDER BY ${shipments.updatedAt} DESC
              ) sh
            ),
            '[]'::json
          ) AS shipments,
          COALESCE(
            (
              SELECT json_agg(p) FROM (
                SELECT
                  ${products.internalSku} AS sku,
                  ${products.name} AS name,
                  ${products.description} AS description,
                  ${products.status} AS status,
                  ${products.purchasingStatus} AS "purchasingStatus",
                  ${products.purchasingStatusNote} AS "purchasingStatusNote",
                  ${products.warehouseLocation} AS "warehouseLocation",
                  ${products.updatedAt} AS "updatedAt"
                FROM ${products}
                WHERE ${products.userId} = ${workspaceUserId}::uuid
                  AND ${products.internalSku} IN (SELECT sku FROM target_skus)
              ) p
            ),
            '[]'::json
          ) AS products,
          ${includeInventory
            ? sql`COALESCE(
                (
                  SELECT json_agg(inv) FROM (
                    SELECT
                      ${inventory.sku} AS sku,
                      ${inventory.productName} AS "productName",
                      ${inventory.warehouseZone} AS "warehouseZone",
                      ${inventory.sectorCode} AS "sectorCode",
                      ${inventory.optionName} AS "optionName",
                      ${inventory.totalStock} AS "totalStock",
                      ${inventory.reservedStock} AS "reservedStock",
                      ${inventory.availableStock} AS "availableStock",
                      ${inventory.defectiveStock} AS "defectiveStock",
                      ${inventory.updatedAt} AS "updatedAt"
                    FROM ${inventory}
                    WHERE ${inventory.userId} = ${workspaceUserId}::uuid
                      AND ${inventory.sku} IN (SELECT sku FROM target_skus)
                    ORDER BY ${inventory.updatedAt} DESC
                  ) inv
                ),
                '[]'::json
              )`
            : sql`'[]'::json`} AS inventory
      `)

      return (
        Array.isArray(raw)
          ? raw
          : (raw && typeof raw === 'object' && 'rows' in raw && Array.isArray((raw as { rows: unknown }).rows))
            ? (raw as { rows: CombinedEvidenceRow[] }).rows
            : []
      )[0]
    }

    let combined: CombinedEvidenceRow | undefined
    try {
      combined = await runEvidenceQuery(true)
    } catch (error) {
      if (isUndefinedTableError(error, 'inventory')) {
        combined = await runEvidenceQuery(false)
      } else {
        throw error
      }
    }

    orderRows = combined?.orders ?? []
    itemRows = combined?.items ?? []
    shipmentRows = combined?.shipments ?? []
    productRows = combined?.products ?? []
    inventoryRows = combined?.inventory ?? []
  }

  const orderById = new Map(orderRows.map((row) => [row.id, row]))
  const itemsByOrderId = new Map<string, EvidenceItemRow[]>()
  for (const item of itemRows) {
    const list = itemsByOrderId.get(item.orderId) ?? []
    list.push(item)
    itemsByOrderId.set(item.orderId, list)
  }

  const shipmentsByOrderId = new Map<string, EvidenceShipmentRow[]>()
  for (const ship of shipmentRows) {
    const list = shipmentsByOrderId.get(ship.orderId) ?? []
    if (list.length < 5) {
      list.push(ship)
      shipmentsByOrderId.set(ship.orderId, list)
    }
  }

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
  }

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
