import { and, eq, inArray, sql, type SQL } from 'drizzle-orm'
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
  COMPLETED_INQUIRY_RAW_STATUSES,
  hasUnconfirmedPlaceholder,
  INQUIRY_REPLY_STATE_LABELS,
  INQUIRY_REPLY_STATES,
  isCompletedInquiryFilter,
  isUndefinedInquiryReplyTableError,
  normalizeInquiryReplyStatusFilter,
  stateToSummaryBucket,
  type InquiryAuthorType,
  type InquiryReplyState,
  type InquiryReplyStatusFilterValue,
} from './inquiry-reply'
import type { CsTicket, CsTicketStats, CsWorkstream } from './queries'
import { extractInquiryChannelMeta } from './kakaobiz'
import { resolveInquirySourceUrl } from './inquiry-source-url'
import {
  extractInquiryAttachments,
  extractInquiryImages,
} from './inquiry-attachments'
import { buildInquiryHasMediaSql } from './inquiry-bot-service'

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
  hasMedia?: boolean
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

const COMPLETED_RAW_STATUS_SQL_LIST = COMPLETED_INQUIRY_RAW_STATUSES
  .map((status) => `'${status.replace(/'/g, "''")}'`)
  .join(', ')

function buildRawDataCompletedSql(): SQL<boolean> {
  const completedStatusList = sql.raw(COMPLETED_RAW_STATUS_SQL_LIST)

  return sql<boolean>`(
    NULLIF(BTRIM(COALESCE(${inquiries.rawData}->>'answer', '')), '') IS NOT NULL
    OR NULLIF(BTRIM(COALESCE(${inquiries.rawData}->>'reply', '')), '') IS NOT NULL
    OR LOWER(BTRIM(COALESCE(
      NULLIF(${inquiries.rawData}->>'isAnswered', ''),
      NULLIF(${inquiries.rawData}->>'is_answered', ''),
      NULLIF(${inquiries.rawData}->>'answered', ''),
      NULLIF(${inquiries.rawData}->>'closed', ''),
      NULLIF(${inquiries.rawData}->>'completed', ''),
      ''
    ))) IN ('true', '1', 'yes', 'y')
    OR LOWER(BTRIM(COALESCE(${inquiries.rawData}->>'originalStatus', ''))) IN (${completedStatusList})
    OR LOWER(BTRIM(COALESCE(${inquiries.rawData}->>'original_status', ''))) IN (${completedStatusList})
    OR LOWER(BTRIM(COALESCE(${inquiries.rawData}->>'answerStatus', ''))) IN (${completedStatusList})
    OR LOWER(BTRIM(COALESCE(${inquiries.rawData}->>'answer_status', ''))) IN (${completedStatusList})
    OR LOWER(BTRIM(COALESCE(${inquiries.rawData}->>'replyStatus', ''))) IN (${completedStatusList})
    OR LOWER(BTRIM(COALESCE(${inquiries.rawData}->>'reply_status', ''))) IN (${completedStatusList})
    OR LOWER(BTRIM(COALESCE(${inquiries.rawData}->>'status', ''))) IN (${completedStatusList})
    OR LOWER(BTRIM(COALESCE(${inquiries.rawData}->>'state', ''))) IN (${completedStatusList})
  )`
}

function buildEffectiveStateSql(withReplyJobsTable: boolean): SQL<string> {
  const rawCompletedExpr = buildRawDataCompletedSql()

  if (!withReplyJobsTable) {
    return sql<string>`CASE
      WHEN ${inquiries.answeredAt} IS NOT NULL THEN 'completed'
      WHEN ${rawCompletedExpr} THEN 'completed'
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
    WHEN ${rawCompletedExpr} THEN 'completed'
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
  if (filters.hasMedia) {
    listConditions.push(buildInquiryHasMediaSql())
  }
  const listWhere = and(...listConditions)!

  type InquiryWorkbenchRowDb = {
    id: string
    orderId: string | null
    marketplaceId: string
    marketplaceInquiryId: string
    marketplaceOrderId: string | null
    inquiryType: string
    question: string
    answeredAt: Date | string | null
    answerText: string | null
    requestedAt: Date | string
    updatedAt: Date | string
    effectiveState: string
    draftText: string | null
    draftAuthorType: string | null
    needsHumanReview: boolean
    reviewReason: string | null
    orderInternalNo: string | null
    orderMarketplaceOrderId: string | null
    buyerName: string | null
    recipientName: string | null
    rawChannelName: string | null
    rawSubChannel: string | null
    rawKakaoChannel: string | null
    rawChannel: string | null
    rawSourceUrl: string | null
    rawSourceUrlSnake: string | null
    rawExternalUrl: string | null
    rawExternalUrlSnake: string | null
    rawInquiryUrl: string | null
    rawChatUrl: string | null
    rawUrl: string | null
    rawTalkIdx: string | null
    rawBoardIdx: string | null
    rawRoomId: string | null
    rawImages: unknown
    rawImageUrls: unknown
    rawImageUrlsSnake: unknown
    rawAttachments: unknown
    rawMediaUrls: unknown
    rawMediaUrlsSnake: unknown
    rawVideoUrls: unknown
    rawVideoUrlsSnake: unknown
    rawVideos: unknown
    rawPhotoUrls: unknown
    rawPhotos: unknown
    rawLastMediaReceivedAt: string | null
    rawMediaShareRequestedAt: string | null
    productName: string | null
    systemMarketplaceName: string | null
  }

  type CombinedInquiryWorkbenchDb = {
    distinct_marketplaces: string[] | null
    summary_groups: Array<{ marketplaceId: string; state: string; value: number }> | null
    total: number | string | null
    rows: InquiryWorkbenchRowDb[] | null
  }

  const replyJobsJoin = withReplyJobsTable
    ? sql`LEFT JOIN ${inquiryReplyJobs} ON ${inquiryReplyJobs.inquiryId} = ${inquiries.id} AND ${inquiryReplyJobs.workspaceId} = ${inquiries.userId}`
    : sql``

  const draftTextExpr = withReplyJobsTable
    ? sql`${inquiryReplyJobs.draftText}`
    : sql`COALESCE(${inquiries.rawData}->'_csDraft'->>'text', ${inquiries.rawData}->'_botDraft'->>'text')`

  const draftAuthorTypeExpr = withReplyJobsTable
    ? sql`${inquiryReplyJobs.authorType}`
    : sql`CASE WHEN COALESCE(${inquiries.rawData}, '{}'::jsonb) ? '_csDraft' THEN 'manual' WHEN COALESCE(${inquiries.rawData}, '{}'::jsonb) ? '_botDraft' THEN 'bot' ELSE NULL END`

  const needsHumanReviewExpr = withReplyJobsTable
    ? sql`COALESCE(${inquiryReplyJobs.needsHumanReview}, false)`
    : sql`COALESCE((${inquiries.rawData}->'_botDraft'->>'needsHumanReview')::boolean, false)`

  const reviewReasonExpr = withReplyJobsTable
    ? sql`${inquiryReplyJobs.reviewReason}`
    : sql`NULLIF(${inquiries.rawData}->'_botDraft'->>'reviewReason', '')`

  const orderBySql =
    filters.sort === 'latest'
      ? sql`${inquiries.requestedAt} DESC, ${inquiries.id} DESC`
      : sql`(CASE WHEN (${effectiveStateExpr}) = 'completed' THEN 1 ELSE 0 END) ASC, ${inquiries.requestedAt} DESC, ${inquiries.id} DESC`

  const rawCombined = await db.execute<CombinedInquiryWorkbenchDb>(sql`
    WITH paged_inquiries AS (
      SELECT
        ${inquiries.id} AS id,
        ${inquiries.orderId} AS "orderId",
        ${inquiries.marketplaceId} AS "marketplaceId",
        ${inquiries.marketplaceInquiryId} AS "marketplaceInquiryId",
        ${inquiries.marketplaceOrderId} AS "marketplaceOrderId",
        ${inquiries.inquiryType} AS "inquiryType",
        ${inquiries.question} AS question,
        ${inquiries.answeredAt} AS "answeredAt",
        NULLIF(${inquiries.rawData}->>'answer', '') AS "answerText",
        ${inquiries.requestedAt} AS "requestedAt",
        ${inquiries.updatedAt} AS "updatedAt",
        (${effectiveStateExpr}) AS "effectiveState",
        ${draftTextExpr} AS "draftText",
        ${draftAuthorTypeExpr} AS "draftAuthorType",
        ${needsHumanReviewExpr} AS "needsHumanReview",
        ${reviewReasonExpr} AS "reviewReason",
        ${orders.internalNo} AS "orderInternalNo",
        ${orders.marketplaceOrderId} AS "orderMarketplaceOrderId",
        ${orders.buyerName} AS "buyerName",
        ${orders.recipientName} AS "recipientName",
        ${orders.connectionId} AS "orderConnectionId",
        NULLIF(${inquiries.rawData}->>'channelName', '') AS "rawChannelName",
        NULLIF(${inquiries.rawData}->>'subChannel', '') AS "rawSubChannel",
        NULLIF(${inquiries.rawData}->>'kakaoChannel', '') AS "rawKakaoChannel",
        NULLIF(${inquiries.rawData}->>'channel', '') AS "rawChannel",
        NULLIF(${inquiries.rawData}->>'sourceUrl', '') AS "rawSourceUrl",
        NULLIF(${inquiries.rawData}->>'source_url', '') AS "rawSourceUrlSnake",
        NULLIF(${inquiries.rawData}->>'externalUrl', '') AS "rawExternalUrl",
        NULLIF(${inquiries.rawData}->>'external_url', '') AS "rawExternalUrlSnake",
        NULLIF(${inquiries.rawData}->>'inquiryUrl', '') AS "rawInquiryUrl",
        NULLIF(${inquiries.rawData}->>'chatUrl', '') AS "rawChatUrl",
        NULLIF(${inquiries.rawData}->>'url', '') AS "rawUrl",
        NULLIF(${inquiries.rawData}->>'talkIdx', '') AS "rawTalkIdx",
        NULLIF(${inquiries.rawData}->>'board_idx', '') AS "rawBoardIdx",
        NULLIF(${inquiries.rawData}->>'roomId', '') AS "rawRoomId",
        ${inquiries.rawData}->'images' AS "rawImages",
        ${inquiries.rawData}->'imageUrls' AS "rawImageUrls",
        ${inquiries.rawData}->'image_urls' AS "rawImageUrlsSnake",
        ${inquiries.rawData}->'attachments' AS "rawAttachments",
        ${inquiries.rawData}->'mediaUrls' AS "rawMediaUrls",
        ${inquiries.rawData}->'media_urls' AS "rawMediaUrlsSnake",
        ${inquiries.rawData}->'videoUrls' AS "rawVideoUrls",
        ${inquiries.rawData}->'video_urls' AS "rawVideoUrlsSnake",
        ${inquiries.rawData}->'videos' AS "rawVideos",
        ${inquiries.rawData}->'photoUrls' AS "rawPhotoUrls",
        ${inquiries.rawData}->'photos' AS "rawPhotos",
        NULLIF(${inquiries.rawData}->>'lastMediaReceivedAt', '') AS "rawLastMediaReceivedAt",
        NULLIF(${inquiries.rawData}->>'mediaShareRequestedAt', '') AS "rawMediaShareRequestedAt"
      FROM ${inquiries}
      ${replyJobsJoin}
      LEFT JOIN ${orders} ON ${orders.id} = ${inquiries.orderId} AND ${orders.userId} = ${inquiries.userId}
      WHERE ${listWhere}
      ORDER BY ${orderBySql}
      LIMIT ${pageSize}
      OFFSET ${offset}
    ),
    enriched_rows AS (
      SELECT
        pi.id,
        pi."orderId",
        pi."marketplaceId",
        pi."marketplaceInquiryId",
        pi."marketplaceOrderId",
        pi."inquiryType",
        pi.question,
        pi."answeredAt",
        pi."answerText",
        pi."requestedAt",
        pi."updatedAt",
        pi."effectiveState",
        pi."draftText",
        pi."draftAuthorType",
        pi."needsHumanReview",
        pi."reviewReason",
        pi."orderInternalNo",
        pi."orderMarketplaceOrderId",
        pi."buyerName",
        pi."recipientName",
        pi."rawChannelName",
        pi."rawSubChannel",
        pi."rawKakaoChannel",
        pi."rawChannel",
        pi."rawSourceUrl",
        pi."rawSourceUrlSnake",
        pi."rawExternalUrl",
        pi."rawExternalUrlSnake",
        pi."rawInquiryUrl",
        pi."rawChatUrl",
        pi."rawUrl",
        pi."rawTalkIdx",
        pi."rawBoardIdx",
        pi."rawRoomId",
        pi."rawImages",
        pi."rawImageUrls",
        pi."rawImageUrlsSnake",
        pi."rawAttachments",
        pi."rawMediaUrls",
        pi."rawMediaUrlsSnake",
        pi."rawVideoUrls",
        pi."rawVideoUrlsSnake",
        pi."rawVideos",
        pi."rawPhotoUrls",
        pi."rawPhotos",
        pi."rawLastMediaReceivedAt",
        pi."rawMediaShareRequestedAt",
        first_item.product_name AS "productName",
        NULLIF(mc.metadata->>'systemMarketplaceName', '') AS "systemMarketplaceName"
      FROM paged_inquiries pi
      LEFT JOIN ${marketplaceConnections} mc ON mc.id = pi."orderConnectionId"
      LEFT JOIN LATERAL (
        SELECT oi.product_name
        FROM ${orderItems} oi
        WHERE oi.order_id = pi."orderId"
        LIMIT 1
      ) first_item ON true
    )
    SELECT
      COALESCE(
        (
          SELECT json_agg(dm.marketplace_id) FROM (
            SELECT DISTINCT ${inquiries.marketplaceId} AS marketplace_id
            FROM ${inquiries}
            WHERE ${inquiries.userId} = ${workspaceUserId}
          ) dm
        ),
        '[]'::json
      ) AS distinct_marketplaces,
      COALESCE(
        (
          SELECT json_agg(sg) FROM (
            SELECT
              ${inquiries.marketplaceId} AS "marketplaceId",
              (${effectiveStateExpr}) AS state,
              COUNT(${inquiries.id})::int AS value
            FROM ${inquiries}
            ${replyJobsJoin}
            LEFT JOIN ${orders} ON ${orders.id} = ${inquiries.orderId} AND ${orders.userId} = ${inquiries.userId}
            WHERE ${baseWhere}
            GROUP BY ${inquiries.marketplaceId}, (${effectiveStateExpr})
          ) sg
        ),
        '[]'::json
      ) AS summary_groups,
      (
        SELECT COUNT(${inquiries.id})::int
        FROM ${inquiries}
        ${replyJobsJoin}
        LEFT JOIN ${orders} ON ${orders.id} = ${inquiries.orderId} AND ${orders.userId} = ${inquiries.userId}
        WHERE ${listWhere}
      ) AS total,
      COALESCE(
        (SELECT json_agg(er) FROM enriched_rows er),
        '[]'::json
      ) AS rows
  `)

  const combinedRow = (
    Array.isArray(rawCombined)
      ? rawCombined
      : (rawCombined && typeof rawCombined === 'object' && 'rows' in rawCombined && Array.isArray((rawCombined as { rows: unknown }).rows))
        ? (rawCombined as { rows: CombinedInquiryWorkbenchDb[] }).rows
        : []
  )[0]

  const distinctMarketplaceIds = combinedRow?.distinct_marketplaces ?? []
  const groupedRows = combinedRow?.summary_groups ?? []
  const inquiryRows = combinedRow?.rows ?? []

  const allMarketplaceIds = new Set<string>(distinctMarketplaceIds)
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

  const showCompletedHistory = isCompletedInquiryFilter(normalizedReplyStatus)
  const marketplaces = summaryRows
    .filter((row) => {
      if (showCompletedHistory || row.marketplaceId === selectedMarketplace) return true
      const activeCount =
        row.counts.unanswered + row.counts.queued_processing + row.counts.failed_held
      return activeCount > 0
    })
    .map((row) => ({
      value: row.marketplaceId,
      label: row.marketplaceName,
    }))

  const tickets: CsTicket[] = inquiryRows.map((row) => {
    const answeredAt = row.answeredAt
      ? (row.answeredAt instanceof Date ? row.answeredAt : new Date(row.answeredAt))
      : null
    const requestedAt = row.requestedAt instanceof Date ? row.requestedAt : new Date(row.requestedAt)
    const updatedAt = row.updatedAt instanceof Date ? row.updatedAt : new Date(row.updatedAt)
    const effectiveState: InquiryReplyState = isKnownReplyState(row.effectiveState)
      ? row.effectiveState
      : answeredAt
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
    const rawUrlMeta = {
      channelName: row.rawChannelName,
      subChannel: row.rawSubChannel,
      kakaoChannel: row.rawKakaoChannel,
      channel: row.rawChannel,
      sourceUrl: row.rawSourceUrl,
      source_url: row.rawSourceUrlSnake,
      externalUrl: row.rawExternalUrl,
      external_url: row.rawExternalUrlSnake,
      inquiryUrl: row.rawInquiryUrl,
      chatUrl: row.rawChatUrl,
      url: row.rawUrl,
      talkIdx: row.rawTalkIdx,
      board_idx: row.rawBoardIdx,
      roomId: row.rawRoomId,
    }
    const channelMeta = extractInquiryChannelMeta({
      marketplaceId: row.marketplaceId,
      rawData: rawUrlMeta,
      question: row.question,
      marketplaceInquiryId: row.marketplaceInquiryId,
    })
    const resolvedSourceUrl = resolveInquirySourceUrl({
      marketplaceId: row.marketplaceId,
      marketplaceInquiryId: row.marketplaceInquiryId,
      inquiryType: row.inquiryType,
      sourceUrl: channelMeta.sourceUrl,
      rawData: rawUrlMeta,
    })

    const rawMediaContainer = {
      images: row.rawImages,
      imageUrls: row.rawImageUrls,
      image_urls: row.rawImageUrlsSnake,
      attachments: row.rawAttachments,
      mediaUrls: row.rawMediaUrls,
      media_urls: row.rawMediaUrlsSnake,
      videoUrls: row.rawVideoUrls,
      video_urls: row.rawVideoUrlsSnake,
      videos: row.rawVideos,
      photoUrls: row.rawPhotoUrls,
      photos: row.rawPhotos,
    }
    const inquiryAttachments = extractInquiryAttachments(rawMediaContainer, row.question)
    const inquiryImages = extractInquiryImages(rawMediaContainer, row.question)
    const hasMedia = inquiryAttachments.length > 0
    const hasVideo = inquiryAttachments.some((item) => item.type === 'video')

    return {
      id: row.id,
      source: 'inquiry',
      workstream: 'cs',
      title: INQUIRY_TYPE_LABELS[row.inquiryType] ?? row.inquiryType,
      description: row.question,
      answerText: row.answerText,
      answeredAt,
      status: effectiveState,
      statusLabel: INQUIRY_REPLY_STATE_LABELS[effectiveState],
      type: row.inquiryType,
      typeLabel: INQUIRY_TYPE_LABELS[row.inquiryType] ?? row.inquiryType,
      marketplaceId: row.marketplaceId,
      marketplaceName: row.systemMarketplaceName ?? marketplaceDisplayName(row.marketplaceId),
      marketplaceReferenceId: row.marketplaceInquiryId,
      orderId,
      internalNo: row.orderInternalNo,
      marketplaceOrderId,
      buyerName: row.buyerName,
      recipientName: row.recipientName,
      productName: row.productName ?? null,
      requestedAt,
      updatedAt,
      needsLogistics: false,
      needsMarketplaceReply: !isCompleted,
      needsHumanReview,
      reviewReason: row.reviewReason ?? null,
      draftAuthorType,
      channelName: channelMeta.channelName,
      sourceUrl: resolvedSourceUrl,
      images: inquiryImages,
      attachments: inquiryAttachments,
      hasMedia,
      hasVideo,
      lastMediaReceivedAt: row.rawLastMediaReceivedAt ?? null,
      mediaShareRequestedAt: row.rawMediaShareRequestedAt ?? null,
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
    total: Number(combinedRow?.total ?? 0),
    marketplaces,
    normalizedReplyStatus,
  }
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
