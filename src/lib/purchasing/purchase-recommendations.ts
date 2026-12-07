import { and, eq, inArray, or, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  chinaWarehouseInventory,
  chinaWarehouseInventoryMovements,
  inventory,
  products,
  purchaseBudgetComparisons,
  purchaseRequestBatches,
  purchaseRequestItems,
} from '@/lib/db/schema'
import { calculatePurchaseCosts } from './purchase-costs'
import { listScheduledDomesticInbound, type ScheduledDomesticInbound } from './inbound-board-store'
import {
  getSkuOutgoingMetrics,
  type PurchasingItemOutgoingMetrics,
  type PurchasingSpecialBulkOutgoingAdjustment,
} from './items'
import { isDiscontinuedPurchasingStatus } from './purchase-delay'
import { cleanupExpiredEcountPurchaseOrderRows, getPurchaseOrderRetentionCutoffDate } from './purchase-order-retention'
import { getLatestCnyKrwReferenceRate } from '@/lib/new-products/cny-cost'
import { buildPurchaseBudgetComparison } from './purchase-budget-comparison'
import { getHistoricalBulkCandidates, type HistoricalBulkAdjustment } from './historical-bulk-outbound'
import { ensurePurchaseBudgetComparisonSchema } from './purchase-budget-comparison-store'
import { CHAMBERT_SET_BUDGET_GROUP, CHAMBERT_SET_COMPONENTS, purchaseAllocationGroup, scalePurchaseAllocation } from './purchase-quantity-ratio'

type ProductGroupMoqRule = {
  productName: string
  sku?: string
  minimumOrderQuantity: number
  roundingUnit: number
  reorderStockPercent?: number
}

type MoqStockReview = {
  reorderStockPercent: number
  availableStockPercent: number
  deferred: boolean
  domesticOutOfStock: boolean
  pipelineQuantity: number
}

const PRODUCT_GROUP_MOQ_RULES: readonly ProductGroupMoqRule[] = [
  { productName: '테피 USB 캔들라이터', minimumOrderQuantity: 200, roundingUnit: 10 },
  { productName: '린블 아기옷 원형 건조대', minimumOrderQuantity: 200, roundingUnit: 10 },
  { productName: '미니스텝퍼', sku: '101542-0001', minimumOrderQuantity: 300, roundingUnit: 10, reorderStockPercent: 60 },
] as const

const CHAMBERT_SET_DEMAND_SKU = '112226-0001'
export const CHAMBERT_FIXED_SET_SKUS: ReadonlySet<string> = new Set(CHAMBERT_SET_COMPONENTS.keys())

type FixedSetPurchaseBasis = { unitsPerSet: number } & (
  | { incomplete: true }
  | { availableSets: number; targetSets: number; recommendedSets: number; averageMonthlyOutgoingSets: number }
)

const DOMESTIC_PURCHASE_PRODUCT_KEYWORDS = [
  '\uC138\uC81C',
  '\uC138\uD0C1\uBE44\uB204',
  '\uC138\uCC99\uC81C',
  '\uC720\uC5F0\uC81C',
  '\uD45C\uBC31\uC81C',
] as const

const HIGH_COST_EXISTING_PRODUCT_MINIMUM_QUANTITY = 10
const LOW_COST_OR_MISSING_COST_EXISTING_PRODUCT_MINIMUM_QUANTITY = 20
const DEFAULT_PURCHASE_ROUNDING_UNIT = 10
const NEAR_TARGET_DEFER_COVERAGE_TOLERANCE_MONTHS = 0.1
const NEAR_TARGET_DEFER_MINIMUM_SHORTFALL_QUANTITY = 3
const NEAR_TARGET_DEFER_AVERAGE_RATIO = 0.1
const SIBLING_OPTION_BUNDLE_QUANTITY = 10
const NEW_PRODUCT_INVENTORY_LIMIT = 50
const ONE_OFF_CURRENT_MONTH_SPIKE_MINIMUM_QUANTITY = 20
const ONE_OFF_CURRENT_MONTH_SPIKE_DOMINANT_ORDER_RATIO = 0.8
const INCREASING_TREND_AVERAGE_WEIGHT = 0.5
const INCREASING_TREND_CURRENT_MONTH_WEIGHT = 0.5
const LARGE_CURRENT_MONTH_INCREASE_RATIO = 3
const SUMMER_SEASON_REDUCTION_START = '08-15'
const SUMMER_SEASON_EXCLUSION_START = '10-01'
const SUMMER_SEASON_EXCLUSION_END = '04-30'
const SUMMER_SEASON_DEMAND_MULTIPLIER = 0.25
const SUMMER_SEASONAL_PRODUCT_KEYWORDS = [
  '쿨토시',
  '미니팬',
  '빙수기',
  '아쿠아슈즈',
  '선풍기',
] as const
const WINTER_SEASON_START = '10-01'
const WINTER_SEASON_END = '01-31'
const WINTER_SEASON_DEMAND_MULTIPLIER = 1.2
const CHRISTMAS_DEMAND_BOOST_START = '10-01'
const CHRISTMAS_DEMAND_BOOST_END = '11-30'
const CHRISTMAS_DEMAND_MULTIPLIER = 1.3
const WINTER_SEASONAL_PRODUCT_KEYWORDS = [
  '담요',
  '겨울',
  '방한',
  '기모',
  '핫팩',
  '워터팩',
] as const
const CHRISTMAS_SEASONAL_PRODUCT_KEYWORDS = [
  '크리스마스',
  '성탄',
  '산타',
  '트리',
] as const
const EXCLUDED_PURCHASE_RECOMMENDATION_SKUS = new Set([
  '100287-0001', // 촬영조명 전구(램프) - 장수램프, 국내구매
  '100287-0002', // 촬영조명 전구(램프) - cityo 전구, 국내구매
  '109055-0001',
])

export function isExcludedPurchaseRecommendation(sku: string, productName?: string | null) {
  return EXCLUDED_PURCHASE_RECOMMENDATION_SKUS.has(sku.trim())
    || (productName?.includes('_위유즈') ?? false)
}

export function isDiscontinuedPurchaseProduct(metadata: unknown) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false
  const metrics = (metadata as Record<string, unknown>).purchasingOutgoingMetrics
  return Boolean(metrics && typeof metrics === 'object' && !Array.isArray(metrics)
    && (metrics as Record<string, unknown>).isDiscontinued === true)
}

export function getProductGroupMoqRule(sku: string, productName: string) {
  return PRODUCT_GROUP_MOQ_RULES.find((rule) => rule.sku
    ? sku.trim() === rule.sku
    : productName.trim() === rule.productName) ?? null
}

export type PurchaseRecommendationInput = {
  averageMonthlyOutgoing: number
  currentMonthOutgoing: number
  availableStock: number
  targetStockMonths: number
}

export type PurchaseRecommendationCalculation = {
  targetStockQuantity: number
  recommendedQuantity: number
  stockCoverageMonths: number | null
}

export type SpikeGuardPurchaseRecommendationInput = PurchaseRecommendationInput & {
  effectiveMonthlyOutgoing: number
}

export type SpikeGuardPurchaseRecommendationCalculation = PurchaseRecommendationCalculation & {
  originalRecommendedQuantity: number
  spikeGuardAdjustedToMinimum: boolean
}

export type PurchaseSalesTrend = 'increasing' | 'decreasing' | 'steady' | 'new_product' | 'sustained_increase' | 'capped_increase'

export type PurchaseBudgetCandidate = {
  sku: string
  recommendedQuantity: number
  stockCoverageMonths: number | null
  effectiveMonthlyOutgoing: number
  unitCostKrw: number | null
  moqProductGroupName?: string | null
  moqMinimumOrderQuantity?: number | null
  moqRoundingUnit?: number | null
  siblingOptionBundleGroupName?: string | null
  purchaseMinimumQuantity?: number | null
  purchaseRoundingUnit?: number | null
}

type AssessedPurchaseRow = ReturnType<typeof buildAssessedPurchaseRow>

export type RecommendationInventoryRow = {
  sku: string
  productName: string
  optionName: string | null
  availableStock: number
  domesticAvailableStock: number
  chinaAvailableStock: number
}

/**
 * A SKU with recent outbound demand or a saved manual three-month average must
 * still be reviewed when its inventory row is absent. It represents zero stock,
 * not an unknown or ignored SKU.
 */
export function includeDemandOnlyRecommendationInventoryRows(input: {
  inventoryRows: readonly RecommendationInventoryRow[]
  productRows: ReadonlyArray<{ sku: string; productName: string }>
  outgoingMetricsBySku: ReadonlyMap<string, PurchasingItemOutgoingMetrics>
}) {
  const rowsBySku = new Map(input.inventoryRows.map((row) => [row.sku, row]))

  for (const product of input.productRows) {
    if (rowsBySku.has(product.sku)) continue

    const outgoingMetrics = input.outgoingMetricsBySku.get(product.sku)
    const hasOutgoingDemand = (outgoingMetrics?.currentMonthOutgoing ?? 0) > 0
      || (outgoingMetrics?.threeMonthAverageOutgoing ?? 0) > 0
    if (!hasOutgoingDemand) continue

    rowsBySku.set(product.sku, {
      sku: product.sku,
      productName: product.productName,
      optionName: null,
      availableStock: 0,
      domesticAvailableStock: 0,
      chinaAvailableStock: 0,
    })
  }

  return [...rowsBySku.values()]
}

export function isDomesticPurchaseProduct(productName: string | null | undefined) {
  const normalizedName = productName?.trim() ?? ''
  return DOMESTIC_PURCHASE_PRODUCT_KEYWORDS.some((keyword) => normalizedName.includes(keyword))
}

export function applyPurchaseMinimumQuantity(
  recommendedQuantity: number,
  options?: {
    isNewProduct?: boolean
    unitCostKrw?: number | null
    siblingOptionBundle?: boolean
  },
) {
  const normalizedQuantity = Math.max(0, Math.trunc(finiteNumber(recommendedQuantity)))
  if (normalizedQuantity === 0) return 0

  if (options?.siblingOptionBundle) {
    return Math.max(
      SIBLING_OPTION_BUNDLE_QUANTITY,
      roundToPurchaseTenUnit(normalizedQuantity),
    )
  }

  if (options?.isNewProduct) {
    return normalizedQuantity <= 3 ? HIGH_COST_EXISTING_PRODUCT_MINIMUM_QUANTITY : normalizedQuantity
  }

  const existingProductMinimumQuantity = (options?.unitCostKrw ?? 0) >= 7000
    ? HIGH_COST_EXISTING_PRODUCT_MINIMUM_QUANTITY
    : LOW_COST_OR_MISSING_COST_EXISTING_PRODUCT_MINIMUM_QUANTITY

  return Math.max(existingProductMinimumQuantity, roundToPurchaseTenUnit(normalizedQuantity))
}

export function getNearTargetDeferShortfallThreshold(averageMonthlyOutgoing: number) {
  return Math.max(
    NEAR_TARGET_DEFER_MINIMUM_SHORTFALL_QUANTITY,
    Math.ceil(Math.max(0, finiteNumber(averageMonthlyOutgoing)) * NEAR_TARGET_DEFER_AVERAGE_RATIO),
  )
}

export function shouldDeferNearTargetPurchaseRecommendation(input: {
  shortfallQuantity: number
  effectiveMonthlyOutgoing: number
  availableStockWithPipeline: number
  targetStockMonths: number
  isNewProduct: boolean
  hasProductGroupMoq: boolean
}) {
  const shortfallQuantity = Math.max(0, Math.trunc(finiteNumber(input.shortfallQuantity)))
  const effectiveMonthlyOutgoing = Math.max(0, finiteNumber(input.effectiveMonthlyOutgoing))
  const availableStockWithPipeline = Math.trunc(finiteNumber(input.availableStockWithPipeline))
  const targetStockMonths = Math.max(0, finiteNumber(input.targetStockMonths))

  if (
    input.isNewProduct
    || input.hasProductGroupMoq
    || shortfallQuantity === 0
    || effectiveMonthlyOutgoing <= 0
    || availableStockWithPipeline <= 0
  ) return false

  const stockCoverageMonths = availableStockWithPipeline / effectiveMonthlyOutgoing
  return shortfallQuantity <= getNearTargetDeferShortfallThreshold(effectiveMonthlyOutgoing)
    && stockCoverageMonths >= Math.max(0, targetStockMonths - NEAR_TARGET_DEFER_COVERAGE_TOLERANCE_MONTHS)
}

export type SiblingOptionBundleCandidate = {
  sku: string
  productName: string
  isNewProduct: boolean
  moqProductGroupName: string | null
  recommendedQuantity: number
  availableStockWithPipeline: number
  averageMonthlyOutgoing: number
}

export function getSiblingOptionBundleSkus<T extends SiblingOptionBundleCandidate>(
  items: readonly T[],
  targetStockMonths: number,
) {
  const itemsByProductName = new Map<string, T[]>()
  for (const item of items) {
    const productName = item.productName.trim()
    if (!productName) continue
    const group = itemsByProductName.get(productName) ?? []
    group.push(item)
    itemsByProductName.set(productName, group)
  }

  const bundleSkus = new Set<string>()
  for (const groupItems of itemsByProductName.values()) {
    if (groupItems.length < 2 || groupItems.some((item) => item.moqProductGroupName !== null)) continue
    if (!groupItems.some((item) => item.recommendedQuantity > 0)) continue

    const eligibleItems = groupItems.filter((item) => {
      if (item.isNewProduct) return false
      const averageMonthlyOutgoing = Math.max(0, finiteNumber(item.averageMonthlyOutgoing))
      if (averageMonthlyOutgoing <= 0) return false
      const stockCoverageMonths = Math.trunc(finiteNumber(item.availableStockWithPipeline))
        / averageMonthlyOutgoing
      return item.recommendedQuantity > 0 || stockCoverageMonths <= targetStockMonths
    })
    if (eligibleItems.length < 2) continue

    for (const item of eligibleItems) bundleSkus.add(item.sku)
  }
  return bundleSkus
}

export function isSummerSeasonalPurchaseProduct(productName: string | null | undefined) {
  const normalizedName = productName?.trim() ?? ''
  return SUMMER_SEASONAL_PRODUCT_KEYWORDS.some((keyword) => normalizedName.includes(keyword))
}

export function isWinterSeasonalPurchaseProduct(productName: string | null | undefined) {
  const normalizedName = productName?.trim() ?? ''
  if (normalizedName.includes('사계절')) return false

  return WINTER_SEASONAL_PRODUCT_KEYWORDS.some((keyword) => normalizedName.includes(keyword))
    || CHRISTMAS_SEASONAL_PRODUCT_KEYWORDS.some((keyword) => normalizedName.includes(keyword))
}

function isChristmasSeasonalPurchaseProduct(productName: string | null | undefined) {
  const normalizedName = productName?.trim() ?? ''
  return CHRISTMAS_SEASONAL_PRODUCT_KEYWORDS.some((keyword) => normalizedName.includes(keyword))
}

export function isSeasonallyExcludedFromPurchaseRecommendation(
  productName: string | null | undefined,
  now: Date,
) {
  const monthDay = formatSeoulDate(now).slice(5)
  return isSummerSeasonalPurchaseProduct(productName)
    && (monthDay >= SUMMER_SEASON_EXCLUSION_START || monthDay <= SUMMER_SEASON_EXCLUSION_END)
}

export function getSeasonalPurchaseDemandMultiplier(productName: string, now: Date) {
  const monthDay = formatSeoulDate(now).slice(5)
  if (isSummerSeasonalPurchaseProduct(productName)) {
    if (isSeasonallyExcludedFromPurchaseRecommendation(productName, now)) return 0

    return monthDay >= SUMMER_SEASON_REDUCTION_START
      ? SUMMER_SEASON_DEMAND_MULTIPLIER
      : 1
  }

  if (isChristmasSeasonalPurchaseProduct(productName)
    && monthDay >= CHRISTMAS_DEMAND_BOOST_START
    && monthDay <= CHRISTMAS_DEMAND_BOOST_END) {
    return CHRISTMAS_DEMAND_MULTIPLIER
  }

  if (isWinterSeasonalPurchaseProduct(productName)
    && (monthDay >= WINTER_SEASON_START || monthDay <= WINTER_SEASON_END)) {
    return WINTER_SEASON_DEMAND_MULTIPLIER
  }

  return 1
}

export function calculateStableMonthlyOutgoing(input: {
  currentMonthOutgoing: number
  threeMonthAverageOutgoing: number
  isNewProduct?: boolean
  recentCompletedMonthOutgoing?: readonly number[]
  currentMonthOrderCount?: number
  currentMonthLargestOrderQuantity?: number
}) {
  const currentMonthOutgoing = Math.max(0, finiteNumber(input.currentMonthOutgoing))
  const threeMonthAverageOutgoing = Math.max(0, finiteNumber(input.threeMonthAverageOutgoing))
  const baselineMonthlyOutgoing = threeMonthAverageOutgoing
  const firstSaleDetected = baselineMonthlyOutgoing === 0 && currentMonthOutgoing > 0
  const prioritizeCurrentMonth = input.isNewProduct === true || firstSaleDetected
  const fallbackToAverageWhenCurrentMonthIsZero = input.isNewProduct !== true
    && currentMonthOutgoing === 0
    && baselineMonthlyOutgoing > 0
  const oneOffCurrentMonthSpikeDetected = isOneOffCurrentMonthSalesSpike({
    currentMonthOutgoing,
    threeMonthAverageOutgoing: baselineMonthlyOutgoing,
    currentMonthOrderCount: input.currentMonthOrderCount,
    currentMonthLargestOrderQuantity: input.currentMonthLargestOrderQuantity,
  })
  const salesAnomalyDetected = oneOffCurrentMonthSpikeDetected
  const salesTrend = input.isNewProduct === true
    ? 'new_product' as const
    : calculatePurchaseSalesTrend({
        currentMonthOutgoing,
        threeMonthAverageOutgoing: baselineMonthlyOutgoing,
      })
  const currentMonthIncreaseDetected = !prioritizeCurrentMonth
    && !salesAnomalyDetected
    && currentMonthOutgoing > baselineMonthlyOutgoing
  const sustainedCurrentMonthDemandDetected = currentMonthIncreaseDetected
    && hasSustainedCurrentMonthDemand({
      currentMonthOutgoing,
      recentCompletedMonthOutgoing: input.recentCompletedMonthOutgoing,
    })
  const currentMonthIncreaseCapped = !sustainedCurrentMonthDemandDetected
    && currentMonthIncreaseDetected
    && currentMonthOutgoing >= baselineMonthlyOutgoing * LARGE_CURRENT_MONTH_INCREASE_RATIO
  const effectiveMonthlyOutgoing = fallbackToAverageWhenCurrentMonthIsZero
    ? baselineMonthlyOutgoing
    : salesAnomalyDetected
      ? baselineMonthlyOutgoing
    : prioritizeCurrentMonth
    ? currentMonthOutgoing
    : sustainedCurrentMonthDemandDetected
      ? currentMonthOutgoing
    : currentMonthIncreaseCapped
      ? baselineMonthlyOutgoing * 2
    : currentMonthIncreaseDetected
      ? baselineMonthlyOutgoing * INCREASING_TREND_AVERAGE_WEIGHT
        + currentMonthOutgoing * INCREASING_TREND_CURRENT_MONTH_WEIGHT
      : baselineMonthlyOutgoing

  return {
    effectiveMonthlyOutgoing: roundToOneDecimal(effectiveMonthlyOutgoing),
    baselineMonthlyOutgoing: roundToOneDecimal(baselineMonthlyOutgoing),
    salesAnomalyDetected,
    salesTrend: salesAnomalyDetected
      ? 'steady' as const
      : sustainedCurrentMonthDemandDetected
        ? 'sustained_increase' as const
      : currentMonthIncreaseCapped
        ? 'capped_increase' as const
        : salesTrend,
  }
}

function hasSustainedCurrentMonthDemand(input: {
  currentMonthOutgoing: number
  recentCompletedMonthOutgoing?: readonly number[]
}) {
  const currentMonthOutgoing = Math.max(0, finiteNumber(input.currentMonthOutgoing))
  const recentMonths = (input.recentCompletedMonthOutgoing ?? [])
    .map((quantity) => Math.max(0, finiteNumber(quantity)))
    .slice(-2)

  return currentMonthOutgoing > 0
    && recentMonths.length === 2
    && recentMonths.every((quantity) => quantity >= currentMonthOutgoing * 0.8)
}

export function isOneOffCurrentMonthSalesSpike(input: {
  currentMonthOutgoing: number
  threeMonthAverageOutgoing: number
  currentMonthOrderCount?: number
  currentMonthLargestOrderQuantity?: number
}) {
  const currentMonthOutgoing = Math.max(0, finiteNumber(input.currentMonthOutgoing))
  const threeMonthAverageOutgoing = Math.max(0, finiteNumber(input.threeMonthAverageOutgoing))
  const currentMonthOrderCount = Math.max(0, Math.trunc(finiteNumber(input.currentMonthOrderCount ?? 0)))
  const currentMonthLargestOrderQuantity = Math.max(
    0,
    finiteNumber(input.currentMonthLargestOrderQuantity ?? 0),
  )

  if (
    currentMonthOrderCount <= 0
    || currentMonthLargestOrderQuantity <= 0
    || currentMonthOutgoing < ONE_OFF_CURRENT_MONTH_SPIKE_MINIMUM_QUANTITY
  ) return false

  const isSharpIncrease = currentMonthOutgoing >= Math.max(
    ONE_OFF_CURRENT_MONTH_SPIKE_MINIMUM_QUANTITY,
    threeMonthAverageOutgoing * 2,
  )
  const isDominatedByOneOrder = currentMonthLargestOrderQuantity
    >= currentMonthOutgoing * ONE_OFF_CURRENT_MONTH_SPIKE_DOMINANT_ORDER_RATIO
  return isSharpIncrease && isDominatedByOneOrder
}

export function calculatePurchaseSalesTrend(input: {
  currentMonthOutgoing: number
  threeMonthAverageOutgoing: number
}): PurchaseSalesTrend {
  const currentMonthOutgoing = Math.max(0, finiteNumber(input.currentMonthOutgoing))
  const baselineMonthlyOutgoing = Math.max(0, finiteNumber(input.threeMonthAverageOutgoing))

  if (baselineMonthlyOutgoing === 0 && currentMonthOutgoing > 0) return 'new_product'
  if (baselineMonthlyOutgoing === 0) return 'steady'
  if (currentMonthOutgoing === 0) return 'steady'

  if (currentMonthOutgoing > baselineMonthlyOutgoing) return 'increasing'
  if (currentMonthOutgoing < baselineMonthlyOutgoing) return 'decreasing'
  return 'steady'
}

export function allocatePurchaseBudget<T extends PurchaseBudgetCandidate>(
  candidates: T[],
  budgetKrw: number,
) {
  const allocationUnits = buildBudgetAllocationUnits(candidates)

  const items: Array<T & { allocatedQuantity: number }> = []
  let spentBudgetKrw = 0
  let missingCostUnbudgeted = 0
  let budgetLimitedCount = 0
  let moqBudgetExcludedGroupCount = 0

  for (const unit of allocationUnits) {
    if (unit.atomicGroupName) {
      const missingCostCount = unit.candidates.filter(
        (candidate) => candidate.unitCostKrw === null || candidate.unitCostKrw <= 0,
      ).length
      if (missingCostCount > 0) {
        missingCostUnbudgeted += missingCostCount
        for (const candidate of unit.candidates) {
          items.push({ ...candidate, allocatedQuantity: candidate.recommendedQuantity })
        }
        continue
      }

      const groupCostKrw = unit.candidates.reduce(
        (total, candidate) => total + candidate.recommendedQuantity * candidate.unitCostKrw!,
        0,
      )
      if (spentBudgetKrw + groupCostKrw > budgetKrw) {
        budgetLimitedCount += unit.candidates.length
        if (unit.isMoqGroup) moqBudgetExcludedGroupCount += 1
        continue
      }

      for (const candidate of unit.candidates) {
        items.push({ ...candidate, allocatedQuantity: candidate.recommendedQuantity })
      }
      spentBudgetKrw += groupCostKrw
      continue
    }

    const [candidate] = unit.candidates
    if (candidate.unitCostKrw === null || candidate.unitCostKrw <= 0) {
      missingCostUnbudgeted += 1
      items.push({ ...candidate, allocatedQuantity: candidate.recommendedQuantity })
      continue
    }
    const affordableQuantity = Math.max(
      0,
      Math.floor((budgetKrw - spentBudgetKrw) / candidate.unitCostKrw),
    )
    const roundingUnit = Math.max(1, Math.trunc(finiteNumber(candidate.purchaseRoundingUnit ?? 1)))
    const minimumQuantity = Math.max(1, Math.trunc(finiteNumber(candidate.purchaseMinimumQuantity ?? 1)))
    const roundedAffordableQuantity = Math.floor(affordableQuantity / roundingUnit) * roundingUnit
    const allocatedQuantity = Math.min(candidate.recommendedQuantity, roundedAffordableQuantity)
    if (allocatedQuantity < candidate.recommendedQuantity) budgetLimitedCount += 1
    if (allocatedQuantity < minimumQuantity) continue

    items.push({ ...candidate, allocatedQuantity })
    spentBudgetKrw += allocatedQuantity * candidate.unitCostKrw
  }

  return {
    items,
    spentBudgetKrw,
    remainingBudgetKrw: Math.max(0, budgetKrw - spentBudgetKrw),
    missingCostUnbudgeted,
    budgetLimitedCount,
    moqBudgetExcludedGroupCount,
  }
}

function buildBudgetAllocationUnits<T extends PurchaseBudgetCandidate>(candidates: T[]) {
  const standaloneUnits: Array<{
    atomicGroupName: null
    isMoqGroup: false
    candidates: T[]
  }> = []
  const atomicGroups = new Map<string, { isMoqGroup: boolean; candidates: T[] }>()

  for (const candidate of candidates) {
    const moqProductGroupName = candidate.moqProductGroupName?.trim()
    const groupName = purchaseAllocationGroup(candidate)
    if (!groupName) {
      standaloneUnits.push({ atomicGroupName: null, isMoqGroup: false, candidates: [candidate] })
      continue
    }
    const group = atomicGroups.get(groupName) ?? {
      isMoqGroup: Boolean(moqProductGroupName),
      candidates: [],
    }
    group.candidates.push(candidate)
    atomicGroups.set(groupName, group)
  }

  return [
    ...standaloneUnits,
    ...Array.from(atomicGroups, ([atomicGroupName, group]) => ({
      atomicGroupName,
      isMoqGroup: group.isMoqGroup,
      candidates: group.candidates,
    })),
  ].sort((left, right) => comparePurchaseBudgetCandidates(
    mostUrgentBudgetCandidate(left.candidates),
    mostUrgentBudgetCandidate(right.candidates),
  ))
}

function mostUrgentBudgetCandidate<T extends PurchaseBudgetCandidate>(candidates: T[]) {
  return [...candidates].sort(comparePurchaseBudgetCandidates)[0]
}

function comparePurchaseBudgetCandidates(
  left: PurchaseBudgetCandidate,
  right: PurchaseBudgetCandidate,
) {
  const coverageDifference = (left.stockCoverageMonths ?? Number.POSITIVE_INFINITY)
    - (right.stockCoverageMonths ?? Number.POSITIVE_INFINITY)
  if (coverageDifference !== 0) return coverageDifference
  const outgoingDifference = right.effectiveMonthlyOutgoing - left.effectiveMonthlyOutgoing
  if (outgoingDifference !== 0) return outgoingDifference
  return left.sku.localeCompare(right.sku)
}

export function calculatePurchaseRecommendation(input: PurchaseRecommendationInput): PurchaseRecommendationCalculation {
  const averageMonthlyOutgoing = Math.max(0, finiteNumber(input.averageMonthlyOutgoing))
  const availableStock = Math.trunc(finiteNumber(input.availableStock))
  const targetStockMonths = Math.max(0, finiteNumber(input.targetStockMonths))

  if (averageMonthlyOutgoing <= 0 || targetStockMonths <= 0) {
    return {
      targetStockQuantity: 0,
      recommendedQuantity: 0,
      stockCoverageMonths: null,
    }
  }

  const targetStockQuantity = Math.ceil(averageMonthlyOutgoing * targetStockMonths)
  const recommendedQuantity = Math.max(0, targetStockQuantity - availableStock)

  return {
    targetStockQuantity,
    recommendedQuantity,
    stockCoverageMonths: roundToOneDecimal(availableStock / averageMonthlyOutgoing),
  }
}

export function calculatePurchaseRecommendationWithSpikeGuard(
  input: SpikeGuardPurchaseRecommendationInput,
): SpikeGuardPurchaseRecommendationCalculation {
  const originalCalculation = calculatePurchaseRecommendation({
    averageMonthlyOutgoing: input.averageMonthlyOutgoing,
    currentMonthOutgoing: input.currentMonthOutgoing,
    availableStock: input.availableStock,
    targetStockMonths: input.targetStockMonths,
  })
  const adjustedCalculation = calculatePurchaseRecommendation({
    averageMonthlyOutgoing: input.effectiveMonthlyOutgoing,
    currentMonthOutgoing: input.currentMonthOutgoing,
    availableStock: input.availableStock,
    targetStockMonths: input.targetStockMonths,
  })
  return {
    ...adjustedCalculation,
    // The effective demand basis is final. A historical spike must not revive a
    // recommendation once stock plus pipeline already covers the target.
    recommendedQuantity: adjustedCalculation.recommendedQuantity,
    originalRecommendedQuantity: originalCalculation.recommendedQuantity,
    spikeGuardAdjustedToMinimum: false,
  }
}

type PurchaseRecommendationRunInput = {
  userId: string
  requestedByUserId: string
  targetStockMonths: number
  budgetKrw?: number | null
  quantityPercent?: number
  now?: Date
  /** Present only for a read-only short-meeting forecast. */
  previewOutbound?: ReadonlyMap<string, number>
  previewUncertainSkus?: ReadonlySet<string>
}

export type ShortMeetingPurchaseRecommendation = {
  sku: string
  productName: string
  optionName: string | null
  recommendedQuantity: number
  domesticAvailableStock: number
  chinaAvailableStock: number
  pipelineQuantity: number
  availableStockWithPipeline: number
  targetStockQuantity: number
  averageMonthlyOutgoing: number
  effectiveMonthlyOutgoing: number
  relatedOption: boolean
  inventoryUncertain: boolean
  incompleteSet: boolean
  rawData: Record<string, unknown>
}

export async function generatePurchaseRecommendations(input: Omit<PurchaseRecommendationRunInput, 'previewOutbound' | 'previewUncertainSkus'>) {
  return runPurchaseRecommendations(input)
}

/** Evaluate the exact recommendation pipeline without deleting or saving operational records. */
export async function previewShortMeetingPurchaseRecommendations(input: {
  userId: string
  targetStockMonths: number
  outgoingBySku: ReadonlyMap<string, number>
  uncertainSkus?: ReadonlySet<string>
  now?: Date
}): Promise<ShortMeetingPurchaseRecommendation[]> {
  for (const quantity of input.outgoingBySku.values()) {
    if (!Number.isSafeInteger(quantity) || quantity < 0) throw new Error('당일 출고수량이 올바르지 않습니다.')
  }
  const result = await runPurchaseRecommendations({
    userId: input.userId, requestedByUserId: input.userId, targetStockMonths: input.targetStockMonths,
    now: input.now, previewOutbound: input.outgoingBySku, previewUncertainSkus: input.uncertainSkus,
  })
  return 'previewRows' in result ? result.previewRows ?? [] : []
}

async function runPurchaseRecommendations(input: PurchaseRecommendationRunInput) {
  const targetStockMonths = clampTargetMonths(input.targetStockMonths)
  const quantityPercent = input.quantityPercent ?? 100
  const budgetKrw = input.budgetKrw == null
    ? null
    : Math.max(0, Math.trunc(finiteNumber(input.budgetKrw)))
  const now = input.now ?? new Date()
  const today = formatSeoulDate(now)
  const domesticInboundBySku = new Map<string, ScheduledDomesticInbound[]>()
  for (const arrival of await listScheduledDomesticInbound(input.userId, today)) {
    const arrivals = domesticInboundBySku.get(arrival.sku) ?? []
    arrivals.push(arrival)
    domesticInboundBySku.set(arrival.sku, arrivals)
  }

  if (budgetKrw !== null) await ensurePurchaseBudgetComparisonSchema()

  // Expired order rows must not inflate the in-progress pipeline quantity.
  const [exchangeRateReference] = await Promise.all([
    getLatestCnyKrwReferenceRate(),
    input.previewOutbound ? Promise.resolve() : cleanupExpiredEcountPurchaseOrderRows({ userId: input.userId, now }),
  ])

  const [[domesticInventoryRows, chinaInventoryRows], canonicalProductRows, newestInventoryRows] = await Promise.all([
    Promise.all([
      db
        .select({
          sku: inventory.sku,
          productName: sql<string>`MAX(${inventory.productName})`,
          optionName: sql<string | null>`MAX(${inventory.optionName})`,
          availableStock: sql<number>`COALESCE(SUM(CASE WHEN ${inventory.warehouseZone} IN ('1창고', '쿠팡창고', '쿠팡', '2창고') THEN ${inventory.availableStock} ELSE 0 END), 0)::int`,
        })
        .from(inventory)
        .where(eq(inventory.userId, input.userId))
        .groupBy(inventory.sku),
      db
        .select({
          sku: chinaWarehouseInventory.sku,
          productName: sql<string>`MAX(${chinaWarehouseInventory.productName})`,
          optionName: sql<string | null>`MAX(${chinaWarehouseInventory.optionName})`,
          availableStock: sql<number>`COALESCE(SUM(${chinaWarehouseInventory.availableQuantity}), 0)::int`,
        })
        .from(chinaWarehouseInventory)
        .where(and(
          eq(chinaWarehouseInventory.userId, input.userId),
          // Negative China stock is a real shortage and must reduce the
          // available quantity used by purchase recommendations.
          sql`${chinaWarehouseInventory.availableQuantity} <> 0`,
        ))
        .groupBy(chinaWarehouseInventory.sku),
    ]),
    db
      .select({
        sku: products.internalSku,
        productName: products.name,
        metadata: products.metadata,
        purchasingStatus: products.purchasingStatus,
      })
      .from(products)
      .where(eq(products.userId, input.userId)),
    db
      .select({
        sku: inventory.sku,
      })
      .from(inventory)
      .where(eq(inventory.userId, input.userId))
      .groupBy(inventory.sku)
      .orderBy(sql`MIN(${inventory.createdAt}) DESC`, sql`${inventory.sku} DESC`)
      .limit(NEW_PRODUCT_INVENTORY_LIMIT),
  ])
  const newestInventorySkus = new Set(newestInventoryRows.map((row) => row.sku))
  const inventoryBySku = new Map<string, RecommendationInventoryRow>()
  for (const row of domesticInventoryRows) {
    inventoryBySku.set(row.sku, {
      ...row,
      domesticAvailableStock: row.availableStock,
      chinaAvailableStock: 0,
    })
  }
  for (const row of chinaInventoryRows) {
    const existing = inventoryBySku.get(row.sku)
    if (existing) {
      existing.availableStock += row.availableStock
      existing.chinaAvailableStock += row.availableStock
      continue
    }
    inventoryBySku.set(row.sku, {
      ...row,
      domesticAvailableStock: 0,
      chinaAvailableStock: row.availableStock,
    })
  }
  const [outgoingMetricsBySku, historicalBulkCandidates] = await Promise.all([
    getSkuOutgoingMetrics(input.userId, canonicalProductRows.map((row) => row.sku), now, 'full', CHAMBERT_FIXED_SET_SKUS),
    getHistoricalBulkCandidates(input.userId, now),
  ])
  const inventoryRows = includeDemandOnlyRecommendationInventoryRows({
    inventoryRows: [...inventoryBySku.values()],
    productRows: canonicalProductRows,
    outgoingMetricsBySku,
  }).map((row) => {
    const outgoing = input.previewOutbound?.get(row.sku) ?? 0
    return outgoing ? { ...row, availableStock: row.availableStock - outgoing, domesticAvailableStock: row.domesticAvailableStock - outgoing } : row
  })

  if (inventoryRows.length === 0) {
    return { created: 0, skipped: 0, evaluated: 0, targetStockMonths }
  }

  const excludedCanonicalProductSkus = new Set(canonicalProductRows
    .filter((row) => isExcludedPurchaseRecommendation(row.sku, row.productName)
      || isDiscontinuedPurchaseProduct(row.metadata)
      || isDiscontinuedPurchasingStatus(row.purchasingStatus))
    .map((row) => row.sku))
  const recommendationInventoryRows = inventoryRows.filter(
    (row) => !isDomesticPurchaseProduct(row.productName) &&
      !isExcludedPurchaseRecommendation(row.sku, row.productName) &&
      !isSeasonallyExcludedFromPurchaseRecommendation(row.productName, now) &&
      !excludedCanonicalProductSkus.has(row.sku),
  )

  const productCostRows = await db.select({
    sku: products.internalSku,
    specialPriceCny: sql<string | null>`NULLIF(${products.metadata}->'esa009m'->>'특가(元)', '')`,
    newCostCny: sql<string | null>`NULLIF(${products.metadata}->'esa009m'->>'신규원가(元)', '')`,
  }).from(products).where(and(
    eq(products.userId, input.userId),
    inArray(products.internalSku, recommendationInventoryRows.map((row) => row.sku)),
  ))
  const productCostsBySku = new Map(productCostRows.map((row) => [row.sku, row]))
  const assessedRows = recommendationInventoryRows.map((row) => {
    const outgoingMetrics = outgoingMetricsBySku.get(row.sku)
    const currentMonthOutgoing = outgoingMetrics?.currentMonthOutgoing ?? 0
    const originalMonthlyOutgoing = outgoingMetrics?.threeMonthAverageOutgoing ?? 0
    const specialBulkOutgoingAdjustment = outgoingMetrics?.specialBulkOutgoingAdjustment ?? null
    // A saved special-bulk adjustment may have already excluded this demand.
    // Only replace a baseline that agrees with this exact ledger window.
    const historicalBulk = specialBulkOutgoingAdjustment ? undefined : historicalBulkCandidates.get(row.sku)
    const historicalBulkAdjustment = historicalBulk ? {
      ...historicalBulk,
      applied: historicalBulk.originalAverage === originalMonthlyOutgoing,
    } : null
    const averageMonthlyOutgoing = historicalBulkAdjustment?.applied
      ? historicalBulkAdjustment.adjustedAverage : originalMonthlyOutgoing
    const productCosts = productCostsBySku.get(row.sku)
    const isNewProduct = newestInventorySkus.has(row.sku)
    const stableOutgoingBeforeSeason = calculateStableMonthlyOutgoing({
      currentMonthOutgoing,
      threeMonthAverageOutgoing: averageMonthlyOutgoing,
      isNewProduct,
      recentCompletedMonthOutgoing: historicalBulkAdjustment?.applied
        ? historicalBulkAdjustment.adjustedRecentCompletedMonths
        : outgoingMetrics?.recentCompletedMonthOutgoing,
      currentMonthOrderCount: outgoingMetrics?.currentMonthOrderCount,
      currentMonthLargestOrderQuantity: outgoingMetrics?.currentMonthLargestOrderQuantity,
    })
    const oneOffCurrentMonthSpikeDetected = isOneOffCurrentMonthSalesSpike({
      currentMonthOutgoing,
      threeMonthAverageOutgoing: averageMonthlyOutgoing,
      currentMonthOrderCount: outgoingMetrics?.currentMonthOrderCount,
      currentMonthLargestOrderQuantity: outgoingMetrics?.currentMonthLargestOrderQuantity,
    })
    const seasonalDemandMultiplier = getSeasonalPurchaseDemandMultiplier(row.productName, now)
    const stableOutgoing = {
      ...stableOutgoingBeforeSeason,
      effectiveMonthlyOutgoing: roundToOneDecimal(
        stableOutgoingBeforeSeason.effectiveMonthlyOutgoing * seasonalDemandMultiplier,
      ),
    }
    const previousThreeMonthOutgoing = averageMonthlyOutgoing * 3
    const calculation = calculatePurchaseRecommendationWithSpikeGuard({
      averageMonthlyOutgoing: stableOutgoing.effectiveMonthlyOutgoing,
      effectiveMonthlyOutgoing: stableOutgoing.effectiveMonthlyOutgoing,
      currentMonthOutgoing,
      availableStock: row.availableStock,
      targetStockMonths,
    })
    const costs = calculatePurchaseCosts({
      requestedQuantity: 1,
      specialPriceCny: productCosts?.specialPriceCny,
      newCostCny: productCosts?.newCostCny,
      exchangeRateKrw: exchangeRateReference.rate,
    })

    return buildAssessedPurchaseRow({
      row,
      previousThreeMonthOutgoing,
      averageMonthlyOutgoing,
      currentMonthOutgoing,
      currentMonthOrderCount: outgoingMetrics?.currentMonthOrderCount ?? null,
      currentMonthLargestOrderQuantity: outgoingMetrics?.currentMonthLargestOrderQuantity ?? null,
      oneOffCurrentMonthSpikeDetected,
      specialBulkOutgoingAdjustment,
      historicalBulkAdjustment,
      stableOutgoing,
      calculation,
      unitCostYuan: costs.unitCostYuan,
      unitCostKrw: costs.unitCostKrw,
      isNewProduct,
      seasonalDemandMultiplier,
    })
  })
  const salesAnomalyCount = assessedRows.filter((item) => item.salesAnomalyDetected).length

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${
      `purchase-recommendations:${input.userId}`
    }))`)
    const activeRequestRows = await tx
      .select({
        id: purchaseRequestItems.id,
        sku: purchaseRequestItems.sku,
        productName: purchaseRequestItems.productName,
        optionName: purchaseRequestItems.optionName,
        status: purchaseRequestItems.status,
        batchId: purchaseRequestItems.batchId,
        requestedQuantity: purchaseRequestItems.requestedQuantity,
        actualPurchaseQuantity: purchaseRequestItems.actualPurchaseQuantity,
        chinaReceivedQuantity: purchaseRequestItems.chinaReceivedQuantity,
        outboundDate: purchaseRequestItems.outboundExpectedDate,
        costExchangeRateKrw: purchaseRequestItems.costExchangeRateKrw,
        rawData: purchaseRequestItems.rawData,
      })
      .from(purchaseRequestItems)
      .where(and(
        eq(purchaseRequestItems.userId, input.userId),
        or(
          inArray(purchaseRequestItems.status, [
            'requested',
            'purchased',
            'purchase_completed',
            'inspecting',
            'outbound_requested',
            'completed',
          ]),
          // China-arrived quantities already represented by the China stock
          // snapshot must not be counted as inbound pipeline again. Only the
          // gap between purchase history and the latest inventory snapshot is
          // intentionally kept as an in-progress quantity.
          and(
            eq(purchaseRequestItems.status, 'china_arrived'),
            sql`${purchaseRequestItems.rawData}->>'pendingChinaInventorySnapshot' = 'true'`,
          ),
        )!,
        input.previewOutbound ? excludeExpiredEcountRowsFromPreview(input.userId, now) : undefined,
      ))

    const autoReviewRows = activeRequestRows.filter(
      (row) => row.status === 'requested' && isAutoPurchaseRecommendation(row.rawData),
    )
    const eligibleRecommendationSkus = new Set(recommendationInventoryRows.map((row) => row.sku))
    for (const row of input.previewOutbound ? [] : autoReviewRows) {
      if (eligibleRecommendationSkus.has(row.sku)) continue
      await tx
        .update(purchaseRequestItems)
        .set({ requestedQuantity: 0, updatedAt: now })
        .where(and(
          eq(purchaseRequestItems.userId, input.userId),
          eq(purchaseRequestItems.id, row.id),
          eq(purchaseRequestItems.status, 'requested'),
        ))
    }
    const autoReviewIds = new Set(autoReviewRows.map((row) => row.id))
    const autoReviewRowBySku = new Map<string, typeof autoReviewRows[number]>()
    for (const row of autoReviewRows) {
      if (!autoReviewRowBySku.has(row.sku)) autoReviewRowBySku.set(row.sku, row)
    }
    const explicitlyScheduledSkus = new Set(domesticInboundBySku.keys())
    const pipelineQuantityBySku = new Map<string, number>()
    for (const row of activeRequestRows) {
      if (autoReviewIds.has(row.id)) continue
      const quantity = purchasePipelineQuantity(row)
      pipelineQuantityBySku.set(
        row.sku,
        (pipelineQuantityBySku.get(row.sku) ?? 0) + quantity,
      )
      if (row.status !== 'completed' || quantity <= 0 || explicitlyScheduledSkus.has(row.sku)) continue
      const daysUntilArrival = estimateDomesticInboundDays(row.outboundDate, today)
      if (daysUntilArrival === null) continue
      const arrivals = domesticInboundBySku.get(row.sku) ?? []
      arrivals.push({ sku: row.sku, daysUntilArrival, quantity })
      domesticInboundBySku.set(row.sku, arrivals)
    }
    for (const arrivals of domesticInboundBySku.values()) {
      arrivals.sort((left, right) => left.daysUntilArrival - right.daysUntilArrival)
    }
    const adjustedRows = assessedRows.map((item) => {
      const pipelineQuantity = pipelineQuantityBySku.get(item.row.sku) ?? 0
      if (pipelineQuantity <= 0) {
        return {
          ...item,
          pipelineQuantity: 0,
          availableStockWithPipeline: item.row.availableStock,
        }
      }
      const availableStockWithPipeline = item.row.availableStock + pipelineQuantity
      const calculation = calculatePurchaseRecommendationWithSpikeGuard({
        averageMonthlyOutgoing: item.averageMonthlyOutgoing,
        effectiveMonthlyOutgoing: item.effectiveMonthlyOutgoing,
        currentMonthOutgoing: item.currentMonthOutgoing,
        availableStock: availableStockWithPipeline,
        targetStockMonths,
      })
      return {
        ...item,
        pipelineQuantity,
        availableStockWithPipeline,
        calculation,
        recommendedQuantity: calculation.recommendedQuantity,
        stockCoverageMonths: calculation.stockCoverageMonths,
      }
    })
    const productMoqAdjustedRows = applyProductGroupMoq(adjustedRows)
    const nearTargetAdjustedRows = applyNearTargetDeferrals(
      productMoqAdjustedRows,
      targetStockMonths,
    )
    const allRecommendationRows = applyChambertSetRecommendation(
      applyPurchaseMinimumQuantities(
        applySiblingOptionPurchaseBundles(nearTargetAdjustedRows, targetStockMonths),
      ),
      targetStockMonths,
    ).map((item) => {
      const arrivals = domesticInboundBySku.get(item.sku) ?? []
      const domesticInboundQuantity = arrivals.reduce((total, arrival) => total + arrival.quantity, 0)
      const target = item.calculation.targetStockQuantity
      const domesticInboundCoversTarget = target > 0 && domesticInboundQuantity >= target
        && item.row.domesticAvailableStock + domesticInboundQuantity >= target
      return {
        ...item,
        domesticInboundQuantity,
        domesticInboundCoversTarget,
        firstDomesticInboundDays: arrivals[0]?.daysUntilArrival ?? null,
        recommendedQuantity: domesticInboundCoversTarget ? 0 : item.recommendedQuantity,
      }
    })
    const recommendationCandidates = allRecommendationRows.filter((item) => item.recommendedQuantity > 0)
    const baselineAllocation = budgetKrw === null
      ? {
          items: recommendationCandidates.map((item) => ({
            ...item,
            allocatedQuantity: item.recommendedQuantity,
          })),
          spentBudgetKrw: recommendationCandidates.reduce(
            (total, item) => total + (item.unitCostKrw ?? 0) * item.recommendedQuantity,
            0,
          ),
          remainingBudgetKrw: null,
          missingCostUnbudgeted: 0,
          budgetLimitedCount: 0,
          moqBudgetExcludedGroupCount: 0,
        }
      : allocatePurchaseBudget(recommendationCandidates, budgetKrw)

    const scaledItems = scalePurchaseAllocation(baselineAllocation.items, quantityPercent)
    const spentBudgetKrw = quantityPercent === 100 ? baselineAllocation.spentBudgetKrw
      : budgetKrw === null ? scaledItems.reduce((sum, item) => sum + (item.unitCostKrw ?? 0) * item.allocatedQuantity, 0)
      : allocatePurchaseBudget(scaledItems.map((item) => ({
        ...item,
        recommendedQuantity: item.allocatedQuantity,
      })), budgetKrw).spentBudgetKrw
    const allocation = {
      ...baselineAllocation,
      items: scaledItems,
      spentBudgetKrw,
      remainingBudgetKrw: budgetKrw === null ? null : Math.max(0, budgetKrw - spentBudgetKrw),
    }
    const baselineQuantityBySku = new Map(baselineAllocation.items.map((item) => [item.sku, item.allocatedQuantity]))
    const allocatedQuantityBySku = new Map(
      allocation.items.map((item) => [item.row.sku, item.allocatedQuantity]),
    )
    const reviewRows = allRecommendationRows
      .map((item) => ({
        ...item,
        domesticStockout: calculateDomesticStockout(
          item.row.domesticAvailableStock,
          item.effectiveMonthlyOutgoing,
          domesticInboundBySku.get(item.row.sku),
        ),
      }))
      .filter((item) => (
        autoReviewRowBySku.has(item.row.sku)
        || baselineQuantityBySku.has(item.row.sku)
        || item.domesticStockout !== null
        || item.domesticInboundCoversTarget
        || item.moqStockReview?.deferred
        || item.fixedSetPurchase !== null
        || item.historicalBulkAdjustment !== null
        || (item.isNewProduct && item.currentMonthOutgoing > 0)
        || item.oneOffCurrentMonthSpikeDetected
      ))
      .map((item) => ({
        ...item,
        allocatedQuantity: allocatedQuantityBySku.get(item.row.sku) ?? 0,
        ...(quantityPercent === 100 ? {} : {
          quantityAdjustment: { percent: quantityPercent, baselineQuantity: baselineQuantityBySku.get(item.sku) ?? 0 },
        }),
      }))

    if (input.previewOutbound) {
      const meetingSkus = new Set(input.previewOutbound.keys())
      const meetingProducts = new Set(allRecommendationRows.filter((item) => meetingSkus.has(item.sku)).map((item) => item.row.productName.trim()))
      const moqGroups = new Set(allRecommendationRows.filter((item) => meetingSkus.has(item.sku) && item.moqProductGroupName).map((item) => item.moqProductGroupName))
      const includeFixedSet = Array.from(meetingSkus).some((sku) => CHAMBERT_FIXED_SET_SKUS.has(sku))
      const uncertainProducts = new Set(allRecommendationRows.filter((item) => input.previewUncertainSkus?.has(item.sku)).map((item) => item.row.productName.trim()))
      const uncertainMoqGroups = new Set(allRecommendationRows.filter((item) => input.previewUncertainSkus?.has(item.sku) && item.moqProductGroupName).map((item) => item.moqProductGroupName))
      const uncertainFixedSet = Array.from(input.previewUncertainSkus ?? []).some((sku) => CHAMBERT_FIXED_SET_SKUS.has(sku))
      const previewRows: ShortMeetingPurchaseRecommendation[] = allRecommendationRows
        .filter((item) => !item.domesticInboundCoversTarget && (item.recommendedQuantity > 0 || item.fixedSetPurchase?.incomplete === true) && (
          meetingSkus.has(item.sku)
          || (item.moqProductGroupName !== null && moqGroups.has(item.moqProductGroupName))
          || (item.siblingOptionBundleGroupName !== null && meetingProducts.has(item.siblingOptionBundleGroupName.trim()))
          || (includeFixedSet && CHAMBERT_FIXED_SET_SKUS.has(item.sku))
        ))
        .map((item) => {
          const domesticStockout = calculateDomesticStockout(item.row.domesticAvailableStock, item.effectiveMonthlyOutgoing, domesticInboundBySku.get(item.sku))
          const rawData = buildAutoRecommendationRawData({ item: { ...item, allocatedQuantity: item.recommendedQuantity, domesticStockout }, targetStockMonths, budgetKrw: null, now })
          return {
            sku: item.sku, productName: item.row.productName, optionName: item.row.optionName,
            recommendedQuantity: item.recommendedQuantity, domesticAvailableStock: item.row.domesticAvailableStock,
            chinaAvailableStock: item.row.chinaAvailableStock, pipelineQuantity: item.pipelineQuantity,
            availableStockWithPipeline: item.availableStockWithPipeline, targetStockQuantity: item.calculation.targetStockQuantity,
            averageMonthlyOutgoing: item.averageMonthlyOutgoing, effectiveMonthlyOutgoing: item.effectiveMonthlyOutgoing,
            relatedOption: !meetingSkus.has(item.sku),
            inventoryUncertain: Boolean(input.previewUncertainSkus?.has(item.sku))
              || uncertainProducts.has(item.row.productName.trim())
              || (item.moqProductGroupName !== null && uncertainMoqGroups.has(item.moqProductGroupName))
              || (uncertainFixedSet && CHAMBERT_FIXED_SET_SKUS.has(item.sku)),
            incompleteSet: item.fixedSetPurchase?.incomplete === true,
            rawData,
          }
        })
      return { created: 0, skipped: 0, evaluated: inventoryRows.length, targetStockMonths, previewRows }
    }

    let updated = 0
    for (const item of reviewRows) {
      const existing = autoReviewRowBySku.get(item.row.sku)
      if (!existing) continue
      await tx
        .update(purchaseRequestItems)
        .set({
          productName: item.row.productName,
          optionName: item.row.optionName,
          requestedQuantity: item.allocatedQuantity,
          isNewProduct: item.isNewProduct,
          rawData: buildAutoRecommendationRawData({
            item,
            targetStockMonths,
            budgetKrw,
            now,
            existingRawData: existing.rawData,
          }),
          updatedAt: now,
        })
        .where(and(
          eq(purchaseRequestItems.userId, input.userId),
          eq(purchaseRequestItems.id, existing.id),
          eq(purchaseRequestItems.status, 'requested'),
        ))
      updated += 1
    }

    const newReviewRows = reviewRows.filter((item) => !autoReviewRowBySku.has(item.row.sku))

    const resultBase = {
      updated,
      monitoring: reviewRows.filter((item) => item.allocatedQuantity === 0).length,
      skipped: inventoryRows.length - newReviewRows.length,
      evaluated: inventoryRows.length,
      domesticPurchaseExcluded: inventoryRows.length - recommendationInventoryRows.length,
      targetStockMonths,
      budgetKrw,
      spentBudgetKrw: allocation.spentBudgetKrw,
      remainingBudgetKrw: allocation.remainingBudgetKrw,
      missingCostUnbudgeted: allocation.missingCostUnbudgeted,
      budgetLimitedCount: allocation.budgetLimitedCount,
      moqBudgetExcludedGroupCount: allocation.moqBudgetExcludedGroupCount,
      salesAnomalyCount,
    }
    let batchId: string | undefined
    if (newReviewRows.length > 0) {
      const [batch] = await tx
        .insert(purchaseRequestBatches)
        .values({
          userId: input.userId,
          sourceFileName: `auto_purchase_recommendation ${formatSeoulDate(now)}`,
          sourceSheetName: 'auto_recommendation',
          totalRows: inventoryRows.length,
          importedRows: newReviewRows.length,
          skippedRows: inventoryRows.length - newReviewRows.length,
          uploadedByUserId: input.requestedByUserId,
        })
        .returning({ id: purchaseRequestBatches.id })
      batchId = batch.id

      let rowNumber = 1
      for (const chunk of chunks(newReviewRows, 250)) {
        await tx.insert(purchaseRequestItems).values(chunk.map((item, index) => ({
          userId: input.userId,
          batchId: batch.id,
          rowNumber: rowNumber + index,
          requestDate: formatSeoulDate(now),
          sku: item.row.sku,
          productName: item.row.productName,
          optionName: item.row.optionName,
          requestedQuantity: item.allocatedQuantity,
          recommendationBasis: 'manual_stock_months',
          salesAverageWindowDays: 90,
          isNewProduct: item.isNewProduct,
          rawData: buildAutoRecommendationRawData({ item, targetStockMonths, budgetKrw, now }),
        })))
        rowNumber += chunk.length
      }
    }

    if (budgetKrw !== null) {
      const afterRows = await tx.select({
        sku: purchaseRequestItems.sku,
        productName: purchaseRequestItems.productName,
        optionName: purchaseRequestItems.optionName,
        requestedQuantity: purchaseRequestItems.requestedQuantity,
        costExchangeRateKrw: purchaseRequestItems.costExchangeRateKrw,
        rawData: purchaseRequestItems.rawData,
      }).from(purchaseRequestItems).where(and(
        eq(purchaseRequestItems.userId, input.userId),
        eq(purchaseRequestItems.status, 'requested'),
      ))
      const snapshot = buildPurchaseBudgetComparison({
        calculatedAt: now,
        targetStockMonths,
        budgetKrw,
        spentBudgetKrw: allocation.spentBudgetKrw,
        exchangeRateKrw: exchangeRateReference.rate,
        beforeRows: activeRequestRows.filter((row) => row.status === 'requested'),
        afterRows,
        productCosts: canonicalProductRows,
        candidates: recommendationCandidates.map((item) => ({
          sku: item.row.sku,
          productName: item.row.productName,
          optionName: item.row.optionName,
          recommendedQuantity: item.recommendedQuantity,
          allocatedQuantity: allocatedQuantityBySku.get(item.row.sku) ?? 0,
          ...(quantityPercent === 100 ? {} : {
            budgetAllocatedQuantity: baselineQuantityBySku.get(item.sku) ?? 0,
            quantityPercent,
          }),
          availableStock: item.row.availableStock,
          pipelineQuantity: item.pipelineQuantity,
          targetStockQuantity: item.calculation.targetStockQuantity,
          unitCostYuan: item.unitCostYuan,
          unitCostKrw: item.unitCostKrw,
          moqProductGroupName: item.moqProductGroupName,
          siblingOptionBundleGroupName: item.siblingOptionBundleGroupName,
        })),
      })
      await tx.insert(purchaseBudgetComparisons).values({
        userId: input.userId,
        snapshot,
        createdAt: now,
      })
    }

    return {
      ...resultBase,
      ...(batchId ? { batchId } : {}),
      created: newReviewRows.length,
    }
  })
}

/** Match the cleanup's candidates without deleting or changing those records. */
function excludeExpiredEcountRowsFromPreview(userId: string, now: Date) {
  const cutoff = getPurchaseOrderRetentionCutoffDate(now)
  const retentionDate = sql`CASE WHEN ${purchaseRequestItems.status} = 'outbound_requested'
    THEN COALESCE(${purchaseRequestItems.outboundExpectedDate}, ${purchaseRequestItems.requestDate})
    ELSE COALESCE(${purchaseRequestItems.requestDate}, ${purchaseRequestItems.outboundExpectedDate}) END`
  return sql`NOT COALESCE((
    ${purchaseRequestItems.userId} = ${userId}::uuid
    AND NULLIF(BTRIM(COALESCE(${purchaseRequestItems.supplierOrderNumber}, '')), '') IS NOT NULL
    AND COALESCE(${purchaseRequestItems.bulkPaymentPending}, false) = false
    AND COALESCE(${purchaseRequestItems.purchaseInspection}->>'hasReportedIssue', 'false') <> 'true'
    AND NOT (${purchaseRequestItems.status} = 'inspecting' AND COALESCE(${purchaseRequestItems.rawData} ? 'ecountInspectionMismatchQuantity', false))
    AND ${purchaseRequestItems.status} <> 'completed'
    AND (starts_with(COALESCE(${purchaseRequestItems.rawData}->>'source', ''), 'ecount_purchasing_snapshot_')
      OR ${purchaseRequestItems.rawData}->>'source' = 'ecount_purchasing_replacement')
    AND ${retentionDate} IS NOT NULL AND ${retentionDate} < ${cutoff}::date
    AND NOT EXISTS (SELECT 1 FROM ${chinaWarehouseInventoryMovements}
      WHERE ${chinaWarehouseInventoryMovements.purchaseRequestItemId} = ${purchaseRequestItems.id})
  ), false)`
}

function buildAssessedPurchaseRow(input: {
  row: {
    sku: string
    productName: string
    optionName: string | null
    availableStock: number
    domesticAvailableStock: number
    chinaAvailableStock: number
  }
  previousThreeMonthOutgoing: number
  averageMonthlyOutgoing: number
  currentMonthOutgoing: number
  currentMonthOrderCount: number | null
  currentMonthLargestOrderQuantity: number | null
  oneOffCurrentMonthSpikeDetected: boolean
  specialBulkOutgoingAdjustment: PurchasingSpecialBulkOutgoingAdjustment | null
  historicalBulkAdjustment: HistoricalBulkAdjustment | null
  stableOutgoing: ReturnType<typeof calculateStableMonthlyOutgoing>
  calculation: SpikeGuardPurchaseRecommendationCalculation
  unitCostYuan: number | null
  unitCostKrw: number | null
  isNewProduct: boolean
  seasonalDemandMultiplier: number
}) {
  return {
    row: input.row,
    previousThreeMonthOutgoing: input.previousThreeMonthOutgoing,
    averageMonthlyOutgoing: input.averageMonthlyOutgoing,
    currentMonthOutgoing: input.currentMonthOutgoing,
    currentMonthOrderCount: input.currentMonthOrderCount,
    currentMonthLargestOrderQuantity: input.currentMonthLargestOrderQuantity,
    oneOffCurrentMonthSpikeDetected: input.oneOffCurrentMonthSpikeDetected,
    specialBulkOutgoingAdjustment: input.specialBulkOutgoingAdjustment,
    historicalBulkAdjustment: input.historicalBulkAdjustment,
    ...input.stableOutgoing,
    calculation: input.calculation,
    unitCostYuan: input.unitCostYuan,
    unitCostKrw: input.unitCostKrw,
    isNewProduct: input.isNewProduct,
    seasonalDemandMultiplier: input.seasonalDemandMultiplier,
    sku: input.row.sku,
    recommendedQuantity: input.calculation.recommendedQuantity,
    stockCoverageMonths: input.calculation.stockCoverageMonths,
  }
}

function estimateDomesticInboundDays(outboundDate: string | null, today: string) {
  if (!outboundDate || outboundDate > today) return null
  const millisecondsPerDay = 86_400_000
  const daysUntilArrival = 5 + (Date.parse(outboundDate) - Date.parse(today)) / millisecondsPerDay
  return Number.isInteger(daysUntilArrival) && daysUntilArrival >= 0 ? daysUntilArrival : null
}

export function calculateDomesticStockout(
  domesticStock: number,
  effectiveMonthlyOutgoing: number,
  arrivals: readonly ScheduledDomesticInbound[] = [],
) {
  if (!Number.isFinite(domesticStock) || !Number.isFinite(effectiveMonthlyOutgoing) || effectiveMonthlyOutgoing <= 0) {
    return null
  }
  const dailyOutgoing = effectiveMonthlyOutgoing / 30
  let days = Math.max(0, domesticStock) / dailyOutgoing
  for (const arrival of arrivals) {
    if (days > 7) return null
    if (arrival.daysUntilArrival > days) {
      const stockoutDays = Math.floor(days)
      return { days: stockoutDays, gapDays: arrival.daysUntilArrival - stockoutDays }
    }
    days += arrival.quantity / dailyOutgoing
  }
  return days <= 7 ? { days: Math.floor(days), gapDays: null } : null
}

function buildAutoRecommendationRawData(input: {
  item: AssessedPurchaseRow & {
    pipelineQuantity: number
    availableStockWithPipeline: number
    baseRecommendedQuantity: number
    moqAdjustedQuantity: number
    moqProductGroupName: string | null
    moqMinimumOrderQuantity: number | null
    moqRoundingUnit: number | null
    moqAddedQuantity: number
    moqStockReview: MoqStockReview | null
    nearTargetDeferred: boolean
    nearTargetShortfallQuantity: number
    nearTargetDeferThreshold: number | null
    siblingOptionBundleGroupName: string | null
    siblingOptionBundleQuantity: number | null
    siblingOptionBundleAddedQuantity: number
    fixedSetPurchase: FixedSetPurchaseBasis | null
    purchaseMinimumQuantity: number
    purchaseRoundingUnit: number
    purchaseMinimumAdjustedQuantity: number
    allocatedQuantity: number
    quantityAdjustment?: { percent: number; baselineQuantity: number }
    domesticStockout: ReturnType<typeof calculateDomesticStockout>
    domesticInboundQuantity: number
    domesticInboundCoversTarget: boolean
    firstDomesticInboundDays: number | null
  }
  targetStockMonths: number
  budgetKrw: number | null
  now: Date
  existingRawData?: Record<string, unknown>
}) {
  const firstSaleDetected = input.item.isNewProduct
    && input.item.currentMonthOutgoing > 0
    && !input.item.oneOffCurrentMonthSpikeDetected
  const existingFirstSaleAt = typeof input.existingRawData?.newProductFirstSaleDetectedAt === 'string'
    ? input.existingRawData.newProductFirstSaleDetectedAt
    : null
  const priorSnapshots = Array.isArray(input.existingRawData?.recommendationHistory)
    ? input.existingRawData.recommendationHistory.filter(isRecord).slice(-9)
    : []
  const recommendationState = input.item.allocatedQuantity > 0
    ? 'purchase_recommended'
    : input.item.nearTargetDeferred
      ? 'near_target_deferred'
    : firstSaleDetected
      ? 'new_product_first_sale'
      : 'monitoring'

  return {
    source: 'auto_purchase_recommendation',
    targetStockMonths: input.targetStockMonths,
    budgetKrw: input.budgetKrw,
    averageMonthlyOutgoing: input.item.averageMonthlyOutgoing,
    effectiveMonthlyOutgoing: input.item.effectiveMonthlyOutgoing,
    seasonalDemandMultiplier: input.item.seasonalDemandMultiplier,
    baselineMonthlyOutgoing: input.item.baselineMonthlyOutgoing,
    previousThreeMonthOutgoing: input.item.previousThreeMonthOutgoing,
    currentMonthOutgoing: input.item.currentMonthOutgoing,
    currentMonthOrderCount: input.item.currentMonthOrderCount,
    currentMonthLargestOrderQuantity: input.item.currentMonthLargestOrderQuantity,
    oneOffCurrentMonthSpikeDetected: input.item.oneOffCurrentMonthSpikeDetected,
    specialBulkOutgoingAdjustment: input.item.specialBulkOutgoingAdjustment,
    ...(input.item.historicalBulkAdjustment ? { historicalBulkAdjustment: input.item.historicalBulkAdjustment } : {}),
    salesAnomalyDetected: input.item.salesAnomalyDetected,
    salesTrend: input.item.salesTrend,
    domesticAvailableStock: input.item.row.domesticAvailableStock,
    domesticInboundQuantity: input.item.domesticInboundQuantity,
    domesticInboundCoversTarget: input.item.domesticInboundCoversTarget,
    ...(input.item.firstDomesticInboundDays === null ? {} : {
      domesticInboundDate: formatSeoulDate(new Date(input.now.getTime() + input.item.firstDomesticInboundDays * 86_400_000)),
    }),
    ...(input.item.domesticStockout ? {
      domesticStockoutDays: input.item.domesticStockout.days,
      domesticStockoutGapDays: input.item.domesticStockout.gapDays,
      domesticStockoutCalculatedOn: formatSeoulDate(input.now),
    } : {}),
    chinaAvailableStock: input.item.row.chinaAvailableStock,
    availableStock: input.item.row.availableStock,
    pipelineQuantity: input.item.pipelineQuantity,
    availableStockWithPipeline: input.item.availableStockWithPipeline,
    targetStockQuantity: input.item.calculation.targetStockQuantity,
    originalRecommendedQuantity: input.item.calculation.originalRecommendedQuantity,
    baseRecommendedQuantity: input.item.baseRecommendedQuantity,
    moqAdjustedQuantity: input.item.moqAdjustedQuantity,
    moqProductGroupName: input.item.moqProductGroupName,
    moqMinimumOrderQuantity: input.item.moqMinimumOrderQuantity,
    moqRoundingUnit: input.item.moqRoundingUnit,
    moqAddedQuantity: input.item.moqAddedQuantity,
    ...(input.item.moqStockReview ? { moqStockReview: input.item.moqStockReview } : {}),
    nearTargetDeferred: input.item.nearTargetDeferred,
    nearTargetShortfallQuantity: input.item.nearTargetShortfallQuantity,
    nearTargetDeferThreshold: input.item.nearTargetDeferThreshold,
    siblingOptionBundleGroupName: input.item.siblingOptionBundleGroupName,
    siblingOptionBundleQuantity: input.item.siblingOptionBundleQuantity,
    siblingOptionBundleAddedQuantity: input.item.siblingOptionBundleAddedQuantity,
    ...(input.item.fixedSetPurchase ? { fixedSetPurchase: input.item.fixedSetPurchase } : {}),
    purchaseMinimumQuantity: input.item.purchaseMinimumQuantity,
    purchaseRoundingUnit: input.item.purchaseRoundingUnit,
    purchaseMinimumAdjustedQuantity: input.item.purchaseMinimumAdjustedQuantity,
    spikeGuardAdjustedToMinimum: input.item.calculation.spikeGuardAdjustedToMinimum,
    allocatedQuantity: input.item.allocatedQuantity,
    ...(input.item.quantityAdjustment ? { quantityAdjustment: input.item.quantityAdjustment } : {}),
    unitCostYuan: input.item.unitCostYuan,
    unitCostKrw: input.item.unitCostKrw,
    stockCoverageMonths: input.item.calculation.stockCoverageMonths,
    recommendationState,
    evaluatedAt: input.now.toISOString(),
    newProductSource: input.item.isNewProduct ? 'sabangnet_inventory_last_50' : null,
    newProductFirstSaleDetected: firstSaleDetected,
    newProductFirstSaleDetectedAt: firstSaleDetected
      ? existingFirstSaleAt ?? input.now.toISOString()
      : null,
    recommendationHistory: [
      ...priorSnapshots,
      {
        evaluatedAt: input.now.toISOString(),
        recommendedQuantity: input.item.allocatedQuantity,
        salesTrend: input.item.salesTrend,
        currentMonthOutgoing: input.item.currentMonthOutgoing,
        averageMonthlyOutgoing: input.item.averageMonthlyOutgoing,
      },
    ],
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function applyProductGroupMoq<T extends AssessedPurchaseRow & {
  pipelineQuantity: number
  availableStockWithPipeline: number
}>(items: T[]) {
  const enriched = items.map((item) => ({
    ...item,
    baseRecommendedQuantity: item.calculation.recommendedQuantity,
    moqProductGroupName: null as string | null,
    moqMinimumOrderQuantity: null as number | null,
    moqRoundingUnit: null as number | null,
    moqAddedQuantity: 0,
    moqStockReview: null as MoqStockReview | null,
  }))

  for (const rule of PRODUCT_GROUP_MOQ_RULES) {
    const groupItems = enriched.filter((item) => rule.sku
      ? item.row.sku === rule.sku
      : item.row.productName === rule.productName)
    if (groupItems.length === 0) continue

    if (rule.reorderStockPercent !== undefined) {
      for (const item of groupItems) {
        const targetStockQuantity = item.calculation.targetStockQuantity
        if (targetStockQuantity <= 0) continue
        const stockInPercentUnits = Math.max(0, item.availableStockWithPipeline) * 100
        const deferred = stockInPercentUnits > targetStockQuantity * rule.reorderStockPercent
        item.moqStockReview = {
          reorderStockPercent: rule.reorderStockPercent,
          availableStockPercent: stockInPercentUnits / targetStockQuantity,
          deferred,
          domesticOutOfStock: item.row.domesticAvailableStock <= 0,
          pipelineQuantity: item.pipelineQuantity,
        }
        if (deferred) item.recommendedQuantity = 0
      }
    }

    const hasRecommendation = groupItems.some((item) => item.recommendedQuantity > 0)
    for (const item of groupItems) {
      if (!hasRecommendation && !item.moqStockReview?.deferred) continue
      item.moqProductGroupName = rule.productName
      item.moqMinimumOrderQuantity = rule.minimumOrderQuantity
      item.moqRoundingUnit = rule.roundingUnit
      // Keep its MOQ identity so sibling-option bundling cannot add it back.
      if (item.moqStockReview?.deferred) continue
      item.recommendedQuantity = roundUpToUnit(item.baseRecommendedQuantity, rule.roundingUnit)
      item.moqAddedQuantity = item.recommendedQuantity - item.baseRecommendedQuantity
    }
    if (!hasRecommendation) continue

    let totalQuantity = groupItems.reduce((total, item) => total + item.recommendedQuantity, 0)
    if (totalQuantity >= rule.minimumOrderQuantity) continue

    const allocationTargets = groupItems
      .filter((item) => item.recommendedQuantity > 0)
      .sort((left, right) => {
        const scoreDifference = purchaseMoqDemandScore(right) - purchaseMoqDemandScore(left)
        if (scoreDifference !== 0) return scoreDifference
        return left.row.sku.localeCompare(right.row.sku)
      })
    const targets = allocationTargets

    let targetIndex = 0
    while (totalQuantity < rule.minimumOrderQuantity && targets.length > 0) {
      const target = targets[targetIndex % targets.length]
      target.recommendedQuantity += rule.roundingUnit
      target.moqAddedQuantity += rule.roundingUnit
      totalQuantity += rule.roundingUnit
      targetIndex += 1
    }
  }

  return enriched.map((item) => ({
    ...item,
    moqAdjustedQuantity: item.recommendedQuantity,
  }))
}

function applyNearTargetDeferrals<T extends AssessedPurchaseRow & {
  pipelineQuantity: number
  availableStockWithPipeline: number
  baseRecommendedQuantity: number
  moqProductGroupName: string | null
}>(items: T[], targetStockMonths: number) {
  return items.map((item) => {
    const shortfallQuantity = Math.max(0, Math.trunc(finiteNumber(item.baseRecommendedQuantity)))
    const nearTargetDeferred = shouldDeferNearTargetPurchaseRecommendation({
      shortfallQuantity,
      effectiveMonthlyOutgoing: item.effectiveMonthlyOutgoing,
      availableStockWithPipeline: item.availableStockWithPipeline,
      targetStockMonths,
      isNewProduct: item.isNewProduct,
      hasProductGroupMoq: item.moqProductGroupName !== null,
    })
    return {
      ...item,
      nearTargetDeferred,
      nearTargetShortfallQuantity: shortfallQuantity,
      nearTargetDeferThreshold: nearTargetDeferred
        ? getNearTargetDeferShortfallThreshold(item.effectiveMonthlyOutgoing)
        : null,
      recommendedQuantity: nearTargetDeferred ? 0 : item.recommendedQuantity,
    }
  })
}

function applySiblingOptionPurchaseBundles<T extends AssessedPurchaseRow & {
  pipelineQuantity: number
  availableStockWithPipeline: number
  moqProductGroupName: string | null
  nearTargetDeferred: boolean
}>(items: T[], targetStockMonths: number) {
  const genericBundleItems = items.filter((item) => !CHAMBERT_FIXED_SET_SKUS.has(item.sku))
  const bundleSkus = getSiblingOptionBundleSkus(genericBundleItems.map((item) => ({
    sku: item.row.sku,
    productName: item.row.productName,
    isNewProduct: item.isNewProduct,
    moqProductGroupName: item.moqProductGroupName,
    recommendedQuantity: item.recommendedQuantity,
    availableStockWithPipeline: item.availableStockWithPipeline,
    averageMonthlyOutgoing: item.averageMonthlyOutgoing,
  })), targetStockMonths)

  return items.map((item) => {
    if (!bundleSkus.has(item.row.sku)) {
      return {
        ...item,
        siblingOptionBundleGroupName: null,
        siblingOptionBundleQuantity: null,
        siblingOptionBundleAddedQuantity: 0,
      }
    }

    const bundledQuantity = Math.max(
      Math.max(0, Math.trunc(finiteNumber(item.recommendedQuantity))),
      SIBLING_OPTION_BUNDLE_QUANTITY,
    )
    return {
      ...item,
      nearTargetDeferred: false,
      nearTargetDeferThreshold: null,
      recommendedQuantity: bundledQuantity,
      siblingOptionBundleGroupName: item.row.productName,
      siblingOptionBundleQuantity: SIBLING_OPTION_BUNDLE_QUANTITY,
      siblingOptionBundleAddedQuantity: bundledQuantity - item.recommendedQuantity,
    }
  })
}

function applyPurchaseMinimumQuantities<T extends {
  recommendedQuantity: number
  isNewProduct: boolean
  unitCostKrw: number | null
  siblingOptionBundleGroupName: string | null
  siblingOptionBundleQuantity: number | null
}>(items: T[]) {
  return items.map((item) => {
    const isSiblingOptionBundle = item.siblingOptionBundleGroupName !== null
      && item.siblingOptionBundleQuantity !== null
    const purchaseMinimumAdjustedQuantity = applyPurchaseMinimumQuantity(item.recommendedQuantity, {
      isNewProduct: item.isNewProduct,
      unitCostKrw: item.unitCostKrw,
      siblingOptionBundle: isSiblingOptionBundle,
    })
    const purchaseMinimumQuantity = isSiblingOptionBundle
      ? SIBLING_OPTION_BUNDLE_QUANTITY
      : item.isNewProduct
      ? item.recommendedQuantity <= 3
        ? HIGH_COST_EXISTING_PRODUCT_MINIMUM_QUANTITY
        : Math.max(1, Math.trunc(finiteNumber(item.recommendedQuantity)))
      : (item.unitCostKrw ?? 0) >= 7000
        ? HIGH_COST_EXISTING_PRODUCT_MINIMUM_QUANTITY
        : LOW_COST_OR_MISSING_COST_EXISTING_PRODUCT_MINIMUM_QUANTITY
    return {
      ...item,
      purchaseMinimumQuantity,
      purchaseRoundingUnit: item.isNewProduct ? 1 : DEFAULT_PURCHASE_ROUNDING_UNIT,
      purchaseMinimumAdjustedQuantity,
      recommendedQuantity: purchaseMinimumAdjustedQuantity,
    }
  })
}

function applyChambertSetRecommendation<T extends AssessedPurchaseRow & {
  availableStockWithPipeline: number
  baseRecommendedQuantity: number
  moqAdjustedQuantity: number
  nearTargetDeferred: boolean
  nearTargetShortfallQuantity: number
  nearTargetDeferThreshold: number | null
  siblingOptionBundleGroupName: string | null
  siblingOptionBundleQuantity: number | null
  siblingOptionBundleAddedQuantity: number
  purchaseMinimumQuantity: number
  purchaseRoundingUnit: number
  purchaseMinimumAdjustedQuantity: number
}>(items: T[], targetStockMonths: number) {
  const components = items.flatMap((item) => {
    const unitsPerSet = CHAMBERT_SET_COMPONENTS.get(item.sku)
    return unitsPerSet === undefined ? [] : [{ item, unitsPerSet }]
  })
  const reference = components.find(({ item }) => item.sku === CHAMBERT_SET_DEMAND_SKU)?.item
  if (!reference || components.length !== CHAMBERT_SET_COMPONENTS.size) {
    return items.map((item) => {
      const unitsPerSet = CHAMBERT_SET_COMPONENTS.get(item.sku)
      if (unitsPerSet === undefined) return { ...item, fixedSetPurchase: null }
      return {
        ...item,
        recommendedQuantity: 0,
        moqAdjustedQuantity: 0,
        siblingOptionBundleGroupName: null,
        siblingOptionBundleQuantity: null,
        siblingOptionBundleAddedQuantity: 0,
        purchaseMinimumAdjustedQuantity: 0,
        fixedSetPurchase: { unitsPerSet, incomplete: true } satisfies FixedSetPurchaseBasis,
      }
    })
  }

  // One reference envelope is shipped per set. The limiting component
  // determines how many sets can be filled from stock and counted pipeline.
  const availableSets = Math.min(...components.map(({ item, unitsPerSet }) => (
    Math.floor(item.availableStockWithPipeline / unitsPerSet)
  )))
  const calculation = calculatePurchaseRecommendationWithSpikeGuard({
    averageMonthlyOutgoing: reference.averageMonthlyOutgoing,
    effectiveMonthlyOutgoing: reference.effectiveMonthlyOutgoing,
    currentMonthOutgoing: reference.currentMonthOutgoing,
    availableStock: availableSets,
    targetStockMonths,
  })
  const shortfallSets = calculation.recommendedQuantity
  const nearTargetDeferred = shouldDeferNearTargetPurchaseRecommendation({
    shortfallQuantity: shortfallSets,
    effectiveMonthlyOutgoing: reference.effectiveMonthlyOutgoing,
    availableStockWithPipeline: availableSets,
    targetStockMonths,
    isNewProduct: reference.isNewProduct,
    hasProductGroupMoq: false,
  })
  const unitCostKrw = components.reduce((total, { item, unitsPerSet }) => (
    total + (item.unitCostKrw ?? 0) * unitsPerSet
  ), 0)
  const purchaseMinimumOptions = {
    isNewProduct: reference.isNewProduct,
    unitCostKrw,
  }
  const minimumSets = reference.isNewProduct && shortfallSets > 3
    ? shortfallSets
    : applyPurchaseMinimumQuantity(1, purchaseMinimumOptions)
  const recommendedSets = nearTargetDeferred ? 0 : applyPurchaseMinimumQuantity(shortfallSets, purchaseMinimumOptions)
  const roundingSets = reference.isNewProduct ? 1 : DEFAULT_PURCHASE_ROUNDING_UNIT

  return items.map((item) => {
    const unitsPerSet = CHAMBERT_SET_COMPONENTS.get(item.sku)
    if (unitsPerSet === undefined) return { ...item, fixedSetPurchase: null }
    const recommendedQuantity = recommendedSets * unitsPerSet
    return {
      ...item,
      calculation: {
        ...calculation,
        targetStockQuantity: calculation.targetStockQuantity * unitsPerSet,
        recommendedQuantity: shortfallSets * unitsPerSet,
        originalRecommendedQuantity: calculation.originalRecommendedQuantity * unitsPerSet,
      },
      stockCoverageMonths: calculation.stockCoverageMonths,
      salesTrend: reference.salesTrend,
      effectiveMonthlyOutgoing: roundToOneDecimal(reference.effectiveMonthlyOutgoing * unitsPerSet),
      baseRecommendedQuantity: shortfallSets * unitsPerSet,
      moqAdjustedQuantity: recommendedQuantity,
      nearTargetDeferred,
      nearTargetShortfallQuantity: shortfallSets * unitsPerSet,
      nearTargetDeferThreshold: nearTargetDeferred
        ? getNearTargetDeferShortfallThreshold(reference.effectiveMonthlyOutgoing) * unitsPerSet
        : null,
      // Use the existing atomic budget grouping without the generic sibling
      // minimum/rounding, which has already been replaced by set rounding.
      siblingOptionBundleGroupName: CHAMBERT_SET_BUDGET_GROUP,
      siblingOptionBundleQuantity: null,
      siblingOptionBundleAddedQuantity: 0,
      purchaseMinimumQuantity: minimumSets * unitsPerSet,
      purchaseRoundingUnit: roundingSets * unitsPerSet,
      purchaseMinimumAdjustedQuantity: recommendedQuantity,
      recommendedQuantity,
      fixedSetPurchase: {
        unitsPerSet,
        availableSets,
        targetSets: calculation.targetStockQuantity,
        recommendedSets,
        averageMonthlyOutgoingSets: reference.averageMonthlyOutgoing,
      } satisfies FixedSetPurchaseBasis,
    }
  })
}

function purchaseMoqDemandScore(item: AssessedPurchaseRow) {
  return Math.max(
    0,
    finiteNumber(item.effectiveMonthlyOutgoing),
    finiteNumber(item.averageMonthlyOutgoing),
    finiteNumber(item.currentMonthOutgoing),
  )
}

function roundUpToUnit(value: number, unit: number) {
  const safeUnit = Math.max(1, Math.trunc(finiteNumber(unit)))
  const safeValue = Math.max(0, Math.trunc(finiteNumber(value)))
  if (safeValue === 0) return 0
  return Math.ceil(safeValue / safeUnit) * safeUnit
}

function roundToPurchaseTenUnit(value: number) {
  const normalizedQuantity = Math.max(0, Math.trunc(finiteNumber(value)))
  const quotient = Math.floor(normalizedQuantity / DEFAULT_PURCHASE_ROUNDING_UNIT)
  const remainder = normalizedQuantity % DEFAULT_PURCHASE_ROUNDING_UNIT
  return (remainder >= 3 ? quotient + 1 : quotient) * DEFAULT_PURCHASE_ROUNDING_UNIT
}

function clampTargetMonths(value: number) {
  if (!Number.isFinite(value)) return 1.2
  return Math.min(12, Math.max(0.1, value))
}

function isAutoPurchaseRecommendation(rawData: unknown) {
  return typeof rawData === 'object'
    && rawData !== null
    && 'source' in rawData
    && rawData.source === 'auto_purchase_recommendation'
}

export function purchasePipelineQuantity(input: {
  status: string
  requestedQuantity: number
  actualPurchaseQuantity: number | null
  chinaReceivedQuantity: number | null
  rawData: unknown
}) {
  const outboundRequestedQuantity = readPositiveInteger(input.rawData, 'outboundRequestedQuantity')
  const outboundCompletedQuantity = readPositiveInteger(input.rawData, 'outboundCompletedQuantity')
  const quantity = input.status === 'completed'
    ? outboundCompletedQuantity
      ?? input.chinaReceivedQuantity
      ?? input.actualPurchaseQuantity
      ?? input.requestedQuantity
    : input.status === 'outbound_requested'
    ? outboundRequestedQuantity
      ?? input.chinaReceivedQuantity
      ?? input.actualPurchaseQuantity
      ?? input.requestedQuantity
    : input.status === 'china_arrived'
      ? isPendingChinaInventorySnapshot(input.rawData)
        ? readPositiveInteger(input.rawData, 'pendingChinaInventoryQuantity') ?? 0
        : 0
      : input.status === 'purchase_completed' || input.status === 'purchased' || input.status === 'inspecting'
        ? input.actualPurchaseQuantity
          ?? input.requestedQuantity
        : input.requestedQuantity

  return Math.max(0, Math.trunc(finiteNumber(quantity)))
}

export function isPendingChinaInventorySnapshot(rawData: unknown) {
  if (typeof rawData !== 'object' || rawData === null || !('pendingChinaInventorySnapshot' in rawData)) {
    return false
  }
  const value = rawData.pendingChinaInventorySnapshot
  return value === true || value === 'true'
}

function readPositiveInteger(rawData: unknown, key: string) {
  if (typeof rawData !== 'object' || rawData === null || !(key in rawData)) return null
  const value = rawData[key as keyof typeof rawData]
  const numberValue = typeof value === 'number'
    ? value
    : typeof value === 'string'
      ? Number(value)
      : Number.NaN
  if (!Number.isFinite(numberValue) || numberValue < 0) return null
  return Math.trunc(numberValue)
}

function finiteNumber(value: number) {
  return Number.isFinite(value) ? value : 0
}


function roundToOneDecimal(value: number) {
  return Math.round(value * 10) / 10
}

export function formatSeoulDate(value: Date) {
  const seoulDate = new Date(value.getTime() + 9 * 60 * 60 * 1000)
  return seoulDate.toISOString().slice(0, 10)
}

function chunks<T>(values: T[], size: number): T[][] {
  const result: T[][] = []
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size))
  return result
}
