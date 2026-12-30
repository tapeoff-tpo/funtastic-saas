/**
 * Claims queries with server-side filtering, open-first sorting, and pagination.
 *
 * Used by /orders/claims and /cs/cancel (redirected) to list, filter, and paginate claims.
 * Joins with orders and orderItems for display context.
 */

import { db } from '@/lib/db'
import { claims, orders, orderItems } from '@/lib/db/schema'
import { MARKETPLACE_DISPLAY_NAMES } from '@/lib/marketplace/collect-options'
import { eq, and, desc, count, inArray, or, ilike, exists, sql } from 'drizzle-orm'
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
  // Order: 접수(requested) → 진행중(processing) → 완료(completed) → 반려(rejected) → 철회(withdrawn)
  const openPriorityOrder = sql`CASE
    WHEN ${claims.claimStatus} = 'requested' THEN 0
    WHEN ${claims.claimStatus} = 'processing' THEN 1
    WHEN ${claims.claimStatus} = 'completed' THEN 2
    WHEN ${claims.claimStatus} = 'rejected' THEN 3
    ELSE 4
  END ASC`

  const orderByClauses =
    sortMode === 'open_first'
      ? [openPriorityOrder, desc(claims.requestedAt), desc(claims.updatedAt)]
      : [desc(claims.requestedAt), desc(claims.updatedAt)]

  const [claimRows, countRows, statusGroupRows, marketplaceRows] = await Promise.all([
    db
      .select({
        id: claims.id,
        orderId: claims.orderId,
        userId: claims.userId,
        marketplaceId: claims.marketplaceId,
        marketplaceClaimId: claims.marketplaceClaimId,
        claimType: claims.claimType,
        claimStatus: claims.claimStatus,
        reason: claims.reason,
        rawData: claims.rawData,
        workflow: sql<ClaimWorkflow | null>`${claims.rawData}->'_csWorkflow'`,
        requestedAt: claims.requestedAt,
        createdAt: claims.createdAt,
        updatedAt: claims.updatedAt,
        buyerName: orders.buyerName,
        recipientName: orders.recipientName,
        marketplaceOrderId: sql<string | null>`COALESCE(${orders.marketplaceOrderId}, ${claims.rawData}->>'marketplaceOrderId')`,
      })
      .from(claims)
      .leftJoin(orders, eq(claims.orderId, orders.id))
      .where(whereClause)
      .orderBy(...orderByClauses)
      .limit(pageSize)
      .offset(offset),
    db
      .select({ value: count(claims.id) })
      .from(claims)
      .leftJoin(orders, eq(claims.orderId, orders.id))
      .where(whereClause),
    db
      .select({
        status: claims.claimStatus,
        value: count(claims.id),
      })
      .from(claims)
      .leftJoin(orders, eq(claims.orderId, orders.id))
      .where(summaryWhereClause)
      .groupBy(claims.claimStatus),
    db
      .selectDistinct({ marketplaceId: claims.marketplaceId })
      .from(claims)
      .where(and(...baseConditions)),
  ])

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

  // Fetch first item productName/optionText per order (one query, then map)
  const orderIds = claimRows.map((r) => r.orderId).filter((id): id is string => Boolean(id))
  const itemSummaryByOrderId = new Map<string, { productName: string; optionText: string | null }>()

  if (orderIds.length > 0) {
    const itemRows = await db
      .select({
        orderId: orderItems.orderId,
        productName: orderItems.productName,
        optionText: orderItems.optionText,
      })
      .from(orderItems)
      .where(inArray(orderItems.orderId, orderIds))

    for (const row of itemRows) {
      if (!itemSummaryByOrderId.has(row.orderId)) {
        itemSummaryByOrderId.set(row.orderId, {
          productName: row.productName,
          optionText: row.optionText,
        })
      }
    }
  }

  const result: ClaimWithOrder[] = claimRows.map((row) => {
    const firstItem = row.orderId ? itemSummaryByOrderId.get(row.orderId) : undefined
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
      images: extractClaimImagesFromRawData(row.rawData),
      workflow: row.workflow ?? null,
      inspection: extractClaimInspectionFromRawData(row.rawData),
      requestedAt: row.requestedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      buyerName: row.buyerName ?? resolveRawBuyerName(row.rawData),
      recipientName: row.recipientName,
      marketplaceOrderId: row.marketplaceOrderId,
      productName: firstItem?.productName ?? resolveRawProductName(row.rawData),
      optionName: firstItem?.optionText ?? resolveRawOptionName(row.rawData),
    }
  })

  const marketplaces = marketplaceRows
    .map((row) => ({
      value: row.marketplaceId,
      label: MARKETPLACE_DISPLAY_NAMES[row.marketplaceId] ?? row.marketplaceId,
    }))
    .sort((a, b) => a.label.localeCompare(b.label, 'ko-KR'))

  return {
    claims: result,
    total: countRows[0]?.value ?? 0,
    marketplaces,
    statusCounts,
    normalizedClaimStatus,
  }
}
