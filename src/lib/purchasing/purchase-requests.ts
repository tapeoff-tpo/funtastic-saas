import { groupPurchase1688History, PURCHASE_1688_HISTORY_STATUSES, type Purchase1688HistoryEntry } from './purchase-1688-history'
import { listPurchase1688Archive, mergePurchase1688Archive, savePurchase1688History } from './purchase-1688-archive'
import { recordSsjBulkPayments } from './ssj-fund'
import { and, asc, count, desc, eq, getTableColumns, gt, ilike, inArray, ne, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  chinaWarehouseInventory,
  chinaWarehouseInventoryMovements,
  inventory,
  products,
  purchaseRequestItems,
  saasChinaInventory,
  saasChinaPurchaseLinks,
} from '@/lib/db/schema'
import {
  calculateAppliedPurchaseExchangeRateKrw,
  calculatePurchaseCosts,
  sumPurchaseCosts,
} from './purchase-costs'
import { getLatestCnyKrwReferenceRate } from '@/lib/new-products/cny-cost'
import {
  PURCHASE_DELAY_REASONS,
  PURCHASE_DELAY_TRACKING_START_DATE,
  purchaseDelayReasonToItemStatus,
  type PurchaseDelayReason,
} from './purchase-delay'
import { getSkuOutgoingMetrics, PURCHASE_URL_HEADER } from './items'
import { purchaseMasterPriceKeys, readPurchasePriceComparison, type ActualPurchasePrices } from './purchase-price-comparison'
import { CHAMBERT_FIXED_SET_SKUS, formatSeoulDate, purchasePipelineQuantity } from './purchase-recommendations'
import type { PurchaseQuantityCandidate } from './purchase-quantity-ratio'
import { getDomesticReceivedDatesByPurchaseId, getDomesticReceivedQuantitiesByPurchaseId } from './inbound-board-store'
import { getDomesticInboundScheduleLabel, getDomesticStockoutDays } from './recommendation-basis'
import {
  getProductGroupPurchaseUrgencyStatus,
  getPurchaseStockCoverageMonths,
  getUrgentPurchaseProductNames,
  type PurchaseUrgencyStatus,
} from './purchase-urgency'
import {
  type PurchasePaymentStatus,
  type PurchaseRequestStatus,
} from './purchase-request-status'
import { ensurePurchasePaymentTrackingSchema } from './purchase-payment-tracking'
import { createPurchaseInspection, inspectionSummary, purchaseInspectionInputSchema, validateInspectionCompletion, validateInspectionSave, type PurchaseInspection } from './purchase-inspection'
import { ensurePurchaseInspectionIssueSchema, getPurchaseInspectionIssues } from './purchase-inspection-issues'
import {
  ensurePurchaseFundLedgerSchema,
  reconcilePurchaseFundDebitsInTransaction,
  recordPurchaseCompletionInTransaction,
} from './purchase-fund-ledger'
import {
  ensureIgnoredPurchasingItemsTable,
  ignorePurchasingItemsInTransaction,
  purchasingItemIdentity,
  purchasingItemOrderIdentity,
  purchasingOutboundComponentIdentity,
} from './ignored-purchasing-items'
import { isUniqueSupplierOrderIdentifier } from './supplier-order-reference'
import { purchaseArrivalWarehouse, purchaseArrivalWarehouseDisplay, type PurchaseArrivalWarehouse } from './purchase-arrival-warehouse'
import { resolvePurchaseSourceWarehouses } from './purchase-source-warehouse'
import {
  adjustSaasChinaPurchaseArrivalQuantityInTransaction,
  ensureSaasChinaOutboundSchema,
  hasSaasChinaPurchaseLinkInTransaction,
  receiveSaasChinaPurchaseArrivalInTransaction,
} from './saas-china-outbound'

const CHINA_INVENTORY_WAREHOUSE_ORDER = [
  '부품관리',
  '브랜드',
  '스마일배송(개인个人1688)',
  '원재료 창고',
  '중국발생비용 (中国产生费用)',
  '중국창고',
] as const

const ACTIVE_PURCHASE_PAYMENT_STATUSES = [
  'purchased',
  'purchase_completed',
  'inspecting',
  'china_arrived',
  'outbound_requested',
] as const

const PAYMENT_FLOW_MANUALLY_COMPLETED_SOURCE = 'payment_flow_manually_completed'

export type PurchaseCostSummary = {
  itemCount: number
  totalCostYuan: number
  totalCostKrw: number
  missingYuanCostCount: number
  missingKrwCostCount: number
}

export type PurchaseReviewHistory = {
  lastPurchaseDate: string
  lastPurchaseQuantity: number
  threeMonthAverageOutgoingAtLastPurchase: number
  stageDate?: { label: '최근 발주일' | '최근 구매일' | '중국 창고 도착일' | '국내 입고일'; date: string | null }
}

export type PurchaseReviewHistoryCandidate = {
  id?: string
  sku: string
  status?: PurchaseRequestStatus
  chinaReceivedAt?: Date | null
  requestedQuantity: number
  actualPurchaseQuantity: number | null
  requestDate: string | null
  outboundExpectedDate: string | null
  rawData: Record<string, unknown>
  createdAt: Date
}

export type PurchaseReviewOperationalMetrics = {
  lastPurchaseDate: string | null
  lastPurchaseQuantity: number | null
  lastPurchaseThreeMonthAverageOutgoing: number | null
  purchaseStageDate?: PurchaseReviewHistory['stageDate']
  purchaseInProgressQuantity: number
  chinaOutboundScheduledQuantity: number
  domesticCurrentStock: number
  chinaCurrentStock: number
  currentStock: number
  currentMonthOutgoing: number
  threeMonthAverageOutgoing: number
  targetStockQuantity: number
}

export type PurchaseReviewPipelineQuantities = Pick<
  PurchaseReviewOperationalMetrics,
  'purchaseInProgressQuantity' | 'chinaOutboundScheduledQuantity'
>

export const PURCHASE_REVIEW_LIST_STATUSES = ['review', 'not_required'] as const

export type PurchaseReviewListStatus = (typeof PURCHASE_REVIEW_LIST_STATUSES)[number]

export const PURCHASE_REVIEW_LIST_STATUS_LABELS: Record<PurchaseReviewListStatus, string> = {
  review: '발주검토',
  not_required: '발주불필요',
}

export type PurchaseReviewListItem = {
  id: string | null
  reviewStatus: PurchaseReviewListStatus
  status: 'requested'
  sku: string
  productName: string
  optionName: string | null
  requestedQuantity: number
  actualPurchaseQuantity: number | null
  chinaReceivedQuantity: number | null
  rawData: Record<string, unknown>
  requestDate: string | null
  outboundExpectedDate: string | null
  purchaseManagementCode: string | null
  supplierOrderNumber: string | null
  trackingNumber: string | null
  purchaseMethod: string | null
  paymentStatus: PurchasePaymentStatus
  paymentPaidAt: Date | null
  bulkPaymentPending: boolean
  bulkPaymentDueDate: string | null
  delayReason: PurchaseDelayReason | null
  delayNote: string | null
  memo: string | null
  buyerCode: string | null
  buyerName: string | null
  managerCode: string | null
  purchaseUrl: string | null
  purchasingStatus: string | null
  purchasingStatusNote: string | null
  chinaCurrentStock: number
  costExchangeRateKrw: string | null
  specialPriceCny: string | null
  newCostCny: string | null
  unitCostYuan: number | null
  unitCostKrw: number | null
  totalCostYuan: number | null
  totalCostKrw: number | null
  purchaseReviewMetrics: PurchaseReviewOperationalMetrics | null
  purchaseReviewHistory: PurchaseReviewHistory | null
  purchaseUrgencyStatus: PurchaseUrgencyStatus | null
  purchasePriorityRank: number | null
  orderProgressLabel: string
  orderProgressStage: PurchaseRequestStatus | null
  recentOrderDate: string | null
}

type PurchaseReviewListBaseItem = Omit<
  PurchaseReviewListItem,
  'purchaseReviewMetrics' | 'purchaseReviewHistory' | 'purchaseUrgencyStatus' | 'purchasePriorityRank'
> & {
  metadata: Record<string, unknown> | null
  hasOngoingPurchase: boolean
}

export type PurchaseReviewPipelineRow = {
  sku: string
  status: PurchaseRequestStatus | string
  requestedQuantity: number
  actualPurchaseQuantity: number | null
  chinaReceivedQuantity: number | null
  rawData: Record<string, unknown>
}

export type PurchasePaymentFlowSummary = {
  total: PurchaseCostSummary
  purchaseBefore: PurchaseCostSummary
  purchaseCompleted: PurchaseCostSummary
  chinaArrived: PurchaseCostSummary
  outboundRequested: PurchaseCostSummary
  orderNumberRegistered: PurchaseCostSummary
  outstanding: PurchaseCostSummary
  bulkPending: PurchaseCostSummary
}

export const PURCHASE_PAYMENT_FLOW_VIEWS = [
  'total',
  // Kept for existing payment-flow URLs. This is the operational `purchased`
  // status, not a supplier-order-number bucket.
  'purchase_before',
  'purchase_completed',
  'china_arrived',
  'outbound_requested',
  'order_number_registered',
  'outstanding',
  'bulk_pending',
] as const

export type PurchasePaymentFlowView = (typeof PURCHASE_PAYMENT_FLOW_VIEWS)[number]

export const PURCHASE_PAYMENT_FLOW_SORTS = [
  'productName',
  'quantity',
  'unitCostYuan',
  'unitCostKrw',
  'supplierOrderNumber',
  'totalCostYuan',
  'totalCostKrw',
] as const
export type PurchasePaymentFlowSort = (typeof PURCHASE_PAYMENT_FLOW_SORTS)[number]

export const PURCHASE_PAYMENT_FLOW_VIEW_LABELS: Record<PurchasePaymentFlowView, string> = {
  total: '발주금액 총액',
  purchase_before: '발주요청',
  purchase_completed: '구매완료·검수',
  china_arrived: '중국창고도착',
  outbound_requested: '중국출고요청',
  order_number_registered: '주문서번호 등록',
  outstanding: '일반 결제대기',
  bulk_pending: '대량결제 잔금',
}

type PurchaseCostRow = {
  status: PurchaseRequestStatus
  paymentStatus?: string | null
  requestedQuantity: number
  actualPurchaseQuantity: number | null
  specialPriceCny: string | null
  newCostCny: string | null
  costExchangeRateKrw: string | null
}

export type PurchasePaymentFlowDetailItem = {
  id: string
  status: PurchaseRequestStatus
  paymentStatus: PurchasePaymentStatus
  paymentPaidAt: Date | null
  bulkPaymentPending: boolean
  bulkPaymentDueDate: string | null
  bulkPaymentDepositCny: number
  bulkPaymentDepositKrw: number
  bulkPaymentDepositPaidAt: string | null
  bulkPaymentDepositMemo: string | null
  bulkPaymentRemainingCny: number | null
  bulkPaymentRemainingKrw: number | null
  sku: string
  productName: string
  optionName: string | null
  quantity: number
  purchaseManagementCode: string | null
  supplierOrderNumber: string | null
  requestDate: string | null
  outboundExpectedDate: string | null
  unitCostYuan: number | null
  unitCostKrw: number | null
  totalCostYuan: number | null
  totalCostKrw: number | null
}

export type PurchasePaymentFlowData = {
  summary: PurchasePaymentFlowSummary
  items: PurchasePaymentFlowDetailItem[]
}

export type PurchasePaymentFlowDetailPage = {
  items: PurchasePaymentFlowDetailItem[]
}

export async function getPurchasePaymentFlowSummary(
  userId: string,
  fallbackExchangeRateKrw: number,
): Promise<PurchasePaymentFlowSummary> {
  await ensurePurchasePaymentTrackingSchema()
  const costs = purchasePaymentFlowCostSqlExpressions(fallbackExchangeRateKrw)
  const hasSupplierOrderNumber = hasSupplierOrderNumberSql()
  const summaryRows = await db
    .select({
      status: purchaseRequestItems.status,
      hasSupplierOrderNumber,
      paymentStatus: purchaseRequestItems.paymentStatus,
      bulkPaymentPending: purchaseRequestItems.bulkPaymentPending,
      itemCount: count(),
      totalCostYuan: sql<number>`COALESCE(SUM(COALESCE(${costs.totalCostYuan}, 0)), 0)`,
      totalCostKrw: sql<number>`COALESCE(SUM(COALESCE(${costs.totalCostKrw}, 0)), 0)`,
      missingYuanCostCount: sql<number>`COUNT(*) FILTER (WHERE ${costs.totalCostYuan} IS NULL)`,
      missingKrwCostCount: sql<number>`COUNT(*) FILTER (WHERE ${costs.totalCostKrw} IS NULL)`,
      bulkRemainingCostYuan: sql<number>`COALESCE(SUM(
        CASE WHEN ${purchaseRequestItems.bulkPaymentPending} IS TRUE
          THEN GREATEST(COALESCE(${costs.totalCostYuan}, 0) - COALESCE(${purchaseRequestItems.bulkPaymentDepositCny}, 0), 0)
          ELSE 0
        END
      ), 0)`,
      bulkRemainingCostKrw: sql<number>`COALESCE(SUM(
        CASE WHEN ${purchaseRequestItems.bulkPaymentPending} IS TRUE
          THEN GREATEST(COALESCE(${costs.totalCostKrw}, 0) - COALESCE(${purchaseRequestItems.bulkPaymentDepositKrw}, 0), 0)
          ELSE 0
        END
      ), 0)`,
      bulkMissingYuanCostCount: sql<number>`COUNT(*) FILTER (
        WHERE ${purchaseRequestItems.bulkPaymentPending} IS TRUE
          AND ${costs.totalCostYuan} IS NULL
      )`,
      bulkMissingKrwCostCount: sql<number>`COUNT(*) FILTER (
        WHERE ${purchaseRequestItems.bulkPaymentPending} IS TRUE
          AND ${costs.totalCostKrw} IS NULL
      )`,
    })
    .from(purchaseRequestItems)
    .leftJoin(products, and(
      eq(products.userId, purchaseRequestItems.userId),
      eq(products.internalSku, purchaseRequestItems.sku),
    ))
    .where(and(
      eq(purchaseRequestItems.userId, userId),
      inArray(purchaseRequestItems.status, [...ACTIVE_PURCHASE_PAYMENT_STATUSES]),
    ))
    .groupBy(
      purchaseRequestItems.status,
      hasSupplierOrderNumber,
      purchaseRequestItems.paymentStatus,
      purchaseRequestItems.bulkPaymentPending,
    )

  return summarizePurchasePaymentFlowGroups(summaryRows)
}

export async function getPurchasePaymentFlowData(
  userId: string,
  fallbackExchangeRateKrw: number,
): Promise<PurchasePaymentFlowData> {
  await ensurePurchasePaymentTrackingSchema()
  const rows = await db
    .select({
      id: purchaseRequestItems.id,
      status: purchaseRequestItems.status,
      paymentStatus: purchaseRequestItems.paymentStatus,
      paymentPaidAt: purchaseRequestItems.paymentPaidAt,
      bulkPaymentPending: purchaseRequestItems.bulkPaymentPending,
      bulkPaymentDueDate: purchaseRequestItems.bulkPaymentDueDate,
      bulkPaymentDepositCny: purchaseRequestItems.bulkPaymentDepositCny,
      bulkPaymentDepositKrw: purchaseRequestItems.bulkPaymentDepositKrw,
      bulkPaymentDepositPaidAt: purchaseRequestItems.bulkPaymentDepositPaidAt,
      bulkPaymentDepositMemo: purchaseRequestItems.bulkPaymentDepositMemo,
      sku: purchaseRequestItems.sku,
      productName: purchaseRequestItems.productName,
      optionName: purchaseRequestItems.optionName,
      requestedQuantity: purchaseRequestItems.requestedQuantity,
      actualPurchaseQuantity: purchaseRequestItems.actualPurchaseQuantity,
      purchaseManagementCode: purchaseRequestItems.purchaseManagementCode,
      supplierOrderNumber: purchaseRequestItems.supplierOrderNumber,
      requestDate: purchaseRequestItems.requestDate,
      outboundExpectedDate: purchaseRequestItems.outboundExpectedDate,
      specialPriceCny: sql<string | null>`NULLIF(${products.metadata}->'esa009m'->>'특가(元)', '')`,
      newCostCny: sql<string | null>`NULLIF(${products.metadata}->'esa009m'->>'신규원가(元)', '')`,
      costExchangeRateKrw: purchaseRequestItems.costExchangeRateKrw,
    })
    .from(purchaseRequestItems)
    .leftJoin(products, and(
      eq(products.userId, purchaseRequestItems.userId),
      eq(products.internalSku, purchaseRequestItems.sku),
    ))
    .where(and(
      eq(purchaseRequestItems.userId, userId),
      inArray(purchaseRequestItems.status, [...ACTIVE_PURCHASE_PAYMENT_STATUSES]),
    ))
    .orderBy(desc(purchaseRequestItems.updatedAt), desc(purchaseRequestItems.createdAt), asc(purchaseRequestItems.sku))

  const items = rows.map((row) => toPurchasePaymentFlowDetailItem(row, fallbackExchangeRateKrw))
  const summary = summarizePurchasePaymentFlowItems(items)

  return {
    summary: {
      total: summary.total,
      purchaseBefore: summary.purchase_before,
      purchaseCompleted: summary.purchase_completed,
      chinaArrived: summary.china_arrived,
      outboundRequested: summary.outbound_requested,
      orderNumberRegistered: summary.order_number_registered,
      outstanding: summary.outstanding,
      bulkPending: summary.bulk_pending,
    },
    items,
  }
}

export async function getPurchasePaymentFlowDetailPage(input: {
  userId: string
  fallbackExchangeRateKrw: number
  view: PurchasePaymentFlowView
  search?: string
  page: number
  pageSize: number
  sort: PurchasePaymentFlowSort | null | undefined
  order: 'asc' | 'desc'
}): Promise<PurchasePaymentFlowDetailPage> {
  await ensurePurchasePaymentTrackingSchema()
  const page = positiveIntegerOr(input.page, 1)
  const pageSize = Math.min(200, positiveIntegerOr(input.pageSize, 50))
  const where = paymentFlowDetailWhere(input.userId, input.view, input.search)
  const orderBy = paymentFlowDetailOrderBy(input.sort, input.order, input.fallbackExchangeRateKrw)

  const rows = await db
    .select({
      id: purchaseRequestItems.id,
      status: purchaseRequestItems.status,
      paymentStatus: purchaseRequestItems.paymentStatus,
      paymentPaidAt: purchaseRequestItems.paymentPaidAt,
      bulkPaymentPending: purchaseRequestItems.bulkPaymentPending,
      bulkPaymentDueDate: purchaseRequestItems.bulkPaymentDueDate,
      bulkPaymentDepositCny: purchaseRequestItems.bulkPaymentDepositCny,
      bulkPaymentDepositKrw: purchaseRequestItems.bulkPaymentDepositKrw,
      bulkPaymentDepositPaidAt: purchaseRequestItems.bulkPaymentDepositPaidAt,
      bulkPaymentDepositMemo: purchaseRequestItems.bulkPaymentDepositMemo,
      sku: purchaseRequestItems.sku,
      productName: purchaseRequestItems.productName,
      optionName: purchaseRequestItems.optionName,
      requestedQuantity: purchaseRequestItems.requestedQuantity,
      actualPurchaseQuantity: purchaseRequestItems.actualPurchaseQuantity,
      purchaseManagementCode: purchaseRequestItems.purchaseManagementCode,
      supplierOrderNumber: purchaseRequestItems.supplierOrderNumber,
      requestDate: purchaseRequestItems.requestDate,
      outboundExpectedDate: purchaseRequestItems.outboundExpectedDate,
      specialPriceCny: sql<string | null>`NULLIF(${products.metadata}->'esa009m'->>'특가(元)', '')`,
      newCostCny: sql<string | null>`NULLIF(${products.metadata}->'esa009m'->>'신규원가(元)', '')`,
      costExchangeRateKrw: purchaseRequestItems.costExchangeRateKrw,
    })
    .from(purchaseRequestItems)
    .leftJoin(products, and(
      eq(products.userId, purchaseRequestItems.userId),
      eq(products.internalSku, purchaseRequestItems.sku),
    ))
    .where(where)
    .orderBy(...orderBy)
    .limit(pageSize)
    .offset((page - 1) * pageSize)

  return {
    items: rows.map((row) => toPurchasePaymentFlowDetailItem(row, input.fallbackExchangeRateKrw)),
  }
}

export async function getPurchasePaymentFlowDetailCount(input: {
  userId: string
  view: PurchasePaymentFlowView
  search: string
}): Promise<number> {
  await ensurePurchasePaymentTrackingSchema()
  const [row] = await db
    .select({ itemCount: count() })
    .from(purchaseRequestItems)
    .where(paymentFlowDetailWhere(input.userId, input.view, input.search))

  return Number(row?.itemCount ?? 0)
}

export function isPurchasePaymentFlowViewItem(
  item: {
    status: PurchaseRequestStatus
    supplierOrderNumber?: string | null
    hasSupplierOrderNumber?: boolean
    paymentStatus?: string | null
    bulkPaymentPending?: boolean
  },
  view: PurchasePaymentFlowView,
) {
  const hasSupplierOrderNumber = item.hasSupplierOrderNumber
    ?? Boolean(item.supplierOrderNumber?.trim())

  if (view === 'total') return true
  if (view === 'purchase_before') return item.status === 'purchased'
  if (view === 'purchase_completed') return item.status === 'purchase_completed' || item.status === 'inspecting'
  if (view === 'china_arrived') return item.status === 'china_arrived'
  if (view === 'outbound_requested') return item.status === 'outbound_requested'
  if (view === 'order_number_registered') return hasSupplierOrderNumber
  const isPaid = item.paymentStatus === 'paid'
  if (view === 'bulk_pending') return item.bulkPaymentPending === true && !isPaid
  return !hasSupplierOrderNumber && item.bulkPaymentPending !== true && !isPaid
}

export function filterPurchasePaymentFlowItems(
  items: PurchasePaymentFlowDetailItem[],
  view: PurchasePaymentFlowView,
) {
  return items.filter((item) => isPurchasePaymentFlowViewItem(item, view))
}

export function sortPurchasePaymentFlowItems(
  items: PurchasePaymentFlowDetailItem[],
  sort: PurchasePaymentFlowSort | null | undefined,
  order: 'asc' | 'desc' = 'desc',
) {
  return items
    .map((item, index) => ({ item, index }))
    .sort((left, right) => {
      if (sort) {
        const sortDifference = comparePurchasePaymentFlowSortValues(
          purchasePaymentFlowSortValue(left.item, sort),
          purchasePaymentFlowSortValue(right.item, sort),
          order,
        )
        if (sortDifference !== 0) return sortDifference
      }

      const purchaseDateDifference = comparePurchasePaymentFlowSortValues(
        purchasePaymentFlowPurchaseDate(left.item),
        purchasePaymentFlowPurchaseDate(right.item),
        'desc',
      )
      if (purchaseDateDifference !== 0) return purchaseDateDifference

      const productDifference = comparePurchasePaymentFlowSortValues(
        left.item.productName,
        right.item.productName,
        'asc',
      )
      if (productDifference !== 0) return productDifference

      const skuDifference = comparePurchasePaymentFlowSortValues(left.item.sku, right.item.sku, 'asc')
      if (skuDifference !== 0) return skuDifference

      const optionDifference = comparePurchasePaymentFlowSortValues(left.item.optionName, right.item.optionName, 'asc')
      return optionDifference === 0 ? left.index - right.index : optionDifference
    })
    .map(({ item }) => item)
}

function purchasePaymentFlowSortValue(
  item: PurchasePaymentFlowDetailItem,
  sort: PurchasePaymentFlowSort,
) {
  switch (sort) {
    case 'productName':
      return item.productName
    case 'quantity':
      return item.quantity
    case 'unitCostYuan':
      return item.unitCostYuan
    case 'unitCostKrw':
      return item.unitCostKrw
    case 'supplierOrderNumber':
      return item.supplierOrderNumber
    case 'totalCostYuan':
      return item.totalCostYuan
    case 'totalCostKrw':
      return item.totalCostKrw
  }
}

function purchasePaymentFlowPurchaseDate(item: PurchasePaymentFlowDetailItem) {
  return item.outboundExpectedDate ?? item.requestDate
}

function comparePurchasePaymentFlowSortValues(
  left: string | number | null,
  right: string | number | null,
  order: 'asc' | 'desc',
) {
  const leftMissing = left === null || left === ''
  const rightMissing = right === null || right === ''
  if (leftMissing) return rightMissing ? 0 : 1
  if (rightMissing) return -1

  const direction = order === 'asc' ? 1 : -1
  if (typeof left === 'number' && typeof right === 'number') {
    return (left - right) * direction
  }

  return String(left).localeCompare(String(right), 'ko-KR') * direction
}

export function getPurchasePaymentFlowViewSummary(
  summary: PurchasePaymentFlowSummary,
  view: PurchasePaymentFlowView,
): PurchaseCostSummary {
  switch (view) {
    case 'purchase_before':
      return summary.purchaseBefore
    case 'purchase_completed':
      return summary.purchaseCompleted
    case 'china_arrived':
      return summary.chinaArrived
    case 'outbound_requested':
      return summary.outboundRequested
    case 'order_number_registered':
      return summary.orderNumberRegistered
    case 'outstanding':
      return summary.outstanding
    case 'bulk_pending':
      return summary.bulkPending
    default:
      return summary.total
  }
}

type PurchasePaymentFlowSummaryGroup = {
  status: PurchaseRequestStatus
  hasSupplierOrderNumber: boolean
  paymentStatus: string | null
  bulkPaymentPending: boolean
  itemCount: number | string
  totalCostYuan: number | string
  totalCostKrw: number | string
  missingYuanCostCount: number | string
  missingKrwCostCount: number | string
  bulkRemainingCostYuan: number | string
  bulkRemainingCostKrw: number | string
  bulkMissingYuanCostCount: number | string
  bulkMissingKrwCostCount: number | string
}

function summarizePurchasePaymentFlowGroups(rows: PurchasePaymentFlowSummaryGroup[]): PurchasePaymentFlowSummary {
  const summaries = Object.fromEntries(
    PURCHASE_PAYMENT_FLOW_VIEWS.map((view) => [view, emptyPurchaseCostSummary()]),
  ) as Record<PurchasePaymentFlowView, PurchaseCostSummary>

  for (const row of rows) {
    const groupSummary = {
      itemCount: wholeNumber(row.itemCount),
      totalCostYuan: finiteNumber(row.totalCostYuan),
      totalCostKrw: finiteNumber(row.totalCostKrw),
      missingYuanCostCount: wholeNumber(row.missingYuanCostCount),
      missingKrwCostCount: wholeNumber(row.missingKrwCostCount),
    }
    const bulkBalanceSummary = {
      itemCount: wholeNumber(row.itemCount),
      totalCostYuan: finiteNumber(row.bulkRemainingCostYuan),
      totalCostKrw: finiteNumber(row.bulkRemainingCostKrw),
      missingYuanCostCount: wholeNumber(row.bulkMissingYuanCostCount),
      missingKrwCostCount: wholeNumber(row.bulkMissingKrwCostCount),
    }

    for (const view of PURCHASE_PAYMENT_FLOW_VIEWS) {
      if (!isPurchasePaymentFlowViewItem(row, view)) continue
      addPurchaseCostSummary(summaries[view], view === 'bulk_pending' ? bulkBalanceSummary : groupSummary)
    }
  }

  for (const summary of Object.values(summaries)) {
    summary.totalCostYuan = Math.round(summary.totalCostYuan * 100) / 100
    summary.totalCostKrw = Math.round(summary.totalCostKrw)
  }

  return {
    total: summaries.total,
    purchaseBefore: summaries.purchase_before,
    purchaseCompleted: summaries.purchase_completed,
    chinaArrived: summaries.china_arrived,
    outboundRequested: summaries.outbound_requested,
    orderNumberRegistered: summaries.order_number_registered,
    outstanding: summaries.outstanding,
    bulkPending: summaries.bulk_pending,
  }
}

function emptyPurchaseCostSummary(): PurchaseCostSummary {
  return {
    itemCount: 0,
    totalCostYuan: 0,
    totalCostKrw: 0,
    missingYuanCostCount: 0,
    missingKrwCostCount: 0,
  }
}

function addPurchaseCostSummary(target: PurchaseCostSummary, source: PurchaseCostSummary) {
  target.itemCount += source.itemCount
  target.totalCostYuan += source.totalCostYuan
  target.totalCostKrw += source.totalCostKrw
  target.missingYuanCostCount += source.missingYuanCostCount
  target.missingKrwCostCount += source.missingKrwCostCount
}

function finiteNumber(value: number | string | null | undefined) {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

function wholeNumber(value: number | string | null | undefined) {
  return Math.max(0, Math.trunc(finiteNumber(value)))
}

function positiveIntegerOr(value: number, fallback: number) {
  if (!Number.isFinite(value)) return fallback
  return Math.max(1, Math.trunc(value))
}

function paymentFlowDetailWhere(userId: string, view: PurchasePaymentFlowView, search?: string): SQL {
  const conditions: SQL[] = [
    eq(purchaseRequestItems.userId, userId),
    inArray(purchaseRequestItems.status, [...ACTIVE_PURCHASE_PAYMENT_STATUSES]),
  ]
  const hasSupplierOrderNumber = hasSupplierOrderNumberSql()

  if (view === 'purchase_before') {
    conditions.push(eq(purchaseRequestItems.status, 'purchased'))
  } else if (view === 'purchase_completed') {
    conditions.push(inArray(purchaseRequestItems.status, ['purchase_completed', 'inspecting']))
  } else if (view === 'china_arrived') {
    conditions.push(eq(purchaseRequestItems.status, 'china_arrived'))
  } else if (view === 'outbound_requested') {
    conditions.push(eq(purchaseRequestItems.status, 'outbound_requested'))
  } else if (view === 'order_number_registered') {
    conditions.push(hasSupplierOrderNumber)
  } else if (view === 'outstanding') {
    conditions.push(sql`NOT (${hasSupplierOrderNumber})`)
    conditions.push(sql`${purchaseRequestItems.bulkPaymentPending} IS NOT TRUE`)
    conditions.push(sql`COALESCE(${purchaseRequestItems.paymentStatus}, 'pending') <> 'paid'`)
  } else if (view === 'bulk_pending') {
    conditions.push(eq(purchaseRequestItems.bulkPaymentPending, true))
    conditions.push(sql`COALESCE(${purchaseRequestItems.paymentStatus}, 'pending') <> 'paid'`)
  }

  if (search?.trim()) {
    const pattern = `%${search.trim().replace(/[\\%_]/g, '\\$&')}%`
    conditions.push(or(
      ilike(purchaseRequestItems.sku, pattern),
      ilike(purchaseRequestItems.productName, pattern),
      ilike(purchaseRequestItems.optionName, pattern),
      ilike(purchaseRequestItems.purchaseManagementCode, pattern),
      ilike(purchaseRequestItems.supplierOrderNumber, pattern),
      ilike(purchaseRequestItems.trackingNumber, pattern),
      purchaseTrackingSearchCondition(pattern),
    )!)
  }

  return and(...conditions) ?? sql`TRUE`
}

function paymentFlowDetailOrderBy(
  sort: PurchasePaymentFlowSort | null | undefined,
  order: 'asc' | 'desc',
  fallbackExchangeRateKrw: number,
): SQL[] {
  const groupedOrder = paymentFlowGroupedOrderBy()
  if (!sort) return groupedOrder

  const costs = purchasePaymentFlowCostSqlExpressions(fallbackExchangeRateKrw)
  const sortExpression = (() => {
    switch (sort) {
      case 'productName':
        return purchaseRequestItems.productName
      case 'quantity':
        return costs.quantity
      case 'unitCostYuan':
        return costs.unitCostYuan
      case 'unitCostKrw':
        return costs.unitCostKrw
      case 'supplierOrderNumber':
        return normalizedSupplierOrderNumberSql()
      case 'totalCostYuan':
        return costs.totalCostYuan
      case 'totalCostKrw':
        return costs.totalCostKrw
    }
  })()

  const primaryOrder = order === 'asc'
    ? sql`${sortExpression} ASC NULLS LAST`
    : sql`${sortExpression} DESC NULLS LAST`

  return [primaryOrder, ...groupedOrder]
}

function paymentFlowGroupedOrderBy(): SQL[] {
  return [
    sql`${paymentFlowPurchaseDateSql()} DESC NULLS LAST`,
    asc(purchaseRequestItems.productName),
    asc(purchaseRequestItems.sku),
    asc(purchaseRequestItems.optionName),
    asc(purchaseRequestItems.id),
  ]
}

function paymentFlowPurchaseDateSql() {
  return sql<string>`COALESCE(${purchaseRequestItems.outboundExpectedDate}, ${purchaseRequestItems.requestDate})`
}

function hasSupplierOrderNumberSql() {
  return sql<boolean>`${normalizedSupplierOrderNumberSql()} IS NOT NULL`
}

function normalizedSupplierOrderNumberSql() {
  return sql<string | null>`NULLIF(BTRIM(COALESCE(${purchaseRequestItems.supplierOrderNumber}, '')), '')`
}

function purchasePaymentFlowCostSqlExpressions(fallbackExchangeRateKrw: number) {
  const specialPriceCny = productMetadataCostCnySql('특가(元)')
  const newCostCny = productMetadataCostCnySql('신규원가(元)')
  const unitCostYuan = sql<number>`CASE
    WHEN ${specialPriceCny} > 0 THEN ${specialPriceCny}
    WHEN ${newCostCny} > 0 THEN ${newCostCny}
    ELSE NULL
  END`
  const quantity = sql<number>`GREATEST(0, COALESCE(
    ${purchaseRequestItems.actualPurchaseQuantity},
    ${purchaseRequestItems.requestedQuantity}
  ))`
  const baseExchangeRateKrw = sql<number>`COALESCE(
    ${purchaseRequestItems.costExchangeRateKrw},
    ${Number.isFinite(fallbackExchangeRateKrw) ? fallbackExchangeRateKrw : 0}
  )`
  const appliedExchangeRateKrw = sql<number>`CASE
    WHEN ${baseExchangeRateKrw} <= 0 THEN NULL
    ELSE ROUND(${baseExchangeRateKrw} * 1.05, 4)
  END`

  return {
    quantity,
    unitCostYuan,
    unitCostKrw: sql<number>`CASE
      WHEN ${unitCostYuan} IS NULL OR ${appliedExchangeRateKrw} IS NULL THEN NULL
      ELSE ROUND(${unitCostYuan} * ${appliedExchangeRateKrw})
    END`,
    totalCostYuan: sql<number>`CASE
      WHEN ${unitCostYuan} IS NULL THEN NULL
      ELSE ${unitCostYuan} * ${quantity}
    END`,
    totalCostKrw: sql<number>`CASE
      WHEN ${unitCostYuan} IS NULL OR ${appliedExchangeRateKrw} IS NULL THEN NULL
      ELSE ROUND(${unitCostYuan} * ${quantity} * ${appliedExchangeRateKrw})
    END`,
  }
}

function productMetadataCostCnySql(field: '특가(元)' | '신규원가(元)') {
  const numericText = sql<string>`regexp_replace(
    COALESCE(${products.metadata}->'esa009m'->>${field}, ''),
    '[^0-9.-]',
    '',
    'g'
  )`
  return sql<number>`CASE
    WHEN ${numericText} ~ '^-?([0-9]+(\\.[0-9]*)?|\\.[0-9]+)$' THEN ${numericText}::numeric
    ELSE NULL
  END`
}

function summarizePurchaseCosts(rows: PurchaseCostRow[], fallbackExchangeRateKrw?: number): PurchaseCostSummary {
  return {
    itemCount: rows.length,
    ...sumPurchaseCosts(rows.map((row) => ({
      requestedQuantity: purchaseCostQuantity(row),
      specialPriceCny: row.specialPriceCny,
      newCostCny: row.newCostCny,
      exchangeRateKrw: row.costExchangeRateKrw ?? fallbackExchangeRateKrw,
    }))),
  }
}

function calculatePurchaseCost(row: PurchaseCostRow, fallbackExchangeRateKrw?: number) {
  return calculatePurchaseCosts({
    requestedQuantity: purchaseCostQuantity(row),
    specialPriceCny: row.specialPriceCny,
    newCostCny: row.newCostCny,
    exchangeRateKrw: row.costExchangeRateKrw ?? fallbackExchangeRateKrw,
  })
}

type PurchasePaymentFlowSourceRow = PurchaseCostRow & {
  id: string
  paymentStatus: string | null
  paymentPaidAt: Date | null
  bulkPaymentPending: boolean
  bulkPaymentDueDate: string | null
  bulkPaymentDepositCny: string | number | null
  bulkPaymentDepositKrw: string | number | null
  bulkPaymentDepositPaidAt: string | null
  bulkPaymentDepositMemo: string | null
  sku: string
  productName: string
  optionName: string | null
  purchaseManagementCode: string | null
  supplierOrderNumber: string | null
  requestDate: string | null
  outboundExpectedDate: string | null
}

function toPurchasePaymentFlowDetailItem(
  row: PurchasePaymentFlowSourceRow,
  fallbackExchangeRateKrw: number,
): PurchasePaymentFlowDetailItem {
  const costs = calculatePurchaseCost(row, fallbackExchangeRateKrw)
  const paymentBalance = calculateBulkPaymentBalance({
    totalCostYuan: costs.totalCostYuan,
    totalCostKrw: costs.totalCostKrw,
    bulkPaymentDepositCny: row.bulkPaymentDepositCny,
    bulkPaymentDepositKrw: row.bulkPaymentDepositKrw,
  })

  return {
    id: row.id,
    status: row.status,
    paymentStatus: normalizePaymentStatus(row.paymentStatus),
    paymentPaidAt: row.paymentPaidAt,
    bulkPaymentPending: row.bulkPaymentPending,
    bulkPaymentDueDate: row.bulkPaymentDueDate,
    bulkPaymentDepositCny: paymentBalance.depositCny,
    bulkPaymentDepositKrw: paymentBalance.depositKrw,
    bulkPaymentDepositPaidAt: row.bulkPaymentDepositPaidAt,
    bulkPaymentDepositMemo: row.bulkPaymentDepositMemo,
    bulkPaymentRemainingCny: paymentBalance.remainingCny,
    bulkPaymentRemainingKrw: paymentBalance.remainingKrw,
    sku: row.sku,
    productName: row.productName,
    optionName: row.optionName,
    quantity: purchaseCostQuantity(row),
    purchaseManagementCode: row.purchaseManagementCode,
    supplierOrderNumber: row.supplierOrderNumber,
    requestDate: row.requestDate,
    outboundExpectedDate: row.outboundExpectedDate,
    ...costs,
  }
}

export function calculateBulkPaymentBalance(input: {
  totalCostYuan: number | null
  totalCostKrw: number | null
  bulkPaymentDepositCny: string | number | null | undefined
  bulkPaymentDepositKrw: string | number | null | undefined
}) {
  const depositCny = nonNegativeMoney(input.bulkPaymentDepositCny)
  const depositKrw = nonNegativeMoney(input.bulkPaymentDepositKrw)

  return {
    depositCny,
    depositKrw,
    remainingCny: input.totalCostYuan === null
      ? null
      : roundMoney(Math.max(0, input.totalCostYuan - depositCny)),
    remainingKrw: input.totalCostKrw === null
      ? null
      : Math.round(Math.max(0, input.totalCostKrw - depositKrw)),
  }
}

function summarizePurchasePaymentFlowItems(items: PurchasePaymentFlowDetailItem[]) {
  const summaries = Object.fromEntries(
    PURCHASE_PAYMENT_FLOW_VIEWS.map((view) => [view, emptyPurchaseCostSummary()]),
  ) as Record<PurchasePaymentFlowView, PurchaseCostSummary>

  for (const item of items) {
    for (const view of PURCHASE_PAYMENT_FLOW_VIEWS) {
      if (!isPurchasePaymentFlowViewItem(item, view)) continue
      const isBulkBalance = view === 'bulk_pending'
      addPurchaseCostSummary(summaries[view], {
        itemCount: 1,
        totalCostYuan: isBulkBalance ? (item.bulkPaymentRemainingCny ?? 0) : (item.totalCostYuan ?? 0),
        totalCostKrw: isBulkBalance ? (item.bulkPaymentRemainingKrw ?? 0) : (item.totalCostKrw ?? 0),
        missingYuanCostCount: (isBulkBalance ? item.bulkPaymentRemainingCny : item.totalCostYuan) === null ? 1 : 0,
        missingKrwCostCount: (isBulkBalance ? item.bulkPaymentRemainingKrw : item.totalCostKrw) === null ? 1 : 0,
      })
    }
  }

  for (const summary of Object.values(summaries)) {
    summary.totalCostYuan = roundMoney(summary.totalCostYuan)
    summary.totalCostKrw = Math.round(summary.totalCostKrw)
  }

  return summaries
}

function purchaseCostQuantity(item: Pick<PurchaseCostRow, 'requestedQuantity' | 'actualPurchaseQuantity'>) {
  return item.actualPurchaseQuantity ?? item.requestedQuantity
}

function nonNegativeMoney(value: string | number | null | undefined) {
  const number = Number(typeof value === 'string' ? value.replace(/,/g, '') : value ?? 0)
  return Number.isFinite(number) && number > 0 ? roundMoney(number) : 0
}

function roundMoney(value: number) {
  return Math.round(value * 100) / 100
}

function normalizePaymentStatus(value: string | null | undefined): PurchasePaymentStatus {
  if (value === 'paid' || value === 'before_outbound') return value
  return 'pending'
}

function normalizePurchaseDelayReason(value: string | null | undefined): PurchaseDelayReason | null {
  return PURCHASE_DELAY_REASONS.includes(value as PurchaseDelayReason)
    ? value as PurchaseDelayReason
    : null
}

export async function getPurchaseRequests(input: {
  userId: string
  status?: PurchaseRequestStatus
  overdueOnly?: boolean
  search?: string
  page?: number
  pageSize?: number
  sort?: string
  order?: string
  /** Completed-outbound date groups selected in the list filter. */
  outboundDates?: readonly string[]
  exchangeRateKrw?: number
  includeSaasArrival?: boolean
  arrivalWarehouse?: PurchaseArrivalWarehouse
  includeMatchingIds?: boolean
}) {
  await Promise.all([
    ensurePurchasePaymentTrackingSchema(),
    ensurePurchaseInspectionIssueSchema(),
  ])
  if (input.includeSaasArrival) await ensureSaasChinaOutboundSchema()
  const page = input.page ?? 1
  const pageSize = input.pageSize ?? 50
  const conditions: SQL[] = [eq(purchaseRequestItems.userId, input.userId)]

  if (input.overdueOnly) {
    if (input.status === 'purchased') {
      conditions.push(eq(purchaseRequestItems.status, 'purchased'))
      conditions.push(sql`${purchaseRequestItems.requestDate} IS NOT NULL`)
      conditions.push(sql`${purchaseRequestItems.requestDate} >= ${PURCHASE_DELAY_TRACKING_START_DATE}::date`)
      conditions.push(sql`${purchaseRequestItems.requestDate} <= CURRENT_DATE - INTERVAL '7 days'`)
    } else if (input.status === 'purchase_completed') {
      conditions.push(inArray(purchaseRequestItems.status, ['purchase_completed', 'inspecting']))
      conditions.push(sql`${purchaseRequestItems.outboundExpectedDate} IS NOT NULL`)
      conditions.push(sql`${purchaseRequestItems.outboundExpectedDate} <= CURRENT_DATE - INTERVAL '7 days'`)
    } else {
      conditions.push(or(
        and(
          eq(purchaseRequestItems.status, 'purchased'),
          sql`${purchaseRequestItems.requestDate} IS NOT NULL`,
          sql`${purchaseRequestItems.requestDate} >= ${PURCHASE_DELAY_TRACKING_START_DATE}::date`,
          sql`${purchaseRequestItems.requestDate} <= CURRENT_DATE - INTERVAL '7 days'`,
        ),
        and(
          inArray(purchaseRequestItems.status, ['purchase_completed', 'inspecting']),
          sql`${purchaseRequestItems.outboundExpectedDate} IS NOT NULL`,
          sql`${purchaseRequestItems.outboundExpectedDate} <= CURRENT_DATE - INTERVAL '7 days'`,
        ),
      )!)
    }
  } else if (input.status) {
    conditions.push(eq(purchaseRequestItems.status, input.status))
    if (input.status === 'requested') {
      conditions.push(gt(purchaseRequestItems.requestedQuantity, 0))
    }
  }
  if (input.status === 'completed' && input.outboundDates?.length) {
    conditions.push(inArray(
      purchaseRequestItems.outboundExpectedDate,
      [...new Set(input.outboundDates)],
    ))
  }
  if (input.search) {
    const pattern = `%${input.search}%`
    conditions.push(or(
      ilike(purchaseRequestItems.sku, pattern),
      ilike(purchaseRequestItems.productName, pattern),
      ilike(purchaseRequestItems.optionName, pattern),
      ilike(purchaseRequestItems.purchaseManagementCode, pattern),
      ilike(purchaseRequestItems.supplierOrderNumber, pattern),
      purchaseTrackingSearchCondition(pattern),
    )!)
  }

  // Keep the correlated query nested so Drizzle retains table qualifiers
  // when the outer warehouse-filter query selects from only one table.
  const arrivalInventoryWarehouse = input.includeSaasArrival ? sql<string | null>`(${sql`
    SELECT ${saasChinaInventory.warehouseCode}
    FROM ${saasChinaPurchaseLinks} JOIN ${saasChinaInventory}
      ON ${saasChinaInventory.id} = ${saasChinaPurchaseLinks.inventoryId}
      AND ${saasChinaInventory.userId} = ${saasChinaPurchaseLinks.userId}
    WHERE ${saasChinaPurchaseLinks.userId} = ${purchaseRequestItems.userId}
      AND ${saasChinaPurchaseLinks.purchaseRequestItemId} = ${purchaseRequestItems.id}
  `})` : sql<string | null>`NULL`
  if (input.arrivalWarehouse) {
    const candidates = await db.select({
      id: purchaseRequestItems.id,
      status: purchaseRequestItems.status,
      sku: purchaseRequestItems.sku,
      purchaseManagementCode: purchaseRequestItems.purchaseManagementCode,
      supplierOrderNumber: purchaseRequestItems.supplierOrderNumber,
      inboundWarehouseCode: purchaseRequestItems.inboundWarehouseCode,
      rawData: purchaseRequestItems.rawData,
      arrivalInventoryWarehouse,
    }).from(purchaseRequestItems).where(and(...conditions))
    const sourceWarehouses = input.includeSaasArrival
      ? new Map<string, string>()
      : await resolvePurchaseSourceWarehouses(input.userId, candidates)
    const ids = candidates.filter((item) => {
      const warehouse = item.arrivalInventoryWarehouse ?? purchaseArrivalWarehouseDisplay(
        item.rawData, item.inboundWarehouseCode, sourceWarehouses.get(item.id),
      )
      return (warehouse === '쿠팡' ? '쿠팡창고' : warehouse) === input.arrivalWarehouse
    }).map((item) => item.id)
    conditions.push(sql`${purchaseRequestItems.id} IN (
      SELECT warehouse_item.id::uuid
      FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) AS warehouse_item(id)
    )`)
  }

  const where = and(...conditions)
  const orderBy = purchaseRequestOrderBy(input.sort, input.order, input.exchangeRateKrw)
  const overduePurchaseRequestConditions: SQL[] = [
    eq(purchaseRequestItems.userId, input.userId),
    eq(purchaseRequestItems.status, 'purchased'),
    sql`${purchaseRequestItems.requestDate} IS NOT NULL`,
    sql`${purchaseRequestItems.requestDate} >= ${PURCHASE_DELAY_TRACKING_START_DATE}::date`,
    sql`${purchaseRequestItems.requestDate} <= CURRENT_DATE - INTERVAL '7 days'`,
  ]
  const overduePurchaseCompletedConditions: SQL[] = [
    eq(purchaseRequestItems.userId, input.userId),
    inArray(purchaseRequestItems.status, ['purchase_completed', 'inspecting']),
    sql`${purchaseRequestItems.outboundExpectedDate} IS NOT NULL`,
    sql`${purchaseRequestItems.outboundExpectedDate} <= CURRENT_DATE - INTERVAL '7 days'`,
  ]
  if (input.search) {
    const pattern = `%${input.search}%`
    const searchCondition = or(
      ilike(purchaseRequestItems.sku, pattern),
      ilike(purchaseRequestItems.productName, pattern),
      ilike(purchaseRequestItems.optionName, pattern),
      ilike(purchaseRequestItems.purchaseManagementCode, pattern),
      ilike(purchaseRequestItems.supplierOrderNumber, pattern),
      purchaseTrackingSearchCondition(pattern),
    )!
    overduePurchaseRequestConditions.push(searchCondition)
    overduePurchaseCompletedConditions.push(searchCondition)
  }
  const overduePurchaseRequestWhere = and(...overduePurchaseRequestConditions)
  const overduePurchaseCompletedWhere = and(...overduePurchaseCompletedConditions)
  const chinaCurrentStock = sql<number>`(
    SELECT COALESCE(SUM(${chinaWarehouseInventory.availableQuantity}), 0)::int
    FROM ${chinaWarehouseInventory}
    WHERE ${chinaWarehouseInventory.userId} = ${purchaseRequestItems.userId}
      AND ${chinaWarehouseInventory.sku} = ${purchaseRequestItems.sku}
  )`
  const [items, [{ total }], statusCounts, costRows] = await Promise.all([
    db
      .select({
        ...getTableColumns(purchaseRequestItems),
        specialPriceCny: sql<string | null>`NULLIF(${products.metadata}->'esa009m'->>'특가(元)', '')`,
        newCostCny: sql<string | null>`NULLIF(${products.metadata}->'esa009m'->>'신규원가(元)', '')`,
        masterPurchasePriceCny: sql<string | null>`${products.metadata}->'esa009m'->>${purchaseMasterPriceKeys.unitPrice}`,
        masterPurchaseShippingCny: sql<string | null>`${products.metadata}->'esa009m'->>${purchaseMasterPriceKeys.shipping}`,
        arrivalInventoryId: input.includeSaasArrival ? sql<string | null>`(
          SELECT ${saasChinaPurchaseLinks.inventoryId}
          FROM ${saasChinaPurchaseLinks}
          WHERE ${saasChinaPurchaseLinks.userId} = ${purchaseRequestItems.userId}
            AND ${saasChinaPurchaseLinks.purchaseRequestItemId} = ${purchaseRequestItems.id}
        )` : sql<string | null>`NULL`,
        arrivalInventoryWarehouse,
        purchaseUrl: sql<string | null>`COALESCE(
          CASE WHEN ${purchaseRequestItems.rawData}->'purchaseUrlLookup'->>'orderNumber' = ${purchaseRequestItems.supplierOrderNumber}
            THEN NULLIF(BTRIM(${purchaseRequestItems.rawData}->'purchaseUrlLookup'->>'resolvedUrl'), '') END,
          NULLIF(BTRIM(${purchaseRequestItems.rawData}->'productWorkflow'->>'purchaseUrl'), ''),
          NULLIF(BTRIM(${products.metadata}->'esa009m'->>${PURCHASE_URL_HEADER}), '')
        )`,
        purchasingStatus: products.purchasingStatus,
        purchasingStatusNote: products.purchasingStatusNote,
        chinaCurrentStock,
        inspectionIssueCount: sql<number>`(
          SELECT COUNT(*)::int
          FROM purchase_inspection_issues issue
          WHERE issue.user_id = ${purchaseRequestItems.userId}
            AND issue.purchase_request_item_id = ${purchaseRequestItems.id}
        )`,
      })
      .from(purchaseRequestItems)
      .leftJoin(products, and(
        eq(products.userId, purchaseRequestItems.userId),
        eq(products.internalSku, purchaseRequestItems.sku),
      ))
      .where(where)
      .orderBy(...orderBy)
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ total: count() }).from(purchaseRequestItems).where(where),
    db
      .select({
        status: purchaseRequestItems.status,
        total: count(),
        // Keep global status badges and search-scoped delay badges in one scan.
        // Search belongs inside FILTER so it cannot narrow the status totals.
        overduePurchaseRequestCount: sql<number>`COUNT(*) FILTER (WHERE ${overduePurchaseRequestWhere})::int`,
        overduePurchaseCompletedCount: sql<number>`COUNT(*) FILTER (WHERE ${overduePurchaseCompletedWhere})::int`,
      })
      .from(purchaseRequestItems)
      .where(and(
        eq(purchaseRequestItems.userId, input.userId),
        or(
          ne(purchaseRequestItems.status, 'requested'),
          gt(purchaseRequestItems.requestedQuantity, 0),
        ),
      ))
      .groupBy(purchaseRequestItems.status),
    db
      .select({
        id: purchaseRequestItems.id,
        status: purchaseRequestItems.status,
        sku: purchaseRequestItems.sku,
        productName: purchaseRequestItems.productName,
        requestedQuantity: purchaseRequestItems.requestedQuantity,
        actualPurchaseQuantity: purchaseRequestItems.actualPurchaseQuantity,
        specialPriceCny: sql<string | null>`NULLIF(${products.metadata}->'esa009m'->>'특가(元)', '')`,
        newCostCny: sql<string | null>`NULLIF(${products.metadata}->'esa009m'->>'신규원가(元)', '')`,
        costExchangeRateKrw: purchaseRequestItems.costExchangeRateKrw,
      })
      .from(purchaseRequestItems)
      .leftJoin(products, and(
        eq(products.userId, purchaseRequestItems.userId),
        eq(products.internalSku, purchaseRequestItems.sku),
      ))
      .where(where),
  ])
  const overduePurchaseRequestCount = statusCounts.reduce((total, row) => total + row.overduePurchaseRequestCount, 0)
  const overduePurchaseCompletedCount = statusCounts.reduce((total, row) => total + row.overduePurchaseCompletedCount, 0)
  const pricedItems = items.map((item) => ({
    ...item,
    ...calculatePurchaseCosts({
      requestedQuantity: purchaseCostQuantity(item),
      specialPriceCny: item.specialPriceCny,
      newCostCny: item.newCostCny,
      exchangeRateKrw: item.costExchangeRateKrw ?? input.exchangeRateKrw,
    }),
  }))
  const purchaseReviewMetricsBySku = input.status === 'requested'
    ? await getPurchaseReviewOperationalMetricsBySku({
      userId: input.userId,
      skus: pricedItems.map((item) => item.sku),
    })
    : new Map<string, PurchaseReviewOperationalMetrics>()
  const urgentProductNames = getUrgentPurchaseProductNames(pricedItems)
  const missingCostItems = costRows
    .map((row) => ({ row, costs: calculatePurchaseCost(row, input.exchangeRateKrw) }))
    .filter(({ costs }) => costs.unitCostYuan === null || costs.unitCostKrw === null)
    .map(({ row, costs }) => ({
      sku: row.sku,
      productName: row.productName,
      missingYuan: costs.unitCostYuan === null,
      missingKrw: costs.unitCostKrw === null,
    }))

  return {
    items: pricedItems.map((item) => ({
      ...item,
      reviewStatus: item.status === 'requested'
        ? item.requestedQuantity > 0 ? 'review' as const : 'not_required' as const
        : null,
      purchaseReviewMetrics: purchaseReviewMetricsBySku.get(item.sku) ?? null,
      purchaseReviewHistory: purchaseReviewHistoryFromMetrics(purchaseReviewMetricsBySku.get(item.sku)),
      purchaseUrgencyStatus: item.status === 'requested' || item.status === 'purchased'
        ? getProductGroupPurchaseUrgencyStatus({
          sku: item.sku,
          productName: item.productName,
          urgentProductNames,
        })
        : null,
    })),
    total,
    matchingIds: input.includeMatchingIds ? [...new Set(costRows.map((row) => row.id))] : undefined,
    costTotals: summarizePurchaseCosts(costRows, input.exchangeRateKrw),
    missingCostItems,
    overduePurchasedCount: overduePurchaseCompletedCount,
    overduePurchaseRequestCount,
    overduePurchaseCompletedCount,
    overdueTotalCount: overduePurchaseRequestCount + overduePurchaseCompletedCount,
    statusCounts: Object.fromEntries(statusCounts.map((row) => [row.status, row.total])) as Partial<Record<PurchaseRequestStatus, number>>,
    reviewStatusCounts: {
      review: statusCounts.find((row) => row.status === 'requested')?.total ?? 0,
      not_required: 0,
    } satisfies Record<PurchaseReviewListStatus, number>,
  }
}

/**
 * Builds the purchase-review list from the item master instead of creating
 * zero-quantity purchase rows. This keeps the operational purchase workflow
 * unchanged while making every managed SKU visible for review and export.
 */
export async function getPurchaseReviewList(input: {
  userId: string
  search?: string
  statuses?: readonly PurchaseReviewListStatus[]
  stockoutOnly?: boolean
  page?: number
  pageSize?: number
  sort?: string
  order?: string
  exchangeRateKrw?: number
  targetStockMonths?: number
}) {
  await ensurePurchasePaymentTrackingSchema()
  const page = input.page ?? 1
  const pageSize = input.pageSize ?? 50
  const optionName = sql<string | null>`NULLIF(BTRIM(COALESCE(${products.metadata}->'esa009m'->>'규격정보', '')), '')`
  const normalizedSearch = input.search?.trim().toLocaleLowerCase('ko-KR') ?? ''
  const includeFullRawData = normalizedSearch.length > 0
  const [productRows, requestedRows, ongoingPurchaseRows] = await Promise.all([
    db.select({
      sku: products.internalSku,
      productName: products.name,
      optionName,
      // WORKS 원본 전체는 검색할 때만 필요하다. 기본 목록 조회에서는 수천 건의
      // 큰 JSON을 전송하지 않아 발주검토 첫 화면을 가볍게 유지한다.
      metadata: normalizedSearch
        ? products.metadata
        : sql<Record<string, unknown> | null>`NULL::jsonb`,
      specialPriceCny: sql<string | null>`NULLIF(${products.metadata}->'esa009m'->>'특가(元)', '')`,
      newCostCny: sql<string | null>`NULLIF(${products.metadata}->'esa009m'->>'신규원가(元)', '')`,
      purchaseUrl: sql<string | null>`NULLIF(BTRIM(COALESCE(${products.metadata}->'esa009m'->>${PURCHASE_URL_HEADER}, '')), '')`,
      purchasingStatus: products.purchasingStatus,
      purchasingStatusNote: products.purchasingStatusNote,
    }).from(products).where(and(
      eq(products.userId, input.userId),
      sql`${products.metadata}->'esa009m' IS NOT NULL`,
    )).orderBy(asc(products.internalSku)),
    db.select({
      id: purchaseRequestItems.id,
      sku: purchaseRequestItems.sku,
      productName: purchaseRequestItems.productName,
      optionName: purchaseRequestItems.optionName,
      requestedQuantity: purchaseRequestItems.requestedQuantity,
      actualPurchaseQuantity: purchaseRequestItems.actualPurchaseQuantity,
      chinaReceivedQuantity: purchaseRequestItems.chinaReceivedQuantity,
      requestDate: purchaseRequestItems.requestDate,
      outboundExpectedDate: purchaseRequestItems.outboundExpectedDate,
      purchaseManagementCode: purchaseRequestItems.purchaseManagementCode,
      supplierOrderNumber: purchaseRequestItems.supplierOrderNumber,
      trackingNumber: purchaseRequestItems.trackingNumber,
      purchaseMethod: purchaseRequestItems.purchaseMethod,
      paymentStatus: purchaseRequestItems.paymentStatus,
      paymentPaidAt: purchaseRequestItems.paymentPaidAt,
      bulkPaymentPending: purchaseRequestItems.bulkPaymentPending,
      bulkPaymentDueDate: purchaseRequestItems.bulkPaymentDueDate,
      delayReason: purchaseRequestItems.delayReason,
      delayNote: purchaseRequestItems.delayNote,
      memo: purchaseRequestItems.memo,
      buyerCode: purchaseRequestItems.buyerCode,
      buyerName: purchaseRequestItems.buyerName,
      managerCode: purchaseRequestItems.managerCode,
      costExchangeRateKrw: purchaseRequestItems.costExchangeRateKrw,
      updatedAt: purchaseRequestItems.updatedAt,
      createdAt: purchaseRequestItems.createdAt,
      // Full raw source rows can be large. They are needed for a text search
      // and for the 10~200 visible rows, not for every review-row calculation.
      rawData: includeFullRawData
        ? purchaseRequestItems.rawData
        : sql<Record<string, unknown>>`'{}'::jsonb`,
      rawDataSource: sql<string | null>`NULLIF(${purchaseRequestItems.rawData}->>'source', '')`,
      rawStockCoverageMonths: sql<string | null>`NULLIF(${purchaseRequestItems.rawData}->>'stockCoverageMonths', '')`,
      rawMoqStockReview: sql<unknown>`${purchaseRequestItems.rawData}->'moqStockReview'`,
      rawDomesticInboundDate: sql<string | null>`${purchaseRequestItems.rawData}->>'domesticInboundDate'`,
      rawFixedSetPurchase: sql<unknown>`${purchaseRequestItems.rawData}->'fixedSetPurchase'`,
      rawAllocatedQuantity: sql<unknown>`${purchaseRequestItems.rawData}->'allocatedQuantity'`,
      quantityPreview: sql<Omit<PurchaseQuantityCandidate, 'sku' | 'allocatedQuantity'> & { baselineQuantity?: number }>`jsonb_strip_nulls(jsonb_build_object(
        'baselineQuantity', ${purchaseRequestItems.rawData}->'quantityAdjustment'->'baselineQuantity',
        'purchaseMinimumQuantity', ${purchaseRequestItems.rawData}->'purchaseMinimumQuantity',
        'purchaseRoundingUnit', ${purchaseRequestItems.rawData}->'purchaseRoundingUnit',
        'moqProductGroupName', ${purchaseRequestItems.rawData}->'moqProductGroupName',
        'moqMinimumOrderQuantity', ${purchaseRequestItems.rawData}->'moqMinimumOrderQuantity',
        'moqRoundingUnit', ${purchaseRequestItems.rawData}->'moqRoundingUnit',
        'siblingOptionBundleGroupName', ${purchaseRequestItems.rawData}->'siblingOptionBundleGroupName'
      ))`,
      rawHoldReason: sql<Record<string, unknown> | null>`CASE
        WHEN ${purchaseRequestItems.requestedQuantity} = 0 THEN jsonb_strip_nulls(jsonb_build_object(
          'recommendationState', ${purchaseRequestItems.rawData}->'recommendationState',
          'targetStockQuantity', ${purchaseRequestItems.rawData}->'targetStockQuantity',
          'domesticInboundQuantity', ${purchaseRequestItems.rawData}->'domesticInboundQuantity',
          'domesticInboundCoversTarget', ${purchaseRequestItems.rawData}->'domesticInboundCoversTarget',
          'domesticInboundDate', ${purchaseRequestItems.rawData}->'domesticInboundDate',
          'availableStockWithPipeline', ${purchaseRequestItems.rawData}->'availableStockWithPipeline',
          'effectiveMonthlyOutgoing', ${purchaseRequestItems.rawData}->'effectiveMonthlyOutgoing',
          'purchaseMinimumAdjustedQuantity', ${purchaseRequestItems.rawData}->'purchaseMinimumAdjustedQuantity',
          'allocatedQuantity', ${purchaseRequestItems.rawData}->'allocatedQuantity',
          'quantityAdjustment', ${purchaseRequestItems.rawData}->'quantityAdjustment',
          'historicalBulkAdjustment', ${purchaseRequestItems.rawData}->'historicalBulkAdjustment',
          'budgetKrw', ${purchaseRequestItems.rawData}->'budgetKrw'
        ))
      END`,
      rawDomesticStockoutDays: sql<unknown>`${purchaseRequestItems.rawData}->'domesticStockoutDays'`,
      rawDomesticStockoutGapDays: sql<unknown>`${purchaseRequestItems.rawData}->'domesticStockoutGapDays'`,
      rawDomesticStockoutCalculatedOn: sql<string | null>`${purchaseRequestItems.rawData}->>'domesticStockoutCalculatedOn'`,
    }).from(purchaseRequestItems).where(and(
      eq(purchaseRequestItems.userId, input.userId),
      eq(purchaseRequestItems.status, 'requested'),
    )),
    db.select({
      id: purchaseRequestItems.id,
      sku: purchaseRequestItems.sku,
      status: purchaseRequestItems.status,
      requestDate: purchaseRequestItems.requestDate,
      purchaseManagementCode: purchaseRequestItems.purchaseManagementCode,
      requestedQuantity: purchaseRequestItems.requestedQuantity,
      actualPurchaseQuantity: purchaseRequestItems.actualPurchaseQuantity,
      chinaReceivedQuantity: purchaseRequestItems.chinaReceivedQuantity,
      rawData: sql<Record<string, unknown>>`jsonb_strip_nulls(jsonb_build_object(
        'outboundRequestedQuantity', ${purchaseRequestItems.rawData}->'outboundRequestedQuantity',
        'outboundCompletedQuantity', ${purchaseRequestItems.rawData}->'outboundCompletedQuantity',
        'paymentFlowManuallyCompleted', ${purchaseRequestItems.rawData}->'paymentFlowManuallyCompleted',
        'saasChinaMode', ${purchaseRequestItems.rawData}->'saasChinaMode'
      ))`,
    }).from(purchaseRequestItems).where(and(
      eq(purchaseRequestItems.userId, input.userId),
      inArray(purchaseRequestItems.status, ['purchased', 'purchase_completed', 'inspecting', 'china_arrived', 'outbound_requested', 'completed']),
    )),
  ])

  const receivedQuantities = await getDomesticReceivedQuantitiesByPurchaseId(
    input.userId,
    ongoingPurchaseRows.filter((row) => row.rawData.saasChinaMode === true).map((row) => row.id),
  )
  const ongoingPurchaseSkus = new Set<string>()
  const today = todayKstDate()
  const recentOrderCutoff = new Date(Date.parse(today) - 28 * 86_400_000).toISOString().slice(0, 10)
  const recentOrderBySku = new Map<string, { date: string; stage: PurchaseRequestStatus }>()
  for (const row of ongoingPurchaseRows) {
    if (row.rawData.paymentFlowManuallyCompleted === true) continue
    const quantity = row.status === 'china_arrived'
      ? row.chinaReceivedQuantity ?? row.actualPurchaseQuantity ?? row.requestedQuantity
      : purchasePipelineQuantity(row)
    if (quantity <= (receivedQuantities.get(row.id) ?? 0)) continue
    if (row.status !== 'purchased') ongoingPurchaseSkus.add(row.sku)
    const codeDate = row.purchaseManagementCode?.match(/^(20\d{2})(\d{2})(\d{2})-/)
    const orderDate = row.status === 'purchased' ? row.requestDate : null
    const date = orderDate ?? (codeDate ? `${codeDate[1]}-${codeDate[2]}-${codeDate[3]}` : null)
    if (date && date >= recentOrderCutoff && date <= today && date > (recentOrderBySku.get(row.sku)?.date ?? '')) {
      recentOrderBySku.set(row.sku, { date, stage: row.status })
    }
  }

  const reviewRowBySku = latestPurchaseReviewRowBySku(requestedRows)
  const autoReviewRowBySku = latestPurchaseReviewRowBySku(
    requestedRows.filter((row) => row.rawDataSource === 'auto_purchase_recommendation'),
  )
  const productSkus = new Set(productRows.map((product) => product.sku))
  const allProductRows = [
    ...productRows,
    ...requestedRows
      .filter((row) => !productSkus.has(row.sku))
      .map((row) => ({
        sku: row.sku,
        productName: row.productName,
        optionName: row.optionName,
        metadata: null,
        specialPriceCny: null,
        newCostCny: null,
        purchaseUrl: null,
        purchasingStatus: null,
        purchasingStatusNote: null,
      })),
  ]
  const baseRows: PurchaseReviewListBaseItem[] = allProductRows.map((product): PurchaseReviewListBaseItem => {
    const source = reviewRowBySku.get(product.sku)
    const autoReview = autoReviewRowBySku.get(product.sku)
    const requestedQuantity = Math.max(0, source?.requestedQuantity ?? 0)
    const recentOrder = recentOrderBySku.get(product.sku)
    const costs = calculatePurchaseCosts({
      requestedQuantity,
      specialPriceCny: product.specialPriceCny,
      newCostCny: product.newCostCny,
      exchangeRateKrw: source?.costExchangeRateKrw ?? input.exchangeRateKrw,
    })
    return {
      id: requestedQuantity > 0 ? source?.id ?? null : null,
      reviewStatus: requestedQuantity > 0 ? 'review' as const : 'not_required' as const,
      status: 'requested' as const,
      sku: product.sku,
      productName: product.productName,
      optionName: product.optionName,
      requestedQuantity,
      hasOngoingPurchase: ongoingPurchaseSkus.has(product.sku),
      orderProgressLabel: recentOrder ? `발주 진행 · 발주일 ${recentOrder.date}` : '진행 발주 없음',
      orderProgressStage: recentOrder?.stage ?? null,
      recentOrderDate: recentOrder?.date ?? null,
      actualPurchaseQuantity: source?.actualPurchaseQuantity ?? null,
      chinaReceivedQuantity: source?.chinaReceivedQuantity ?? null,
      rawData: {
        ...(includeFullRawData
          ? source?.rawData ?? {}
          : purchaseReviewRawDataSummary(source)),
        ...(autoReview?.rawDomesticInboundDate ? { domesticInboundDate: autoReview.rawDomesticInboundDate } : {}),
        ...(autoReview?.rawDomesticStockoutDays != null ? {
          domesticStockoutDays: autoReview.rawDomesticStockoutDays,
          domesticStockoutGapDays: autoReview.rawDomesticStockoutGapDays,
          domesticStockoutCalculatedOn: autoReview.rawDomesticStockoutCalculatedOn,
        } : {}),
      },
      requestDate: source?.requestDate ?? null,
      outboundExpectedDate: source?.outboundExpectedDate ?? null,
      purchaseManagementCode: source?.purchaseManagementCode ?? null,
      supplierOrderNumber: source?.supplierOrderNumber ?? null,
      trackingNumber: source?.trackingNumber ?? null,
      purchaseMethod: source?.purchaseMethod ?? null,
      paymentStatus: normalizePaymentStatus(source?.paymentStatus),
      paymentPaidAt: source?.paymentPaidAt ?? null,
      bulkPaymentPending: source?.bulkPaymentPending ?? false,
      bulkPaymentDueDate: source?.bulkPaymentDueDate ?? null,
      delayReason: normalizePurchaseDelayReason(source?.delayReason),
      delayNote: source?.delayNote ?? null,
      memo: source?.memo ?? null,
      buyerCode: source?.buyerCode ?? null,
      buyerName: source?.buyerName ?? null,
      managerCode: source?.managerCode ?? null,
      purchaseUrl: product.purchaseUrl,
      purchasingStatus: product.purchasingStatus,
      purchasingStatusNote: product.purchasingStatusNote,
      chinaCurrentStock: 0,
      costExchangeRateKrw: source?.costExchangeRateKrw ?? null,
      specialPriceCny: product.specialPriceCny,
      newCostCny: product.newCostCny,
      ...costs,
      metadata: product.metadata,
    }
  })
  const priorityBySku = new Map(
    sortPurchaseReviewListRows(baseRows.filter((row) => row.reviewStatus === 'review'))
      .map((row, index) => [row.sku, index + 1]),
  )
  const requestedStatuses = normalizePurchaseReviewListStatuses(input.statuses)
  const filteredRows = baseRows.filter((row) => (
    requestedStatuses.includes(row.reviewStatus)
    && (!input.stockoutOnly || getDomesticStockoutDays(row.rawData) !== null)
    && matchesPurchaseReviewSearch(row, normalizedSearch)
  )).map((row, index) => ({ ...row, selectionKey: `${row.sku}:${index}` }))
  const sortedRows = sortPurchaseReviewListRows(filteredRows, input.stockoutOnly ? 'domesticStockout' : input.sort, input.order)
  const sortMetrics = input.stockoutOnly && input.sort === 'domesticStock'
    ? await getPurchaseReviewOperationalMetricsBySku({ userId: input.userId, skus: sortedRows.map((row) => row.sku) })
    : null
  if (input.stockoutOnly) {
    const direction = input.order === 'desc' && input.sort ? -1 : 1
    const value = (row: PurchaseReviewListBaseItem): string | number | null => {
      switch (input.sort) {
        case 'productName': return row.productName
        case 'domesticStock': return sortMetrics?.get(row.sku)?.domesticCurrentStock ?? 0
        case 'domesticStockout': return getDomesticStockoutDays(row.rawData)
        case 'orderProgress': return row.orderProgressLabel
        case 'domesticInbound': {
          const label = getDomesticInboundScheduleLabel(row.rawData, row.orderProgressStage, row.recentOrderDate)
          return /^\d{4}-\d{2}-\d{2}/.test(label) ? label.slice(0, 10) : null
        }
        default: return priorityBySku.get(row.sku) ?? null
      }
    }
    sortedRows.sort((left, right) => {
      const a = value(left)
      const b = value(right)
      if (a === null || b === null) return Number(a === null) - Number(b === null)
      return (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'ko-KR')) * direction
    })
  }
  const reviewRows = filteredRows.filter((row) => row.reviewStatus === 'review')
  const costRows = reviewRows.map((row) => ({
    status: row.status,
    requestedQuantity: row.requestedQuantity,
    actualPurchaseQuantity: row.actualPurchaseQuantity,
    specialPriceCny: row.specialPriceCny,
    newCostCny: row.newCostCny,
    costExchangeRateKrw: row.costExchangeRateKrw,
  }))
  const missingCostItems = reviewRows
    .map((row) => ({ row, costs: calculatePurchaseCosts({
      requestedQuantity: row.actualPurchaseQuantity ?? row.requestedQuantity,
      specialPriceCny: row.specialPriceCny,
      newCostCny: row.newCostCny,
      exchangeRateKrw: row.costExchangeRateKrw ?? input.exchangeRateKrw,
    }) }))
    .filter(({ costs }) => costs.unitCostYuan === null || costs.unitCostKrw === null)
    .map(({ row, costs }) => ({
      sku: row.sku,
      productName: row.productName,
      missingYuan: costs.unitCostYuan === null,
      missingKrw: costs.unitCostKrw === null,
    }))
  const total = sortedRows.length
  const pageRows = sortedRows.slice((page - 1) * pageSize, page * pageSize)
  const pageRequestIds = pageRows
    .map((row) => row.id)
    .filter((id): id is string => Boolean(id))
  const [metricsBySku, pageRawDataRows] = await Promise.all([
    sortMetrics ?? getPurchaseReviewOperationalMetricsBySku({
      userId: input.userId,
      skus: pageRows.map((row) => row.sku),
      targetStockMonths: input.targetStockMonths,
    }),
    includeFullRawData || pageRequestIds.length === 0
      ? Promise.resolve([])
      : db
        .select({
          id: purchaseRequestItems.id,
          rawData: purchaseRequestItems.rawData,
        })
        .from(purchaseRequestItems)
        .where(and(
          eq(purchaseRequestItems.userId, input.userId),
          inArray(purchaseRequestItems.id, pageRequestIds),
        )),
  ])
  const pageRawDataById = new Map(pageRawDataRows.map((row) => [row.id, row.rawData]))
  const urgentProductNames = getUrgentPurchaseProductNames(baseRows)
  const items: PurchaseReviewListItem[] = pageRows.map((row) => {
    const metrics = metricsBySku.get(row.sku) ?? emptyPurchaseReviewOperationalMetrics()
    const fullRawData = row.id ? pageRawDataById.get(row.id) : undefined
    return {
      ...row,
      rawData: fullRawData ? { ...row.rawData, ...fullRawData } : row.rawData,
      chinaCurrentStock: metrics.chinaCurrentStock,
      purchaseReviewMetrics: metrics,
      purchaseReviewHistory: purchaseReviewHistoryFromMetrics(metrics),
      purchasePriorityRank: priorityBySku.get(row.sku) ?? null,
      purchaseUrgencyStatus: getProductGroupPurchaseUrgencyStatus({
        sku: row.sku,
        productName: row.productName,
        urgentProductNames,
      }),
    }
  })

  return {
    items,
    total,
    costTotals: summarizePurchaseCosts(costRows, input.exchangeRateKrw),
    missingCostItems,
    reviewSelection: {
      pageKeys: pageRows.map((row) => row.selectionKey),
      rows: filteredRows.map((row) => ({ key: row.selectionKey, requestId: row.id })),
    },
    quantityPreviewCandidates: [...autoReviewRowBySku.values()].flatMap((row): PurchaseQuantityCandidate[] => {
      const { baselineQuantity, ...rules } = row.quantityPreview ?? {}
      const allocatedQuantity = baselineQuantity ?? row.requestedQuantity
      return allocatedQuantity > 0 ? [{ ...rules, sku: row.sku, allocatedQuantity }] : []
    }),
    reviewStatusCounts: {
      review: baseRows.filter((row) => row.reviewStatus === 'review').length,
      not_required: baseRows.filter((row) => row.reviewStatus === 'not_required').length,
    } satisfies Record<PurchaseReviewListStatus, number>,
    statusCounts: {
      requested: baseRows.filter((row) => row.reviewStatus === 'review').length,
    } satisfies Partial<Record<PurchaseRequestStatus, number>>,
    overduePurchasedCount: 0,
    overduePurchaseRequestCount: 0,
    overduePurchaseCompletedCount: 0,
    overdueTotalCount: 0,
  }
}

function latestPurchaseReviewRowBySku<T extends {
  sku: string
  requestedQuantity: number
  updatedAt: Date
  createdAt: Date
}>(rows: readonly T[]) {
  const latestBySku = new Map<string, T>()
  for (const row of rows) {
    const current = latestBySku.get(row.sku)
    if (!current || shouldReplacePurchaseReviewRow(current, row)) latestBySku.set(row.sku, row)
  }
  return latestBySku
}

function shouldReplacePurchaseReviewRow<T extends {
  requestedQuantity: number
  updatedAt: Date
  createdAt: Date
}>(current: T, candidate: T) {
  const currentHasQuantity = current.requestedQuantity > 0
  const candidateHasQuantity = candidate.requestedQuantity > 0
  if (currentHasQuantity !== candidateHasQuantity) return candidateHasQuantity
  const currentUpdatedAt = current.updatedAt.getTime()
  const candidateUpdatedAt = candidate.updatedAt.getTime()
  if (currentUpdatedAt !== candidateUpdatedAt) return candidateUpdatedAt > currentUpdatedAt
  return candidate.createdAt.getTime() > current.createdAt.getTime()
}

function normalizePurchaseReviewListStatuses(value: readonly PurchaseReviewListStatus[] | undefined) {
  const selected = Array.from(new Set(value ?? []))
    .filter((status): status is PurchaseReviewListStatus => PURCHASE_REVIEW_LIST_STATUSES.includes(status))
  return selected.length > 0 ? selected : [...PURCHASE_REVIEW_LIST_STATUSES]
}

function purchaseReviewRawDataSummary(row?: {
  rawDataSource: string | null
  rawStockCoverageMonths: string | null
  rawMoqStockReview: unknown
  rawFixedSetPurchase: unknown
  rawAllocatedQuantity: unknown
  rawHoldReason: Record<string, unknown> | null
}): Record<string, unknown> {
  if (row?.rawDataSource !== 'auto_purchase_recommendation') return {}

  const rawData: Record<string, unknown> = { source: row.rawDataSource, ...row.rawHoldReason }
  if (row.rawStockCoverageMonths != null) rawData.stockCoverageMonths = row.rawStockCoverageMonths
  if (row.rawMoqStockReview != null) rawData.moqStockReview = row.rawMoqStockReview
  if (row.rawFixedSetPurchase != null) {
    rawData.fixedSetPurchase = row.rawFixedSetPurchase
    if (row.rawAllocatedQuantity != null) rawData.allocatedQuantity = row.rawAllocatedQuantity
  }
  return rawData
}

function matchesPurchaseReviewSearch(row: {
  sku: string
  productName: string
  optionName: string | null
  purchaseUrl: string | null
  purchaseManagementCode: string | null
  supplierOrderNumber: string | null
  memo: string | null
  rawData: Record<string, unknown>
  metadata: Record<string, unknown> | null
}, normalizedSearch: string) {
  if (!normalizedSearch) return true
  const metadataText = JSON.stringify(row.metadata?.esa009m ?? {}).toLocaleLowerCase('ko-KR')
  const rawDataText = JSON.stringify(row.rawData).toLocaleLowerCase('ko-KR')
  return [
    row.sku,
    row.productName,
    row.optionName ?? '',
    row.purchaseUrl ?? '',
    row.purchaseManagementCode ?? '',
    row.supplierOrderNumber ?? '',
    row.memo ?? '',
    metadataText,
    rawDataText,
  ]
    .some((value) => value.toLocaleLowerCase('ko-KR').includes(normalizedSearch))
}

function sortPurchaseReviewListRows<T extends {
  reviewStatus: PurchaseReviewListStatus
  hasOngoingPurchase: boolean
  rawData: Record<string, unknown>
  sku: string
  productName: string
  optionName: string | null
  requestedQuantity: number
  unitCostYuan: number | null
  unitCostKrw: number | null
  totalCostYuan: number | null
  totalCostKrw: number | null
}>(rows: readonly T[], sort?: string, order?: string) {
  const direction = order === 'desc' ? -1 : 1
  const compareText = (left: string, right: string) => left.localeCompare(right, 'ko-KR')
  const compareNumber = (left: number | null, right: number | null) => (left ?? -1) - (right ?? -1)
  const compareStockout = (left: T, right: T) =>
    (getDomesticStockoutDays(left.rawData) ?? Number.MAX_SAFE_INTEGER)
    - (getDomesticStockoutDays(right.rawData) ?? Number.MAX_SAFE_INTEGER)
  return [...rows].sort((left, right) => {
    let compared = 0
    switch (sort) {
      case 'status':
        compared = Number(left.reviewStatus === 'not_required') - Number(right.reviewStatus === 'not_required')
        break
      case 'productName':
        compared = compareText(left.productName, right.productName)
        break
      case 'sku':
        compared = compareText(left.sku, right.sku)
        break
      case 'requestedQuantity':
        compared = compareNumber(left.requestedQuantity, right.requestedQuantity)
        break
      case 'unitCostYuan':
        compared = compareNumber(left.unitCostYuan, right.unitCostYuan)
        break
      case 'unitCostKrw':
        compared = compareNumber(left.unitCostKrw, right.unitCostKrw)
        break
      case 'totalCostYuan':
        compared = compareNumber(left.totalCostYuan, right.totalCostYuan)
        break
      case 'totalCostKrw':
        compared = compareNumber(left.totalCostKrw, right.totalCostKrw)
        break
      case 'domesticStockout':
        compared = compareStockout(left, right)
        if (compared !== 0) return compared
        return compareText(left.sku, right.sku) || compareText(left.optionName ?? '', right.optionName ?? '')
      default:
        compared = Number(left.reviewStatus === 'not_required') - Number(right.reviewStatus === 'not_required')
        if (compared !== 0) return compared
        if (left.reviewStatus === 'review') {
          compared = Number(left.hasOngoingPurchase) - Number(right.hasOngoingPurchase)
            || compareStockout(left, right)
            || ((getPurchaseStockCoverageMonths(left.rawData) ?? Number.MAX_SAFE_INTEGER)
              - (getPurchaseStockCoverageMonths(right.rawData) ?? Number.MAX_SAFE_INTEGER))
          if (compared !== 0) return compared
        }
        compared = compareText(left.sku, right.sku)
        if (compared !== 0) return compared
        return compareText(left.optionName ?? '', right.optionName ?? '')
    }
    if (compared !== 0) return compared * direction
    const skuComparison = compareText(left.sku, right.sku)
    if (skuComparison !== 0) return skuComparison
    return compareText(left.optionName ?? '', right.optionName ?? '')
  })
}

const PURCHASE_REVIEW_HISTORY_STATUSES = [
  'purchased',
  'purchase_completed',
  'inspecting',
  'china_arrived',
  'outbound_requested',
  'completed',
] as const satisfies PurchaseRequestStatus[]

export async function getPurchase1688HistoryBySku(userId: string, skus: readonly string[]) {
  const uniqueSkus = [...new Set(skus.filter(Boolean))]
  if (uniqueSkus.length === 0) return new Map<string, Purchase1688HistoryEntry[]>()

  const rows = await db.select({
    sku: purchaseRequestItems.sku,
    status: purchaseRequestItems.status,
    reference: purchaseRequestItems.supplierOrderNumber,
    purchaseMethod: purchaseRequestItems.purchaseMethod,
    optionName: purchaseRequestItems.optionName,
    purchaseDate: sql<unknown>`${purchaseRequestItems.rawData}->>'purchaseDate'`,
    requestDate: purchaseRequestItems.requestDate,
    outboundDate: purchaseRequestItems.outboundExpectedDate,
    actualQuantity: purchaseRequestItems.actualPurchaseQuantity,
    requestedQuantity: purchaseRequestItems.requestedQuantity,
    unitPriceCny: purchaseRequestItems.unitPriceCny,
  }).from(purchaseRequestItems).where(and(
    eq(purchaseRequestItems.userId, userId),
    inArray(purchaseRequestItems.sku, uniqueSkus),
    inArray(purchaseRequestItems.status, [...PURCHASE_1688_HISTORY_STATUSES]),
    sql`NULLIF(BTRIM(${purchaseRequestItems.supplierOrderNumber}), '') IS NOT NULL`,
  ))
  return mergePurchase1688Archive(groupPurchase1688History(rows), await listPurchase1688Archive(userId, uniqueSkus))
}

export async function getPurchaseReviewHistoryBySku(
  userId: string,
  skus: readonly string[],
): Promise<Map<string, PurchaseReviewHistory>> {
  const uniqueSkus = Array.from(new Set(skus.filter(Boolean)))
  if (uniqueSkus.length === 0) return new Map()

  const historyRows = await db
    .select({
      id: purchaseRequestItems.id,
      sku: purchaseRequestItems.sku,
      status: purchaseRequestItems.status,
      chinaReceivedAt: purchaseRequestItems.chinaReceivedAt,
      requestedQuantity: purchaseRequestItems.requestedQuantity,
      actualPurchaseQuantity: purchaseRequestItems.actualPurchaseQuantity,
      requestDate: purchaseRequestItems.requestDate,
      outboundExpectedDate: purchaseRequestItems.outboundExpectedDate,
      rawData: purchaseRequestItems.rawData,
      createdAt: purchaseRequestItems.createdAt,
    })
    .from(purchaseRequestItems)
    .where(and(
      eq(purchaseRequestItems.userId, userId),
      inArray(purchaseRequestItems.sku, uniqueSkus),
      inArray(purchaseRequestItems.status, [...PURCHASE_REVIEW_HISTORY_STATUSES]),
    ))

  const latestHistoryBySku = getLatestPurchaseReviewHistoryCandidates(historyRows)
  if (latestHistoryBySku.size === 0) return new Map()
  const completedPurchaseIds = Array.from(latestHistoryBySku.values()).flatMap((row) =>
    row.status === 'completed' && row.rawData.saasChinaMode === true && row.id ? [row.id] : [],
  )

  const historyValues = sql.join(
    Array.from(latestHistoryBySku.values()).map((row) => sql`(${row.sku}, ${purchaseReviewHistoryDate(row)}::date)`),
    sql`, `,
  )
  const [domesticReceivedDates, threeMonthAverageResult] = await Promise.all([
    getDomesticReceivedDatesByPurchaseId(userId, completedPurchaseIds),
    db.execute<{
    sku: string
    threeMonthAverageOutgoing: string | number | null
  }>(sql`
    WITH purchase_history (sku, purchase_date) AS (
      VALUES ${historyValues}
    )
    SELECT
      history.sku AS "sku",
      (COALESCE(SUM(
        CASE WHEN line.claim_type = 'return' THEN -line.quantity ELSE line.quantity END
      ), 0) / 3.0)::numeric AS "threeMonthAverageOutgoing"
    FROM purchase_history history
    LEFT JOIN outbound_reflection_lines line
      ON line.user_id = ${userId}::uuid
      AND line.sku = history.sku
      AND line.reflection_status = 'applied'
      AND line.shipment_date >= (date_trunc('month', history.purchase_date) - INTERVAL '3 months')::date
      AND line.shipment_date < date_trunc('month', history.purchase_date)::date
    GROUP BY history.sku
  `),
  ])
  const calculatedAverageBySku = new Map(resultRows<{
    sku: string
    threeMonthAverageOutgoing: string | number | null
  }>(threeMonthAverageResult).map((row) => [row.sku, positiveOneDecimal(row.threeMonthAverageOutgoing)]))

  return new Map(Array.from(latestHistoryBySku.entries()).map(([sku, row]) => [
    sku,
    {
      lastPurchaseDate: purchaseReviewHistoryDate(row),
      lastPurchaseQuantity: row.status === 'purchased' ? row.requestedQuantity : row.actualPurchaseQuantity ?? row.requestedQuantity,
      stageDate: getPurchaseReviewHistoryStageDate(row, row.id ? domesticReceivedDates.get(row.id) : undefined),
      threeMonthAverageOutgoingAtLastPurchase: getStoredPurchaseReviewAverage(row.rawData)
        ?? calculatedAverageBySku.get(sku)
        ?? 0,
    },
  ]))
}

/**
 * Returns the live quantities needed to judge a SKU before adding it to a
 * purchase review. Purchase-stage rows and China-outbound rows stay separate
 * so the same units are not counted twice in the UI or export.
 */
export async function getPurchaseReviewOperationalMetricsBySku(input: {
  userId: string
  skus: readonly string[]
  targetStockMonths?: number
}): Promise<Map<string, PurchaseReviewOperationalMetrics>> {
  const uniqueSkus = Array.from(new Set(input.skus.map((sku) => sku.trim()).filter(Boolean)))
  if (uniqueSkus.length === 0) return new Map()

  const targetStockMonths = normalizeTargetStockMonths(input.targetStockMonths)
  const [
    domesticInventoryRows,
    chinaInventoryRows,
    activePurchaseRows,
    outgoingMetricsBySku,
    purchaseHistoryBySku,
  ] = await Promise.all([
    db
      .select({
        sku: inventory.sku,
        availableStock: sql<number>`COALESCE(SUM(CASE WHEN ${inventory.warehouseZone} IN ('1창고', '쿠팡창고', '쿠팡', '2창고') THEN ${inventory.availableStock} ELSE 0 END), 0)::int`,
      })
      .from(inventory)
      .where(and(
        eq(inventory.userId, input.userId),
        inArray(inventory.sku, uniqueSkus),
      ))
      .groupBy(inventory.sku),
    db
      .select({
        sku: chinaWarehouseInventory.sku,
        availableStock: sql<number>`COALESCE(SUM(${chinaWarehouseInventory.availableQuantity}), 0)::int`,
      })
      .from(chinaWarehouseInventory)
      .where(and(
        eq(chinaWarehouseInventory.userId, input.userId),
        inArray(chinaWarehouseInventory.sku, uniqueSkus),
      ))
      .groupBy(chinaWarehouseInventory.sku),
    db
      .select({
        sku: purchaseRequestItems.sku,
        status: purchaseRequestItems.status,
        requestedQuantity: purchaseRequestItems.requestedQuantity,
        actualPurchaseQuantity: purchaseRequestItems.actualPurchaseQuantity,
        chinaReceivedQuantity: purchaseRequestItems.chinaReceivedQuantity,
        rawData: purchaseRequestItems.rawData,
      })
      .from(purchaseRequestItems)
      .where(and(
        eq(purchaseRequestItems.userId, input.userId),
        inArray(purchaseRequestItems.sku, uniqueSkus),
        inArray(purchaseRequestItems.status, [...ACTIVE_PURCHASE_PAYMENT_STATUSES]),
      )),
    getSkuOutgoingMetrics(input.userId, uniqueSkus, undefined, 'full', CHAMBERT_FIXED_SET_SKUS),
    getPurchaseReviewHistoryBySku(input.userId, uniqueSkus),
  ])

  const domesticStockBySku = quantityBySku(domesticInventoryRows)
  const chinaStockBySku = quantityBySku(chinaInventoryRows)
  const pipelineBySku = summarizePurchaseReviewPipelineQuantities(activePurchaseRows)

  return new Map(uniqueSkus.map((sku) => {
    const outgoing = outgoingMetricsBySku.get(sku)
    const history = purchaseHistoryBySku.get(sku)
    const domesticCurrentStock = domesticStockBySku.get(sku) ?? 0
    const chinaCurrentStock = chinaStockBySku.get(sku) ?? 0
    const threeMonthAverageOutgoing = outgoing?.threeMonthAverageOutgoing ?? 0
    const pipeline = pipelineBySku.get(sku) ?? emptyPurchaseReviewPipelineQuantities()

    return [sku, {
      lastPurchaseDate: history?.lastPurchaseDate ?? null,
      lastPurchaseQuantity: history?.lastPurchaseQuantity ?? null,
      lastPurchaseThreeMonthAverageOutgoing: history?.threeMonthAverageOutgoingAtLastPurchase ?? null,
      purchaseStageDate: history?.stageDate,
      purchaseInProgressQuantity: pipeline.purchaseInProgressQuantity,
      chinaOutboundScheduledQuantity: pipeline.chinaOutboundScheduledQuantity,
      domesticCurrentStock,
      chinaCurrentStock,
      currentStock: domesticCurrentStock + chinaCurrentStock,
      currentMonthOutgoing: outgoing?.currentMonthOutgoing ?? 0,
      threeMonthAverageOutgoing,
      targetStockQuantity: calculatePurchaseReviewTargetQuantity(threeMonthAverageOutgoing, targetStockMonths),
    }]
  }))
}

export function summarizePurchaseReviewPipelineQuantities(
  rows: readonly PurchaseReviewPipelineRow[],
): Map<string, PurchaseReviewPipelineQuantities> {
  const quantitiesBySku = new Map<string, PurchaseReviewPipelineQuantities>()

  for (const row of rows) {
    const current = quantitiesBySku.get(row.sku) ?? emptyPurchaseReviewPipelineQuantities()
    if (row.status === 'outbound_requested') {
      current.chinaOutboundScheduledQuantity += getOutboundRequestedQuantity(row)
    } else if (
      row.status === 'purchased'
      || row.status === 'purchase_completed'
      || row.status === 'inspecting'
      || row.status === 'china_arrived'
    ) {
      current.purchaseInProgressQuantity += purchasePipelineQuantity(row)
    }
    quantitiesBySku.set(row.sku, current)
  }

  return quantitiesBySku
}

export function calculatePurchaseReviewTargetQuantity(
  threeMonthAverageOutgoing: number,
  targetStockMonths = 1.2,
) {
  const average = Number.isFinite(threeMonthAverageOutgoing)
    ? Math.max(0, threeMonthAverageOutgoing)
    : 0
  if (average <= 0) return 0
  return Math.ceil(average * normalizeTargetStockMonths(targetStockMonths))
}

export async function searchManualPurchaseCandidates(input: {
  userId: string
  query: string
  targetStockMonths?: number
  limit?: number
}) {
  const query = input.query.trim()
  if (!query) return []

  const limit = Math.min(50, Math.max(1, Math.trunc(input.limit ?? 20)))
  const pattern = `%${query}%`
  const optionName = sql<string | null>`NULLIF(BTRIM(COALESCE(${products.metadata}->'esa009m'->>'규격정보', '')), '')`
  const productRows = await db
    .select({
      sku: products.internalSku,
      productName: products.name,
      optionName,
    })
    .from(products)
    .where(and(
      eq(products.userId, input.userId),
      or(
        ilike(products.internalSku, pattern),
        ilike(products.name, pattern),
        sql`COALESCE(${products.metadata}->'esa009m'->>'규격정보', '') ILIKE ${pattern}`,
      )!,
    ))
    .orderBy(asc(products.internalSku))
    .limit(limit)

  const metricsBySku = await getPurchaseReviewOperationalMetricsBySku({
    userId: input.userId,
    skus: productRows.map((row) => row.sku),
    targetStockMonths: input.targetStockMonths,
  })

  return productRows.map((row) => ({
    sku: row.sku,
    productName: row.productName,
    optionName: row.optionName,
    ...(metricsBySku.get(row.sku) ?? emptyPurchaseReviewOperationalMetrics()),
  }))
}

function emptyPurchaseReviewPipelineQuantities(): PurchaseReviewPipelineQuantities {
  return {
    purchaseInProgressQuantity: 0,
    chinaOutboundScheduledQuantity: 0,
  }
}

function emptyPurchaseReviewOperationalMetrics(): PurchaseReviewOperationalMetrics {
  return {
    lastPurchaseDate: null,
    lastPurchaseQuantity: null,
    lastPurchaseThreeMonthAverageOutgoing: null,
    ...emptyPurchaseReviewPipelineQuantities(),
    domesticCurrentStock: 0,
    chinaCurrentStock: 0,
    currentStock: 0,
    currentMonthOutgoing: 0,
    threeMonthAverageOutgoing: 0,
    targetStockQuantity: 0,
  }
}

function purchaseReviewHistoryFromMetrics(
  metrics: PurchaseReviewOperationalMetrics | undefined,
): PurchaseReviewHistory | null {
  if (!metrics?.lastPurchaseDate || metrics.lastPurchaseQuantity === null) return null
  return {
    lastPurchaseDate: metrics.lastPurchaseDate,
    lastPurchaseQuantity: metrics.lastPurchaseQuantity,
    threeMonthAverageOutgoingAtLastPurchase: metrics.lastPurchaseThreeMonthAverageOutgoing ?? 0,
    stageDate: metrics.purchaseStageDate,
  }
}

function quantityBySku(rows: ReadonlyArray<{ sku: string; availableStock: number | string | null }>) {
  return new Map(rows.map((row) => [row.sku, metricQuantity(row.availableStock)]))
}

function metricQuantity(value: number | string | null | undefined) {
  const quantity = Number(value)
  return Number.isFinite(quantity) ? Math.trunc(quantity) : 0
}

function normalizeTargetStockMonths(value: number | undefined) {
  if (!Number.isFinite(value)) return 1.2
  return Math.min(12, Math.max(0.1, value!))
}

export function getStoredPurchaseReviewAverage(rawData: Record<string, unknown>): number | null {
  const averageMonthlyOutgoing = Number(rawData.averageMonthlyOutgoing)
  if (!Number.isFinite(averageMonthlyOutgoing) || averageMonthlyOutgoing < 0) return null
  return Math.round(averageMonthlyOutgoing * 10) / 10
}

export function getLatestPurchaseReviewHistoryCandidates(
  rows: readonly PurchaseReviewHistoryCandidate[],
): Map<string, PurchaseReviewHistoryCandidate> {
  const latestBySku = new Map<string, PurchaseReviewHistoryCandidate>()
  for (const row of rows) {
    const current = latestBySku.get(row.sku)
    if (!current || comparePurchaseReviewHistoryCandidates(row, current) > 0) {
      latestBySku.set(row.sku, row)
    }
  }
  return latestBySku
}

function comparePurchaseReviewHistoryCandidates(
  left: PurchaseReviewHistoryCandidate,
  right: PurchaseReviewHistoryCandidate,
) {
  const leftDate = purchaseReviewHistoryDate(left)
  const rightDate = purchaseReviewHistoryDate(right)
  if (leftDate !== rightDate) return leftDate.localeCompare(rightDate)
  return left.createdAt.getTime() - right.createdAt.getTime()
}

function purchaseReviewHistoryDate(row: PurchaseReviewHistoryCandidate) {
  if (row.status === 'purchased') return row.requestDate ?? formatSeoulDate(row.createdAt)
  const storedPurchaseDate = row.rawData.purchaseDate
  if (typeof storedPurchaseDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(storedPurchaseDate)) return storedPurchaseDate
  const isOutbound = row.status === 'outbound_requested' || row.status === 'completed'
  const purchaseDate = row.status && !isOutbound ? row.outboundExpectedDate : null
  return purchaseDate ?? row.requestDate ?? (isOutbound ? null : row.outboundExpectedDate) ?? row.createdAt.toISOString().slice(0, 10)
}

export function getPurchaseReviewHistoryStageDate(
  row: PurchaseReviewHistoryCandidate,
  domesticReceivedDate?: string,
): NonNullable<PurchaseReviewHistory['stageDate']> {
  if (row.status === 'purchased') return { label: '최근 발주일', date: purchaseReviewHistoryDate(row) }
  if (row.status === 'completed') return { label: '국내 입고일', date: domesticReceivedDate ?? null }
  if (row.status === 'china_arrived' || row.status === 'outbound_requested') {
    return { label: '중국 창고 도착일', date: row.chinaReceivedAt ? formatSeoulDate(row.chinaReceivedAt) : null }
  }
  return { label: '최근 구매일', date: purchaseReviewHistoryDate(row) }
}

export async function getCompletedOutboundDateOptions(userId: string) {
  return db
    .select({
      date: purchaseRequestItems.outboundExpectedDate,
      count: count(),
    })
    .from(purchaseRequestItems)
    .where(and(
      eq(purchaseRequestItems.userId, userId),
      eq(purchaseRequestItems.status, 'completed'),
      sql`${purchaseRequestItems.outboundExpectedDate} IS NOT NULL`,
    ))
    .groupBy(purchaseRequestItems.outboundExpectedDate)
    .orderBy(desc(purchaseRequestItems.outboundExpectedDate))
}

export function purchaseTrackingSearchCondition(pattern: string): SQL {
  return or(ilike(purchaseRequestItems.trackingNumber, pattern), sql`EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(${purchaseRequestItems.purchaseInspection}->'parcels', '[]'::jsonb)) parcel
    WHERE parcel->>'trackingNumber' ILIKE ${pattern}
  )`)!
}

export async function getPurchaseInspection(userId: string, id: string) {
  await Promise.all([
    ensurePurchasePaymentTrackingSchema(),
    ensurePurchaseInspectionIssueSchema(),
  ])
  const [row] = await db.select({ item: purchaseRequestItems, images: products.images })
    .from(purchaseRequestItems).leftJoin(products, and(eq(products.userId, purchaseRequestItems.userId), eq(products.internalSku, purchaseRequestItems.sku)))
    .where(and(eq(purchaseRequestItems.userId, userId), eq(purchaseRequestItems.id, id))).limit(1)
  if (!row) return null
  const inspectionIssues = await getPurchaseInspectionIssues({ userId, purchaseRequestItemId: id })
  return {
    id: row.item.id, status: row.item.status, productName: row.item.productName, sku: row.item.sku, optionName: row.item.optionName,
    inspection: row.item.purchaseInspection ?? createPurchaseInspection(row.item.actualPurchaseQuantity ?? row.item.requestedQuantity, row.item.trackingNumber),
    inspectionIssues,
    purchaseFields: {
      requestedQuantity: row.item.requestedQuantity,
      actualPurchaseQuantity: row.item.actualPurchaseQuantity,
      supplierOrderNumber: row.item.supplierOrderNumber,
      outboundExpectedDate: row.item.outboundExpectedDate,
      purchaseMethod: row.item.purchaseMethod,
      purchaseNote: row.item.purchaseNote,
    },
    imageUrls: (row.images ?? []).sort((a, b) => a.sortOrder - b.sortOrder).map((image) => image.url).filter((url) => /^https?:\/\//i.test(url) || /^\/(?!\/)/.test(url)),
  }
}

async function assignInspectionBoxNumbers(tx: DbTransaction, userId: string, boxes: string[], previous: Record<string, string>) {
  const numbers = Object.fromEntries(boxes.filter((id) => previous[id]).map((id) => [id, previous[id]]))
  const missing = boxes.filter((id) => !numbers[id])
  if (!missing.length) return numbers

  const date = formatSeoulDateKey(new Date()).slice(2)
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('purchase_inspection_box_counters_schema'))`)
  await tx.execute(sql`CREATE TABLE IF NOT EXISTS purchase_inspection_box_counters (
    user_id uuid NOT NULL, date_key text NOT NULL, last_number integer NOT NULL,
    PRIMARY KEY (user_id, date_key)
  )`)
  await tx.execute(sql`ALTER TABLE purchase_inspection_box_counters ENABLE ROW LEVEL SECURITY`)
  await tx.execute(sql`REVOKE ALL ON purchase_inspection_box_counters FROM PUBLIC`)
  const [counter] = resultRows<{ last_number: number }>(await tx.execute(sql`
    INSERT INTO purchase_inspection_box_counters (user_id, date_key, last_number)
    VALUES (${userId}::uuid, ${date}, ${missing.length})
    ON CONFLICT (user_id, date_key) DO UPDATE
      SET last_number = purchase_inspection_box_counters.last_number + excluded.last_number
    RETURNING last_number`))
  if (!counter) throw new Error('검수 박스번호를 발급하지 못했습니다.')
  missing.forEach((id, index) => {
    numbers[id] = `${date}-${String(counter.last_number - missing.length + index + 1).padStart(3, '0')}`
  })
  return numbers
}

export async function issueSavedInspectionBoxNumbers(userId: string, id: string) {
  await ensurePurchasePaymentTrackingSchema()
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`ecount-purchasing-sync:${userId}`}))`)
    const [current] = await tx.select().from(purchaseRequestItems)
      .where(and(eq(purchaseRequestItems.userId, userId), eq(purchaseRequestItems.id, id))).for('update')
    const inspection = current?.purchaseInspection
    const boxIds = inspection?.parcels.flatMap((parcel) => parcel.boxes.map((box) => box.id)) ?? []
    if (!inspection || inspection.revision < 1 || !boxIds.length) throw new Error('저장된 검수 박스가 없습니다.')
    if (boxIds.every((boxId) => inspection.boxNumbers?.[boxId])) return inspection
    const boxNumbers = await assignInspectionBoxNumbers(tx, userId, boxIds, inspection.boxNumbers ?? {})
    const updated = { ...inspection, boxNumbers, revision: inspection.revision + 1 }
    await tx.update(purchaseRequestItems).set({ purchaseInspection: updated })
      .where(and(eq(purchaseRequestItems.userId, userId), eq(purchaseRequestItems.id, id)))
    return updated
  })
}

export async function savePurchaseInspection(input: { userId: string; actorId: string; id: string; data: unknown }) {
  const parsed = purchaseInspectionInputSchema.parse(input.data)
  await ensurePurchasePaymentTrackingSchema()
  if (parsed.complete) await ensureSaasChinaOutboundSchema()
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`ecount-purchasing-sync:${input.userId}`}))`)
    const [current] = await tx.select().from(purchaseRequestItems)
      .where(and(eq(purchaseRequestItems.userId, input.userId), eq(purchaseRequestItems.id, input.id))).for('update')
    if (!current) return null
    if (!['purchase_completed', 'inspecting'].includes(current.status)) throw new Error('구매완료·검수 단계에서만 송장과 박스를 수정할 수 있습니다.')
    if ((current.purchaseInspection?.revision ?? 0) !== parsed.revision) throw new Error('다른 작업자가 검수 정보를 변경했습니다. 다시 열어 확인해주세요.')
    const stickerStatus = parsed.stickerStatus === undefined ? current.purchaseInspection?.stickerStatus : parsed.stickerStatus
    const inspection: PurchaseInspection = {
      version: 1, revision: parsed.revision + 1,
      expectedQuantity: current.purchaseInspection?.expectedQuantity ?? current.actualPurchaseQuantity ?? current.requestedQuantity,
      parcels: parsed.parcels, resolutionNote: parsed.resolutionNote,
      ...(stickerStatus === undefined ? {} : { stickerStatus }),
      checkedAt: parsed.complete ? new Date().toISOString() : null, checkedBy: parsed.complete ? input.actorId : null,
      hasReportedIssue: current.purchaseInspection?.hasReportedIssue === true,
    }
    const summary = parsed.complete ? validateInspectionCompletion(inspection, parsed.acknowledgeMismatch) : validateInspectionSave(inspection)
    inspection.boxNumbers = await assignInspectionBoxNumbers(
      tx, input.userId, inspection.parcels.flatMap((parcel) => parcel.boxes.map((box) => box.id)),
      current.purchaseInspection?.boxNumbers ?? {},
    )
    const receiveBulk = parsed.complete && purchaseArrivalWarehouse(current.rawData) === '대량창고'
    if (receiveBulk && summary.receivedQuantity > 0) {
      await receiveSaasChinaPurchaseArrivalInTransaction(tx, {
        userId: input.userId, createdBy: input.actorId, purchaseRequestItemId: current.id,
        sku: current.sku, productName: current.productName, optionName: current.optionName,
        quantity: summary.receivedQuantity, warehouseCode: '대량창고',
      })
    }
    const status = parsed.complete ? 'china_arrived' : 'inspecting'
    await tx.update(purchaseRequestItems).set({
      status, purchaseInspection: inspection,
      ...(parsed.complete ? {
        chinaReceivedAt: current.chinaReceivedAt ?? new Date(),
        rawData: {
          ...current.rawData,
          ...(receiveBulk ? { saasChinaMode: true } : {}),
          ...(current.outboundExpectedDate ? { purchaseDate: current.outboundExpectedDate } : {}),
        },
      } : {}),
      trackingNumber: inspection.parcels[0].trackingNumber,
      chinaReceivedQuantity: summary.quantityPending ? null : summary.receivedQuantity, updatedAt: new Date(),
    }).where(and(eq(purchaseRequestItems.userId, input.userId), eq(purchaseRequestItems.id, input.id)))
    return { inspection, summary, status }
  })
}

async function saveCompletedRequestPurchaseHistory(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  item: typeof purchaseRequestItems.$inferSelect,
  purchaseDate?: string,
) {
  const history = groupPurchase1688History([{
    sku: item.sku, status: item.status, reference: item.supplierOrderNumber, purchaseMethod: item.purchaseMethod,
    optionName: item.optionName, purchaseDate: item.rawData.purchaseDate ?? purchaseDate,
    requestDate: item.requestDate, outboundDate: item.outboundExpectedDate,
    actualQuantity: item.actualPurchaseQuantity, requestedQuantity: item.requestedQuantity, unitPriceCny: item.unitPriceCny,
  }]).get(item.sku)
  if (history?.length) await savePurchase1688History(tx, item.userId, history.map((entry) => ({ sku: item.sku, ...entry })))
}

export async function updatePurchaseRequestStatus(input: {
  userId: string
  id: string
  status: PurchaseRequestStatus
}) {
  await ensurePurchasePaymentTrackingSchema()
  if (input.status === 'purchase_completed') await ensurePurchaseFundLedgerSchema()
  if (input.status === 'china_arrived' || input.status === 'outbound_requested' || input.status === 'completed') {
    await ensureSaasChinaOutboundSchema()
  }
  const exchangeRateReference = input.status === 'requested'
    ? null
    : await getLatestCnyKrwReferenceRate()

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`ecount-purchasing-sync:${input.userId}`}))`)
    const [current] = await tx
      .select()
      .from(purchaseRequestItems)
      .where(and(eq(purchaseRequestItems.userId, input.userId), eq(purchaseRequestItems.id, input.id)))
      .limit(1)

    if (!current) return null
    if (current.status === input.status) return { id: current.id }
    if (current.purchaseInspection && ['china_arrived', 'outbound_requested', 'completed'].includes(current.status)
      && ['requested', 'purchased', 'purchase_completed', 'inspecting'].includes(input.status)) throw new Error('검수가 완료된 입고 기록을 이전 단계로 되돌릴 수 없습니다.')
    if (input.status === 'inspecting' && current.status !== 'purchase_completed') throw new Error('구매완료 항목만 검수로 이동할 수 있습니다.')
    if (input.status === 'inspecting' && !current.trackingNumber?.trim() && !current.purchaseInspection?.parcels.length) throw new Error('송장번호를 먼저 등록해주세요.')
    if (current.status === 'inspecting' && input.status !== 'china_arrived') throw new Error('검수 화면에서 검수를 완료해주세요.')
    if (['china_arrived', 'outbound_requested', 'completed'].includes(input.status)
      && ['requested', 'purchased', 'purchase_completed', 'inspecting'].includes(current.status)) {
      if (input.status !== 'china_arrived' || current.status !== 'inspecting' || !current.purchaseInspection?.checkedAt) throw new Error('송장별 박스 검수를 먼저 완료해주세요.')
      validateInspectionCompletion(current.purchaseInspection)
      if (current.chinaReceivedQuantity !== inspectionSummary(current.purchaseInspection).receivedQuantity) throw new Error('검수 수량이 변경되었습니다. 다시 확인해주세요.')
    }

    const saasChinaMode = usesSaasChinaInventory(current.rawData)
    if (saasChinaMode) {
      const hasSaasChinaLink = await hasSaasChinaPurchaseLinkInTransaction({
        tx,
        userId: input.userId,
        purchaseRequestItemId: current.id,
      })
      if (hasSaasChinaLink) {
        throw new Error('SaaS 중국재고에 입고된 발주는 중국출고 작업에서만 상태와 수량을 변경할 수 있습니다.')
      }
      if (input.status === 'outbound_requested' || input.status === 'completed') {
        throw new Error('SaaS 중국재고 연동 발주는 중국출고 작업에서 예약·출고완료 처리해주세요.')
      }
    }

    if (input.status === 'outbound_requested') {
      if (current.status === 'china_arrived') {
        await addChinaWarehouseStock(tx, current)
      }
      await subtractChinaWarehouseStock(tx, current)
    }
    if (input.status === 'completed') {
      if (current.status === 'china_arrived') {
        await addChinaWarehouseStock(tx, current)
      }
      await subtractChinaWarehouseStock(tx, current)
    }

    const values: Partial<typeof purchaseRequestItems.$inferInsert> = {
      status: input.status,
      updatedAt: new Date(),
    }
    if (input.status === 'inspecting' && !current.purchaseInspection) {
      values.purchaseInspection = createPurchaseInspection(current.actualPurchaseQuantity ?? current.requestedQuantity, current.trackingNumber)
      values.chinaReceivedQuantity = null
    }
    if (input.status !== 'requested' && !current.costExchangeRateKrw && exchangeRateReference) {
      values.costExchangeRateKrw = String(exchangeRateReference.rate)
      values.costExchangeRateDate = exchangeRateReference.date ?? todayKstDate()
    }
    if (input.status === 'purchased') {
      values.requestDate = current.requestDate ?? todayKstDate()
      values.actualPurchaseQuantity = current.actualPurchaseQuantity ?? current.requestedQuantity
      if (!current.purchaseManagementCode) {
        const assignment = await nextPurchaseManagementAssignment(tx, current)
        values.sequence = assignment.sequence
        values.buyerCode = assignment.buyerCode
        values.buyerName = current.buyerName ?? assignment.buyerName
        values.purchaseManagementCode = assignment.purchaseManagementCode
      }
    }
    if (input.status === 'china_arrived') {
      values.chinaReceivedAt = current.chinaReceivedAt ?? new Date()
      values.chinaReceivedQuantity = current.chinaReceivedQuantity ?? purchaseQuantity(current)
      values.rawData = {
        ...current.rawData,
        ...(current.outboundExpectedDate ? { purchaseDate: current.outboundExpectedDate } : {}),
      }
    }

    const [row] = await tx
      .update(purchaseRequestItems)
      .set(values)
      .where(and(eq(purchaseRequestItems.userId, input.userId), eq(purchaseRequestItems.id, input.id)))
      .returning({ id: purchaseRequestItems.id })

    if (row && input.status === 'purchase_completed') {
      await saveCompletedRequestPurchaseHistory(tx, { ...current, status: input.status }, todayKstDate())
    }
    if (row && current.status === 'purchased' && input.status === 'purchase_completed') {
      await recordPurchaseCompletionInTransaction(tx, {
        userId: input.userId, itemId: current.id, occurredOn: todayKstDate(),
        fallbackExchangeRateKrw: exchangeRateReference?.rate ?? 200,
      })
    }

    return row ?? null
  })
}

export async function updatePurchaseRequestPlanFields(input: {
  userId: string
  id: string
  memo?: string | null
  manualUrgent?: boolean | null
  requestDate?: string | null
  requestedQuantity?: number
  actualPurchaseQuantity?: number | null
  chinaReceivedQuantity?: number | null
  outboundRequestedQuantity?: number | null
  supplierOrderNumber?: string | null
  trackingNumber?: string | null
  outboundExpectedDate?: string | null
  purchaseMethod?: string | null
  purchasePriceComparison?: ActualPurchasePrices
  purchaseConfirmed?: boolean
  paymentStatus?: PurchasePaymentStatus
  bulkPaymentPending?: boolean
  bulkPaymentDueDate?: string | null
  buyerCode?: string | null
  buyerName?: string | null
  delayReason?: PurchaseDelayReason | null
  delayNote?: string | null
  applyDelayReasonToItem?: boolean
  saasChinaMode?: boolean
  arrivalWarehouseCode?: PurchaseArrivalWarehouse
  /** Internal optimistic-concurrency guard for browser-assisted 1688 lookups. */
  expectedSupplierOrderNumber?: string
  /** Never let an asynchronous lookup replace an existing manual inspection. */
  requireEmptyTrackingNumber?: boolean
}) {
  await ensurePurchasePaymentTrackingSchema()
  if (input.saasChinaMode !== undefined || input.arrivalWarehouseCode !== undefined || input.chinaReceivedQuantity !== undefined || input.outboundRequestedQuantity !== undefined) {
    await ensureSaasChinaOutboundSchema()
  }
  const requestedQuantity = normalizePurchaseRequestQuantity(input.requestedQuantity)
  const actualPurchaseQuantity = normalizeOptionalPurchaseRequestQuantity(input.actualPurchaseQuantity)
  const chinaReceivedQuantity = normalizeOptionalPurchaseRequestQuantity(input.chinaReceivedQuantity)
  const outboundRequestedQuantity = normalizeOptionalPurchaseRequestQuantity(input.outboundRequestedQuantity)
  if (requestedQuantity === null) return null
  if (actualPurchaseQuantity === null) return null
  if (chinaReceivedQuantity === null) return null
  if (outboundRequestedQuantity === null) return null
  const now = new Date()
  const mayReconcileFund = input.supplierOrderNumber !== undefined
    || requestedQuantity !== undefined
    || actualPurchaseQuantity !== undefined
  if (mayReconcileFund) await ensurePurchaseFundLedgerSchema()
  const exchangeRateReference = input.paymentStatus === undefined && !mayReconcileFund
    ? null
    : await getLatestCnyKrwReferenceRate()
  const values: Partial<typeof purchaseRequestItems.$inferInsert> = {
    updatedAt: now,
  }
  if (input.memo !== undefined) values.memo = emptyToNull(input.memo)
  if (requestedQuantity !== undefined) values.requestedQuantity = requestedQuantity
  if (input.requestDate !== undefined) {
    values.requestDate = input.requestDate || null
  }
  if (actualPurchaseQuantity !== undefined) values.actualPurchaseQuantity = actualPurchaseQuantity
  if (chinaReceivedQuantity !== undefined) values.chinaReceivedQuantity = chinaReceivedQuantity
  if (input.supplierOrderNumber !== undefined) {
    values.supplierOrderNumber = emptyToNull(input.supplierOrderNumber)
  }
  if (input.trackingNumber !== undefined) {
    values.trackingNumber = emptyToNull(input.trackingNumber)
  }
  if (input.outboundExpectedDate !== undefined) {
    values.outboundExpectedDate = input.outboundExpectedDate || null
  }
  if (input.purchaseMethod !== undefined) {
    values.purchaseMethod = emptyToNull(input.purchaseMethod)
  }
  if (input.purchaseConfirmed !== undefined) {
    values.purchaseConfirmed = input.purchaseConfirmed
  }
  if (input.paymentStatus !== undefined) {
    values.paymentStatus = input.paymentStatus
    values.paymentPaidAt = input.paymentStatus === 'paid' ? now : null
  }
  if (input.bulkPaymentPending !== undefined) {
    values.bulkPaymentPending = input.bulkPaymentPending
    if (!input.bulkPaymentPending) values.bulkPaymentDueDate = null
  }
  if (input.bulkPaymentDueDate !== undefined) {
    values.bulkPaymentDueDate = input.bulkPaymentDueDate || null
  }
  if (input.buyerCode !== undefined) {
    const buyerCode = normalizePurchaseBuyerCode(input.buyerCode)
    values.buyerCode = buyerCode
    values.buyerName = PURCHASE_BUYERS[buyerCode]
  } else if (input.buyerName !== undefined) {
    values.buyerName = emptyToNull(input.buyerName)
  }
  if (input.delayReason !== undefined) {
    values.delayReason = input.delayReason
    values.delayRecordedAt = input.delayReason ? now : null
    if (input.delayReason === null && input.delayNote === undefined) values.delayNote = null
  }
  if (input.delayNote !== undefined) {
    values.delayNote = emptyToNull(input.delayNote)
    if (input.delayReason === undefined) values.delayRecordedAt = values.delayNote ? now : null
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`ecount-purchasing-sync:${input.userId}`}))`)
    const [current] = await tx
      .select()
      .from(purchaseRequestItems)
      .where(and(eq(purchaseRequestItems.userId, input.userId), eq(purchaseRequestItems.id, input.id)))
      .limit(1)

    if (!current) return null

    if (input.manualUrgent !== undefined && current.status !== 'purchased') {
      throw new Error('발주요청 단계에서만 긴급구매를 설정할 수 있습니다.')
    }

    if (
      input.expectedSupplierOrderNumber !== undefined
      && emptyToNull(current.supplierOrderNumber) !== emptyToNull(input.expectedSupplierOrderNumber)
    ) {
      throw new Error('주문서번호가 변경되어 1688 송장 조회 결과를 저장하지 않았습니다.')
    }
    if (input.requireEmptyTrackingNumber) {
      if (current.status !== 'purchase_completed') {
        throw new Error('구매완료 상태의 항목에만 1688 송장을 자동 등록할 수 있습니다.')
      }
      if (current.trackingNumber?.trim() || current.purchaseInspection?.parcels.length) {
        throw new Error('이미 등록된 송장 또는 검수 정보가 있어 1688 조회 결과를 덮어쓰지 않았습니다.')
      }
    }

    const effectiveBulkPaymentPending = input.bulkPaymentPending ?? current.bulkPaymentPending
    if (current.purchaseInspection) {
      if (requestedQuantity !== undefined && requestedQuantity !== current.requestedQuantity) throw new Error('검수를 시작한 항목의 발주수량은 변경할 수 없습니다.')
      if (actualPurchaseQuantity !== undefined && actualPurchaseQuantity !== current.actualPurchaseQuantity) throw new Error('검수를 시작한 항목의 구매수량은 변경할 수 없습니다.')
      if (chinaReceivedQuantity !== undefined && chinaReceivedQuantity !== current.chinaReceivedQuantity) throw new Error('검수 기록이 있는 입고수량은 검수 화면에서 관리해주세요.')
      if (input.trackingNumber !== undefined && values.trackingNumber !== current.trackingNumber) throw new Error('송장번호는 송장·검수 화면에서 수정해주세요.')
    }
    if (input.trackingNumber?.trim() && current.status === 'purchase_completed' && !current.purchaseInspection) {
      values.status = 'inspecting'
      values.purchaseInspection = createPurchaseInspection(actualPurchaseQuantity ?? current.actualPurchaseQuantity ?? current.requestedQuantity, input.trackingNumber)
      values.trackingNumber = values.purchaseInspection.parcels[0]?.trackingNumber ?? null
      values.chinaReceivedQuantity = null
    }
    if (input.bulkPaymentDueDate && !effectiveBulkPaymentPending) return null

    const supplierOrderNumber = input.supplierOrderNumber === undefined
      ? undefined
      : emptyToNull(input.supplierOrderNumber)
    const supplierOrderNumberChanged = supplierOrderNumber !== undefined
      && supplierOrderNumber !== emptyToNull(current.supplierOrderNumber)
    const requestedQuantityChanged = requestedQuantity !== undefined
      && requestedQuantity !== current.requestedQuantity
    const actualPurchaseQuantityChanged = actualPurchaseQuantity !== undefined
      && actualPurchaseQuantity !== current.actualPurchaseQuantity
    const shouldReconcileFund = (supplierOrderNumberChanged && supplierOrderNumber !== null)
      || requestedQuantityChanged
      || actualPurchaseQuantityChanged

    if (input.paymentStatus !== undefined && !current.costExchangeRateKrw && exchangeRateReference) {
      values.costExchangeRateKrw = String(exchangeRateReference.rate)
      values.costExchangeRateDate = exchangeRateReference.date ?? todayKstDate()
    }

    const currentSaasChinaMode = usesSaasChinaInventory(current.rawData)
    if (input.arrivalWarehouseCode && (
      input.saasChinaMode === false || !['purchased', 'purchase_completed', 'inspecting'].includes(current.status)
    )) {
      throw new Error('입고 창고는 중국창고도착 전에만 변경할 수 있습니다.')
    }
    if (input.saasChinaMode !== undefined) {
      const canChangeSaasMode = current.status === 'purchased' || current.status === 'purchase_completed' || current.status === 'inspecting'
      if (!canChangeSaasMode && input.saasChinaMode !== currentSaasChinaMode) {
        throw new Error('SaaS 중국재고 연동은 중국창고도착 전에만 변경할 수 있습니다.')
      }
      if (!input.saasChinaMode && currentSaasChinaMode) {
        const hasLink = await hasSaasChinaPurchaseLinkInTransaction({
          tx,
          userId: input.userId,
          purchaseRequestItemId: current.id,
        })
        if (hasLink) {
          throw new Error('이미 SaaS 중국재고에 입고된 발주는 연동을 해제할 수 없습니다.')
        }
      }
    }
    const saasChinaMode = input.arrivalWarehouseCode ? true : input.saasChinaMode ?? currentSaasChinaMode
    const saasChinaModeChanged = saasChinaMode !== currentSaasChinaMode
    if (saasChinaMode && outboundRequestedQuantity !== undefined) {
      throw new Error('SaaS 중국재고 연동 발주의 출고요청수량은 중국출고 작업에서만 변경할 수 있습니다.')
    }

    const pricePatch = input.purchasePriceComparison
    if (pricePatch && current.status !== 'purchase_completed' && current.status !== 'inspecting') {
      throw new Error('현재 발주 단계에서는 해당 구매가격을 수정할 수 없습니다.')
    }

    if (saasChinaModeChanged || input.arrivalWarehouseCode || outboundRequestedQuantity !== undefined || pricePatch || input.manualUrgent !== undefined) {
      values.rawData = {
        ...current.rawData,
        ...(pricePatch ? { purchasePriceComparison: { ...readPurchasePriceComparison(current.rawData), ...pricePatch } } : {}),
        ...(saasChinaModeChanged ? { saasChinaMode } : {}),
        ...(input.arrivalWarehouseCode ? { arrivalWarehouseCode: input.arrivalWarehouseCode } : {}),
        ...(outboundRequestedQuantity !== undefined ? { outboundRequestedQuantity } : {}),
      }
      if (typeof input.manualUrgent === 'boolean') values.rawData.manualUrgent = input.manualUrgent
      if (input.manualUrgent === null) delete values.rawData.manualUrgent
    }
    if (chinaReceivedQuantity !== undefined) {
      if (saasChinaMode) {
        if (current.status !== 'china_arrived') {
          throw new Error('SaaS 중국재고 연동 발주의 중국도착수량은 중국창고도착 이후에만 수정할 수 있습니다.')
        }
        await adjustSaasChinaPurchaseArrivalQuantityInTransaction({
          tx,
          userId: input.userId,
          createdBy: input.userId,
          purchaseRequestItemId: current.id,
          quantity: chinaReceivedQuantity,
        })
      } else {
        await adjustChinaWarehouseArrivalQuantity(tx, current, chinaReceivedQuantity)
      }
    }
    if (outboundRequestedQuantity !== undefined && current.status === 'outbound_requested') {
      await adjustChinaWarehouseOutboundQuantity(tx, current, outboundRequestedQuantity)
    }

    const [row] = await tx
      .update(purchaseRequestItems)
      .set(values)
      .where(and(eq(purchaseRequestItems.userId, input.userId), eq(purchaseRequestItems.id, input.id)))
      .returning({ id: purchaseRequestItems.id })

    if (!row) return null

    if (input.supplierOrderNumber !== undefined || actualPurchaseQuantity !== undefined) {
      await saveCompletedRequestPurchaseHistory(tx, {
        ...current,
        supplierOrderNumber: input.supplierOrderNumber === undefined ? current.supplierOrderNumber : emptyToNull(input.supplierOrderNumber),
        actualPurchaseQuantity: actualPurchaseQuantity ?? current.actualPurchaseQuantity,
        purchaseMethod: input.purchaseMethod === undefined ? current.purchaseMethod : emptyToNull(input.purchaseMethod),
      })
    }

    if (current.bulkPaymentPending && current.paymentStatus !== 'paid' && input.paymentStatus === 'paid') {
      await recordSsjBulkPayments(tx, input.userId, [row.id])
    }

    if (shouldReconcileFund) {
      await reconcilePurchaseFundDebitsInTransaction(tx, {
        userId: input.userId,
        fallbackExchangeRateKrw: exchangeRateReference?.rate ?? 200,
        existingEntryMode: 'preserve',
        supplierOrderNumber: supplierOrderNumberChanged
          && requestedQuantity === undefined
          && actualPurchaseQuantity === undefined
          ? supplierOrderNumber
          : undefined,
      })
    }

    let excludedRecommendationCount = 0
    if (input.applyDelayReasonToItem && input.delayReason) {
      const purchasingStatus = purchaseDelayReasonToItemStatus(input.delayReason)
      await tx
        .update(products)
        .set({
          purchasingStatus,
          purchasingStatusNote: emptyToNull(input.delayNote),
          purchasingStatusUpdatedAt: now,
          updatedAt: now,
        })
        .where(and(
          eq(products.userId, input.userId),
          eq(products.internalSku, current.sku),
        ))

      if (purchasingStatus === 'discontinued') {
        const hiddenRows = await tx
          .update(purchaseRequestItems)
          .set({ requestedQuantity: 0, updatedAt: now })
          .where(and(
            eq(purchaseRequestItems.userId, input.userId),
            eq(purchaseRequestItems.sku, current.sku),
            eq(purchaseRequestItems.status, 'requested'),
            gt(purchaseRequestItems.requestedQuantity, 0),
            sql`${purchaseRequestItems.rawData}->>'source' = 'auto_purchase_recommendation'`,
          ))
          .returning({ id: purchaseRequestItems.id })
        excludedRecommendationCount = hiddenRows.length
      }
    }

    return { ...row, excludedRecommendationCount }
  })
}

/**
 * Stores tracking numbers received from the user's authenticated 1688 browser
 * session. The existing plan-field service still owns the status transition and
 * inspection setup; the guards only make an asynchronous browser result safe.
 */
export async function applyPurchaseRequest1688TrackingLookup(input: {
  userId: string
  id: string
  supplierOrderNumber: string
  trackingNumbers: string[]
  /** User-requested recovery for a legacy auto-collected logistics identifier. */
  replaceUninspectedInspection?: boolean
}) {
  const supplierOrderNumber = input.supplierOrderNumber.trim()
  if (!/^\d{10,40}$/.test(supplierOrderNumber)) {
    throw new Error('1688 주문번호 형식을 확인해주세요.')
  }

  const trackingByNormalizedValue = new Map<string, string>()
  for (const value of input.trackingNumbers) {
    const trackingNumber = value.trim()
    if (!trackingNumber || trackingNumber.length > 100) continue
    const key = trackingNumber.toUpperCase()
    if (!trackingByNormalizedValue.has(key)) trackingByNormalizedValue.set(key, trackingNumber)
  }
  const trackingNumbers = Array.from(trackingByNormalizedValue.values())
  if (trackingNumbers.length === 0 || trackingNumbers.length > 100) {
    throw new Error('1688에서 유효한 송장번호를 찾지 못했습니다.')
  }

  if (input.replaceUninspectedInspection) {
    return db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`ecount-purchasing-sync:${input.userId}`}))`)
      const [current] = await tx.select().from(purchaseRequestItems)
        .where(and(eq(purchaseRequestItems.userId, input.userId), eq(purchaseRequestItems.id, input.id)))
        .for('update')
      if (!current) return null
      if (emptyToNull(current.supplierOrderNumber) !== emptyToNull(supplierOrderNumber)) {
        throw new Error('주문서번호가 변경되어 1688 송장 조회 결과를 저장하지 않았습니다.')
      }
      if (current.status !== 'inspecting' || !current.purchaseInspection) {
        throw new Error('검수를 시작하기 전의 검수 항목만 1688 송장을 다시 수집할 수 있습니다.')
      }

      const previousInspection = current.purchaseInspection
      const isUntouchedInspection = !previousInspection.hasReportedIssue
        && !previousInspection.checkedAt
        && !previousInspection.checkedBy
        && !previousInspection.resolutionNote.trim()
        && current.chinaReceivedQuantity === null
        && previousInspection.parcels.every((parcel) => parcel.boxes.every((box) => (
          box.quantity === null
          && box.lengthCm === null
          && box.widthCm === null
          && box.heightCm === null
          && box.weightKg === null
        )))
      if (!isUntouchedInspection) {
        throw new Error('이미 검수 수량·박스 정보를 입력한 항목입니다. 송장·검수에서 직접 확인해주세요.')
      }

      const replacementInspection: PurchaseInspection = {
        ...previousInspection,
        parcels: createPurchaseInspection(previousInspection.expectedQuantity, trackingNumbers.join('\n')).parcels,
        revision: previousInspection.revision + 1,
      }
      const trackingNumber = replacementInspection.parcels[0]?.trackingNumber ?? null
      await tx.update(purchaseRequestItems).set({
        trackingNumber,
        purchaseInspection: replacementInspection,
        chinaReceivedQuantity: null,
        updatedAt: new Date(),
      }).where(and(eq(purchaseRequestItems.userId, input.userId), eq(purchaseRequestItems.id, input.id)))
      return { ...current, trackingNumber, purchaseInspection: replacementInspection }
    })
  }

  return updatePurchaseRequestPlanFields({
    userId: input.userId,
    id: input.id,
    expectedSupplierOrderNumber: supplierOrderNumber,
    requireEmptyTrackingNumber: true,
    trackingNumber: trackingNumbers.join('\n'),
  })
}

export async function updatePurchaseRequestBulkPaymentDeposit(input: {
  userId: string
  id: string
  depositCny: number
  depositPaidAt: string | null
  depositMemo: string | null
}) {
  await ensurePurchasePaymentTrackingSchema()
  if (!Number.isFinite(input.depositCny) || input.depositCny < 0) {
    throw new Error('선금은 0 이상의 숫자로 입력해주세요.')
  }

  const depositCny = roundMoney(input.depositCny)
  const exchangeRateReference = await getLatestCnyKrwReferenceRate()
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`ecount-purchasing-sync:${input.userId}`}))`)
    const [current] = await tx
      .select({
        id: purchaseRequestItems.id,
        bulkPaymentPending: purchaseRequestItems.bulkPaymentPending,
        requestedQuantity: purchaseRequestItems.requestedQuantity,
        actualPurchaseQuantity: purchaseRequestItems.actualPurchaseQuantity,
        costExchangeRateKrw: purchaseRequestItems.costExchangeRateKrw,
        specialPriceCny: sql<string | null>`NULLIF(${products.metadata}->'esa009m'->>'특가(元)', '')`,
        newCostCny: sql<string | null>`NULLIF(${products.metadata}->'esa009m'->>'신규원가(元)', '')`,
      })
      .from(purchaseRequestItems)
      .leftJoin(products, and(
        eq(products.userId, purchaseRequestItems.userId),
        eq(products.internalSku, purchaseRequestItems.sku),
      ))
      .where(and(
        eq(purchaseRequestItems.userId, input.userId),
        eq(purchaseRequestItems.id, input.id),
      ))
      .limit(1)

    if (!current || !current.bulkPaymentPending) return null

    const costs = calculatePurchaseCosts({
      requestedQuantity: purchaseCostQuantity(current),
      specialPriceCny: current.specialPriceCny,
      newCostCny: current.newCostCny,
      exchangeRateKrw: current.costExchangeRateKrw ?? exchangeRateReference.rate,
    })
    if (costs.totalCostYuan === null || costs.totalCostKrw === null) {
      throw new Error('상품 원가와 적용환율을 확인한 뒤 선금을 입력해주세요.')
    }
    if (depositCny > costs.totalCostYuan + 0.001) {
      throw new Error(`선금은 현재 발주금액 ${costs.totalCostYuan.toLocaleString('ko-KR')}元을 넘을 수 없습니다.`)
    }

    const appliedExchangeRate = calculateAppliedPurchaseExchangeRateKrw(
      current.costExchangeRateKrw ?? exchangeRateReference.rate,
    )
    if (depositCny > 0 && appliedExchangeRate === null) {
      throw new Error('적용환율을 확인한 뒤 선금을 입력해주세요.')
    }

    const isClearing = depositCny === 0
    const [row] = await tx
      .update(purchaseRequestItems)
      .set({
        bulkPaymentDepositCny: String(depositCny),
        bulkPaymentDepositKrw: String(isClearing ? 0 : Math.round(depositCny * appliedExchangeRate!)),
        bulkPaymentDepositPaidAt: isClearing ? null : input.depositPaidAt || todayKstDate(),
        bulkPaymentDepositMemo: isClearing ? null : emptyToNull(input.depositMemo),
        updatedAt: new Date(),
      })
      .where(and(
        eq(purchaseRequestItems.userId, input.userId),
        eq(purchaseRequestItems.id, input.id),
      ))
      .returning({ id: purchaseRequestItems.id })

    return row ?? null
  })
}

/**
 * Marks the selected bulk-payment rows as paid without advancing the purchase
 * lifecycle or touching either China or domestic inventory. The payment-flow
 * lists use this state to hide an already-settled bulk balance.
 */
export async function completeBulkPaymentPurchaseRequestItems(input: {
  userId: string
  ids: string[]
}) {
  const ids = Array.from(new Set(input.ids))
  if (ids.length === 0) {
    return { completedIds: [], ineligibleIds: [], missingIds: [] }
  }

  await ensurePurchasePaymentTrackingSchema()

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`ecount-purchasing-sync:${input.userId}`}))`)
    const workspaceRows = await tx
      .select({
        id: purchaseRequestItems.id,
        status: purchaseRequestItems.status,
        bulkPaymentPending: purchaseRequestItems.bulkPaymentPending,
      })
      .from(purchaseRequestItems)
      .where(and(
        eq(purchaseRequestItems.userId, input.userId),
        inArray(purchaseRequestItems.id, ids),
      ))

    const workspaceIds = new Set(workspaceRows.map((row) => row.id))
    const eligibleIds = workspaceRows
      .filter((row) => (
        ACTIVE_PURCHASE_PAYMENT_STATUSES.includes(row.status as (typeof ACTIVE_PURCHASE_PAYMENT_STATUSES)[number])
        && row.bulkPaymentPending
      ))
      .map((row) => row.id)

    const completedRows = eligibleIds.length === 0
      ? []
      : await tx
        .update(purchaseRequestItems)
        .set({
          paymentStatus: 'paid',
          // Keep an existing paid-at timestamp when this is only clearing a
          // stale bulk-pending marker from a previously paid item.
          paymentPaidAt: sql`COALESCE(${purchaseRequestItems.paymentPaidAt}, now())`,
          bulkPaymentPending: false,
          bulkPaymentDueDate: null,
          updatedAt: new Date(),
        })
        .where(and(
          eq(purchaseRequestItems.userId, input.userId),
          inArray(purchaseRequestItems.id, eligibleIds),
          inArray(purchaseRequestItems.status, [...ACTIVE_PURCHASE_PAYMENT_STATUSES]),
          eq(purchaseRequestItems.bulkPaymentPending, true),
        ))
        .returning({ id: purchaseRequestItems.id })

    await recordSsjBulkPayments(tx, input.userId, completedRows.map((row) => row.id))
    const completedIds = new Set(completedRows.map((row) => row.id))
    return {
      completedIds: [...completedIds],
      ineligibleIds: [...workspaceIds].filter((id) => !completedIds.has(id)),
      missingIds: ids.filter((id) => !workspaceIds.has(id)),
    }
  })
}

export async function updatePurchaseRequestPlanFieldsBulk(input: {
  userId: string
  ids: string[]
  buyerCode?: string | null
  bulkPaymentPending?: boolean
  bulkPaymentDueDate?: string | null
}) {
  await ensurePurchasePaymentTrackingSchema()

  const ids = Array.from(new Set(input.ids))
  if (ids.length === 0) return []
  if (input.bulkPaymentDueDate !== undefined && input.bulkPaymentPending === undefined) {
    throw new Error('대량결제 예정일을 변경하려면 대량결제대기 여부도 함께 지정해야 합니다.')
  }
  if (input.bulkPaymentPending === false && input.bulkPaymentDueDate) {
    throw new Error('대량결제대기 해제 시 예정일을 지정할 수 없습니다.')
  }

  const values: Partial<typeof purchaseRequestItems.$inferInsert> = {
    updatedAt: new Date(),
  }
  if (input.buyerCode !== undefined) {
    const buyerCode = normalizePurchaseBuyerCode(input.buyerCode)
    values.buyerCode = buyerCode
    values.buyerName = PURCHASE_BUYERS[buyerCode]
  }
  if (input.bulkPaymentPending !== undefined) {
    values.bulkPaymentPending = input.bulkPaymentPending
    values.bulkPaymentDueDate = input.bulkPaymentPending
      ? input.bulkPaymentDueDate || null
      : null
  }

  if (input.buyerCode === undefined && input.bulkPaymentPending === undefined) return []

  return db
    .update(purchaseRequestItems)
    .set(values)
    .where(and(
      eq(purchaseRequestItems.userId, input.userId),
      inArray(purchaseRequestItems.id, ids),
    ))
    .returning({ id: purchaseRequestItems.id })
}

export function normalizePurchaseRequestQuantity(value: unknown) {
  if (value === undefined || value === null || value === '') return undefined
  const quantity = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(quantity) || quantity < 1) return null
  return quantity
}

export function normalizeOptionalPurchaseRequestQuantity(value: unknown) {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  const quantity = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(quantity) || quantity < 0) return null
  return quantity
}

export function getOutboundRequestedQuantity(item: {
  rawData: Record<string, unknown>
  chinaReceivedQuantity: number | null
  actualPurchaseQuantity: number | null
  requestedQuantity: number
}) {
  const rawQuantity = item.rawData.outboundRequestedQuantity
  const outboundRequestedQuantity = typeof rawQuantity === 'number' ? rawQuantity : Number(rawQuantity)
  if (Number.isInteger(outboundRequestedQuantity) && outboundRequestedQuantity >= 0) {
    return outboundRequestedQuantity
  }
  return item.chinaReceivedQuantity ?? item.actualPurchaseQuantity ?? item.requestedQuantity
}

export function purchaseRequestOrderBy(sort?: string, order?: string, fallbackExchangeRateKrw = 0): SQL[] {
  const direction = order === 'asc' ? asc : desc
  const specialPriceCny = sql<number>`NULLIF(regexp_replace(COALESCE(${products.metadata}->'esa009m'->>'특가(元)', ''), '[^0-9.-]', '', 'g'), '')::numeric`
  const newCostCny = sql<number>`NULLIF(regexp_replace(COALESCE(${products.metadata}->'esa009m'->>'신규원가(元)', ''), '[^0-9.-]', '', 'g'), '')::numeric`
  const unitCostYuan = sql<number>`CASE
    WHEN ${specialPriceCny} > 0 THEN ${specialPriceCny}
    WHEN ${newCostCny} > 0 THEN ${newCostCny}
    ELSE NULL
  END`
  const baseExchangeRateKrw = sql<number>`COALESCE(${purchaseRequestItems.costExchangeRateKrw}, ${fallbackExchangeRateKrw})`
  const unitCostKrw = sql<number>`CASE
    WHEN ${unitCostYuan} IS NULL OR ${baseExchangeRateKrw} <= 0 THEN NULL
    ELSE ROUND(${unitCostYuan} * ${baseExchangeRateKrw} * 1.05)
  END`
  const costQuantity = sql<number>`COALESCE(${purchaseRequestItems.actualPurchaseQuantity}, ${purchaseRequestItems.requestedQuantity})`
  const totalCostYuan = sql<number>`COALESCE(${unitCostYuan}, 0) * ${costQuantity}`
  const totalCostKrw = sql<number>`COALESCE(${unitCostKrw}, 0) * ${costQuantity}`
  const purchaseDate = sql<Date>`COALESCE(${purchaseRequestItems.requestDate}, ${purchaseRequestItems.createdAt}::date)`

  switch (sort) {
    case 'status':
      return [direction(purchaseRequestItems.status), desc(purchaseRequestItems.createdAt)]
    case 'productName':
      return [
        direction(purchaseRequestItems.productName),
        asc(purchaseRequestItems.sku),
        desc(purchaseRequestItems.createdAt),
      ]
    case 'sku':
      return [direction(purchaseRequestItems.sku), desc(purchaseRequestItems.createdAt)]
    case 'requestedQuantity':
      return [direction(purchaseRequestItems.requestedQuantity), desc(purchaseRequestItems.createdAt)]
    case 'unitCostYuan':
      return [direction(unitCostYuan), desc(purchaseRequestItems.createdAt)]
    case 'unitCostKrw':
      return [direction(unitCostKrw), desc(purchaseRequestItems.createdAt)]
    case 'totalCostYuan':
      return [direction(totalCostYuan), desc(purchaseRequestItems.createdAt)]
    case 'totalCostKrw':
      return [direction(totalCostKrw), desc(purchaseRequestItems.createdAt)]
    case 'requestDate':
      return [
        sql`${direction(purchaseRequestItems.requestDate)} NULLS LAST`,
        desc(purchaseRequestItems.createdAt),
        asc(purchaseRequestItems.id),
      ]
    case 'purchaseManagementCode':
      return [direction(purchaseRequestItems.purchaseManagementCode), desc(purchaseRequestItems.createdAt)]
    case 'buyerName':
      return [direction(purchaseRequestItems.buyerName), desc(purchaseRequestItems.createdAt)]
    case 'createdAt':
      return [direction(purchaseRequestItems.createdAt)]
    default:
      return [
        desc(purchaseDate),
        asc(purchaseRequestItems.productName),
        asc(purchaseRequestItems.sku),
        asc(purchaseRequestItems.optionName),
        desc(purchaseRequestItems.createdAt),
      ]
  }
}

export async function deletePurchaseRequestItem(input: {
  userId: string
  id: string
  expectedStatus?: PurchaseRequestStatus
}) {
  const [, , exchangeRateReference] = await Promise.all([
    ensurePurchaseFundLedgerSchema(),
    ensureSaasChinaOutboundSchema(),
    getLatestCnyKrwReferenceRate(),
  ])
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`ecount-purchasing-sync:${input.userId}`}))`)
    const [item] = await tx
      .select({ id: purchaseRequestItems.id, status: purchaseRequestItems.status })
      .from(purchaseRequestItems)
      .where(and(eq(purchaseRequestItems.userId, input.userId), eq(purchaseRequestItems.id, input.id)))
      .limit(1)
      .for('update')

    if (!item) return null
    if (input.expectedStatus && item.status !== input.expectedStatus) {
      throw new Error('발주 상태가 변경되어 삭제 대상에서 제외했습니다.')
    }

    await reconcilePurchaseFundDebitsInTransaction(tx, {
      userId: input.userId,
      fallbackExchangeRateKrw: exchangeRateReference.rate,
      existingEntryMode: 'preserve',
    })

    if (await hasSaasChinaPurchaseLinkInTransaction({
      tx,
      userId: input.userId,
      purchaseRequestItemId: item.id,
    })) {
      throw new Error('SaaS 중국재고 또는 중국출고와 연결된 발주는 삭제할 수 없습니다.')
    }

    const movements = await tx
      .select()
      .from(chinaWarehouseInventoryMovements)
      .where(and(
        eq(chinaWarehouseInventoryMovements.userId, input.userId),
        eq(chinaWarehouseInventoryMovements.purchaseRequestItemId, input.id),
      ))

    for (const movement of movements) {
      await tx
        .update(chinaWarehouseInventory)
        .set({
          totalQuantity: sql`${chinaWarehouseInventory.totalQuantity} - ${movement.delta}`,
          availableQuantity: sql`${chinaWarehouseInventory.availableQuantity} - ${movement.delta}`,
          updatedAt: new Date(),
        })
        .where(eq(chinaWarehouseInventory.id, movement.inventoryId))
    }

    await tx
      .delete(purchaseRequestItems)
      .where(and(eq(purchaseRequestItems.userId, input.userId), eq(purchaseRequestItems.id, input.id)))

    await tx
      .delete(chinaWarehouseInventory)
      .where(and(
        eq(chinaWarehouseInventory.userId, input.userId),
        eq(chinaWarehouseInventory.totalQuantity, 0),
        eq(chinaWarehouseInventory.availableQuantity, 0),
      ))

    return { id: input.id }
  })
}

export async function deletePurchaseRequestItemsWithoutInventoryMovements(input: {
  userId: string
  ids: string[]
}) {
  const ids = Array.from(new Set(input.ids))
  if (ids.length === 0) {
    return { deletedIds: [], inventoryLinkedIds: [], ineligibleIds: [], missingIds: [] }
  }

  await Promise.all([
    ensureIgnoredPurchasingItemsTable(),
    ensureSaasChinaOutboundSchema(),
  ])

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`ecount-purchasing-sync:${input.userId}`}))`)
    const workspaceRows = await tx
      .select()
      .from(purchaseRequestItems)
      .where(and(
        eq(purchaseRequestItems.userId, input.userId),
        inArray(purchaseRequestItems.id, ids),
      ))
    const workspaceIds = new Set(workspaceRows.map((row) => row.id))
    const eligibleRows = workspaceRows.filter((row) => (
      ACTIVE_PURCHASE_PAYMENT_STATUSES.includes(row.status as (typeof ACTIVE_PURCHASE_PAYMENT_STATUSES)[number])
      && !row.supplierOrderNumber?.trim()
    ))
    const eligibleIds = new Set(eligibleRows.map((row) => row.id))

    const movementRows = eligibleIds.size === 0
      ? []
      : await tx
        .select({ purchaseRequestItemId: chinaWarehouseInventoryMovements.purchaseRequestItemId })
        .from(chinaWarehouseInventoryMovements)
        .where(and(
          eq(chinaWarehouseInventoryMovements.userId, input.userId),
          inArray(chinaWarehouseInventoryMovements.purchaseRequestItemId, [...eligibleIds]),
        ))
    const saasLinkRows = eligibleIds.size === 0
      ? []
      : await tx
        .select({ purchaseRequestItemId: saasChinaPurchaseLinks.purchaseRequestItemId })
        .from(saasChinaPurchaseLinks)
        .where(and(
          eq(saasChinaPurchaseLinks.userId, input.userId),
          inArray(saasChinaPurchaseLinks.purchaseRequestItemId, [...eligibleIds]),
        ))
    const inventoryLinkedIds = new Set([
      ...movementRows.map((row) => row.purchaseRequestItemId),
      ...saasLinkRows.map((row) => row.purchaseRequestItemId),
    ])
    const deletableIds = [...eligibleIds].filter((id) => !inventoryLinkedIds.has(id))

    const deletedRows = deletableIds.length === 0
      ? []
      : await tx
        .delete(purchaseRequestItems)
        .where(and(
          eq(purchaseRequestItems.userId, input.userId),
          inArray(purchaseRequestItems.id, deletableIds),
          inArray(purchaseRequestItems.status, [...ACTIVE_PURCHASE_PAYMENT_STATUSES]),
          sql`NULLIF(BTRIM(COALESCE(${purchaseRequestItems.supplierOrderNumber}, '')), '') IS NULL`,
          sql`NOT EXISTS (
            SELECT 1
            FROM ${chinaWarehouseInventoryMovements}
            WHERE ${chinaWarehouseInventoryMovements.purchaseRequestItemId} = ${purchaseRequestItems.id}
          )`,
          sql`NOT EXISTS (
            SELECT 1
            FROM ${saasChinaPurchaseLinks}
            WHERE ${saasChinaPurchaseLinks.purchaseRequestItemId} = ${purchaseRequestItems.id}
          )`,
        ))
        .returning({ id: purchaseRequestItems.id })
    const deletedIds = new Set(deletedRows.map((row) => row.id))

    await ignorePurchasingItemsInTransaction(tx, {
      userId: input.userId,
      items: eligibleRows
        .filter((row) => deletedIds.has(row.id))
        .flatMap((row) => purchaseRequestItemIgnoreIdentityKeys(row).map((identityKey) => ({
          identityKey,
          reason: '사용자 삭제',
        }))),
    })

    return {
      deletedIds: [...deletedIds],
      inventoryLinkedIds: [...inventoryLinkedIds],
      ineligibleIds: [...workspaceIds].filter((id) => !eligibleIds.has(id)),
      missingIds: ids.filter((id) => !workspaceIds.has(id)),
    }
  })
}

export async function completeOutstandingPurchaseRequestItems(input: {
  userId: string
  ids: string[]
}) {
  const ids = Array.from(new Set(input.ids))
  if (ids.length === 0) {
    return { completedIds: [], ineligibleIds: [], missingIds: [] }
  }

  await Promise.all([
    ensurePurchasePaymentTrackingSchema(),
    ensureIgnoredPurchasingItemsTable(),
    ensureSaasChinaOutboundSchema(),
  ])

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`ecount-purchasing-sync:${input.userId}`}))`)
    const workspaceRows = await tx
      .select()
      .from(purchaseRequestItems)
      .where(and(
        eq(purchaseRequestItems.userId, input.userId),
        inArray(purchaseRequestItems.id, ids),
      ))
    const workspaceIds = new Set(workspaceRows.map((row) => row.id))
    const eligibleRows = workspaceRows.filter((row) => (
      isOutstandingPurchasePaymentRow(row) && row.status !== 'inspecting' && !usesSaasChinaInventory(row.rawData)
    ))
    const eligibleIds = eligibleRows.map((row) => row.id)

    const completedRows = eligibleIds.length === 0
      ? []
      : await tx
        .update(purchaseRequestItems)
        .set({
          status: 'completed',
          // Moving the raw source out of the replaceable Ecount namespace
          // keeps the completed row and its inventory movement history from
          // being cascade-deleted on a later raw-data upload.
          rawData: sql`${purchaseRequestItems.rawData} || jsonb_build_object(
            'originalSource', COALESCE(
              ${purchaseRequestItems.rawData}->>'originalSource',
              ${purchaseRequestItems.rawData}->>'source'
            ),
            'source', ${PAYMENT_FLOW_MANUALLY_COMPLETED_SOURCE},
            'paymentFlowManuallyCompleted', true,
            'paymentFlowCompletedAt', now()
          )`,
          updatedAt: new Date(),
        })
        .where(and(
          eq(purchaseRequestItems.userId, input.userId),
          inArray(purchaseRequestItems.id, eligibleIds),
          inArray(purchaseRequestItems.status, [...ACTIVE_PURCHASE_PAYMENT_STATUSES]),
          ne(purchaseRequestItems.status, 'inspecting'),
          sql`NULLIF(BTRIM(COALESCE(${purchaseRequestItems.supplierOrderNumber}, '')), '') IS NULL`,
          sql`COALESCE(${purchaseRequestItems.rawData}->'saasChinaMode', 'false'::jsonb) <> 'true'::jsonb`,
          sql`NOT EXISTS (
            SELECT 1
            FROM ${saasChinaPurchaseLinks}
            WHERE ${saasChinaPurchaseLinks.purchaseRequestItemId} = ${purchaseRequestItems.id}
          )`,
        ))
        .returning({ id: purchaseRequestItems.id })

    const completedIds = new Set(completedRows.map((row) => row.id))

    // Only touch inventory after the guarded update has actually claimed the
    // row. Another request may have filled an order number or changed status
    // after the initial read; those rows return no id and remain untouched.
    // Domestic inventory is separate and is never changed here.
    for (const row of eligibleRows) {
      if (!completedIds.has(row.id)) continue
      if (row.status === 'china_arrived') await addChinaWarehouseStock(tx, row)
      await subtractChinaWarehouseStock(tx, row)
    }

    await ignorePurchasingItemsInTransaction(tx, {
      userId: input.userId,
      items: eligibleRows
        .filter((row) => completedIds.has(row.id))
        .flatMap((row) => purchaseRequestItemIgnoreIdentityKeys(row).map((identityKey) => ({
          identityKey,
          reason: '결제 대기 목록 사용자 완료 처리',
        }))),
    })

    return {
      completedIds: [...completedIds],
      ineligibleIds: [...workspaceIds].filter((id) => !completedIds.has(id)),
      missingIds: ids.filter((id) => !workspaceIds.has(id)),
    }
  })
}

function isOutstandingPurchasePaymentRow(item: {
  status: PurchaseRequestStatus
  supplierOrderNumber: string | null
}) {
  return ACTIVE_PURCHASE_PAYMENT_STATUSES.includes(item.status as (typeof ACTIVE_PURCHASE_PAYMENT_STATUSES)[number])
    && !item.supplierOrderNumber?.trim()
}

function purchaseRequestItemIgnoreIdentityKeys(item: {
  sku: string
  purchaseManagementCode: string | null
  supplierOrderNumber: string | null
  rawData: Record<string, unknown>
}) {
  const source = typeof item.rawData.source === 'string' ? item.rawData.source : ''
  const stableOutboundOrderKey = Boolean(item.purchaseManagementCode?.trim())
    || isUniqueSupplierOrderIdentifier(item.supplierOrderNumber)
  const outboundEffectiveDate = typeof item.rawData.effectiveDate === 'string'
    ? item.rawData.effectiveDate.trim()
    : ''
  const identityInput = {
    source,
    sku: item.sku,
    purchaseManagementCode: item.purchaseManagementCode,
    supplierOrderNumber: item.supplierOrderNumber,
    fallbackDiscriminator: source === 'ecount_purchasing_snapshot_outbound'
      && stableOutboundOrderKey
      && outboundEffectiveDate
      ? outboundEffectiveDate
      : purchaseRequestItemFallbackDiscriminator(item.rawData),
    // One purchase line can leave China in several partial shipments. Each
    // outbound date/fallback key must remain independently closable.
    includeFallbackDiscriminator: source === 'ecount_purchasing_snapshot_outbound',
  }
  const keys = [purchasingItemIdentity(identityInput)]
  const isEcountSource = source === 'ecount_purchasing_replacement'
    || source.startsWith('ecount_purchasing_snapshot_')
  const isOutboundSource = source === 'ecount_purchasing_snapshot_outbound'

  if (isOutboundSource) {
    for (const componentMatchKey of purchaseRequestItemOutboundComponentMatchKeys(item.rawData)) {
      keys.push(purchasingOutboundComponentIdentity({
        source,
        sku: item.sku,
        purchaseManagementCode: item.purchaseManagementCode,
        componentMatchKey,
      }))
    }
  }

  // Strong purchase identifiers survive stage/source changes. Do not add an
  // order-wide key for outbound rows because one purchase may have several
  // independently managed split-shipment dates.
  if (isEcountSource && !isOutboundSource) {
    const orderIdentity = purchasingItemOrderIdentity(identityInput)
    if (orderIdentity) keys.push(orderIdentity)
  }

  // Purchase-history and China-arrival rows share the same durable bridge
  // fallback even when both order identifiers are absent. Save its sibling
  // source alias so a partial raw-data refresh cannot revive the other stage.
  if (!purchasingItemOrderIdentity(identityInput)) {
    const siblingSource = source === 'ecount_purchasing_snapshot_purchase_completed'
      ? 'ecount_purchasing_snapshot_china_arrived'
      : source === 'ecount_purchasing_snapshot_china_arrived'
        ? 'ecount_purchasing_snapshot_purchase_completed'
        : null
    if (siblingSource) keys.push(purchasingItemIdentity({ ...identityInput, source: siblingSource }))
  }

  return [...new Set(keys)]
}

function purchaseRequestItemOutboundComponentMatchKeys(rawData: Record<string, unknown>) {
  const directKeys = Array.isArray(rawData.componentMatchKeys)
    ? rawData.componentMatchKeys
    : []
  const componentKeys = Array.isArray(rawData.outboundComponents)
    ? rawData.outboundComponents.map((component) => (
      component && typeof component === 'object' && 'matchKey' in component
        ? component.matchKey
        : null
    ))
    : []
  return [...new Set([...directKeys, ...componentKeys]
    .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
    .map((value) => value.trim()))]
}

function purchaseRequestItemFallbackDiscriminator(rawData: Record<string, unknown>) {
  for (const key of ['purchaseHistoryBridgeKey', 'fallbackMatchKey']) {
    const value = rawData[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  const sourceDateNo = typeof rawData.sourceDateNo === 'string' ? rawData.sourceDateNo.trim() : ''
  const sourceRowNumber = Number(rawData.sourceRowNumber)
  return sourceDateNo && Number.isFinite(sourceRowNumber)
    ? `${sourceDateNo}|${Math.trunc(sourceRowNumber)}`
    : sourceDateNo
}

export async function getChinaWarehouseInventory(input: {
  userId: string
  search?: string
  page?: number
  pageSize?: number
}) {
  const page = input.page ?? 1
  const pageSize = input.pageSize ?? 50
  const conditions: SQL[] = [
    eq(chinaWarehouseInventory.userId, input.userId),
    gt(chinaWarehouseInventory.availableQuantity, 0),
  ]
  if (input.search) {
    const pattern = `%${input.search}%`
    conditions.push(or(
      ilike(chinaWarehouseInventory.sku, pattern),
      ilike(chinaWarehouseInventory.productName, pattern),
      ilike(chinaWarehouseInventory.optionName, pattern),
    )!)
  }

  const where = and(...conditions)
  const [items, [{ total }], warehouseRows] = await Promise.all([
    db
      .select()
      .from(chinaWarehouseInventory)
      .where(where)
      .orderBy(asc(chinaWarehouseInventory.sku), asc(chinaWarehouseInventory.optionKey))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db
      .select({
        total: count(),
      })
      .from(chinaWarehouseInventory)
      .where(where),
    db
      .select({ warehouseQuantities: chinaWarehouseInventory.warehouseQuantities })
      .from(chinaWarehouseInventory)
      .where(eq(chinaWarehouseInventory.userId, input.userId)),
  ])

  return {
    items,
    total,
    warehouseNames: sortChinaInventoryWarehouseNames(
      warehouseRows.flatMap((row) => Object.keys(row.warehouseQuantities)),
    ),
  }
}

function sortChinaInventoryWarehouseNames(warehouseNames: Iterable<string>) {
  const rankByName = new Map<string, number>(
    CHINA_INVENTORY_WAREHOUSE_ORDER.map((name, index): [string, number] => [name, index]),
  )
  return [...new Set(warehouseNames)].sort((left, right) => {
    const leftRank = rankByName.get(left) ?? Number.MAX_SAFE_INTEGER
    const rightRank = rankByName.get(right) ?? Number.MAX_SAFE_INTEGER
    return leftRank - rightRank || left.localeCompare(right, 'ko-KR')
  })
}

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
type PurchaseRequestItem = typeof purchaseRequestItems.$inferSelect

async function addChinaWarehouseStock(tx: DbTransaction, item: PurchaseRequestItem) {
  const quantity = purchaseQuantity(item)
  if (quantity <= 0) return
  const optionKey = item.optionName ?? ''

  if (await hasChinaWarehouseMovement(tx, item.id, 'arrival')) return

  await tx
    .insert(chinaWarehouseInventory)
    .values({
      userId: item.userId,
      sku: item.sku,
      productName: item.productName,
      optionKey,
      optionName: item.optionName,
      totalQuantity: quantity,
      availableQuantity: quantity,
      lastArrivedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [
        chinaWarehouseInventory.userId,
        chinaWarehouseInventory.sku,
        chinaWarehouseInventory.optionKey,
      ],
      set: {
        productName: item.productName,
        optionName: item.optionName,
        totalQuantity: sql`${chinaWarehouseInventory.totalQuantity} + ${quantity}`,
        availableQuantity: sql`${chinaWarehouseInventory.availableQuantity} + ${quantity}`,
        lastArrivedAt: new Date(),
        updatedAt: new Date(),
      },
    })

  const [inventoryRow] = await tx
    .select()
    .from(chinaWarehouseInventory)
    .where(and(
      eq(chinaWarehouseInventory.userId, item.userId),
      eq(chinaWarehouseInventory.sku, item.sku),
      eq(chinaWarehouseInventory.optionKey, optionKey),
    ))
    .limit(1)

  if (!inventoryRow) throw new Error('중국창고 재고 반영에 실패했습니다.')

  await tx.insert(chinaWarehouseInventoryMovements).values({
    inventoryId: inventoryRow.id,
    userId: item.userId,
    purchaseRequestItemId: item.id,
    movementType: 'arrival',
    delta: quantity,
    quantityBefore: inventoryRow.totalQuantity - quantity,
    quantityAfter: inventoryRow.totalQuantity,
    note: '중국창고도착 상태 이동',
  }).onConflictDoNothing()
}

async function subtractChinaWarehouseStock(tx: DbTransaction, item: PurchaseRequestItem) {
  const quantity = outboundQuantity(item)
  if (quantity <= 0) return
  const optionKey = item.optionName ?? ''

  if (await hasChinaWarehouseMovement(tx, item.id, 'outbound_request')) return
  if (!await hasChinaWarehouseMovement(tx, item.id, 'arrival')) {
    return
  }

  const [inventoryRow] = await tx
    .select()
    .from(chinaWarehouseInventory)
    .where(and(
      eq(chinaWarehouseInventory.userId, item.userId),
      eq(chinaWarehouseInventory.sku, item.sku),
      eq(chinaWarehouseInventory.optionKey, optionKey),
    ))
    .limit(1)

  if (!inventoryRow) return
  if (inventoryRow.availableQuantity < quantity) {
    return
  }

  await tx
    .update(chinaWarehouseInventory)
    .set({
      totalQuantity: sql`${chinaWarehouseInventory.totalQuantity} - ${quantity}`,
      availableQuantity: sql`${chinaWarehouseInventory.availableQuantity} - ${quantity}`,
      lastOutboundRequestedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(chinaWarehouseInventory.id, inventoryRow.id))

  await tx.insert(chinaWarehouseInventoryMovements).values({
    inventoryId: inventoryRow.id,
    userId: item.userId,
    purchaseRequestItemId: item.id,
    movementType: 'outbound_request',
    delta: -quantity,
    quantityBefore: inventoryRow.totalQuantity,
    quantityAfter: inventoryRow.totalQuantity - quantity,
    note: '출고요청 상태 이동',
  }).onConflictDoNothing()

  await deleteEmptyChinaWarehouseInventory(tx, item.userId)
}

async function adjustChinaWarehouseArrivalQuantity(
  tx: DbTransaction,
  item: PurchaseRequestItem,
  nextQuantity: number,
) {
  const [movement] = await tx
    .select()
    .from(chinaWarehouseInventoryMovements)
    .where(and(
      eq(chinaWarehouseInventoryMovements.purchaseRequestItemId, item.id),
      eq(chinaWarehouseInventoryMovements.movementType, 'arrival'),
    ))
    .limit(1)

  if (!movement) return
  const difference = nextQuantity - movement.delta
  if (difference === 0) return
  if (difference < 0) {
    const [inventoryRow] = await tx
      .select({ availableQuantity: chinaWarehouseInventory.availableQuantity })
      .from(chinaWarehouseInventory)
      .where(eq(chinaWarehouseInventory.id, movement.inventoryId))
      .limit(1)
    if (!inventoryRow || inventoryRow.availableQuantity < Math.abs(difference)) {
      throw new Error('이미 출고요청된 수량보다 중국도착수량을 적게 줄일 수 없습니다.')
    }
  }

  await tx
    .update(chinaWarehouseInventory)
    .set({
      totalQuantity: sql`${chinaWarehouseInventory.totalQuantity} + ${difference}`,
      availableQuantity: sql`${chinaWarehouseInventory.availableQuantity} + ${difference}`,
      updatedAt: new Date(),
    })
    .where(eq(chinaWarehouseInventory.id, movement.inventoryId))

  await tx
    .update(chinaWarehouseInventoryMovements)
    .set({
      delta: nextQuantity,
      quantityAfter: movement.quantityBefore + nextQuantity,
    })
    .where(eq(chinaWarehouseInventoryMovements.id, movement.id))

  await deleteEmptyChinaWarehouseInventory(tx, item.userId)
}

async function adjustChinaWarehouseOutboundQuantity(
  tx: DbTransaction,
  item: PurchaseRequestItem,
  nextQuantity: number,
) {
  const [movement] = await tx
    .select()
    .from(chinaWarehouseInventoryMovements)
    .where(and(
      eq(chinaWarehouseInventoryMovements.purchaseRequestItemId, item.id),
      eq(chinaWarehouseInventoryMovements.movementType, 'outbound_request'),
    ))
    .limit(1)

  if (!movement) return
  const currentQuantity = Math.abs(movement.delta)
  const difference = nextQuantity - currentQuantity
  if (difference === 0) return

  const [inventoryRow] = await tx
    .select({ availableQuantity: chinaWarehouseInventory.availableQuantity })
    .from(chinaWarehouseInventory)
    .where(eq(chinaWarehouseInventory.id, movement.inventoryId))
    .limit(1)
  if (!inventoryRow) throw new Error('중국창고 재고를 찾을 수 없습니다.')
  if (difference > 0 && inventoryRow.availableQuantity < difference) {
    throw new Error(`중국창고 재고가 부족합니다. 현재 ${inventoryRow.availableQuantity}개, 추가 출고요청 ${difference}개`)
  }

  await tx
    .update(chinaWarehouseInventory)
    .set({
      totalQuantity: sql`${chinaWarehouseInventory.totalQuantity} - ${difference}`,
      availableQuantity: sql`${chinaWarehouseInventory.availableQuantity} - ${difference}`,
      updatedAt: new Date(),
    })
    .where(eq(chinaWarehouseInventory.id, movement.inventoryId))

  await tx
    .update(chinaWarehouseInventoryMovements)
    .set({
      delta: -nextQuantity,
      quantityAfter: movement.quantityBefore - nextQuantity,
    })
    .where(eq(chinaWarehouseInventoryMovements.id, movement.id))

  await deleteEmptyChinaWarehouseInventory(tx, item.userId)
}

async function hasChinaWarehouseMovement(
  tx: DbTransaction,
  purchaseRequestItemId: string,
  movementType: 'arrival' | 'outbound_request',
) {
  const [existingMovement] = await tx
    .select({ id: chinaWarehouseInventoryMovements.id })
    .from(chinaWarehouseInventoryMovements)
    .where(and(
      eq(chinaWarehouseInventoryMovements.purchaseRequestItemId, purchaseRequestItemId),
      eq(chinaWarehouseInventoryMovements.movementType, movementType),
    ))
    .limit(1)

  return Boolean(existingMovement)
}

async function deleteEmptyChinaWarehouseInventory(tx: DbTransaction, userId: string) {
  await tx
    .delete(chinaWarehouseInventory)
    .where(and(
      eq(chinaWarehouseInventory.userId, userId),
      eq(chinaWarehouseInventory.totalQuantity, 0),
      eq(chinaWarehouseInventory.availableQuantity, 0),
    ))
}

function purchaseQuantity(item: PurchaseRequestItem) {
  return item.chinaReceivedQuantity ?? item.actualPurchaseQuantity ?? item.requestedQuantity ?? 0
}

function outboundQuantity(item: PurchaseRequestItem) {
  return getOutboundRequestedQuantity({
    rawData: item.rawData,
    chinaReceivedQuantity: item.chinaReceivedQuantity,
    actualPurchaseQuantity: item.actualPurchaseQuantity,
    requestedQuantity: item.requestedQuantity,
  })
}

function usesSaasChinaInventory(rawData: Record<string, unknown>) {
  return rawData.saasChinaMode === true
}

const PURCHASE_BUYERS: Record<string, string> = {
  '1': '한상철',
  '2': '김기환',
  '3': '최종석',
  '4': '오지은',
  '5': '김소희',
}

async function nextPurchaseManagementAssignment(tx: DbTransaction, item: PurchaseRequestItem) {
  const dateKey = formatSeoulDateKey(new Date())
  const buyerCode = normalizePurchaseBuyerCode(item.buyerCode ?? item.managerCode)
  const buyerName = PURCHASE_BUYERS[buyerCode]
  const prefix = `${dateKey}-${buyerCode}-`
  const rows = await tx
    .select({
      sequence: purchaseRequestItems.sequence,
      purchaseManagementCode: purchaseRequestItems.purchaseManagementCode,
    })
    .from(purchaseRequestItems)
    .where(and(
      eq(purchaseRequestItems.userId, item.userId),
      ilike(purchaseRequestItems.purchaseManagementCode, `${prefix}%`),
    ))

  const sequence = rows.reduce((maxSequence, row) => {
    const suffix = row.purchaseManagementCode?.slice(prefix.length)
    const codeSequence = suffix && /^\d+$/.test(suffix) ? Number(suffix) : 0
    return Math.max(maxSequence, row.sequence ?? 0, codeSequence)
  }, 0) + 1
  return {
    buyerCode,
    buyerName,
    sequence,
    purchaseManagementCode: `${prefix}${sequence}`,
  }
}

function normalizePurchaseBuyerCode(value: string | null | undefined) {
  const code = value?.trim()
  return code && PURCHASE_BUYERS[code] ? code : '4'
}

function formatSeoulDateKey(value: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value)
  const year = parts.find((part) => part.type === 'year')?.value ?? '0000'
  const month = parts.find((part) => part.type === 'month')?.value ?? '00'
  const day = parts.find((part) => part.type === 'day')?.value ?? '00'
  return `${year}${month}${day}`
}

function todayKstDate() {
  const key = formatSeoulDateKey(new Date())
  return `${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6, 8)}`
}

function positiveOneDecimal(value: string | number | null) {
  const numeric = Number(value)
  return Number.isFinite(numeric) ? Math.max(0, Math.round(numeric * 10) / 10) : 0
}

function resultRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[]
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray((result as { rows: unknown }).rows)) {
    return (result as { rows: T[] }).rows
  }
  return []
}

function emptyToNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

