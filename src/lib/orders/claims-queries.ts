/**
 * Claims queries with server-side filtering, open-first sorting, pagination,
 * traffic-light urgent counts, marketplace active counts, warehouse location & stock enrichment,
 * and cancelled_waybill_recalls bridge.
 *
 * Used by /orders/claims, /cs, and /cs/cancel (redirected).
 */

import { db } from '@/lib/db'
import {
  cancelledWaybillRecalls,
  claims,
  orderItems,
  orders,
  shipments,
} from '@/lib/db/schema'
import { MARKETPLACE_DISPLAY_NAMES } from '@/lib/marketplace/collect-options'
import { eq, and, inArray, or, ilike, exists, sql, desc } from 'drizzle-orm'
import type { ClaimType, ClaimStatus } from './types'
import { normalizeClaimStatusFilter, type ClaimStatusFilterValue } from './claim-status'
import {
  extractClaimImagesFromRawData,
  extractClaimOriginalReason,
  extractClaimProcessingMemoFromRawData,
} from './claim-attachments'
import type { ClaimWorkflow } from '@/lib/cs/claim-workflow'
import {
  extractClaimInspectionFromRawData,
  type ClaimInspectionRecord,
} from '@/lib/cs/claim-inspection'
import {
  extractClaimMediaItems,
  loadSkuWarehouseEnrichment,
  resolveClaimSourceUrl,
  type LinkedRecallSummary,
} from '@/lib/cs/claims-enrichment'
import type { ClaimMediaItem } from '@/components/cs/claim-media-viewer'
import { normalizeSkuKey, isOptionalTableMissingError } from '@/lib/shipping/inbound-reprint-queue'

const DEFAULT_PAGE_SIZE = 50
const SELLER_FAULT_SQL_REGEX =
  '(불량|파손|훼손|깨짐|깨져|금이|오배송|다른[[:space:]]*상품|오발송|누락|하자|고장|작동[[:space:]]*안|불량품|파손품|스크래치|기스|오염|defect|damage|broken|wrong[[:space:]]*item|missing)'

export type ClaimSortMode = 'open_first' | 'latest'
export type ClaimUrgentFilter =
  | 'issue_hold'
  | 'fee_dispute'
  | 'pickup_delayed'
  | 'issue_or_fee'
  | 'unrecalled_cancel'

export interface ClaimFilters {
  claimType?: ClaimType
  claimTypes?: ClaimType[]
  claimStatus?: ClaimStatusFilterValue | string
  urgent?: ClaimUrgentFilter
  marketplace?: string
  search?: string
  sort?: ClaimSortMode
  page?: number
  pageSize?: number
}

export interface ClaimStatusSummary {
  total: number
  open: number
  requested: number
  processing: number
  completed: number
  rejected: number
  withdrawn: number
  exception: number
}

export interface ClaimUrgentCounts {
  issueHold: number
  feeDispute: number
  pickupDelayed: number
  unrecalledCancel: number
  issueOrFee: number
}

export interface ClaimTypeCounts {
  openTotal: number
  returnOpen: number
  exchangeOpen: number
  cancelOpen: number
  completedTotal: number
  exceptionTotal: number
}

export interface ClaimMarketplaceCount {
  value: string
  label: string
  openCount: number
  totalCount: number
}

export interface UnrecalledCancelPreview {
  id: string
  trackingNumber: string
  recallStatus: string
  marketplaceId: string | null
  marketplaceName: string
  marketplaceOrderId: string | null
  sabangnetOrderId: string | null
  productName: string | null
  sku: string | null
  quantity: number
  sabangnetCancelStatus: string
  mallCancelStatus: string
  reason: string | null
  createdAt: string
}

export interface ClaimWithOrder {
  // Claim fields
  id: string
  orderId: string | null
  userId: string
  marketplaceId: string
  marketplaceName: string
  marketplaceClaimId: string
  claimType: ClaimType
  claimStatus: ClaimStatus
  reason: string | null
  originalReason: string | null
  processingMemo: string | null
  images: string[]
  workflow: ClaimWorkflow | null
  inspection: ClaimInspectionRecord | null
  requestedAt: Date
  createdAt: Date
  updatedAt: Date
  // Joined order fields (falls back to rawData snapshot when unlinked)
  buyerName: string | null
  recipientName: string | null
  marketplaceOrderId: string | null
  // First item productName/optionName for context (falls back to rawData snapshot when unlinked)
  productName: string | null
  optionName: string | null
  // Enriched logistics & control tower fields
  sku?: string | null
  quantity?: number
  warehouseLocation?: string | null
  availableStock?: number | null
  sabangnetOrderId?: string | null
  originalTrackingNumber?: string | null
  originalCarrier?: string | null
  returnTrackingNumber?: string | null
  reshipTrackingNumber?: string | null
  sourceUrl?: string | null
  faultType?: string | null
  reasonCategory?: string | null
  linkedRecall?: LinkedRecallSummary | null
  media?: ClaimMediaItem[]
}

function resolveRawString(rawData: unknown, keys: readonly string[]): string | null {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return null
  const record = rawData as Record<string, unknown>
  for (const key of keys) {
    const val = record[key]
    if (typeof val === 'string' && val.trim() && val.trim() !== '-') return val.trim()
    if (typeof val === 'number' && Number.isFinite(val)) return String(val)
  }
  return null
}

function resolveRawQuantity(rawData: unknown): number {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return 1
  const raw = (rawData as Record<string, unknown>).quantity
  const num = Number(raw)
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 1
}

function resolveRawProductName(rawData: unknown): string | null {
  return resolveRawString(rawData, ['productName', 'productTitle', 'itemTitle', 'goods_name'])
}

function resolveRawOptionName(rawData: unknown): string | null {
  return resolveRawString(rawData, ['optionName', 'optionText', 'option_text'])
}

function resolveRawBuyerName(rawData: unknown): string | null {
  return resolveRawString(rawData, ['buyerName', 'ordererCompanyName', 'ordererName'])
}

function resolveRawSabangnetOrderId(rawData: unknown): string | null {
  return resolveRawString(rawData, [
    'sabangnetOrderId',
    'sabangnet_order_id',
    'sabangnetOrderNo',
    'sabangnet_order_no',
    'sabangnetIdx',
    'IDX',
    'idx',
    '주문번호(사방넷)',
    '사방넷주문번호',
  ])
}

function extractRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[]
  if (
    result
    && typeof result === 'object'
    && 'rows' in result
    && Array.isArray((result as { rows: unknown }).rows)
  ) {
    return (result as { rows: T[] }).rows
  }
  return []
}

function buildIssueHoldPredicate(userId: string) {
  return sql`(
    (${claims.claimStatus} IN ('requested', 'processing'))
    AND (
      (${claims.rawData}->'_inspection'->>'status' = 'done'
        AND COALESCE(${claims.rawData}->'_inspection'->>'verdict', '') IN ('defective', 'damaged', 'contaminated', 'wrong_item', 'missing_parts', 'used'))
      OR EXISTS (
        SELECT 1 FROM ${cancelledWaybillRecalls} cwr
        WHERE cwr.user_id = ${userId}
          AND cwr.recall_status <> 'undone'
          AND (
            cwr.linked_claim_id = ${claims.id}
            OR (
              cwr.office_category = 'exchange_return'
              AND cwr.external_marketplace_order_id IS NOT NULL
              AND cwr.external_marketplace_order_id = COALESCE(${orders.marketplaceOrderId}, ${claims.rawData}->>'marketplaceOrderId')
            )
          )
          AND (cwr.warehouse_inspection_status = 'issue_flagged' OR cwr.site_process_status = 'hold_issue')
      )
    )
  )`
}

function buildFeeDisputePredicate(userId: string) {
  return sql`(
    (${claims.claimStatus} IN ('requested', 'processing'))
    AND ${claims.claimType} IN ('return', 'exchange')
    AND (
      LOWER(COALESCE(${claims.rawData}->>'faultType', '')) IN ('seller', 'carrier', 'defect')
      OR COALESCE(${claims.reason}, ${claims.rawData}->>'originalText', '') ~* ${SELLER_FAULT_SQL_REGEX}
      OR EXISTS (
        SELECT 1 FROM ${cancelledWaybillRecalls} cwr
        WHERE cwr.user_id = ${userId}
          AND cwr.recall_status <> 'undone'
          AND cwr.linked_claim_id = ${claims.id}
          AND (
            cwr.warehouse_issue_tags ? 'fault_dispute'
            OR cwr.warehouse_issue_tags ? 'fee_manual_check'
            OR (cwr.customer_claims_seller_fault = true AND cwr.warehouse_inspection_status IN ('normal_remorse', 'issue_flagged'))
          )
      )
    )
  )`
}

function buildPickupDelayedPredicate(userId: string) {
  return sql`(
    (${claims.claimStatus} IN ('requested', 'processing'))
    AND ${claims.claimType} IN ('return', 'exchange')
    AND ${claims.requestedAt} < NOW() - INTERVAL '3 days'
    AND COALESCE(${claims.rawData}->'_inspection'->>'status', '') <> 'done'
    AND NOT EXISTS (
      SELECT 1 FROM ${cancelledWaybillRecalls} cwr
      WHERE cwr.user_id = ${userId}
        AND cwr.recall_status <> 'undone'
        AND cwr.linked_claim_id = ${claims.id}
        AND cwr.warehouse_inspection_status IN ('normal_remorse', 'issue_flagged')
    )
  )`
}

/**
 * Get claims with DB-level filtering, open-first sorting, pagination,
 * urgent traffic-light counts, marketplace active counts, warehouse location & stock enrichment,
 * and linked recall records.
 */
export async function getClaims(
  userId: string,
  filters: ClaimFilters = {},
): Promise<{
  claims: ClaimWithOrder[]
  total: number
  marketplaces: Array<{ value: string; label: string }>
  marketplaceCounts: ClaimMarketplaceCount[]
  statusCounts: ClaimStatusSummary
  typeCounts: ClaimTypeCounts
  urgentCounts: ClaimUrgentCounts
  unrecalledCancelItems: UnrecalledCancelPreview[]
  normalizedClaimStatus: ClaimStatusFilterValue
}> {
  const page = Math.max(filters.page ?? 1, 1)
  const pageSize = Math.min(Math.max(filters.pageSize ?? DEFAULT_PAGE_SIZE, 10), 200)
  const offset = (page - 1) * pageSize
  const sortMode: ClaimSortMode = filters.sort === 'latest' ? 'latest' : 'open_first'
  const { filterValue: normalizedClaimStatus, statuses: statusFilterList } =
    normalizeClaimStatusFilter(filters.claimStatus)

  const baseConditions = [eq(claims.userId, userId)]
  if (filters.claimTypes && filters.claimTypes.length > 0) {
    baseConditions.push(inArray(claims.claimType, filters.claimTypes))
  } else if (filters.claimType) {
    baseConditions.push(eq(claims.claimType, filters.claimType))
  }

  const summaryConditions = [...baseConditions]
  if (filters.marketplace) {
    summaryConditions.push(eq(claims.marketplaceId, filters.marketplace))
  }

  const search = filters.search?.trim()
  if (search) {
    const pattern = `%${search}%`
    const lowerSearch = search.toLowerCase()
    const matchingMarketIds = Object.entries(MARKETPLACE_DISPLAY_NAMES)
      .filter(([, label]) => label.toLowerCase().includes(lowerSearch))
      .map(([id]) => id)

    const searchPredicates = [
      ilike(claims.marketplaceId, pattern),
      ilike(claims.marketplaceClaimId, pattern),
      ilike(claims.reason, pattern),
      ilike(orders.marketplaceOrderId, pattern),
      ilike(orders.buyerName, pattern),
      ilike(orders.recipientName, pattern),
      sql`COALESCE(${claims.rawData}->>'marketplaceOrderId', '') ILIKE ${pattern}`,
      sql`COALESCE(${claims.rawData}->>'productName', '') ILIKE ${pattern}`,
      sql`COALESCE(${claims.rawData}->>'productTitle', '') ILIKE ${pattern}`,
      sql`COALESCE(${claims.rawData}->>'itemTitle', '') ILIKE ${pattern}`,
      sql`COALESCE(${claims.rawData}->>'sku', '') ILIKE ${pattern}`,
      sql`COALESCE(${claims.rawData}->>'sabangnetOrderId', '') ILIKE ${pattern}`,
      sql`COALESCE(${claims.rawData}->>'originalTrackingNo', '') ILIKE ${pattern}`,
      sql`COALESCE(${claims.rawData}->>'returnTrackingNumber', '') ILIKE ${pattern}`,
      sql`COALESCE(${claims.rawData}->>'cjReservationNo', '') ILIKE ${pattern}`,
      sql`COALESCE(${claims.rawData}->>'processingMemo', '') ILIKE ${pattern}`,
      sql`COALESCE(${claims.rawData}->>'adminMemo', '') ILIKE ${pattern}`,
      sql`COALESCE(${claims.rawData}->>'memo', '') ILIKE ${pattern}`,
      sql`COALESCE(${claims.rawData}->>'originalReason', '') ILIKE ${pattern}`,
      sql`COALESCE(${claims.rawData}->>'originalText', '') ILIKE ${pattern}`,
      sql`COALESCE(${claims.rawData}->>'buyerName', '') ILIKE ${pattern}`,
      sql`COALESCE(${claims.rawData}->>'ordererCompanyName', '') ILIKE ${pattern}`,
      exists(
        db
          .select({ one: sql`1` })
          .from(orderItems)
          .where(
            and(
              eq(orderItems.orderId, claims.orderId),
              or(ilike(orderItems.productName, pattern), ilike(orderItems.sku, pattern)),
            ),
          ),
      ),
      exists(
        db
          .select({ one: sql`1` })
          .from(shipments)
          .where(and(eq(shipments.orderId, claims.orderId), ilike(shipments.trackingNumber, pattern))),
      ),
    ]
    if (matchingMarketIds.length > 0) {
      searchPredicates.push(inArray(claims.marketplaceId, matchingMarketIds))
    }
    const combinedSearch = or(...searchPredicates)
    if (combinedSearch) summaryConditions.push(combinedSearch)
  }

  const conditions = [...summaryConditions]
  if (filters.urgent === 'issue_hold') {
    conditions.push(buildIssueHoldPredicate(userId))
  } else if (filters.urgent === 'fee_dispute') {
    conditions.push(buildFeeDisputePredicate(userId))
  } else if (filters.urgent === 'pickup_delayed') {
    conditions.push(buildPickupDelayedPredicate(userId))
  } else if (filters.urgent === 'issue_or_fee') {
    conditions.push(sql`(${buildIssueHoldPredicate(userId)} OR ${buildFeeDisputePredicate(userId)})`)
  } else if (filters.urgent === 'unrecalled_cancel') {
    conditions.push(eq(claims.claimType, 'cancel'))
    conditions.push(inArray(claims.claimStatus, ['requested', 'processing']))
  } else if (statusFilterList && statusFilterList.length > 0) {
    conditions.push(inArray(claims.claimStatus, statusFilterList))
  }

  const summaryWhereClause = and(...summaryConditions)
  const whereClause = and(...conditions)
  const openPriorityOrder = sql`CASE
    WHEN ${claims.claimStatus} = 'requested' THEN 0
    WHEN ${claims.claimStatus} = 'processing' THEN 1
    WHEN ${claims.claimStatus} = 'completed' THEN 2
    WHEN ${claims.claimStatus} = 'rejected' THEN 3
    ELSE 4
  END ASC`

  const orderBySql =
    sortMode === 'open_first'
      ? sql`${openPriorityOrder}, ${claims.requestedAt} DESC, ${claims.updatedAt} DESC`
      : sql`${claims.requestedAt} DESC, ${claims.updatedAt} DESC`

  const baseWhereSql = and(...baseConditions)!
  const summaryWhereSql = summaryWhereClause ?? baseWhereSql
  const listWhereSql = whereClause ?? summaryWhereSql

  type CombinedClaimsDbRow = {
    claim_rows: Array<{
      id: string
      orderId: string | null
      userId: string
      marketplaceId: string
      marketplaceClaimId: string
      claimType: string
      claimStatus: string
      reason: string | null
      rawData: Record<string, unknown> | null
      workflow: ClaimWorkflow | null
      requestedAt: Date | string
      createdAt: Date | string
      updatedAt: Date | string
      buyerName: string | null
      recipientName: string | null
      marketplaceOrderId: string | null
      orderRawData: Record<string, unknown> | null
      itemProductName: string | null
      itemOptionText: string | null
      itemSku: string | null
      itemQuantity: number | null
      shipmentTrackingNumber: string | null
      shipmentCarrierName: string | null
    }> | null
    filtered_total: number | null
    status_groups: Array<{ status: string; value: number }> | null
    marketplaces: string[] | null
  }

  const rawCombined = await db.execute<CombinedClaimsDbRow>(sql`
    WITH paged_claims AS (
      SELECT
        ${claims.id} AS id,
        ${claims.orderId} AS order_id,
        ${claims.userId} AS user_id,
        ${claims.marketplaceId} AS marketplace_id,
        ${claims.marketplaceClaimId} AS marketplace_claim_id,
        ${claims.claimType} AS claim_type,
        ${claims.claimStatus} AS claim_status,
        ${claims.reason} AS reason,
        ${claims.rawData} AS raw_data,
        ${claims.rawData}->'_csWorkflow' AS workflow,
        ${claims.requestedAt} AS requested_at,
        ${claims.createdAt} AS created_at,
        ${claims.updatedAt} AS updated_at,
        ${orders.buyerName} AS buyer_name,
        ${orders.recipientName} AS recipient_name,
        COALESCE(${orders.marketplaceOrderId}, ${claims.rawData}->>'marketplaceOrderId') AS marketplace_order_id,
        ${orders.rawData} AS order_raw_data
      FROM ${claims}
      LEFT JOIN ${orders} ON ${claims.orderId} = ${orders.id}
      WHERE ${listWhereSql}
      ORDER BY ${orderBySql}
      LIMIT ${pageSize}
      OFFSET ${offset}
    ),
    paged_with_items AS (
      SELECT
        pc.id,
        pc.order_id AS "orderId",
        pc.user_id AS "userId",
        pc.marketplace_id AS "marketplaceId",
        pc.marketplace_claim_id AS "marketplaceClaimId",
        pc.claim_type AS "claimType",
        pc.claim_status AS "claimStatus",
        pc.reason,
        pc.raw_data AS "rawData",
        pc.workflow,
        pc.requested_at AS "requestedAt",
        pc.created_at AS "createdAt",
        pc.updated_at AS "updatedAt",
        pc.buyer_name AS "buyerName",
        pc.recipient_name AS "recipientName",
        pc.marketplace_order_id AS "marketplaceOrderId",
        pc.order_raw_data AS "orderRawData",
        first_item.product_name AS "itemProductName",
        first_item.option_text AS "itemOptionText",
        first_item.sku AS "itemSku",
        first_item.quantity AS "itemQuantity",
        first_ship.tracking_number AS "shipmentTrackingNumber",
        first_ship.carrier_name AS "shipmentCarrierName"
      FROM paged_claims pc
      LEFT JOIN LATERAL (
        SELECT
          oi.product_name,
          to_jsonb(oi)->>'option_text' AS option_text,
          oi.sku,
          oi.quantity
        FROM ${orderItems} oi
        WHERE oi.order_id = pc.order_id
        LIMIT 1
      ) first_item ON true
      LEFT JOIN LATERAL (
        SELECT s.tracking_number, s.carrier_name
        FROM ${shipments} s
        WHERE s.order_id = pc.order_id
        ORDER BY s.updated_at DESC
        LIMIT 1
      ) first_ship ON true
    )
    SELECT
      COALESCE((SELECT json_agg(pwi) FROM paged_with_items pwi), '[]'::json) AS claim_rows,
      (
        SELECT COUNT(${claims.id})::int
        FROM ${claims}
        LEFT JOIN ${orders} ON ${claims.orderId} = ${orders.id}
        WHERE ${listWhereSql}
      ) AS filtered_total,
      COALESCE(
        (
          SELECT json_agg(sg) FROM (
            SELECT ${claims.claimStatus}::text AS status, COUNT(${claims.id})::int AS value
            FROM ${claims}
            LEFT JOIN ${orders} ON ${claims.orderId} = ${orders.id}
            WHERE ${summaryWhereSql}
            GROUP BY ${claims.claimStatus}
          ) sg
        ),
        '[]'::json
      ) AS status_groups,
      COALESCE(
        (
          SELECT json_agg(m.marketplace_id) FROM (
            SELECT DISTINCT ${claims.marketplaceId} AS marketplace_id
            FROM ${claims}
            WHERE ${baseWhereSql}
          ) m
        ),
        '[]'::json
      ) AS marketplaces
  `)

  const combinedRow = extractRows<CombinedClaimsDbRow>(rawCombined)[0]
  const claimRows = combinedRow?.claim_rows ?? []
  const statusGroupRows = combinedRow?.status_groups ?? []
  const marketplaceIds = combinedRow?.marketplaces ?? []

  const statusCounts: ClaimStatusSummary = {
    total: 0,
    open: 0,
    requested: 0,
    processing: 0,
    completed: 0,
    rejected: 0,
    withdrawn: 0,
    exception: 0,
  }
  for (const row of statusGroupRows) {
    const val = Number(row.value ?? 0)
    const status = row.status as ClaimStatus
    if (status in statusCounts) {
      statusCounts[status] += val
    }
    statusCounts.total += val
  }
  statusCounts.open = statusCounts.requested + statusCounts.processing
  statusCounts.exception = statusCounts.rejected + statusCounts.withdrawn

  const total =
    typeof combinedRow?.filtered_total === 'number'
      ? combinedRow.filtered_total
      : statusFilterList && statusFilterList.length > 0
        ? statusFilterList.reduce((sum, status) => sum + (statusCounts[status] ?? 0), 0)
        : statusCounts.total

  // Parallel workspace-level aggregations: type counts, marketplace active counts, urgent traffic-light counts,
  // linked recalls for paged claims, and warehouse SKU enrichment!
  const pagedClaimIds = claimRows.map((r) => r.id)
  const pagedMktOrderIds = Array.from(
    new Set(claimRows.map((r) => r.marketplaceOrderId).filter((v): v is string => Boolean(v))),
  )

  const [
    metaStats,
    unrecalledCancelData,
    linkedRecallMap,
    warehouseMeta,
  ] = await Promise.all([
    // 1. Type counts + Marketplace open counts + Claim-side urgent counts
    (async () => {
      type MetaRow = {
        open_total: number
        return_open: number
        exchange_open: number
        cancel_open: number
        completed_total: number
        exception_total: number
        issue_hold: number
        fee_dispute: number
        pickup_delayed: number
        issue_or_fee: number
      }
      type MktCountRow = {
        marketplace_id: string
        open_count: number
        total_count: number
      }
      let typeCounts: ClaimTypeCounts = {
        openTotal: statusCounts.open,
        returnOpen: 0,
        exchangeOpen: 0,
        cancelOpen: 0,
        completedTotal: statusCounts.completed,
        exceptionTotal: statusCounts.exception,
      }
      let urgentBase = {
        issueHold: 0,
        feeDispute: 0,
        pickupDelayed: 0,
        issueOrFee: 0,
      }
      let marketplaceCounts: ClaimMarketplaceCount[] = []

      try {
        const [metaRes, mktRes] = await Promise.all([
          db.execute<MetaRow>(sql`
            SELECT
              COUNT(*) FILTER (WHERE ${claims.claimStatus} IN ('requested', 'processing'))::int AS open_total,
              COUNT(*) FILTER (WHERE ${claims.claimStatus} IN ('requested', 'processing') AND ${claims.claimType} = 'return')::int AS return_open,
              COUNT(*) FILTER (WHERE ${claims.claimStatus} IN ('requested', 'processing') AND ${claims.claimType} = 'exchange')::int AS exchange_open,
              COUNT(*) FILTER (WHERE ${claims.claimStatus} IN ('requested', 'processing') AND ${claims.claimType} = 'cancel')::int AS cancel_open,
              COUNT(*) FILTER (WHERE ${claims.claimStatus} = 'completed')::int AS completed_total,
              COUNT(*) FILTER (WHERE ${claims.claimStatus} IN ('rejected', 'withdrawn'))::int AS exception_total,
              COUNT(*) FILTER (WHERE ${buildIssueHoldPredicate(userId)})::int AS issue_hold,
              COUNT(*) FILTER (WHERE ${buildFeeDisputePredicate(userId)})::int AS fee_dispute,
              COUNT(*) FILTER (WHERE ${buildPickupDelayedPredicate(userId)})::int AS pickup_delayed,
              COUNT(*) FILTER (WHERE ${buildIssueHoldPredicate(userId)} OR ${buildFeeDisputePredicate(userId)})::int AS issue_or_fee
            FROM ${claims}
            LEFT JOIN ${orders} ON ${claims.orderId} = ${orders.id}
            WHERE ${claims.userId} = ${userId}
          `),
          db.execute<MktCountRow>(sql`
            SELECT
              ${claims.marketplaceId} AS marketplace_id,
              COUNT(*) FILTER (WHERE ${claims.claimStatus} IN ('requested', 'processing'))::int AS open_count,
              COUNT(*)::int AS total_count
            FROM ${claims}
            WHERE ${claims.userId} = ${userId}
            GROUP BY ${claims.marketplaceId}
            ORDER BY open_count DESC, total_count DESC
          `),
        ])
        const m = extractRows<MetaRow>(metaRes)[0]
        if (m) {
          typeCounts = {
            openTotal: Number(m.open_total ?? 0),
            returnOpen: Number(m.return_open ?? 0),
            exchangeOpen: Number(m.exchange_open ?? 0),
            cancelOpen: Number(m.cancel_open ?? 0),
            completedTotal: Number(m.completed_total ?? 0),
            exceptionTotal: Number(m.exception_total ?? 0),
          }
          urgentBase = {
            issueHold: Number(m.issue_hold ?? 0),
            feeDispute: Number(m.fee_dispute ?? 0),
            pickupDelayed: Number(m.pickup_delayed ?? 0),
            issueOrFee: Number(m.issue_or_fee ?? 0),
          }
        }
        marketplaceCounts = extractRows<MktCountRow>(mktRes).map((row) => ({
          value: row.marketplace_id,
          label: MARKETPLACE_DISPLAY_NAMES[row.marketplace_id] ?? row.marketplace_id,
          openCount: Number(row.open_count ?? 0),
          totalCount: Number(row.total_count ?? 0),
        }))
      } catch (error) {
        if (!isOptionalTableMissingError(error)) {
          // Graceful fallback in minimal test DBs without cancelled_waybill_recalls
        }
      }
      return { typeCounts, urgentBase, marketplaceCounts }
    })(),

    // 2. Unrecalled / uncompleted cancel waybills from cancelled_waybill_recalls
    (async () => {
      try {
        const rows = await db
          .select({
            id: cancelledWaybillRecalls.id,
            trackingNumber: cancelledWaybillRecalls.trackingNumber,
            recallStatus: cancelledWaybillRecalls.recallStatus,
            externalMarketplaceId: cancelledWaybillRecalls.externalMarketplaceId,
            externalMarketplaceOrderId: cancelledWaybillRecalls.externalMarketplaceOrderId,
            sabangnetOrderId: cancelledWaybillRecalls.sabangnetOrderId,
            externalProductName: cancelledWaybillRecalls.externalProductName,
            externalSku: cancelledWaybillRecalls.externalSku,
            externalQuantity: cancelledWaybillRecalls.externalQuantity,
            sabangnetCancelStatus: cancelledWaybillRecalls.sabangnetCancelStatus,
            mallCancelStatus: cancelledWaybillRecalls.mallCancelStatus,
            classificationReason: cancelledWaybillRecalls.classificationReason,
            externalReason: cancelledWaybillRecalls.externalReason,
            createdAt: cancelledWaybillRecalls.createdAt,
          })
          .from(cancelledWaybillRecalls)
          .where(
            and(
              eq(cancelledWaybillRecalls.userId, userId),
              eq(cancelledWaybillRecalls.officeCategory, 'cancel'),
              sql`${cancelledWaybillRecalls.recallStatus} <> 'undone'`,
              sql`(
                ${cancelledWaybillRecalls.recallStatus} = 'pending'
                OR ${cancelledWaybillRecalls.sabangnetCancelStatus} NOT IN ('completed', 'not_applicable')
                OR ${cancelledWaybillRecalls.mallCancelStatus} NOT IN ('completed', 'not_applicable')
              )`,
            ),
          )
          .orderBy(desc(cancelledWaybillRecalls.createdAt))
          .limit(40)

        const previews: UnrecalledCancelPreview[] = rows.map((r) => ({
          id: r.id,
          trackingNumber: r.trackingNumber,
          recallStatus: r.recallStatus,
          marketplaceId: r.externalMarketplaceId ?? null,
          marketplaceName: r.externalMarketplaceId
            ? (MARKETPLACE_DISPLAY_NAMES[r.externalMarketplaceId] ?? r.externalMarketplaceId)
            : '미매칭/사방넷',
          marketplaceOrderId: r.externalMarketplaceOrderId ?? null,
          sabangnetOrderId: r.sabangnetOrderId ?? null,
          productName: r.externalProductName ?? null,
          sku: r.externalSku ?? null,
          quantity: r.externalQuantity && r.externalQuantity > 0 ? r.externalQuantity : 1,
          sabangnetCancelStatus: r.sabangnetCancelStatus ?? 'pending',
          mallCancelStatus: r.mallCancelStatus ?? 'pending',
          reason: r.classificationReason ?? r.externalReason ?? null,
          createdAt: r.createdAt.toISOString(),
        }))
        return { count: rows.length, items: previews }
      } catch (error) {
        if (!isOptionalTableMissingError(error)) {
          return { count: 0, items: [] as UnrecalledCancelPreview[] }
        }
        return { count: 0, items: [] as UnrecalledCancelPreview[] }
      }
    })(),

    // 3. Linked exchange/return recall records for paged claims
    (async () => {
      const byClaimId = new Map<string, LinkedRecallSummary>()
      const byMktOrderId = new Map<string, LinkedRecallSummary>()
      if (pagedClaimIds.length === 0 && pagedMktOrderIds.length === 0) {
        return { byClaimId, byMktOrderId }
      }
      try {
        const matchConds = []
        if (pagedClaimIds.length > 0) {
          matchConds.push(inArray(cancelledWaybillRecalls.linkedClaimId, pagedClaimIds))
        }
        if (pagedMktOrderIds.length > 0) {
          matchConds.push(
            and(
              eq(cancelledWaybillRecalls.officeCategory, 'exchange_return'),
              inArray(cancelledWaybillRecalls.externalMarketplaceOrderId, pagedMktOrderIds),
            ),
          )
        }
        if (matchConds.length === 0) return { byClaimId, byMktOrderId }

        const recallRows = await db
          .select()
          .from(cancelledWaybillRecalls)
          .where(
            and(
              eq(cancelledWaybillRecalls.userId, userId),
              sql`${cancelledWaybillRecalls.recallStatus} <> 'undone'`,
              or(...matchConds)!,
            ),
          )
          .orderBy(desc(cancelledWaybillRecalls.updatedAt))

        for (const r of recallRows) {
          const snap = (r.snapshot ?? {}) as Record<string, unknown>
          const summary: LinkedRecallSummary = {
            id: r.id,
            trackingNumber: r.trackingNumber,
            warehouseInspectionStatus: (r.warehouseInspectionStatus as LinkedRecallSummary['warehouseInspectionStatus']) || 'pending',
            warehouseInspectedAt: r.warehouseInspectedAt ? r.warehouseInspectedAt.toISOString() : null,
            warehouseInspectedByLabel: r.warehouseInspectedByLabel ?? null,
            warehouseIssueTags: Array.isArray(r.warehouseIssueTags) ? r.warehouseIssueTags : [],
            warehouseMemo: r.warehouseMemo ?? null,
            warehouseMediaUrls: Array.isArray(r.warehouseMediaUrls) ? r.warehouseMediaUrls : [],
            restockEligible: r.restockEligible ?? null,
            siteProcessStatus: (r.siteProcessStatus as LinkedRecallSummary['siteProcessStatus']) || 'pending',
            siteProcessedAt: r.siteProcessedAt ? r.siteProcessedAt.toISOString() : null,
            siteProcessNote: r.siteProcessNote ?? null,
            sabangnetClaimStatus: (r.sabangnetClaimStatus as LinkedRecallSummary['sabangnetClaimStatus']) || 'pending',
            sabangnetClaimProcessedAt: r.sabangnetClaimProcessedAt ? r.sabangnetClaimProcessedAt.toISOString() : null,
            restockStatus: (r.restockStatus as LinkedRecallSummary['restockStatus']) || 'not_applicable',
            exchangeReturnStatus: (r.exchangeReturnStatus as LinkedRecallSummary['exchangeReturnStatus']) || 'pending',
            customerMedia: Array.isArray(snap.customerMedia)
              ? (snap.customerMedia as LinkedRecallSummary['customerMedia'])
              : [],
          }
          if (r.linkedClaimId && !byClaimId.has(r.linkedClaimId)) {
            byClaimId.set(r.linkedClaimId, summary)
          }
          if (r.externalMarketplaceOrderId && !byMktOrderId.has(r.externalMarketplaceOrderId)) {
            byMktOrderId.set(r.externalMarketplaceOrderId, summary)
          }
        }
      } catch (error) {
        if (!isOptionalTableMissingError(error)) {
          // Graceful fallback
        }
      }
      return { byClaimId, byMktOrderId }
    })(),

    // 4. Batch warehouse location & live stock lookup
    (async () => {
      const skus: string[] = []
      const productNames: string[] = []
      for (const r of claimRows) {
        const sku = r.itemSku ?? resolveRawString(r.rawData, ['sku', 'internalSku', 'productSku'])
        if (sku) skus.push(sku)
        const pname = r.itemProductName ?? resolveRawProductName(r.rawData)
        if (pname) productNames.push(pname)
      }
      return loadSkuWarehouseEnrichment(userId, { skus, productNames })
    })(),
  ])

  const result: ClaimWithOrder[] = claimRows.map((row) => {
    const productName = row.itemProductName ?? resolveRawProductName(row.rawData)
    const optionName = row.itemOptionText ?? resolveRawOptionName(row.rawData)
    const rawSku = row.itemSku ?? resolveRawString(row.rawData, ['sku', 'internalSku', 'productSku'])
    const stockBySku = rawSku ? warehouseMeta.bySku.get(normalizeSkuKey(rawSku)) : undefined
    const stockByName = !stockBySku && productName
      ? warehouseMeta.byProductName.get(productName.trim())
      : undefined
    const resolvedInfo = stockBySku ?? stockByName
    const finalSku = rawSku ?? resolvedInfo?.sku ?? null

    const inspection = extractClaimInspectionFromRawData(row.rawData)
    const images = extractClaimImagesFromRawData(row.rawData)
    const linkedRecall =
      linkedRecallMap.byClaimId.get(row.id)
      ?? (row.marketplaceOrderId ? linkedRecallMap.byMktOrderId.get(row.marketplaceOrderId) : undefined)
      ?? null

    const originalTrackingNumber =
      row.shipmentTrackingNumber
      ?? resolveRawString(row.rawData, ['originalTrackingNo', 'trackingNumber', 'invoiceNo', 'waybillNo'])
    const originalCarrier =
      row.shipmentCarrierName
      ?? resolveRawString(row.rawData, ['originalCarrier', 'carrierName'])
    const returnTrackingNumber =
      resolveRawString(row.rawData, [
        'returnTrackingNumber',
        'returnInvoiceNo',
        'collectTrackingNumber',
        'collectInvoiceNo',
        'returnWaybillNo',
        'cjReservationNo',
      ])
      ?? (linkedRecall?.trackingNumber && linkedRecall.trackingNumber !== originalTrackingNumber
        ? linkedRecall.trackingNumber
        : null)
    const reshipTrackingNumber =
      inspection?.reshipDeduction?.trackingNumber
      ?? resolveRawString(row.rawData, ['reshipTrackingNumber', 'exchangeTrackingNumber', 'reDeliveryInvoiceNo'])

    const sabangnetOrderId =
      resolveRawSabangnetOrderId(row.orderRawData)
      ?? resolveRawSabangnetOrderId(row.rawData)

    const media = extractClaimMediaItems(
      images,
      row.rawData,
      linkedRecall?.customerMedia,
      linkedRecall?.warehouseMediaUrls,
      inspection?.photos,
    )

    return {
      id: row.id,
      orderId: row.orderId,
      userId: row.userId,
      marketplaceId: row.marketplaceId,
      marketplaceName: MARKETPLACE_DISPLAY_NAMES[row.marketplaceId] ?? row.marketplaceId,
      marketplaceClaimId: row.marketplaceClaimId,
      claimType: row.claimType as ClaimType,
      claimStatus: row.claimStatus as ClaimStatus,
      reason: row.reason,
      originalReason: extractClaimOriginalReason(row.reason, row.rawData),
      processingMemo: extractClaimProcessingMemoFromRawData(row.rawData),
      images,
      workflow: row.workflow ?? null,
      inspection,
      requestedAt: row.requestedAt instanceof Date ? row.requestedAt : new Date(row.requestedAt),
      createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
      updatedAt: row.updatedAt instanceof Date ? row.updatedAt : new Date(row.updatedAt),
      buyerName: row.buyerName ?? resolveRawBuyerName(row.rawData),
      recipientName: row.recipientName,
      marketplaceOrderId: row.marketplaceOrderId,
      productName,
      optionName,
      sku: finalSku,
      quantity: row.itemQuantity && row.itemQuantity > 0 ? row.itemQuantity : resolveRawQuantity(row.rawData),
      warehouseLocation: resolvedInfo?.warehouseLocation ?? null,
      availableStock: resolvedInfo?.availableStock ?? null,
      sabangnetOrderId,
      originalTrackingNumber,
      originalCarrier,
      returnTrackingNumber,
      reshipTrackingNumber,
      sourceUrl: resolveClaimSourceUrl({
        marketplaceId: row.marketplaceId,
        marketplaceClaimId: row.marketplaceClaimId,
        rawData: row.rawData,
      }),
      faultType: resolveRawString(row.rawData, ['faultType', 'faultParty']),
      reasonCategory: resolveRawString(row.rawData, ['reasonCategory']),
      linkedRecall,
      media,
    }
  })

  const marketplaces = marketplaceIds
    .map((marketplaceId) => ({
      value: marketplaceId,
      label: MARKETPLACE_DISPLAY_NAMES[marketplaceId] ?? marketplaceId,
    }))
    .sort((a, b) => a.label.localeCompare(b.label, 'ko-KR'))

  const urgentCounts: ClaimUrgentCounts = {
    issueHold: metaStats.urgentBase.issueHold,
    feeDispute: metaStats.urgentBase.feeDispute,
    pickupDelayed: metaStats.urgentBase.pickupDelayed,
    unrecalledCancel: unrecalledCancelData.count,
    issueOrFee: metaStats.urgentBase.issueOrFee,
  }

  return {
    claims: result,
    total,
    marketplaces,
    marketplaceCounts: metaStats.marketplaceCounts.length > 0
      ? metaStats.marketplaceCounts
      : marketplaces.map((m) => ({ value: m.value, label: m.label, openCount: 0, totalCount: 0 })),
    statusCounts,
    typeCounts: metaStats.typeCounts,
    urgentCounts,
    unrecalledCancelItems: unrecalledCancelData.items,
    normalizedClaimStatus,
  }
}
