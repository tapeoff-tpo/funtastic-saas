import { createHash } from 'node:crypto'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  inventory,
  mappingCodes,
  mappingComponents,
  mappingSources,
  orderItems,
  orders,
  products,
  productVariants,
  shipmentGroupOrders,
  shipmentGroups,
} from '@/lib/db/schema'
import { logOrderChanges } from './change-log'
import { generateInternalNo } from './internal-no'
import {
  derivePrimaryMarketplaceProductId,
  getMarketplaceDisplayName,
} from './manual-mapping'
import {
  getRawMappingCandidateIdsForItem,
  isIgnoredMappingCandidate,
  lookupCompatibleMappingRef,
  stripMappingTextWrapper,
  type MappingSource,
} from './mapping-match'

import {
  PRE_MAPPING_SET_COMP_PREFIX,
  PRE_MAPPING_SET_FULFILLMENT_CODE,
  getPreMappingSetHoldMeta,
  getPreMappingSetSplitComponentMeta,
  getPreMappingSetSplitParentMeta,
  hasAnySetSplit,
  hasPreMappingSetSplit,
  isPreMappingSetComponent,
  isPreMappingSetHeld,
  isPreMappingSetSourceParent,
  isSetComponentProductKey,
  looksLikeSetProduct,
  type PreMappingSetDefinitionSource,
  type PreMappingSetHoldMeta,
  type PreMappingSetSplitComponentMeta,
  type PreMappingSetSplitParentMeta,
} from './pre-mapping-set-split-meta'

export {
  PRE_MAPPING_SET_COMP_PREFIX,
  PRE_MAPPING_SET_FULFILLMENT_CODE,
  getPreMappingSetHoldMeta,
  getPreMappingSetSplitComponentMeta,
  getPreMappingSetSplitParentMeta,
  hasAnySetSplit,
  hasPreMappingSetSplit,
  isPreMappingSetComponent,
  isPreMappingSetHeld,
  isPreMappingSetSourceParent,
  isSetComponentProductKey,
  looksLikeSetProduct,
  type PreMappingSetDefinitionSource,
  type PreMappingSetHoldMeta,
  type PreMappingSetSplitComponentMeta,
  type PreMappingSetSplitParentMeta,
}

const PARENT_RAW_MAPPING_KEYS_TO_STRIP = new Set([
  'optionManageCode',
  'productId',
  'originalProductId',
  'sellerProductCode',
  'itemKey',
  'itemCode',
  'vendorItemCode',
  'affiliateItemCode',
  'productCode',
  'goodsCode',
  'goodsNo',
  'itemNo',
  'originProductNo',
  'sellerItemCode',
  'marketplaceProductId',
  'marketplaceItemId',
  'optionCode',
  'sabangnetProductCode',
  'sabangnetProductName',
  'productOrders',
  'originalData',
  'products',
  'orderLines',
  'item',
  'itemSplit',
  'preMappingSetHold',
  'preMappingSetSplit',
  'setSplit',
])

export interface PreMappingSetComponentInput {
  componentName: string
  optionText?: string | null
  unitQuantity: number
  skuHint?: string | null
}

export interface NormalizedSetComponentInput {
  componentName: string
  optionText: string | null
  unitQuantity: number
  skuHint: string | null
}

export interface ExistingSetTemplateView {
  source: 'existing-mapping-code' | 'previous-split'
  id: string
  code: string | null
  name: string
  matchReason: string
  components: Array<{
    componentName: string
    optionText: string | null
    unitQuantity: number
    skuHint: string | null
  }>
}

export interface PreMappingSetSplitPreviewRow {
  index: number
  componentName: string
  optionText: string | null
  unitQuantity: number
  setQuantity: number
  expandedQuantity: number
  skuHint: string | null
  skuHintValid: boolean | null
  skuHintProductName: string | null
  skuHintOptionName: string | null
  componentProductKey: string
  existingRuleCode: string | null
}

export interface PreMappingSetSplitPreviewResult {
  canSplit: boolean
  blockingCode:
    | 'already_split'
    | 'split_component_cannot_resplit'
    | 'already_mapped'
    | 'invalid_status'
    | 'invalid_components'
    | 'multiple_source_items'
    | null
  blockingReason: string | null
  order: {
    orderId: string
    orderItemId: string
    marketplaceId: string
    marketplaceName: string
    marketplaceOrderId: string
    productName: string
    optionText: string | null
    quantity: number
    derivedProductId: string
    isHeldUnconfirmedSet: boolean
    holdReason: string | null
    isAlreadySplit: boolean
  }
  existingSetTemplates: ExistingSetTemplateView[]
  previewRows: PreMappingSetSplitPreviewRow[]
  totalExpandedQuantity: number
  validationErrors: string[]
}

export interface PreMappingSetSplitCommitResult {
  ok: true
  sourceOrderId: string
  sourceOrderItemId: string
  sourceMarketplaceOrderId: string
  sourceProductName: string
  sourceOptionText: string | null
  sourceSetQuantity: number
  shipmentGroupId: string
  children: Array<{
    orderId: string
    orderItemId: string
    partIndex: number
    componentName: string
    optionText: string | null
    unitQuantity: number
    expandedQuantity: number
    skuHint: string | null
    componentProductKey: string
  }>
}

export interface PreMappingSetHoldResult {
  ok: true
  orderId: string
  marketplaceOrderId: string
  status: 'held' | 'released'
  reason: string | null
}

export class PreMappingSetSplitError extends Error {
  status: 400 | 404 | 409
  code: string

  constructor(status: 400 | 404 | 409, code: string, message: string) {
    super(message)
    this.name = 'PreMappingSetSplitError'
    this.status = status
    this.code = code
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const stripped = stripMappingTextWrapper(value)
  return stripped || null
}

function normalizeComponentIdentity(value: string): string {
  return stripMappingTextWrapper(value).replace(/\s+/g, ' ').trim().toLowerCase()
}

/**
 * Generates a deterministic, reusable marketplaceProductId for a split component.
 * Deliberately contains NO hyphen (`-`) so it never collides with `MAPPING_SEPARATOR`
 * product-level (`opt=""`) prefix rules or order-number patterns.
 */
export function deriveSetComponentProductKey(
  marketplaceId: string,
  baseSetProductId: string,
  componentName: string,
): string {
  const normalizedMarket = marketplaceId.trim().toLowerCase()
  const normalizedBase = baseSetProductId.trim().toUpperCase() || 'NOBASE'
  const normalizedComponent = normalizeComponentIdentity(componentName)
  const digest = createHash('sha1')
    .update(`${normalizedMarket}\0${normalizedBase}\0${normalizedComponent}`)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase()
  const baseSlug = normalizedBase.replace(/[^A-Z0-9]/g, '').slice(0, 16)
  return baseSlug
    ? `${PRE_MAPPING_SET_COMP_PREFIX}${baseSlug}_${digest}`
    : `${PRE_MAPPING_SET_COMP_PREFIX}${digest}`
}

export function normalizeSetSplitComponents(
  components: PreMappingSetComponentInput[] | undefined,
): { normalized: NormalizedSetComponentInput[]; errors: string[] } {
  if (!Array.isArray(components) || components.length === 0) {
    return {
      normalized: [],
      errors: ['세트 구성품을 1개 이상 입력해 주세요.'],
    }
  }

  const errors: string[] = []
  const normalized: NormalizedSetComponentInput[] = []
  const seenKeys = new Set<string>()

  components.forEach((raw, idx) => {
    const rowLabel = `구성품 #${idx + 1}`
    const componentName = cleanText(raw.componentName) ?? ''
    const optionText = cleanText(raw.optionText)
    const skuHint = cleanText(raw.skuHint)
    const unitQuantity = Number(raw.unitQuantity)

    if (!componentName) {
      errors.push(`${rowLabel}: 구성품명을 입력해 주세요.`)
      return
    }
    if (componentName.length > 200) {
      errors.push(`${rowLabel}: 구성품명은 200자 이하로 입력해 주세요.`)
      return
    }
    if (!Number.isInteger(unitQuantity) || unitQuantity < 1 || unitQuantity > 10000) {
      errors.push(`${rowLabel}(${componentName}): 세트당 단위수량은 1 이상의 정수여야 합니다.`)
      return
    }
    if (skuHint && skuHint.length > 100) {
      errors.push(`${rowLabel}(${componentName}): SKU 힌트는 100자 이하로 입력해 주세요.`)
      return
    }

    const dedupeKey = `${normalizeComponentIdentity(componentName)}\0${normalizeComponentIdentity(optionText ?? '')}`
    if (seenKeys.has(dedupeKey)) {
      errors.push(`${rowLabel}(${componentName}${optionText ? ` / ${optionText}` : ''}): 동일한 구성품이 중복되었습니다. 단위수량을 합산해 주세요.`)
      return
    }
    seenKeys.add(dedupeKey)

    normalized.push({
      componentName,
      optionText,
      unitQuantity,
      skuHint,
    })
  })

  if (errors.length === 0) {
    const isValidSetSplit = normalized.length >= 2
      || (normalized.length === 1 && normalized[0].unitQuantity >= 2)
    if (!isValidSetSplit) {
      errors.push('세트 분리는 구성품 2종 이상이거나 세트당 단위수량 2개 이상이어야 합니다. 단품(1종 × 1개)은 바로 수동 매핑을 이용해 주세요.')
    }
  }

  return { normalized, errors }
}

/**
 * Removes parent mapping candidate keys from child rawData so a split component
 * never accidentally inherits the parent set's mapping rule and double-expands.
 */
export function sanitizeChildRawDataForComponent(
  parentRawData: unknown,
  splitMeta: PreMappingSetSplitComponentMeta,
): Record<string, unknown> {
  const source = asRecord(parentRawData) ?? {}
  const cleaned: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(source)) {
    if (PARENT_RAW_MAPPING_KEYS_TO_STRIP.has(key)) continue
    cleaned[key] = value
  }

  cleaned.setSplit = {
    mode: 'pre-mapping',
    role: 'component',
    splitAt: splitMeta.splitAt,
    sourceOrderId: splitMeta.sourceOrderId,
    originalOrderId: splitMeta.sourceOrderId,
    totalParts: splitMeta.totalComponents,
    partIndex: splitMeta.partIndex,
  }
  cleaned.preMappingSetSplit = splitMeta

  return cleaned
}

async function loadSkuDetails(
  userId: string,
  skus: string[],
): Promise<Map<string, { productName: string | null; optionName: string | null }>> {
  const uniqueSkus = Array.from(new Set(skus.map((sku) => sku.trim()).filter(Boolean)))
  const result = new Map<string, { productName: string | null; optionName: string | null }>()
  if (uniqueSkus.length === 0) return result

  const [invRows, variantRows, productRows] = await Promise.all([
    db
      .select({
        sku: inventory.sku,
        productName: sql<string | null>`MAX(${inventory.productName})`,
        optionName: sql<string | null>`MAX(${inventory.optionName})`,
      })
      .from(inventory)
      .where(and(eq(inventory.userId, userId), inArray(inventory.sku, uniqueSkus)))
      .groupBy(inventory.sku),
    db
      .select({
        sku: productVariants.sku,
        productName: products.name,
        optionName: productVariants.optionName,
      })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(and(eq(products.userId, userId), inArray(productVariants.sku, uniqueSkus))),
    db
      .select({
        sku: products.internalSku,
        productName: products.name,
      })
      .from(products)
      .where(and(eq(products.userId, userId), inArray(products.internalSku, uniqueSkus))),
  ])

  for (const row of invRows) {
    result.set(row.sku.trim(), { productName: row.productName, optionName: row.optionName })
  }
  for (const row of variantRows) {
    const sku = row.sku.trim()
    const current = result.get(sku)
    result.set(sku, {
      productName: current?.productName ?? row.productName,
      optionName: current?.optionName ?? row.optionName ?? null,
    })
  }
  for (const row of productRows) {
    const sku = row.sku.trim()
    const current = result.get(sku)
    result.set(sku, {
      productName: current?.productName ?? row.productName,
      optionName: current?.optionName ?? null,
    })
  }

  return result
}

async function findExistingSetTemplates(
  userId: string,
  order: {
    marketplaceId: string
    rawData: unknown
  },
  item: {
    marketplaceItemId: string | null
    sku: string | null
    productName: string
    optionText: string | null
  },
  derivedProductId: string,
  searchQuery?: string | null,
): Promise<ExistingSetTemplateView[]> {
  const templates: ExistingSetTemplateView[] = []
  const seenTemplateIds = new Set<string>()

  // 1) Previously confirmed pre-mapping set split with the same marketplace + productId or product name
  const previousParentRows = await db
    .select({
      id: orders.id,
      marketplaceOrderId: orders.marketplaceOrderId,
      marketplaceId: orders.marketplaceId,
      rawData: orders.rawData,
      itemProductName: orderItems.productName,
      itemMarketplaceItemId: orderItems.marketplaceItemId,
      itemSku: orderItems.sku,
    })
    .from(orders)
    .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
    .where(and(
      eq(orders.userId, userId),
      sql`${orders.rawData}->'preMappingSetSplit'->>'role' = 'source-parent'`,
    ))
    .orderBy(desc(orders.updatedAt))
    .limit(40)

  const normalizedTargetName = normalizeComponentIdentity(item.productName)
  for (const prev of previousParentRows) {
    const meta = getPreMappingSetSplitParentMeta(prev.rawData)
    if (!meta || !Array.isArray(meta.components) || meta.components.length === 0) continue

    const prevProductId = derivePrimaryMarketplaceProductId({
      marketplaceId: prev.marketplaceId,
      marketplaceItemId: prev.itemMarketplaceItemId,
      sku: prev.itemSku,
      rawData: prev.rawData,
    })
    const sameKey = prev.marketplaceId === order.marketplaceId
      && Boolean(derivedProductId)
      && prevProductId === derivedProductId
    const sameName = normalizeComponentIdentity(prev.itemProductName) === normalizedTargetName
    const matchesSearch = Boolean(searchQuery?.trim())
      && prev.itemProductName.toLowerCase().includes(searchQuery!.trim().toLowerCase())

    if (!sameKey && !sameName && !matchesSearch) continue

    const sig = `prev:${meta.components.map((c) => `${c.componentName}|${c.optionText ?? ''}|${c.unitQuantity}|${c.skuHint ?? ''}`).join(';')}`
    if (seenTemplateIds.has(sig)) continue
    seenTemplateIds.add(sig)

    templates.push({
      source: 'previous-split',
      id: prev.id,
      code: null,
      name: `${prev.itemProductName} (이전 분리 확정)`,
      matchReason: sameKey
        ? `동일 마켓 상품코드(${derivedProductId}) 이전 세트 분리 이력`
        : sameName
          ? '동일 상품명 이전 세트 분리 이력'
          : '이전 세트 분리 검색 일치',
      components: meta.components.map((c) => ({
        componentName: c.componentName,
        optionText: c.optionText ?? null,
        unitQuantity: c.unitQuantity,
        skuHint: c.skuHint ?? null,
      })),
    })
  }

  // 2) Existing active multi-component (or multi-qty) mapping_codes matching this order or searchQuery
  const candidateIds = Array.from(new Set(
    [item.marketplaceItemId, item.sku, derivedProductId, ...getRawMappingCandidateIdsForItem(order.rawData, item.marketplaceItemId)]
      .map((id) => id?.trim())
      .filter((id): id is string => Boolean(id))
      .filter((id) => !isIgnoredMappingCandidate(order.marketplaceId, id)),
  ))

  const matchedCodeIds = new Set<string>()
  const matchReasonByCodeId = new Map<string, string>()

  if (candidateIds.length > 0) {
    const sourceRows = await db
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
      .where(and(
        eq(mappingSources.userId, userId),
        eq(mappingCodes.isActive, true),
        inArray(mappingSources.marketplaceProductId, candidateIds),
      ))
      .limit(50)

    const lookupSources: MappingSource[] = sourceRows.map((row) => ({
      marketplaceId: row.marketplaceId,
      marketplaceProductId: row.marketplaceProductId,
      marketplaceOptionId: row.marketplaceOptionId,
      productNameSnapshot: row.productNameSnapshot,
      optionNameSnapshot: row.optionNameSnapshot,
      ref: row.mappingCodeId,
    }))

    const exactHit = lookupCompatibleMappingRef(
      lookupSources,
      order.marketplaceId,
      candidateIds,
      item.optionText,
      item.productName,
    )
    if (exactHit) {
      matchedCodeIds.add(exactHit)
      matchReasonByCodeId.set(exactHit, '기존 매핑코드 정확 일치')
    }
    for (const row of sourceRows) {
      if (!matchedCodeIds.has(row.mappingCodeId)) {
        matchedCodeIds.add(row.mappingCodeId)
        matchReasonByCodeId.set(
          row.mappingCodeId,
          row.marketplaceId === order.marketplaceId
            ? '동일 마켓 상품코드 기존 매핑코드'
            : `타 마켓(${row.marketplaceId}) 동일 상품코드 기존 매핑코드`,
        )
      }
    }
  }

  const trimmedQuery = searchQuery?.trim()
  if (trimmedQuery) {
    const pattern = `%${trimmedQuery}%`
    const searchedCodes = await db
      .select({ id: mappingCodes.id })
      .from(mappingCodes)
      .where(and(
        eq(mappingCodes.userId, userId),
        eq(mappingCodes.isActive, true),
        sql`(${mappingCodes.code} ILIKE ${pattern} OR ${mappingCodes.name} ILIKE ${pattern})`,
      ))
      .orderBy(desc(mappingCodes.updatedAt))
      .limit(20)

    for (const row of searchedCodes) {
      if (!matchedCodeIds.has(row.id)) {
        matchedCodeIds.add(row.id)
        matchReasonByCodeId.set(row.id, `매핑코드 검색("${trimmedQuery}")`)
      }
    }
  }

  if (matchedCodeIds.size > 0) {
    const codeIds = [...matchedCodeIds]
    const [codeRows, compRows] = await Promise.all([
      db
        .select({ id: mappingCodes.id, code: mappingCodes.code, name: mappingCodes.name })
        .from(mappingCodes)
        .where(and(eq(mappingCodes.userId, userId), inArray(mappingCodes.id, codeIds))),
      db
        .select({
          mappingCodeId: mappingComponents.mappingCodeId,
          sku: mappingComponents.sku,
          quantity: mappingComponents.quantity,
        })
        .from(mappingComponents)
        .where(and(eq(mappingComponents.userId, userId), inArray(mappingComponents.mappingCodeId, codeIds))),
    ])

    const allSkus = compRows.map((c) => c.sku)
    const skuDetails = await loadSkuDetails(userId, allSkus)

    const compsByCode = new Map<string, typeof compRows>()
    for (const row of compRows) {
      const list = compsByCode.get(row.mappingCodeId) ?? []
      list.push(row)
      compsByCode.set(row.mappingCodeId, list)
    }

    for (const codeRow of codeRows) {
      const comps = compsByCode.get(codeRow.id) ?? []
      const isSetRecipe = comps.length >= 2 || (comps.length === 1 && comps[0].quantity >= 2)
      if (!isSetRecipe) continue

      const key = `code:${codeRow.id}`
      if (seenTemplateIds.has(key)) continue
      seenTemplateIds.add(key)

      templates.push({
        source: 'existing-mapping-code',
        id: codeRow.id,
        code: codeRow.code,
        name: codeRow.name,
        matchReason: matchReasonByCodeId.get(codeRow.id) ?? '기존 확정 세트 매핑코드',
        components: comps.map((c) => {
          const info = skuDetails.get(c.sku.trim())
          return {
            componentName: info?.productName?.trim() || c.sku.trim(),
            optionText: info?.optionName?.trim() || null,
            unitQuantity: c.quantity,
            skuHint: c.sku.trim(),
          }
        }),
      })
    }
  }

  return templates.slice(0, 12)
}

export async function previewPreMappingSetSplit(
  userId: string,
  input: {
    orderId: string
    orderItemId?: string | null
    components?: PreMappingSetComponentInput[]
    searchQuery?: string | null
  },
): Promise<PreMappingSetSplitPreviewResult> {
  const [order] = await db
    .select({
      id: orders.id,
      marketplaceId: orders.marketplaceId,
      marketplaceOrderId: orders.marketplaceOrderId,
      status: orders.status,
      mappedAt: orders.mappedAt,
      rawData: orders.rawData,
    })
    .from(orders)
    .where(and(eq(orders.id, input.orderId), eq(orders.userId, userId)))
    .limit(1)

  if (!order) {
    throw new PreMappingSetSplitError(404, 'order_not_found', '대상 주문을 찾을 수 없습니다.')
  }

  const items = await db
    .select({
      id: orderItems.id,
      marketplaceItemId: orderItems.marketplaceItemId,
      sku: orderItems.sku,
      productName: orderItems.productName,
      optionText: orderItems.optionText,
      quantity: orderItems.quantity,
      lockedAt: orderItems.lockedAt,
      lockedSku: orderItems.lockedSku,
      lockedMappingCodeId: orderItems.lockedMappingCodeId,
      lockedMappingCode: orderItems.lockedMappingCode,
      lockedByUserId: orderItems.lockedByUserId,
      lockedQuantity: orderItems.lockedQuantity,
      lockedProductName: orderItems.lockedProductName,
      lockedOptionName: orderItems.lockedOptionName,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, order.id))

  const targetItem = input.orderItemId
    ? items.find((item) => item.id === input.orderItemId)
    : items[0]

  if (!targetItem) {
    throw new PreMappingSetSplitError(404, 'order_item_not_found', '대상 주문 품목을 찾을 수 없습니다.')
  }

  const derivedProductId = derivePrimaryMarketplaceProductId({
    marketplaceId: order.marketplaceId,
    marketplaceItemId: targetItem.marketplaceItemId,
    sku: targetItem.sku,
    rawData: order.rawData,
  })

  const holdMeta = getPreMappingSetHoldMeta(order.rawData)
  const isHeldUnconfirmedSet = isPreMappingSetHeld(order.rawData)
  const isAlreadySplit = hasAnySetSplit(order.rawData)

  let blockingCode: PreMappingSetSplitPreviewResult['blockingCode'] = null
  let blockingReason: string | null = null

  if (isPreMappingSetComponent(order.rawData)) {
    blockingCode = 'split_component_cannot_resplit'
    blockingReason = '이미 세트 분리로 생성된 구성품 주문은 다시 세트 분리할 수 없습니다.'
  } else if (isAlreadySplit) {
    blockingCode = 'already_split'
    blockingReason = '이미 세트 분리된 주문입니다. 중복 전개를 방지하기 위해 재분리가 차단됩니다.'
  } else if (order.status !== 'new') {
    blockingCode = 'invalid_status'
    blockingReason = `신규(new) 상태 주문만 매핑 전 세트 분리가 가능합니다. (현재 상태: ${order.status})`
  } else if (order.mappedAt || items.some((item) => item.lockedAt || item.lockedSku || item.lockedMappingCodeId || item.lockedMappingCode || item.lockedByUserId || item.lockedQuantity != null || item.lockedProductName || item.lockedOptionName)) {
    blockingCode = 'already_mapped'
    blockingReason = '이미 매핑 완료(잠금)된 주문은 매핑 전 세트 분리 대상이 아닙니다.'
  } else if (items.length !== 1) {
    blockingCode = 'multiple_source_items'
    blockingReason = '여러 원본 품목이 있는 주문은 안전하게 세트 분리할 수 없습니다.'
  }

  const existingSetTemplates = await findExistingSetTemplates(
    userId,
    order,
    targetItem,
    derivedProductId,
    input.searchQuery,
  )

  const hasComponentInput = Array.isArray(input.components) && input.components.length > 0
  const { normalized, errors: validationErrors } = hasComponentInput
    ? normalizeSetSplitComponents(input.components)
    : { normalized: [], errors: [] }

  const skuHints = normalized
    .map((c) => c.skuHint)
    .filter((sku): sku is string => Boolean(sku))
  const skuDetails = await loadSkuDetails(userId, skuHints)

  const previewKeys = normalized.map((c) =>
    deriveSetComponentProductKey(order.marketplaceId, derivedProductId || targetItem.productName, c.componentName),
  )

  const existingComponentSources = previewKeys.length > 0
    ? await db
        .select({
          marketplaceProductId: mappingSources.marketplaceProductId,
          marketplaceOptionId: mappingSources.marketplaceOptionId,
          code: mappingCodes.code,
        })
        .from(mappingSources)
        .innerJoin(mappingCodes, eq(mappingCodes.id, mappingSources.mappingCodeId))
        .where(and(
          eq(mappingSources.userId, userId),
          eq(mappingSources.marketplaceId, order.marketplaceId),
          eq(mappingCodes.isActive, true),
          inArray(mappingSources.marketplaceProductId, previewKeys),
        ))
    : []

  const existingCodeByKey = new Map<string, string>()
  for (const src of existingComponentSources) {
    existingCodeByKey.set(`${src.marketplaceProductId}\0${src.marketplaceOptionId}`, src.code)
  }

  const setQuantity = Math.max(1, targetItem.quantity)
  const previewRows: PreMappingSetSplitPreviewRow[] = normalized.map((component, idx) => {
    const componentProductKey = previewKeys[idx]
    const expectedOptionKey = component.optionText?.slice(0, 100) || '__exact__'
    const existingRuleCode = existingCodeByKey.get(`${componentProductKey}\0${expectedOptionKey}`) ?? null
    const skuInfo = component.skuHint ? skuDetails.get(component.skuHint) : undefined

    return {
      index: idx + 1,
      componentName: component.componentName,
      optionText: component.optionText,
      unitQuantity: component.unitQuantity,
      setQuantity,
      expandedQuantity: component.unitQuantity * setQuantity,
      skuHint: component.skuHint,
      skuHintValid: component.skuHint ? Boolean(skuInfo) : null,
      skuHintProductName: skuInfo?.productName ?? null,
      skuHintOptionName: skuInfo?.optionName ?? null,
      componentProductKey,
      existingRuleCode,
    }
  })

  if (!blockingCode && hasComponentInput && validationErrors.length > 0) {
    blockingCode = 'invalid_components'
    blockingReason = validationErrors[0]
  }

  const canSplit = !blockingCode && previewRows.length > 0 && validationErrors.length === 0

  return {
    canSplit,
    blockingCode,
    blockingReason,
    order: {
      orderId: order.id,
      orderItemId: targetItem.id,
      marketplaceId: order.marketplaceId,
      marketplaceName: getMarketplaceDisplayName(order.marketplaceId, order.rawData),
      marketplaceOrderId: order.marketplaceOrderId,
      productName: targetItem.productName,
      optionText: targetItem.optionText,
      quantity: setQuantity,
      derivedProductId,
      isHeldUnconfirmedSet,
      holdReason: isHeldUnconfirmedSet ? (holdMeta?.reason ?? '구성품 미확정') : null,
      isAlreadySplit,
    },
    existingSetTemplates,
    previewRows,
    totalExpandedQuantity: previewRows.reduce((sum, row) => sum + row.expandedQuantity, 0),
    validationErrors,
  }
}

export async function commitPreMappingSetSplit(
  userId: string,
  actorUserId: string,
  input: {
    orderId: string
    orderItemId?: string | null
    definitionSource?: PreMappingSetDefinitionSource
    sourceMappingCodeId?: string | null
    sourceMappingCode?: string | null
    components: PreMappingSetComponentInput[]
  },
): Promise<PreMappingSetSplitCommitResult> {
  const { normalized, errors } = normalizeSetSplitComponents(input.components)
  if (errors.length > 0 || normalized.length === 0) {
    throw new PreMappingSetSplitError(400, 'invalid_components', errors[0] ?? '세트 구성품 정보가 올바르지 않습니다.')
  }

  const now = new Date()
  const definitionSource: PreMappingSetDefinitionSource = input.definitionSource ?? 'manual'

  const committed = await db.transaction(async (tx) => {
    // Row-level lock on the source order prevents concurrent double-split race conditions
    const lockedRows = await tx.execute<{ id: string }>(sql`
      SELECT id FROM orders
      WHERE id = ${input.orderId}::uuid
        AND user_id = ${userId}::uuid
      FOR UPDATE
    `)
    const lockedList = Array.isArray(lockedRows)
      ? lockedRows
      : (lockedRows as unknown as { rows?: Array<{ id: string }> }).rows ?? []
    if (lockedList.length === 0) {
      throw new PreMappingSetSplitError(404, 'order_not_found', '대상 주문을 찾을 수 없습니다.')
    }

    const [sourceOrder] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, input.orderId), eq(orders.userId, userId)))
      .limit(1)

    if (!sourceOrder) {
      throw new PreMappingSetSplitError(404, 'order_not_found', '대상 주문을 찾을 수 없습니다.')
    }

    if (isPreMappingSetComponent(sourceOrder.rawData)) {
      throw new PreMappingSetSplitError(
        409,
        'split_component_cannot_resplit',
        '이미 세트 분리로 생성된 구성품 주문은 다시 세트 분리할 수 없습니다.',
      )
    }

    if (hasAnySetSplit(sourceOrder.rawData)) {
      throw new PreMappingSetSplitError(
        409,
        'already_split',
        '이미 세트 분리된 주문입니다. 중복 전개를 차단했습니다.',
      )
    }

    const groupKey = `${PRE_MAPPING_SET_FULFILLMENT_CODE}|${sourceOrder.id}`
    const existingGroup = await tx
      .select({ id: shipmentGroups.id })
      .from(shipmentGroups)
      .where(and(eq(shipmentGroups.userId, userId), eq(shipmentGroups.groupKey, groupKey)))
      .limit(1)

    if (existingGroup.length > 0) {
      throw new PreMappingSetSplitError(
        409,
        'already_split',
        '이미 세트 분리 그룹이 존재하는 주문입니다. 중복 전개를 차단했습니다.',
      )
    }

    if (sourceOrder.status !== 'new') {
      throw new PreMappingSetSplitError(
        409,
        'invalid_status',
        `신규(new) 상태 주문만 매핑 전 세트 분리가 가능합니다. (현재 상태: ${sourceOrder.status})`,
      )
    }

    if (sourceOrder.mappedAt) {
      throw new PreMappingSetSplitError(
        409,
        'already_mapped',
        '이미 매핑 완료된 주문은 매핑 전 세트 분리할 수 없습니다.',
      )
    }

    // Serialize with mapping/confirmation updates to the collected items. The
    // order row is locked first by both this path and apply-mappings.
    await tx.execute(sql`SELECT id FROM order_items WHERE order_id = ${sourceOrder.id}::uuid FOR UPDATE`)

    const sourceOrderItems = await tx
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, sourceOrder.id))

    if (sourceOrderItems.length !== 1) {
      throw new PreMappingSetSplitError(409, 'multiple_source_items', '여러 원본 품목이 있는 주문은 안전하게 세트 분리할 수 없습니다.')
    }

    const sourceItem = input.orderItemId
      ? sourceOrderItems.find((item) => item.id === input.orderItemId)
      : sourceOrderItems[0]

    if (!sourceItem) {
      throw new PreMappingSetSplitError(404, 'order_item_not_found', '대상 주문 품목을 찾을 수 없습니다.')
    }

    if (sourceItem.lockedAt || sourceItem.lockedSku || sourceItem.lockedMappingCodeId || sourceItem.lockedMappingCode || sourceItem.lockedByUserId || sourceItem.lockedQuantity != null || sourceItem.lockedProductName || sourceItem.lockedOptionName) {
      throw new PreMappingSetSplitError(
        409,
        'already_mapped',
        '이미 확정 잠금된 주문 품목은 매핑 전 세트 분리할 수 없습니다.',
      )
    }

    const setQuantity = Math.max(1, sourceItem.quantity)
    const derivedProductId = derivePrimaryMarketplaceProductId({
      marketplaceId: sourceOrder.marketplaceId,
      marketplaceItemId: sourceItem.marketplaceItemId,
      sku: sourceItem.sku,
      rawData: sourceOrder.rawData,
    })
    const baseKey = derivedProductId || sourceItem.productName

    const createdChildren: PreMappingSetSplitCommitResult['children'] = []
    const parentComponentSummaries: PreMappingSetSplitParentMeta['components'] = []

    for (let idx = 0; idx < normalized.length; idx += 1) {
      const comp = normalized[idx]
      const partIndex = idx + 1
      const expandedQuantity = comp.unitQuantity * setQuantity
      const componentProductKey = deriveSetComponentProductKey(
        sourceOrder.marketplaceId,
        baseKey,
        comp.componentName,
      )

      const componentMeta: PreMappingSetSplitComponentMeta = {
        version: 1,
        role: 'component',
        splitAt: now.toISOString(),
        splitByUserId: actorUserId,
        sourceOrderId: sourceOrder.id,
        sourceOrderItemId: sourceItem.id,
        sourceMarketplaceOrderId: sourceOrder.marketplaceOrderId,
        sourceProductName: sourceItem.productName,
        sourceOptionText: sourceItem.optionText,
        sourceSetQuantity: setQuantity,
        partIndex,
        totalComponents: normalized.length,
        componentName: comp.componentName,
        componentOptionText: comp.optionText,
        unitQuantity: comp.unitQuantity,
        expandedQuantity,
        skuHint: comp.skuHint,
        componentProductKey,
        definitionSource,
        sourceMappingCodeId: input.sourceMappingCodeId ?? null,
        sourceMappingCode: input.sourceMappingCode ?? null,
      }

      const childRawData = sanitizeChildRawDataForComponent(sourceOrder.rawData, componentMeta)

      const [childOrder] = await tx
        .insert(orders)
        .values({
          internalNo: generateInternalNo(),
          userId: sourceOrder.userId,
          connectionId: sourceOrder.connectionId,
          marketplaceId: sourceOrder.marketplaceId,
          marketplaceOrderId: sourceOrder.marketplaceOrderId,
          status: 'new',
          previousStatus: null,
          buyerName: sourceOrder.buyerName,
          buyerPhone: sourceOrder.buyerPhone,
          buyerPhone2: sourceOrder.buyerPhone2,
          recipientName: sourceOrder.recipientName,
          recipientPhone: sourceOrder.recipientPhone,
          recipientPhone2: sourceOrder.recipientPhone2,
          shippingAddress: sourceOrder.shippingAddress,
          orderedAt: sourceOrder.orderedAt,
          totalAmount: '0',
          isHeld: false,
          holdReason: null,
          heldAt: null,
          logisticsMessage: sourceOrder.logisticsMessage,
          deliveryMessage: sourceOrder.deliveryMessage,
          rawData: childRawData,
          marketplaceStatus: sourceOrder.marketplaceStatus,
          marketplaceCollectionStatus: sourceOrder.marketplaceCollectionStatus,
          collectedAt: sourceOrder.collectedAt,
          shippingType: sourceOrder.shippingType,
          shippingFee: null,
          isCopy: true,
          mappedAt: null,
          mappedByUserId: null,
          preparingAt: null,
          updatedAt: now,
        })
        .returning({ id: orders.id })

      const [childItem] = await tx
        .insert(orderItems)
        .values({
          orderId: childOrder.id,
          marketplaceItemId: componentProductKey,
          productName: comp.componentName,
          optionText: comp.optionText,
          quantity: expandedQuantity,
          unitPrice: '0',
          sku: null,
          skuMultiplier: 1,
          fulfillmentCode: PRE_MAPPING_SET_FULFILLMENT_CODE,
        })
        .returning({ id: orderItems.id })

      createdChildren.push({
        orderId: childOrder.id,
        orderItemId: childItem.id,
        partIndex,
        componentName: comp.componentName,
        optionText: comp.optionText,
        unitQuantity: comp.unitQuantity,
        expandedQuantity,
        skuHint: comp.skuHint,
        componentProductKey,
      })

      parentComponentSummaries.push({
        index: partIndex,
        componentName: comp.componentName,
        optionText: comp.optionText,
        unitQuantity: comp.unitQuantity,
        expandedQuantity,
        skuHint: comp.skuHint,
        childOrderId: childOrder.id,
        childOrderItemId: childItem.id,
        componentProductKey,
      })
    }

    const [shipmentGroup] = await tx
      .insert(shipmentGroups)
      .values({
        userId: sourceOrder.userId,
        groupKey,
        fulfillmentCode: PRE_MAPPING_SET_FULFILLMENT_CODE,
        status: 'confirmed',
      })
      .returning({ id: shipmentGroups.id })

    await tx.insert(shipmentGroupOrders).values(
      createdChildren.map((child) => ({
        shipmentGroupId: shipmentGroup.id,
        orderId: child.orderId,
      })),
    )

    const parentMeta: PreMappingSetSplitParentMeta = {
      version: 1,
      role: 'source-parent',
      splitAt: now.toISOString(),
      splitByUserId: actorUserId,
      sourceOrderId: sourceOrder.id,
      sourceOrderItemId: sourceItem.id,
      setQuantity,
      totalComponents: normalized.length,
      childOrderIds: createdChildren.map((child) => child.orderId),
      definitionSource,
      sourceMappingCodeId: input.sourceMappingCodeId ?? null,
      sourceMappingCode: input.sourceMappingCode ?? null,
      components: parentComponentSummaries,
    }

    const existingParentRaw = asRecord(sourceOrder.rawData) ?? {}
    const existingHold = getPreMappingSetHoldMeta(sourceOrder.rawData)
    const nextParentRaw: Record<string, unknown> = {
      ...existingParentRaw,
      setSplit: {
        mode: 'pre-mapping',
        role: 'source-parent',
        splitAt: now.toISOString(),
        sourceOrderId: sourceOrder.id,
        totalParts: normalized.length,
        partIndex: 0,
        original: true,
      },
      preMappingSetSplit: parentMeta,
      ...(existingHold
        ? {
            preMappingSetHold: {
              ...existingHold,
              status: 'split',
              splitAt: now.toISOString(),
            },
          }
        : {}),
    }

    // Preserve original order & order_items completely untouched — only record split metadata + hold flag
    // so the preserved parent cannot be accidentally mapped, confirmed, shipped, or re-split.
    await tx
      .update(orders)
      .set({
        rawData: nextParentRaw,
        isHeld: true,
        holdReason: `세트 분리 원본 보존 (구성품 ${createdChildren.length}건 생성)`,
        heldAt: now,
        updatedAt: now,
      })
      .where(eq(orders.id, sourceOrder.id))

    const committed = {
      sourceOrderId: sourceOrder.id,
      sourceOrderItemId: sourceItem.id,
      sourceMarketplaceOrderId: sourceOrder.marketplaceOrderId,
      sourceProductName: sourceItem.productName,
      sourceOptionText: sourceItem.optionText,
      sourceSetQuantity: setQuantity,
      shipmentGroupId: shipmentGroup.id,
      children: createdChildren,
    }

    await logOrderChanges([
      {
        orderId: committed.sourceOrderId,
        userId,
        actorId: actorUserId,
        action: 'set.pre_mapping_split',
        title: '매핑 전 세트 분리 (원본 보존)',
        description: `${committed.sourceProductName} (${committed.sourceSetQuantity}세트) -> ${committed.children.map((c) => `${c.componentName} ${c.expandedQuantity}개`).join(', ')}`,
        after: {
          sourceSetQuantity: committed.sourceSetQuantity,
          childOrderIds: committed.children.map((c) => c.orderId),
          components: committed.children.map((c) => ({
            componentName: c.componentName,
            unitQuantity: c.unitQuantity,
            expandedQuantity: c.expandedQuantity,
          })),
        },
      },
      ...committed.children.map((child) => ({
        orderId: child.orderId,
        userId,
        actorId: actorUserId,
        action: 'set.pre_mapping_split_component',
        title: '매핑 전 세트 분리 구성품 생성',
        description: `원본 ${committed.sourceMarketplaceOrderId} (${committed.sourceProductName} ${committed.sourceSetQuantity}세트) -> ${child.componentName} ${child.unitQuantity}×${committed.sourceSetQuantity}=${child.expandedQuantity}개`,
        after: {
          sourceOrderId: committed.sourceOrderId,
          partIndex: child.partIndex,
          unitQuantity: child.unitQuantity,
          expandedQuantity: child.expandedQuantity,
        },
      })),
    ], tx)
    return committed
  })

  return {
    ok: true,
    ...committed,
  }
}

export async function setPreMappingUnconfirmedSetHold(
  userId: string,
  actorUserId: string,
  input: {
    orderId: string
    action: 'hold' | 'release'
    reason?: string | null
  },
): Promise<PreMappingSetHoldResult> {
  const now = new Date()
  const cleanedReason = cleanText(input.reason)

  const result = await db.transaction(async (tx) => {
    const lockedRows = await tx.execute<{ id: string }>(sql`
      SELECT id FROM orders
      WHERE id = ${input.orderId}::uuid
        AND user_id = ${userId}::uuid
      FOR UPDATE
    `)
    const lockedList = Array.isArray(lockedRows)
      ? lockedRows
      : (lockedRows as unknown as { rows?: Array<{ id: string }> }).rows ?? []
    if (lockedList.length === 0) {
      throw new PreMappingSetSplitError(404, 'order_not_found', '대상 주문을 찾을 수 없습니다.')
    }

    const [order] = await tx
      .select({
        id: orders.id,
        marketplaceOrderId: orders.marketplaceOrderId,
        status: orders.status,
        mappedAt: orders.mappedAt,
        rawData: orders.rawData,
      })
      .from(orders)
      .where(and(eq(orders.id, input.orderId), eq(orders.userId, userId)))
      .limit(1)

    if (!order) {
      throw new PreMappingSetSplitError(404, 'order_not_found', '대상 주문을 찾을 수 없습니다.')
    }

    const existingRaw = asRecord(order.rawData) ?? {}

    if (input.action === 'hold') {
      if (isPreMappingSetSourceParent(order.rawData)) {
        throw new PreMappingSetSplitError(409, 'already_split', '이미 세트 분리 완료된 원본 주문입니다.')
      }
      if (isPreMappingSetComponent(order.rawData)) {
        throw new PreMappingSetSplitError(409, 'split_component_cannot_hold', '이미 세트 분리된 구성품 주문은 미확정 세트로 보류할 수 없습니다.')
      }
      if (order.status !== 'new' || order.mappedAt) {
        throw new PreMappingSetSplitError(409, 'invalid_status', '미매핑 신규 주문만 미확정 세트로 보류할 수 있습니다.')
      }

      const reason = cleanedReason || '세트 구성품 미확정 (확인 후 분리 필요)'
      const holdMeta: PreMappingSetHoldMeta = {
        status: 'held',
        reason,
        heldAt: now.toISOString(),
        heldByUserId: actorUserId,
      }

      await tx
        .update(orders)
        .set({
          isHeld: true,
          holdReason: `미확정 세트 보류: ${reason}`,
          heldAt: now,
          rawData: {
            ...existingRaw,
            preMappingSetHold: holdMeta,
          },
          updatedAt: now,
        })
        .where(eq(orders.id, order.id))

      return {
        orderId: order.id,
        marketplaceOrderId: order.marketplaceOrderId,
        status: 'held' as const,
        reason,
      }
    }

    // Release hold
    if (isPreMappingSetSourceParent(order.rawData)) {
      throw new PreMappingSetSplitError(409, 'already_split', '세트 분리 원본 보존 주문은 보류 해제할 수 없습니다.')
    }
    if (!isPreMappingSetHeld(order.rawData)) {
      throw new PreMappingSetSplitError(409, 'not_held', '미확정 세트 보류 상태가 아닌 주문입니다.')
    }

    const prevHold = getPreMappingSetHoldMeta(order.rawData)
    const nextHold: PreMappingSetHoldMeta = {
      status: 'released',
      reason: prevHold?.reason ?? null,
      heldAt: prevHold?.heldAt ?? now.toISOString(),
      heldByUserId: prevHold?.heldByUserId ?? actorUserId,
      releasedAt: now.toISOString(),
      releasedByUserId: actorUserId,
    }

    await tx
      .update(orders)
      .set({
        isHeld: false,
        holdReason: null,
        heldAt: null,
        rawData: {
          ...existingRaw,
          preMappingSetHold: nextHold,
        },
        updatedAt: now,
      })
      .where(eq(orders.id, order.id))

    return {
      orderId: order.id,
      marketplaceOrderId: order.marketplaceOrderId,
      status: 'released' as const,
      reason: null,
    }
  })

  await logOrderChanges([
    {
      orderId: result.orderId,
      userId,
      actorId: actorUserId,
      action: result.status === 'held' ? 'set.unconfirmed_hold' : 'set.unconfirmed_hold_released',
      title: result.status === 'held' ? '미확정 세트 보류' : '미확정 세트 보류 해제',
      description: result.status === 'held'
        ? `미확정 세트 보류 처리됨: ${result.reason}`
        : '미확정 세트 보류가 해제되었습니다.',
      after: { status: result.status, reason: result.reason },
    },
  ])

  return {
    ok: true,
    ...result,
  }
}
