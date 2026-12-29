import { and, count, desc, eq, inArray, isNotNull, isNull, ne, sql, type SQL } from 'drizzle-orm'
import { db } from '@/lib/db'
import { claims, inquiries, marketplaceConnections, orderItems, orders, products, shipments } from '@/lib/db/schema'
import { MARKETPLACE_DISPLAY_NAMES } from '@/lib/marketplace/collect-options'
import type { ClaimStatus, ClaimType } from '@/lib/orders/types'

type CountRow<T extends string> = {
  key: T
  value: number
}

export interface CsOverview {
  totalClaims: number
  openClaims: number
  unansweredInquiries: number
  claimsByType: Record<ClaimType, number>
  claimsByStatus: Record<ClaimStatus, number>
  recentUnansweredInquiries: CsInquiryRow[]
}

export interface CsInquiryRow {
  id: string
  marketplaceId: string
  marketplaceInquiryId: string
  marketplaceOrderId: string | null
  orderId: string | null
  inquiryType: string
  question: string
  requestedAt: Date
}

export interface CsInquiryListResult {
  inquiries: CsInquiryRow[]
  total: number
}

export type CsTicketSource = 'claim' | 'inquiry'
export type CsWorkstream = 'cs' | 'logistics' | 'marketplace'
export type CsSortMode = 'open_first' | 'latest'

export interface CsFilters {
  source?: CsTicketSource | 'all'
  workstream?: CsWorkstream | 'all'
  marketplace?: string
  status?: string
  search?: string
  sort?: CsSortMode
  page?: number
  pageSize?: number
}

export interface CsTicket {
  id: string
  source: CsTicketSource
  workstream: CsWorkstream
  title: string
  description: string | null
  answerText: string | null
  answeredAt: Date | null
  status: string
  statusLabel: string
  type: string
  typeLabel: string
  marketplaceId: string
  marketplaceName: string
  marketplaceReferenceId: string
  orderId: string | null
  internalNo: string | null
  marketplaceOrderId: string | null
  buyerName: string | null
  recipientName: string | null
  productName: string | null
  requestedAt: Date
  updatedAt: Date
  needsLogistics: boolean
  needsMarketplaceReply: boolean
}

export interface CsTicketStats {
  total: number
  open: number
  logistics: number
  marketplaceReply: number
  completed: number
}

export interface CsTicketResult {
  tickets: CsTicket[]
  stats: CsTicketStats
  total: number
  marketplaces: Array<{ value: string; label: string }>
}

export interface InquiryDraftRecord {
  text: string
  revision: string
  status: 'draft' | 'approved'
  updatedAt: string
  updatedBy?: string
}

export interface InquiryDraftDetails {
  draft: InquiryDraftRecord | null
  answeredAt: string | null
  evidence: {
    orderId: string | null
    orderStatus: string | null
    collectedAt: string | null
    orderUpdatedAt: string | null
    marketplaceOrderId: string | null
    items: Array<{ name: string; option: string | null; quantity: number; sku: string | null }>
    masterProducts: Array<{ sku: string; name: string; description: string | null; updatedAt: string }>
    delivery: Array<{ carrier: string; tracking: string; shippedAt: string | null; updatedAt: string }>
    history: Array<{ question: string; answeredAt: string; marketplaceId: string }>
  }
}

const CLAIM_TYPES: ClaimType[] = ['cancel', 'return', 'exchange']
const CLAIM_STATUSES: ClaimStatus[] = ['requested', 'processing', 'completed', 'rejected', 'withdrawn']

const CLAIM_TYPE_LABELS: Record<ClaimType, string> = {
  cancel: '취소',
  return: '반품',
  exchange: '교환',
}

const CLAIM_STATUS_LABELS: Record<ClaimStatus, string> = {
  requested: '신규',
  processing: '처리중',
  completed: '완료',
  rejected: '반려',
  withdrawn: '철회',
}

const INQUIRY_TYPE_LABELS: Record<string, string> = {
  product: '상품문의',
  callcenter: '고객문의',
  online: '온라인문의',
}

function emptyRecord<T extends string>(keys: readonly T[]): Record<T, number> {
  return Object.fromEntries(keys.map((key) => [key, 0])) as Record<T, number>
}

function marketplaceName(marketplaceId: string) {
  return MARKETPLACE_DISPLAY_NAMES[marketplaceId] ?? marketplaceId
}

function extractRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[]
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray((result as { rows: unknown }).rows)) {
    return (result as { rows: T[] }).rows
  }
  return []
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value)
}

function toNullableDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null
  return value instanceof Date ? value : new Date(value)
}

function toNumber(value: unknown): number {
  const n = Number(value ?? 0)
  return Number.isFinite(n) ? n : 0
}

export async function getCsOverview(userId: string): Promise<CsOverview> {
  const [
    totalClaimRows,
    openClaimRows,
    unansweredInquiryRows,
    claimTypeRows,
    claimStatusRows,
    recentUnansweredInquiries,
  ] = await Promise.all([
    db.select({ value: count(claims.id) }).from(claims).where(eq(claims.userId, userId)),
    db
      .select({ value: count(claims.id) })
      .from(claims)
      .where(and(eq(claims.userId, userId), eq(claims.claimStatus, 'requested'))),
    db
      .select({ value: count(inquiries.id) })
      .from(inquiries)
      .where(and(eq(inquiries.userId, userId), isNull(inquiries.answeredAt))),
    db
      .select({ key: claims.claimType, value: count(claims.id) })
      .from(claims)
      .where(eq(claims.userId, userId))
      .groupBy(claims.claimType),
    db
      .select({ key: claims.claimStatus, value: count(claims.id) })
      .from(claims)
      .where(eq(claims.userId, userId))
      .groupBy(claims.claimStatus),
    db
      .select({
        id: inquiries.id,
        marketplaceId: inquiries.marketplaceId,
        marketplaceInquiryId: inquiries.marketplaceInquiryId,
        marketplaceOrderId: inquiries.marketplaceOrderId,
        orderId: inquiries.orderId,
        inquiryType: inquiries.inquiryType,
        question: inquiries.question,
        requestedAt: inquiries.requestedAt,
      })
      .from(inquiries)
      .where(and(eq(inquiries.userId, userId), isNull(inquiries.answeredAt)))
      .orderBy(desc(inquiries.requestedAt))
      .limit(20),
  ])

  const claimsByType = emptyRecord(CLAIM_TYPES)
  const claimsByStatus = emptyRecord(CLAIM_STATUSES)

  for (const row of claimTypeRows as CountRow<ClaimType>[]) {
    claimsByType[row.key] = row.value
  }
  for (const row of claimStatusRows as CountRow<ClaimStatus>[]) {
    claimsByStatus[row.key] = row.value
  }

  return {
    totalClaims: totalClaimRows[0]?.value ?? 0,
    openClaims: openClaimRows[0]?.value ?? 0,
    unansweredInquiries: unansweredInquiryRows[0]?.value ?? 0,
    claimsByType,
    claimsByStatus,
    recentUnansweredInquiries,
  }
}

export async function getUnansweredInquiries(
  userId: string,
  page = 1,
  pageSize = 50,
): Promise<CsInquiryListResult> {
  const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1
  const offset = (safePage - 1) * pageSize
  const [totalRows, rows] = await Promise.all([
    db
      .select({ value: count(inquiries.id) })
      .from(inquiries)
      .where(and(eq(inquiries.userId, userId), isNull(inquiries.answeredAt))),
    db
      .select({
        id: inquiries.id,
        marketplaceId: inquiries.marketplaceId,
        marketplaceInquiryId: inquiries.marketplaceInquiryId,
        marketplaceOrderId: inquiries.marketplaceOrderId,
        orderId: inquiries.orderId,
        inquiryType: inquiries.inquiryType,
        question: inquiries.question,
        requestedAt: inquiries.requestedAt,
      })
      .from(inquiries)
      .where(and(eq(inquiries.userId, userId), isNull(inquiries.answeredAt)))
      .orderBy(desc(inquiries.requestedAt))
      .limit(pageSize)
      .offset(offset),
  ])

  return {
    inquiries: rows,
    total: totalRows[0]?.value ?? 0,
  }
}

type UnifiedTicketDbRow = {
  id: string
  source: CsTicketSource
  workstream: CsWorkstream
  description: string | null
  answer_text: string | null
  answered_at: Date | string | null
  status: string
  type: string
  marketplace_id: string
  system_marketplace_name: string | null
  marketplace_reference_id: string
  order_id: string | null
  internal_no: string | null
  marketplace_order_id: string | null
  buyer_name: string | null
  recipient_name: string | null
  product_name: string | null
  requested_at: Date | string
  updated_at: Date | string
  needs_logistics: boolean
  needs_marketplace_reply: boolean
  is_open: boolean
}

type StatsDbRow = {
  total: number | string
  open: number | string
  logistics: number | string
  marketplace_reply: number | string
  completed: number | string
}

type MarketplaceDbRow = {
  marketplace_id: string
  system_marketplace_name: string | null
}

function buildUnifiedTicketsCte(userId: string, sourceFilter?: CsTicketSource | 'all'): SQL {
  const includeClaims = !sourceFilter || sourceFilter === 'all' || sourceFilter === 'claim'
  const includeInquiries = !sourceFilter || sourceFilter === 'all' || sourceFilter === 'inquiry'

  const claimSelect = sql`
    SELECT
      ${claims.id}::text AS id,
      'claim'::text AS source,
      CASE WHEN ${claims.claimType}::text IN ('return', 'exchange') THEN 'logistics' ELSE 'cs' END AS workstream,
      ${claims.reason} AS description,
      NULL::text AS answer_text,
      NULL::timestamptz AS answered_at,
      ${claims.claimStatus}::text AS status,
      ${claims.claimType}::text AS type,
      ${claims.marketplaceId} AS marketplace_id,
      NULLIF(${marketplaceConnections.metadata}->>'systemMarketplaceName', '') AS system_marketplace_name,
      ${claims.marketplaceClaimId} AS marketplace_reference_id,
      ${claims.orderId}::text AS order_id,
      ${orders.internalNo} AS internal_no,
      COALESCE(${orders.marketplaceOrderId}, ${claims.rawData}->>'marketplaceOrderId') AS marketplace_order_id,
      ${orders.buyerName} AS buyer_name,
      ${orders.recipientName} AS recipient_name,
      COALESCE(
        (SELECT ${orderItems.productName} FROM ${orderItems} WHERE ${orderItems.orderId} = ${claims.orderId} LIMIT 1),
        NULLIF(${claims.rawData}->>'productName', ''),
        NULLIF(${claims.rawData}->>'productTitle', ''),
        NULLIF(${claims.rawData}->>'itemTitle', '')
      ) AS product_name,
      ${claims.requestedAt} AS requested_at,
      ${claims.updatedAt} AS updated_at,
      (${claims.claimType}::text IN ('return', 'exchange')) AS needs_logistics,
      (${claims.claimStatus}::text IN ('requested', 'processing')) AS needs_marketplace_reply,
      (${claims.claimStatus}::text NOT IN ('completed', 'rejected', 'withdrawn')) AS is_open
    FROM ${claims}
    LEFT JOIN ${orders} ON ${claims.orderId} = ${orders.id}
    LEFT JOIN ${marketplaceConnections} ON ${marketplaceConnections.id} = ${orders.connectionId}
    WHERE ${claims.userId} = ${userId}
      AND ${claims.claimType}::text <> 'cancel'
  `

  const inquirySelect = sql`
    SELECT
      ${inquiries.id}::text AS id,
      'inquiry'::text AS source,
      'cs'::text AS workstream,
      ${inquiries.question} AS description,
      NULLIF(${inquiries.rawData}->>'answer', '') AS answer_text,
      ${inquiries.answeredAt} AS answered_at,
      CASE WHEN ${inquiries.answeredAt} IS NOT NULL THEN 'completed' ELSE 'requested' END AS status,
      ${inquiries.inquiryType} AS type,
      ${inquiries.marketplaceId} AS marketplace_id,
      NULLIF(${marketplaceConnections.metadata}->>'systemMarketplaceName', '') AS system_marketplace_name,
      ${inquiries.marketplaceInquiryId} AS marketplace_reference_id,
      ${inquiries.orderId}::text AS order_id,
      ${orders.internalNo} AS internal_no,
      COALESCE(${orders.marketplaceOrderId}, ${inquiries.marketplaceOrderId}) AS marketplace_order_id,
      ${orders.buyerName} AS buyer_name,
      ${orders.recipientName} AS recipient_name,
      COALESCE(
        (SELECT ${orderItems.productName} FROM ${orderItems} WHERE ${orderItems.orderId} = ${inquiries.orderId} LIMIT 1),
        NULLIF(${inquiries.rawData}->>'productName', ''),
        NULLIF(${inquiries.rawData}->>'productTitle', ''),
        NULLIF(${inquiries.rawData}->>'itemTitle', '')
      ) AS product_name,
      ${inquiries.requestedAt} AS requested_at,
      ${inquiries.updatedAt} AS updated_at,
      false AS needs_logistics,
      (${inquiries.answeredAt} IS NULL) AS needs_marketplace_reply,
      (${inquiries.answeredAt} IS NULL) AS is_open
    FROM ${inquiries}
    LEFT JOIN ${orders} ON ${inquiries.orderId} = ${orders.id}
    LEFT JOIN ${marketplaceConnections} ON ${marketplaceConnections.id} = ${orders.connectionId}
    WHERE ${inquiries.userId} = ${userId}
  `

  if (includeClaims && includeInquiries) {
    return sql`${claimSelect} UNION ALL ${inquirySelect}`
  }
  if (includeClaims) return claimSelect
  return inquirySelect
}

function buildFilterWhereSql(filters: CsFilters): SQL {
  const conditions: SQL[] = [sql`TRUE`]

  if (filters.workstream && filters.workstream !== 'all') {
    if (filters.workstream === 'logistics') {
      conditions.push(sql`t.needs_logistics = true`)
    } else if (filters.workstream === 'marketplace') {
      conditions.push(sql`t.needs_marketplace_reply = true`)
    } else {
      conditions.push(sql`t.workstream = ${filters.workstream}`)
    }
  }

  if (filters.marketplace) {
    conditions.push(sql`t.marketplace_id = ${filters.marketplace}`)
  }

  if (filters.status) {
    if (filters.status === 'open' || filters.status === 'unprocessed') {
      conditions.push(sql`t.is_open = true`)
    } else {
      conditions.push(sql`t.status = ${filters.status}`)
    }
  }

  const search = filters.search?.trim()
  if (search) {
    const pattern = `%${search}%`
    const lowerSearch = search.toLowerCase()
    const matchingMarketIds = Object.entries(MARKETPLACE_DISPLAY_NAMES)
      .filter(([, label]) => label.toLowerCase().includes(lowerSearch))
      .map(([id]) => id)

    const marketIdCondition =
      matchingMarketIds.length > 0
        ? sql`OR t.marketplace_id IN (${sql.join(matchingMarketIds.map((id) => sql`${id}`), sql`, `)})`
        : sql``

    conditions.push(sql`(
      COALESCE(t.description, '') ILIKE ${pattern}
      OR COALESCE(t.answer_text, '') ILIKE ${pattern}
      OR COALESCE(t.marketplace_id, '') ILIKE ${pattern}
      OR COALESCE(t.system_marketplace_name, '') ILIKE ${pattern}
      OR COALESCE(t.marketplace_reference_id, '') ILIKE ${pattern}
      OR COALESCE(t.marketplace_order_id, '') ILIKE ${pattern}
      OR COALESCE(t.internal_no, '') ILIKE ${pattern}
      OR COALESCE(t.buyer_name, '') ILIKE ${pattern}
      OR COALESCE(t.recipient_name, '') ILIKE ${pattern}
      OR COALESCE(t.product_name, '') ILIKE ${pattern}
      ${marketIdCondition}
    )`)
  }

  return sql.join(conditions, sql` AND `)
}

/**
 * Queries CS tickets (return/exchange claims + inquiries) with full DB-level filtering,
 * aggregation, open-first or latest sorting, and offset/limit pagination (no 300-row cap).
 */
function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null
  return value instanceof Date ? value.toISOString() : String(value)
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value)
}

export async function getInquiryDraftDetails(
  workspaceUserId: string,
  inquiryId: string,
): Promise<InquiryDraftDetails | null> {
  const [row] = await db
    .select({
      id: inquiries.id,
      rawData: inquiries.rawData,
      answeredAt: inquiries.answeredAt,
      orderId: orders.id,
      orderStatus: orders.status,
      marketplaceOrderId: inquiries.marketplaceOrderId,
      collectedAt: orders.collectedAt,
      orderUpdatedAt: orders.updatedAt,
    })
    .from(inquiries)
    .leftJoin(orders, and(eq(inquiries.orderId, orders.id), eq(orders.userId, workspaceUserId)))
    .where(and(eq(inquiries.id, inquiryId), eq(inquiries.userId, workspaceUserId)))
    .limit(1)

  if (!row) return null

  const [items, delivery, history] = row.orderId
    ? await Promise.all([
        db
          .select({
            name: orderItems.productName,
            option: orderItems.optionText,
            quantity: orderItems.quantity,
            sku: orderItems.sku,
          })
          .from(orderItems)
          .where(eq(orderItems.orderId, row.orderId)),
        db
          .select({
            carrier: shipments.carrierName,
            tracking: shipments.trackingNumber,
            shippedAt: shipments.shippedAt,
            updatedAt: shipments.updatedAt,
          })
          .from(shipments)
          .where(and(eq(shipments.orderId, row.orderId), eq(shipments.userId, workspaceUserId)))
          .orderBy(desc(shipments.updatedAt))
          .limit(5),
        db
          .select({
            question: inquiries.question,
            answeredAt: inquiries.answeredAt,
            marketplaceId: inquiries.marketplaceId,
          })
          .from(inquiries)
          .where(
            and(
              eq(inquiries.orderId, row.orderId),
              eq(inquiries.userId, workspaceUserId),
              ne(inquiries.id, inquiryId),
              isNotNull(inquiries.answeredAt),
            ),
          )
          .orderBy(desc(inquiries.answeredAt))
          .limit(5),
      ])
    : [[], [], []]

  const skus = items.map((item) => item.sku).filter((sku): sku is string => Boolean(sku))
  const masterProducts = skus.length > 0
    ? await db
        .select({
          sku: products.internalSku,
          name: products.name,
          description: products.description,
          updatedAt: products.updatedAt,
        })
        .from(products)
        .where(and(eq(products.userId, workspaceUserId), inArray(products.internalSku, skus)))
    : []

  return {
    draft: (row.rawData?._csDraft ?? null) as InquiryDraftRecord | null,
    answeredAt: toIsoOrNull(row.answeredAt),
    evidence: {
      orderId: row.orderId,
      orderStatus: row.orderStatus,
      collectedAt: toIsoOrNull(row.collectedAt),
      orderUpdatedAt: toIsoOrNull(row.orderUpdatedAt),
      marketplaceOrderId: row.marketplaceOrderId,
      items,
      masterProducts: masterProducts.map((product) => ({
        sku: product.sku,
        name: product.name,
        description: product.description,
        updatedAt: toIsoString(product.updatedAt),
      })),
      delivery: delivery.map((entry) => ({
        carrier: entry.carrier,
        tracking: entry.tracking,
        shippedAt: toIsoOrNull(entry.shippedAt),
        updatedAt: toIsoString(entry.updatedAt),
      })),
      history: history.map((entry) => ({
        question: entry.question,
        answeredAt: toIsoOrNull(entry.answeredAt) ?? '',
        marketplaceId: entry.marketplaceId,
      })),
    },
  }
}

export async function getCsTickets(
  userId: string,
  filters: CsFilters = {},
): Promise<CsTicketResult> {
  const page = Math.max(filters.page ?? 1, 1)
  const pageSize = Math.min(Math.max(filters.pageSize ?? 25, 10), 100)
  const offset = (page - 1) * pageSize
  const sortMode: CsSortMode = filters.sort === 'latest' ? 'latest' : 'open_first'

  const baseCte = buildUnifiedTicketsCte(userId, filters.source)
  const whereSql = buildFilterWhereSql(filters)

  const orderBySql =
    sortMode === 'open_first'
      ? sql`ORDER BY (CASE WHEN t.is_open THEN 0 ELSE 1 END) ASC, t.requested_at DESC, t.updated_at DESC, t.id ASC`
      : sql`ORDER BY t.requested_at DESC, t.updated_at DESC, t.id ASC`

  const [statsResult, marketplacesResult, totalResult, pageResult] = await Promise.all([
    db.execute<StatsDbRow>(sql`
      WITH unified AS (${baseCte})
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE is_open)::int AS open,
        COUNT(*) FILTER (WHERE needs_logistics AND is_open)::int AS logistics,
        COUNT(*) FILTER (WHERE needs_marketplace_reply)::int AS marketplace_reply,
        COUNT(*) FILTER (WHERE status = 'completed')::int AS completed
      FROM unified
    `),
    db.execute<MarketplaceDbRow>(sql`
      WITH unified AS (${baseCte})
      SELECT
        marketplace_id,
        MAX(system_marketplace_name) AS system_marketplace_name
      FROM unified
      GROUP BY marketplace_id
    `),
    db.execute<{ total: number | string }>(sql`
      WITH unified AS (${baseCte})
      SELECT COUNT(*)::int AS total
      FROM unified t
      WHERE ${whereSql}
    `),
    db.execute<UnifiedTicketDbRow>(sql`
      WITH unified AS (${baseCte})
      SELECT t.*
      FROM unified t
      WHERE ${whereSql}
      ${orderBySql}
      LIMIT ${pageSize}
      OFFSET ${offset}
    `),
  ])

  const statsRow = extractRows<StatsDbRow>(statsResult)[0]
  const stats: CsTicketStats = {
    total: toNumber(statsRow?.total),
    open: toNumber(statsRow?.open),
    logistics: toNumber(statsRow?.logistics),
    marketplaceReply: toNumber(statsRow?.marketplace_reply),
    completed: toNumber(statsRow?.completed),
  }

  const marketplaceRows = extractRows<MarketplaceDbRow>(marketplacesResult)
  const marketplaces = marketplaceRows
    .map((row) => ({
      value: row.marketplace_id,
      label: row.system_marketplace_name || marketplaceName(row.marketplace_id),
    }))
    .sort((a, b) => a.label.localeCompare(b.label, 'ko-KR'))

  const total = toNumber(extractRows<{ total: number | string }>(totalResult)[0]?.total)
  const ticketRows = extractRows<UnifiedTicketDbRow>(pageResult)

  const tickets: CsTicket[] = ticketRows.map((row) => {
    const resolvedMarketplaceName = row.system_marketplace_name || marketplaceName(row.marketplace_id)
    if (row.source === 'claim') {
      const type = row.type as ClaimType
      const status = row.status as ClaimStatus
      return {
        id: row.id,
        source: 'claim',
        workstream: row.workstream,
        title: `${CLAIM_TYPE_LABELS[type] ?? type} 요청`,
        description: row.description,
        answerText: null,
        answeredAt: null,
        status,
        statusLabel: CLAIM_STATUS_LABELS[status] ?? status,
        type,
        typeLabel: CLAIM_TYPE_LABELS[type] ?? type,
        marketplaceId: row.marketplace_id,
        marketplaceName: resolvedMarketplaceName,
        marketplaceReferenceId: row.marketplace_reference_id,
        orderId: row.order_id,
        internalNo: row.internal_no,
        marketplaceOrderId: row.marketplace_order_id,
        buyerName: row.buyer_name,
        recipientName: row.recipient_name,
        productName: row.product_name,
        requestedAt: toDate(row.requested_at),
        updatedAt: toDate(row.updated_at),
        needsLogistics: Boolean(row.needs_logistics),
        needsMarketplaceReply: Boolean(row.needs_marketplace_reply),
      }
    }

    const answered = row.status === 'completed'
    return {
      id: row.id,
      source: 'inquiry',
      workstream: 'cs',
      title: INQUIRY_TYPE_LABELS[row.type] ?? row.type,
      description: row.description,
      answerText: row.answer_text,
      answeredAt: toNullableDate(row.answered_at),
      status: row.status,
      statusLabel: answered ? '답변완료' : '미답변',
      type: row.type,
      typeLabel: INQUIRY_TYPE_LABELS[row.type] ?? row.type,
      marketplaceId: row.marketplace_id,
      marketplaceName: resolvedMarketplaceName,
      marketplaceReferenceId: row.marketplace_reference_id,
      orderId: row.order_id,
      internalNo: row.internal_no,
      marketplaceOrderId: row.marketplace_order_id,
      buyerName: row.buyer_name,
      recipientName: row.recipient_name,
      productName: row.product_name,
      requestedAt: toDate(row.requested_at),
      updatedAt: toDate(row.updated_at),
      needsLogistics: false,
      needsMarketplaceReply: !answered,
    }
  })

  return {
    tickets,
    stats,
    total,
    marketplaces,
  }
}
