/**
 * Claims queries with server-side filtering, open-first sorting, and pagination.
 *
 * Used by /orders/claims and /cs/cancel (redirected) to list, filter, and paginate claims.
 * Joins with orders and orderItems for display context.
 */

import { db } from '@/lib/db'
import { claims, orders, orderItems } from '@/lib/db/schema'
import { MARKETPLACE_DISPLAY_NAMES } from '@/lib/marketplace/collect-options'
import { eq, and, inArray, or, ilike, exists, sql } from 'drizzle-orm'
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

const DEFAULT_PAGE_SIZE = 50

export type ClaimSortMode = 'open_first' | 'latest'

export interface ClaimFilters {
  claimType?: ClaimType
  claimStatus?: ClaimStatusFilterValue | string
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
}

function resolveRawString(rawData: unknown, keys: readonly string[]): string | null {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return null
  const record = rawData as Record<string, unknown>
  for (const key of keys) {
    const val = record[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return null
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

/**
 * Get claims with DB-level filtering, open-first sorting, and pagination.
 * Returns claims joined with order context and first item product name.
 */
export async function getClaims(
  userId: string,
  filters: ClaimFilters = {},
): Promise<{
  claims: ClaimWithOrder[]
  total: number
  marketplaces: Array<{ value: string; label: string }>
  statusCounts: ClaimStatusSummary
  normalizedClaimStatus: ClaimStatusFilterValue
}> {
  const page = Math.max(filters.page ?? 1, 1)
  const pageSize = Math.min(Math.max(filters.pageSize ?? DEFAULT_PAGE_SIZE, 10), 100)
  const offset = (page - 1) * pageSize
  const sortMode: ClaimSortMode = filters.sort === 'latest' ? 'latest' : 'open_first'
  const { filterValue: normalizedClaimStatus, statuses: statusFilterList } =
    normalizeClaimStatusFilter(filters.claimStatus)

  // Build WHERE conditions
  const baseConditions = [eq(claims.userId, userId)]
  if (filters.claimType) {
    baseConditions.push(eq(claims.claimType, filters.claimType))
  }

  // Summary scope keeps type + marketplace + search, without narrowing by claimStatus itself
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
          .where(and(eq(orderItems.orderId, claims.orderId), ilike(orderItems.productName, pattern))),
      ),
    ]
    if (matchingMarketIds.length > 0) {
      searchPredicates.push(inArray(claims.marketplaceId, matchingMarketIds))
    }
    const combinedSearch = or(...searchPredicates)
    if (combinedSearch) summaryConditions.push(combinedSearch)
  }

  const conditions = [...summaryConditions]
  if (statusFilterList && statusFilterList.length > 0) {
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
      itemProductName: string | null
      itemOptionText: string | null
    }> | null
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
        COALESCE(${orders.marketplaceOrderId}, ${claims.rawData}->>'marketplaceOrderId') AS marketplace_order_id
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
        first_item.product_name AS "itemProductName",
        first_item.option_text AS "itemOptionText"
      FROM paged_claims pc
      LEFT JOIN LATERAL (
        SELECT oi.product_name, to_jsonb(oi)->>'option_text' AS option_text
        FROM ${orderItems} oi
        WHERE oi.order_id = pc.order_id
        LIMIT 1
      ) first_item ON true
    )
    SELECT
      COALESCE((SELECT json_agg(pwi) FROM paged_with_items pwi), '[]'::json) AS claim_rows,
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

  const combinedRow = (
    Array.isArray(rawCombined)
      ? rawCombined
      : (rawCombined && typeof rawCombined === 'object' && 'rows' in rawCombined && Array.isArray((rawCombined as { rows: unknown }).rows))
        ? (rawCombined as { rows: CombinedClaimsDbRow[] }).rows
        : []
  )[0]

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
    statusFilterList && statusFilterList.length > 0
      ? statusFilterList.reduce((sum, status) => sum + (statusCounts[status] ?? 0), 0)
      : statusCounts.total

  const result: ClaimWithOrder[] = claimRows.map((row) => ({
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
    images: extractClaimImagesFromRawData(row.rawData),
    workflow: row.workflow ?? null,
    inspection: extractClaimInspectionFromRawData(row.rawData),
    requestedAt: row.requestedAt instanceof Date ? row.requestedAt : new Date(row.requestedAt),
    createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt : new Date(row.updatedAt),
    buyerName: row.buyerName ?? resolveRawBuyerName(row.rawData),
    recipientName: row.recipientName,
    marketplaceOrderId: row.marketplaceOrderId,
    productName: row.itemProductName ?? resolveRawProductName(row.rawData),
    optionName: row.itemOptionText ?? resolveRawOptionName(row.rawData),
  }))

  const marketplaces = marketplaceIds
    .map((marketplaceId) => ({
      value: marketplaceId,
      label: MARKETPLACE_DISPLAY_NAMES[marketplaceId] ?? marketplaceId,
    }))
    .sort((a, b) => a.label.localeCompare(b.label, 'ko-KR'))

  return {
    claims: result,
    total,
    marketplaces,
    statusCounts,
    normalizedClaimStatus,
  }
}
