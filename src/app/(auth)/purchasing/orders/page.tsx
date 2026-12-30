import Link from 'next/link'
import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { createHash } from 'node:crypto'
import { ExternalLink, Eye, EyeOff } from 'lucide-react'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserAuthorization } from '@/lib/auth/menu-access'
import { canDeletePurchaseRequests, canUseMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getLatestCnyKrwReferenceRate } from '@/lib/new-products/cny-cost'
import { findSavedNewProductImagesBatch } from '@/lib/new-products/catalogue-images'
import { calculatePurchaseCosts } from '@/lib/purchasing/purchase-costs'
import { getDomesticInboundScheduleLabel, getDomesticStockoutDays, getRecommendationBasis } from '@/lib/purchasing/recommendation-basis'
import { PurchaseReviewAmount, PurchaseReviewHistorySummary, PurchaseReviewPriority, PurchaseReviewReason, PurchaseReviewSalesHistory } from './purchase-review-display'
import { PurchaseQuantityEstimate, PurchaseQuantityPreviewProvider } from './purchase-quantity-preview'
import { isPurchaseDelayTrackingDate } from '@/lib/purchasing/purchase-delay'
import { cleanupExpiredCompletedOutboundItems } from '@/lib/purchasing/reflected-outbound-items'
import {
  getCompletedOutboundDateOptions,
  getOutboundRequestedQuantity,
  getPurchase1688HistoryBySku,
  getPurchaseReviewList,
  getPurchaseRequests,
  PURCHASE_REVIEW_LIST_STATUS_LABELS,
  PURCHASE_REVIEW_LIST_STATUSES,
  type PurchaseReviewListStatus,
  type PurchaseReviewOperationalMetrics,
} from '@/lib/purchasing/purchase-requests'
import { getPurchasingDataFreshness } from '@/lib/purchasing/data-freshness'
import {
  getNextPurchaseStatus,
  PURCHASE_REQUEST_STATUSES,
  PURCHASE_REQUEST_STATUS_LABELS,
  type PurchaseRequestStatus,
} from '@/lib/purchasing/purchase-request-status'
import {
  getPurchaseStockCoverageMonths,
  getPurchaseUrgencyStatus,
  PURCHASE_URGENCY_STATUS_LABELS,
} from '@/lib/purchasing/purchase-urgency'
import { Purchase1688History } from './purchase-1688-history'
import { PurchaseBulkPaymentField } from './purchase-bulk-payment-field'
import { PurchaseRequestMemo } from './purchase-request-memo'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { PurchaseOrderRetentionCleanup } from '../purchase-order-retention-cleanup'
import { PurchaseInspectionButton } from './purchase-inspection-dialog'
import { PurchaseQualityPdfButton } from './purchase-quality-pdf'
import { PurchaseInspectionQuantityDisplay } from './purchase-inspection-quantity-display'
import { PurchaseInspectionIssueButton } from './purchase-inspection-issues'
import { PurchasePriceComparisonFields } from './purchase-price-comparison-fields'
import { readPurchasePriceComparison, resolvePurchasePriceComparison } from '@/lib/purchasing/purchase-price-comparison'
import { inspectionSummary, type PurchaseInspection } from '@/lib/purchasing/purchase-inspection'
import { PURCHASE_ARRIVAL_WAREHOUSES, purchaseArrivalWarehouseDisplay, type PurchaseArrivalWarehouse } from '@/lib/purchasing/purchase-arrival-warehouse'
import { resolvePurchaseSourceWarehouses } from '@/lib/purchasing/purchase-source-warehouse'
import { ECOUNT_CHINA_ARRIVED_SOURCE } from '@/lib/purchasing/ecount-purchasing-sync'
import { PurchaseColumnPicker, PurchaseColumns, PurchaseEmptyCell, type PurchaseColumn } from './purchase-columns'
import tableSpacing from './purchase-table-spacing.module.css'
import { PurchaseUrlMatchField } from './purchase-url-match-field'
import {
  PurchaseArrivalWarehouseField,
  PurchaseBulkDeleteButton,
  PurchaseBulk1688TrackingLookup,
  PurchaseBulkInventoryReflectedButton,
  PurchaseBulkPaymentDialog,
  PurchaseBulkSelectionProvider,
  PurchaseBulkStatusButton,
  CompletedOutboundDateFilter,
  PurchaseDelayReasonField,
  PurchaseDeleteButton,
  PurchasePlanFieldsV2,
  PurchasePaymentStatusField,
  PurchasePaginationControls,
  PurchaseQuantityField,
  PurchaseRecommendationGenerator,
  PurchaseRequestCreateDialog,
  PurchaseRequestExcelActions,
  PurchaseReviewStatusFilter,
  PurchaseRowCheckbox,
  PurchaseSelectAllPagesButton,
  PurchaseSelectAllButton,
  PurchaseSelectAllCheckbox,
  PurchaseStatusButton,
} from './purchase-request-actions'

export const metadata: Metadata = {
  title: '발주',
}

const ORDER_STATUSES = PURCHASE_REQUEST_STATUSES.filter((status) => status !== 'requested')
const PURCHASE_PAGE_SIZES = [10, 50, 100, 200] as const

export default async function PurchasingOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  return (
    <PurchasingOrdersView
      searchParams={searchParams}
      defaultStatus="purchased"
      allowedStatuses={ORDER_STATUSES}
      basePath="/purchasing/orders"
      title="발주"
    />
  )
}

export async function PurchasingOrdersView({
  searchParams,
  defaultStatus,
  allowedStatuses,
  basePath,
  title,
  showRecommendationGenerator = false,
  overdueOnly = false,
  showStatusTabs = true,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
  defaultStatus: PurchaseRequestStatus
  allowedStatuses: readonly PurchaseRequestStatus[]
  basePath: string
  title: string
  showRecommendationGenerator?: boolean
  overdueOnly?: boolean
  showStatusTabs?: boolean
}) {
  const params = await searchParams
  const parsedStatus = parseStatus(stringParam(params.status), allowedStatuses)
  const status = parsedStatus ?? defaultStatus
  const selectedStatus = overdueOnly ? parsedStatus ?? undefined : status
  const search = stringParam(params.search)
  const requestedPage = Math.max(1, Number(stringParam(params.page) ?? '1') || 1)
  const pageSize = parsePurchasePageSize(stringParam(params.pageSize))
  const showCosts = stringParam(params.showCosts) === '1'
  const sort = stringParam(params.sort)
  const order = parseOrder(stringParam(params.order)) ?? 'desc'
  const selectedOutboundDates = parseOutboundDates(params.outboundDate)
  const outboundDates = status === 'completed' ? selectedOutboundDates : []
  const isPurchaseReviewList = !overdueOnly && basePath === '/purchasing/purchases' && status === 'requested'
  const stockoutOnly = isPurchaseReviewList && stringParam(params.reviewTab) === 'stockout'
  const selectedReviewStatuses = isPurchaseReviewList && !stockoutOnly
    ? parsePurchaseReviewStatuses(params.reviewStatus)
    : []

  const user = await getCurrentUser()
  if (!user) return null

  const [workspaceUserId, exchangeRateReference, authorization] = await Promise.all([
    getWorkspaceUserId(user.id),
    getLatestCnyKrwReferenceRate(),
    getUserAuthorization(user.id, user),
  ])
  const access = authorization?.access ?? null
  const canDelete = canDeletePurchaseRequests(access)
  const canOpenChinaShipments = Boolean(access && canUseMenu(access, '/purchasing/china-shipments'))
  const isMainOrders = basePath === '/purchasing/orders'
  const useBulkOnlyDelete = isMainOrders && status === 'purchased' && !overdueOnly
  const showRowDelete = canDelete && !useBulkOnlyDelete
  const arrivalWarehouse = isMainOrders
    ? PURCHASE_ARRIVAL_WAREHOUSES.find((warehouse) => warehouse === stringParam(params.arrivalWarehouse))
    : undefined
  const completedOutboundAutoCleanup = status === 'completed'
    ? await cleanupExpiredCompletedOutboundItems({
      userId: workspaceUserId,
      reflectedByUserId: user.id,
      fallbackExchangeRateKrw: exchangeRateReference.rate,
    })
    : null
  const getPurchaseListPage = (targetPage: number) => isPurchaseReviewList
    ? getPurchaseReviewList({
      userId: workspaceUserId,
      search: search ?? undefined,
      statuses: selectedReviewStatuses,
      stockoutOnly,
      page: targetPage,
      pageSize,
      sort: sort ?? undefined,
      order,
      exchangeRateKrw: exchangeRateReference.rate,
    })
    : getPurchaseRequests({
      userId: workspaceUserId,
      status: selectedStatus,
      overdueOnly,
      search: search ?? undefined,
      page: targetPage,
      pageSize,
      sort: sort ?? undefined,
      order,
      outboundDates: outboundDates.length > 0 ? outboundDates : undefined,
      exchangeRateKrw: exchangeRateReference.rate,
      arrivalWarehouse,
      includeMatchingIds: canDelete && useBulkOnlyDelete,
      includeSaasArrival: isMainOrders && ['china_arrived', 'outbound_requested', 'completed'].includes(status),
    })
  const [initialPurchaseRequestResult, dataFreshness, completedOutboundDates] = await Promise.all([
    getPurchaseListPage(requestedPage),
    showRecommendationGenerator ? getPurchasingDataFreshness(workspaceUserId) : Promise.resolve(null),
    status === 'completed' ? getCompletedOutboundDateOptions(workspaceUserId) : Promise.resolve([]),
  ])
  let purchaseRequestResult = initialPurchaseRequestResult
  const totalPages = Math.max(1, Math.ceil(purchaseRequestResult.total / pageSize))
  const page = Math.min(requestedPage, totalPages)
  if (page !== requestedPage) {
    purchaseRequestResult = await getPurchaseListPage(page)
  }
  const {
    items,
    total,
    costTotals,
    missingCostItems,
    statusCounts,
    reviewStatusCounts,
    overduePurchasedCount,
    overduePurchaseRequestCount,
    overduePurchaseCompletedCount,
    overdueTotalCount,
  } = purchaseRequestResult
  const showArrivalWarehouse = isMainOrders
  const show1688History = isMainOrders && status === 'purchased' && !overdueOnly
  const [productImages, sourceWarehouses, history1688] = await Promise.all([
    findSavedNewProductImagesBatch(workspaceUserId,
      items.flatMap((item: { id?: string | null; sku: string; productName: string; status: string }) => item.id && ['purchase_completed', 'inspecting', 'china_arrived'].includes(item.status)
        ? [{ id: item.id, sku: item.sku, productName: item.productName }] : []),
    ).catch((error) => { console.error('purchase image address preload failed', error); return {} as Awaited<ReturnType<typeof findSavedNewProductImagesBatch>> }),
    showArrivalWarehouse && ['purchased', 'purchase_completed', 'inspecting'].includes(status)
      ? resolvePurchaseSourceWarehouses(workspaceUserId, items.flatMap((item) => item.id ? [{
        id: item.id,
        status: item.status,
        sku: item.sku,
        purchaseManagementCode: item.purchaseManagementCode,
        supplierOrderNumber: item.supplierOrderNumber,
        inboundWarehouseCode: 'inboundWarehouseCode' in item ? item.inboundWarehouseCode : null,
        rawData: item.rawData,
      }] : [])).catch((error) => { console.error('purchase source warehouse preload failed', error); return new Map<string, string>() })
      : Promise.resolve(new Map<string, string>()),
    show1688History
      ? getPurchase1688HistoryBySku(workspaceUserId, items.map((item) => item.sku)).catch((error) => {
        console.error('1688 purchase history preload failed', error)
        return null
      })
      : null,
  ])
  const purchaseStatusCounts = statusCounts as Partial<Record<PurchaseRequestStatus, number>>
  const latestTargetStockMonths = items.reduce<number | null>((latest, item) => {
    if (item.rawData.source !== 'auto_purchase_recommendation') return latest
    const value = Number(item.rawData.targetStockMonths)
    return Number.isFinite(value) && value >= 0.1 && value <= 12 ? value : latest
  }, null) ?? (Number(dataFreshness?.targetStockMonths) || 1.2)
  const nextStatus = getNextPurchaseStatus(status)
  const quantityColumn = getStageQuantityColumn(status)
  const isRequestedStatus = status === 'requested'
  const showRequestDateSort = isMainOrders && status === 'purchased'
  const showPriceComparison = isMainOrders && status === 'purchase_completed'
  const isSsj = authorization?.email?.trim().toLowerCase().split('@')[0] === 'ssj'
  const showPaymentControls = !isSsj && (status === 'purchased' || status === 'purchase_completed')
  const showPurchasePaymentStatus = status === 'purchase_completed'
  const paymentColumnLabel = showPurchasePaymentStatus ? '결제 상태 / 대량' : '대량결제대기'
  const showPurchaseDateColumn = isMainOrders && ['china_arrived', 'outbound_requested', 'completed'].includes(status)
  const showCostColumns = !isPurchaseReviewList && (isMainOrders || showCosts)
  const newProductFirstSaleItems = isRequestedStatus
    ? items.filter((item) => item.rawData.newProductFirstSaleDetected === true)
    : []
  const showPurchaseUrlColumn = !show1688History && (isMainOrders || status === 'purchased' || status === 'purchase_completed' || status === 'inspecting' || overdueOnly)
  const recommendationBasisParam = stringParam(params.showRecommendationBasis)
  const showRecommendationBasis = recommendationBasisParam === undefined
    ? isRequestedStatus
    : recommendationBasisParam === '1'
  const showBasisColumn = isMainOrders || showRecommendationBasis
  const columns: PurchaseColumn[] = [
    { id: 'select', label: '선택' },
    { id: 'number', label: 'No.' },
    { id: 'status', label: isPurchaseReviewList ? '발주상태' : '상태' },
    { id: 'product', label: '상품' },
    ...(showPurchaseUrlColumn ? [{ id: 'url', label: 'URL' }] : []),
    { id: 'quantity', label: isPurchaseReviewList ? '발주수량' : quantityColumn.label },
    ...(isPurchaseReviewList ? [{ id: 'domestic-stock', label: '국내 현재고' }] : []),
    ...(isPurchaseReviewList ? [{ id: 'order-progress', label: '발주여부' }] : []),
    ...(showArrivalWarehouse ? [{ id: 'warehouse', label: '입고 창고' }] : []),
    ...(isRequestedStatus ? [{ id: 'history', label: '최근 구매 이력' }] : []),
    ...(show1688History ? [{ id: 'history-1688', label: '1688 구매 이력' }] : []),
    ...(isPurchaseReviewList ? [{ id: 'sales-history', label: '판매이력' }] : []),
    ...(isRequestedStatus ? [{ id: 'amount', label: '총 금액(₩)' }] : []),
    ...(showCostColumns ? [
      { id: 'unit-yuan', label: '개당 원가(元)', initiallyHidden: !showCosts },
      { id: 'unit-krw', label: '개당 원가(₩)', initiallyHidden: !showCosts },
      { id: 'total-yuan', label: '총 원가(元)', initiallyHidden: !showCosts },
      ...(!isRequestedStatus ? [{ id: 'total-krw', label: '총 원가(₩)', initiallyHidden: !showCosts }] : []),
    ] : []),
    ...(showBasisColumn ? [{ id: 'basis', label: '추천근거', initiallyHidden: !showRecommendationBasis }] : []),
    ...(!isRequestedStatus ? [{ id: 'management', label: '구입관리코드' }, { id: 'purchase-info', label: '구매 정보' }] : []),
    ...(showPurchaseDateColumn ? [{ id: 'purchase-date', label: '구매날짜' }] : []),
    ...(isMainOrders && (status === 'purchase_completed' || status === 'inspecting') ? [{ id: 'purchase-date', label: '구매날짜', field: true }] : []),
    ...(showPriceComparison ? [{ id: 'price', label: '구매가격' }] : []),
    ...(showPaymentControls ? [{ id: 'payment', label: paymentColumnLabel }] : []),
    ...(overdueOnly ? [{ id: 'delay', label: '지연 사유' }] : []),
    { id: 'actions', label: '상태 변경' },
    ...(showRowDelete ? [{ id: 'delete', label: '삭제' }] : []),
  ]
  const listLabel = isPurchaseReviewList
    ? '발주검토'
    : overdueOnly
    ? selectedStatus === 'purchased'
      ? '발주요청 지연'
      : selectedStatus === 'purchase_completed'
        ? '구매완료 입고지연'
        : title
    : PURCHASE_REQUEST_STATUS_LABELS[status]
  const costToggleParams = new URLSearchParams()
  if (selectedStatus) costToggleParams.set('status', selectedStatus)
  if (arrivalWarehouse) costToggleParams.set('arrivalWarehouse', arrivalWarehouse)
  if (search) costToggleParams.set('search', search)
  if (page > 1) costToggleParams.set('page', String(page))
  if (pageSize !== 50) costToggleParams.set('pageSize', String(pageSize))
  if (sort) costToggleParams.set('sort', sort)
  if (order) costToggleParams.set('order', order)
  appendOutboundDateParams(costToggleParams, selectedOutboundDates)
  appendPurchaseReviewStatusParams(costToggleParams, selectedReviewStatuses)
  costToggleParams.set('showRecommendationBasis', showRecommendationBasis ? '1' : '0')
  if (!showCosts) costToggleParams.set('showCosts', '1')
  const costToggleHref = `${basePath}?${costToggleParams.toString()}`
  const basisToggleParams = new URLSearchParams()
  if (selectedStatus) basisToggleParams.set('status', selectedStatus)
  if (arrivalWarehouse) basisToggleParams.set('arrivalWarehouse', arrivalWarehouse)
  if (search) basisToggleParams.set('search', search)
  if (page > 1) basisToggleParams.set('page', String(page))
  if (pageSize !== 50) basisToggleParams.set('pageSize', String(pageSize))
  if (sort) basisToggleParams.set('sort', sort)
  if (order) basisToggleParams.set('order', order)
  appendOutboundDateParams(basisToggleParams, selectedOutboundDates)
  appendPurchaseReviewStatusParams(basisToggleParams, selectedReviewStatuses)
  if (showCosts) basisToggleParams.set('showCosts', '1')
  basisToggleParams.set('showRecommendationBasis', showRecommendationBasis ? '0' : '1')
  const basisToggleHref = `${basePath}?${basisToggleParams.toString()}`
  const excelExportParams = new URLSearchParams()
  if (selectedStatus) excelExportParams.set('status', selectedStatus)
  if (overdueOnly) excelExportParams.set('overdueOnly', '1')
  if (search) excelExportParams.set('search', search)
  appendPurchaseReviewStatusParams(excelExportParams, selectedReviewStatuses)
  if (stockoutOnly) excelExportParams.set('reviewTab', 'stockout')
  if (stockoutOnly && sort) {
    excelExportParams.set('sort', sort)
    excelExportParams.set('order', order)
  }
  const excelExportHref = `/api/purchasing/purchase-requests/export?${excelExportParams.toString()}`
  const reviewTabHref = (tab: 'all' | 'stockout', targetPage = 1, column = sort, direction = order) => {
    const query = new URLSearchParams()
    if (tab === 'stockout' && column) {
      query.set('sort', column)
      query.set('order', direction)
    }
    if (search) query.set('search', search)
    if (tab === 'stockout') query.set('reviewTab', tab)
    appendPurchaseReviewStatusParams(query, parsePurchaseReviewStatuses(params.reviewStatus))
    query.set('showRecommendationBasis', showRecommendationBasis ? '1' : '0')
    if (pageSize !== 50) query.set('pageSize', String(pageSize))
    if (targetPage > 1) query.set('page', String(targetPage))
    return query.size ? `${basePath}?${query}` : basePath
  }
  const sortHeaderProps = {
    status: selectedStatus,
    search,
    outboundDates: selectedOutboundDates,
    showCosts,
    showRecommendationBasis,
    arrivalWarehouse,
    currentSort: sort,
    currentOrder: order,
    basePath,
    pageSize,
    reviewStatuses: selectedReviewStatuses,
  }

  const searchControls = (
    <form className="flex w-full min-w-0 items-center gap-2 md:w-auto" action={basePath}>
          {stockoutOnly && <input type="hidden" name="reviewTab" value="stockout" />}
          {stockoutOnly && sort ? <><input type="hidden" name="sort" value={sort} /><input type="hidden" name="order" value={order} /></> : null}
          {arrivalWarehouse && <input type="hidden" name="arrivalWarehouse" value={arrivalWarehouse} />}
          {selectedStatus ? <input type="hidden" name="status" value={selectedStatus} /> : null}
          {selectedOutboundDates.map((date) => <input key={date} type="hidden" name="outboundDate" value={date} />)}
          {selectedReviewStatuses.map((reviewStatus) => (
            <input key={reviewStatus} type="hidden" name="reviewStatus" value={reviewStatus} />
          ))}
          {showCosts ? <input type="hidden" name="showCosts" value="1" /> : null}
          <input type="hidden" name="showRecommendationBasis" value={showRecommendationBasis ? '1' : '0'} />
          {pageSize !== 50 ? <input type="hidden" name="pageSize" value={pageSize} /> : null}
          {sort ? <input type="hidden" name="sort" value={sort} /> : null}
          {order ? <input type="hidden" name="order" value={order} /> : null}
          <input
            name="search"
            defaultValue={search ?? ''}
            placeholder={show1688History ? '품목코드, 상품명, 옵션, 주문번호' : '품목코드, 상품명, 주문번호, 송장번호'}
            className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:w-64 md:flex-none"
          />
          <Button type="submit" variant="outline" className="shrink-0">검색</Button>
        </form>
  )
  const listActions = (
    <div className={isMainOrders ? "flex w-full min-w-0 flex-wrap items-center gap-2 lg:w-auto lg:flex-1 lg:justify-end" : "flex min-w-0 w-full flex-wrap items-center gap-2 md:flex-1 md:justify-end"}>
              {status === 'completed' ? (
                <CompletedOutboundDateFilter
                  dates={completedOutboundDates.flatMap((item) => item.date ? [{ date: String(item.date), count: item.count }] : [])}
                  selectedDates={outboundDates}
                />
              ) : null}
              {isRequestedStatus ? <PurchaseRequestCreateDialog targetStockMonths={latestTargetStockMonths} /> : null}
              {isPurchaseReviewList ? (
                <PurchaseReviewStatusFilter
                  selectedStatuses={selectedReviewStatuses}
                  statusCounts={reviewStatusCounts}
                />
              ) : null}
              <PurchaseRequestExcelActions exportHref={excelExportHref} defaultStatus={status} />
              <PurchaseColumnPicker />
              {!isMainOrders && !isPurchaseReviewList && <Link
                href={costToggleHref}
                className="inline-flex h-7 items-center justify-center gap-1 rounded-md border border-border bg-background px-2.5 text-[0.8rem] font-medium whitespace-nowrap hover:bg-muted"
              >
                {showCosts ? <EyeOff /> : <Eye />}
                {showCosts ? '원가 닫기' : '원가 보기'}
              </Link>}
              {!isMainOrders && <Link
                href={basisToggleHref}
                className="inline-flex h-7 items-center justify-center gap-1 rounded-md border border-border bg-background px-2.5 text-[0.8rem] font-medium whitespace-nowrap hover:bg-muted"
              >
                {showRecommendationBasis ? <EyeOff /> : <Eye />}
                {showRecommendationBasis ? '추천근거 닫기' : '추천근거 보기'}
              </Link>}
              {showPaymentControls ? <PurchaseBulkPaymentDialog /> : null}
              {status === 'purchase_completed' || status === 'inspecting' ? (
                <PurchaseBulk1688TrackingLookup
                  scope="all"
                  mode={status === 'inspecting' ? 'recollect' : 'initial'}
                />
              ) : null}
              {canDelete && <PurchaseBulkDeleteButton allMatchingIds={useBulkOnlyDelete && 'matchingIds' in purchaseRequestResult
                ? purchaseRequestResult.matchingIds ?? []
                : undefined} />}
              {status === 'completed' ? <PurchaseBulkInventoryReflectedButton /> : null}
              {overdueOnly || status === 'purchase_completed' || status === 'inspecting' ? null : <PurchaseBulkStatusButton />}
            </div>
  )
  const costSummary = (
    <section className={isMainOrders ? "ml-auto flex max-w-full flex-wrap items-center justify-end gap-x-3 gap-y-1 rounded-md border bg-muted/20 px-3 py-2" : "flex flex-wrap items-center gap-x-6 gap-y-1 rounded-md border bg-muted/20 px-3 py-2"}>
        <span className="text-sm font-medium">
          {listLabel} 예상 발주금액
        </span>
        <span className="text-sm tabular-nums">
          <span className="text-muted-foreground">元 </span>
          <strong>{formatCost(costTotals.totalCostYuan, 2)}</strong>
        </span>
        <span className="text-sm tabular-nums">
          <span className="text-muted-foreground">₩ </span>
          <strong>{formatCost(costTotals.totalCostKrw, 0)}</strong>
        </span>
        {costTotals.missingYuanCostCount > 0 || costTotals.missingKrwCostCount > 0 ? (
          <details className="text-xs text-amber-700">
            <summary className="cursor-pointer">
              원가 누락: 元 {costTotals.missingYuanCostCount.toLocaleString('ko-KR')}건 / ₩ {costTotals.missingKrwCostCount.toLocaleString('ko-KR')}건 · 품목 확인
            </summary>
            <div className="mt-2 space-y-1 rounded-md border border-amber-200 bg-amber-50 p-2 text-amber-950">
              {missingCostItems.map((item) => (
                <div key={`${item.sku}:${item.productName}`}>
                  <span data-no-translate><strong>{item.sku}</strong> {item.productName}</span>
                  <span className="ml-1 text-amber-700">
                    ({[item.missingYuan ? '元' : '', item.missingKrw ? '₩' : ''].filter(Boolean).join('·')} 누락)
                  </span>
                </div>
              ))}
            </div>
          </details>
        ) : null}
        {showRecommendationGenerator && dataFreshness && !stockoutOnly ? (
          <div className="ml-auto border-l pl-4 text-xs leading-5 text-muted-foreground">
            <div className="font-medium text-foreground">
              추천계산: {formatKstTimestamp(dataFreshness.recommendationCalculatedAt)}
              {dataFreshness.targetStockMonths ? ` · 목표 ${Number(dataFreshness.targetStockMonths).toLocaleString('ko-KR')}개월` : ''}
            </div>
          </div>
        ) : null}
      </section>
  )
  const statusNavigation = (
    overdueOnly ? (
        <nav className="flex max-w-full gap-2 overflow-x-auto pb-1 md:flex-wrap md:overflow-visible md:pb-0" aria-label="지연 상태 필터">
          {[
            { status: undefined, label: '전체', count: overdueTotalCount },
            { status: 'purchased' as const, label: '발주요청 지연', count: overduePurchaseRequestCount },
            { status: 'purchase_completed' as const, label: '구매완료 입고지연', count: overduePurchaseCompletedCount },
          ].map((item) => {
            const active = item.status === selectedStatus
            const href = purchaseOrdersHref({
              basePath,
              status: item.status,
              search,
              showCosts,
              showRecommendationBasis,
              sort,
              order,
              outboundDates: selectedOutboundDates,
              reviewStatuses: selectedReviewStatuses,
              pageSize,
            })
            return (
              <Link
                key={item.status ?? 'all'}
                href={href}
                className={`inline-flex h-8 shrink-0 items-center gap-2 rounded-md border px-3 text-sm ${
                  active ? 'border-foreground bg-foreground text-background' : 'border-border bg-background hover:bg-muted'
                }`}
              >
                {item.label}
                <span className={active ? 'text-background/70' : 'text-muted-foreground'}>
                  {item.count.toLocaleString('ko-KR')}
                </span>
              </Link>
            )
          })}
        </nav>
      ) : showStatusTabs && !isPurchaseReviewList ? (
      <nav className="flex max-w-full gap-2 overflow-x-auto pb-1 md:flex-wrap md:overflow-visible md:pb-0">
        {allowedStatuses.map((item) => {
          const active = item === status
          const href = purchaseOrdersHref({
            basePath,
            status: item,
            arrivalWarehouse,
            search,
            showCosts,
            showRecommendationBasis,
            sort,
            order,
            outboundDates: selectedOutboundDates,
              reviewStatuses: selectedReviewStatuses,
            pageSize,
          })
          return (
            <Link
              key={item}
              href={href}
              className={`inline-flex h-8 shrink-0 items-center gap-2 rounded-md border px-3 text-sm ${
                active ? 'border-foreground bg-foreground text-background' : 'border-border bg-background hover:bg-muted'
              }`}
            >
              {PURCHASE_REQUEST_STATUS_LABELS[item]}
              <span className={active ? 'text-background/70' : 'text-muted-foreground'}>
                {(purchaseStatusCounts[item] ?? 0).toLocaleString('ko-KR')}
              </span>
            </Link>
          )
        })}
      </nav>
      ) : null
  )

  const warehouseNavigation = isMainOrders ? (
    <nav aria-label="입고 창고 필터" className="flex flex-wrap items-center gap-2">
      <span className="mr-1 text-xs font-medium text-muted-foreground">입고 창고</span>
      {[undefined, ...PURCHASE_ARRIVAL_WAREHOUSES].map((warehouse) => {
        const active = warehouse === arrivalWarehouse
        return (
          <Link
            key={warehouse ?? 'all'}
            href={purchaseOrdersHref({ ...sortHeaderProps, sort, order, arrivalWarehouse: warehouse })}
            aria-current={active ? 'true' : undefined}
            data-no-translate
            className={`inline-flex h-8 items-center rounded-md border px-3 text-sm ${
              active ? 'border-foreground bg-foreground text-background' : 'border-border bg-background hover:bg-muted'
            }`}
          >
            {warehouse ?? '전체'}
          </Link>
        )
      })}
    </nav>
  ) : null

  const reviewSelection = !stockoutOnly && 'reviewSelection' in purchaseRequestResult
    ? purchaseRequestResult.reviewSelection
    : undefined
  const selectableIds = reviewSelection?.pageKeys ?? items.flatMap((item) => item.id ? [item.id] : [])
  const selectionScope = reviewSelection
    ? createHash('sha256').update(JSON.stringify([search, selectedReviewStatuses, reviewSelection.rows])).digest('hex')
    : undefined
  const quantityPreviewCandidates = 'quantityPreviewCandidates' in purchaseRequestResult
    ? purchaseRequestResult.quantityPreviewCandidates
    : []

  const content = (
      <PurchaseBulkSelectionProvider
        key={selectionScope}
        ids={selectableIds}
        reviewRows={reviewSelection?.rows}
        nextStatus={nextStatus}
      >
        <PurchaseColumns scope={`${user.id}:${basePath}:${status}`} columns={columns}>
    <div className="min-w-0 space-y-4">
      <PurchaseOrderRetentionCleanup />
      <header className={isMainOrders ? "flex min-w-0 flex-wrap items-center justify-between gap-3" : "flex flex-col gap-3 md:flex-row md:items-end md:justify-between"}>
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">{title}</h1>
        </div>
        {isMainOrders ? listActions : searchControls}
      </header>

      {showRecommendationGenerator ? (
        <PurchaseRecommendationGenerator initialTargetStockMonths={latestTargetStockMonths} />
      ) : null}

      {completedOutboundAutoCleanup && completedOutboundAutoCleanup.reflectedCount > 0 ? (
        <section className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-950">
          <strong>중국출고완료 자동 정리</strong>
          <span className="ml-2">
            출고일 기준 14일이 지난 {completedOutboundAutoCleanup.reflectedCount.toLocaleString('ko-KR')}건 · {completedOutboundAutoCleanup.reflectedQuantity.toLocaleString('ko-KR')}개를 목록에서 정리했습니다.
            같은 중국출고 원본을 다시 반영해도 다시 나타나지 않습니다.
            {completedOutboundAutoCleanup.skippedMissingMatchKeyCount > 0
              ? ` 식별키가 없는 ${completedOutboundAutoCleanup.skippedMissingMatchKeyCount.toLocaleString('ko-KR')}건은 안전하게 남겨뒀습니다.`
              : ''}
          </span>
        </section>
      ) : null}

      {!stockoutOnly && newProductFirstSaleItems.length > 0 ? (
        <section className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-950">
          <strong>신규상품 첫 판매 확인</strong>
          <span className="ml-2">
            <span data-no-translate>{newProductFirstSaleItems.slice(0, 3).map((item) => item.productName).join(', ')}</span>
            {newProductFirstSaleItems.length > 3 ? ` 외 ${newProductFirstSaleItems.length - 3}건` : ''}의 첫 판매가 감지되었습니다.
          </span>
        </section>
      ) : null}

      {!overdueOnly && status === 'purchased' && overduePurchaseRequestCount > 0 ? (
        <section className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
          <strong>구매 지연 확인 필요</strong>
          <span className="ml-2">
            2026년 7월 1일 이후 발주요청 중 날짜 기준 7일이 지난 항목 {overduePurchaseRequestCount.toLocaleString('ko-KR')}건이 있습니다.
            지연 항목은 빨간색으로 표시되며 구매/입고지연 메뉴에서 따로 볼 수 있습니다.
          </span>
        </section>
      ) : null}

      {!overdueOnly && status === 'purchase_completed' && overduePurchasedCount > 0 ? (
        <section className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
          <strong>도착 지연 확인 필요</strong>
          <span className="ml-2">
            구매날짜 기준 7일이 지난 항목 {overduePurchasedCount.toLocaleString('ko-KR')}건이 있습니다.
            지연 항목은 빨간색으로 표시되며 구매/입고지연 메뉴에서 따로 볼 수 있습니다.
          </span>
        </section>
      ) : null}

      {overdueOnly && overdueTotalCount > 0 ? (
        <section className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
          <strong>구매/입고지연</strong>
          <span className="ml-2">
            발주요청 지연 {overduePurchaseRequestCount.toLocaleString('ko-KR')}건,
            구매완료 입고지연 {overduePurchaseCompletedCount.toLocaleString('ko-KR')}건입니다.
          </span>
        </section>
      ) : null}

      {!isMainOrders && !stockoutOnly ? costSummary : null}

      {isMainOrders ? <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        {statusNavigation}
        {costSummary}
      </div> : statusNavigation}
      {warehouseNavigation}

      {isPurchaseReviewList && (
        <nav aria-label="발주검토 보기" className="flex flex-wrap gap-2">
          {(['all', 'stockout'] as const).map((tab) => {
            const active = (tab === 'stockout') === stockoutOnly
            const tabLabel = tab === 'stockout' ? '품절 예상 품목' : '전체 발주검토'
            return (
              <Link
                key={tab}
                href={reviewTabHref(tab)}
                aria-current={active ? 'page' : undefined}
                className={`rounded-md border px-3 py-2 text-sm font-medium ${active ? 'border-foreground bg-foreground text-background' : 'bg-background hover:bg-muted'}`}
              >
                {tabLabel}
              </Link>
            )
          })}
        </nav>
      )}

      {stockoutOnly ? (
        <section className="min-w-0 rounded-md border bg-background">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <span>총 {total.toLocaleString('ko-KR')}건</span>
              {dataFreshness?.recommendationCalculatedAt ? (
                <span>계산 기준 {formatKstTimestamp(dataFreshness.recommendationCalculatedAt)}</span>
              ) : null}
            </div>
            <a href={excelExportHref} className="rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-muted">엑셀 다운로드</a>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-muted/60 text-xs text-muted-foreground">
                <tr>
                  {[
                    ['productName', '상품'],
                    ['domesticStock', '국내재고'],
                    ['domesticStockout', '국내 재고 소진 예상일'],
                    ['orderProgress', '발주여부'],
                    ['domesticInbound', '국내 입고 예정일'],
                    ['priority', '발주 우선순위'],
                  ].map(([column, label]) => {
                    const active = (sort ?? 'priority') === column
                    const direction = sort ? order : 'asc'
                    const next = active && direction === 'asc' ? 'desc' : 'asc'
                    return (
                      <th key={column} scope="col" aria-sort={active ? direction === 'asc' ? 'ascending' : 'descending' : undefined}
                        className={`whitespace-nowrap px-3 py-2 ${column === 'domesticStock' || column === 'domesticStockout' ? 'text-right' : ''}`}>
                        <Link href={reviewTabHref('stockout', 1, column, next)} className="hover:text-foreground">
                          {label} <span aria-hidden="true">{active ? direction === 'asc' ? '↑' : '↓' : '↕'}</span>
                        </Link>
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const stockoutDays = getDomesticStockoutDays(item.rawData)
                  return (
                    <tr key={item.sku} className="border-t align-middle">
                      <td className="px-3 py-2">
                        <div data-no-translate className="font-medium">{item.productName}</div>
                        <div data-no-translate className="text-xs text-muted-foreground">{item.sku}{item.optionName ? ` · ${item.optionName}` : ''}</div>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{formatNumber(item.purchaseReviewMetrics?.domesticCurrentStock)}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-medium tabular-nums text-amber-800">
                        {stockoutDays === null ? '—' : `${stockoutDays}일`}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">{'orderProgressLabel' in item ? item.orderProgressLabel : '—'}</td>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                        {'orderProgressStage' in item && 'recentOrderDate' in item
                          ? getDomesticInboundScheduleLabel(item.rawData, item.orderProgressStage, item.recentOrderDate)
                          : '—'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        {'purchasePriorityRank' in item && item.purchasePriorityRank !== null
                          ? <span className="font-medium">{item.purchasePriorityRank}순위 · {formatNumber(item.requestedQuantity)}개</span>
                          : <span className="text-muted-foreground">—</span>}
                      </td>
                    </tr>
                  )
                })}
                {items.length === 0 && (
                  <tr><td colSpan={6} className="px-3 py-8 text-center text-muted-foreground">조건에 맞는 품절 예상 품목이 없습니다.</td></tr>
                )}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <nav aria-label="품절 예상 품목 페이지" className="flex items-center justify-end gap-3 border-t px-3 py-2 text-sm">
              {page > 1 && <Link href={reviewTabHref('stockout', page - 1)} className="rounded-md border px-3 py-1 hover:bg-muted">이전</Link>}
              <span className="tabular-nums">{page} / {totalPages}</span>
              {page < totalPages && <Link href={reviewTabHref('stockout', page + 1)} className="rounded-md border px-3 py-1 hover:bg-muted">다음</Link>}
            </nav>
          )}
        </section>
      ) : (
        <section className="min-w-0 rounded-md border bg-background">
          {!isMainOrders && (
          <div className="flex min-w-0 flex-col gap-2 border-b px-3 py-2 md:flex-row md:items-center md:justify-between">
            <div className="shrink-0">
              <h2 className="text-sm font-semibold">{isPurchaseReviewList ? '전상품 발주검토' : listLabel} 목록</h2>
              <p className="text-xs text-muted-foreground">총 {total.toLocaleString('ko-KR')}건</p>
            </div>
            {listActions}
          </div>
          )}

          <div className="border-b px-3 py-2">
            <PurchaseTablePagination
              placement="top"
              listLabel={isMainOrders ? listLabel : undefined}
              searchControls={isMainOrders ? searchControls : undefined}
              selectionControl={isPurchaseReviewList ? (
                <>
                  <PurchaseSelectAllButton />
                  <PurchaseSelectAllPagesButton />
                </>
              ) : undefined}
              basePath={basePath}
              status={selectedStatus}
              arrivalWarehouse={arrivalWarehouse}
              search={search}
              outboundDates={selectedOutboundDates}
              showCosts={showCosts}
              showRecommendationBasis={showRecommendationBasis}
              sort={sort}
              order={order}
              page={page}
              pageSize={pageSize}
              total={total}
              totalPages={totalPages}
              reviewStatuses={selectedReviewStatuses}
            />
          </div>

          <div className="max-w-full overflow-x-auto overscroll-x-contain">
            <table className={`w-full table-auto text-sm ${isMainOrders ? tableSpacing.table : 'text-left'}`}>
              <thead className="bg-muted/60 text-xs text-muted-foreground">
                <tr>
                  <th data-purchase-column="select" className="sticky left-0 z-20 w-px whitespace-nowrap bg-muted px-3 py-2 text-center font-medium">
                    <PurchaseSelectAllCheckbox />
                  </th>
                  <th data-purchase-column="number" className="sticky left-12 z-20 w-px whitespace-nowrap bg-muted px-3 py-2 text-center font-medium">No.</th>
                  <th data-purchase-column="status" className="w-px whitespace-nowrap px-2 py-2 text-center font-medium">
                    <SortHeader label={isPurchaseReviewList ? '발주상태' : '상태'} column="status" {...sortHeaderProps} align="center" />
                  </th>
                  <th data-purchase-column="product" className="min-w-[280px] px-3 py-2 font-medium">
                    <SortHeader label="상품" column="productName" {...sortHeaderProps} />
                  </th>
                  {showPurchaseUrlColumn ? (
                    <th data-purchase-column="url" className="w-px whitespace-nowrap px-2 py-2 text-center font-medium">URL</th>
                  ) : null}
                  <th data-purchase-column="quantity" className="w-px whitespace-nowrap px-2 py-2 text-center font-medium">
                    <SortHeader label={isPurchaseReviewList ? '발주수량' : quantityColumn.label} column="requestedQuantity" {...sortHeaderProps} align="center" />
                  </th>
                  {isPurchaseReviewList ? <th data-purchase-column="domestic-stock" className="whitespace-nowrap px-3 py-2 text-center font-medium">국내 현재고</th> : null}
                  {isPurchaseReviewList ? <th data-purchase-column="order-progress" className="whitespace-nowrap px-3 py-2 font-medium">발주여부</th> : null}
                  {showArrivalWarehouse && <th data-purchase-column="warehouse" className="min-w-36 whitespace-nowrap px-3 py-2 text-center font-medium">입고 창고</th>}
                  {show1688History ? <th data-purchase-column="history-1688" className="w-px whitespace-nowrap px-3 py-2 text-center font-medium">1688 구매 이력</th> : null}
                  {isRequestedStatus ? <th data-purchase-column="history" className="min-w-[176px] px-3 py-2 text-center font-medium">최근 구매 이력</th> : null}
                  {isPurchaseReviewList ? <th data-purchase-column="sales-history" className="px-3 py-2 text-center font-medium">판매이력</th> : null}
                  {isRequestedStatus ? (
                    <th data-purchase-column="amount" className="w-px whitespace-nowrap px-3 py-2 text-right font-medium">
                      <SortHeader label="총 금액(₩)" column="totalCostKrw" {...sortHeaderProps} align="right" />
                    </th>
                  ) : null}
                  {showCostColumns ? (
                    <>
                      <th data-purchase-column="unit-yuan" className="w-px whitespace-nowrap px-3 py-2 text-right font-medium">
                        <SortHeader label="개당 원가(元)" column="unitCostYuan" {...sortHeaderProps} align="right" />
                      </th>
                      <th data-purchase-column="unit-krw" className="w-px whitespace-nowrap px-3 py-2 text-right font-medium">
                        <SortHeader label="개당 원가(₩)" column="unitCostKrw" {...sortHeaderProps} align="right" />
                      </th>
                      <th data-purchase-column="total-yuan" className="w-px whitespace-nowrap px-3 py-2 text-right font-medium">
                        <SortHeader label="총 원가(元)" column="totalCostYuan" {...sortHeaderProps} align="right" />
                      </th>
                      {isRequestedStatus ? null : (
                        <th data-purchase-column="total-krw" className="w-px whitespace-nowrap px-3 py-2 text-right font-medium">
                          <SortHeader label="총 원가(₩)" column="totalCostKrw" {...sortHeaderProps} align="right" />
                        </th>
                      )}
                    </>
                  ) : null}
                  {showBasisColumn ? <th data-purchase-column="basis" className={`${isPurchaseReviewList ? 'min-w-48 text-left' : 'min-w-[520px] text-center'} px-3 py-2 font-medium`}>추천근거</th> : null}
                  {isRequestedStatus ? null : (
                    <th data-purchase-column="management" className="w-px whitespace-nowrap px-2 py-2 text-center font-medium">
                      <SortHeader label="구입관리코드" column="purchaseManagementCode" {...sortHeaderProps} align="center" />
                    </th>
                  )}
                  {isRequestedStatus ? null : (
                    <th data-purchase-column="purchase-info" className="min-w-[450px] whitespace-nowrap px-3 py-2 font-medium"
                      aria-sort={showRequestDateSort && sort === 'requestDate' ? (order === 'asc' ? 'ascending' : 'descending') : undefined}>
                      {showRequestDateSort ? (
                        <div className={tableSpacing.requestPurchaseFields}>
                          <span>구매 정보</span>
                          <SortHeader label="발주요청 날짜" column="requestDate" {...sortHeaderProps} align="center" />
                        </div>
                      ) : '구매 정보'}
                    </th>
                  )}
                  {showPurchaseDateColumn && <th data-purchase-column="purchase-date" className="whitespace-nowrap px-3 py-2 text-center font-medium">구매날짜</th>}
                  {showPriceComparison && <th data-purchase-column="price" className="w-px whitespace-nowrap px-2 py-2 text-center font-medium">구매가격</th>}
                  {showPaymentControls ? <th data-purchase-column="payment" className="w-px whitespace-nowrap px-2 py-2 text-center font-medium">{paymentColumnLabel}</th> : null}
                  {overdueOnly ? <th data-purchase-column="delay" className="min-w-[340px] px-3 py-2 font-medium">지연 사유</th> : null}
                  <th data-purchase-column="actions" className="w-px whitespace-nowrap px-2 py-2 text-center font-medium">상태 변경</th>
                  {showRowDelete && <th data-purchase-column="delete" className="w-px whitespace-nowrap px-2 py-2 text-center font-medium">삭제</th>}
                </tr>
              </thead>
              <tbody>
                {items.length === 0 ? (
                  <tr>
                    <PurchaseEmptyCell fallbackCount={columns.length}>
                      조건에 맞는 발주 항목이 없습니다.
                    </PurchaseEmptyCell>
                  </tr>
                ) : (
                  items.map((item, index) => {
                    const rowNumber = (page - 1) * pageSize + index + 1
                    const selectionKey = reviewSelection?.pageKeys[index] ?? item.id
                    const arrivalWarehouse = purchaseArrivalWarehouseDisplay(
                      item.rawData,
                      'inboundWarehouseCode' in item ? item.inboundWarehouseCode : null,
                      item.id ? sourceWarehouses.get(item.id) : undefined,
                    )
                    const outboundRequestedQuantity = getOutboundRequestedQuantity(item)
                    const stageQuantity = getStageQuantity(item, item.status, outboundRequestedQuantity)
                    const isSaasChinaOutbound = item.rawData.saasChinaMode === true
                      && (item.status === 'outbound_requested' || item.status === 'completed')
                    const cumulativeOutboundQuantity = numericRawDataValue(item.rawData, 'cumulativeOutboundQuantity')
                    const purchasedQuantity = numericRawDataValue(item.rawData, 'purchasedQuantity')
                    const requestDateElapsedDays = item.requestDate ? daysSinceDateOnly(item.requestDate) : 0
                    const purchaseDateElapsedDays = item.outboundExpectedDate ? daysSinceDateOnly(item.outboundExpectedDate) : 0
                    const isPurchaseRequestOverdue = item.status === 'purchased'
                      && isPurchaseDelayTrackingDate(item.requestDate)
                      && requestDateElapsedDays >= 7
                    const isArrivalOverdue = (item.status === 'purchase_completed' || item.status === 'inspecting') && purchaseDateElapsedDays >= 7
                    const isOverdueRow = isPurchaseRequestOverdue || isArrivalOverdue
                    const purchaseUrgencyStatus = item.purchaseUrgencyStatus ?? (isPurchaseUrgencyActionNeeded(item.status)
                      ? getPurchaseUrgencyStatus(item.rawData)
                      : null)
                    const stockCoverageMonths = getPurchaseStockCoverageMonths(item.rawData)
                    const stickyCellClassName = isOverdueRow ? 'bg-red-50' : 'bg-background'
                    const purchaseUrlHref = typeof item.purchaseUrl === 'string' && /^https?:\/\//.test(item.purchaseUrl)
                      ? item.purchaseUrl
                      : null
                    const costs = calculatePurchaseCosts({
                      requestedQuantity: item.actualPurchaseQuantity ?? item.requestedQuantity,
                      unitCostYuan: item.unitCostYuan,
                      unitCostKrw: item.unitCostKrw,
                    })
                    const receipt = ('purchaseInspection' in item ? item.purchaseInspection : null) as PurchaseInspection | null
                    const receiptSummary = receipt ? inspectionSummary(receipt) : null
                    const ecountMismatchQuantity = item.status === 'inspecting'
                      ? numericRawDataValue(item.rawData, 'ecountInspectionMismatchQuantity')
                      : null
                    const ecountConfirmedWithoutRemainingStock = item.status === 'china_arrived'
                      && stageQuantity === 0 && item.rawData.ecountInspectionArrival === true
                      ? numericRawDataValue(item.rawData, 'ecountInspectionConfirmedQuantity')
                      : null
                    const inspectionIssueCount = 'inspectionIssueCount' in item ? Number(item.inspectionIssueCount ?? 0) : 0
                    const storedPurchasePrices = showPriceComparison ? readPurchasePriceComparison(item.rawData) : null
                    const purchasePrices = storedPurchasePrices && 'masterPurchasePriceCny' in item
                      ? resolvePurchasePriceComparison(
                        storedPurchasePrices,
                        item.masterPurchasePriceCny,
                        item.masterPurchaseShippingCny,
                      )
                      : null
                    const isUrgentRequest = isMainOrders && item.status === 'purchased' && purchaseUrgencyStatus === 'urgent'
                    const statusBadgeClassName = isUrgentRequest
                      ? 'border-orange-400 bg-orange-100 font-semibold text-orange-950 dark:border-orange-400 dark:bg-orange-950 dark:text-orange-200'
                      : undefined
                    const displayStatusLabel = isUrgentRequest
                      ? PURCHASE_URGENCY_STATUS_LABELS.urgent
                      : isPurchaseReviewList && item.reviewStatus
                        ? PURCHASE_REVIEW_LIST_STATUS_LABELS[item.reviewStatus]
                        : PURCHASE_REQUEST_STATUS_LABELS[item.status]
                    const priorityRank = 'purchasePriorityRank' in item ? item.purchasePriorityRank : null
                     const inspectionImageId = ['purchase_completed', 'inspecting', 'china_arrived'].includes(item.status) ? item.id : null
                    return (
                      <tr
                        key={selectionKey ?? item.sku}
                        className={`border-t align-middle ${!isRequestedStatus && !isMainOrders ? '[&>td]:align-top [&>td:not([data-purchase-plan])]:pt-8' : ''} ${isOverdueRow ? 'bg-red-50/80' : ''}`}
                      >
                      <td data-purchase-column="select" className={`sticky left-0 z-10 px-3 py-2 text-center align-middle ${stickyCellClassName}`}>
                        {selectionKey ? <PurchaseRowCheckbox id={selectionKey} /> : null}
                      </td>
                      <td data-purchase-column="number" className={`sticky left-12 z-10 px-3 py-2 text-center text-xs text-muted-foreground tabular-nums align-middle ${stickyCellClassName}`}>
                        {rowNumber.toLocaleString('ko-KR')}
                      </td>
                      <td data-purchase-column="status" className="px-2 py-2 text-center align-middle">
                        {isMainOrders && item.status !== 'requested' && item.id ? (
                          <PurchaseRequestMemo key={item.memo} id={item.id} label={displayStatusLabel} completed={item.status === 'completed'}
                            badgeClassName={statusBadgeClassName} memo={item.memo} productName={item.productName} />
                        ) : (
                          <Badge variant={item.status === 'completed' ? 'default' : 'secondary'} className={statusBadgeClassName}>{displayStatusLabel}</Badge>
                        )}
                        {priorityRank !== null && <PurchaseReviewPriority rank={priorityRank} rawData={item.rawData} />}
                        {item.id && inspectionIssueCount > 0 && <div className="mt-1">
                          <PurchaseInspectionIssueButton purchaseItemId={item.id} issueCount={inspectionIssueCount} />
                        </div>}
                        {item.status === 'inspecting' && receiptSummary?.hasError && <div className="mt-1"><Badge className="border-red-300 bg-red-100 text-red-800">입고오류 · {receiptSummary.difference < 0 ? '부족' : '초과'} {Math.abs(receiptSummary.difference)}개</Badge></div>}
                        {ecountMismatchQuantity !== null && receiptSummary && receiptSummary.receivedQuantity !== ecountMismatchQuantity && (
                          <div className="mt-1">
                            <Badge className="whitespace-normal border-red-300 bg-red-100 text-red-800">
                              이카운트 {formatNumber(ecountMismatchQuantity)}개 · 검수 {formatNumber(receiptSummary.receivedQuantity)}개
                            </Badge>
                          </div>
                        )}
                        {ecountConfirmedWithoutRemainingStock !== null && (
                          <div className="mt-1 text-xs text-muted-foreground">
                            이카운트 확인 {formatNumber(ecountConfirmedWithoutRemainingStock)}개 · 잔량 0개
                          </div>
                        )}
                        {!isPurchaseReviewList && !isUrgentRequest && purchaseUrgencyStatus ? (
                          <div className="mt-1">
                            <Badge
                              className="border-orange-300 bg-orange-100 px-1.5 text-[11px] font-semibold text-orange-800 hover:bg-orange-100"
                              title={`재고 보유 ${formatNumber(stockCoverageMonths)}개월 · 1개월 이하`}
                            >
                              {PURCHASE_URGENCY_STATUS_LABELS[purchaseUrgencyStatus]}
                            </Badge>
                          </div>
                        ) : null}
                        {isPurchaseRequestOverdue ? (
                          <div className="mt-1">
                            <Badge
                              className="max-w-full border-red-200 bg-red-100 px-1.5 text-[11px] text-red-800 hover:bg-red-100"
                              title={`발주요청 날짜 기준 ${requestDateElapsedDays}일 경과`}
                            >
                              {requestDateElapsedDays}일 지연
                            </Badge>
                          </div>
                        ) : null}
                        {isArrivalOverdue ? (
                          <div className="mt-1">
                            <Badge
                              className="max-w-full border-red-200 bg-red-100 px-1.5 text-[11px] text-red-800 hover:bg-red-100"
                              title={`구매날짜 기준 ${purchaseDateElapsedDays}일 경과`}
                            >
                              {purchaseDateElapsedDays}일 지연
                            </Badge>
                          </div>
                        ) : null}
                      </td>
                      <td data-purchase-column="product" className="px-3 py-2 align-middle">
                        {inspectionImageId && <PurchaseInspectionButton id={inspectionImageId} productName={item.productName} imageData={productImages[inspectionImageId]} mode="image" />}
                        <div className={show1688History ? 'flex min-w-0 items-center justify-center gap-1.5' : undefined}>
                          <div className="min-w-0">
                            {!inspectionImageId && <div data-no-translate className="truncate font-medium" title={item.productName}>{item.productName}</div>}
                            <div data-no-translate className="truncate text-xs text-muted-foreground" title={`${item.sku}${item.optionName ? ` · ${item.optionName}` : ''}`}>
                              {item.sku}{item.optionName ? ` · ${item.optionName}` : ''}
                            </div>
                          </div>
                          {show1688History && item.id ? <div className="shrink-0"><PurchaseQualityPdfButton id={item.id} productName={item.productName} /></div> : null}
                        </div>
                      </td>
                      {showPurchaseUrlColumn ? (
                        <td data-purchase-column="url" className="px-2 py-2 text-center align-middle">
                          <div className="inline-flex items-center justify-center gap-1 whitespace-nowrap">
                            {purchaseUrlHref ? (
                              <a
                                href={purchaseUrlHref}
                                target="_blank"
                                rel="noreferrer"
                                title={item.purchaseUrl ?? undefined}
                                className="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium text-blue-700 hover:bg-blue-50"
                              >
                                URL
                                <ExternalLink className="size-3" />
                              </a>
                            ) : (
                              <span className="text-xs text-muted-foreground">-</span>
                            )}
                            {isMainOrders && item.id ? <PurchaseQualityPdfButton id={item.id} productName={item.productName} /> : null}
                          </div>
                          {item.id ? <PurchaseUrlMatchField id={item.id} orderNumber={item.supplierOrderNumber}
                            productName={item.productName} rawData={item.rawData} /> : null}
                        </td>
                      ) : null}
                      <td data-purchase-column="quantity" className="px-2 py-2 text-center tabular-nums align-middle">
                        {isSaasChinaOutbound ? (
                          <div className="mx-auto w-[112px] py-1 text-sm font-medium tabular-nums">
                            {formatNumber(stageQuantity)}
                            <p className="mt-0.5 text-[11px] font-normal leading-tight text-sky-700">중국출고 작업 기준</p>
                          </div>
                        ) : item.status === 'inspecting' ? (
                          <PurchaseInspectionQuantityDisplay
                            receivedQuantity={item.chinaReceivedQuantity}
                            actualPurchaseQuantity={item.actualPurchaseQuantity}
                            requestedQuantity={item.requestedQuantity}
                          />
                        ) : receipt && item.status === 'china_arrived' ? (
                          <span className="inline-block py-1 font-medium">
                            {formatNumber(stageQuantity)}
                          </span>
                        ) : item.id ? (
                          <PurchaseQuantityField
                            id={item.id}
                            field={quantityColumn.field}
                            quantity={stageQuantity}
                            stockLimit={item.status === 'outbound_requested' ? item.chinaCurrentStock : undefined}
                            costSummary={isRequestedStatus && !isPurchaseReviewList ? {
                              unitCostYuan: costs.unitCostYuan,
                              unitCostKrw: costs.unitCostKrw,
                            } : undefined}
                          />
                        ) : (
                          <span className="inline-flex h-7 min-w-16 items-center justify-center text-xs text-muted-foreground">0</span>
                        )}
                        {isPurchaseReviewList && item.rawData.source === 'auto_purchase_recommendation' && (
                          <div className="mt-0.5 text-xs"><PurchaseQuantityEstimate sku={item.sku} /></div>
                        )}
                        {(item.status === 'outbound_requested' || item.status === 'completed')
                          && cumulativeOutboundQuantity !== null ? (
                            <div className="mt-1 whitespace-nowrap text-[11px] text-muted-foreground">
                              누적출고 {formatNumber(cumulativeOutboundQuantity)}
                              {purchasedQuantity !== null ? ` / 구매 ${formatNumber(purchasedQuantity)}` : ''}
                              {item.rawData.isFullyOutbound === true ? (
                                <span className="ml-1 font-medium text-emerald-700">전량출고</span>
                              ) : null}
                            </div>
                          ) : null}
                      </td>
                      {isPurchaseReviewList ? (
                        <td data-purchase-column="domestic-stock" className="whitespace-nowrap px-3 py-2 text-center tabular-nums align-middle">
                          {formatNumber(item.purchaseReviewMetrics?.domesticCurrentStock)}
                        </td>
                      ) : null}
                      {isPurchaseReviewList ? (
                        <td data-purchase-column="order-progress" className="whitespace-nowrap px-3 py-2 align-middle">
                          {'orderProgressLabel' in item ? item.orderProgressLabel : '—'}
                        </td>
                      ) : null}
                      {showArrivalWarehouse && <td data-purchase-column="warehouse" className="whitespace-nowrap px-3 py-2 text-center align-middle">
                        {item.id && ['purchased', 'purchase_completed', 'inspecting'].includes(item.status)
                          ? <PurchaseArrivalWarehouseField key={arrivalWarehouse} id={item.id} warehouse={arrivalWarehouse} />
                          : <span data-no-translate>{('arrivalInventoryWarehouse' in item ? item.arrivalInventoryWarehouse : null) ?? arrivalWarehouse ?? '–'}</span>}
                      </td>}
                      {show1688History ? (
                        <td data-purchase-column="history-1688" className="px-3 py-2 text-center align-middle">
                          <Purchase1688History productName={item.productName} entries={history1688?.get(item.sku) ?? []} unavailable={history1688 === null} />
                        </td>
                      ) : null}
                      {isRequestedStatus ? (
                        <td data-purchase-column="history" className="px-3 py-2 text-center align-middle">
                          <PurchaseReviewHistorySummary history={item.purchaseReviewHistory} />
                        </td>
                      ) : null}
                      {isPurchaseReviewList ? (
                        <td data-purchase-column="sales-history" className="px-3 py-2 text-center align-middle">
                          <PurchaseReviewSalesHistory
                            threeMonthAverage={item.purchaseReviewMetrics?.threeMonthAverageOutgoing ?? null}
                            effectiveMonthlyOutgoing={item.rawData.effectiveMonthlyOutgoing}
                          />
                        </td>
                      ) : null}
                      {isRequestedStatus ? (
                        <td data-purchase-column="amount" className="px-3 py-2 text-right font-medium tabular-nums align-middle">
                          {isPurchaseReviewList ? <PurchaseReviewAmount {...costs} /> : formatCost(costs.totalCostKrw, 0)}
                        </td>
                      ) : null}
                      {showCostColumns ? (
                        <>
                          <td data-purchase-column="unit-yuan" className="px-3 py-2 text-right tabular-nums">{formatCost(costs.unitCostYuan, 2)}</td>
                          <td data-purchase-column="unit-krw" className="px-3 py-2 text-right tabular-nums">{formatCost(costs.unitCostKrw, 0)}</td>
                          <td data-purchase-column="total-yuan" className="px-3 py-2 text-right font-medium tabular-nums">{formatCost(costs.totalCostYuan, 2)}</td>
                          {isRequestedStatus ? null : <td data-purchase-column="total-krw" className="px-3 py-2 text-right font-medium tabular-nums">{formatCost(costs.totalCostKrw, 0)}</td>}
                        </>
                      ) : null}
                      {showBasisColumn ? (
                        <td data-purchase-column="basis" className="px-3 py-2 text-xs text-muted-foreground align-middle">
                          {isPurchaseReviewList
                            ? <PurchaseReviewReason rawData={item.rawData} requestedQuantity={item.requestedQuantity} />
                            : <RecommendationBasisGrid rawData={item.rawData} metrics={item.purchaseReviewMetrics} />}
                        </td>
                      ) : null}
                      {isRequestedStatus ? null : (
                        <td data-purchase-column="management" className="whitespace-nowrap px-3 py-2 text-center align-middle">{item.purchaseManagementCode ?? '-'}</td>
                      )}
                      {isRequestedStatus ? null : (
                        <td data-purchase-column="purchase-info" data-purchase-plan className="px-3 py-2 align-middle">
                          {item.id ? (
                            <>
                              <PurchasePlanFieldsV2
                                id={item.id}
                                supplierOrderNumber={item.supplierOrderNumber}
                                trackingNumber={item.trackingNumber}
                                showTrackingNumber={item.status === 'purchase_completed' || item.status === 'inspecting'}
                                trackingSaveMode={item.status === 'inspecting' ? 'inspection' : 'plan'}
                                dateValue={item.status === 'purchased' || item.status === 'china_arrived' ? item.requestDate : item.outboundExpectedDate}
                                dateField={item.status === 'purchased' || item.status === 'china_arrived' ? 'requestDate' : 'outboundExpectedDate'}
                                dateLabel={item.status === 'china_arrived'
                                  ? '중국도착일'
                                  : item.status === 'purchased'
                                  ? '발주요청 날짜'
                                  : item.status === 'outbound_requested' || item.status === 'completed'
                                    ? '출고날짜'
                                    : '구매날짜'}
                                dateColumn={item.status === 'purchase_completed' || item.status === 'inspecting' ? 'purchase-date' : undefined}
                                useColumnHeaders={showRequestDateSort}
                                afterFields={item.status === 'china_arrived' ? <PurchaseInspectionButton id={item.id} productName={item.productName} /> : undefined}
                              />
                            </>
                          ) : '-'}
                        </td>
                      )}
                      {showPurchaseDateColumn && <td data-purchase-column="purchase-date" className="whitespace-nowrap px-3 py-2 text-center tabular-nums">
                        {readArrivedPurchaseDate(item) ?? '–'}
                      </td>}
                      {showPriceComparison && (
                        <td data-purchase-column="price" className="whitespace-nowrap px-2 py-2 text-center align-middle">
                          {item.id && purchasePrices && (
                            <PurchasePriceComparisonFields
                              key={JSON.stringify(purchasePrices)}
                              id={item.id}
                              productName={item.productName}
                              sku={item.sku}
                              prices={purchasePrices}
                              quantity={item.actualPurchaseQuantity ?? item.requestedQuantity}
                              canEditActual={item.status === 'purchase_completed' || item.status === 'inspecting'}
                            />
                          )}
                        </td>
                      )}
                      {showPaymentControls ? (
                        <td data-purchase-column="payment" className="px-2 py-2 text-center align-middle">
                          {item.id ? (
                            <div className="flex flex-col items-center">
                              {showPurchasePaymentStatus && (
                                <PurchasePaymentStatusField key={`${item.id}:${item.paymentStatus}`} id={item.id}
                                  paymentStatus={item.paymentStatus} paidAt={item.paymentPaidAt} />
                              )}
                              <PurchaseBulkPaymentField key={`${item.id}:${item.bulkPaymentPending}:${item.bulkPaymentDueDate ?? ''}`}
                                id={item.id} productName={item.productName} bulkPaymentPending={item.bulkPaymentPending}
                                bulkPaymentDueDate={item.bulkPaymentDueDate} />
                            </div>
                          ) : '-'}
                        </td>
                      ) : null}
                      {overdueOnly ? (
                        <td data-purchase-column="delay" className="px-3 py-2 align-middle">
                          {item.id ? (
                            <PurchaseDelayReasonField
                              id={item.id}
                              delayReason={item.delayReason}
                              delayNote={item.delayNote}
                              purchasingStatus={item.purchasingStatus}
                              purchasingStatusNote={item.purchasingStatusNote}
                            />
                          ) : '-'}
                        </td>
                      ) : null}
                      <td data-purchase-column="actions" className="px-3 py-2 text-center align-middle">
                        {item.id && (item.status === 'purchase_completed' || item.status === 'inspecting') ? <PurchaseInspectionButton id={item.id} productName={item.productName} /> : item.id ? (
                          <PurchaseStatusButton
                            id={item.id}
                            nextStatus={getNextPurchaseStatus(item.status)}
                            saasChinaMode={item.rawData.saasChinaMode === true}
                            arrivalInventoryId={'arrivalInventoryId' in item ? item.arrivalInventoryId : null}
                            canOpenChinaShipments={canOpenChinaShipments}
                          />
                        ) : '-'}
                      </td>
                      {showRowDelete && <td data-purchase-column="delete" className="px-3 py-2 text-center align-middle">
                        {item.id ? <PurchaseDeleteButton id={item.id} productName={item.productName} /> : '-'}
                      </td>}
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
          <div className="border-t px-3 py-2">
            <PurchaseTablePagination
              placement="bottom"
              basePath={basePath}
              status={selectedStatus}
              arrivalWarehouse={arrivalWarehouse}
              search={search}
              outboundDates={selectedOutboundDates}
              showCosts={showCosts}
              showRecommendationBasis={showRecommendationBasis}
              sort={sort}
              order={order}
              page={page}
              pageSize={pageSize}
              total={total}
              totalPages={totalPages}
              reviewStatuses={selectedReviewStatuses}
            />
          </div>
        </section>
      )}
    </div>
        </PurchaseColumns>
      </PurchaseBulkSelectionProvider>
  )
  return showRecommendationGenerator
    ? <PurchaseQuantityPreviewProvider candidates={quantityPreviewCandidates}>{content}</PurchaseQuantityPreviewProvider>
    : content
}

function PurchaseTablePagination({
  placement,
  listLabel,
  searchControls,
  selectionControl,
  basePath,
  status,
  arrivalWarehouse,
  search,
  outboundDates,
  showCosts,
  showRecommendationBasis,
  sort,
  order,
  page,
  pageSize,
  total,
  totalPages,
  reviewStatuses,
}: {
  placement: 'top' | 'bottom'
  listLabel?: string
  searchControls?: ReactNode
  selectionControl?: ReactNode
  basePath: string
  arrivalWarehouse?: PurchaseArrivalWarehouse
  status: PurchaseRequestStatus | undefined
  search: string | undefined
  outboundDates: string[]
  showCosts: boolean
  showRecommendationBasis: boolean
  sort: string | undefined
  order: 'asc' | 'desc'
  page: number
  pageSize: number
  total: number
  totalPages: number
  reviewStatuses: readonly PurchaseReviewListStatus[]
}) {
  const pageStart = total === 0 ? 0 : (page - 1) * pageSize + 1
  const pageEnd = Math.min(total, page * pageSize)

  return (
    <div className="flex flex-col gap-2 text-sm md:flex-row md:items-center md:justify-between">
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex shrink-0 items-baseline gap-2">
          {listLabel ? <h2 className="text-sm font-semibold">{listLabel} 목록</h2> : null}
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {pageStart.toLocaleString('ko-KR')}-{pageEnd.toLocaleString('ko-KR')} / {total.toLocaleString('ko-KR')}건
          </span>
        </div>
        {searchControls}
      </div>
      <div className="flex w-full flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end md:w-auto md:flex-nowrap">
        {selectionControl}
        <PurchasePaginationControls
          key={`${placement}-${page}-${pageSize}`}
          basePath={basePath}
          status={status}
          arrivalWarehouse={arrivalWarehouse}
          search={search}
          outboundDates={outboundDates}
          showCosts={showCosts}
          showRecommendationBasis={showRecommendationBasis}
          sort={sort}
          order={order}
          page={page}
          pageSize={pageSize}
          totalPages={totalPages}
          reviewStatuses={reviewStatuses}
          idSuffix={placement}
        />
        <Link
          href={purchaseOrdersHref({
            basePath,
            status,
            arrivalWarehouse,
            search,
            showCosts,
            showRecommendationBasis,
            sort,
            order,
            outboundDates,
            reviewStatuses,
            page: Math.max(1, page - 1),
            pageSize,
          })}
          aria-disabled={page <= 1}
          className={`inline-flex h-8 flex-1 items-center justify-center rounded-md border px-3 text-xs font-medium sm:flex-none ${
            page <= 1
              ? 'pointer-events-none border-border bg-muted text-muted-foreground'
              : 'border-border bg-background hover:bg-muted'
          }`}
        >
          이전
        </Link>
        <Link
          href={purchaseOrdersHref({
            basePath,
            status,
            arrivalWarehouse,
            search,
            showCosts,
            showRecommendationBasis,
            sort,
            order,
            outboundDates,
            reviewStatuses,
            page: Math.min(totalPages, page + 1),
            pageSize,
          })}
          aria-disabled={page >= totalPages}
          className={`inline-flex h-8 flex-1 items-center justify-center rounded-md border px-3 text-xs font-medium sm:flex-none ${
            page >= totalPages
              ? 'pointer-events-none border-border bg-muted text-muted-foreground'
              : 'border-border bg-background hover:bg-muted'
          }`}
        >
          다음
        </Link>
      </div>
    </div>
  )
}

function SortHeader({
  label,
  column,
  status,
  arrivalWarehouse,
  search,
  outboundDates,
  showCosts,
  showRecommendationBasis,
  currentSort,
  currentOrder,
  basePath,
  pageSize,
  reviewStatuses,
  align = 'left',
}: {
  label: string
  column: string
  arrivalWarehouse?: PurchaseArrivalWarehouse
  status: PurchaseRequestStatus | undefined
  search: string | undefined
  outboundDates: string[]
  showCosts: boolean
  showRecommendationBasis: boolean
  currentSort: string | undefined
  currentOrder: 'asc' | 'desc'
  basePath: string
  pageSize: number
  reviewStatuses: readonly PurchaseReviewListStatus[]
  align?: 'left' | 'center' | 'right'
}) {
  const nextOrder = currentSort === column && currentOrder === 'asc' ? 'desc' : 'asc'
  const indicator = currentSort === column ? (currentOrder === 'asc' ? '↑' : '↓') : column === 'requestDate' ? '↕' : ''
  const href = purchaseOrdersHref({
    basePath,
    status,
    arrivalWarehouse,
    search,
    outboundDates,
    showCosts,
    showRecommendationBasis,
    sort: column,
    order: nextOrder,
    pageSize,
    reviewStatuses,
  })

  return (
    <Link
      href={href}
      className={`inline-flex w-full items-center gap-1 hover:text-foreground ${
        align === 'right' ? 'justify-end' : align === 'center' ? 'justify-center' : 'justify-start'
      }`}
    >
      {label}
      <span aria-hidden="true" className="text-muted-foreground">{indicator}</span>
    </Link>
  )
}

function getStageQuantityColumn(status: PurchaseRequestStatus) {
  if (status === 'inspecting') return { label: '검수 입고수량', field: 'chinaReceivedQuantity' as const }
  if (status === 'purchased' || status === 'purchase_completed') {
    return { label: '구매수량', field: 'actualPurchaseQuantity' as const }
  }
  if (status === 'china_arrived') {
    return { label: '중국도착수량', field: 'chinaReceivedQuantity' as const }
  }
  if (status === 'outbound_requested' || status === 'completed') {
    return { label: '출고요청수량', field: 'outboundRequestedQuantity' as const }
  }
  return { label: '발주수량', field: 'requestedQuantity' as const }
}

function isPurchaseUrgencyActionNeeded(status: PurchaseRequestStatus) {
  return status === 'requested' || status === 'purchased'
}

function getStageQuantity(
  item: {
    requestedQuantity: number
    actualPurchaseQuantity: number | null
    chinaReceivedQuantity: number | null
  },
  status: PurchaseRequestStatus,
  outboundRequestedQuantity: number,
) {
  if (status === 'inspecting') return item.chinaReceivedQuantity ?? item.actualPurchaseQuantity ?? item.requestedQuantity
  if (status === 'purchased' || status === 'purchase_completed') return item.actualPurchaseQuantity ?? item.requestedQuantity
  if (status === 'china_arrived') {
    return item.chinaReceivedQuantity ?? item.actualPurchaseQuantity ?? item.requestedQuantity
  }
  if (status === 'outbound_requested' || status === 'completed') return outboundRequestedQuantity
  return item.requestedQuantity
}

function RecommendationBasisGrid({
  rawData,
  metrics,
}: {
  rawData: Record<string, unknown>
  metrics: PurchaseReviewOperationalMetrics | null
}) {
  const basis = getRecommendationBasis(rawData, metrics)
  if (!basis) return <span>-</span>
  return (
    <div className="grid grid-cols-2 gap-2 text-center tabular-nums sm:grid-cols-5">
      {basis.items.map(({ label, value }) => <Metric key={label} label={label} value={value} />)}
      {basis.notes.length > 0 ? (
        <div className="col-span-2 flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 text-[11px] font-medium sm:col-span-5">
          {basis.notes.map(({ label, className }, index) => <span key={index} className={className}>{label}</span>)}
        </div>
      ) : null}
    </div>
  )
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className="font-medium text-foreground">{value}</div>
    </div>
  )
}

function stringParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value
}

function parseOutboundDates(value: string | string[] | undefined) {
  const values = Array.isArray(value) ? value : value ? [value] : []
  return Array.from(new Set(values.filter((item) => /^\d{4}-\d{2}-\d{2}$/.test(item))))
}

function parsePurchaseReviewStatuses(value: string | string[] | undefined): PurchaseReviewListStatus[] {
  const values = Array.isArray(value) ? value : value ? [value] : []
  const statuses = Array.from(new Set(values)).filter((status): status is PurchaseReviewListStatus => (
    PURCHASE_REVIEW_LIST_STATUSES.includes(status as PurchaseReviewListStatus)
  ))
  return statuses.length > 0 ? statuses : [...PURCHASE_REVIEW_LIST_STATUSES]
}

function parseStatus(value: string | undefined, allowedStatuses: readonly PurchaseRequestStatus[]): PurchaseRequestStatus | null {
  if (!value) return null
  return allowedStatuses.includes(value as PurchaseRequestStatus) ? value as PurchaseRequestStatus : null
}

function parseOrder(value: string | undefined): 'asc' | 'desc' | null {
  return value === 'asc' || value === 'desc' ? value : null
}

function parsePurchasePageSize(value: string | undefined) {
  const pageSize = Number(value)
  return PURCHASE_PAGE_SIZES.includes(pageSize as (typeof PURCHASE_PAGE_SIZES)[number])
    ? pageSize
    : 50
}

function daysSinceDateOnly(value: Date | string) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return 0
  const today = new Date()
  const start = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
  const end = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  const millisecondsPerDay = 24 * 60 * 60 * 1000
  return Math.floor((end - start) / millisecondsPerDay)
}

function purchaseOrdersHref({
  basePath,
  status,
  arrivalWarehouse,
  search,
  outboundDates,
  reviewStatuses,
  showCosts,
  showRecommendationBasis,
  sort,
  order,
  page,
  pageSize,
}: {
  basePath: string
  arrivalWarehouse?: PurchaseArrivalWarehouse
  status?: PurchaseRequestStatus
  search?: string
  outboundDates?: readonly string[]
  reviewStatuses?: readonly PurchaseReviewListStatus[]
  showCosts?: boolean
  showRecommendationBasis?: boolean
  sort?: string
  order?: 'asc' | 'desc'
  page?: number
  pageSize?: number
}) {
  const params = new URLSearchParams()
  if (status) params.set('status', status)
  if (arrivalWarehouse) params.set('arrivalWarehouse', arrivalWarehouse)
  if (search) params.set('search', search)
  appendOutboundDateParams(params, outboundDates)
  appendPurchaseReviewStatusParams(params, reviewStatuses)
  if (showCosts) params.set('showCosts', '1')
  if (showRecommendationBasis !== undefined) params.set('showRecommendationBasis', showRecommendationBasis ? '1' : '0')
  if (sort) params.set('sort', sort)
  if (order) params.set('order', order)
  if (page && page > 1) params.set('page', String(page))
  if (pageSize && pageSize !== 50) params.set('pageSize', String(pageSize))
  const query = params.toString()
  return query ? `${basePath}?${query}` : basePath
}

function appendOutboundDateParams(params: URLSearchParams, dates: readonly string[] | undefined) {
  dates?.forEach((date) => params.append('outboundDate', date))
}

function appendPurchaseReviewStatusParams(params: URLSearchParams, statuses: readonly PurchaseReviewListStatus[] | undefined) {
  statuses?.forEach((status) => params.append('reviewStatus', status))
}

function formatNumber(value: unknown) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return '-'
  return number.toLocaleString('ko-KR', { maximumFractionDigits: 1 })
}

function readArrivedPurchaseDate(item: {
  status: PurchaseRequestStatus
  rawData: Record<string, unknown>
  requestDate: string | null
  outboundExpectedDate: string | null
}) {
  const recordedDate = item.rawData.purchaseDate
  if (typeof recordedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(recordedDate)) return recordedDate
  if (item.rawData.source === ECOUNT_CHINA_ARRIVED_SOURCE) return item.requestDate
  return item.status === 'china_arrived' ? item.outboundExpectedDate : null
}

function numericRawDataValue(rawData: Record<string, unknown>, key: string) {
  const value = Number(rawData[key])
  return Number.isFinite(value) && value >= 0 ? value : null
}

function formatCost(value: number | null, maximumFractionDigits: number) {
  if (value === null) return '-'
  return value.toLocaleString('ko-KR', {
    minimumFractionDigits: 0,
    maximumFractionDigits,
  })
}

function formatKstTimestamp(value: string | null) {
  if (!value) return '기록 없음'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '기록 없음'
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date)
}
