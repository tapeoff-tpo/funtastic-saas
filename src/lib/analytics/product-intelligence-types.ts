/**
 * Types for Main Sales & Product/Inventory Intelligence Dashboard (`/analytics`).
 *
 * Strict policy:
 * - ZERO customer PII (no buyer/recipient names, phone numbers, addresses, tracking numbers)
 * - 100% real-data backed (`sales_report_*`, `outbound_reflection_lines`, `orders`/`order_items`,
 *   `inventory`, `products`, `cost_import_batch_items`, `inbound_schedules`)
 * - Multi-source unit cost fallback to prevent 0-KRW inventory illusions
 */

import type {
  ContributionGrade,
  SalesEntitySummaryItem,
  SalesOwnerEntityKey,
} from './sales-report-types'

export type ProductIntelligencePeriodKey =
  | 'latest_month'
  | 'last_3m'
  | 'annual_2026'
  | 'current_month'
  | (string & {})

export type ProductIntelligenceSection =
  | 'all'
  | 'summary'
  | 'best_products'
  | 'new_products'
  | 'dead_stock'
  | 'sku_detail'

export type UnitCostSource =
  | 'master_cost_price'
  | 'works_cost'
  | 'import_batch'
  | 'sales_report'
  | 'missing'

export type BestProductSort = 'sales' | 'profit' | 'quantity'

export type NewProductReactionStatus = 'hot' | 'steady' | 'stalled'

export type DeadStockGrade =
  | 'critical_90d'
  | 'warning_60d'
  | 'overstock_180d'
  | 'high_volume'
  | 'healthy'

export type DeadStockFilter =
  | 'all_risk'
  | 'critical_90d'
  | 'warning_60d'
  | 'overstock_180d'
  | 'high_volume'

export type DeadStockWarehouseScope = 'general_only' | 'all'

export type DeadStockReserveExclusionSource = 'default_coupang' | 'manual' | 'none'

export interface SkuChannelBreakdownItem {
  channelName: string
  channelGroup: 'B2B' | 'SPECIAL' | 'B2C'
  quantity: number
  salesKrw: number
  orderCount: number
  share: number // 0..1 by quantity (or sales when qty=0)
  color: string
}

export interface ProductIntelligencePeriodMeta {
  requestedPeriod: string
  resolvedPeriodKey: 'latest_month' | 'last_3m' | 'annual_2026' | 'current_month' | 'custom_month'
  label: string
  latestConfirmedMonth: string | null
  currentKstMonth: string
  includedMonths: string[]
  periodStart: string
  periodEnd: string
  periodDays: number
  isLiveAggregate: boolean
  availableMonths: string[]
}

export interface ProductIntelligenceKpiBand {
  confirmedSalesKrw: number
  prevPeriodSalesKrw: number | null
  salesChangeRate: number | null
  prevPeriodLabel: string | null
  pureProductSalesKrw: number
  paidShippingKrw: number
  expectedSettlementKrw: number
  grossProfitKrw: number
  grossProfitRate: number
  totalSoldQty: number
  activeSoldSkuCount: number
  entityFilter: SalesOwnerEntityKey
  entitySummary: Record<SalesOwnerEntityKey, SalesEntitySummaryItem> | null
  // Warehouse inventory valuation & dead-stock alarm
  inStockSkuCount: number
  totalStockQty: number
  totalAvailableStockQty: number
  totalInventoryValueKrw: number
  costResolvedSkuCount: number
  costMissingSkuCount: number
  deadStock90SkuCount: number
  deadStock90Qty: number
  deadStock90ValueKrw: number
  deadStock60SkuCount: number
  deadStock60Qty: number
  deadStock60ValueKrw: number
  overstock180SkuCount: number
  overstock180Qty: number
  overstock180ValueKrw: number
  totalRiskStockValueKrw: number
  recentArrivalProtectedCount: number
}

export interface BestProductRow {
  rank: number
  sku: string
  productName: string
  optionName: string | null
  contributionGrade: ContributionGrade
  quantity: number
  orderCount: number
  salesKrw: number
  netProfitKrw: number
  profitRate: number
  unitCostKrw: number | null
  costSource: UnitCostSource
  // Channel cross-analysis
  channelDataSource: 'channel_lines' | 'monthly_report_only'
  activeChannelCount: number
  topChannels: SkuChannelBreakdownItem[]
  allChannels: SkuChannelBreakdownItem[]
  top2ChannelShare: number
  // Action Badge 1: Channel Expansion
  recommendExpansion: boolean
  expansionHint: string | null
  suggestedChannels: string[]
  // Action Badge 2: Stockout Risk
  currentStockQty: number
  availableStockQty: number
  warehouseLocation: string
  warehouseZones: string[]
  dailyVelocity: number
  daysOfStockRemaining: number | null
  stockoutAlert: boolean
  stockoutLabel: string | null
  nextInboundDate: string | null
  nextInboundQty: number | null
  nextInboundTitle: string | null
}

export interface BestProductsSummary {
  totalRankedSkus: number
  expansionCandidateCount: number
  stockoutAlertCount: number
  channelBreakdownMatchedCount: number
}

export interface NewProductRow {
  sku: string
  productName: string
  optionName: string | null
  launchDate: string | null
  daysSinceLaunch: number | null
  importBatchCode: string | null
  newSourceTag: 'import_new' | 'master_created' | 'prefix_112' | 'report_flagged'
  newSourceLabel: string
  baseStockQty: number
  importedQty: number
  currentStockQty: number
  availableStockQty: number
  cumulativeSoldQty: number
  sellThroughRate: number // 0..1
  cumulativeSalesKrw: number
  cumulativeProfitKrw: number
  profitRate: number
  unitCostKrw: number | null
  costSource: UnitCostSource
  warehouseLocation: string
  soldChannels: SkuChannelBreakdownItem[]
  reactionStatus: NewProductReactionStatus
  reactionLabel: string
  reactionHint: string
}

export interface NewProductsSummary {
  windowDays: number
  skuPrefixMode: 'window' | 'prefix_112'
  totalNewSkus: number
  launchedSkuCount: number
  unlaunchedSkuCount: number
  hotCount: number
  steadyCount: number
  stalledCount: number
  totalNewSalesKrw: number
  totalNewProfitKrw: number
  avgSellThroughRate: number
}

export interface DeadStockRow {
  sku: string
  productName: string
  optionName: string | null
  grade: DeadStockGrade
  gradeLabel: string
  warehouseZones: string[]
  warehouseLocation: string
  currentStockQty: number
  availableStockQty: number
  unitCostKrw: number | null
  costSource: UnitCostSource
  tiedUpCapitalKrw: number
  sold30dQty: number
  sold60dQty: number
  sold90dQty: number
  sold365dQty: number
  lastSoldDate: string | null
  lastSoldChannel: string | null
  daysSinceLastSale: number | null
  estimatedClearanceDays: number | null
  estimatedClearanceMonths: number | null
  isRecentArrival30d: boolean
  firstImportDate: string | null
  prescriptionCode: 'b2b_bulk' | 'b2c_bundle' | 'gift_conversion' | 'monitor'
  prescriptionLabel: string
  // Coupang / dedicated reserve stock separation
  isReserveExcluded?: boolean
  reserveExclusionReason?: string | null
  reserveExclusionSource?: DeadStockReserveExclusionSource
  coupangStockQty?: number
  generalStockQty?: number
}

export interface DeadStockSummary {
  deadStockDaysThreshold: 60 | 90
  excludeRecentArrivals: boolean
  protectedRecentArrivalCount: number
  warehouseScope?: DeadStockWarehouseScope
  includeReserveExcluded?: boolean
  reserveExcludedSkuCount?: number
  reserveExcludedQty?: number
  reserveExcludedValueKrw?: number
  coupangZoneOnlySkuCount?: number
  coupangZoneStockQty?: number
  coupangZoneValueKrw?: number
  inStockSkuCount: number
  totalInventoryValueKrw: number
  costMissingSkuCount: number
  critical90Count: number
  critical90Qty: number
  critical90ValueKrw: number
  warning60Count: number
  warning60Qty: number
  warning60ValueKrw: number
  overstock180Count: number
  overstock180Qty: number
  overstock180ValueKrw: number
  highVolumeCount: number
  highVolumeValueKrw: number
  totalRiskSkuCount: number
  totalRiskQty: number
  totalRiskValueKrw: number
}

export interface SkuMonthlyTrendPoint {
  reportMonth: string
  quantity: number
  salesKrw: number
  netProfitKrw: number
  profitRate: number
}

export interface SkuIntelligenceDetail {
  sku: string
  productName: string
  optionName: string | null
  unitCostKrw: number | null
  costSource: UnitCostSource
  latestImportUnitCostKrw: number | null
  latestImportBatchCode: string | null
  warehouseZones: string[]
  warehouseLocation: string
  currentStockQty: number
  availableStockQty: number
  inventoryValueKrw: number
  dailyVelocity: number
  daysOfStockRemaining: number | null
  nextInboundDate: string | null
  nextInboundQty: number | null
  nextInboundTitle: string | null
  periodQuantity: number
  periodSalesKrw: number
  periodProfitKrw: number
  periodProfitRate: number
  sold30dQty: number
  sold60dQty: number
  sold90dQty: number
  lastSoldDate: string | null
  lastSoldChannel: string | null
  channels: SkuChannelBreakdownItem[]
  monthlyTrend: SkuMonthlyTrendPoint[]
  recommendExpansion: boolean
  suggestedChannels: string[]
  stockoutAlert: boolean
}

export interface MarketingGrowthHighlights {
  topExpansionTargets: Array<{
    sku: string
    productName: string
    salesKrw: number
    topChannel: string
    topChannelShare: number
    suggestedChannels: string[]
  }>
  topStockoutAlerts: Array<{
    sku: string
    productName: string
    availableStockQty: number
    daysOfStockRemaining: number | null
    nextInboundDate: string | null
  }>
  hotNewProducts: Array<{
    sku: string
    productName: string
    sellThroughRate: number
    cumulativeSoldQty: number
    topChannels: string[]
  }>
  stalledNewProducts: Array<{
    sku: string
    productName: string
    currentStockQty: number
    daysSinceLaunch: number | null
    reactionHint: string
  }>
  topDeadStockTargets: Array<{
    sku: string
    productName: string
    grade: DeadStockGrade
    warehouseLocation: string
    currentStockQty: number
    tiedUpCapitalKrw: number
    prescriptionLabel: string
  }>
}

export interface ProductIntelligenceResponse {
  ok: true
  generatedAt: string
  queryDurationMs: number
  period: ProductIntelligencePeriodMeta
  kpi: ProductIntelligenceKpiBand
  bestProductsSummary: BestProductsSummary
  bestProducts: BestProductRow[]
  newProductsSummary: NewProductsSummary
  newProducts: NewProductRow[]
  deadStockSummary: DeadStockSummary
  deadStock: DeadStockRow[]
  reserveExcludedDeadStock?: DeadStockRow[]
  marketingHighlights: MarketingGrowthHighlights
}
