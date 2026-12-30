import { and, count, desc, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  inquiries,
  inquiryReplyJobs,
  marketplaceConnections,
  orderItems,
  orders,
} from '@/lib/db/schema'
import { MARKETPLACE_DISPLAY_NAMES } from '@/lib/marketplace/collect-options'
import {
  hasUnconfirmedPlaceholder,
  INQUIRY_REPLY_STATE_LABELS,
  INQUIRY_REPLY_STATES,
  isUndefinedInquiryReplyTableError,
  normalizeInquiryReplyStatusFilter,
  stateToSummaryBucket,
  type InquiryAuthorType,
  type InquiryReplyState,
  type InquiryReplyStatusFilterValue,
} from './inquiry-reply'
import type { CsTicket, CsTicketStats, CsWorkstream } from './queries'
import { extractInquiryChannelMeta } from './kakaobiz'

export interface InquirySummaryCounts {
  unanswered: number
  queued_processing: number
  completed: number
  failed_held: number
  pending: number
  drafted: number
  approved: number
  processing: number
  failed: number
  held: number
  total: number
}

export interface InquiryMarketplaceSummaryRow {
  marketplaceId: string
  marketplaceName: string
  counts: InquirySummaryCounts
}

export interface InquiryMarketplaceSummary {
  rows: InquiryMarketplaceSummaryRow[]
  totals: InquirySummaryCounts
}

export interface InquiryWorkbenchFilters {
  workstream?: CsWorkstream | 'all'
  marketplace?: string
  replyStatus?: string
  legacyStatus?: string
  search?: string
  sort?: 'latest' | 'open_first'
  page?: number
  pageSize?: number
}

export interface InquiryWorkbenchResult {
  tickets: CsTicket[]
  stats: CsTicketStats
  summary: InquiryMarketplaceSummary
  total: number
  marketplaces: Array<{ value: string; label: string }>
  normalizedReplyStatus: InquiryReplyStatusFilterValue
}

const INQUIRY_TYPE_LABELS: Record<string, string> = {
  product: '상품문의',
  callcenter: '고객문의',
  online: '온라인문의',
}

function emptySummaryCounts(): InquirySummaryCounts {
  return {
    unanswered: 0,
    queued_processing: 0,
    completed: 0,
    failed_held: 0,
    pending: 0,
    drafted: 0,
    approved: 0,
    processing: 0,
    failed: 0,
    held: 0,
    total: 0,
  }
}

function addStateCount(target: InquirySummaryCounts, state: InquiryReplyState, value: number) {
  if (value <= 0) return
  target[state] += value
  const bucket = stateToSummaryBucket(state)
  if (bucket === 'unanswered') {
    target.unanswered += value
  } else if (bucket === 'queued_processing') {
    target.queued_processing += value
  } else if (bucket === 'failed_held') {
    target.failed_held += value
  }
  target.total += value
}

function marketplaceDisplayName(marketplaceId: string): string {
  return MARKETPLACE_DISPLAY_NAMES[marketplaceId] ?? marketplaceId
}

function isKnownReplyState(value: string): value is InquiryReplyState {
  return (INQUIRY_REPLY_STATES as readonly string[]).includes(value)
}

function buildEffectiveStateSql(withReplyJobsTable: boolean): SQL<string> {
  if (!withReplyJobsTable) {
    return sql<string>`CASE
      WHEN ${inquiries.answeredAt} IS NOT NULL THEN 'completed'
      WHEN COALESCE(${inquiries.rawData}, '{}'::jsonb)->'_csDraft'->>'status' = 'approved' THEN 'approved'
      WHEN COALESCE(${inquiries.rawData}, '{}'::jsonb) ? '_csDraft'
           AND COALESCE(${inquiries.rawData}->'_csDraft'->>'text', '') <> '' THEN 'drafted'
      ELSE 'pending'
    END`
  }

  return sql<string>`CASE
    WHEN ${inquiryReplyJobs.state} = 'completed' THEN 'completed'
    WHEN ${inquiryReplyJobs.state} = 'processing' THEN 'processing'
    WHEN ${inquiries.answeredAt} IS NOT NULL THEN 'completed'
    WHEN ${inquiryReplyJobs.state} IS NOT NULL THEN ${inquiryReplyJobs.state}
    WHEN COALESCE(${inquiries.rawData}, '{}'::jsonb)->'_csDraft'->>'status' = 'approved' THEN 'approved'
    WHEN COALESCE(${inquiries.rawData}, '{}'::jsonb) ? '_csDraft'
         AND COALESCE(${inquiries.rawData}->'_csDraft'->>'text', '') <> '' THEN 'drafted'
    ELSE 'pending'
  END`
}

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

function matchingMarketplaceIdsByDisplayName(searchLower: string): string[] {
  const matched: string[] = []
  for (const [id, name] of Object.entries(MARKETPLACE_DISPLAY_NAMES)) {
    if (name.toLowerCase().includes(searchLower) || id.toLowerCase().includes(searchLower)) {
      matched.push(id)
    }
  }
  return matched
}

async function runInquiryWorkbenchQuery(
  workspaceUserId: string,
  filters: InquiryWorkbenchFilters,
  withReplyJobsTable: boolean,
): Promise<InquiryWorkbenchResult> {
  const page = Math.max(filters.page ?? 1, 1)
  const pageSize = Math.min(Math.max(filters.pageSize ?? 25, 1), 100)
  const offset = (page - 1) * pageSize

  const { filterValue: normalizedReplyStatus, states: filterStates } =
    normalizeInquiryReplyStatusFilter(filters.replyStatus, filters.legacyStatus)

  const effectiveStateExpr = buildEffectiveStateSql(withReplyJobsTable)

  const baseConditions: SQL[] = [eq(inquiries.userId, workspaceUserId)]

  if (filters.workstream === 'logistics') {
    // Inquiries never require physical logistics return inspection.
    baseConditions.push(sql`false`)
  } else if (filters.workstream === 'marketplace') {
    baseConditions.push(sql`(${effectiveStateExpr}) <> 'completed'`)
  }

  const trimmedSearch = filters.search?.trim() ?? ''
  if (trimmedSearch) {
    const pattern = `%${escapeLikePattern(trimmedSearch)}%`
    const matchedMalls = matchingMarketplaceIdsByDisplayName(trimmedSearch.toLowerCase())
    const mallMatchClause =
      matchedMalls.length > 0
        ? inArray(inquiries.marketplaceId, matchedMalls)
        : sql`false`

    baseConditions.push(sql`(
      ${inquiries.question} ILIKE ${pattern} ESCAPE '\\'
      OR ${inquiries.marketplaceId} ILIKE ${pattern} ESCAPE '\\'
      OR ${inquiries.marketplaceInquiryId} ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(${inquiries.marketplaceOrderId}, '') ILIKE ${pattern} ESCAPE '\\'
      OR ${inquiries.inquiryType} ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(${orders.marketplaceOrderId}, '') ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(${orders.internalNo}, '') ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(${orders.buyerName}, '') ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(${orders.recipientName}, '') ILIKE ${pattern} ESCAPE '\\'
      OR EXISTS (
        SELECT 1 FROM ${orderItems}
        WHERE ${orderItems.orderId} = ${inquiries.orderId}
          AND ${orderItems.productName} ILIKE ${pattern} ESCAPE '\\'
      )
      OR COALESCE(${inquiries.rawData}->>'channelName', '') ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(${inquiries.rawData}->>'subChannel', '') ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(${inquiries.rawData}->>'kakaoChannel', '') ILIKE ${pattern} ESCAPE '\\'
      OR ${mallMatchClause}
    )`)
  }

  const baseWhere = and(...baseConditions)!

  const listConditions: SQL[] = [...baseConditions]
  const selectedMarketplace = filters.marketplace?.trim() || ''
  if (selectedMarketplace) {
    listConditions.push(eq(inquiries.marketplaceId, selectedMarketplace))
  }
  if (filterStates && filterStates.length > 0) {
    const stateLiterals = sql.join(
      filterStates.map((s) => sql`${s}`),
      sql`, `,
    )
    listConditions.push(sql`(${effectiveStateExpr}) IN (${stateLiterals})`)
  }
  const listWhere = and(...listConditions)!

  return db.transaction(async (tx) => {
    const distinctMarketplaceRows = await tx
      .selectDistinct({ marketplaceId: inquiries.marketplaceId })
      .from(inquiries)
      .where(eq(inquiries.userId, workspaceUserId))

    const summaryGroupQuery = withReplyJobsTable
      ? tx
          .select({
            marketplaceId: inquiries.marketplaceId,
            state: effectiveStateExpr,
            value: count(inquiries.id),
          })
          .from(inquiries)
          .leftJoin(
            inquiryReplyJobs,
            and(
              eq(inquiryReplyJobs.inquiryId, inquiries.id),
              eq(inquiryReplyJobs.workspaceId, inquiries.userId),
            ),
          )
          .leftJoin(
            orders,
            and(eq(orders.id, inquiries.orderId), eq(orders.userId, inquiries.userId)),
          )
          .where(baseWhere)
          .groupBy(inquiries.marketplaceId, effectiveStateExpr)
      : tx
          .select({
            marketplaceId: inquiries.marketplaceId,
            state: effectiveStateExpr,
            value: count(inquiries.id),
          })
          .from(inquiries)
          .leftJoin(
            orders,
            and(eq(orders.id, inquiries.orderId), eq(orders.userId, inquiries.userId)),
          )
          .where(baseWhere)
          .groupBy(inquiries.marketplaceId, effectiveStateExpr)

    const totalQuery = withReplyJobsTable
      ? tx
          .select({ value: count(inquiries.id) })
          .from(inquiries)
          .leftJoin(
            inquiryReplyJobs,
            and(
              eq(inquiryReplyJobs.inquiryId, inquiries.id),
              eq(inquiryReplyJobs.workspaceId, inquiries.userId),
            ),
          )
          .leftJoin(
            orders,
            and(eq(orders.id, inquiries.orderId), eq(orders.userId, inquiries.userId)),
          )
          .where(listWhere)
      : tx
          .select({ value: count(inquiries.id) })
          .from(inquiries)
          .leftJoin(
            orders,
            and(eq(orders.id, inquiries.orderId), eq(orders.userId, inquiries.userId)),
          )
          .where(listWhere)

    const rowSelectFields = {
      id: inquiries.id,
      orderId: inquiries.orderId,
      marketplaceId: inquiries.marketplaceId,
      marketplaceInquiryId: inquiries.marketplaceInquiryId,
      marketplaceOrderId: inquiries.marketplaceOrderId,
      inquiryType: inquiries.inquiryType,
      question: inquiries.question,
      answeredAt: inquiries.answeredAt,
      answerText: sql<string | null>`NULLIF(${inquiries.rawData}->>'answer', '')`,
      requestedAt: inquiries.requestedAt,
      updatedAt: inquiries.updatedAt,
      effectiveState: effectiveStateExpr,
      draftText: withReplyJobsTable
        ? sql<string | null>`${inquiryReplyJobs.draftText}`
        : sql<string | null>`COALESCE(${inquiries.rawData}->'_csDraft'->>'text', ${inquiries.rawData}->'_botDraft'->>'text')`,
      draftAuthorType: withReplyJobsTable
        ? sql<string | null>`${inquiryReplyJobs.authorType}`
        : sql<string | null>`CASE WHEN COALESCE(${inquiries.rawData}, '{}'::jsonb) ? '_csDraft' THEN 'manual' WHEN COALESCE(${inquiries.rawData}, '{}'::jsonb) ? '_botDraft' THEN 'bot' ELSE NULL END`,
      needsHumanReview: withReplyJobsTable
        ? sql<boolean>`COALESCE(${inquiryReplyJobs.needsHumanReview}, false)`
        : sql<boolean>`COALESCE((${inquiries.rawData}->'_botDraft'->>'needsHumanReview')::boolean, false)`,
      reviewReason: withReplyJobsTable
        ? sql<string | null>`${inquiryReplyJobs.reviewReason}`
        : sql<string | null>`NULLIF(${inquiries.rawData}->'_botDraft'->>'reviewReason', '')`,
      orderInternalNo: orders.internalNo,
      orderMarketplaceOrderId: orders.marketplaceOrderId,
      buyerName: orders.buyerName,
      recipientName: orders.recipientName,
      rawChannelName: sql<string | null>`NULLIF(${inquiries.rawData}->>'channelName', '')`,
      rawSubChannel: sql<string | null>`NULLIF(${inquiries.rawData}->>'subChannel', '')`,
      rawKakaoChannel: sql<string | null>`NULLIF(${inquiries.rawData}->>'kakaoChannel', '')`,
      rawChannel: sql<string | null>`NULLIF(${inquiries.rawData}->>'channel', '')`,
      rawSourceUrl: sql<string | null>`NULLIF(${inquiries.rawData}->>'sourceUrl', '')`,
      rawChatUrl: sql<string | null>`NULLIF(${inquiries.rawData}->>'chatUrl', '')`,
      rawUrl: sql<string | null>`NULLIF(${inquiries.rawData}->>'url', '')`,
    }

    const listRowsQuery = withReplyJobsTable
      ? tx
          .select(rowSelectFields)
          .from(inquiries)
          .leftJoin(
            inquiryReplyJobs,
            and(
              eq(inquiryReplyJobs.inquiryId, inquiries.id),
              eq(inquiryReplyJobs.workspaceId, inquiries.userId),
            ),
          )
          .leftJoin(
            orders,
            and(eq(orders.id, inquiries.orderId), eq(orders.userId, inquiries.userId)),
          )
          .where(listWhere)
          .orderBy(...(filters.sort === 'latest' ? [] : [sql`CASE WHEN ${effectiveStateExpr} = 'completed' THEN 1 ELSE 0 END`]), desc(inquiries.requestedAt), desc(inquiries.id))
          .limit(pageSize)
          .offset(offset)
      : tx
          .select(rowSelectFields)
          .from(inquiries)
          .leftJoin(
            orders,
            and(eq(orders.id, inquiries.orderId), eq(orders.userId, inquiries.userId)),
          )
          .where(listWhere)
          .orderBy(...(filters.sort === 'latest' ? [] : [sql`CASE WHEN ${effectiveStateExpr} = 'completed' THEN 1 ELSE 0 END`]), desc(inquiries.requestedAt), desc(inquiries.id))
          .limit(pageSize)
          .offset(offset)

    const [groupedRows, totalRows, inquiryRows] = await Promise.all([
      summaryGroupQuery,
      totalQuery,
      listRowsQuery,
    ])

    const allMarketplaceIds = new Set<string>(
      distinctMarketplaceRows.map((row) => row.marketplaceId),
    )
    if (selectedMarketplace) {
      allMarketplaceIds.add(selectedMarketplace)
    }
    for (const row of groupedRows) {
      allMarketplaceIds.add(row.marketplaceId)
    }

    const countsByMarketplace = new Map<string, InquirySummaryCounts>()
    for (const mktId of allMarketplaceIds) {
      countsByMarketplace.set(mktId, emptySummaryCounts())
    }

    const totals = emptySummaryCounts()
    for (const row of groupedRows) {
      const state = isKnownReplyState(row.state) ? row.state : 'pending'
      const numericCount = Number(row.value ?? 0)
      const rowCounts = countsByMarketplace.get(row.marketplaceId) ?? emptySummaryCounts()
      countsByMarketplace.set(row.marketplaceId, rowCounts)
      addStateCount(rowCounts, state, numericCount)
      addStateCount(totals, state, numericCount)
    }

    const summaryRows: InquiryMarketplaceSummaryRow[] = Array.from(
      countsByMarketplace.entries(),
      ([marketplaceId, counts]) => ({
        marketplaceId,
        marketplaceName: marketplaceDisplayName(marketplaceId),
        counts,
      }),
    ).sort((a, b) => a.marketplaceName.localeCompare(b.marketplaceName, 'ko-KR'))

    const marketplaces = summaryRows.map((row) => ({
      value: row.marketplaceId,
      label: row.marketplaceName,
    }))

    const orderIds = Array.from(
      new Set(inquiryRows.map((row) => row.orderId).filter((id): id is string => Boolean(id))),
    )
    const productNameByOrderId = new Map<string, string>()
    const marketplaceNameByOrderId = new Map<string, string>()

    if (orderIds.length > 0) {
      const [itemRows, orderNameRows] = await Promise.all([
        tx
          .select({
            orderId: orderItems.orderId,
            productName: orderItems.productName,
          })
          .from(orderItems)
          .where(inArray(orderItems.orderId, orderIds)),
        tx
          .select({
            orderId: orders.id,
            systemMarketplaceName: sql<string | null>`NULLIF(${marketplaceConnections.metadata}->>'systemMarketplaceName', '')`,
          })
          .from(orders)
          .leftJoin(
            marketplaceConnections,
            eq(marketplaceConnections.id, orders.connectionId),
          )
          .where(inArray(orders.id, orderIds)),
      ])

      for (const itemRow of itemRows) {
        if (!productNameByOrderId.has(itemRow.orderId)) {
          productNameByOrderId.set(itemRow.orderId, itemRow.productName)
        }
      }
      for (const nameRow of orderNameRows) {
        if (nameRow.systemMarketplaceName) {
          marketplaceNameByOrderId.set(nameRow.orderId, nameRow.systemMarketplaceName)
        }
      }
    }

    const tickets: CsTicket[] = inquiryRows.map((row) => {
      const effectiveState: InquiryReplyState = isKnownReplyState(row.effectiveState)
        ? row.effectiveState
        : row.answeredAt
          ? 'completed'
          : 'pending'
      const orderId = row.orderId
      const marketplaceOrderId = row.orderMarketplaceOrderId ?? row.marketplaceOrderId
      const isCompleted = effectiveState === 'completed'
      const draftAuthorType: InquiryAuthorType | null =
        row.draftAuthorType === 'bot'
          || row.draftAuthorType === 'manual'
          || row.draftAuthorType === 'external'
          ? row.draftAuthorType
          : null
      const needsHumanReview =
        !isCompleted
        && effectiveState !== 'processing'
        && (Boolean(row.needsHumanReview) || hasUnconfirmedPlaceholder(row.draftText ?? ''))
      const channelMeta = extractInquiryChannelMeta({
        marketplaceId: row.marketplaceId,
        rawData: {
          channelName: row.rawChannelName,
          subChannel: row.rawSubChannel,
          kakaoChannel: row.rawKakaoChannel,
          channel: row.rawChannel,
          sourceUrl: row.rawSourceUrl,
          chatUrl: row.rawChatUrl,
          url: row.rawUrl,
        },
        question: row.question,
        marketplaceInquiryId: row.marketplaceInquiryId,
      })

      return {
        id: row.id,
        source: 'inquiry',
        workstream: 'cs',
        title: INQUIRY_TYPE_LABELS[row.inquiryType] ?? row.inquiryType,
        description: row.question,
        answerText: row.answerText,
        answeredAt: row.answeredAt,
        status: effectiveState,
        statusLabel: INQUIRY_REPLY_STATE_LABELS[effectiveState],
        type: row.inquiryType,
        typeLabel: INQUIRY_TYPE_LABELS[row.inquiryType] ?? row.inquiryType,
        marketplaceId: row.marketplaceId,
        marketplaceName:
          (orderId ? marketplaceNameByOrderId.get(orderId) : null)
          ?? marketplaceDisplayName(row.marketplaceId),
        marketplaceReferenceId: row.marketplaceInquiryId,
        orderId,
        internalNo: row.orderInternalNo,
        marketplaceOrderId,
        buyerName: row.buyerName,
        recipientName: row.recipientName,
        productName: orderId ? productNameByOrderId.get(orderId) ?? null : null,
        requestedAt: row.requestedAt,
        updatedAt: row.updatedAt,
        needsLogistics: false,
        needsMarketplaceReply: !isCompleted,
        needsHumanReview,
        reviewReason: row.reviewReason ?? null,
        draftAuthorType,
        channelName: channelMeta.channelName,
        sourceUrl: channelMeta.sourceUrl,
      }
    })

    // Pure inquiry-only stats (zero claim mixing).
    const openCount =
      totals.unanswered + totals.queued_processing + totals.failed_held
    const stats: CsTicketStats = {
      total: totals.total,
      open: openCount,
      logistics: 0,
      marketplaceReply: openCount,
      completed: totals.completed,
    }

    return {
      tickets,
      stats,
      summary: {
        rows: summaryRows,
        totals,
      },
      total: Number(totalRows[0]?.value ?? 0),
      marketplaces,
      normalizedReplyStatus,
    }
  })
}

export async function getInquiryWorkbenchData(
  workspaceUserId: string,
  filters: InquiryWorkbenchFilters = {},
): Promise<InquiryWorkbenchResult> {
  try {
    return await runInquiryWorkbenchQuery(workspaceUserId, filters, true)
  } catch (error) {
    if (isUndefinedInquiryReplyTableError(error)) {
      return runInquiryWorkbenchQuery(workspaceUserId, filters, false)
    }
    throw error
  }
}
