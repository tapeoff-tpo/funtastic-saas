/**
 * Shared types for NAS 19-sheet sales report & P&L analytics dashboard (0082).
 * Strict policy: ZERO customer PII (no buyer/recipient names, phones, addresses, tracking numbers).
 */

export type SalesReportSnapshotType =
  | 'excel_report'
  | 'final_combined'
  | 'live_aggregate'
  | 'historical_summary'

export type SalesChannelGroup = 'B2B' | 'SPECIAL' | 'B2C'

export type SalesOwnerEntityKey = 'all' | 'tapeoff' | 'belload'

export type SalesReportPeriodMode = 'monthly' | 'annual'

export type SalesShippingAlertType =
  | 'center_inbound'
  | 'free_shipping_erosion'
  | 'shipping_deficit'
  | 'none'

export type ContributionGrade = 'S' | 'A' | 'B' | 'C' | 'D' | 'F' | 'N'

export type MarginAlertLevel = 'high' | 'healthy' | 'normal' | 'low' | 'negative'

export interface SalesReportChannelRowInput {
  rowOrder: number
  channelGroup: SalesChannelGroup
  salesTypeLabel: string
  siteName: string
  mallName?: string | null
  mallAccountId?: string | null
  ownerEntity?: string | null
  excludedFromSubtotal?: boolean
  generalSalesKrw: number
  alwaysEventSalesKrw: number
  eventSalesKrw: number
  paidShippingKrw: number
  confirmedSalesKrw: number
  expectedRemainingSalesKrw: number
  projectedMonthSalesKrw: number
  feeRate: number | null
  platformFeeKrw: number
  expectedSettlementKrw: number
  productCostKrw: number
  vatNetKrw: number
  parcelCount: number
  actualShippingCostKrw: number
  boxCostKrw: number
  grossProfitKrw: number
  grossProfitRate: number
  netSalesExclShippingKrw: number
  profitExclShippingKrw: number
  profitRateExclShipping: number
  otherInputVatKrw: number
  purchaseCostVatKrw: number
  salesVatKrw: number
  recent3mAvgKrw?: number | null
  vsRecent3mRatio?: number | null
  prevMonthSalesKrw?: number | null
  vsPrevMonthRatio?: number | null
  prevMonthSamePeriodKrw?: number | null
  vsPrevSamePeriodRatio?: number | null
  orderCount?: number
  activeMonths?: number
}

export interface SalesReportSkuRowInput {
  sku: string
  productName: string
  optionName?: string | null
  quantity: number
  orderCount: number
  salesKrw: number
  platformFeeKrw: number
  unitCostKrw: number | null
  latestImportUnitCostKrw?: number | null
  latestImportBatchCode?: string | null
  productCostKrw: number
  shippingAndBoxCostKrw: number
  netProfitKrw: number
  profitRate: number
  contributionShare: number
  contributionGrade: ContributionGrade
  marginAlert: MarginAlertLevel
  isNewProduct?: boolean
}

export interface SalesReportSnapshotInput {
  reportMonth: string // YYYY-MM
  snapshotKey: string
  snapshotType: SalesReportSnapshotType
  title: string
  periodStart: string // YYYY-MM-DD
  periodEnd: string // YYYY-MM-DD
  asOfDate: string // YYYY-MM-DD
  monthTotalDays: number
  progressDays: number
  generalProgressRate: number
  coupangRocketRoundsTotal: number
  coupangRocketRoundsDone: number
  coupangProgressRate: number
  isDefault?: boolean
  sourceFilename?: string | null
  confirmedSalesKrw: number
  expectedRemainingSalesKrw: number
  projectedMonthSalesKrw: number
  platformFeeKrw: number
  expectedSettlementKrw: number
  projectedSettlementKrw: number
  productCostKrw: number
  vatNetKrw: number
  salesVatKrw: number
  purchaseCostVatKrw: number
  otherInputVatKrw: number
  parcelCount: number
  paidShippingKrw: number
  actualShippingCostKrw: number
  boxCostKrw: number
  grossProfitKrw: number
  grossProfitRate: number
  projectedGrossProfitKrw: number
  salesExclShippingKrw: number
  netSalesExclShippingKrw: number
  profitExclShippingKrw: number
  profitRateExclShipping: number
  prevMonthTotalSalesKrw?: number | null
  prevMonthSamePeriodKrw?: number | null
  prev2MonthTotalSalesKrw?: number | null
  prev2MonthSamePeriodKrw?: number | null
  prevMonthNonSpecialSalesKrw?: number | null
  projectedNonSpecialSalesKrw?: number | null
  newProductSalesKrw?: number
  newProductProjectedSalesKrw?: number
  metadata?: Record<string, unknown>
  channels: SalesReportChannelRowInput[]
  skus: SalesReportSkuRowInput[]
}

export interface SalesReportMonthlyHistoryInput {
  reportMonth: string // YYYY-MM
  b2bSalesKrw: number
  specialSalesKrw: number
  b2cSalesKrw: number
  shippingSalesKrw: number
  totalSalesKrw: number
  grossProfitKrw?: number | null
  grossProfitRate?: number | null
  expectedSettlementKrw?: number | null
  source: 'excel_history' | 'excel_report' | 'final_combined' | 'live_aggregate'
  channelBreakdown?: Record<string, unknown>
}

export interface SalesGroupSubtotal {
  group: SalesChannelGroup | 'TOTAL'
  label: string
  generalSalesKrw: number
  alwaysEventSalesKrw: number
  eventSalesKrw: number
  paidShippingKrw: number
  confirmedSalesKrw: number
  expectedRemainingSalesKrw: number
  projectedMonthSalesKrw: number
  platformFeeKrw: number
  expectedSettlementKrw: number
  productCostKrw: number
  vatNetKrw: number
  parcelCount: number
  actualShippingCostKrw: number
  boxCostKrw: number
  grossProfitKrw: number
  grossProfitRate: number
  netSalesExclShippingKrw: number
  profitExclShippingKrw: number
  profitRateExclShipping: number
  salesShare: number
  profitShare: number
  orderCount: number
}

export interface SalesReportSnapshotSummary {
  id: string
  reportMonth: string
  snapshotKey: string
  snapshotType: SalesReportSnapshotType
  title: string
  periodStart: string
  periodEnd: string
  asOfDate: string
  monthTotalDays: number
  progressDays: number
  generalProgressRate: number
  coupangRocketRoundsTotal: number
  coupangRocketRoundsDone: number
  coupangProgressRate: number
  isDefault: boolean
  sourceFilename: string | null
  confirmedSalesKrw: number
  expectedRemainingSalesKrw: number
  projectedMonthSalesKrw: number
  platformFeeKrw: number
  expectedSettlementKrw: number
  projectedSettlementKrw: number
  productCostKrw: number
  vatNetKrw: number
  salesVatKrw: number
  purchaseCostVatKrw: number
  otherInputVatKrw: number
  parcelCount: number
  paidShippingKrw: number
  actualShippingCostKrw: number
  boxCostKrw: number
  grossProfitKrw: number
  grossProfitRate: number
  projectedGrossProfitKrw: number
  salesExclShippingKrw: number
  netSalesExclShippingKrw: number
  profitExclShippingKrw: number
  profitRateExclShipping: number
  prevMonthTotalSalesKrw: number | null
  prevMonthSamePeriodKrw: number | null
  prev2MonthTotalSalesKrw: number | null
  prev2MonthSamePeriodKrw: number | null
  prevMonthNonSpecialSalesKrw: number | null
  projectedNonSpecialSalesKrw: number | null
  newProductSalesKrw: number
  newProductProjectedSalesKrw: number
  metadata: Record<string, unknown>
  updatedAt: string
}

export interface SalesEntitySummaryItem {
  entity: SalesOwnerEntityKey
  label: string
  confirmedSalesKrw: number
  salesExclShippingKrw: number
  paidShippingKrw: number
  expectedSettlementKrw: number
  platformFeeKrw: number
  productCostKrw: number
  actualShippingCostKrw: number
  boxCostKrw: number
  vatNetKrw: number
  parcelCount: number
  grossProfitKrw: number
  grossProfitRate: number
  profitExclShippingKrw: number
  profitRateExclShipping: number
  netShippingPnlKrw: number
  salesShare: number
  profitShare: number
  activeChannelCount: number
  totalChannelCount: number
}

export interface SalesShippingPnlMetrics {
  pureProductSalesKrw: number
  paidShippingKrw: number
  confirmedSalesKrw: number
  parcelCount: number
  actualShippingCostKrw: number
  boxCostKrw: number
  totalLogisticsCostKrw: number
  netShippingPnlKrw: number
  avgShippingCostPerParcelKrw: number
  avgNetShippingPerParcelKrw: number
  shippingErosionRate: number
  grossProfitRate: number
  profitRateExclShipping: number
  marginDiffPctPoints: number
  marginInterpretation: string
}

export interface SalesChannelShippingAlert {
  channelKey: string
  siteName: string
  mallAccountId?: string | null
  channelGroup: SalesChannelGroup
  ownerEntity: 'tapeoff' | 'belload'
  alertType: SalesShippingAlertType
  pureProductSalesKrw: number
  paidShippingKrw: number
  actualShippingCostKrw: number
  boxCostKrw: number
  totalLogisticsCostKrw: number
  netShippingPnlKrw: number
  erosionRate: number
  grossProfitRate: number
  profitRateExclShipping: number
  badgeLabel: string
  actionHint: string | null
}

export interface SalesReportMonthlyEntityPoint {
  reportMonth: string
  snapshotKey: string
  totalSalesKrw: number
  totalProfitKrw: number
  totalProfitRate: number
  tapeoffSalesKrw: number
  tapeoffProfitKrw: number
  tapeoffProfitRate: number
  belloadSalesKrw: number
  belloadProfitKrw: number
  belloadProfitRate: number
}

export interface SalesReportDetailResponse {
  periodMode?: SalesReportPeriodMode
  reportYear?: string
  includedMonths?: string[]
  entityFilter?: SalesOwnerEntityKey
  entitySummary?: Record<SalesOwnerEntityKey, SalesEntitySummaryItem>
  shippingPnl?: SalesShippingPnlMetrics
  annualMonthlyEntitySeries?: SalesReportMonthlyEntityPoint[]
  snapshot: SalesReportSnapshotSummary
  availableSnapshotsForMonth: SalesReportSnapshotSummary[]
  availableMonths: string[]
  groupSubtotals: Record<SalesChannelGroup, SalesGroupSubtotal>
  grandTotal: SalesGroupSubtotal
  channels: SalesReportChannelRowInput[]
  skus: SalesReportSkuRowInput[]
  skuSummary: {
    totalSkus: number
    activeSkus: number
    gradeCounts: Record<ContributionGrade, number>
    negativeMarginCount: number
    lowMarginCount: number
    highMarginCount: number
    withLatestImportCostCount: number
  }
  monthlyHistory: SalesReportMonthlyHistoryInput[]
}
