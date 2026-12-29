import { createHash } from 'node:crypto'
import { and, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  inventory,
  mappingCodes,
  mappingComponents,
  mappingSources,
  orderItems,
  orderItemSourceIdentifiers,
  orders,
  products,
  productVariants,
} from '@/lib/db/schema'
import { logOrderChanges } from './change-log'
import { lockOrderItemsForOrders } from './locking'
import {
  EXACT_OPTION_ID,
  MAPPING_SEPARATOR,
  getRawMappingCandidateIdsForItem,
  isBlockedMappingSourcePair,
  isIgnoredMappingCandidate,
  isMappingSourceSnapshotCompatible,
  lookupCompatibleMappingRef,
  normalizeMappingOptionText,
  optionTextEquals,
  stripMappingTextWrapper,
  type MappingSource,
} from './mapping-match'
import { usesSkuMappingKey } from './mapping-key-marketplaces'
import {
  getPreMappingSetHoldMeta,
  getPreMappingSetSplitComponentMeta,
  getPreMappingSetSplitParentMeta,
  isPreMappingSetComponent,
  isPreMappingSetHeld,
  isPreMappingSetSourceParent,
  isSetComponentProductKey,
  looksLikeSetProduct,
  type PreMappingSetSplitComponentMeta,
} from './pre-mapping-set-split-meta'

type DbExecutor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]

export const MANUAL_MAPPING_MENUS = [
  '/orders/collect',
  '/orders',
  '/products/mapping',
  '/products/mapping-codes',
] as const

export const MARKETPLACE_DISPLAY_LABELS: Record<string, string> = {
  coupang: '쿠팡',
  naver: '네이버 스마트스토어',
  gmarket: 'G마켓',
  auction: '옥션',
  elevenst: '11번가',
  '11st': '11번가',
  cafe24: 'Cafe24',
  ohouse: '오늘의집',
  kakao: '카카오',
  'kakao-store': '카카오톡스토어',
  'kakao-gift': '카카오톡선물하기',
  ably: '에이블리',
  ssgmall: 'SSG',
  domeggook: '도매꾹',
  tobizon: '투비즈온',
  domesin: '도매의신',
  specialoffer: '스페셜오퍼',
  'banana-b2b': '바나나B2B',
  cjonestyle: 'CJ온스타일',
  'hyundai-hmall': '현대홈쇼핑',
  'gs-shop': 'GS샵',
  esm: 'ESM',
  always: '올웨이즈',
  zigzag: '지그재그',
  'toss-shopping': '토스쇼핑',
  ownerclan: '오너클랜',
  onchannel: '온채널',
  '10x10': '텐바이텐',
  domechango: '도매창고',
  nsmall: 'NS홈쇼핑',
  'funtastic-b2b': '펀타스틱B2B',
  'manual-NUQyoT': '펀타스틱 퍼스트몰',
  'manual-LM7Qj9': '온채널(레거시)',
  'manual-HrInac': '도매창고(레거시)',
  'manual-PkORVx': '원룸만들기',
  'manual-txhMLo': '베이비빌리',
}

const LEGACY_MARKETPLACE_ALIAS_GROUPS: ReadonlyArray<readonly string[]> = [
  ['onchannel', 'manual-LM7Qj9'],
  ['domechango', 'manual-HrInac'],
  ['gmarket', 'auction', 'esm'],
  ['funtastic-b2b', 'manual-NUQyoT'],
]

export type ManualMappingMatchMode = 'option' | 'product'

export type ManualMappingConflictCode =
  | 'blocked_source_key'
  | 'invalid_component_sku'
  | 'exact_source_exists'
  | 'snapshot_mismatch'
  | 'inactive_mapping_code'
  | 'normalized_option_conflict'
  | 'product_level_rule_conflict'
  | 'legacy_marketplace_conflict'
  | 'mapping_code_conflict'
  | 'unconfirmed_set_held'
  | 'set_split_parent_blocked'
  | 'split_component_single_sku_only'

export interface ManualMappingComponentInput {
  sku: string
  quantity: number
}

export interface ManualMappingComponentView {
  sku: string
  quantity: number
  productName: string | null
  optionName: string | null
}

export interface ExistingMappingRuleSummary {
  mappingSourceId?: string
  mappingCodeId: string
  code: string
  name: string
  isActive: boolean
  marketplaceId: string
  marketplaceProductId: string
  marketplaceOptionId: string
  productNameSnapshot: string | null
  optionNameSnapshot: string | null
  components: ManualMappingComponentView[]
}

export interface ManualMappingConflict {
  code: ManualMappingConflictCode
  severity: 'blocking' | 'warning'
  message: string
  existingRule?: ExistingMappingRuleSummary
}

export interface ResolvedManualMappingSource {
  marketplaceId: string
  marketplaceProductId: string
  marketplaceOptionId: string
  productNameSnapshot: string | null
  optionNameSnapshot: string | null
}

export interface ManualMappingAttachTarget {
  mappingCodeId: string
  code: string
  name: string
  components: ManualMappingComponentView[]
}

export interface ManualMappingCheckInput {
  marketplaceId: string
  marketplaceProductId: string
  marketplaceOptionId?: string | null
  matchMode?: ManualMappingMatchMode
  productNameSnapshot?: string | null
  optionNameSnapshot?: string | null
  requestedCode?: string | null
  components?: ManualMappingComponentInput[]
  orderItemId?: string | null
}

export interface ManualMappingCheckResult {
  canSave: boolean
  saveStrategy: 'attach' | 'create' | 'blocked'
  resolvedSource: ResolvedManualMappingSource
  attachTarget: ManualMappingAttachTarget | null
  conflicts: ManualMappingConflict[]
  matchingUnmappedOrderCount: number
  matchingUnmappedOrderIds: string[]
}

export interface ManualMappingSaveInput extends ManualMappingCheckInput {
  components: ManualMappingComponentInput[]
  name?: string | null
  note?: string | null
  rematch?: boolean
  rematchOrderIds?: string[]
}

export interface ManualMappingRematchFailure {
  orderId: string
  marketplaceOrderId: string
  reason: string
}

export interface ManualMappingRematchSummary {
  targetOrderCount: number
  matchedOrders: number
  failedOrders: number
  failures: ManualMappingRematchFailure[]
  remainingUnmappedOrders: number
  remainingUnmappedItems: number
}

export interface ManualMappingSaveResult {
  ok: true
  action: 'attached' | 'created'
  mappingCode: {
    id: string
    code: string
    name: string
    components: ManualMappingComponentView[]
  }
  source: {
    id: string
    marketplaceId: string
    marketplaceProductId: string
    marketplaceOptionId: string
    productNameSnapshot: string | null
    optionNameSnapshot: string | null
  }
  warnings: ManualMappingConflict[]
  rematch: ManualMappingRematchSummary
}

export interface PreservedSplitParentView {
  orderId: string
  orderItemId: string
  marketplaceId: string
  marketplaceName: string
  marketplaceOrderId: string
  orderedAt: string
  productName: string
  optionText: string | null
  quantity: number
  splitAt: string
  components: Array<{
    index: number
    componentName: string
    optionText: string | null
    unitQuantity: number
    expandedQuantity: number
    skuHint: string | null
    childOrderId: string
    childOrderItemId: string
    mapped: boolean
  }>
}

export interface UnmappedOrderItemView {
  orderId: string
  orderItemId: string
  marketplaceId: string
  marketplaceName: string
  marketplaceOrderId: string
  orderedAt: string
  marketplaceItemId: string | null
  sku: string | null
  productName: string
  optionText: string | null
  quantity: number
  derivedProductId: string
  derivedOptionId: string
  hasOptionText: boolean
  mappingState: 'unmapped' | 'conflict' | 'ready' | 'held_set'
  setWorkflowState: 'normal' | 'split_component' | 'unconfirmed_set_hold'
  setSuspect: boolean
  splitInfo: Pick<
    PreMappingSetSplitComponentMeta,
    | 'sourceOrderId'
    | 'sourceMarketplaceOrderId'
    | 'sourceProductName'
    | 'sourceOptionText'
    | 'sourceSetQuantity'
    | 'partIndex'
    | 'totalComponents'
    | 'unitQuantity'
    | 'expandedQuantity'
    | 'skuHint'
    | 'componentProductKey'
  > | null
  holdInfo: {
    reason: string | null
    heldAt: string
  } | null
  relatedOrderCount: number
  relatedOrderIds: string[]
  preflightConflicts: ManualMappingConflict[]
}

export interface UnmappedOrderListResult {
  summary: {
    totalUnmappedOrders: number
    totalUnmappedItems: number
    readyToRematchOrders: number
    needsManualMappingItems: number
    conflictItems: number
    groupedKeysCount: number
    heldUnconfirmedSetOrders: number
    splitComponentItems: number
    splitSourceOrders: number
  }
  items: UnmappedOrderItemView[]
  splitParents: PreservedSplitParentView[]
  marketplaces: Array<{
    marketplaceId: string
    marketplaceName: string
    count: number
  }>
}

export class ManualMappingError extends Error {
  status: 400 | 409
  conflicts: ManualMappingConflict[]

  constructor(status: 400 | 409, message: string, conflicts: ManualMappingConflict[] = []) {
    super(message)
    this.name = 'ManualMappingError'
    this.status = status
    this.conflicts = conflicts
  }
}

type SkuInfo = {
  productName: string | null
  optionName: string | null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function nonEmptyText(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed || null
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

export function getMarketplaceDisplayName(marketplaceId: string, rawData?: unknown): string {
  const raw = asRecord(rawData)
  const mallName = nonEmptyText(raw?.mallName)
  if (mallName) return mallName
  return MARKETPLACE_DISPLAY_LABELS[marketplaceId] ?? marketplaceId
}

export function isLegacyMarketplaceId(marketplaceId: string): boolean {
  return marketplaceId.startsWith('sabangnet-')
    || marketplaceId.startsWith('manual-')
    || marketplaceId === 'esm'
}

export function getDirectLegacyAliasMarketplaces(marketplaceId: string): string[] {
  const aliases = new Set<string>()
  for (const group of LEGACY_MARKETPLACE_ALIAS_GROUPS) {
    if (group.includes(marketplaceId)) {
      for (const candidate of group) {
        if (candidate !== marketplaceId) aliases.add(candidate)
      }
    }
  }
  return [...aliases]
}

export function isLegacyRelatedMarketplace(targetMarketplaceId: string, otherMarketplaceId: string): {
  related: boolean
  directAlias: boolean
} {
  if (targetMarketplaceId === otherMarketplaceId) {
    return { related: false, directAlias: false }
  }
  const directAliases = getDirectLegacyAliasMarketplaces(targetMarketplaceId)
  if (directAliases.includes(otherMarketplaceId)) {
    return { related: true, directAlias: true }
  }
  if (isLegacyMarketplaceId(otherMarketplaceId) || isLegacyMarketplaceId(targetMarketplaceId)) {
    return { related: true, directAlias: false }
  }
  return { related: false, directAlias: false }
}

export function normalizeManualMappingCode(rawCode: string): string {
  const sanitized = rawCode.trim().replace(/[^a-zA-Z0-9_-]/g, '-')
  if (sanitized.length <= 40) return sanitized
  const hash = createHash('sha1').update(sanitized).digest('hex').slice(0, 8)
  return `${sanitized.slice(0, 31)}-${hash}`
}

export function componentSignature(components: Array<{ sku: string; quantity: number }>): string {
  return components
    .map((component) => `${component.sku.trim()}:${component.quantity}`)
    .sort()
    .join('|')
}

export function normalizeComponentInputs(
  components: ManualMappingComponentInput[] | undefined,
): { normalized: ManualMappingComponentInput[]; errors: string[] } {
  if (!components || components.length === 0) {
    return { normalized: [], errors: [] }
  }

  const errors: string[] = []
  const merged = new Map<string, number>()

  for (const component of components) {
    const sku = String(component.sku ?? '').trim()
    const quantity = Number(component.quantity)
    if (!sku) {
      errors.push('구성품 SKU가 비어 있습니다.')
      continue
    }
    if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 10000) {
      errors.push(`구성품 ${sku}의 수량은 1 이상의 정수여야 합니다.`)
      continue
    }
    merged.set(sku, (merged.get(sku) ?? 0) + quantity)
  }

  return {
    normalized: [...merged.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([sku, quantity]) => ({ sku, quantity })),
    errors,
  }
}

export function derivePrimaryMarketplaceProductId(item: {
  marketplaceId: string
  marketplaceItemId: string | null
  sku: string | null
  rawData?: unknown
}): string {
  const raw = asRecord(item.rawData)
  const rawItem = asRecord(raw?.item)
  const prioritized: Array<string | null | undefined> = []

  if (item.marketplaceId === 'domeggook') {
    prioritized.push(
      nonEmptyText(raw?.itemNo),
      nonEmptyText(rawItem?.no),
      item.sku,
      item.marketplaceItemId,
    )
  } else if (item.marketplaceId === 'cjonestyle') {
    prioritized.push(
      nonEmptyText(raw?.vendorItemCode),
      nonEmptyText(raw?.itemCode),
      item.sku,
      item.marketplaceItemId,
    )
  } else if (usesSkuMappingKey(item.marketplaceId)) {
    prioritized.push(item.sku, item.marketplaceItemId)
  } else {
    prioritized.push(item.marketplaceItemId, item.sku)
  }

  const candidates = Array.from(new Set(
    [
      ...prioritized,
      ...getRawMappingCandidateIdsForItem(item.rawData, item.marketplaceItemId),
    ]
      .map((value) => value?.trim())
      .filter((value): value is string => Boolean(value)),
  ))

  const reusable = candidates.find((candidate) => !isIgnoredMappingCandidate(item.marketplaceId, candidate))
  return reusable ?? candidates[0] ?? ''
}

export function resolveManualMappingSource(input: {
  marketplaceId: string
  marketplaceProductId: string
  marketplaceOptionId?: string | null
  matchMode?: ManualMappingMatchMode
  productNameSnapshot?: string | null
  optionNameSnapshot?: string | null
}): ResolvedManualMappingSource {
  const marketplaceId = input.marketplaceId.trim()
  const marketplaceProductId = input.marketplaceProductId.trim().slice(0, 100)
  const matchMode: ManualMappingMatchMode = input.matchMode === 'product' ? 'product' : 'option'
  const cleanedProductSnapshot = stripMappingTextWrapper(input.productNameSnapshot) || null
  const cleanedOptionSnapshot = stripMappingTextWrapper(input.optionNameSnapshot) || null

  let marketplaceOptionId = ''
  if (matchMode === 'option') {
    const explicitOption = stripMappingTextWrapper(input.marketplaceOptionId).slice(0, 100)
    if (explicitOption) {
      marketplaceOptionId = explicitOption
    } else if (cleanedOptionSnapshot) {
      marketplaceOptionId = cleanedOptionSnapshot.slice(0, 100)
    } else {
      marketplaceOptionId = EXACT_OPTION_ID
    }
  }

  return {
    marketplaceId,
    marketplaceProductId,
    marketplaceOptionId,
    productNameSnapshot: cleanedProductSnapshot,
    optionNameSnapshot: cleanedOptionSnapshot,
  }
}

function optionMatchesOrder(skuInfo: SkuInfo | undefined, orderOptionText: string | null) {
  const orderOption = normalizeMappingOptionText(orderOptionText)
  const skuOption = normalizeMappingOptionText(skuInfo?.optionName)
  if (!orderOption || !skuOption) return true
  return orderOption === skuOption || orderOption.includes(skuOption) || skuOption.includes(orderOption)
}

function findDirectSkuForOrder(
  candidateIds: string[],
  skuInfoBySku: Map<string, SkuInfo>,
  optionText: string | null,
): string | null {
  return candidateIds.find((candidateId) =>
    skuInfoBySku.has(candidateId) && optionMatchesOrder(skuInfoBySku.get(candidateId), optionText),
  ) ?? null
}

function errorSearchText(error: unknown): string {
  if (!error || typeof error !== 'object') {
    return error instanceof Error ? error.message : String(error)
  }

  const parts: string[] = []
  const appendError = (value: unknown) => {
    if (!value || typeof value !== 'object') return
    const record = value as Record<string, unknown>
    for (const key of ['message', 'code', 'constraint', 'constraint_name', 'detail', 'table']) {
      if (record[key] !== undefined) parts.push(String(record[key]))
    }
  }

  appendError(error)
  appendError((error as { cause?: unknown }).cause)
  return parts.join(' ')
}

function isUniqueConstraintError(error: unknown): { isSourceConflict: boolean; isCodeConflict: boolean; isAnyUnique: boolean } {
  const msg = errorSearchText(error).toLowerCase()
  const isSourceConflict = msg.includes('mapping_sources_user_market_product_option_uniq')
    || msg.includes('mapping_sources_user_id_marketplace')
    || (msg.includes('23505') && msg.includes('mapping_sources'))
  const isCodeConflict = msg.includes('mapping_codes_user_code_uniq')
    || msg.includes('mapping_codes_user_id_code_key')
    || (msg.includes('23505') && msg.includes('mapping_codes'))
  return {
    isSourceConflict,
    isCodeConflict,
    isAnyUnique: isSourceConflict || isCodeConflict || msg.includes('23505') || msg.includes('duplicate key'),
  }
}

async function loadSkuCatalog(
  executor: DbExecutor,
  userId: string,
  requestedSkus?: string[],
): Promise<{ validSkus: Set<string>; skuInfoBySku: Map<string, SkuInfo> }> {
  const skuFilter = requestedSkus && requestedSkus.length > 0
    ? Array.from(new Set(requestedSkus.map((sku) => sku.trim()).filter(Boolean)))
    : null

  const [productRows, variantRows, inventoryRows] = await Promise.all([
    executor
      .select({ sku: products.internalSku, productName: products.name, optionName: sql<string | null>`NULL` })
      .from(products)
      .where(skuFilter
        ? and(eq(products.userId, userId), inArray(products.internalSku, skuFilter))
        : eq(products.userId, userId)),
    executor
      .select({ sku: productVariants.sku, productName: products.name, optionName: productVariants.optionName })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(skuFilter
        ? and(eq(products.userId, userId), inArray(productVariants.sku, skuFilter))
        : eq(products.userId, userId)),
    executor
      .select({
        sku: inventory.sku,
        productName: sql<string | null>`MAX(${inventory.productName})`,
        optionName: sql<string | null>`MAX(${inventory.optionName})`,
      })
      .from(inventory)
      .where(skuFilter
        ? and(eq(inventory.userId, userId), inArray(inventory.sku, skuFilter))
        : eq(inventory.userId, userId))
      .groupBy(inventory.sku),
  ])

  const validSkus = new Set<string>()
  const skuInfoBySku = new Map<string, SkuInfo>()
  for (const row of [...inventoryRows, ...variantRows, ...productRows]) {
    const sku = row.sku.trim()
    if (!sku) continue
    validSkus.add(sku)
    const current = skuInfoBySku.get(sku)
    skuInfoBySku.set(sku, {
      productName: current?.productName ?? row.productName,
      optionName: current?.optionName ?? row.optionName,
    })
  }

  return { validSkus, skuInfoBySku }
}

function buildRuleSummary(
  source: {
    id: string
    mappingCodeId: string
    code: string
    name: string
    isActive: boolean
    marketplaceId: string
    marketplaceProductId: string
    marketplaceOptionId: string
    productNameSnapshot: string | null
    optionNameSnapshot: string | null
  },
  componentsByCode: Map<string, ManualMappingComponentView[]>,
): ExistingMappingRuleSummary {
  return {
    mappingSourceId: source.id,
    mappingCodeId: source.mappingCodeId,
    code: source.code,
    name: source.name,
    isActive: source.isActive,
    marketplaceId: source.marketplaceId,
    marketplaceProductId: source.marketplaceProductId,
    marketplaceOptionId: source.marketplaceOptionId,
    productNameSnapshot: source.productNameSnapshot,
    optionNameSnapshot: source.optionNameSnapshot,
    components: componentsByCode.get(source.mappingCodeId) ?? [],
  }
}

function optionsOverlapForLegacy(
  existingOptionId: string,
  existingOptionSnapshot: string | null,
  targetOptionId: string,
  targetOptionSnapshot: string | null,
): boolean {
  const existingEffective = existingOptionId && existingOptionId !== EXACT_OPTION_ID
    ? existingOptionId
    : (existingOptionSnapshot ?? '')
  const targetEffective = targetOptionId && targetOptionId !== EXACT_OPTION_ID
    ? targetOptionId
    : (targetOptionSnapshot ?? '')

  if (!existingEffective && !targetEffective) return true
  if (existingOptionId === '' && !existingOptionSnapshot) return true
  if (targetOptionId === '' && !targetOptionSnapshot) return true
  if (!existingEffective || !targetEffective) return false
  return optionTextEquals(existingEffective, targetEffective)
}

async function findMatchingUnmappedOrdersForSource(
  executor: DbExecutor,
  userId: string,
  source: ResolvedManualMappingSource,
): Promise<string[]> {
  const rows = await executor
    .select({
      orderId: orders.id,
      marketplaceId: orders.marketplaceId,
      marketplaceItemId: orderItems.marketplaceItemId,
      sku: orderItems.sku,
      productName: orderItems.productName,
      optionText: orderItems.optionText,
      rawData: orders.rawData,
    })
    .from(orders)
    .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
    .where(and(
      eq(orders.userId, userId),
      eq(orders.status, 'new'),
      isNull(orders.mappedAt),
      eq(orders.marketplaceId, source.marketplaceId),
      sql`COALESCE(${orders.rawData}->'preMappingSetSplit'->>'role', '') <> 'source-parent'`,
      sql`COALESCE(${orders.rawData}->'preMappingSetHold'->>'status', '') <> 'held'`,
    ))

  const syntheticSource: MappingSource = {
    marketplaceId: source.marketplaceId,
    marketplaceProductId: source.marketplaceProductId,
    marketplaceOptionId: source.marketplaceOptionId,
    productNameSnapshot: source.productNameSnapshot,
    optionNameSnapshot: source.optionNameSnapshot,
    ref: '__candidate__',
  }

  const matched = new Set<string>()
  for (const row of rows) {
    const candidateIds = Array.from(new Set(
      [row.marketplaceItemId, row.sku, ...getRawMappingCandidateIdsForItem(row.rawData, row.marketplaceItemId)]
        .map((id) => id?.trim())
        .filter((id): id is string => Boolean(id))
        .filter((id) => !isIgnoredMappingCandidate(row.marketplaceId, id)),
    ))
    const hit = lookupCompatibleMappingRef(
      [syntheticSource],
      row.marketplaceId,
      candidateIds,
      row.optionText,
      row.productName,
    )
    if (hit) matched.add(row.orderId)
  }

  return [...matched]
}

async function inspectManualMappingConflictsWithExecutor(
  executor: DbExecutor,
  userId: string,
  input: ManualMappingCheckInput,
  options: { requireComponents?: boolean } = {},
): Promise<ManualMappingCheckResult> {
  const resolvedSource = resolveManualMappingSource(input)
  const conflicts: ManualMappingConflict[] = []
  const { normalized: normalizedComponents, errors: componentErrors } = normalizeComponentInputs(input.components)

  // Check pre-mapping set split / hold guards on the target orderItem (if provided)
  let targetIsSplitComponent = isSetComponentProductKey(resolvedSource.marketplaceProductId)
  if (input.orderItemId?.trim()) {
    const [targetItemRow] = await executor
      .select({
        rawData: orders.rawData,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orders.id, orderItems.orderId))
      .where(and(
        eq(orders.userId, userId),
        eq(orderItems.id, input.orderItemId.trim()),
      ))
      .limit(1)

    if (targetItemRow) {
      if (isPreMappingSetSourceParent(targetItemRow.rawData)) {
        conflicts.push({
          code: 'set_split_parent_blocked',
          severity: 'blocking',
          message: '이미 매핑 전 세트 분리된 원본 주문은 직접 매핑할 수 없습니다. 생성된 구성품 주문을 매핑해 주세요.',
        })
      } else if (isPreMappingSetHeld(targetItemRow.rawData)) {
        conflicts.push({
          code: 'unconfirmed_set_held',
          severity: 'blocking',
          message: '미확정 세트 보류 상태의 주문은 추측하거나 단품으로 매핑할 수 없습니다. 세트 구성을 확정·분리하거나 보류를 해제해 주세요.',
        })
      } else if (isPreMappingSetComponent(targetItemRow.rawData)) {
        targetIsSplitComponent = true
      }
    }
  }

  if (
    targetIsSplitComponent
    && normalizedComponents.length > 0
    && (normalizedComponents.length > 1 || normalizedComponents[0].quantity > 1)
  ) {
    conflicts.push({
      code: 'split_component_single_sku_only',
      severity: 'blocking',
      message: '이미 세트 분리로 수량이 전개된 구성품 주문은 이중 곱셈 방지를 위해 단품 SKU 1종(수량 1)으로만 매핑할 수 있습니다.',
    })
  }

  if (!resolvedSource.marketplaceId || !resolvedSource.marketplaceProductId) {
    conflicts.push({
      code: 'blocked_source_key',
      severity: 'blocking',
      message: '마켓플레이스 ID와 마켓 상품코드가 필요합니다.',
    })
  } else if (
    isBlockedMappingSourcePair(
      resolvedSource.marketplaceId,
      resolvedSource.marketplaceProductId,
      resolvedSource.marketplaceOptionId,
    )
  ) {
    conflicts.push({
      code: 'blocked_source_key',
      severity: 'blocking',
      message: '주문번호/주문행번호는 재사용 가능한 상품 매핑키로 저장할 수 없습니다.',
    })
  }

  if (options.requireComponents && normalizedComponents.length === 0) {
    conflicts.push({
      code: 'invalid_component_sku',
      severity: 'blocking',
      message: '최소 1개 이상의 내부 SKU 구성품과 수량을 지정해야 합니다.',
    })
  }

  for (const errorMessage of componentErrors) {
    conflicts.push({
      code: 'invalid_component_sku',
      severity: 'blocking',
      message: errorMessage,
    })
  }

  const requestedSkus = normalizedComponents.map((component) => component.sku)
  const requestedSignature = normalizedComponents.length > 0 ? componentSignature(normalizedComponents) : null

  const { validSkus, skuInfoBySku: requestedSkuInfo } = requestedSkus.length > 0
    ? await loadSkuCatalog(executor, userId, requestedSkus)
    : { validSkus: new Set<string>(), skuInfoBySku: new Map<string, SkuInfo>() }

  const invalidSkus = requestedSkus.filter((sku) => !validSkus.has(sku))
  if (invalidSkus.length > 0) {
    conflicts.push({
      code: 'invalid_component_sku',
      severity: 'blocking',
      message: `상품관리/재고관리에 존재하지 않는 SKU입니다: ${invalidSkus.join(', ')}`,
    })
  }

  // Load candidate existing mapping_sources:
  // 1) Same productId across ANY marketplace (catches exact, normalized option, opt='', and legacy marketplaceId)
  // 2) Same marketplace opt='' rows where productId is a prefix of resolvedSource.marketplaceProductId
  const prefixCandidates: string[] = []
  if (resolvedSource.marketplaceProductId.includes(MAPPING_SEPARATOR)) {
    const sepIdx = resolvedSource.marketplaceProductId.indexOf(MAPPING_SEPARATOR)
    if (sepIdx > 0) {
      prefixCandidates.push(resolvedSource.marketplaceProductId.slice(0, sepIdx))
    }
  }

  const candidateProductIds = Array.from(new Set(
    [resolvedSource.marketplaceProductId, ...prefixCandidates].filter(Boolean),
  ))

  const existingSourceRows = candidateProductIds.length > 0
    ? await executor
        .select({
          id: mappingSources.id,
          mappingCodeId: mappingSources.mappingCodeId,
          code: mappingCodes.code,
          name: mappingCodes.name,
          isActive: mappingCodes.isActive,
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
          inArray(mappingSources.marketplaceProductId, candidateProductIds),
        ))
    : []

  // Also check explicit requestedCode if provided
  const normalizedRequestedCode = input.requestedCode?.trim()
    ? normalizeManualMappingCode(input.requestedCode.trim())
    : null

  const requestedCodeRows = normalizedRequestedCode
    ? await executor
        .select({
          id: mappingCodes.id,
          code: mappingCodes.code,
          name: mappingCodes.name,
          isActive: mappingCodes.isActive,
        })
        .from(mappingCodes)
        .where(and(
          eq(mappingCodes.userId, userId),
          eq(mappingCodes.code, normalizedRequestedCode),
        ))
        .limit(1)
    : []

  const relevantCodeIds = Array.from(new Set([
    ...existingSourceRows.map((row) => row.mappingCodeId),
    ...requestedCodeRows.map((row) => row.id),
  ]))

  const relevantComponentRows = relevantCodeIds.length > 0
    ? await executor
        .select({
          mappingCodeId: mappingComponents.mappingCodeId,
          sku: mappingComponents.sku,
          quantity: mappingComponents.quantity,
        })
        .from(mappingComponents)
        .where(and(
          eq(mappingComponents.userId, userId),
          inArray(mappingComponents.mappingCodeId, relevantCodeIds),
        ))
    : []

  const extraSkus = Array.from(new Set(relevantComponentRows.map((row) => row.sku.trim()).filter(Boolean)))
  const { skuInfoBySku: existingSkuInfo } = extraSkus.length > 0
    ? await loadSkuCatalog(executor, userId, extraSkus)
    : { skuInfoBySku: new Map<string, SkuInfo>() }

  const componentsByCode = new Map<string, ManualMappingComponentView[]>()
  for (const row of relevantComponentRows) {
    const sku = row.sku.trim()
    const info = existingSkuInfo.get(sku) ?? requestedSkuInfo.get(sku)
    const list = componentsByCode.get(row.mappingCodeId) ?? []
    list.push({
      sku,
      quantity: row.quantity,
      productName: info?.productName ?? null,
      optionName: info?.optionName ?? null,
    })
    componentsByCode.set(row.mappingCodeId, list)
  }

  const sameMarketExactProductRows = existingSourceRows.filter((row) =>
    row.marketplaceId === resolvedSource.marketplaceId
    && row.marketplaceProductId === resolvedSource.marketplaceProductId,
  )

  const sameMarketPrefixProductRows = existingSourceRows.filter((row) =>
    row.marketplaceId === resolvedSource.marketplaceId
    && row.marketplaceProductId !== resolvedSource.marketplaceProductId
    && row.marketplaceOptionId === ''
    && resolvedSource.marketplaceProductId.startsWith(`${row.marketplaceProductId}${MAPPING_SEPARATOR}`),
  )

  // 1) Exact mapping_sources key conflict + snapshot mismatch + inactive code
  const exactRow = sameMarketExactProductRows.find((row) =>
    row.marketplaceOptionId === resolvedSource.marketplaceOptionId,
  )
  if (exactRow) {
    const rule = buildRuleSummary(exactRow, componentsByCode)
    const existingSig = componentSignature(rule.components)
    const sameComposition = requestedSignature !== null && existingSig === requestedSignature

    if (!exactRow.isActive) {
      conflicts.push({
        code: 'inactive_mapping_code',
        severity: 'blocking',
        message: `기존 매핑규칙(${exactRow.code})이 비활성 상태로 등록되어 있어 덮어쓸 수 없습니다.`,
        existingRule: rule,
      })
    }

    const snapshotCompatible = isMappingSourceSnapshotCompatible(
      {
        marketplaceOptionId: exactRow.marketplaceOptionId,
        productNameSnapshot: exactRow.productNameSnapshot,
        optionNameSnapshot: exactRow.optionNameSnapshot,
      },
      resolvedSource.productNameSnapshot,
      resolvedSource.optionNameSnapshot,
    )
    if (!snapshotCompatible) {
      conflicts.push({
        code: 'snapshot_mismatch',
        severity: 'blocking',
        message: `기존 매핑규칙(${exactRow.code})의 상품/옵션 스냅샷("${exactRow.productNameSnapshot ?? '-'}" / "${exactRow.optionNameSnapshot ?? '-'}")이 현재 주문("${resolvedSource.productNameSnapshot ?? '-'}" / "${resolvedSource.optionNameSnapshot ?? '-'}")과 불일치합니다. 무단 덮어쓰기를 차단했습니다.`,
        existingRule: rule,
      })
    }

    conflicts.push({
      code: 'exact_source_exists',
      severity: 'blocking',
      message: sameComposition
        ? `이미 동일한 마켓상품/옵션 키가 기존 매핑코드(${exactRow.code})에 등록되어 있습니다. 중복 저장을 차단했습니다.`
        : `이미 다른 SKU 구성의 기존 매핑코드(${exactRow.code})에 등록된 마켓상품/옵션입니다. 기존 규칙 무단 덮어쓰기를 차단했습니다.`,
      existingRule: rule,
    })
  }

  // 2) Normalized option collision (e.g. "색상:화이트" vs "화이트")
  if (
    resolvedSource.marketplaceOptionId !== ''
    && resolvedSource.marketplaceOptionId !== EXACT_OPTION_ID
  ) {
    for (const row of sameMarketExactProductRows) {
      if (row.marketplaceOptionId === resolvedSource.marketplaceOptionId) continue
      if (row.marketplaceOptionId === '' || row.marketplaceOptionId === EXACT_OPTION_ID) continue
      if (!optionTextEquals(row.marketplaceOptionId, resolvedSource.marketplaceOptionId)) continue

      const rule = buildRuleSummary(row, componentsByCode)
      const snapshotCompatible = isMappingSourceSnapshotCompatible(
        {
          marketplaceOptionId: row.marketplaceOptionId,
          productNameSnapshot: row.productNameSnapshot,
          optionNameSnapshot: row.optionNameSnapshot,
        },
        resolvedSource.productNameSnapshot,
        resolvedSource.optionNameSnapshot,
      )
      if (!snapshotCompatible) {
        conflicts.push({
          code: 'snapshot_mismatch',
          severity: 'blocking',
          message: `유사 옵션 키(${row.marketplaceOptionId})의 기존 규칙(${row.code})과 상품/옵션 스냅샷이 불일치합니다.`,
          existingRule: rule,
        })
      }
      conflicts.push({
        code: 'normalized_option_conflict',
        severity: 'blocking',
        message: `정규화 옵션명이 동일한 기존 규칙(${row.code}, 옵션키: "${row.marketplaceOptionId}")이 이미 존재해 충돌합니다.`,
        existingRule: rule,
      })
    }
  }

  // 3) Product-level (opt="") conflicts
  if (resolvedSource.marketplaceOptionId === '') {
    if (resolvedSource.optionNameSnapshot) {
      conflicts.push({
        code: 'product_level_rule_conflict',
        severity: 'blocking',
        message: `옵션명("${resolvedSource.optionNameSnapshot}")이 있는 주문은 품번(opt="") 규칙으로 매칭되지 않습니다. 단품/옵션 매핑을 선택해 주세요.`,
      })
    }
    const otherSameProductRows = sameMarketExactProductRows.filter((row) => row.marketplaceOptionId !== '')
    if (otherSameProductRows.length > 0) {
      const first = otherSameProductRows[0]
      conflicts.push({
        code: 'product_level_rule_conflict',
        severity: 'blocking',
        message: `동일 상품코드에 기존 단품/옵션 규칙 ${otherSameProductRows.length}건(예: ${first.code})이 존재해 품번(opt="") 규칙을 등록할 수 없습니다.`,
        existingRule: buildRuleSummary(first, componentsByCode),
      })
    }
  } else {
    const existingProductLevelRows = sameMarketExactProductRows.filter((row) => row.marketplaceOptionId === '')
    for (const row of existingProductLevelRows) {
      const rule = buildRuleSummary(row, componentsByCode)
      const competesWithOptionless = resolvedSource.marketplaceOptionId === EXACT_OPTION_ID
      const competesWithOptionSnapshot = Boolean(row.optionNameSnapshot?.trim())
        && optionTextEquals(row.optionNameSnapshot, resolvedSource.marketplaceOptionId)

      if (competesWithOptionless || competesWithOptionSnapshot) {
        const snapshotCompatible = isMappingSourceSnapshotCompatible(
          {
            marketplaceOptionId: row.marketplaceOptionId,
            productNameSnapshot: row.productNameSnapshot,
            optionNameSnapshot: row.optionNameSnapshot,
          },
          resolvedSource.productNameSnapshot,
          resolvedSource.optionNameSnapshot,
        )
        if (!snapshotCompatible) {
          conflicts.push({
            code: 'snapshot_mismatch',
            severity: 'blocking',
            message: `기존 품번(opt="") 규칙(${row.code})과 상품/옵션 스냅샷이 불일치합니다.`,
            existingRule: rule,
          })
        }
        conflicts.push({
          code: 'product_level_rule_conflict',
          severity: 'blocking',
          message: `동일 마켓 상품코드에 기존 품번(opt="") 규칙(${row.code})이 이미 존재해 충돌합니다. 기존 품번 규칙을 먼저 확인해 주세요.`,
          existingRule: rule,
        })
      } else {
        conflicts.push({
          code: 'product_level_rule_conflict',
          severity: 'warning',
          message: `동일 마켓 상품코드에 무옵션 품번(opt="") 규칙(${row.code})이 별도로 등록되어 있습니다. 기존 품번 규칙은 유지됩니다.`,
          existingRule: rule,
        })
      }
    }

    for (const row of sameMarketPrefixProductRows) {
      const rule = buildRuleSummary(row, componentsByCode)
      const isOptionless = resolvedSource.marketplaceOptionId === EXACT_OPTION_ID
      conflicts.push({
        code: 'product_level_rule_conflict',
        severity: isOptionless ? 'blocking' : 'warning',
        message: isOptionless
          ? `상위 품번(opt="") 규칙(${row.code}, 품번: ${row.marketplaceProductId})이 이미 이 상품코드를 포함합니다.`
          : `상위 품번(opt="") 규칙(${row.code}, 품번: ${row.marketplaceProductId})이 존재합니다. 기존 규칙은 유지됩니다.`,
        existingRule: rule,
      })
    }
  }

  // 4) Legacy marketplace ID conflicts (sabangnet-*, manual-*, esm, direct aliases)
  let preferredLegacyAttachCodeId: string | null = null
  const legacyCandidateRows = existingSourceRows.filter((row) =>
    row.marketplaceProductId === resolvedSource.marketplaceProductId
    && row.marketplaceId !== resolvedSource.marketplaceId,
  )

  for (const row of legacyCandidateRows) {
    const relation = isLegacyRelatedMarketplace(resolvedSource.marketplaceId, row.marketplaceId)
    if (!relation.related) continue
    if (!optionsOverlapForLegacy(
      row.marketplaceOptionId,
      row.optionNameSnapshot,
      resolvedSource.marketplaceOptionId,
      resolvedSource.optionNameSnapshot,
    )) {
      continue
    }

    const rule = buildRuleSummary(row, componentsByCode)
    const existingSig = componentSignature(rule.components)
    const snapshotMatches = isMappingSourceSnapshotCompatible(
      {
        marketplaceOptionId: row.marketplaceOptionId,
        productNameSnapshot: row.productNameSnapshot,
        optionNameSnapshot: row.optionNameSnapshot,
      },
      resolvedSource.productNameSnapshot,
      resolvedSource.optionNameSnapshot,
    )

    if (requestedSignature !== null && rule.components.length > 0) {
      if (existingSig === requestedSignature && row.isActive) {
        if (!preferredLegacyAttachCodeId) preferredLegacyAttachCodeId = row.mappingCodeId
        conflicts.push({
          code: 'legacy_marketplace_conflict',
          severity: 'warning',
          message: `레거시 마켓ID(${row.marketplaceId})에 동일 SKU 구성의 규칙(${row.code})이 있습니다. 기존 레거시 규칙은 유지되며 현재 마켓 규칙이 기존 매핑코드에 연결됩니다.`,
          existingRule: rule,
        })
      } else if (relation.directAlias || snapshotMatches) {
        conflicts.push({
          code: 'legacy_marketplace_conflict',
          severity: 'blocking',
          message: `레거시 마켓ID(${row.marketplaceId})에 다른 SKU 구성의 기존 규칙(${row.code})이 존재합니다. 규칙 불일치 및 무단 덮어쓰기 방지를 위해 저장을 차단했습니다.`,
          existingRule: rule,
        })
      } else {
        conflicts.push({
          code: 'legacy_marketplace_conflict',
          severity: 'warning',
          message: `레거시 마켓ID(${row.marketplaceId})에 동일 상품코드의 기존 규칙(${row.code})이 있습니다. 기존 레거시 규칙은 변경되지 않습니다.`,
          existingRule: rule,
        })
      }
    } else {
      conflicts.push({
        code: 'legacy_marketplace_conflict',
        severity: 'warning',
        message: `레거시 마켓ID(${row.marketplaceId})에 기존 규칙(${row.code})이 존재합니다. 동일 SKU 구성으로 저장 시 기존 매핑코드에 안전하게 연결됩니다.`,
        existingRule: rule,
      })
    }
  }

  // 5) Existing mapping_codes conflict & attach-or-create target resolution
  let attachTarget: ManualMappingAttachTarget | null = null

  if (requestedCodeRows.length > 0) {
    const existingCode = requestedCodeRows[0]
    const existingComponents = componentsByCode.get(existingCode.id) ?? []
    const existingSig = componentSignature(existingComponents)
    const codeRuleSummary: ExistingMappingRuleSummary = {
      mappingCodeId: existingCode.id,
      code: existingCode.code,
      name: existingCode.name,
      isActive: existingCode.isActive,
      marketplaceId: resolvedSource.marketplaceId,
      marketplaceProductId: resolvedSource.marketplaceProductId,
      marketplaceOptionId: resolvedSource.marketplaceOptionId,
      productNameSnapshot: null,
      optionNameSnapshot: null,
      components: existingComponents,
    }

    if (!existingCode.isActive) {
      conflicts.push({
        code: 'mapping_code_conflict',
        severity: 'blocking',
        message: `요청한 매핑코드(${existingCode.code})는 비활성 상태입니다.`,
        existingRule: codeRuleSummary,
      })
    } else if (requestedSignature !== null && existingSig !== requestedSignature) {
      conflicts.push({
        code: 'mapping_code_conflict',
        severity: 'blocking',
        message: `요청한 매핑코드(${existingCode.code})는 이미 다른 SKU 구성으로 사용 중입니다. 기존 매핑코드를 덮어쓸 수 없습니다.`,
        existingRule: codeRuleSummary,
      })
    } else if (requestedSignature !== null) {
      attachTarget = {
        mappingCodeId: existingCode.id,
        code: existingCode.code,
        name: existingCode.name,
        components: existingComponents,
      }
    }
  } else if (!normalizedRequestedCode && requestedSignature !== null && invalidSkus.length === 0 && componentErrors.length === 0) {
    // Look for an active mapping_code with the exact same component signature (attach-or-create)
    const matchingCodeCandidates = await executor
      .select({
        mappingCodeId: mappingComponents.mappingCodeId,
        code: mappingCodes.code,
        name: mappingCodes.name,
        updatedAt: mappingCodes.updatedAt,
      })
      .from(mappingComponents)
      .innerJoin(mappingCodes, eq(mappingCodes.id, mappingComponents.mappingCodeId))
      .where(and(
        eq(mappingComponents.userId, userId),
        eq(mappingCodes.isActive, true),
        inArray(mappingComponents.sku, requestedSkus),
      ))
      .groupBy(mappingComponents.mappingCodeId, mappingCodes.code, mappingCodes.name, mappingCodes.updatedAt)
      .having(sql`COUNT(*) = ${normalizedComponents.length}`)
      .orderBy(desc(mappingCodes.updatedAt))
      .limit(100)

    if (matchingCodeCandidates.length > 0) {
      const candidateIds = matchingCodeCandidates.map((row) => row.mappingCodeId)
      const allCandidateComponents = await executor
        .select({
          mappingCodeId: mappingComponents.mappingCodeId,
          sku: mappingComponents.sku,
          quantity: mappingComponents.quantity,
        })
        .from(mappingComponents)
        .where(and(
          eq(mappingComponents.userId, userId),
          inArray(mappingComponents.mappingCodeId, candidateIds),
        ))

      const byCandidate = new Map<string, Array<{ sku: string; quantity: number }>>()
      for (const row of allCandidateComponents) {
        const list = byCandidate.get(row.mappingCodeId) ?? []
        list.push({ sku: row.sku.trim(), quantity: row.quantity })
        byCandidate.set(row.mappingCodeId, list)
      }

      const exactMatches = matchingCodeCandidates.filter((candidate) =>
        componentSignature(byCandidate.get(candidate.mappingCodeId) ?? []) === requestedSignature,
      )

      const chosen = (preferredLegacyAttachCodeId
        ? exactMatches.find((candidate) => candidate.mappingCodeId === preferredLegacyAttachCodeId)
        : null) ?? exactMatches[0] ?? null

      if (chosen) {
        attachTarget = {
          mappingCodeId: chosen.mappingCodeId,
          code: chosen.code,
          name: chosen.name,
          components: normalizedComponents.map((component) => {
            const info = requestedSkuInfo.get(component.sku)
            return {
              sku: component.sku,
              quantity: component.quantity,
              productName: info?.productName ?? null,
              optionName: info?.optionName ?? null,
            }
          }),
        }
      }
    }
  }

  const matchingUnmappedOrderIds = resolvedSource.marketplaceId && resolvedSource.marketplaceProductId
    ? await findMatchingUnmappedOrdersForSource(executor, userId, resolvedSource)
    : []

  const hasBlocking = conflicts.some((conflict) => conflict.severity === 'blocking')
  const canSave = !hasBlocking && normalizedComponents.length > 0
  const saveStrategy: 'attach' | 'create' | 'blocked' = hasBlocking
    ? 'blocked'
    : attachTarget
      ? 'attach'
      : 'create'

  return {
    canSave,
    saveStrategy,
    resolvedSource,
    attachTarget,
    conflicts,
    matchingUnmappedOrderCount: matchingUnmappedOrderIds.length,
    matchingUnmappedOrderIds,
  }
}

export async function inspectManualMappingConflicts(
  userId: string,
  input: ManualMappingCheckInput,
  options: { requireComponents?: boolean } = {},
): Promise<ManualMappingCheckResult> {
  return inspectManualMappingConflictsWithExecutor(db, userId, input, options)
}

async function generateUniqueMappingCode(
  executor: DbExecutor,
  userId: string,
  resolvedSource: ResolvedManualMappingSource,
  components: ManualMappingComponentInput[],
  requestedCode?: string | null,
): Promise<string> {
  if (requestedCode?.trim()) {
    return normalizeManualMappingCode(requestedCode.trim())
  }

  const baseSku = components[0]?.sku ?? 'SKU'
  const fingerprint = createHash('sha1')
    .update(`${resolvedSource.marketplaceId}:${resolvedSource.marketplaceProductId}:${resolvedSource.marketplaceOptionId}:${componentSignature(components)}`)
    .digest('hex')
    .slice(0, 8)
  const base = normalizeManualMappingCode(`MAN-${baseSku}-${fingerprint}`)

  const existing = await executor
    .select({ code: mappingCodes.code })
    .from(mappingCodes)
    .where(and(eq(mappingCodes.userId, userId), eq(mappingCodes.code, base)))
    .limit(1)

  if (existing.length === 0) return base

  for (let suffix = 2; suffix <= 20; suffix += 1) {
    const candidate = normalizeManualMappingCode(`${base.slice(0, 36)}-${suffix}`)
    const hit = await executor
      .select({ code: mappingCodes.code })
      .from(mappingCodes)
      .where(and(eq(mappingCodes.userId, userId), eq(mappingCodes.code, candidate)))
      .limit(1)
    if (hit.length === 0) return candidate
  }

  const fallbackHash = createHash('sha1').update(`${base}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 10)
  return normalizeManualMappingCode(`MAN-${fallbackHash}`)
}

async function countRemainingUnmapped(
  executor: DbExecutor,
  userId: string,
): Promise<{ remainingUnmappedOrders: number; remainingUnmappedItems: number }> {
  const [row] = await executor
    .select({
      ordersCount: sql<number>`COUNT(DISTINCT ${orders.id})::int`,
      itemsCount: sql<number>`COUNT(${orderItems.id})::int`,
    })
    .from(orders)
    .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
    .where(and(
      eq(orders.userId, userId),
      eq(orders.status, 'new'),
      isNull(orders.mappedAt),
      sql`COALESCE(${orders.rawData}->'preMappingSetSplit'->>'role', '') <> 'source-parent'`,
    ))

  return {
    remainingUnmappedOrders: row?.ordersCount ?? 0,
    remainingUnmappedItems: row?.itemsCount ?? 0,
  }
}

export async function safeRematchOrders(
  userId: string,
  actorUserId: string,
  requestedOrderIds: string[],
): Promise<ManualMappingRematchSummary> {
  const uniqueRequestedIds = Array.from(new Set(requestedOrderIds.filter(Boolean)))
  if (uniqueRequestedIds.length === 0) {
    const remaining = await countRemainingUnmapped(db, userId)
    return {
      targetOrderCount: 0,
      matchedOrders: 0,
      failedOrders: 0,
      failures: [],
      ...remaining,
    }
  }

  // Only target unmapped orders in status='new' (never touch confirmed/preparing/shipped/etc.)
  const targetRows = await db
    .select({
      orderId: orders.id,
      marketplaceId: orders.marketplaceId,
      marketplaceOrderId: orders.marketplaceOrderId,
      itemId: orderItems.id,
      marketplaceItemId: orderItems.marketplaceItemId,
      verifiedProductId: orderItemSourceIdentifiers.marketplaceProductId,
      sku: orderItems.sku,
      productName: orderItems.productName,
      optionText: orderItems.optionText,
      rawData: orders.rawData,
    })
    .from(orders)
    .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
    .leftJoin(orderItemSourceIdentifiers, and(
      eq(orderItemSourceIdentifiers.orderItemId, orderItems.id),
      eq(orderItemSourceIdentifiers.userId, orders.userId),
      eq(orderItemSourceIdentifiers.marketplaceId, orders.marketplaceId),
      eq(orderItemSourceIdentifiers.productName, orderItems.productName),
      sql`${orderItemSourceIdentifiers.optionText} IS NOT DISTINCT FROM ${orderItems.optionText}`,
      sql`EXISTS (SELECT 1 FROM mapping_sources ms WHERE ms.user_id = ${orders.userId} AND ms.marketplace_id = ${orders.marketplaceId} AND ms.marketplace_product_id = ${orderItemSourceIdentifiers.marketplaceProductId} AND ms.marketplace_option_id = ${orderItemSourceIdentifiers.marketplaceOptionId} AND ms.mapping_code_id = ${orderItemSourceIdentifiers.mappingCodeId})`,
      sql`EXISTS (SELECT 1 FROM mapping_codes mc WHERE mc.id = ${orderItemSourceIdentifiers.mappingCodeId} AND mc.user_id = ${orders.userId} AND mc.is_active = true)`,
      sql`(SELECT count(*) FROM mapping_components c WHERE c.user_id = ${orders.userId} AND c.mapping_code_id = ${orderItemSourceIdentifiers.mappingCodeId}) = 1`,
      sql`EXISTS (SELECT 1 FROM mapping_components c WHERE c.user_id = ${orders.userId} AND c.mapping_code_id = ${orderItemSourceIdentifiers.mappingCodeId} AND c.sku = ${orderItemSourceIdentifiers.componentSku} AND c.quantity = 1)`,
    ))
    .where(and(
      eq(orders.userId, userId),
      eq(orders.status, 'new'),
      isNull(orders.mappedAt),
      inArray(orders.id, uniqueRequestedIds),
    ))

  const rowsByOrderId = new Map<string, typeof targetRows>()
  const orderNoById = new Map<string, string>()
  for (const row of targetRows) {
    orderNoById.set(row.orderId, row.marketplaceOrderId)
    const list = rowsByOrderId.get(row.orderId) ?? []
    list.push(row)
    rowsByOrderId.set(row.orderId, list)
  }

  const eligibleOrderIds = [...rowsByOrderId.keys()]
  if (eligibleOrderIds.length === 0) {
    const remaining = await countRemainingUnmapped(db, userId)
    return {
      targetOrderCount: 0,
      matchedOrders: 0,
      failedOrders: 0,
      failures: [],
      ...remaining,
    }
  }

  const [{ validSkus, skuInfoBySku }, sourceRows, componentRows] = await Promise.all([
    loadSkuCatalog(db, userId),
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
      })
      .from(mappingComponents)
      .innerJoin(mappingCodes, eq(mappingCodes.id, mappingComponents.mappingCodeId))
      .where(and(eq(mappingComponents.userId, userId), eq(mappingCodes.isActive, true))),
  ])

  const sourcesForLookup: MappingSource[] = sourceRows.map((row) => ({
    marketplaceId: row.marketplaceId,
    marketplaceProductId: row.marketplaceProductId,
    marketplaceOptionId: row.marketplaceOptionId,
    productNameSnapshot: row.productNameSnapshot,
    optionNameSnapshot: row.optionNameSnapshot,
    ref: row.mappingCodeId,
  }))

  const componentsByCode = new Map<string, string[]>()
  for (const row of componentRows) {
    const list = componentsByCode.get(row.mappingCodeId) ?? []
    list.push(row.sku.trim())
    componentsByCode.set(row.mappingCodeId, list)
  }

  const validOrderIds: string[] = []
  const failures: ManualMappingRematchFailure[] = []

  for (const orderId of eligibleOrderIds) {
    const items = rowsByOrderId.get(orderId) ?? []
    const marketplaceOrderId = orderNoById.get(orderId) ?? orderId
    let orderFailureReason: string | null = null

    if (items.length > 0 && isPreMappingSetSourceParent(items[0].rawData)) {
      failures.push({
        orderId,
        marketplaceOrderId,
        reason: '매핑 전 세트 분리 완료된 원본 주문입니다. 분리된 구성품 주문을 매핑해 주세요.',
      })
      continue
    }

    if (items.length > 0 && isPreMappingSetHeld(items[0].rawData)) {
      failures.push({
        orderId,
        marketplaceOrderId,
        reason: '미확정 세트 보류 상태의 주문은 단품으로 재매칭할 수 없습니다. 세트 구성을 확정·분리하거나 보류를 해제해 주세요.',
      })
      continue
    }

    for (const item of items) {
      const candidateIds = Array.from(new Set(
        [item.marketplaceItemId, item.sku, item.verifiedProductId, ...getRawMappingCandidateIdsForItem(item.rawData, item.marketplaceItemId)]
          .map((id) => id?.trim())
          .filter((id): id is string => Boolean(id))
          .filter((id) => !isIgnoredMappingCandidate(item.marketplaceId, id)),
      ))

      const directSku = findDirectSkuForOrder(candidateIds, skuInfoBySku, item.optionText)
      if (directSku) continue

      const mappingCodeId = lookupCompatibleMappingRef(
        sourcesForLookup,
        item.marketplaceId,
        candidateIds,
        item.optionText,
        item.productName,
      )
      if (!mappingCodeId) {
        const targetLabel = candidateIds[0] ?? item.productName
        orderFailureReason = `내부 상품코드 매핑 실패: ${targetLabel}`
        break
      }

      const componentSkus = componentsByCode.get(mappingCodeId) ?? []
      if (componentSkus.length === 0) {
        orderFailureReason = `매핑 구성품이 비어 있습니다: ${item.productName}`
        break
      }

      const invalidComponentSkus = componentSkus.filter((sku) => !validSkus.has(sku))
      if (invalidComponentSkus.length > 0) {
        orderFailureReason = `상품/재고에 없는 SKU 포함: ${invalidComponentSkus.join(', ')}`
        break
      }
    }

    if (orderFailureReason) {
      failures.push({ orderId, marketplaceOrderId, reason: orderFailureReason })
    } else {
      validOrderIds.push(orderId)
    }
  }

  let matchedOrders: Array<{ id: string; mappedAt: Date | null }> = []

  if (validOrderIds.length > 0) {
    try {
      matchedOrders = await db.transaction(async (tx) => {
        const current = await tx.select({ id: orders.id, status: orders.status, rawData: orders.rawData })
          .from(orders).where(and(eq(orders.userId, userId), inArray(orders.id, validOrderIds)))
          .orderBy(orders.id).for('update')
        if (current.length !== validOrderIds.length || current.some((order) => order.status !== 'new' || isPreMappingSetSourceParent(order.rawData) || isPreMappingSetHeld(order.rawData))) {
          throw new Error('주문 상태가 변경되었거나 세트 분리된 원본입니다. 다시 확인해 주세요.')
        }
        await lockOrderItemsForOrders(tx, userId, validOrderIds, actorUserId)

        const unresolvedItems = await tx
          .select({ itemId: orderItems.id, orderId: orderItems.orderId })
          .from(orderItems)
          .innerJoin(orders, eq(orders.id, orderItems.orderId))
          .where(and(
            eq(orders.userId, userId),
            inArray(orderItems.orderId, validOrderIds),
            sql`${orderItems.lockedSku} IS NULL AND ${orderItems.lockedMappingCodeId} IS NULL`,
          ))

        const unresolvedOrderIds = new Set(unresolvedItems.map((item) => item.orderId))
        const readyOrderIds = validOrderIds.filter((id) => !unresolvedOrderIds.has(id))

        for (const unresolvedId of unresolvedOrderIds) {
          failures.push({
            orderId: unresolvedId,
            marketplaceOrderId: orderNoById.get(unresolvedId) ?? unresolvedId,
            reason: '매핑 결과를 확정상품 스냅샷으로 저장하지 못했습니다.',
          })
        }

        if (readyOrderIds.length === 0) return []

        return tx
          .update(orders)
          .set({
            mappedAt: new Date(),
            mappedByUserId: actorUserId,
            updatedAt: new Date(),
          })
          .where(and(
            eq(orders.userId, userId),
            eq(orders.status, 'new'),
            isNull(orders.mappedAt),
            inArray(orders.id, readyOrderIds),
          ))
          .returning({ id: orders.id, mappedAt: orders.mappedAt })
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : '재매칭 저장 중 오류가 발생했습니다.'
      for (const orderId of validOrderIds) {
        failures.push({
          orderId,
          marketplaceOrderId: orderNoById.get(orderId) ?? orderId,
          reason,
        })
      }
    }
  }

  if (matchedOrders.length > 0) {
    await logOrderChanges(matchedOrders.map((order) => ({
      orderId: order.id,
      userId,
      actorId: actorUserId,
      action: 'mapping.applied',
      title: '매핑완료 (수동매핑 재매칭)',
      description: '주문수집 수동 매핑 저장 후 자동 재매칭이 완료되었습니다.',
      after: { mappedAt: order.mappedAt },
    })))
  }

  const remaining = await countRemainingUnmapped(db, userId)
  return {
    targetOrderCount: eligibleOrderIds.length,
    matchedOrders: matchedOrders.length,
    failedOrders: failures.length,
    failures,
    ...remaining,
  }
}

export async function saveManualMappingAndRematch(
  userId: string,
  actorUserId: string,
  input: ManualMappingSaveInput,
): Promise<ManualMappingSaveResult> {
  const { normalized: normalizedComponents } = normalizeComponentInputs(input.components)

  let savedResult: {
    action: 'attached' | 'created'
    mappingCodeId: string
    code: string
    name: string
    sourceId: string
    resolvedSource: ResolvedManualMappingSource
    components: ManualMappingComponentView[]
    warnings: ManualMappingConflict[]
    matchingUnmappedOrderIds: string[]
  }

  try {
    savedResult = await db.transaction(async (tx) => {
      const check = await inspectManualMappingConflictsWithExecutor(
        tx,
        userId,
        input,
        { requireComponents: true },
      )

      const blocking = check.conflicts.filter((conflict) => conflict.severity === 'blocking')
      if (blocking.length > 0 || !check.canSave) {
        const isValidationOnly = blocking.every((conflict) =>
          conflict.code === 'blocked_source_key' || conflict.code === 'invalid_component_sku',
        )
        throw new ManualMappingError(
          isValidationOnly ? 400 : 409,
          blocking[0]?.message ?? '기존 매핑 규칙과 충돌하여 저장할 수 없습니다.',
          check.conflicts,
        )
      }

      const { skuInfoBySku } = await loadSkuCatalog(
        tx,
        userId,
        normalizedComponents.map((component) => component.sku),
      )
      const componentViews: ManualMappingComponentView[] = normalizedComponents.map((component) => {
        const info = skuInfoBySku.get(component.sku)
        return {
          sku: component.sku,
          quantity: component.quantity,
          productName: info?.productName ?? null,
          optionName: info?.optionName ?? null,
        }
      })

      let action: 'attached' | 'created'
      let mappingCodeId: string
      let code: string
      let name: string

      if (check.attachTarget) {
        // Attach-only: NEVER mutate existing mapping_codes, mapping_components, or other mapping_sources.
        action = 'attached'
        mappingCodeId = check.attachTarget.mappingCodeId
        code = check.attachTarget.code
        name = check.attachTarget.name
      } else {
        action = 'created'
        code = await generateUniqueMappingCode(
          tx,
          userId,
          check.resolvedSource,
          normalizedComponents,
          input.requestedCode,
        )
        const fallbackName = check.resolvedSource.productNameSnapshot
          || componentViews.map((component) => component.productName ?? component.sku).join(' + ')
        name = input.name?.trim() || fallbackName

        const [createdCode] = await tx
          .insert(mappingCodes)
          .values({
            userId,
            code,
            name,
            note: input.note?.trim() || null,
            isActive: true,
          })
          .returning({ id: mappingCodes.id, code: mappingCodes.code, name: mappingCodes.name })

        mappingCodeId = createdCode.id
        code = createdCode.code
        name = createdCode.name

        await tx.insert(mappingComponents).values(
          normalizedComponents.map((component) => ({
            userId,
            mappingCodeId,
            sku: component.sku,
            quantity: component.quantity,
          })),
        )
      }

      // Safe insert ONLY: NEVER delete or overwrite an existing mapping_sources row!
      const [insertedSource] = await tx
        .insert(mappingSources)
        .values({
          userId,
          mappingCodeId,
          marketplaceId: check.resolvedSource.marketplaceId,
          marketplaceProductId: check.resolvedSource.marketplaceProductId,
          marketplaceOptionId: check.resolvedSource.marketplaceOptionId,
          productNameSnapshot: check.resolvedSource.productNameSnapshot,
          optionNameSnapshot: check.resolvedSource.optionNameSnapshot,
        })
        .returning({ id: mappingSources.id })

      return {
        action,
        mappingCodeId,
        code,
        name,
        sourceId: insertedSource.id,
        resolvedSource: check.resolvedSource,
        components: componentViews,
        warnings: check.conflicts.filter((conflict) => conflict.severity === 'warning'),
        matchingUnmappedOrderIds: check.matchingUnmappedOrderIds,
      }
    })
  } catch (error) {
    if (error instanceof ManualMappingError) throw error
    const uniqueInfo = isUniqueConstraintError(error)
    if (uniqueInfo.isSourceConflict) {
      throw new ManualMappingError(
        409,
        '이미 등록된 마켓상품/옵션 매핑 규칙입니다. 기존 규칙 덮어쓰기를 차단했습니다.',
        [{
          code: 'exact_source_exists',
          severity: 'blocking',
          message: '동시 저장 또는 기존 규칙과 마켓상품/옵션 키가 중복되어 차단되었습니다.',
        }],
      )
    }
    if (uniqueInfo.isCodeConflict) {
      throw new ManualMappingError(
        409,
        '이미 사용 중인 매핑코드입니다.',
        [{
          code: 'mapping_code_conflict',
          severity: 'blocking',
          message: '동일한 매핑코드가 이미 존재합니다.',
        }],
      )
    }
    throw error
  }

  const rematchEnabled = input.rematch !== false
  const rematchOrderIds = Array.from(new Set([
    ...savedResult.matchingUnmappedOrderIds,
    ...(Array.isArray(input.rematchOrderIds) ? input.rematchOrderIds.filter(Boolean) : []),
  ]))

  const rematch = rematchEnabled
    ? await safeRematchOrders(userId, actorUserId, rematchOrderIds)
    : {
        targetOrderCount: 0,
        matchedOrders: 0,
        failedOrders: 0,
        failures: [],
        ...(await countRemainingUnmapped(db, userId)),
      }

  return {
    ok: true,
    action: savedResult.action,
    mappingCode: {
      id: savedResult.mappingCodeId,
      code: savedResult.code,
      name: savedResult.name,
      components: savedResult.components,
    },
    source: {
      id: savedResult.sourceId,
      marketplaceId: savedResult.resolvedSource.marketplaceId,
      marketplaceProductId: savedResult.resolvedSource.marketplaceProductId,
      marketplaceOptionId: savedResult.resolvedSource.marketplaceOptionId,
      productNameSnapshot: savedResult.resolvedSource.productNameSnapshot,
      optionNameSnapshot: savedResult.resolvedSource.optionNameSnapshot,
    },
    warnings: savedResult.warnings,
    rematch,
  }
}

export async function listUnmappedOrderItemsForCollect(
  userId: string,
  options: {
    orderIds?: string[]
    marketplaceId?: string
    q?: string
    limit?: number
  } = {},
): Promise<UnmappedOrderListResult> {
  const limit = Math.min(500, Math.max(1, options.limit ?? 200))
  const trimmedQ = options.q?.trim() ?? ''
  const trimmedMarket = options.marketplaceId?.trim() ?? ''
  const filterOrderIds = Array.isArray(options.orderIds)
    ? Array.from(new Set(options.orderIds.filter(Boolean)))
    : []

  const whereParts = [
    eq(orders.userId, userId),
    eq(orders.status, 'new'),
    isNull(orders.mappedAt),
  ]

  if (filterOrderIds.length > 0) {
    whereParts.push(or(
      inArray(orders.id, filterOrderIds),
      sql`(${orders.rawData}->'preMappingSetSplit'->>'sourceOrderId') IN (${sql.join(filterOrderIds.map((id) => sql`${id}`), sql`, `)})`,
    )!)
  }
  if (trimmedMarket) {
    whereParts.push(eq(orders.marketplaceId, trimmedMarket))
  }
  if (trimmedQ) {
    const pattern = `%${trimmedQ}%`
    whereParts.push(or(
      sql`${orders.marketplaceOrderId} ILIKE ${pattern}`,
      sql`COALESCE(${orderItems.marketplaceItemId}, '') ILIKE ${pattern}`,
      sql`COALESCE(${orderItems.sku}, '') ILIKE ${pattern}`,
      sql`${orderItems.productName} ILIKE ${pattern}`,
      sql`COALESCE(${orderItems.optionText}, '') ILIKE ${pattern}`,
    )!)
  }

  const activeWhereParts = [
    ...whereParts,
    sql`COALESCE(${orders.rawData}->'preMappingSetSplit'->>'role', '') <> 'source-parent'`,
  ]
  const splitParentWhereParts = [
    ...whereParts,
    sql`COALESCE(${orders.rawData}->'preMappingSetSplit'->>'role', '') = 'source-parent'`,
  ]

  // Select ONLY non-PII columns (no buyer/recipient name, phone, address, or deliveryMessage)
  const [rawRows, splitParentRawRows, totalCounts] = await Promise.all([
    db
      .select({
        orderId: orders.id,
        orderItemId: orderItems.id,
        marketplaceId: orders.marketplaceId,
        marketplaceOrderId: orders.marketplaceOrderId,
        orderedAt: orders.orderedAt,
        rawData: orders.rawData,
        marketplaceItemId: orderItems.marketplaceItemId,
        sku: orderItems.sku,
        productName: orderItems.productName,
        optionText: orderItems.optionText,
        quantity: orderItems.quantity,
      })
      .from(orders)
      .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
      .where(and(...activeWhereParts))
      .orderBy(desc(orders.collectedAt), desc(orders.orderedAt), desc(orders.id))
      .limit(limit),
    db
      .select({
        orderId: orders.id,
        orderItemId: orderItems.id,
        marketplaceId: orders.marketplaceId,
        marketplaceOrderId: orders.marketplaceOrderId,
        orderedAt: orders.orderedAt,
        rawData: orders.rawData,
        productName: orderItems.productName,
        optionText: orderItems.optionText,
        quantity: orderItems.quantity,
      })
      .from(orders)
      .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
      .where(and(...splitParentWhereParts))
      .orderBy(desc(orders.updatedAt), desc(orders.id))
      .limit(100),
    db
      .select({
        ordersCount: sql<number>`COUNT(DISTINCT ${orders.id})::int`,
        itemsCount: sql<number>`COUNT(${orderItems.id})::int`,
      })
      .from(orders)
      .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
      .where(and(...activeWhereParts)),
  ])

  const allChildOrderIds = Array.from(new Set(
    splitParentRawRows.flatMap((row) => getPreMappingSetSplitParentMeta(row.rawData)?.childOrderIds ?? []),
  ))
  const childStatusRows = allChildOrderIds.length > 0
    ? await db
        .select({ id: orders.id, mappedAt: orders.mappedAt })
        .from(orders)
        .where(and(eq(orders.userId, userId), inArray(orders.id, allChildOrderIds)))
    : []
  const childMappedById = new Map(childStatusRows.map((row) => [row.id, Boolean(row.mappedAt)]))

  const splitParents: PreservedSplitParentView[] = splitParentRawRows.flatMap((row) => {
    const meta = getPreMappingSetSplitParentMeta(row.rawData)
    if (!meta) return []
    return [{
      orderId: row.orderId,
      orderItemId: row.orderItemId,
      marketplaceId: row.marketplaceId,
      marketplaceName: getMarketplaceDisplayName(row.marketplaceId, row.rawData),
      marketplaceOrderId: row.marketplaceOrderId,
      orderedAt: row.orderedAt instanceof Date ? row.orderedAt.toISOString() : String(row.orderedAt),
      productName: row.productName,
      optionText: row.optionText,
      quantity: row.quantity,
      splitAt: meta.splitAt,
      components: (meta.components ?? []).map((comp) => ({
        index: comp.index,
        componentName: comp.componentName,
        optionText: comp.optionText ?? null,
        unitQuantity: comp.unitQuantity,
        expandedQuantity: comp.expandedQuantity,
        skuHint: comp.skuHint ?? null,
        childOrderId: comp.childOrderId,
        childOrderItemId: comp.childOrderItemId,
        mapped: childMappedById.get(comp.childOrderId) ?? false,
      })),
    }]
  })

  const totalUnmappedOrders = totalCounts[0]?.ordersCount ?? 0
  const totalUnmappedItems = totalCounts[0]?.itemsCount ?? 0

  if (rawRows.length === 0) {
    return {
      summary: {
        totalUnmappedOrders,
        totalUnmappedItems,
        readyToRematchOrders: 0,
        needsManualMappingItems: 0,
        conflictItems: 0,
        groupedKeysCount: 0,
        heldUnconfirmedSetOrders: 0,
        splitComponentItems: 0,
        splitSourceOrders: splitParents.length,
      },
      items: [],
      splitParents,
      marketplaces: [],
    }
  }

  const derivedRows = rawRows.map((row) => {
    const derivedProductId = derivePrimaryMarketplaceProductId({
      marketplaceId: row.marketplaceId,
      marketplaceItemId: row.marketplaceItemId,
      sku: row.sku,
      rawData: row.rawData,
    })
    const resolved = resolveManualMappingSource({
      marketplaceId: row.marketplaceId,
      marketplaceProductId: derivedProductId,
      matchMode: 'option',
      productNameSnapshot: row.productName,
      optionNameSnapshot: row.optionText,
    })
    const candidateIds = Array.from(new Set(
      [row.marketplaceItemId, row.sku, derivedProductId, ...getRawMappingCandidateIdsForItem(row.rawData, row.marketplaceItemId)]
        .map((id) => id?.trim())
        .filter((id): id is string => Boolean(id))
        .filter((id) => !isIgnoredMappingCandidate(row.marketplaceId, id)),
    ))
    return {
      ...row,
      marketplaceName: getMarketplaceDisplayName(row.marketplaceId, row.rawData),
      derivedProductId: resolved.marketplaceProductId,
      derivedOptionId: resolved.marketplaceOptionId,
      resolvedSource: resolved,
      candidateIds,
      groupKey: `${row.marketplaceId}\0${resolved.marketplaceProductId}\0${resolved.marketplaceOptionId}`,
    }
  })

  const pageMarketplaceIds = Array.from(new Set(derivedRows.map((row) => row.marketplaceId)))
  const pageProductIds = Array.from(new Set(
    derivedRows.flatMap((row) => {
      const ids = [...row.candidateIds]
      if (row.derivedProductId) ids.push(row.derivedProductId)
      const sepIdx = row.derivedProductId.indexOf(MAPPING_SEPARATOR)
      if (sepIdx > 0) ids.push(row.derivedProductId.slice(0, sepIdx))
      return ids
    }).filter(Boolean),
  ))

  const [{ validSkus, skuInfoBySku }, candidateSources] = await Promise.all([
    loadSkuCatalog(db, userId),
    pageProductIds.length > 0
      ? db
          .select({
            id: mappingSources.id,
            mappingCodeId: mappingSources.mappingCodeId,
            code: mappingCodes.code,
            name: mappingCodes.name,
            isActive: mappingCodes.isActive,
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
            or(
              inArray(mappingSources.marketplaceProductId, pageProductIds),
              and(
                inArray(mappingSources.marketplaceId, pageMarketplaceIds),
                eq(mappingSources.marketplaceOptionId, ''),
              ),
            ),
          ))
      : [],
  ])

  const candidateCodeIds = Array.from(new Set(candidateSources.map((row) => row.mappingCodeId)))
  const candidateComponents = candidateCodeIds.length > 0
    ? await db
        .select({
          mappingCodeId: mappingComponents.mappingCodeId,
          sku: mappingComponents.sku,
          quantity: mappingComponents.quantity,
        })
        .from(mappingComponents)
        .where(and(
          eq(mappingComponents.userId, userId),
          inArray(mappingComponents.mappingCodeId, candidateCodeIds),
        ))
    : []

  const componentsByCode = new Map<string, ManualMappingComponentView[]>()
  for (const row of candidateComponents) {
    const sku = row.sku.trim()
    const info = skuInfoBySku.get(sku)
    const list = componentsByCode.get(row.mappingCodeId) ?? []
    list.push({
      sku,
      quantity: row.quantity,
      productName: info?.productName ?? null,
      optionName: info?.optionName ?? null,
    })
    componentsByCode.set(row.mappingCodeId, list)
  }

  const activeSourcesForLookup: MappingSource[] = candidateSources
    .filter((row) => row.isActive)
    .map((row) => ({
      marketplaceId: row.marketplaceId,
      marketplaceProductId: row.marketplaceProductId,
      marketplaceOptionId: row.marketplaceOptionId,
      productNameSnapshot: row.productNameSnapshot,
      optionNameSnapshot: row.optionNameSnapshot,
      ref: row.mappingCodeId,
    }))

  const sourcesByProductId = new Map<string, typeof candidateSources>()
  for (const source of candidateSources) {
    const list = sourcesByProductId.get(source.marketplaceProductId) ?? []
    list.push(source)
    sourcesByProductId.set(source.marketplaceProductId, list)
  }

  const orderIdsByGroupKey = new Map<string, Set<string>>()
  for (const row of derivedRows) {
    const set = orderIdsByGroupKey.get(row.groupKey) ?? new Set<string>()
    set.add(row.orderId)
    orderIdsByGroupKey.set(row.groupKey, set)
  }

  const readyOrderIds = new Set<string>()
  const heldOrderIds = new Set<string>()
  let needsManualMappingItems = 0
  let conflictItems = 0
  let splitComponentItems = 0
  const marketplaceCounts = new Map<string, { marketplaceId: string; marketplaceName: string; count: number }>()

  const items: UnmappedOrderItemView[] = derivedRows.map((row) => {
    const existingMkt = marketplaceCounts.get(row.marketplaceId)
    if (existingMkt) existingMkt.count += 1
    else marketplaceCounts.set(row.marketplaceId, {
      marketplaceId: row.marketplaceId,
      marketplaceName: row.marketplaceName,
      count: 1,
    })

    const splitComponentMeta = getPreMappingSetSplitComponentMeta(row.rawData)
    const holdMeta = getPreMappingSetHoldMeta(row.rawData)
    const isHeldSet = isPreMappingSetHeld(row.rawData)
    const setWorkflowState: UnmappedOrderItemView['setWorkflowState'] = splitComponentMeta
      ? 'split_component'
      : isHeldSet
        ? 'unconfirmed_set_hold'
        : 'normal'

    if (splitComponentMeta) {
      splitComponentItems += 1
    }

    const preflightConflicts: ManualMappingConflict[] = []

    const directSku = findDirectSkuForOrder(row.candidateIds, skuInfoBySku, row.optionText)
    const matchedCodeId = directSku
      ? '__direct_sku__'
      : lookupCompatibleMappingRef(
          activeSourcesForLookup,
          row.marketplaceId,
          row.candidateIds,
          row.optionText,
          row.productName,
        )

    let mappingState: UnmappedOrderItemView['mappingState'] = 'unmapped'

    if (isHeldSet) {
      mappingState = 'held_set'
      heldOrderIds.add(row.orderId)
      preflightConflicts.push({
        code: 'unconfirmed_set_held',
        severity: 'blocking',
        message: holdMeta?.reason
          ? `미확정 세트 보류 (${holdMeta.reason}) — 단품 매핑/추측 차단`
          : '미확정 세트 보류 — 구성 확정·분리 전 단품 매핑 차단',
      })
    } else if (matchedCodeId === '__direct_sku__') {
      mappingState = 'ready'
      readyOrderIds.add(row.orderId)
    } else if (matchedCodeId) {
      const comps = componentsByCode.get(matchedCodeId) ?? []
      const invalidSkus = comps.filter((c) => !validSkus.has(c.sku)).map((c) => c.sku)
      if (comps.length === 0 || invalidSkus.length > 0) {
        mappingState = 'conflict'
        preflightConflicts.push({
          code: 'invalid_component_sku',
          severity: 'blocking',
          message: comps.length === 0
            ? '기존 매핑코드의 SKU 구성품이 비어 있습니다.'
            : `기존 매핑코드에 유효하지 않은 SKU가 포함되어 있습니다: ${invalidSkus.join(', ')}`,
        })
      } else {
        mappingState = 'ready'
        readyOrderIds.add(row.orderId)
      }
    } else {
      // Inspect preflight conflicts on this unmapped item
      if (
        !row.derivedProductId
        || isBlockedMappingSourcePair(row.marketplaceId, row.derivedProductId, row.derivedOptionId)
      ) {
        preflightConflicts.push({
          code: 'blocked_source_key',
          severity: 'blocking',
          message: '재사용 가능한 상품코드가 없거나 주문번호/행번호 형식입니다.',
        })
      }

      const productSources = sourcesByProductId.get(row.derivedProductId) ?? []
      for (const source of productSources) {
        if (source.marketplaceId === row.marketplaceId) {
          const rule = buildRuleSummary(source, componentsByCode)
          if (source.marketplaceOptionId === row.derivedOptionId) {
            if (!source.isActive) {
              preflightConflicts.push({
                code: 'inactive_mapping_code',
                severity: 'blocking',
                message: `비활성 매핑코드(${source.code})에 연결된 상품/옵션입니다.`,
                existingRule: rule,
              })
            }
            if (!isMappingSourceSnapshotCompatible(source, row.productName, row.optionText)) {
              preflightConflicts.push({
                code: 'snapshot_mismatch',
                severity: 'blocking',
                message: `기존 규칙(${source.code})과 상품/옵션 스냅샷이 불일치합니다.`,
                existingRule: rule,
              })
            } else {
              preflightConflicts.push({
                code: 'exact_source_exists',
                severity: 'blocking',
                message: `동일 키의 기존 규칙(${source.code})이 존재합니다.`,
                existingRule: rule,
              })
            }
          } else if (source.marketplaceOptionId === '') {
            const competes = row.derivedOptionId === EXACT_OPTION_ID
              || (Boolean(source.optionNameSnapshot?.trim()) && optionTextEquals(source.optionNameSnapshot, row.derivedOptionId))
            preflightConflicts.push({
              code: 'product_level_rule_conflict',
              severity: competes ? 'blocking' : 'warning',
              message: competes
                ? `기존 품번(opt="") 규칙(${source.code})과 충돌합니다.`
                : `동일 상품코드에 기존 품번(opt="") 규칙(${source.code})이 존재합니다.`,
              existingRule: rule,
            })
          }
        } else {
          const relation = isLegacyRelatedMarketplace(row.marketplaceId, source.marketplaceId)
          if (
            relation.related
            && optionsOverlapForLegacy(
              source.marketplaceOptionId,
              source.optionNameSnapshot,
              row.derivedOptionId,
              row.optionText,
            )
          ) {
            preflightConflicts.push({
              code: 'legacy_marketplace_conflict',
              severity: 'warning',
              message: `레거시 마켓ID(${source.marketplaceId})에 기존 규칙(${source.code})이 있습니다.`,
              existingRule: buildRuleSummary(source, componentsByCode),
            })
          }
        }
      }

      if (preflightConflicts.some((conflict) => conflict.severity === 'blocking')) {
        mappingState = 'conflict'
        conflictItems += 1
      } else {
        mappingState = 'unmapped'
        needsManualMappingItems += 1
      }
    }

    const relatedOrderIds = [...(orderIdsByGroupKey.get(row.groupKey) ?? new Set([row.orderId]))]

    return {
      orderId: row.orderId,
      orderItemId: row.orderItemId,
      marketplaceId: row.marketplaceId,
      marketplaceName: row.marketplaceName,
      marketplaceOrderId: row.marketplaceOrderId,
      orderedAt: row.orderedAt instanceof Date ? row.orderedAt.toISOString() : String(row.orderedAt),
      marketplaceItemId: row.marketplaceItemId,
      sku: row.sku,
      productName: row.productName,
      optionText: row.optionText,
      quantity: row.quantity,
      derivedProductId: row.derivedProductId,
      derivedOptionId: row.derivedOptionId,
      hasOptionText: Boolean(row.optionText?.trim()),
      mappingState,
      setWorkflowState,
      setSuspect: setWorkflowState === 'normal' && looksLikeSetProduct(row.productName, row.optionText),
      splitInfo: splitComponentMeta
        ? {
            sourceOrderId: splitComponentMeta.sourceOrderId,
            sourceMarketplaceOrderId: splitComponentMeta.sourceMarketplaceOrderId,
            sourceProductName: splitComponentMeta.sourceProductName,
            sourceOptionText: splitComponentMeta.sourceOptionText,
            sourceSetQuantity: splitComponentMeta.sourceSetQuantity,
            partIndex: splitComponentMeta.partIndex,
            totalComponents: splitComponentMeta.totalComponents,
            unitQuantity: splitComponentMeta.unitQuantity,
            expandedQuantity: splitComponentMeta.expandedQuantity,
            skuHint: splitComponentMeta.skuHint,
            componentProductKey: splitComponentMeta.componentProductKey,
          }
        : null,
      holdInfo: isHeldSet && holdMeta
        ? {
            reason: holdMeta.reason ?? null,
            heldAt: holdMeta.heldAt,
          }
        : null,
      relatedOrderCount: relatedOrderIds.length,
      relatedOrderIds,
      preflightConflicts,
    }
  })

  return {
    summary: {
      totalUnmappedOrders,
      totalUnmappedItems,
      readyToRematchOrders: readyOrderIds.size,
      needsManualMappingItems,
      conflictItems,
      groupedKeysCount: orderIdsByGroupKey.size,
      heldUnconfirmedSetOrders: heldOrderIds.size,
      splitComponentItems,
      splitSourceOrders: splitParents.length,
    },
    items,
    splitParents,
    marketplaces: [...marketplaceCounts.values()].sort((a, b) => b.count - a.count),
  }
}

export async function listAllUnmappedOrderIds(userId: string, limit = 500): Promise<string[]> {
  const rows = await db
    .select({ id: orders.id })
    .from(orders)
    .where(and(
      eq(orders.userId, userId),
      eq(orders.status, 'new'),
      isNull(orders.mappedAt),
      ne(orders.marketplaceOrderId, ''),
      sql`COALESCE(${orders.rawData}->'preMappingSetSplit'->>'role', '') <> 'source-parent'`,
      sql`COALESCE(${orders.rawData}->'preMappingSetHold'->>'status', '') <> 'held'`,
    ))
    .orderBy(desc(orders.collectedAt), desc(orders.id))
    .limit(limit)

  return rows.map((row) => row.id)
}
