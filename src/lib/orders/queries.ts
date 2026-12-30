/**
 * Order queries with server-side filtering and pagination.
 *
 * Used by the dashboard to list, filter, and paginate orders.
 * All queries run server-side (offset/limit pagination acceptable for admin tool).
 */

import { unstable_cache } from 'next/cache'
import { db } from '@/lib/db'
import { orders, orderItems, claims, shipments, orderMemos, products, productVariants, inventory, shipmentGroups, shipmentGroupOrders, scanLogs, mappingCodes, mappingSources, mappingComponents, marketplaceConnections, giftRules } from '@/lib/db/schema'
import { eq, and, or, ilike, gte, lte, desc, asc, sql, count, countDistinct, inArray, notInArray, isNotNull, isNull, exists, getTableColumns } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { OrderFilters, MappingStatus, OrderStage, OrderStats } from './types'
// re-export so existing imports `import { OrderStats } from '@/lib/orders/queries'` keep working
export type { OrderStats }
import { EXACT_OPTION_ID, getRawMappingCandidateIdsForItem, isMappingSourceSnapshotCompatible, lookupCompatibleMappingRef, type MappingSource } from './mapping-match'
import { getOrderChangeLogs } from './change-log'
import { extractGiftRuleId, isGiftOrderItem } from './gift-item'
import { resolveMarketplaceDisplayName } from '@/lib/marketplace/collect-options'
import {
  COUPANG_MARKETPLACE_ID,
  COUPANG_ROCKET_FILTER_ID,
  COUPANG_STANDARD_FILTER_ID,
  getOrderChannelDisplayName,
  getOrderMarketplaceSourceNames,
} from './fulfillment-channel'

const SABANGNET_MALL_NAMES_BY_MARKETPLACE: Record<string, string[]> = {
  '10x10': ['텐바이텐'],
  ably: ['에이블리'],
  always: ['올웨이즈'],
  'banana-b2b': ['바나나B2B'],
  'manual-txhMLo': ['베이비빌리'],
  cafe24: ['Cafe24(신) 유튜브쇼핑', '일오삼공', '집정리(cafe24)', '원룸만들기'],
  cjonestyle: ['CJ온스타일'],
  coupang: ['쿠팡', '쿠팡 로켓배송(신)'],
  domechango: ['도매창고', '도매창고(수)'],
  domeggook: ['도매꾹'],
  domesin: ['도매의신'],
  elevenst: ['11번가'],
  esm: ['ESM옥션', 'ESM지마켓'],
  'funtastic-b2b': ['펀타스틱B2B', '펀타스틱 B2B'],
  'gs-shop': ['GS shop', 'GS샵'],
  'hyundai-hmall': ['현대홈쇼핑', '현대홈쇼핑(3)'],
  'kakao-gift': ['카카오선물하기', '카카오톡선물하기'],
  'kakao-store': ['카카오쇼핑하기', '카카오톡스토어'],
  naver: ['스마트스토어'],
  nsmall: ['NS홈쇼핑(신)', 'NS홈쇼핑'],
  ohouse: ['오늘의집'],
  onchannel: ['온채널'],
  ownerclan: ['오너클랜'],
  specialoffer: ['스페셜오퍼'],
  ssgmall: ['SSG', 'SSG.COM'],
  'manual-NUQyoT': ['펀타스틱 퍼스트몰'],
  tobizon: ['토비즈온', '투비즈온'],
  'toss-shopping': ['토스쇼핑'],
  zigzag: ['카카오스타일 (지그재그, 포스티)', '지그재그'],
}

function extractExecuteRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[]
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray((result as { rows: unknown }).rows)) {
    return (result as { rows: T[] }).rows
  }
  return []
}

type OrderMappingAndInventoryBatchResult = {
  productSkus: Array<{ sku: string }>
  variantSkus: Array<{ sku: string }>
  sources: Array<{
    mappingCodeId: string
    marketplaceId: string
    marketplaceProductId: string
    marketplaceOptionId: string
    productNameSnapshot: string | null
    optionNameSnapshot: string | null
  }>
  components: Array<{
    mappingCodeId: string
    sku: string
    quantity: number
    productName: string | null
    optionName: string | null
    availableStock: number | null
  }>
  pageInventoryBySku: Map<
    string,
    {
      sku: string
      productName: string | null
      optionName: string | null
      availableStock: number | null
    }
  >
}

async function getOrderMappingAndInventoryBatch(
  userId: string,
  candidates: {
    pageSkus?: string[]
    skus: string[]
    marketplaceProductIds: string[]
    includeMappingDetails: boolean
    includeStock: boolean
  },
): Promise<OrderMappingAndInventoryBatchResult> {
  const pageSkus = Array.from(new Set((candidates.pageSkus ?? []).map((sku) => sku.trim()).filter(Boolean)))
  const skus = candidates.includeMappingDetails
    ? Array.from(new Set(candidates.skus.map((sku) => sku.trim()).filter(Boolean)))
    : []
  const marketplaceProductIds = candidates.includeMappingDetails
    ? Array.from(new Set(candidates.marketplaceProductIds.map((id) => id.trim()).filter(Boolean)))
    : []

  if (pageSkus.length === 0 && skus.length === 0 && marketplaceProductIds.length === 0) {
    return {
      productSkus: [],
      variantSkus: [],
      sources: [],
      components: [],
      pageInventoryBySku: new Map(),
    }
  }

  const pageSkuParams = pageSkus.length > 0 ? sql.join(pageSkus.map((sku) => sql`${sku}`), sql`, `) : null
  const candSkuParams = skus.length > 0 ? sql.join(skus.map((sku) => sql`${sku}`), sql`, `) : null
  const mpIdParams =
    marketplaceProductIds.length > 0
      ? sql.join(marketplaceProductIds.map((id) => sql`${id}`), sql`, `)
      : null

  type BatchDbRow = {
    productSkus: string[] | null
    variantSkus: string[] | null
    sources: Array<{
      mappingCodeId: string
      marketplaceId: string
      marketplaceProductId: string
      marketplaceOptionId: string
      productNameSnapshot: string | null
      optionNameSnapshot: string | null
    }> | null
    components: Array<{
      mappingCodeId: string
      sku: string
      quantity: number
    }> | null
    inventoryRows: Array<{
      sku: string
      productName: string | null
      optionName: string | null
      availableStock: number | null
    }> | null
  }

  const raw = await db.execute<BatchDbRow>(sql`
    WITH matched_sources AS (
      SELECT
        ${mappingSources.mappingCodeId} AS "mappingCodeId",
        ${mappingSources.marketplaceId} AS "marketplaceId",
        ${mappingSources.marketplaceProductId} AS "marketplaceProductId",
        ${mappingSources.marketplaceOptionId} AS "marketplaceOptionId",
        ${mappingSources.productNameSnapshot} AS "productNameSnapshot",
        ${mappingSources.optionNameSnapshot} AS "optionNameSnapshot"
      FROM ${mappingSources}
      INNER JOIN ${mappingCodes} ON ${mappingCodes.id} = ${mappingSources.mappingCodeId}
      WHERE ${mpIdParams
        ? sql`${mappingSources.userId} = ${userId}::uuid AND ${mappingCodes.isActive} = true AND ${mappingSources.marketplaceProductId} IN (${mpIdParams})`
        : sql`false`}
    ),
    matched_components AS (
      SELECT
        ${mappingComponents.mappingCodeId} AS "mappingCodeId",
        ${mappingComponents.sku} AS sku,
        ${mappingComponents.quantity} AS quantity
      FROM ${mappingComponents}
      WHERE ${mappingComponents.userId} = ${userId}::uuid
        AND ${mappingComponents.mappingCodeId} IN (SELECT DISTINCT "mappingCodeId" FROM matched_sources)
    ),
    all_inv_skus AS (
      SELECT DISTINCT sku FROM (
        SELECT sku FROM matched_components
        ${pageSkuParams ? sql`UNION ALL SELECT unnest(ARRAY[${pageSkuParams}]::text[]) AS sku` : sql``}
      ) s
      WHERE sku IS NOT NULL
    ),
    inv_agg AS (
      SELECT
        ${inventory.sku} AS sku,
        MAX(${inventory.productName}) AS "productName",
        MAX(${inventory.optionName}) AS "optionName",
        COALESCE(SUM(${inventory.availableStock}), 0)::int AS "availableStock"
      FROM ${inventory}
      WHERE ${inventory.userId} = ${userId}::uuid
        AND ${inventory.sku} IN (SELECT sku FROM all_inv_skus)
      GROUP BY ${inventory.sku}
    )
    SELECT
      COALESCE(
        (
          SELECT json_agg(${products.internalSku})
          FROM ${products}
          WHERE ${candSkuParams
            ? sql`${products.userId} = ${userId}::uuid AND ${products.internalSku} IN (${candSkuParams})`
            : sql`false`}
        ),
        '[]'::json
      ) AS "productSkus",
      COALESCE(
        (
          SELECT json_agg(${productVariants.sku})
          FROM ${productVariants}
          INNER JOIN ${products} ON ${productVariants.productId} = ${products.id}
          WHERE ${candSkuParams
            ? sql`${products.userId} = ${userId}::uuid AND ${productVariants.sku} IN (${candSkuParams})`
            : sql`false`}
        ),
        '[]'::json
      ) AS "variantSkus",
      COALESCE((SELECT json_agg(ms) FROM matched_sources ms), '[]'::json) AS sources,
      COALESCE((SELECT json_agg(mc) FROM matched_components mc), '[]'::json) AS components,
      COALESCE((SELECT json_agg(ia) FROM inv_agg ia), '[]'::json) AS "inventoryRows"
  `)

  const row = extractExecuteRows<BatchDbRow>(raw)[0]
  const inventoryRows = row?.inventoryRows ?? []
  const inventoryBySku = new Map(inventoryRows.map((inv) => [inv.sku, inv]))
  const pageInventoryBySku = new Map(
    inventoryRows.map((inv) => [
      inv.sku,
      {
        sku: inv.sku,
        productName: inv.productName ?? null,
        optionName: inv.optionName ?? null,
        availableStock: candidates.includeStock ? (inv.availableStock ?? null) : null,
      },
    ]),
  )

  const components = (row?.components ?? []).map((component) => {
    const inv = inventoryBySku.get(component.sku)
    return {
      ...component,
      productName: inv?.productName ?? null,
      optionName: inv?.optionName ?? null,
      availableStock: inv?.availableStock ?? null,
    }
  })

  return {
    productSkus: (row?.productSkus ?? []).map((sku) => ({ sku })),
    variantSkus: (row?.variantSkus ?? []).map((sku) => ({ sku })),
    sources: row?.sources ?? [],
    components,
    pageInventoryBySku,
  }
}

/**
 * mappingStatus/displayName 계산용 매핑 조회.
 *
 * 매핑은 신규탭에서 바로 수정되는 작업 데이터라 서버 캐시를 타면 방금 고친 매핑이
 * 주문 목록에 남아 보일 수 있다. 주문 화면은 항상 최신 mapping_sources/components 를 읽는다.
 */
async function getMappingLookups(
  userId: string,
  candidates: {
    skus: string[]
    marketplaceProductIds: string[]
  },
) {
  const { productSkus, variantSkus, sources, components } = await getOrderMappingAndInventoryBatch(
    userId,
    {
      skus: candidates.skus,
      marketplaceProductIds: candidates.marketplaceProductIds,
      includeMappingDetails: true,
      includeStock: true,
    },
  )
  return { productSkus, variantSkus, sources, components }
}

/**
 * perf: getOrderStats 는 5개 병렬 COUNT 쿼리. 탭 전환 사이엔 값이 거의 안 변함.
 * 30초 캐시 + 주문 변경 시 `revalidateTag('orders')` 로 무효화.
 */
const getOrderStatsCached = unstable_cache(
  async (userId: string): Promise<OrderStats> => getOrderStatsImpl(userId),
  ['order-stats'],
  { revalidate: 30, tags: ['orders'] },
)

/** 주문이 특정 단계에 속하는지 판정 */
export function matchStage(
  order: {
    status: string
    mappingStatus: MappingStatus
    trackingNumber: string | null
  },
  stage: OrderStage,
): boolean {
  const s = order.status
  const isActive = s !== 'cancelled' && s !== 'delivered'
  switch (stage) {
    case 'prep':
      // 출고 준비 = 매핑 필요 ∪ 확정 대기
      return (
        (isActive && order.mappingStatus !== 'mapped') ||
        (s === 'new' && order.mappingStatus === 'mapped')
      )
    case 'mapping':
      return isActive && order.mappingStatus !== 'mapped'
    case 'confirm':
      return s === 'new' && order.mappingStatus === 'mapped'
    case 'invoice':
      return s === 'confirmed' && !order.trackingNumber
    case 'shipping':
      return (s === 'preparing' || s === 'confirmed') && !!order.trackingNumber
    case 'done':
      return s === 'shipped' || s === 'delivering' || s === 'delivered'
    default:
      return true
  }
}

const DEFAULT_PAGE_SIZE = 50
const INACTIVE_CLAIM_STATUSES = ['rejected', 'withdrawn'] as const
const CLAIM_LIKE_MARKETPLACE_STATUS_PATTERN = '^(\uCDE8\uC18C|\uBC18\uD488|\uAD50\uD658)'
const INACTIVE_MARKETPLACE_CLAIM_STATUS_PATTERN = '(\uAC70\uC808|\uAC70\uBD80|\uBC18\uB824|\uCCA0\uD68C)'
function expandSkuSearchTerms(skus: string[]): string[] {
  const terms = new Set<string>()
  for (const rawSku of skus) {
    const sku = rawSku.trim()
    if (!sku) continue
    terms.add(sku)
    const baseSku = sku.replace(/-\d+$/, '')
    if (baseSku && baseSku !== sku) terms.add(baseSku)
  }
  return [...terms]
}

function parseSearchTerms(search: string): string[] {
  return Array.from(new Set(
    search
      .split(/[\n\r,;，、\t]+/)
      .map((term) => term.trim())
      .filter(Boolean),
  )).slice(0, 50)
}

async function getConfirmedProductSearchSkus(userId: string, search: string): Promise<string[]> {
  const terms = parseSearchTerms(search)
  if (terms.length === 0) return []
  const productNameConditions = terms.map((term) => ilike(products.name, `%${term}%`))
  const inventoryNameConditions = terms.map((term) => ilike(inventory.productName, `%${term}%`))

  const [productRows, inventoryRows] = await Promise.all([
    db
      .select({ sku: products.internalSku })
      .from(products)
      .where(and(eq(products.userId, userId), or(...productNameConditions)!))
      .limit(500),
    db
      .select({ sku: inventory.sku })
      .from(inventory)
      .where(and(eq(inventory.userId, userId), or(...inventoryNameConditions)!))
      .groupBy(inventory.sku)
      .limit(500),
  ])

  return expandSkuSearchTerms([
    ...productRows.map((row) => row.sku),
    ...inventoryRows.map((row) => row.sku),
  ])
}

function getOrderMarketplaceDisplayName(order: typeof orders.$inferSelect): string | null {
  const channelDisplayName = getOrderChannelDisplayName(order)
  if (channelDisplayName) return channelDisplayName

  const rawData = order.rawData
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return null

  const sourceMarketplaceName = getOrderMarketplaceSourceNames(rawData)
    .find((name) => name !== '사방넷' && name.toLowerCase() !== 'sabangnet')
  if (sourceMarketplaceName) return resolveMarketplaceDisplayName(order.marketplaceId, sourceMarketplaceName)

  const data = rawData as {
    mallName?: unknown
    empSiteName?: unknown
    SiteName?: unknown
    siteName?: unknown
    sabangnetRaw?: unknown
    sabangnetSync?: unknown
    empSiteCode?: unknown
    SiteCode?: unknown
    empSiteId?: unknown
    SiteId?: unknown
  }
  const sabangnetRaw = data.sabangnetRaw && typeof data.sabangnetRaw === 'object' && !Array.isArray(data.sabangnetRaw)
    ? data.sabangnetRaw as { 쇼핑몰명?: unknown }
    : null
  const sabangnetSync = data.sabangnetSync && typeof data.sabangnetSync === 'object' && !Array.isArray(data.sabangnetSync)
    ? data.sabangnetSync as { mallName?: unknown }
    : null
  const candidates = [
    sabangnetRaw?.쇼핑몰명,
    sabangnetSync?.mallName,
    data.mallName,
    data.empSiteName,
    data.SiteName,
    data.siteName,
  ]
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue
    const trimmed = candidate.trim()
    if (trimmed === '사방넷' || trimmed.toLowerCase() === 'sabangnet') continue
    if (trimmed.length > 0) return resolveMarketplaceDisplayName(order.marketplaceId, trimmed)
  }

  const siteCode = typeof data.empSiteCode === 'string' ? data.empSiteCode : data.SiteCode
  const siteId = typeof data.empSiteId === 'string' ? data.empSiteId : data.SiteId
  const fallback = [siteCode, siteId]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim())
    .join(' / ')
  return fallback.length > 0 ? fallback : resolveMarketplaceDisplayName(order.marketplaceId)
}

function isAblyOrderRawData(rawData: Record<string, unknown>): boolean {
  const candidates = [rawData.mallName, rawData.empSiteName, rawData.SiteName, rawData.siteName, rawData.empSiteCode, rawData.SiteCode]
  return candidates.some((candidate) => {
    if (typeof candidate !== 'string') return false
    const value = candidate.toLowerCase()
    return value.includes('ably') || value.includes('\uC5D0\uC774\uBE14\uB9AC')
  })
}

function normalizeAblyDisplayOrderId(orderId: string, rawData: Record<string, unknown>): string {
  if (!isAblyOrderRawData(rawData)) return orderId

  const numericGroups = orderId.match(/\d+/g) ?? []
  if (numericGroups[0] && numericGroups[0].length >= 10) return numericGroups[0]

  const digitsOnly = orderId.replace(/\D/g, '')
  if (digitsOnly.length > 13) return digitsOnly.slice(0, 13)
  return orderId
}

function getOrderMarketplaceOrderDisplayId(order: typeof orders.$inferSelect): string {
  const rawData = order.rawData
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return order.marketplaceOrderId
  const original = (rawData as { originalMarketplaceOrderId?: unknown }).originalMarketplaceOrderId
  const candidate = typeof original === 'string' && original.trim().length > 0
    ? original.trim()
    : order.marketplaceOrderId
  return normalizeAblyDisplayOrderId(candidate, rawData as Record<string, unknown>)
}

function isSabangnetOrderRawData(order: typeof orders.$inferSelect): boolean {
  const marketplaceId = order.marketplaceId.toLowerCase()
  if (marketplaceId === 'sabangnet' || marketplaceId.startsWith('sabangnet-')) return true

  const rawData = order.rawData
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return false

  const raw = rawData as Record<string, unknown>
  const source = typeof raw.source === 'string' ? raw.source.toLowerCase() : ''
  const collectionSource = typeof raw.collectionSource === 'string' ? raw.collectionSource.toLowerCase() : ''
  const mallName = typeof raw.mallName === 'string' ? raw.mallName : ''
  const sourceFileName = typeof raw.sourceFileName === 'string' ? raw.sourceFileName : ''
  const importTemplateId = typeof raw.importTemplateId === 'string' ? raw.importTemplateId : ''

  return (
    source === 'sabangnet'
    || source.startsWith('sabangnet-')
    || collectionSource === 'sabangnet'
    || collectionSource === 'sabangnet-excel'
    || collectionSource.startsWith('sabangnet-')
    || 'sabangnetSync' in raw
    || 'sabangnetRaw' in raw
    || mallName.includes('사방넷')
    || mallName.toLowerCase() === 'sabangnet'
    || sourceFileName.includes('사방넷')
    || sourceFileName.toLowerCase().includes('sabangnet')
    || importTemplateId.includes('사방넷')
    || importTemplateId.toLowerCase().includes('sabangnet')
  )
}

function getOrderHistoricalClaimStatuses(order: typeof orders.$inferSelect): string[] {
  const rawData = order.rawData
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return []
  const rows = (rawData as { rows?: unknown }).rows
  if (!Array.isArray(rows)) return []

  const statuses = new Set<string>()
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const raw = (row as { raw?: unknown }).raw
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const status = (raw as { 주문상태?: unknown }).주문상태
    if (typeof status !== 'string') continue
    const trimmed = status.trim()
    if (/^취소/.test(trimmed)) {
      statuses.add('취소')
    } else if (/^(반품|교환)/.test(trimmed)) {
      statuses.add(trimmed)
    }
  }
  return [...statuses].sort((a, b) => a.localeCompare(b, 'ko'))
}

function parseKstDateBoundary(value: string, boundary: 'start' | 'end'): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(value)
  const time = boundary === 'start' ? '00:00:00.000' : '23:59:59.999'
  return new Date(`${value}T${time}+09:00`)
}

function getDateFilterCondition(
  filters: OrderFilters,
  value: string,
  boundary: 'start' | 'end',
): SQL {
  const date = parseKstDateBoundary(value, boundary)

  const dateColumn = filters.dateField === 'collectedAt' ? orders.collectedAt : orders.orderedAt
  return boundary === 'start'
    ? gte(dateColumn, date)
    : lte(dateColumn, date)
}

function getShippedAtDateRangeCondition(filters: OrderFilters): SQL | null {
  const rangeConditions: SQL[] = [eq(shipments.orderId, orders.id), isNotNull(shipments.shippedAt)]

  if (filters.dateFrom) {
    const from = parseKstDateBoundary(filters.dateFrom, 'start')
    rangeConditions.push(gte(shipments.shippedAt, from))
  }

  if (filters.dateTo) {
    const to = parseKstDateBoundary(filters.dateTo, 'end')
    rangeConditions.push(lte(shipments.shippedAt, to))
  }

  if (!filters.dateFrom && !filters.dateTo) return null

  return exists(
    db
      .select({ x: sql`1` })
      .from(shipments)
      .where(and(...rangeConditions)),
  )
}

/**
 * Build WHERE clause conditions from filters.
 * Exported for testability.
 */
export function buildOrderWhereClause(filters: OrderFilters): SQL[] {
  const conditions: SQL[] = []
  const sabangnetKoreanPattern = '%\uC0AC\uBC29\uB137%'
  const isSabangnetOrderSource = sql`(
    LOWER(COALESCE(${orders.rawData}->>'source', '')) = 'sabangnet'
    OR LOWER(COALESCE(${orders.rawData}->>'source', '')) LIKE 'sabangnet-%'
    OR LOWER(COALESCE(${orders.rawData}->>'collectionSource', '')) IN ('sabangnet', 'sabangnet-excel')
    OR LOWER(COALESCE(${orders.rawData}->>'collectionSource', '')) LIKE 'sabangnet-%'
    OR LOWER(${orders.marketplaceId}) = 'sabangnet'
    OR LOWER(${orders.marketplaceId}) LIKE 'sabangnet-%'
    OR ${orders.rawData} ? 'sabangnetSync'
    OR ${orders.rawData} ? 'sabangnetRaw'
    OR COALESCE(${orders.rawData}->>'mallName', '') LIKE ${sabangnetKoreanPattern}
    OR COALESCE(${orders.rawData}->>'sourceFileName', '') LIKE ${sabangnetKoreanPattern}
    OR COALESCE(${orders.rawData}->>'importTemplateId', '') LIKE ${sabangnetKoreanPattern}
    OR LOWER(COALESCE(${orders.rawData}->>'mallName', '')) IN ('sabangnet', '사방넷')
    OR LOWER(COALESCE(${orders.rawData}->>'sourceFileName', '')) LIKE '%sabangnet%'
    OR COALESCE(${orders.rawData}->>'sourceFileName', '') LIKE '%사방넷%'
    OR LOWER(COALESCE(${orders.rawData}->>'importTemplateId', '')) LIKE '%sabangnet%'
    OR COALESCE(${orders.rawData}->>'importTemplateId', '') LIKE '%사방넷%'
  )`

  const isSaasOrderSource = sql`(
    ${orders.connectionId} IS NOT NULL
    OR LOWER(COALESCE(${orders.rawData}->>'collectionSource', '')) IN ('saas', 'order-excel', 'saas-excel')
    OR LOWER(COALESCE(${orders.rawData}->>'source', '')) IN ('saas', 'order-excel', 'saas-excel')
    OR LOWER(COALESCE(${orders.rawData}->>'source', '')) LIKE 'saas-%'
  )`
  // Review and order-confirmation imports still need to move through the workflow after mapping.
  // Keep only legacy Sabangnet imports in the mapping archive.
  const isMappingArchiveOrder = and(
    isSabangnetOrderSource,
    sql`LOWER(COALESCE(${orders.rawData}->>'source', '')) NOT IN ('sabangnet-review', 'sabangnet-order-confirmation')`,
    isNotNull(orders.mappedAt),
  )!
  const hasSabangnetSibling = sql`EXISTS (
    SELECT 1
    FROM orders sabang_sibling
    WHERE sabang_sibling.user_id = ${orders.userId}
      AND UPPER(sabang_sibling.marketplace_order_id) = UPPER(${orders.marketplaceOrderId})
      AND sabang_sibling.id <> ${orders.id}
      AND (
        LOWER(COALESCE(sabang_sibling.raw_data->>'source', '')) = 'sabangnet'
        OR LOWER(COALESCE(sabang_sibling.raw_data->>'source', '')) LIKE 'sabangnet-%'
        OR LOWER(COALESCE(sabang_sibling.raw_data->>'collectionSource', '')) IN ('sabangnet', 'sabangnet-excel')
        OR LOWER(COALESCE(sabang_sibling.raw_data->>'collectionSource', '')) LIKE 'sabangnet-%'
        OR LOWER(sabang_sibling.marketplace_id) = 'sabangnet'
        OR LOWER(sabang_sibling.marketplace_id) LIKE 'sabangnet-%'
        OR sabang_sibling.raw_data ? 'sabangnetSync'
        OR sabang_sibling.raw_data ? 'sabangnetRaw'
        OR COALESCE(sabang_sibling.raw_data->>'mallName', '') LIKE ${sabangnetKoreanPattern}
        OR COALESCE(sabang_sibling.raw_data->>'sourceFileName', '') LIKE ${sabangnetKoreanPattern}
        OR COALESCE(sabang_sibling.raw_data->>'importTemplateId', '') LIKE ${sabangnetKoreanPattern}
        OR LOWER(COALESCE(sabang_sibling.raw_data->>'mallName', '')) IN ('sabangnet', '사방넷')
        OR LOWER(COALESCE(sabang_sibling.raw_data->>'sourceFileName', '')) LIKE '%sabangnet%'
        OR COALESCE(sabang_sibling.raw_data->>'sourceFileName', '') LIKE '%사방넷%'
        OR LOWER(COALESCE(sabang_sibling.raw_data->>'importTemplateId', '')) LIKE '%sabangnet%'
        OR COALESCE(sabang_sibling.raw_data->>'importTemplateId', '') LIKE '%사방넷%'
      )
  )`
  const marketplaceCondition = (marketplaceId: string): SQL<unknown> => {
    const isRocketDelivery = sql`COALESCE(${orders.rawData}::text, '') LIKE '%로켓배송%'`
    if (marketplaceId === COUPANG_ROCKET_FILTER_ID) {
      return and(eq(orders.marketplaceId, COUPANG_MARKETPLACE_ID), isRocketDelivery)!
    }
    if (marketplaceId === COUPANG_STANDARD_FILTER_ID) {
      return and(eq(orders.marketplaceId, COUPANG_MARKETPLACE_ID), sql`NOT (${isRocketDelivery})`)!
    }

    const sabangnetMallNames = SABANGNET_MALL_NAMES_BY_MARKETPLACE[marketplaceId] ?? []
    const sabangnetCanonicalCondition = and(
      isSabangnetOrderSource,
      eq(sql<string>`${orders.rawData}->'sabangnetSync'->>'canonicalMarketplaceId'`, marketplaceId),
    )
    if (sabangnetMallNames.length === 0) {
      return or(eq(orders.marketplaceId, marketplaceId), sabangnetCanonicalCondition)!
    }

    return or(
      eq(orders.marketplaceId, marketplaceId),
      and(
        isSabangnetOrderSource,
        or(
          inArray(sql<string>`${orders.rawData}->>'mallName'`, sabangnetMallNames),
          sabangnetCanonicalCondition,
        )!,
      ),
    )!
  }

  if (filters.userId) {
    conditions.push(eq(orders.userId, filters.userId))
  }

  if (filters.archive === 'mapping') {
    conditions.push(isMappingArchiveOrder)
  } else if (filters.archive !== 'all') {
    conditions.push(sql`NOT ${isMappingArchiveOrder}`)
  }

  if (filters.status) {
    conditions.push(eq(orders.status, filters.status))
  } else if (filters.statuses?.length) {
    conditions.push(inArray(orders.status, filters.statuses))
  }

  if (filters.marketplaces?.length) {
    conditions.push(or(...filters.marketplaces.map(marketplaceCondition))!)
  } else if (filters.marketplace) {
    conditions.push(marketplaceCondition(filters.marketplace))
  }

  if (filters.carrierId) {
    conditions.push(
      exists(
        db
          .select({ x: sql`1` })
          .from(shipments)
          .where(and(
            eq(shipments.orderId, orders.id),
            eq(shipments.carrierId, filters.carrierId),
          )),
      ),
    )
  }

  if (filters.mapping === 'mapped') {
    conditions.push(isNotNull(orders.mappedAt))
  } else if (filters.mapping === 'unmapped') {
    conditions.push(isNull(orders.mappedAt))
  }

  if (filters.orderSource === 'sabangnet') {
    conditions.push(isSabangnetOrderSource)
  } else if (filters.orderSource === 'saas') {
    conditions.push(and(isSaasOrderSource, sql`NOT ${isSabangnetOrderSource}`, sql`NOT ${hasSabangnetSibling}`)!)
  }

  if (filters.dateField === 'shippedAt') {
    const shippedAtCondition = getShippedAtDateRangeCondition(filters)
    if (shippedAtCondition) conditions.push(shippedAtCondition)
  } else {
    if (filters.dateFrom) {
      conditions.push(getDateFilterCondition(filters, filters.dateFrom, 'start'))
    }

    if (filters.dateTo) {
      conditions.push(getDateFilterCondition(filters, filters.dateTo, 'end'))
    }
  }

  if (filters.search) {
    const searchTerms = parseSearchTerms(filters.search)
    const searchField = filters.searchField ?? 'all'
    const itemExists = (condition: SQL<unknown>) => exists(
      db
        .select({ x: sql`1` })
        .from(orderItems)
        .where(and(eq(orderItems.orderId, orders.id), condition)),
    )
    const confirmedProductExists = filters.confirmedProductSearchSkus?.length
      ? itemExists(inArray(orderItems.sku, filters.confirmedProductSearchSkus))
      : sql`false`

    const buildSearchCondition = (term: string): SQL<unknown> | undefined => {
      const searchPattern = `%${term}%`
      const internalNoPattern = `%${term.replace(/^#/, '')}%`
      const trackingExists = exists(
        db
          .select({ x: sql`1` })
          .from(shipments)
          .where(
            and(
              eq(shipments.orderId, orders.id),
              ilike(shipments.trackingNumber, searchPattern),
            ),
          ),
      )

      switch (searchField) {
        case 'buyerName':
          return ilike(orders.buyerName, searchPattern)
        case 'recipientName':
          return ilike(orders.recipientName, searchPattern)
        case 'marketplaceOrderId':
          return ilike(orders.marketplaceOrderId, searchPattern)
        case 'internalNo':
          return ilike(orders.internalNo, internalNoPattern)
        case 'sku':
          return itemExists(ilike(orderItems.sku, searchPattern))
        case 'marketplaceProductCode':
          return itemExists(ilike(orderItems.marketplaceItemId, searchPattern))
        case 'collectedProductName':
          return itemExists(ilike(orderItems.productName, searchPattern))
        case 'confirmedProductName':
          return confirmedProductExists
        case 'recipientPhone':
          return ilike(orders.recipientPhone, searchPattern)
        case 'recipientPhone2':
          return ilike(orders.recipientPhone2, searchPattern)
        case 'buyerPhone':
          return ilike(orders.buyerPhone, searchPattern)
        case 'buyerPhone2':
          return ilike(orders.buyerPhone2, searchPattern)
        case 'trackingNumber':
          return trackingExists
        case 'logisticsMessage':
          return ilike(orders.logisticsMessage, searchPattern)
        case 'all':
        default:
          return or(
            ilike(orders.marketplaceOrderId, searchPattern),
            ilike(orders.internalNo, internalNoPattern),
            ilike(orders.buyerName, searchPattern),
            ilike(orders.buyerPhone, searchPattern),
            ilike(orders.buyerPhone2, searchPattern),
            ilike(orders.recipientName, searchPattern),
            ilike(orders.recipientPhone, searchPattern),
            ilike(orders.recipientPhone2, searchPattern),
            ilike(orders.logisticsMessage, searchPattern),
            itemExists(ilike(orderItems.marketplaceItemId, searchPattern)),
            itemExists(ilike(orderItems.sku, searchPattern)),
            itemExists(ilike(orderItems.productName, searchPattern)),
            confirmedProductExists,
            trackingExists,
          )
      }
    }

    const searchConditions = searchTerms
      .map(buildSearchCondition)
      .filter((condition): condition is SQL<unknown> => Boolean(condition))
    if (searchConditions.length > 0) conditions.push(or(...searchConditions)!)
  }

  if (filters.isHeld) {
    conditions.push(eq(orders.isHeld, true))
  } else if (filters.excludeHeld) {
    conditions.push(eq(orders.isHeld, false))
  }

  if (filters.scan) {
    const scanExists = exists(
      db
        .select({ x: sql`1` })
        .from(scanLogs)
        .where(and(eq(scanLogs.orderId, orders.id), isNotNull(scanLogs.orderId))),
    )

    if (filters.scan === 'scanned') {
      conditions.push(scanExists)
    } else if (filters.scan === 'unscanned') {
      conditions.push(sql`NOT EXISTS (
        SELECT 1
        FROM ${scanLogs}
        WHERE ${scanLogs.orderId} = ${orders.id}
      )`)
    }
  }

  if (filters.scanResult) {
    conditions.push(
      exists(
        db
          .select({ x: sql`1` })
          .from(scanLogs)
          .where(and(eq(scanLogs.orderId, orders.id), eq(scanLogs.status, filters.scanResult))),
      ),
    )
  }

  if (filters.claimType) {
    conditions.push(
      exists(
        db
          .select({ x: sql`1` })
          .from(claims)
          .where(and(
            eq(claims.orderId, orders.id),
            eq(claims.claimType, filters.claimType),
            notInArray(claims.claimStatus, [...INACTIVE_CLAIM_STATUSES]),
          )),
      ),
    )
  }

  // Phase 8 — 취소 탭 통합 필터: status='cancelled' OR claimType='cancel'
  if (filters.cancelTab) {
    conditions.push(
      or(
        eq(orders.status, 'cancelled'),
        exists(
          db
            .select({ x: sql`1` })
            .from(claims)
            .where(
              and(
                eq(claims.orderId, orders.id),
                eq(claims.claimType, 'cancel'),
                notInArray(claims.claimStatus, [...INACTIVE_CLAIM_STATUSES]),
              ),
            ),
        ),
      )!,
    )
  }

  if (filters.excludeClaimLikeOrders) {
    conditions.push(
      sql`NOT EXISTS (
        SELECT 1
        FROM ${claims}
        WHERE ${claims.orderId} = ${orders.id}
          AND ${claims.claimStatus} NOT IN ('rejected', 'withdrawn')
      )`,
    )
    conditions.push(
      sql`NOT (
        NOT EXISTS (
          SELECT 1
          FROM ${claims}
          WHERE ${claims.orderId} = ${orders.id}
            AND ${claims.claimStatus} IN ('rejected', 'withdrawn')
        )
        AND (
          (
            COALESCE(${orders.marketplaceStatus}, '') ~ ${CLAIM_LIKE_MARKETPLACE_STATUS_PATTERN}
            AND COALESCE(${orders.marketplaceStatus}, '') !~ ${INACTIVE_MARKETPLACE_CLAIM_STATUS_PATTERN}
          )
          OR (
            COALESCE(${orders.rawData}->>'주문상태', '') ~ ${CLAIM_LIKE_MARKETPLACE_STATUS_PATTERN}
            AND COALESCE(${orders.rawData}->>'주문상태', '') !~ ${INACTIVE_MARKETPLACE_CLAIM_STATUS_PATTERN}
          )
          OR EXISTS (
            SELECT 1
            FROM jsonb_array_elements(
              CASE
                WHEN jsonb_typeof(${orders.rawData}->'rows') = 'array'
                THEN ${orders.rawData}->'rows'
                ELSE '[]'::jsonb
              END
            ) AS raw_row(value)
            WHERE COALESCE(raw_row.value #>> '{raw,주문상태}', '') ~ ${CLAIM_LIKE_MARKETPLACE_STATUS_PATTERN}
              AND COALESCE(raw_row.value #>> '{raw,주문상태}', '') !~ ${INACTIVE_MARKETPLACE_CLAIM_STATUS_PATTERN}
          )
        )
      )`,
    )
  }

  if (filters.hasGift) {
    conditions.push(
      exists(
        db
          .select({ x: sql`1` })
          .from(orderItems)
          .where(
            and(
              eq(orderItems.orderId, orders.id),
              eq(orderItems.fulfillmentCode, 'gift'),
            ),
          ),
      ),
    )
  }

  return conditions
}

/** Sort column mapping */
function getSortColumn(sort?: string) {
  switch (sort) {
    case 'ordered_at':
      return orders.orderedAt
    case 'created_at':
      return orders.createdAt
    case 'total_amount':
      return orders.totalAmount
    case 'status':
      return orders.status
    case 'marketplace':
      return orders.marketplaceId
    case 'buyer_name':
      return orders.buyerName
    default:
      return orders.orderedAt
  }
}

function getOrderByExpressions(sort?: string, order?: 'asc' | 'desc') {
  const direction = order === 'asc' ? asc : desc

  if (!sort || sort === 'ordered_at') {
    return [
      direction(orders.orderedAt),
      asc(orders.marketplaceId),
      direction(orders.marketplaceOrderId),
      desc(orders.createdAt),
      desc(orders.id),
    ]
  }

  const sortColumn = getSortColumn(sort)
  return [
    direction(sortColumn),
    asc(orders.marketplaceId),
    desc(orders.marketplaceOrderId),
    desc(orders.orderedAt),
    desc(orders.createdAt),
    desc(orders.id),
  ]
}

/**
 * Get orders with filtering and pagination.
 * Returns orders with their items for the dashboard table.
 */
export async function getOrders(
  filters: OrderFilters = {},
  connectionNames?: Promise<Array<{ id: string; systemMarketplaceName: string | null }>>,
) {
  const page = filters.page ?? 1
  const pageSize = filters.pageSize ?? DEFAULT_PAGE_SIZE
  const offset = (page - 1) * pageSize

  const shouldResolveConfirmedProductSearch =
    filters.searchField == null ||
    filters.searchField === 'all' ||
    filters.searchField === 'confirmedProductName'
  const confirmedProductSearchSkus = filters.userId && filters.search && shouldResolveConfirmedProductSearch
    ? await getConfirmedProductSearchSkus(filters.userId, filters.search)
    : undefined

  const conditions = buildOrderWhereClause({
    ...filters,
    confirmedProductSearchSkus,
  })
  const whereClause = conditions.length > 0 ? and(...conditions) : undefined

  const orderByExpressions = getOrderByExpressions(filters.sort, filters.order)
  const needsComputedPagination = !!filters.stage
  const queryLimit = needsComputedPagination ? 10000 : pageSize
  const queryOffset = needsComputedPagination ? 0 : offset
  const includeMappingDetails = filters.includeMappingDetails ?? false
  const includeStock = filters.includeStock ?? false

  // perf: orderRows / count / mapping-lookups 는 서로 의존성이 없으므로
  // 한 wave 에서 병렬 실행한다 (이전엔 4 wave 직렬 → 2 wave 로 압축).
  const userId = filters.userId
  const canUseCachedStatsTotal = !!userId
    && !filters.marketplace
    && !filters.marketplaces?.length
    && !filters.carrierId
    && !filters.search
    && !filters.dateFrom
    && !filters.dateTo
    && !filters.mapping
    && !filters.archive
    && !filters.orderSource
    && !filters.stage
    && !filters.isHeld
    && !filters.excludeHeld
    && !filters.excludeClaimLikeOrders
    && !filters.scan
    && !filters.scanResult
    && !filters.cancelTab
    && !filters.claimType
    && !filters.statuses?.length
    && !filters.hasGift

  const ordersAndCountPromise: Promise<{
    orderRows: (typeof orders.$inferSelect)[]
    total: number
  }> = (async () => {
    if (canUseCachedStatsTotal && userId) {
      const [rows, total] = await Promise.all([
        db
          .select()
          .from(orders)
          .where(whereClause)
          .orderBy(...orderByExpressions)
          .limit(queryLimit)
          .offset(queryOffset),
        getOrderStats(userId).then((stats) => {
          if (filters.status) return stats[filters.status] ?? 0
          return stats.total ?? 0
        }),
      ])
      return { orderRows: rows, total }
    }

    const rowsWithCount = await db
      .select({
        ...getTableColumns(orders),
        __totalCount: sql<number>`count(*) over()::int`,
      })
      .from(orders)
      .where(whereClause)
      .orderBy(...orderByExpressions)
      .limit(queryLimit)
      .offset(queryOffset)

    const orderRows: (typeof orders.$inferSelect)[] = rowsWithCount.map((row) => {
      const { __totalCount, ...order } = row
      void __totalCount
      return order
    })

    if (rowsWithCount.length > 0) {
      return { orderRows, total: Number(rowsWithCount[0]?.__totalCount ?? 0) }
    }

    if (queryOffset === 0) {
      return { orderRows, total: 0 }
    }

    const countRows = await db.select({ value: count() }).from(orders).where(whereClause)
    return { orderRows, total: countRows[0]?.value ?? 0 }
  })()

  const { orderRows, total: orderTotal } = await ordersAndCountPromise
  const connectionIds = Array.from(new Set(
    orderRows.map((order) => order.connectionId).filter((id): id is string => Boolean(id)),
  ))
  const connectionNameRows = connectionNames
    ? await connectionNames
    : connectionIds.length > 0
    ? await db
        .select({
          id: marketplaceConnections.id,
          systemMarketplaceName: sql<string | null>`NULLIF(${marketplaceConnections.metadata}->>'systemMarketplaceName', '')`,
        })
        .from(marketplaceConnections)
        .where(inArray(marketplaceConnections.id, connectionIds))
    : []
  const systemMarketplaceNameByConnection = new Map(
    connectionNameRows.map((connection) => [connection.id, connection.systemMarketplaceName]),
  )

  type OrderItemBatchRow = {
    id: string
    orderId: string
    marketplaceItemId: string | null
    productName: string
    optionText: string | null
    quantity: number
    unitPrice: string
    sku: string | null
    skuMultiplier: number
    fulfillmentCode: string | null
    lockedSku: string | null
    lockedProductName: string | null
    lockedOptionName: string | null
    lockedQuantity: number | null
    lockedMappingCodeId: string | null
    lockedMappingCode: string | null
    lockedAt: Date | string | null
    productInternalName: string | null
    shippingCost: string | null
    orderMarketplaceId: string
  }
  type ClaimBatchRow = {
    id: string
    orderId: string
    claimType: string
    claimStatus: string
    reason: string | null
    requestedAt: Date | string
    originalReason: unknown
    reasonRegisteredAt: unknown
    reasonHistory: unknown
  }
  type ShipmentBatchRow = {
    orderId: string
    uploadStatus: string | null
    trackingNumber: string | null
    carrierName: string | null
  }
  type GroupBatchRow = {
    orderId: string
    groupId: string
    groupKey: string
  }
  type ScanBatchRow = {
    orderId: string
    status: string
    trackingNumber: string
    scannedAt: Date | string
  }
  type OrderDetailBatchDbRow = {
    items: OrderItemBatchRow[] | null
    claims: ClaimBatchRow[] | null
    shipments: ShipmentBatchRow[] | null
    groups: GroupBatchRow[] | null
    inquiryOrderIds: string[] | null
    scans: ScanBatchRow[] | null
  }

  // Fetch items/claims/shipments/shipmentGroups/inquiries/scan summary in 1 single DB round-trip.
  const orderIds = orderRows.map((o) => o.id)
  let itemRows: Array<Omit<OrderItemBatchRow, 'lockedAt'> & { lockedAt: Date | null }> = []
  let claimRows: ClaimBatchRow[] = []
  let shipmentRows: ShipmentBatchRow[] = []
  let groupRows: GroupBatchRow[] = []
  let inquiryOrderIds: string[] = []
  let scanRows: Array<Omit<ScanBatchRow, 'scannedAt'> & { scannedAt: Date }> = []

  if (orderIds.length > 0) {
    const orderIdParams = sql.join(orderIds.map((id) => sql`${id}::uuid`), sql`, `)
    const batchRaw = await db.execute<OrderDetailBatchDbRow>(sql`
      SELECT
        COALESCE(
          (
            SELECT json_agg(it) FROM (
              SELECT
                ${orderItems.id} AS id,
                ${orderItems.orderId} AS "orderId",
                ${orderItems.marketplaceItemId} AS "marketplaceItemId",
                ${orderItems.productName} AS "productName",
                ${orderItems.optionText} AS "optionText",
                ${orderItems.quantity} AS quantity,
                ${orderItems.unitPrice} AS "unitPrice",
                ${orderItems.sku} AS sku,
                ${orderItems.skuMultiplier} AS "skuMultiplier",
                ${orderItems.fulfillmentCode} AS "fulfillmentCode",
                ${orderItems.lockedSku} AS "lockedSku",
                ${orderItems.lockedProductName} AS "lockedProductName",
                ${orderItems.lockedOptionName} AS "lockedOptionName",
                ${orderItems.lockedQuantity} AS "lockedQuantity",
                ${orderItems.lockedMappingCodeId} AS "lockedMappingCodeId",
                ${orderItems.lockedMappingCode} AS "lockedMappingCode",
                ${orderItems.lockedAt} AS "lockedAt",
                ${products.name} AS "productInternalName",
                ${products.shippingCost} AS "shippingCost",
                ${orders.marketplaceId} AS "orderMarketplaceId"
              FROM ${orderItems}
              INNER JOIN ${orders} ON ${orders.id} = ${orderItems.orderId}
              LEFT JOIN ${products}
                ON ${products.userId} = ${orders.userId}
                AND ${products.internalSku} = ${orderItems.sku}
              WHERE ${orderItems.orderId} IN (${orderIdParams})
            ) it
          ),
          '[]'::json
        ) AS items,
        COALESCE(
          (
            SELECT json_agg(cl) FROM (
              SELECT DISTINCT ON (${claims.orderId})
                ${claims.id} AS id,
                ${claims.orderId} AS "orderId",
                ${claims.claimType} AS "claimType",
                ${claims.claimStatus} AS "claimStatus",
                ${claims.reason} AS reason,
                ${claims.requestedAt} AS "requestedAt",
                ${claims.rawData}->'originalReason' AS "originalReason",
                ${claims.rawData}->'reasonRegisteredAt' AS "reasonRegisteredAt",
                ${claims.rawData}->'reasonHistory' AS "reasonHistory"
              FROM ${claims}
              WHERE ${claims.orderId} IN (${orderIdParams})
                AND ${claims.claimStatus} NOT IN ('rejected', 'withdrawn')
              ORDER BY ${claims.orderId}, ${claims.requestedAt} DESC
            ) cl
          ),
          '[]'::json
        ) AS claims,
        COALESCE(
          (
            SELECT json_agg(sh) FROM (
              SELECT DISTINCT ON (${shipments.orderId})
                ${shipments.orderId} AS "orderId",
                ${shipments.uploadStatus} AS "uploadStatus",
                ${shipments.trackingNumber} AS "trackingNumber",
                ${shipments.carrierName} AS "carrierName"
              FROM ${shipments}
              WHERE ${shipments.orderId} IN (${orderIdParams})
              ORDER BY ${shipments.orderId}, ${shipments.createdAt} DESC
            ) sh
          ),
          '[]'::json
        ) AS shipments,
        COALESCE(
          (
            SELECT json_agg(gr) FROM (
              SELECT
                ${shipmentGroupOrders.orderId} AS "orderId",
                ${shipmentGroups.id} AS "groupId",
                ${shipmentGroups.groupKey} AS "groupKey"
              FROM ${shipmentGroupOrders}
              INNER JOIN ${shipmentGroups} ON ${shipmentGroupOrders.shipmentGroupId} = ${shipmentGroups.id}
              WHERE ${shipmentGroupOrders.orderId} IN (${orderIdParams})
            ) gr
          ),
          '[]'::json
        ) AS groups,
        COALESCE(
          (
            SELECT json_agg(DISTINCT inq.order_id)
            FROM inquiries inq
            WHERE inq.order_id IN (${orderIdParams})
          ),
          '[]'::json
        ) AS "inquiryOrderIds",
        COALESCE(
          (
            SELECT json_agg(sc) FROM (
              SELECT DISTINCT ON (${scanLogs.orderId})
                ${scanLogs.orderId} AS "orderId",
                ${scanLogs.status} AS status,
                ${scanLogs.trackingNumber} AS "trackingNumber",
                ${scanLogs.scannedAt} AS "scannedAt"
              FROM ${scanLogs}
              WHERE ${scanLogs.orderId} IN (${orderIdParams})
              ORDER BY ${scanLogs.orderId}, ${scanLogs.scannedAt} DESC
            ) sc
          ),
          '[]'::json
        ) AS scans
    `)

    const batch = extractExecuteRows<OrderDetailBatchDbRow>(batchRaw)[0]
    itemRows = (batch?.items ?? []).map((item) => ({
      ...item,
      lockedAt: item.lockedAt ? (item.lockedAt instanceof Date ? item.lockedAt : new Date(item.lockedAt)) : null,
    }))
    claimRows = batch?.claims ?? []
    shipmentRows = batch?.shipments ?? []
    groupRows = batch?.groups ?? []
    inquiryOrderIds = batch?.inquiryOrderIds ?? []
    scanRows = (batch?.scans ?? []).map((scan) => ({
      ...scan,
      scannedAt: scan.scannedAt instanceof Date ? scan.scannedAt : new Date(scan.scannedAt),
    }))
  }

  const rawDataByOrderId = new Map(orderRows.map((order) => [order.id, order.rawData]))
  const itemsWithRawData = itemRows.map((item) => ({
    ...item,
    orderRawData: rawDataByOrderId.get(item.orderId) ?? null,
  }))

  const pageSkus = Array.from(new Set(
    itemRows
      .map((item) => item.sku?.trim())
      .filter((sku): sku is string => Boolean(sku)),
  ))

  // Phase 8 — base orderItems shape. displayName is enriched below after mapping sources are checked.
  const mappingCandidates = includeMappingDetails
    ? itemsWithRawData.reduce(
        (acc, item) => {
          if (item.sku) {
            acc.skus.add(item.sku)
            acc.marketplaceProductIds.add(item.sku)
          }
          if (item.marketplaceItemId) {
            const marketplaceItemId = item.marketplaceItemId.trim()
            if (marketplaceItemId) {
              acc.marketplaceProductIds.add(marketplaceItemId)
              const sepIdx = marketplaceItemId.indexOf('-')
              if (sepIdx > 0) acc.marketplaceProductIds.add(marketplaceItemId.slice(0, sepIdx))
            }
          }
          for (const candidateId of getRawMappingCandidateIdsForItem(item.orderRawData, item.marketplaceItemId)) {
            acc.marketplaceProductIds.add(candidateId)
            acc.skus.add(candidateId)
          }
          return acc
        },
        {
          skus: new Set<string>(),
          marketplaceProductIds: new Set<string>(),
        },
      )
    : {
        skus: new Set<string>(),
        marketplaceProductIds: new Set<string>(),
      }

  const {
    productSkus,
    variantSkus,
    sources: mappingSourceRows,
    components: mappingComponentRows,
    pageInventoryBySku,
  } = userId && (includeMappingDetails || includeStock)
    ? await getOrderMappingAndInventoryBatch(userId, {
        pageSkus,
        skus: Array.from(mappingCandidates.skus),
        marketplaceProductIds: Array.from(mappingCandidates.marketplaceProductIds),
        includeMappingDetails,
        includeStock,
      })
    : {
        productSkus: [] as Array<{ sku: string }>,
        variantSkus: [] as Array<{ sku: string }>,
        sources: [] as OrderMappingAndInventoryBatchResult['sources'],
        components: [] as OrderMappingAndInventoryBatchResult['components'],
        pageInventoryBySku: new Map<string, { sku: string; productName: string | null; optionName: string | null; availableStock: number | null }>(),
      }

  const baseItems = itemsWithRawData.map((r) => ({
    id: r.id,
    orderId: r.orderId,
    marketplaceItemId: r.marketplaceItemId,
    mappingProductId: getRawMappingCandidateIdsForItem(r.orderRawData, r.marketplaceItemId)[0] ?? null,
    mappingOptionId: r.optionText?.trim().slice(0, 100) || null,
    productName: r.productName,
    optionText: r.optionText,
    quantity: r.quantity,
    unitPrice: r.unitPrice,
    sku: r.sku,
    skuMultiplier: r.skuMultiplier,
    fulfillmentCode: r.fulfillmentCode,
    lockedSku: r.lockedSku,
    lockedProductName: r.lockedProductName,
    lockedOptionName: r.lockedOptionName,
    lockedQuantity: r.lockedQuantity,
    lockedMappingCodeId: r.lockedMappingCodeId,
    lockedMappingCode: r.lockedMappingCode,
    lockedAt: r.lockedAt,
    orderMarketplaceId: r.orderMarketplaceId,
    orderRawData: r.orderRawData,
    // 직접 SKU 매칭 표시명. 매핑 규칙 표시명은 mappingIndex 생성 후 아래에서 채운다.
    displayName: r.productInternalName ?? null,
    displayOptionName: r.sku ? pageInventoryBySku.get(r.sku)?.optionName ?? null : null,
    shippingCost: r.shippingCost,
    availableStock: r.sku ? pageInventoryBySku.get(r.sku)?.availableStock ?? null : null,
    resolvedMappingCodeId: null as string | null,
  }))

  // Phase 8 — Set of orderIds with at least one inquiry
  const inquirySet = new Set<string>(inquiryOrderIds)

  const groupByOrderId = new Map<string, { groupId: string; groupKey: string }>()
  for (const g of groupRows) {
    groupByOrderId.set(g.orderId, { groupId: g.groupId, groupKey: g.groupKey })
  }

  // Latest shipment per order (already DISTINCT ON in SQL)
  const shipmentByOrderId = new Map<string, ShipmentBatchRow>()
  for (const shipment of shipmentRows) {
    shipmentByOrderId.set(shipment.orderId, shipment)
  }

  const latestScanByOrderId = new Map<string, typeof scanRows[number]>()
  for (const scan of scanRows) {
    if (!scan.orderId) continue
    if (!latestScanByOrderId.has(scan.orderId)) {
      latestScanByOrderId.set(scan.orderId, scan)
    }
  }

  // Latest active claim per order (already DISTINCT ON in SQL)
  type ClaimSummary = {
    id: string
    claimType: string
    claimStatus: string
    reason: string | null
    requestReason: string | null
    requestReasonRegisteredAt: Date | string | null
    requestReasonHistory: Array<{ reason: string; registeredAt: Date | string }>
  }
  const claimByOrderId = new Map<string, ClaimSummary>()
  for (const claim of claimRows) {
    if (!claim.orderId) continue
    const requestedAt = claim.requestedAt instanceof Date ? claim.requestedAt : new Date(claim.requestedAt)
    const rawReason = claim.originalReason
    const requestReason = typeof rawReason === 'string' && rawReason.trim()
      ? rawReason.trim()
      : claim.reason
    const rawRegisteredAt = claim.reasonRegisteredAt
    const requestReasonRegisteredAt = typeof rawRegisteredAt === 'string' && rawRegisteredAt
      ? rawRegisteredAt
      : requestedAt
    const rawHistory = claim.reasonHistory
    const parsedHistory = Array.isArray(rawHistory)
      ? rawHistory.flatMap((entry) => {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
          const row = entry as { reason?: unknown; registeredAt?: unknown }
          if (typeof row.reason !== 'string' || !row.reason.trim() || typeof row.registeredAt !== 'string') return []
          return [{ reason: row.reason.trim(), registeredAt: row.registeredAt }]
        })
      : []
    const requestReasonHistory = parsedHistory.length > 0
      ? parsedHistory
      : requestReason
        ? [{ reason: requestReason, registeredAt: requestReasonRegisteredAt }]
        : []
    const latestReason = requestReasonHistory.at(-1)
    claimByOrderId.set(claim.orderId, {
      id: claim.id,
      claimType: claim.claimType,
      claimStatus: claim.claimStatus,
      reason: claim.reason,
      requestReason: latestReason?.reason ?? requestReason,
      requestReasonRegisteredAt: latestReason?.registeredAt ?? requestReasonRegisteredAt,
      requestReasonHistory,
    })
  }

  // perf: productSkus / variantSkus / mappingSources 는 위쪽 userScopedPromise 에서 이미 받아왔다.
  // Phase C — mappingStatus 판정 (사방넷 품번/단품 분리):
  //   1) 단품매핑(`option_id != ''`) 정확일치 → 매핑됨
  //   2) 품번매핑(`option_id = ''`) 정확/prefix 일치 → 매핑됨
  //   3) fallback: orderItems.sku ∈ products.internalSku ∪ productVariants.sku
  const skuSet = new Set<string>()
  for (const p of productSkus) skuSet.add(p.sku)
  for (const v of variantSkus) skuSet.add(v.sku)

  const componentsByCode = new Map<string, typeof mappingComponentRows>()
  for (const component of mappingComponentRows) {
    const list = componentsByCode.get(component.mappingCodeId) ?? []
    list.push(component)
    componentsByCode.set(component.mappingCodeId, list)
  }
  const compatibleMappingSources = mappingSourceRows.map<MappingSource>((source) => ({
    marketplaceId: source.marketplaceId,
    marketplaceProductId: source.marketplaceProductId,
    marketplaceOptionId: source.marketplaceOptionId,
    productNameSnapshot: source.productNameSnapshot,
    optionNameSnapshot: source.optionNameSnapshot,
    ref: source.mappingCodeId,
  }))

  const componentSignatureByCode = new Map<string, string>()
  for (const [mappingCodeId, components] of componentsByCode) {
    componentSignatureByCode.set(
      mappingCodeId,
      components
        .map((component) => `${component.sku}:${component.quantity}`)
        .sort()
        .join('|'),
    )
  }

  const resolveSameComponentMappingCode = (
    marketplaceId: string,
    candidateIds: string[],
    productName: string | null,
    optionText: string | null,
  ): string | null => {
    const normalizedOptionText = optionText?.trim().slice(0, 100)
    const candidateSet = new Set(candidateIds)
    const matchedSources = mappingSourceRows.filter((source) => {
      if (source.marketplaceId !== marketplaceId) return false
      if (!candidateSet.has(source.marketplaceProductId)) return false
      if (!isMappingSourceSnapshotCompatible(source, productName, optionText)) return false
      if (normalizedOptionText) {
        return source.marketplaceOptionId === normalizedOptionText
      }
      return source.marketplaceOptionId === '' || source.marketplaceOptionId === EXACT_OPTION_ID
    })
    const signatures = new Map<string, string>()
    for (const source of matchedSources) {
      const signature = componentSignatureByCode.get(source.mappingCodeId)
      if (!signature) continue
      signatures.set(signature, source.mappingCodeId)
    }
    return signatures.size === 1 ? Array.from(signatures.values())[0] : null
  }

  const getMappedItemInfo = (
    marketplaceId: string,
    marketplaceItemId: string | null,
    rawSku: string | null,
    rawData: unknown,
    productName: string | null,
    optionText: string | null,
    orderQuantity: number,
  ): {
    displayName: string
    displayOptionName: string | null
    quantity: number
    sku: string | null
    availableStock: number | null
    mappingCodeId: string
  } | null => {
    const candidateIds = Array.from(new Set(
      [marketplaceItemId, rawSku, ...getRawMappingCandidateIdsForItem(rawData, marketplaceItemId)]
        .map((id) => id?.trim())
        .filter((id): id is string => Boolean(id)),
    ))
    const mappingCodeId = lookupCompatibleMappingRef(
      compatibleMappingSources,
      marketplaceId,
      candidateIds,
      optionText,
      productName,
    ) ?? resolveSameComponentMappingCode(marketplaceId, candidateIds, productName, optionText)
    if (!mappingCodeId) return null
    const components = componentsByCode.get(mappingCodeId) ?? []
    if (components.length === 0) return null
    const displayName = components
      .map((component) => {
        return component.productName ?? component.sku
      })
      .join(' + ')
    const displayOptionName = components
      .map((component) => component.optionName)
      .filter((optionName): optionName is string => !!optionName)
      .join(' + ') || null
    const mappedQuantity = components.reduce(
      (sum, component) => sum + (component.quantity * orderQuantity),
      0,
    )
    return {
      displayName,
      displayOptionName,
      quantity: mappedQuantity > 0 ? mappedQuantity : orderQuantity,
      sku: components.map((component) => component.sku).join(' + '),
      availableStock: components.length === 1 ? components[0].availableStock : null,
      mappingCodeId,
    }
  }

  const items = baseItems.map((item) => {
    const giftItem = isGiftOrderItem(item)
    const directInternalSku = giftItem
      ? (item.sku?.trim() || null)
      : (item.sku && skuSet.has(item.sku.trim()) ? item.sku : null)
    const inventoryProductName = item.sku ? pageInventoryBySku.get(item.sku)?.productName ?? null : null
    if (giftItem) {
      return {
        ...item,
        displayName: (item.lockedAt ? item.lockedProductName : null)
          ?? item.displayName
          ?? inventoryProductName
          ?? item.productName,
        displayOptionName: (item.lockedAt ? item.lockedOptionName : null)
          ?? item.displayOptionName
          ?? item.optionText,
        quantity: item.lockedAt ? (item.lockedQuantity ?? item.quantity) : item.quantity,
        sku: item.lockedAt ? (item.lockedSku ?? directInternalSku) : directInternalSku,
        resolvedMappingCodeId: item.lockedAt ? item.lockedMappingCodeId : null,
      }
    }
    if (item.lockedAt) {
      return {
        ...item,
        displayName: item.lockedProductName ?? item.displayName,
        displayOptionName: item.lockedOptionName ?? item.displayOptionName,
        quantity: item.lockedQuantity ?? item.quantity,
        sku: item.lockedSku ?? directInternalSku,
        resolvedMappingCodeId: item.lockedMappingCodeId,
      }
    }
    if (!includeMappingDetails) return { ...item, sku: directInternalSku }
    const mapped = getMappedItemInfo(
      item.orderMarketplaceId,
      item.marketplaceItemId,
      item.sku,
      item.orderRawData,
      item.productName,
      item.optionText,
      item.quantity,
    )
    if (!mapped) return { ...item, sku: directInternalSku }
    return {
      ...item,
      displayName: mapped.displayName,
      displayOptionName: mapped.displayOptionName,
      quantity: mapped.quantity,
      sku: mapped.sku ?? item.sku,
      availableStock: mapped.availableStock ?? item.availableStock,
      resolvedMappingCodeId: mapped.mappingCodeId,
    }
  })

  // Group items by orderId — Phase 8 shape (orderItems base + displayName + shippingCost)
  type ItemRow = typeof items[number]
  const itemsByOrderId = new Map<string, ItemRow[]>()
  for (const item of items) {
    const existing = itemsByOrderId.get(item.orderId) ?? []
    existing.push(item)
    itemsByOrderId.set(item.orderId, existing)
  }

  const getComputedMappingStatus = (order: typeof orders.$inferSelect, orderItemsData: ItemRow[]): MappingStatus => {
    if (!order.mappedAt || orderItemsData.length === 0) return 'unmapped'
    const resolvedCount = orderItemsData.filter((item) => {
      const sku = item.sku?.trim()
      return Boolean(sku || item.resolvedMappingCodeId)
    }).length
    if (resolvedCount === 0) return 'unmapped'
    if (resolvedCount < orderItemsData.length) return 'partial'
    return 'mapped'
  }

  // Combine orders with items, claim, shipment info, and mapping status
  let ordersWithItems = orderRows.map((order) => {
    const shipment = shipmentByOrderId.get(order.id)
    const orderItemsData = itemsByOrderId.get(order.id) ?? []
    const claim = claimByOrderId.get(order.id) ?? null
    const group = groupByOrderId.get(order.id) ?? null
    const latestScan = latestScanByOrderId.get(order.id) ?? null
    return {
      ...order,
      marketplaceOrderId: getOrderMarketplaceOrderDisplayId(order),
      claimType: claim?.claimType ?? null,
      claimId: claim?.id ?? null,
      claimStatus: claim?.claimStatus ?? null,
      claimReason: claim?.reason ?? null,
      claimRequestReason: claim?.requestReason ?? null,
      claimRequestReasonRegisteredAt: claim?.requestReasonRegisteredAt ?? null,
      claimRequestReasonHistory: claim?.requestReasonHistory ?? [],
      invoiceStatus: shipment?.uploadStatus ?? null,
      trackingNumber: shipment?.trackingNumber ?? null,
      carrierName: shipment?.carrierName ?? null,
      shipmentGroupId: group?.groupId ?? null,
      shipmentGroupKey: group?.groupKey ?? null,
      scanStatus: latestScan?.status ?? null,
      scannedAt: latestScan?.scannedAt ?? null,
      scanTrackingNumber: latestScan?.trackingNumber ?? null,
      // Phase 8 — inquiry indicator source for orders UI (SC-03)
      hasInquiries: inquirySet.has(order.id),
      items: orderItemsData,
      mappingStatus: getComputedMappingStatus(order, orderItemsData),
      marketplaceDisplayName: getOrderMarketplaceDisplayName(order)
        || (order.connectionId ? systemMarketplaceNameByConnection.get(order.connectionId) : null),
      orderSourceType: isSabangnetOrderRawData(order) ? 'sabangnet' : 'saas',
      historicalClaimStatuses: getOrderHistoricalClaimStatuses(order),
    }
  })

  // Apply workflow stage filter (post-fetch, computed)
  if (filters.stage) {
    ordersWithItems = ordersWithItems.filter((o) => matchStage(o, filters.stage!))
  }

  // 확정대기 단계: 같은 합포장 그룹 주문이 인접하도록 정렬 (그룹 있는 것 먼저)
  if (filters.stage === 'confirm') {
    ordersWithItems.sort((a, b) => {
      const aG = a.shipmentGroupId
      const bG = b.shipmentGroupId
      if (aG && !bG) return -1
      if (!aG && bG) return 1
      if (aG && bG && aG !== bG) return aG < bG ? -1 : 1
      return 0
    })
  }

  const computedTotal = ordersWithItems.length
  const pagedOrders = needsComputedPagination
    ? ordersWithItems.slice(offset, offset + pageSize)
    : ordersWithItems

  // perf: 일반 목록 total count 는 ordersAndCountPromise 에서 같이 가져온다.
  // mapping/stage 는 품목/매핑 계산 뒤에 필터링해야 하므로 계산 후 total/page slice 를 적용한다.
  return {
    orders: pagedOrders,
    total: needsComputedPagination ? computedTotal : orderTotal,
  }
}

/**
 * Get single order by ID with items and claims.
 */
export async function getOrderById(id: string, userId?: string) {
  const whereClause = userId
    ? and(eq(orders.id, id), eq(orders.userId, userId))
    : eq(orders.id, id)

  const [order] = await db.select().from(orders).where(whereClause)

  if (!order) return null
  const [detailConnection] = order.connectionId
    ? await db
        .select({
          systemMarketplaceName: sql<string | null>`NULLIF(${marketplaceConnections.metadata}->>'systemMarketplaceName', '')`,
        })
        .from(marketplaceConnections)
        .where(eq(marketplaceConnections.id, order.connectionId))
        .limit(1)
    : []

  const [orderItemRows, claimRows, memoRows, shipmentRows, scanLogRows, changeLogRows] = await Promise.all([
    // 수집상품명(productName) + 확정상품명 동시 반환
    // Phase A 매핑 재설계: 확정상품명은 SKU ↔ products.internalSku 직접 매칭(products.name) 만 사용.
    db
      .select({
        id: orderItems.id,
        orderId: orderItems.orderId,
        marketplaceItemId: orderItems.marketplaceItemId,
        productName: orderItems.productName,
        optionText: orderItems.optionText,
        quantity: orderItems.quantity,
        unitPrice: orderItems.unitPrice,
        sku: orderItems.sku,
        skuMultiplier: orderItems.skuMultiplier,
        fulfillmentCode: orderItems.fulfillmentCode,
        lockedSku: orderItems.lockedSku,
        lockedProductName: orderItems.lockedProductName,
        lockedOptionName: orderItems.lockedOptionName,
        lockedQuantity: orderItems.lockedQuantity,
        lockedAt: orderItems.lockedAt,
        orderRawData: orders.rawData,
        productInternalName: products.name,
        productInternalOptionName: sql<string | null>`(
          SELECT MAX(${inventory.optionName})
          FROM ${inventory}
          WHERE ${inventory.userId} = ${orders.userId}
            AND ${inventory.sku} = ${orderItems.sku}
        )`,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orders.id, orderItems.orderId))
      .leftJoin(
        products,
        and(
          eq(products.userId, orders.userId),
          eq(products.internalSku, orderItems.sku),
        ),
      )
      .where(eq(orderItems.orderId, id)),
    db.select().from(claims).where(eq(claims.orderId, id)),
    db
      .select()
      .from(orderMemos)
      .where(eq(orderMemos.orderId, id))
      .orderBy(desc(orderMemos.createdAt)),
    db.select().from(shipments).where(eq(shipments.orderId, id)),
    // 바코드 스캔 이력 — 최신순. 상세 페이지의 '바코드 스캔 여부' 섹션 표시용.
    db
      .select()
      .from(scanLogs)
      .where(eq(scanLogs.orderId, id))
      .orderBy(desc(scanLogs.scannedAt)),
    getOrderChangeLogs(id),
  ])

  const latestShipment =
    shipmentRows.length > 0
      ? shipmentRows.reduce((prev, cur) =>
          cur.createdAt > prev.createdAt ? cur : prev,
        )
      : null

  const detailMappingCandidates = orderItemRows.reduce(
    (acc, item) => {
      if (item.sku) {
        acc.skus.add(item.sku)
        acc.marketplaceProductIds.add(item.sku)
      }
      if (item.marketplaceItemId) {
        const marketplaceItemId = item.marketplaceItemId.trim()
        if (marketplaceItemId) {
          acc.marketplaceProductIds.add(marketplaceItemId)
          const sepIdx = marketplaceItemId.indexOf('-')
          if (sepIdx > 0) acc.marketplaceProductIds.add(marketplaceItemId.slice(0, sepIdx))
        }
      }
      for (const candidateId of getRawMappingCandidateIdsForItem(item.orderRawData, item.marketplaceItemId)) {
        acc.marketplaceProductIds.add(candidateId)
        acc.skus.add(candidateId)
      }
      return acc
    },
    {
      skus: new Set<string>(),
      marketplaceProductIds: new Set<string>(),
    },
  )
  const detailLookups = await getMappingLookups(order.userId, {
    skus: Array.from(detailMappingCandidates.skus),
    marketplaceProductIds: Array.from(detailMappingCandidates.marketplaceProductIds),
  })
  const detailMappingSources = detailLookups.sources.map<MappingSource>((source) => ({
    marketplaceId: source.marketplaceId,
    marketplaceProductId: source.marketplaceProductId,
    marketplaceOptionId: source.marketplaceOptionId,
    productNameSnapshot: source.productNameSnapshot,
    optionNameSnapshot: source.optionNameSnapshot,
    ref: source.mappingCodeId,
  }))
  const detailComponentsByCode = new Map<string, typeof detailLookups.components>()
  for (const component of detailLookups.components) {
    const list = detailComponentsByCode.get(component.mappingCodeId) ?? []
    list.push(component)
    detailComponentsByCode.set(component.mappingCodeId, list)
  }
  const detailSkuSet = new Set<string>()
  for (const productSku of detailLookups.productSkus) detailSkuSet.add(productSku.sku)
  for (const variantSku of detailLookups.variantSkus) detailSkuSet.add(variantSku.sku)

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const giftRuleIds = Array.from(new Set(
    orderItemRows
      .map((row) => extractGiftRuleId(row.marketplaceItemId))
      .filter((ruleId): ruleId is string => Boolean(ruleId && uuidPattern.test(ruleId))),
  ))
  const giftRuleRows = giftRuleIds.length > 0
    ? await db
        .select({ id: giftRules.id, name: giftRules.name })
        .from(giftRules)
        .where(and(eq(giftRules.userId, order.userId), inArray(giftRules.id, giftRuleIds)))
        .catch(() => [] as Array<{ id: string; name: string }>)
    : []
  const giftRuleNameById = new Map<string, string>(giftRuleRows.map((rule) => [rule.id, rule.name]))
  for (const log of changeLogRows) {
    if (log.action !== 'gift.applied') continue
    const metaRuleId = typeof log.metadata?.ruleId === 'string'
      ? log.metadata.ruleId
      : (typeof log.after?.ruleId === 'string' ? log.after.ruleId : null)
    const metaRuleName = typeof log.metadata?.ruleName === 'string'
      ? log.metadata.ruleName
      : (typeof log.after?.ruleName === 'string' ? log.after.ruleName : null)
    if (metaRuleId && metaRuleName && !giftRuleNameById.has(metaRuleId)) {
      giftRuleNameById.set(metaRuleId, metaRuleName)
    }
  }

  // 확정상품명 fallback chain
  const items = orderItemRows.map((r) => {
    const locked = !!r.lockedAt
    const giftItem = isGiftOrderItem(r)
    const giftRuleId = extractGiftRuleId(r.marketplaceItemId)
    const giftRuleName = giftRuleId ? (giftRuleNameById.get(giftRuleId) ?? null) : null
    if (giftItem) {
      const giftSku = r.sku?.trim() || null
      return {
        id: r.id,
        orderId: r.orderId,
        marketplaceItemId: r.marketplaceItemId,
        productName: r.productName,
        optionText: r.optionText,
        quantity: locked ? r.lockedQuantity ?? r.quantity : r.quantity,
        unitPrice: r.unitPrice,
        sku: locked ? r.lockedSku ?? giftSku : giftSku,
        skuMultiplier: r.skuMultiplier,
        fulfillmentCode: r.fulfillmentCode,
        giftRuleName,
        displayName: (locked ? r.lockedProductName : null) ?? r.productInternalName ?? r.productName,
        displayOptionName: (locked ? r.lockedOptionName : null) ?? r.productInternalOptionName ?? r.optionText ?? null,
        lockedAt: r.lockedAt,
      }
    }
    const candidateIds = Array.from(new Set(
      [r.marketplaceItemId, r.sku, ...getRawMappingCandidateIdsForItem(r.orderRawData, r.marketplaceItemId)]
        .map((id) => id?.trim())
        .filter((id): id is string => Boolean(id)),
    ))
    const mappingCodeId = !locked
      ? lookupCompatibleMappingRef(
          detailMappingSources,
          order.marketplaceId,
          candidateIds,
          r.optionText,
          r.productName,
        )
      : null
    const components = mappingCodeId ? detailComponentsByCode.get(mappingCodeId) ?? [] : []
    const mappedDisplayName = components.length > 0
      ? components.map((component) => component.productName ?? component.sku).join(' + ')
      : null
    const mappedOptionName = components.length > 0
      ? components
          .map((component) => component.optionName)
          .filter((optionName): optionName is string => !!optionName)
          .join(' + ') || null
      : null
    const mappedSku = components.length > 0
      ? components.map((component) => component.sku).join(' + ')
      : null
    const mappedQuantity = components.length > 0
      ? components.reduce((sum, component) => sum + component.quantity * r.quantity * (r.skuMultiplier ?? 1), 0)
      : null
    const directInternalSku = r.sku && detailSkuSet.has(r.sku.trim()) ? r.sku : null
    return {
      id: r.id,
      orderId: r.orderId,
      marketplaceItemId: r.marketplaceItemId,
      productName: r.productName,
      optionText: r.optionText,
      quantity: locked ? r.lockedQuantity ?? r.quantity : mappedQuantity ?? r.quantity,
      unitPrice: r.unitPrice,
      sku: locked ? r.lockedSku ?? directInternalSku : mappedSku ?? directInternalSku,
      skuMultiplier: r.skuMultiplier,
      fulfillmentCode: r.fulfillmentCode,
      giftRuleName,
      displayName: locked ? r.lockedProductName ?? r.productInternalName ?? null : mappedDisplayName ?? r.productInternalName ?? null,
      displayOptionName: locked ? r.lockedOptionName ?? r.productInternalOptionName ?? null : mappedOptionName ?? r.productInternalOptionName ?? null,
      lockedAt: r.lockedAt,
    }
  })

  return {
    ...order,
    marketplaceDisplayName: getOrderMarketplaceDisplayName(order)
      || detailConnection?.systemMarketplaceName,
    items,
    claims: claimRows,
    memos: memoRows,
    shipment: latestShipment,
    /** 모든 송장 — 송장정보 섹션에서 다중 송장(분할배송)도 표시할 수 있도록 */
    shipments: shipmentRows,
    /** 바코드 스캔 이력 — 최신순 */
    scanLogs: scanLogRows,
    /** 주문 변경 이력 — 최신순 */
    changeLogs: changeLogRows,
  }
}

/**
 * 주문 출고 시 실제 차감될 재고 미리보기.
 *
 * Phase C 매핑코드 시스템:
 *   1) (marketplaceId, marketplaceItemId) 가 mapping_sources 에 있으면
 *      mapping_components 의 SKU + 수량으로 전개 (단품=1, 세트=N).
 *   2) 매칭 없으면 fallback: orderItems.sku 직접 사용.
 *   3) 같은 SKU 가 여러 줄에서 나오면 합산.
 */
export interface StockDeductionPreviewRow {
  sku: string
  productName: string | null
  requiredQty: number
  totalStock: number | null
  availableStock: number | null
  sufficient: boolean
  isBundleComponent: boolean
  sourceItems: Array<{ productName: string; optionText: string | null; orderQty: number }>
}

export async function getStockDeductionPreview(
  orderId: string,
  userId: string,
): Promise<StockDeductionPreviewRow[]> {
  const rows = await db
    .select({
      sku: orderItems.sku,
      productName: orderItems.productName,
      optionText: orderItems.optionText,
      quantity: orderItems.quantity,
      skuMultiplier: orderItems.skuMultiplier,
      marketplaceItemId: orderItems.marketplaceItemId,
      orderMarketplaceId: orders.marketplaceId,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(
      and(
        eq(orderItems.orderId, orderId),
        eq(orders.userId, userId),
      ),
    )

  if (rows.length === 0) return []

  // 사방넷 품번/단품 매핑 — sources + components 한 번에 join.
  const mappingRows = await db
    .select({
      mappingCodeId: mappingSources.mappingCodeId,
      marketplaceId: mappingSources.marketplaceId,
      marketplaceProductId: mappingSources.marketplaceProductId,
      marketplaceOptionId: mappingSources.marketplaceOptionId,
      productNameSnapshot: mappingSources.productNameSnapshot,
      optionNameSnapshot: mappingSources.optionNameSnapshot,
      componentSku: mappingComponents.sku,
      componentQuantity: mappingComponents.quantity,
    })
    .from(mappingSources)
    .innerJoin(mappingCodes, eq(mappingCodes.id, mappingSources.mappingCodeId))
    .innerJoin(mappingComponents, eq(mappingComponents.mappingCodeId, mappingSources.mappingCodeId))
    .where(and(eq(mappingSources.userId, userId), eq(mappingCodes.isActive, true)))

  // mappingCodeId 별로 components 모아두기
  const componentsByCode = new Map<string, Array<{ sku: string; quantity: number }>>()
  for (const m of mappingRows) {
    const list = componentsByCode.get(m.mappingCodeId) ?? []
    if (!list.some((c) => c.sku === m.componentSku && c.quantity === m.componentQuantity)) {
      list.push({ sku: m.componentSku, quantity: m.componentQuantity })
    }
    componentsByCode.set(m.mappingCodeId, list)
  }

  // sources index 구성 (ref = mappingCodeId)
  const sourcesForIndex: MappingSource[] = []
  const seenSrc = new Set<string>()
  for (const m of mappingRows) {
    const key = `${m.marketplaceId}:${m.marketplaceProductId}:${m.marketplaceOptionId}`
    if (seenSrc.has(key)) continue
    seenSrc.add(key)
    sourcesForIndex.push({
      marketplaceId: m.marketplaceId,
      marketplaceProductId: m.marketplaceProductId,
      marketplaceOptionId: m.marketplaceOptionId,
      productNameSnapshot: m.productNameSnapshot,
      optionNameSnapshot: m.optionNameSnapshot,
      ref: m.mappingCodeId,
    })
  }

  // Accumulator: sku → { requiredQty, sourceItems, isBundleComponent }
  const acc = new Map<
    string,
    {
      requiredQty: number
      sourceItems: Array<{ productName: string; optionText: string | null; orderQty: number }>
      isBundleComponent: boolean
    }
  >()
  const addToAcc = (
    sku: string,
    qty: number,
    src: { productName: string; optionText: string | null; orderQty: number },
    isBundle: boolean,
  ) => {
    const cur = acc.get(sku) ?? { requiredQty: 0, sourceItems: [], isBundleComponent: false }
    cur.requiredQty += qty
    cur.sourceItems.push(src)
    cur.isBundleComponent = cur.isBundleComponent || isBundle
    acc.set(sku, cur)
  }

  for (const row of rows) {
    const orderQty = row.quantity * (row.skuMultiplier ?? 1)
    const mappingCodeId = row.marketplaceItemId
      ? lookupCompatibleMappingRef(
          sourcesForIndex,
          row.orderMarketplaceId,
          [row.marketplaceItemId],
          row.optionText,
          row.productName,
        )
      : null
    const components = mappingCodeId ? componentsByCode.get(mappingCodeId) : null
    const src = {
      productName: row.productName ?? '',
      optionText: row.optionText,
      orderQty,
    }

    if (components && components.length > 0) {
      const isBundle = components.length > 1
      for (const c of components) {
        addToAcc(c.sku, orderQty * c.quantity, src, isBundle)
      }
    } else if (row.sku) {
      addToAcc(row.sku, orderQty, src, false)
    }
    // else: 매핑도 없고 sku 도 없음 → preview 에서 제외
  }

  const skus = Array.from(acc.keys())
  if (skus.length === 0) return []

  const invRows = await db
    .select({
      sku: inventory.sku,
      productName: sql<string | null>`MAX(${inventory.productName})`,
      totalStock: sql<number>`COALESCE(SUM(${inventory.totalStock}), 0)::int`,
      availableStock: sql<number>`COALESCE(SUM(${inventory.availableStock}), 0)::int`,
    })
    .from(inventory)
    .where(and(eq(inventory.userId, userId), inArray(inventory.sku, skus)))
    .groupBy(inventory.sku)

  const invMap = new Map(invRows.map((r) => [r.sku, r]))

  return skus.map((sku) => {
    const { requiredQty, sourceItems, isBundleComponent } = acc.get(sku)!
    const inv = invMap.get(sku)
    return {
      sku,
      productName: inv?.productName ?? null,
      requiredQty,
      totalStock: inv?.totalStock ?? null,
      availableStock: inv?.availableStock ?? null,
      sufficient: inv ? (inv.availableStock ?? 0) >= requiredQty : false,
      isBundleComponent,
      sourceItems,
    }
  })
}

/**
 * Phase 8 — Dashboard 9탭 summary counts.
 * Three focused queries (per-status group, per-claimType distinct group,
 * cancelTab distinct OR) so each tab badge is exact at SQL level.
 *
 * - Status counts: `groupBy(orders.status)` (single GROUP BY scan)
 * - Claim counts: `countDistinct(claims.orderId)` per claimType
 * - cancelTabCount: `countDistinct(orders.id)` WHERE status='cancelled' OR has cancel claim
 *
 * All scoped by userId (RLS pattern + perf).
 */
/**
 * Cached entry-point. 호출자는 `getOrderStats(userId)` 그대로 쓰면 30초 캐시 히트.
 */
export function getOrderStats(userId: string): Promise<OrderStats> {
  return getOrderStatsCached(userId)
}

async function getOrderStatsImpl(userId: string): Promise<OrderStats> {
  const [statusRows, claimRows, cancelTabRows, totalRow, heldRow] = await Promise.all([
    db
      .select({ status: orders.status, value: count() })
      .from(orders)
      .where(eq(orders.userId, userId))
      .groupBy(orders.status),
    db
      .select({ claimType: claims.claimType, value: countDistinct(claims.orderId) })
      .from(claims)
      .innerJoin(orders, eq(orders.id, claims.orderId))
      .where(and(eq(orders.userId, userId), notInArray(claims.claimStatus, [...INACTIVE_CLAIM_STATUSES])))
      .groupBy(claims.claimType),
    db
      .select({ value: countDistinct(orders.id) })
      .from(orders)
      .leftJoin(
        claims,
        and(
          eq(claims.orderId, orders.id),
          eq(claims.claimType, 'cancel'),
          notInArray(claims.claimStatus, [...INACTIVE_CLAIM_STATUSES]),
        ),
      )
      .where(
        and(
          eq(orders.userId, userId),
          or(eq(orders.status, 'cancelled'), isNotNull(claims.id)),
        ),
      ),
    db.select({ value: count() }).from(orders).where(eq(orders.userId, userId)),
    db
      .select({ value: count() })
      .from(orders)
      .where(and(eq(orders.userId, userId), eq(orders.isHeld, true))),
  ])

  const byStatus: Record<string, number> = {}
  for (const row of statusRows) byStatus[row.status] = row.value

  const byClaim: Record<string, number> = {}
  for (const row of claimRows) byClaim[row.claimType] = row.value

  const cancelTabCount = cancelTabRows[0]?.value ?? 0

  return {
    new: byStatus.new ?? 0,
    confirmed: byStatus.confirmed ?? 0,
    preparing: byStatus.preparing ?? 0,
    ready: byStatus.ready ?? 0,
    shipped: byStatus.shipped ?? 0,
    delivering: byStatus.delivering ?? 0,
    delivered: byStatus.delivered ?? 0,
    cancelled: byStatus.cancelled ?? 0,
    claimCancel: byClaim.cancel ?? 0,
    claimExchange: byClaim.exchange ?? 0,
    claimReturn: byClaim.return ?? 0,
    cancelTabCount,
    // legacy/aux fields — kept for backward compatibility with older callers
    total: totalRow[0]?.value ?? 0,
    held: heldRow[0]?.value ?? 0,
    cancel: byClaim.cancel ?? 0,
    return: byClaim.return ?? 0,
    exchange: byClaim.exchange ?? 0,
    newCount: byStatus.new ?? 0,
  }
}

/**
 * Get order count for pagination without fetching all data.
 */
export async function getOrderCount(
  filters: Omit<OrderFilters, 'page' | 'pageSize'> = {},
) {
  const conditions = buildOrderWhereClause(filters)
  const whereClause = conditions.length > 0 ? and(...conditions) : undefined

  const [result] = await db
    .select({ value: count() })
    .from(orders)
    .where(whereClause)

  return result?.value ?? 0
}

export async function getOrderIds(
  filters: OrderFilters = {},
  limit = 50000,
): Promise<{ ids: string[]; total: number }> {
  const shouldResolveConfirmedProductSearch =
    filters.searchField == null ||
    filters.searchField === 'all' ||
    filters.searchField === 'confirmedProductName'
  const confirmedProductSearchSkus = filters.userId && filters.search && shouldResolveConfirmedProductSearch
    ? await getConfirmedProductSearchSkus(filters.userId, filters.search)
    : undefined

  const conditions = buildOrderWhereClause({
    ...filters,
    confirmedProductSearchSkus,
  })
  const whereClause = conditions.length > 0 ? and(...conditions) : undefined
  const orderByExpressions = getOrderByExpressions(filters.sort, filters.order)

  const [rows, countRows] = await Promise.all([
    db
      .select({ id: orders.id })
      .from(orders)
      .where(whereClause)
      .orderBy(...orderByExpressions)
      .limit(limit),
    db.select({ value: count() }).from(orders).where(whereClause),
  ])

  return {
    ids: rows.map((row) => row.id),
    total: countRows[0]?.value ?? 0,
  }
}
