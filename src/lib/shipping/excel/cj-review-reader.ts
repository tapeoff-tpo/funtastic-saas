import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  carrierTemplates,
  companySettings,
  giftRules,
  inventory,
  mappingCodes,
  mappingComponents,
  marketplaceBusinessSettings,
  marketplaceConnections,
  orderItems,
  orderMemos,
  orders,
  products,
} from '@/lib/db/schema'
import { resolveMarketplaceDisplayName } from '@/lib/marketplace/collect-options'
import { parseLockedComponents } from '@/lib/orders/locked-components'
import { extractPhoneNumbers, primaryPhone, secondaryPhone } from '@/lib/orders/phone-normalize'
import { getPreMappingSetSplitComponentMeta, getPreMappingSetSplitParentMeta, hasAnySetSplit } from '@/lib/orders/pre-mapping-set-split-meta'
import { formatShippingAddress } from '@/lib/orders/shipping-address'
import { expandCjLockedItems, type LegacyCjComponentRule, type LegacyCjSkuMeta } from './cj-review-locked'
import { previewGiftRules } from './cj-review-gifts'
import type { CjReviewSnapshot } from './cj-review-pipeline'

export const MAX_CJ_REVIEW_ORDERS = 5000
export const CJ_REVIEW_QUERY_CHUNK_SIZE = 300

export type CjReviewExclusion = { orderId: string; reason: string }
export type CjReviewSelection = { snapshot: CjReviewSnapshot; excluded: CjReviewExclusion[] }

function chunkArray<T>(values: readonly T[], size = CJ_REVIEW_QUERY_CHUNK_SIZE): T[][] {
  if (values.length === 0) return []
  const chunks: T[][] = []
  for (let i = 0; i < values.length; i += size) {
    chunks.push(values.slice(i, i + size))
  }
  return chunks
}

async function queryInChunks<T, R>(
  values: readonly T[],
  loader: (chunk: T[]) => Promise<R[]>,
  size = CJ_REVIEW_QUERY_CHUNK_SIZE,
): Promise<R[]> {
  if (values.length === 0) return []
  const chunks = chunkArray(values, size)
  const results: R[] = []
  for (const chunk of chunks) {
    const rows = await loader(chunk)
    results.push(...rows)
  }
  return results
}

function readEsa009mField(metadata: unknown, key: string): string | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null
  const esa = (metadata as Record<string, unknown>).esa009m
  if (!esa || typeof esa !== 'object' || Array.isArray(esa)) return null
  const value = (esa as Record<string, unknown>)[key]
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed || null
}

function extractCjTemplateDefaults(
  templates: readonly { carrierId: string | null; name: string; columns: unknown }[],
): { senderPhone: string; senderAddress: string; adminMemo: string } {
  const cjTemplate = templates.find((t) => t.carrierId === 'cj')
    ?? templates.find((t) => /cj|대한통운/i.test(t.name))
  const defaults = { senderPhone: '', senderAddress: '', adminMemo: '' }
  if (!cjTemplate || !Array.isArray(cjTemplate.columns)) return defaults

  for (const column of cjTemplate.columns) {
    if (!column || typeof column !== 'object') continue
    const col = column as { field?: unknown; fixedValue?: unknown }
    const fixed = typeof col.fixedValue === 'string' ? col.fixedValue.trim() : ''
    if (!fixed) continue
    if (col.field === 'senderPhone' && !defaults.senderPhone) defaults.senderPhone = fixed
    if (col.field === 'senderAddress' && !defaults.senderAddress) defaults.senderAddress = fixed
    if (col.field === 'adminMemo' && !defaults.adminMemo) defaults.adminMemo = fixed
  }
  return defaults
}

function getRawMarketplaceCandidate(rawData: unknown): string | undefined {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return undefined
  const data = rawData as {
    mallName?: unknown
    empSiteName?: unknown
    SiteName?: unknown
    siteName?: unknown
  }
  for (const candidate of [data.mallName, data.empSiteName, data.SiteName, data.siteName]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  return undefined
}

function resolveSenderName(
  order: {
    marketplaceId: string
    connectionId?: string | null
    rawData?: unknown
  },
  connectionMetaById: ReadonlyMap<string, { displayName: string; systemMarketplaceName: string }>,
  businessNameByMarketplace: ReadonlyMap<string, string>,
  fallbackCompanyName?: string | null,
): string {
  const conn = order.connectionId ? connectionMetaById.get(order.connectionId) : undefined
  if (conn?.systemMarketplaceName) return conn.systemMarketplaceName
  const businessName = businessNameByMarketplace.get(order.marketplaceId)
  if (businessName) return businessName
  const rawCandidate = getRawMarketplaceCandidate(order.rawData)
  if (rawCandidate) return resolveMarketplaceDisplayName(order.marketplaceId, rawCandidate)
  if (conn?.displayName) return resolveMarketplaceDisplayName(order.marketplaceId, conn.displayName)
  if (order.marketplaceId) return resolveMarketplaceDisplayName(order.marketplaceId)
  return fallbackCompanyName?.trim() ?? ''
}

function formatCjDeliveryMessage(internalNo?: string | null, deliveryMessage?: string | null): string {
  const code = internalNo?.trim() ?? ''
  const msg = deliveryMessage?.trim() ?? ''
  if (code) return msg ? `[${code}]${msg}` : `[${code}]`
  return msg
}

function resolveRecipientSecondaryPhone(order: {
  recipientPhone?: string | null
  recipientPhone2?: string | null
  buyerPhone?: string | null
  buyerPhone2?: string | null
}): string {
  const recPrimary = primaryPhone(order.recipientPhone2, order.recipientPhone)
  const recSecondary = secondaryPhone(order.recipientPhone2, order.recipientPhone)
  if (recSecondary) return recSecondary
  const buyerDistinct = extractPhoneNumbers(order.buyerPhone2, order.buyerPhone)
    .find((phone) => phone !== recPrimary)
  if (buyerDistinct) return buyerDistinct
  return recPrimary
}

/**
 * Read a consistent, workspace-scoped snapshot using pure SELECT queries only.
 *
 * Intentionally avoids `accessMode: 'read only'` so `SET TRANSACTION ... READ ONLY`
 * is never issued on the shared `max: 1` writable connection pool.
 */
export async function classifyCjReviewOrders(workspaceUserId: string, requestedIds: readonly string[]): Promise<CjReviewSelection> {
  const ids = [...new Set(requestedIds)]
  if (!ids.length || ids.length > MAX_CJ_REVIEW_ORDERS) {
    throw new Error(`주문을 1건 이상 ${MAX_CJ_REVIEW_ORDERS.toLocaleString('ko-KR')}건 이하로 선택하세요.`)
  }
  const idSet = new Set(ids)

  return db.transaction(async (tx) => {
    const selectedUnsorted = await queryInChunks(ids, (chunk) =>
      tx.select().from(orders).where(and(eq(orders.userId, workspaceUserId), inArray(orders.id, chunk))),
    )
    if (selectedUnsorted.length !== ids.length) throw new Error('선택한 주문을 찾을 수 없습니다.')

    // Deterministic order matching requested ids for stable review fingerprints.
    const selectedById = new Map(selectedUnsorted.map((order) => [order.id, order]))
    const selected = ids.map((id) => selectedById.get(id)!).filter(Boolean)
    const selectedOrderIds = selected.map((order) => order.id)

    const items = await queryInChunks(selectedOrderIds, (chunk) =>
      tx.select().from(orderItems).where(inArray(orderItems.orderId, chunk)),
    )
    const rules = await tx.select().from(giftRules).where(and(eq(giftRules.userId, workspaceUserId), eq(giftRules.isActive, true)))
    const settings = await tx.select().from(companySettings).where(eq(companySettings.userId, workspaceUserId)).limit(1)
    const templates = await tx
      .select({
        carrierId: carrierTemplates.carrierId,
        name: carrierTemplates.name,
        columns: carrierTemplates.columns,
      })
      .from(carrierTemplates)
      .where(eq(carrierTemplates.userId, workspaceUserId))
    const businessSettings = await tx
      .select({
        marketplaceId: marketplaceBusinessSettings.marketplaceId,
        systemMarketplaceName: marketplaceBusinessSettings.systemMarketplaceName,
      })
      .from(marketplaceBusinessSettings)
      .where(eq(marketplaceBusinessSettings.userId, workspaceUserId))

    const connectionIds = [...new Set(
      selected.map((order) => order.connectionId).filter((id): id is string => typeof id === 'string' && id.length > 0),
    )]
    const connectionRows = await queryInChunks(connectionIds, (chunk) =>
      tx
        .select({
          id: marketplaceConnections.id,
          displayName: marketplaceConnections.displayName,
          metadata: marketplaceConnections.metadata,
        })
        .from(marketplaceConnections)
        .where(and(eq(marketplaceConnections.userId, workspaceUserId), inArray(marketplaceConnections.id, chunk))),
    )

    const memoRows = await queryInChunks(selectedOrderIds, (chunk) =>
      tx
        .select({
          orderId: orderMemos.orderId,
          content: orderMemos.content,
          createdAt: orderMemos.createdAt,
          id: orderMemos.id,
        })
        .from(orderMemos)
        .where(inArray(orderMemos.orderId, chunk)),
    )

    const splitParents = [...new Set(
      selected
        .map((order) => getPreMappingSetSplitComponentMeta(order.rawData)?.sourceOrderId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    )]
    const parents = await queryInChunks(splitParents, (chunk) =>
      tx.select().from(orders).where(and(eq(orders.userId, workspaceUserId), inArray(orders.id, chunk))),
    )
    const parentById = new Map(parents.map((parent) => [parent.id, parent]))

    // Load active mapping_components only for legacy locked items missing lockedComponents.
    const legacyMappingCodeIds = [...new Set(
      items
        .filter((item) => item.lockedAt && item.lockedComponents == null && item.fulfillmentCode !== 'pre-set-split' && item.lockedMappingCodeId)
        .map((item) => item.lockedMappingCodeId!)
        .filter(Boolean),
    )]
    const legacyComponentRows = await queryInChunks(legacyMappingCodeIds, (chunk) =>
      tx
        .select({
          mappingCodeId: mappingComponents.mappingCodeId,
          sku: mappingComponents.sku,
          quantity: mappingComponents.quantity,
        })
        .from(mappingComponents)
        .innerJoin(mappingCodes, eq(mappingCodes.id, mappingComponents.mappingCodeId))
        .where(and(
          eq(mappingCodes.userId, workspaceUserId),
          eq(mappingCodes.isActive, true),
          inArray(mappingComponents.mappingCodeId, chunk),
        )),
    )

    const componentsByMappingCodeId = new Map<string, LegacyCjComponentRule[]>()
    for (const row of legacyComponentRows) {
      const list = componentsByMappingCodeId.get(row.mappingCodeId) ?? []
      if (!list.some((existing) => existing.sku === row.sku && existing.quantity === row.quantity)) {
        list.push({ sku: row.sku, quantity: row.quantity })
      }
      componentsByMappingCodeId.set(row.mappingCodeId, list)
    }
    for (const list of componentsByMappingCodeId.values()) {
      list.sort((a, b) => a.sku.localeCompare(b.sku))
    }

    // Collect all candidate SKUs to enrich stock, location, and legacy names in batch.
    const allSkus = new Set<string>()
    for (const item of items) {
      if (item.lockedAt && item.lockedComponents != null) {
        const snapshot = parseLockedComponents(item.lockedComponents)
        if (snapshot) {
          for (const component of snapshot.components) {
            if (component.sku.trim()) allSkus.add(component.sku.trim())
          }
        }
      }
      if (item.lockedSku?.trim()) allSkus.add(item.lockedSku.trim())
      if (item.fulfillmentCode === 'gift' && item.sku?.trim()) allSkus.add(item.sku.trim())
    }
    for (const list of componentsByMappingCodeId.values()) {
      for (const component of list) {
        if (component.sku.trim()) allSkus.add(component.sku.trim())
      }
    }

    const skuList = [...allSkus].sort()
    const inventoryRows = skuList.length > 0
      ? await queryInChunks(skuList, (chunk) =>
          tx
            .select({
              sku: inventory.sku,
              stock: sql<number>`COALESCE(SUM(${inventory.availableStock}), 0)::int`,
              sectorCode: sql<string | null>`MAX(NULLIF(TRIM(${inventory.sectorCode}), ''))`,
              productName: sql<string | null>`MAX(NULLIF(TRIM(${inventory.productName}), ''))`,
              optionName: sql<string | null>`MAX(NULLIF(TRIM(${inventory.optionName}), ''))`,
            })
            .from(inventory)
            .where(and(eq(inventory.userId, workspaceUserId), inArray(inventory.sku, chunk)))
            .groupBy(inventory.sku),
        )
      : []
    const productRows = skuList.length > 0
      ? await queryInChunks(skuList, (chunk) =>
          tx
            .select({
              sku: products.internalSku,
              name: products.name,
              metadata: products.metadata,
            })
            .from(products)
            .where(and(eq(products.userId, workspaceUserId), inArray(products.internalSku, chunk))),
        )
      : []

    const invBySku = new Map(inventoryRows.map((row) => [row.sku, row]))
    const prodBySku = new Map(productRows.map((row) => [row.sku, row]))
    const skuMeta = new Map<string, LegacyCjSkuMeta>()
    for (const sku of skuList) {
      const inv = invBySku.get(sku)
      const prod = prodBySku.get(sku)
      const esaLocation = readEsa009mField(prod?.metadata, '한국창고기준 위치')
      const esaOption = readEsa009mField(prod?.metadata, '규격정보')
      skuMeta.set(sku, {
        productName: inv?.productName ?? prod?.name ?? null,
        optionName: inv?.optionName ?? esaOption ?? null,
        currentStock: inv ? Number(inv.stock) : undefined,
        pickingLocation: inv?.sectorCode ?? esaLocation ?? null,
      })
    }

    const cjTemplateDefaults = extractCjTemplateDefaults(templates)
    const senderPhone = settings[0]?.phone?.trim() || cjTemplateDefaults.senderPhone || ''
    const senderAddress = settings[0]?.address?.trim() || cjTemplateDefaults.senderAddress || ''

    const businessNameByMarketplace = new Map<string, string>()
    for (const row of businessSettings) {
      const name = row.systemMarketplaceName?.trim()
      if (name) businessNameByMarketplace.set(row.marketplaceId, name)
    }

    const connectionMetaById = new Map<string, { displayName: string; systemMarketplaceName: string }>()
    for (const conn of connectionRows) {
      const sysName = typeof conn.metadata?.systemMarketplaceName === 'string'
        ? conn.metadata.systemMarketplaceName.trim()
        : ''
      connectionMetaById.set(conn.id, {
        displayName: conn.displayName?.trim() ?? '',
        systemMarketplaceName: sysName,
      })
    }

    const memosByOrderId = new Map<string, Array<{ content: string; createdAt: Date | string | null; id: string }>>()
    for (const memo of memoRows) {
      const content = memo.content?.trim()
      if (!content) continue
      const list = memosByOrderId.get(memo.orderId) ?? []
      list.push({ content, createdAt: memo.createdAt, id: memo.id })
      memosByOrderId.set(memo.orderId, list)
    }
    const adminMemoByOrderId = new Map<string, string>()
    for (const [orderId, list] of memosByOrderId) {
      list.sort((a, b) => {
        const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0
        const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0
        return ta - tb || a.id.localeCompare(b.id)
      })
      const unique = [...new Set(list.map((entry) => entry.content))]
      if (unique.length > 0) adminMemoByOrderId.set(orderId, unique.join(' / '))
    }

    const itemsByOrderId = new Map<string, typeof items>()
    for (const item of items) {
      const list = itemsByOrderId.get(item.orderId) ?? []
      list.push(item)
      itemsByOrderId.set(item.orderId, list)
    }
    for (const list of itemsByOrderId.values()) {
      list.sort((a, b) => String(a.id ?? '').localeCompare(String(b.id ?? '')))
    }

    const legacyContext = { componentsByMappingCodeId, skuMeta }
    const result: CjReviewSnapshot['orders'][number][] = []
    const excluded: CjReviewExclusion[] = []

    for (const order of selected) {
      const component = getPreMappingSetSplitComponentMeta(order.rawData)
      const parent = component ? parentById.get(component.sourceOrderId) : undefined
      const parentMeta = parent ? getPreMappingSetSplitParentMeta(parent.rawData) : null
      const completeSplit = Boolean(
        component && parent?.isHeld && parentMeta && Array.isArray(parentMeta.childOrderIds) &&
        parentMeta.childOrderIds.length > 1 && new Set(parentMeta.childOrderIds).size === parentMeta.childOrderIds.length &&
        parentMeta.childOrderIds.includes(order.id) && parentMeta.childOrderIds.every((id) => idSet.has(id)) &&
        parentMeta.childOrderIds.every((id) => {
          const sibling = selectedById.get(id)
          const meta = sibling && getPreMappingSetSplitComponentMeta(sibling.rawData)
          return sibling?.status === 'new' && !sibling.isHeld && meta?.sourceOrderId === component.sourceOrderId
        }),
      )
      if (order.status !== 'new' || order.isHeld || (hasAnySetSplit(order.rawData) && !completeSplit)) {
        excluded.push({ orderId: order.id, reason: '보류 또는 세트 분리 주문은 아직 검토 파일을 생성할 수 없습니다.' })
        continue
      }

      const orderItemList = itemsByOrderId.get(order.id) ?? []
      let components: ReturnType<typeof expandCjLockedItems>
      try {
        components = expandCjLockedItems({
          orderId: order.id,
          marketplaceOrderId: order.marketplaceOrderId,
          recipientName: order.recipientName ?? '',
          recipientPhone: primaryPhone(order.recipientPhone2, order.recipientPhone),
          recipientPhone2: resolveRecipientSecondaryPhone(order),
          recipientAddress: formatShippingAddress(order.shippingAddress),
          deliveryMessage: formatCjDeliveryMessage(order.internalNo, order.deliveryMessage),
          senderName: resolveSenderName(order, connectionMetaById, businessNameByMarketplace, settings[0]?.companyName),
          senderPhone,
          senderAddress,
          adminMemo: adminMemoByOrderId.get(order.id) || cjTemplateDefaults.adminMemo || '',
        }, orderItemList, legacyContext)
      } catch {
        excluded.push({ orderId: order.id, reason: '확정 구성품 기록을 확인할 수 없습니다.' })
        continue
      }

      // An unpersisted gift would be absent from subsequent shipping and inventory operations.
      if (previewGiftRules(order.marketplaceId, orderItemList, components.map((row) => row.internalSku!), rules).length) {
        excluded.push({ orderId: order.id, reason: '사은품 적용이 필요한 주문입니다. 주문 화면에서 사은품을 먼저 적용하세요.' })
        continue
      }
      result.push({ marketplaceId: order.marketplaceId, status: 'new', items: orderItemList, components })
    }

    // A set must never be partially exported when any sibling fails validation.
    const excludedIds = new Set(excluded.map((entry) => entry.orderId))
    const cascadeExcludedIds = new Set<string>()
    for (const parent of parents) {
      const children = getPreMappingSetSplitParentMeta(parent.rawData)?.childOrderIds
      if (!Array.isArray(children) || !children.some((id) => excludedIds.has(id))) continue
      for (const id of children) {
        if (!excludedIds.has(id)) {
          cascadeExcludedIds.add(id)
          excludedIds.add(id)
        }
      }
    }
    if (cascadeExcludedIds.size > 0) {
      const filteredResult: CjReviewSnapshot['orders'][number][] = []
      for (const entry of result) {
        const orderId = entry.components[0]?.orderId
        if (orderId && cascadeExcludedIds.has(orderId)) {
          excluded.push({ orderId, reason: '같은 세트의 다른 구성품을 확인할 수 없어 전체 세트를 제외했습니다.' })
        } else {
          filteredResult.push(entry)
        }
      }
      return { snapshot: { orders: filteredResult, activeGiftRules: [], giftProducts: new Map() }, excluded }
    }

    return { snapshot: { orders: result, activeGiftRules: [], giftProducts: new Map() }, excluded }
  }, { isolationLevel: 'repeatable read' })
}

/** Strict compatibility wrapper: never silently omit selected orders. */
export async function readCjReviewSnapshot(workspaceUserId: string, requestedIds: readonly string[]): Promise<CjReviewSnapshot> {
  const result = await classifyCjReviewOrders(workspaceUserId, requestedIds)
  if (result.excluded.length) throw new Error(result.excluded[0].reason)
  return result.snapshot
}
