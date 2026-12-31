import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm'
import { db } from '@/lib/db'
import { inquiries, inquiryReplyEvents, inquiryReplyJobs, orders } from '@/lib/db/schema'
import { MARKETPLACE_DISPLAY_NAMES } from '@/lib/marketplace/collect-options'
import { isMarketplaceAllowedForBot } from '@/lib/bot-ingest/auth'
import { normalizeBotMarketplaceId } from '@/lib/bot-ingest/marketplaces'
import {
  extractInquiryChannelMeta,
  INQUIRY_SOURCE_URL_KEYS,
  isSafeInquirySourceUrl,
} from './kakaobiz'
import { resolveInquirySourceUrl } from './inquiry-source-url'
import {
  extractUnconfirmedPlaceholderReason,
  hasUnconfirmedPlaceholder,
  type InquiryReplyState,
} from './inquiry-reply'
import { loadLatestInquiryEvidenceBatch, type LatestInquiryEvidence } from './inquiry-evidence'
import {
  extractInquiryAttachments,
  type InquiryMediaAttachment,
} from './inquiry-attachments'
import { buildInquiryDetailUrl } from './orca-inquiry-media-webhook'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isValidUuid(value: string): boolean {
  return UUID_PATTERN.test(value.trim())
}

function marketplaceDisplayName(marketplaceId: string): string {
  return MARKETPLACE_DISPLAY_NAMES[marketplaceId] ?? marketplaceId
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

function normalizeMarketplaceFilter(raw?: string | null): string {
  const trimmed = raw?.trim() ?? ''
  if (!trimmed) return ''
  return normalizeBotMarketplaceId(trimmed) ?? trimmed.toLowerCase()
}

function sanitizeMarketplaceMeta(
  rawData: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return {}
  const sanitized: Record<string, unknown> = {}
  const urlKeys = new Set<string>(INQUIRY_SOURCE_URL_KEYS)
  for (const [key, value] of Object.entries(rawData)) {
    if (key === '_csDraft' || key === '_botDraft' || key === 'botDraft') continue
    if (urlKeys.has(key) && typeof value === 'string' && !isSafeInquirySourceUrl(value)) {
      continue
    }
    sanitized[key] = value
  }
  return sanitized
}

function hasLegacyManualDraft(rawData: Record<string, unknown> | null | undefined): boolean {
  const candidate = rawData?._csDraft
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false
  const text = (candidate as { text?: unknown }).text
  return typeof text === 'string' && text.trim().length > 0
}

function hasLegacyBotDraft(rawData: Record<string, unknown> | null | undefined): boolean {
  const candidate = rawData?._botDraft ?? rawData?.botDraft
  if (!candidate) return false
  if (typeof candidate === 'string') return candidate.trim().length > 0
  if (typeof candidate === 'object' && !Array.isArray(candidate)) {
    const text = (candidate as { text?: unknown }).text
    return typeof text === 'string' && text.trim().length > 0
  }
  return false
}

export interface BotDraftTargetItem {
  inquiry: {
    id: string
    marketplaceId: string
    marketplaceName: string
    marketplaceInquiryId: string
    marketplaceOrderId: string | null
    inquiryType: string
    question: string
    requestedAt: string
    channelName: string | null
    sourceUrl: string | null
    attachments: InquiryMediaAttachment[]
    hasMedia: boolean
    hasVideo: boolean
    lastMediaReceivedAt: string | null
  }
  reply: {
    state: InquiryReplyState
    draftText: string
    draftVersion: number
    authorType: string
    botDraftBy: string | null
    needsHumanReview: boolean
    reviewReason: string | null
    draftUpdatedAt: string | null
  }
  evidence: LatestInquiryEvidence
}

export type BotServiceResult<T> =
  | { ok: true; status: 200; data: T }
  | { ok: false; status: 400 | 403 | 404 | 409; error: string; code: string; details?: Record<string, unknown> }

export async function listBotDraftTargets(params: {
  workspaceUserId: string
  marketplace?: string | null
  allowedMarketplaces?: string[] | null
  inquiryId?: string | null
  limit?: number
  includeExistingBotDraft?: boolean
  hasMedia?: boolean
}): Promise<BotServiceResult<{ ok: true; count: number; items: BotDraftTargetItem[] }>> {
  const normalizedMarketplace = normalizeMarketplaceFilter(params.marketplace)
  if (
    normalizedMarketplace
    && !isMarketplaceAllowedForBot(params.allowedMarketplaces ?? null, normalizedMarketplace)
  ) {
    return {
      ok: false,
      status: 403,
      code: 'MARKETPLACE_FORBIDDEN',
      error: `해당 봇 토큰은 '${normalizedMarketplace}' 쇼핑몰에 접근할 수 없습니다.`,
    }
  }

  if (params.inquiryId && !isValidUuid(params.inquiryId)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_INQUIRY_ID',
      error: '유효하지 않은 inquiryId 형식입니다.',
    }
  }

  const limit = Math.min(Math.max(Math.floor(params.limit ?? 20), 1), 100)
  const includeExistingBotDraft = Boolean(params.includeExistingBotDraft)

  const conditions: SQL[] = [
    eq(inquiries.userId, params.workspaceUserId),
    isNull(inquiries.answeredAt),
  ]

  if (normalizedMarketplace) {
    conditions.push(eq(inquiries.marketplaceId, normalizedMarketplace))
  } else if (params.allowedMarketplaces && params.allowedMarketplaces.length > 0) {
    conditions.push(inArray(inquiries.marketplaceId, params.allowedMarketplaces))
  }

  if (params.inquiryId) {
    conditions.push(eq(inquiries.id, params.inquiryId.trim()))
  }

  if (params.hasMedia) {
    conditions.push(buildInquiryHasMediaSql())
  }

  // Never expose approved, processing, completed, held, failed, or manually edited drafts.
  if (includeExistingBotDraft) {
    conditions.push(sql`(
      ${inquiryReplyJobs.id} IS NULL
      OR ${inquiryReplyJobs.state} = 'pending'
      OR (
        ${inquiryReplyJobs.state} = 'drafted'
        AND (
          ${inquiryReplyJobs.authorType} = 'bot'
          OR length(btrim(COALESCE(${inquiryReplyJobs.draftText}, ''))) = 0
        )
      )
    )`)
    conditions.push(sql`NOT (
      ${inquiryReplyJobs.id} IS NULL
      AND COALESCE(${inquiries.rawData}, '{}'::jsonb) ? '_csDraft'
      AND length(btrim(COALESCE(${inquiries.rawData}->'_csDraft'->>'text', ''))) > 0
    )`)
  } else {
    conditions.push(sql`(
      ${inquiryReplyJobs.id} IS NULL
      OR ${inquiryReplyJobs.state} = 'pending'
      OR (
        ${inquiryReplyJobs.state} = 'drafted'
        AND length(btrim(COALESCE(${inquiryReplyJobs.draftText}, ''))) = 0
      )
    )`)
    conditions.push(sql`NOT (
      ${inquiryReplyJobs.id} IS NULL
      AND (
        (COALESCE(${inquiries.rawData}, '{}'::jsonb) ? '_csDraft'
          AND length(btrim(COALESCE(${inquiries.rawData}->'_csDraft'->>'text', ''))) > 0)
        OR (COALESCE(${inquiries.rawData}, '{}'::jsonb) ? '_botDraft'
          AND length(btrim(COALESCE(${inquiries.rawData}->'_botDraft'->>'text', ''))) > 0)
      )
    )`)
  }

  const rows = await db
    .select({
      inquiryId: inquiries.id,
      marketplaceId: inquiries.marketplaceId,
      marketplaceInquiryId: inquiries.marketplaceInquiryId,
      marketplaceOrderId: inquiries.marketplaceOrderId,
      orderId: inquiries.orderId,
      inquiryType: inquiries.inquiryType,
      question: inquiries.question,
      requestedAt: inquiries.requestedAt,
      rawData: inquiries.rawData,
      jobState: inquiryReplyJobs.state,
      draftText: inquiryReplyJobs.draftText,
      draftVersion: inquiryReplyJobs.draftVersion,
      authorType: inquiryReplyJobs.authorType,
      botDraftBy: inquiryReplyJobs.botDraftBy,
      needsHumanReview: inquiryReplyJobs.needsHumanReview,
      reviewReason: inquiryReplyJobs.reviewReason,
      draftUpdatedAt: inquiryReplyJobs.draftUpdatedAt,
    })
    .from(inquiries)
    .leftJoin(
      inquiryReplyJobs,
      and(
        eq(inquiryReplyJobs.inquiryId, inquiries.id),
        eq(inquiryReplyJobs.workspaceId, inquiries.userId),
      ),
    )
    .where(and(...conditions))
    .orderBy(asc(inquiries.requestedAt), asc(inquiries.id))
    .limit(limit)

  const evidenceMap = await loadLatestInquiryEvidenceBatch(
    params.workspaceUserId,
    rows.map((row) => ({
      inquiryId: row.inquiryId,
      orderId: row.orderId,
      marketplaceOrderId: row.marketplaceOrderId,
      rawData: row.rawData,
    })),
  )

  const items: BotDraftTargetItem[] = rows.map((row) => {
    const draftText = row.draftText ?? ''
    const state = (row.jobState as InquiryReplyState | null) ?? 'pending'
    const needsReview =
      Boolean(row.needsHumanReview) || hasUnconfirmedPlaceholder(draftText)
    const channelMeta = extractInquiryChannelMeta({
      marketplaceId: row.marketplaceId,
      rawData: row.rawData,
      question: row.question,
      marketplaceInquiryId: row.marketplaceInquiryId,
    })
    const attachments = extractInquiryAttachments(row.rawData, row.question)
    const rawRec =
      row.rawData && typeof row.rawData === 'object' && !Array.isArray(row.rawData)
        ? (row.rawData as Record<string, unknown>)
        : null
    const lastMediaReceivedAt =
      typeof rawRec?.lastMediaReceivedAt === 'string' ? rawRec.lastMediaReceivedAt : null
    return {
      inquiry: {
        id: row.inquiryId,
        marketplaceId: row.marketplaceId,
        marketplaceName: marketplaceDisplayName(row.marketplaceId),
        marketplaceInquiryId: row.marketplaceInquiryId,
        marketplaceOrderId: row.marketplaceOrderId,
        inquiryType: row.inquiryType,
        question: row.question,
        requestedAt: row.requestedAt.toISOString(),
        channelName: channelMeta.channelName,
        sourceUrl: resolveInquirySourceUrl({
          marketplaceId: row.marketplaceId,
          marketplaceInquiryId: row.marketplaceInquiryId,
          inquiryType: row.inquiryType,
          sourceUrl: channelMeta.sourceUrl,
          rawData: row.rawData,
        }),
        attachments,
        hasMedia: attachments.length > 0,
        hasVideo: attachments.some((a) => a.type === 'video'),
        lastMediaReceivedAt,
      },
      reply: {
        state,
        draftText,
        draftVersion: row.draftVersion ?? 0,
        authorType: row.authorType ?? 'manual',
        botDraftBy: row.botDraftBy ?? null,
        needsHumanReview: needsReview,
        reviewReason: row.reviewReason ?? null,
        draftUpdatedAt: row.draftUpdatedAt ? row.draftUpdatedAt.toISOString() : null,
      },
      evidence: evidenceMap.get(row.inquiryId) ?? {
        orderId: row.orderId,
        orderStatus: null,
        collectedAt: null,
        orderUpdatedAt: null,
        marketplaceOrderId: row.marketplaceOrderId,
        order: null,
        items: [],
        masterProducts: [],
        delivery: [],
        inventory: [],
      },
    }
  })

  return {
    ok: true,
    status: 200,
    data: {
      ok: true,
      count: items.length,
      items,
    },
  }
}

export async function saveBotInquiryDraft(params: {
  workspaceUserId: string
  inquiryId: string
  draftText: string
  needsHumanReview?: boolean
  reviewReason?: string | null
  botId: string
  expectedDraftVersion?: number
  overwriteBotDraft?: boolean
  allowedMarketplaces?: string[] | null
}): Promise<
  BotServiceResult<{
    ok: true
    idempotent: boolean
    inquiryId: string
    reply: {
      state: InquiryReplyState
      draftText: string
      draftVersion: number
      authorType: 'bot'
      botDraftBy: string
      needsHumanReview: boolean
      reviewReason: string | null
      draftUpdatedAt: string
    }
  }>
> {
  if (!isValidUuid(params.inquiryId)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_INQUIRY_ID',
      error: '유효하지 않은 문의 ID입니다.',
    }
  }

  const trimmedText = params.draftText.trim()
  if (!trimmedText) {
    return {
      ok: false,
      status: 400,
      code: 'EMPTY_DRAFT',
      error: '초안 본문(draftText)을 입력해주세요.',
    }
  }
  if (trimmedText.length > 10000) {
    return {
      ok: false,
      status: 400,
      code: 'DRAFT_TOO_LONG',
      error: '초안 본문은 10,000자 이내여야 합니다.',
    }
  }

  const trimmedReason = typeof params.reviewReason === 'string' ? params.reviewReason.trim() : ''
  if (trimmedReason.length > 1000) {
    return {
      ok: false,
      status: 400,
      code: 'REVIEW_REASON_TOO_LONG',
      error: '확인 필요 사유(reviewReason)는 1,000자 이내여야 합니다.',
    }
  }

  const hasPlaceholder = hasUnconfirmedPlaceholder(trimmedText)
  const effectiveNeedsHumanReview = Boolean(params.needsHumanReview) || hasPlaceholder
  const effectiveReviewReason =
    trimmedReason
    || (hasPlaceholder ? extractUnconfirmedPlaceholderReason(trimmedText) : null)
    || null
  const botId = params.botId.trim().slice(0, 120) || 'reply-bot'

  return db.transaction(async (tx) => {
    const [inquiryRow] = await tx
      .select({
        id: inquiries.id,
        marketplaceId: inquiries.marketplaceId,
        answeredAt: inquiries.answeredAt,
        rawData: inquiries.rawData,
      })
      .from(inquiries)
      .where(and(eq(inquiries.id, params.inquiryId), eq(inquiries.userId, params.workspaceUserId)))
      .for('update')
      .limit(1)

    if (!inquiryRow) {
      return {
        ok: false,
        status: 404,
        code: 'INQUIRY_NOT_FOUND',
        error: '문의를 찾을 수 없습니다.',
      }
    }

    if (!isMarketplaceAllowedForBot(params.allowedMarketplaces ?? null, inquiryRow.marketplaceId)) {
      return {
        ok: false,
        status: 403,
        code: 'MARKETPLACE_FORBIDDEN',
        error: `해당 봇 토큰은 '${inquiryRow.marketplaceId}' 쇼핑몰 문의에 초안을 저장할 수 없습니다.`,
      }
    }

    const [currentJob] = await tx
      .select()
      .from(inquiryReplyJobs)
      .where(
        and(
          eq(inquiryReplyJobs.inquiryId, inquiryRow.id),
          eq(inquiryReplyJobs.workspaceId, params.workspaceUserId),
        ),
      )
      .for('update')
      .limit(1)

    if (
      inquiryRow.answeredAt !== null
      || (currentJob
        && (currentJob.state === 'approved'
          || currentJob.state === 'processing'
          || currentJob.state === 'completed'
          || currentJob.state === 'held'
          || Boolean(currentJob.claimId)))
    ) {
      return {
        ok: false,
        status: 409,
        code: 'LOCKED_STATE',
        error: '이미 승인·처리중·완료·보류 상태인 문의에는 봇 초안을 덮어쓸 수 없습니다.',
        details: {
          currentState: inquiryRow.answeredAt ? 'completed' : currentJob?.state ?? 'completed',
          draftVersion: currentJob?.draftVersion ?? 0,
        },
      }
    }

    if (
      (currentJob && currentJob.authorType === 'manual' && currentJob.draftText.trim().length > 0)
      || (!currentJob && hasLegacyManualDraft(inquiryRow.rawData))
    ) {
      return {
        ok: false,
        status: 409,
        code: 'MANUAL_DRAFT_PROTECTED',
        error: '담당자가 작성 또는 수정 중인 초안은 봇 초안으로 덮어쓸 수 없습니다.',
        details: {
          currentState: currentJob?.state ?? 'drafted',
          draftVersion: currentJob?.draftVersion ?? 0,
        },
      }
    }

    const currentVersion = currentJob?.draftVersion ?? 0
    if (
      params.expectedDraftVersion !== undefined
      && params.expectedDraftVersion !== currentVersion
    ) {
      return {
        ok: false,
        status: 409,
        code: 'VERSION_CONFLICT',
        error: '문의 초안 버전이 변경되었습니다. 최신 상태를 다시 조회한 뒤 저장해 주세요.',
        details: {
          expectedDraftVersion: params.expectedDraftVersion,
          currentDraftVersion: currentVersion,
          currentState: currentJob?.state ?? 'pending',
        },
      }
    }

    // Idempotent check or overwrite guard when an existing bot draft is already stored.
    const existingBotDraftPresent =
      (currentJob && currentJob.authorType === 'bot' && currentJob.draftText.trim().length > 0)
      || (!currentJob && hasLegacyBotDraft(inquiryRow.rawData))

    if (existingBotDraftPresent && currentJob) {
      const sameContent =
        currentJob.draftText === trimmedText
        && Boolean(currentJob.needsHumanReview) === effectiveNeedsHumanReview
        && (currentJob.reviewReason ?? null) === effectiveReviewReason

      if (sameContent) {
        return {
          ok: true,
          status: 200,
          data: {
            ok: true,
            idempotent: true,
            inquiryId: inquiryRow.id,
            reply: {
              state: 'drafted',
              draftText: currentJob.draftText,
              draftVersion: currentJob.draftVersion,
              authorType: 'bot',
              botDraftBy: currentJob.botDraftBy ?? botId,
              needsHumanReview: Boolean(currentJob.needsHumanReview),
              reviewReason: currentJob.reviewReason ?? null,
              draftUpdatedAt: (currentJob.draftUpdatedAt ?? currentJob.updatedAt).toISOString(),
            },
          },
        }
      }

      if (!params.overwriteBotDraft) {
        return {
          ok: false,
          status: 409,
          code: 'BOT_DRAFT_ALREADY_EXISTS',
          error: '이미 봇 초안이 등록되어 있습니다. 갱신하려면 overwriteBotDraft=true를 지정해 주세요.',
          details: {
            currentState: currentJob.state,
            draftVersion: currentJob.draftVersion,
          },
        }
      }
    }

    const now = new Date()
    const fromState: InquiryReplyState = (currentJob?.state as InquiryReplyState | undefined) ?? 'pending'
    const nextVersion = currentVersion + 1

    let savedJob: typeof inquiryReplyJobs.$inferSelect | undefined
    if (!currentJob) {
      const inserted = await tx
        .insert(inquiryReplyJobs)
        .values({
          inquiryId: inquiryRow.id,
          workspaceId: params.workspaceUserId,
          marketplaceId: inquiryRow.marketplaceId,
          state: 'drafted',
          draftText: trimmedText,
          draftVersion: nextVersion,
          authorType: 'bot',
          authorId: null,
          botDraftBy: botId,
          needsHumanReview: effectiveNeedsHumanReview,
          reviewReason: effectiveReviewReason,
          draftUpdatedAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: [inquiryReplyJobs.inquiryId] })
        .returning()
      savedJob = inserted[0]
    } else {
      const updated = await tx
        .update(inquiryReplyJobs)
        .set({
          state: 'drafted',
          draftText: trimmedText,
          draftVersion: nextVersion,
          authorType: 'bot',
          authorId: null,
          botDraftBy: botId,
          needsHumanReview: effectiveNeedsHumanReview,
          reviewReason: effectiveReviewReason,
          draftUpdatedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(inquiryReplyJobs.id, currentJob.id),
            eq(inquiryReplyJobs.workspaceId, params.workspaceUserId),
            eq(inquiryReplyJobs.draftVersion, currentVersion),
            isNull(inquiryReplyJobs.claimId),
          ),
        )
        .returning()
      savedJob = updated[0]
    }

    if (!savedJob) {
      return {
        ok: false,
        status: 409,
        code: 'VERSION_CONFLICT',
        error: '동시 수정 충돌이 발생했습니다. 다시 시도해 주세요.',
      }
    }

    await tx.insert(inquiryReplyEvents).values({
      jobId: savedJob.id,
      inquiryId: inquiryRow.id,
      workspaceId: params.workspaceUserId,
      eventType: 'bot_draft_saved',
      fromState,
      toState: 'drafted',
      actorType: 'bot',
      actorId: null,
      draftVersion: nextVersion,
      note: effectiveReviewReason,
      metadata: {
        botId,
        needsHumanReview: effectiveNeedsHumanReview,
      },
      createdAt: now,
    })

    const botDraftMirror = {
      text: trimmedText,
      botId,
      needsHumanReview: effectiveNeedsHumanReview,
      reviewReason: effectiveReviewReason,
      updatedAt: now.toISOString(),
    }
    await tx
      .update(inquiries)
      .set({
        rawData: sql`jsonb_set(COALESCE(${inquiries.rawData}, '{}'::jsonb), '{_botDraft}', ${JSON.stringify(botDraftMirror)}::jsonb, true)`,
        updatedAt: now,
      })
      .where(and(eq(inquiries.id, inquiryRow.id), eq(inquiries.userId, params.workspaceUserId)))

    return {
      ok: true,
      status: 200,
      data: {
        ok: true,
        idempotent: false,
        inquiryId: inquiryRow.id,
        reply: {
          state: 'drafted',
          draftText: savedJob.draftText,
          draftVersion: savedJob.draftVersion,
          authorType: 'bot',
          botDraftBy: savedJob.botDraftBy ?? botId,
          needsHumanReview: Boolean(savedJob.needsHumanReview),
          reviewReason: savedJob.reviewReason ?? null,
          draftUpdatedAt: now.toISOString(),
        },
      },
    }
  })
}

export interface BotDispatchQueueItem {
  jobId: string
  inquiryId: string
  state: 'approved' | 'processing'
  reclaimable: boolean
  marketplaceId: string
  marketplaceName: string
  marketplaceInquiryId: string
  marketplaceOrderId: string | null
  orderId: string | null
  inquiryType: string
  question: string
  channelName: string | null
  sourceUrl: string | null
  approvedText: string
  approvedVersion: number | null
  approvedRevision: string | null
  approvedAt: string | null
  attempts: number
  leaseExpiresAt: string | null
}

export async function listBotDispatchQueue(params: {
  workspaceUserId: string
  marketplace?: string | null
  allowedMarketplaces?: string[] | null
  limit?: number
  includeExpiredLeases?: boolean
}): Promise<
  BotServiceResult<{
    ok: true
    count: number
    summaryByMarketplace: Array<{
      marketplaceId: string
      marketplaceName: string
      approved: number
      processing: number
      reclaimableExpired: number
    }>
    items: BotDispatchQueueItem[]
  }>
> {
  const normalizedMarketplace = normalizeMarketplaceFilter(params.marketplace)
  if (
    normalizedMarketplace
    && !isMarketplaceAllowedForBot(params.allowedMarketplaces ?? null, normalizedMarketplace)
  ) {
    return {
      ok: false,
      status: 403,
      code: 'MARKETPLACE_FORBIDDEN',
      error: `해당 봇 토큰은 '${normalizedMarketplace}' 쇼핑몰 대기열에 접근할 수 없습니다.`,
    }
  }

  const limit = Math.min(Math.max(Math.floor(params.limit ?? 20), 1), 100)
  const includeExpiredLeases = params.includeExpiredLeases !== false
  const now = new Date()

  const baseConditions: SQL[] = [
    eq(inquiryReplyJobs.workspaceId, params.workspaceUserId),
    isNull(inquiries.answeredAt),
    sql`${inquiryReplyJobs.state} IN ('approved', 'processing')`,
  ]
  if (normalizedMarketplace) {
    baseConditions.push(eq(inquiryReplyJobs.marketplaceId, normalizedMarketplace))
  } else if (params.allowedMarketplaces && params.allowedMarketplaces.length > 0) {
    baseConditions.push(inArray(inquiryReplyJobs.marketplaceId, params.allowedMarketplaces))
  }

  const [summaryRows, queueRows] = await Promise.all([
    db
      .select({
        marketplaceId: inquiryReplyJobs.marketplaceId,
        approved: sql<number>`COUNT(*) FILTER (WHERE ${inquiryReplyJobs.state} = 'approved')::int`,
        processing: sql<number>`COUNT(*) FILTER (WHERE ${inquiryReplyJobs.state} = 'processing' AND (${inquiryReplyJobs.leaseExpiresAt} IS NULL OR ${inquiryReplyJobs.leaseExpiresAt} > ${now.toISOString()}::timestamptz))::int`,
        reclaimableExpired: sql<number>`COUNT(*) FILTER (WHERE ${inquiryReplyJobs.state} = 'processing' AND ${inquiryReplyJobs.leaseExpiresAt} IS NOT NULL AND ${inquiryReplyJobs.leaseExpiresAt} <= ${now.toISOString()}::timestamptz)::int`,
      })
      .from(inquiryReplyJobs)
      .innerJoin(
        inquiries,
        and(eq(inquiries.id, inquiryReplyJobs.inquiryId), eq(inquiries.userId, inquiryReplyJobs.workspaceId)),
      )
      .where(and(...baseConditions))
      .groupBy(inquiryReplyJobs.marketplaceId),
    db
      .select({
        jobId: inquiryReplyJobs.id,
        inquiryId: inquiryReplyJobs.inquiryId,
        state: inquiryReplyJobs.state,
        marketplaceId: inquiryReplyJobs.marketplaceId,
        marketplaceInquiryId: inquiries.marketplaceInquiryId,
        marketplaceOrderId: inquiries.marketplaceOrderId,
        orderId: inquiries.orderId,
        inquiryType: inquiries.inquiryType,
        question: inquiries.question,
        rawData: inquiries.rawData,
        approvedText: inquiryReplyJobs.approvedText,
        approvedVersion: inquiryReplyJobs.approvedVersion,
        approvedRevision: inquiryReplyJobs.approvedRevision,
        approvedAt: inquiryReplyJobs.approvedAt,
        attempts: inquiryReplyJobs.attempts,
        leaseExpiresAt: inquiryReplyJobs.leaseExpiresAt,
      })
      .from(inquiryReplyJobs)
      .innerJoin(
        inquiries,
        and(eq(inquiries.id, inquiryReplyJobs.inquiryId), eq(inquiries.userId, inquiryReplyJobs.workspaceId)),
      )
      .where(
        and(
          ...baseConditions,
          sql`${inquiryReplyJobs.approvedText} IS NOT NULL AND length(btrim(${inquiryReplyJobs.approvedText})) > 0`,
          includeExpiredLeases
            ? sql`(
                ${inquiryReplyJobs.state} = 'approved'
                OR (${inquiryReplyJobs.state} = 'processing'
                    AND ${inquiryReplyJobs.leaseExpiresAt} IS NOT NULL
                    AND ${inquiryReplyJobs.leaseExpiresAt} <= ${now.toISOString()}::timestamptz)
              )`
            : eq(inquiryReplyJobs.state, 'approved'),
        ),
      )
      .orderBy(
        sql`CASE WHEN ${inquiryReplyJobs.state} = 'processing' THEN 0 ELSE 1 END ASC`,
        sql`${inquiryReplyJobs.approvedAt} ASC NULLS LAST`,
        asc(inquiryReplyJobs.createdAt),
        asc(inquiryReplyJobs.id),
      )
      .limit(limit),
  ])

  const items: BotDispatchQueueItem[] = queueRows.map((row) => {
    const channelMeta = extractInquiryChannelMeta({
      marketplaceId: row.marketplaceId,
      rawData: row.rawData,
      question: row.question,
      marketplaceInquiryId: row.marketplaceInquiryId,
    })
    return {
      jobId: row.jobId,
      inquiryId: row.inquiryId,
      state: row.state === 'processing' ? 'processing' : 'approved',
      reclaimable: row.state === 'processing',
      marketplaceId: row.marketplaceId,
      marketplaceName: marketplaceDisplayName(row.marketplaceId),
      marketplaceInquiryId: row.marketplaceInquiryId,
      marketplaceOrderId: row.marketplaceOrderId,
      orderId: row.orderId,
      inquiryType: row.inquiryType,
      question: row.question,
      channelName: channelMeta.channelName,
      sourceUrl: resolveInquirySourceUrl({
        marketplaceId: row.marketplaceId,
        marketplaceInquiryId: row.marketplaceInquiryId,
        inquiryType: row.inquiryType,
        sourceUrl: channelMeta.sourceUrl,
        rawData: row.rawData,
      }),
      approvedText: row.approvedText ?? '',
      approvedVersion: row.approvedVersion ?? null,
      approvedRevision: row.approvedRevision ?? null,
      approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
      attempts: row.attempts,
      leaseExpiresAt: row.leaseExpiresAt ? row.leaseExpiresAt.toISOString() : null,
    }
  })

  return {
    ok: true,
    status: 200,
    data: {
      ok: true,
      count: items.length,
      summaryByMarketplace: summaryRows
        .map((row) => ({
          marketplaceId: row.marketplaceId,
          marketplaceName: marketplaceDisplayName(row.marketplaceId),
          approved: Number(row.approved ?? 0),
          processing: Number(row.processing ?? 0),
          reclaimableExpired: Number(row.reclaimableExpired ?? 0),
        }))
        .sort((a, b) => a.marketplaceName.localeCompare(b.marketplaceName, 'ko-KR')),
      items,
    },
  }
}

export interface ClaimedDispatchJob {
  jobId: string
  inquiryId: string
  claimToken: string
  claimedBy: string
  claimedAt: string
  leaseExpiresAt: string
  attempts: number
  reclaimed: boolean
  marketplaceId: string
  marketplaceName: string
  marketplaceInquiryId: string
  marketplaceOrderId: string | null
  orderId: string | null
  inquiryType: string
  question: string
  channelName: string | null
  sourceUrl: string | null
  requestedAt: string
  approvedText: string
  approvedVersion: number | null
  approvedRevision: string | null
  approvedAt: string | null
  order: {
    id: string
    internalNo: string | null
    marketplaceOrderId: string | null
    status: string | null
    buyerName: string | null
    recipientName: string | null
  } | null
  marketplaceMeta: Record<string, unknown>
}

interface LockedClaimCandidateRow {
  job_id: string
  inquiry_id: string
  prev_state: string
  draft_version: number
  prev_worker_id: string | null
  prev_claim_id: string | null
  prev_lease_expires_at: Date | string | null
}

export async function claimBotDispatchJobs(params: {
  workspaceUserId: string
  marketplace?: string | null
  marketplaces?: string[] | null
  allowedMarketplaces?: string[] | null
  limit?: number
  claimedBy: string
  leaseSeconds?: number
}): Promise<
  BotServiceResult<{
    ok: true
    claimedBy: string
    leaseSeconds: number
    claimedCount: number
    items: ClaimedDispatchJob[]
  }>
> {
  const requestedMalls = new Set<string>()
  const normalizedSingleMall = normalizeMarketplaceFilter(params.marketplace)
  if (normalizedSingleMall) {
    requestedMalls.add(normalizedSingleMall)
  }
  if (Array.isArray(params.marketplaces)) {
    for (const m of params.marketplaces) {
      if (typeof m === 'string') {
        const normalizedMall = normalizeMarketplaceFilter(m)
        if (normalizedMall) requestedMalls.add(normalizedMall)
      }
    }
  }

  for (const m of requestedMalls) {
    if (!isMarketplaceAllowedForBot(params.allowedMarketplaces ?? null, m)) {
      return {
        ok: false,
        status: 403,
        code: 'MARKETPLACE_FORBIDDEN',
        error: `해당 봇 토큰은 '${m}' 쇼핑몰 작업을 선점할 수 없습니다.`,
      }
    }
  }

  let effectiveMalls: string[] | null = null
  if (requestedMalls.size > 0) {
    effectiveMalls = Array.from(requestedMalls)
  } else if (params.allowedMarketplaces && params.allowedMarketplaces.length > 0) {
    effectiveMalls = params.allowedMarketplaces
  }

  const limit = Math.min(Math.max(Math.floor(params.limit ?? 5), 1), 50)
  const leaseSeconds = Math.min(Math.max(Math.floor(params.leaseSeconds ?? 300), 30), 3600)
  const claimedBy = params.claimedBy.trim().slice(0, 120) || 'bot'
  const now = new Date()
  const leaseExpiresAt = new Date(now.getTime() + leaseSeconds * 1000)

  const marketplaceFilterSql =
    effectiveMalls && effectiveMalls.length > 0
      ? sql`AND j.marketplace_id IN (${sql.join(effectiveMalls.map((m) => sql`${m}`), sql`, `)})`
      : sql``

  const claimedItems = await db.transaction(async (tx) => {
    const rawLocked = await tx.execute(sql`
      SELECT
        j.id AS job_id,
        j.inquiry_id AS inquiry_id,
        j.state AS prev_state,
        j.draft_version AS draft_version,
        j.worker_id AS prev_worker_id,
        j.claim_id AS prev_claim_id,
        j.lease_expires_at AS prev_lease_expires_at
      FROM inquiry_reply_jobs j
      INNER JOIN inquiries i
        ON i.id = j.inquiry_id
       AND i.user_id = j.workspace_id
      WHERE j.workspace_id = ${params.workspaceUserId}::uuid
        AND i.answered_at IS NULL
        AND j.approved_text IS NOT NULL
        AND length(btrim(j.approved_text)) > 0
        AND (
          j.state = 'approved'
          OR (
            j.state = 'processing'
            AND j.lease_expires_at IS NOT NULL
            AND j.lease_expires_at <= ${now.toISOString()}::timestamptz
          )
        )
        ${marketplaceFilterSql}
      ORDER BY
        CASE WHEN j.state = 'processing' THEN 0 ELSE 1 END ASC,
        j.approved_at ASC NULLS LAST,
        j.created_at ASC,
        j.id ASC
      LIMIT ${limit}
      FOR UPDATE OF j SKIP LOCKED
    `)

    const lockedRows = extractRows<LockedClaimCandidateRow>(rawLocked)
    if (lockedRows.length === 0) return []

    const claimedRecords: Array<{
      job: typeof inquiryReplyJobs.$inferSelect
      reclaimed: boolean
    }> = []

    for (const row of lockedRows) {
      const claimToken = crypto.randomUUID()
      const reclaimed = row.prev_state === 'processing'
      const [updatedJob] = await tx
        .update(inquiryReplyJobs)
        .set({
          state: 'processing',
          claimId: claimToken,
          lastClaimId: claimToken,
          workerId: claimedBy,
          claimedAt: now,
          leaseExpiresAt,
          attempts: sql`${inquiryReplyJobs.attempts} + 1`,
          updatedAt: now,
        })
        .where(eq(inquiryReplyJobs.id, row.job_id))
        .returning()

      if (!updatedJob) continue

      await tx.insert(inquiryReplyEvents).values({
        jobId: updatedJob.id,
        inquiryId: updatedJob.inquiryId,
        workspaceId: params.workspaceUserId,
        eventType: reclaimed ? 'lease_expired_reclaimed' : 'processing_started',
        fromState: reclaimed ? 'processing' : 'approved',
        toState: 'processing',
        actorType: 'bot',
        actorId: null,
        draftVersion: updatedJob.draftVersion,
        snapshotRevision: updatedJob.approvedRevision,
        approvedBodySnapshot: updatedJob.approvedText,
        note: reclaimed
          ? `만료된 선점(lease) 회수 후 ${claimedBy} 재선점 (시도 ${updatedJob.attempts}회)`
          : `${claimedBy} 몰 등록 작업 선점 (시도 ${updatedJob.attempts}회)`,
        metadata: {
          botId: claimedBy,
          claimToken,
          leaseExpiresAt: leaseExpiresAt.toISOString(),
          attempts: updatedJob.attempts,
          ...(reclaimed
            ? {
                reclaimedFromWorkerId: row.prev_worker_id,
                reclaimedFromClaimId: row.prev_claim_id,
                reclaimedExpiredLeaseAt: row.prev_lease_expires_at
                  ? new Date(row.prev_lease_expires_at).toISOString()
                  : null,
              }
            : {}),
        },
        createdAt: now,
      })

      claimedRecords.push({ job: updatedJob, reclaimed })
    }

    if (claimedRecords.length === 0) return []

    const inquiryIds = claimedRecords.map((r) => r.job.inquiryId)
    const inquiryRows = await tx
      .select({
        id: inquiries.id,
        marketplaceId: inquiries.marketplaceId,
        marketplaceInquiryId: inquiries.marketplaceInquiryId,
        marketplaceOrderId: inquiries.marketplaceOrderId,
        orderId: inquiries.orderId,
        inquiryType: inquiries.inquiryType,
        question: inquiries.question,
        requestedAt: inquiries.requestedAt,
        rawData: inquiries.rawData,
        orderInternalNo: orders.internalNo,
        orderMarketplaceOrderId: orders.marketplaceOrderId,
        orderStatus: orders.status,
        buyerName: orders.buyerName,
        recipientName: orders.recipientName,
      })
      .from(inquiries)
      .leftJoin(
        orders,
        and(eq(orders.id, inquiries.orderId), eq(orders.userId, inquiries.userId)),
      )
      .where(inArray(inquiries.id, inquiryIds))

    const inquiryById = new Map(inquiryRows.map((row) => [row.id, row]))

    const results: ClaimedDispatchJob[] = []
    for (const { job, reclaimed } of claimedRecords) {
      const inq = inquiryById.get(job.inquiryId)
      if (!inq) continue
      const channelMeta = extractInquiryChannelMeta({
        marketplaceId: job.marketplaceId,
        rawData: inq.rawData,
        question: inq.question,
        marketplaceInquiryId: inq.marketplaceInquiryId,
      })
      results.push({
        jobId: job.id,
        inquiryId: job.inquiryId,
        claimToken: job.claimId!,
        claimedBy,
        claimedAt: now.toISOString(),
        leaseExpiresAt: leaseExpiresAt.toISOString(),
        attempts: job.attempts,
        reclaimed,
        marketplaceId: job.marketplaceId,
        marketplaceName: marketplaceDisplayName(job.marketplaceId),
        marketplaceInquiryId: inq.marketplaceInquiryId,
        marketplaceOrderId: inq.orderMarketplaceOrderId ?? inq.marketplaceOrderId,
        orderId: inq.orderId,
        inquiryType: inq.inquiryType,
        question: inq.question,
        channelName: channelMeta.channelName,
        sourceUrl: resolveInquirySourceUrl({
          marketplaceId: job.marketplaceId,
          marketplaceInquiryId: inq.marketplaceInquiryId,
          inquiryType: inq.inquiryType,
          sourceUrl: channelMeta.sourceUrl,
          rawData: inq.rawData,
        }),
        requestedAt: inq.requestedAt.toISOString(),
        approvedText: job.approvedText ?? '',
        approvedVersion: job.approvedVersion ?? null,
        approvedRevision: job.approvedRevision ?? null,
        approvedAt: job.approvedAt ? job.approvedAt.toISOString() : null,
        order: inq.orderId
          ? {
              id: inq.orderId,
              internalNo: inq.orderInternalNo ?? null,
              marketplaceOrderId: inq.orderMarketplaceOrderId ?? inq.marketplaceOrderId,
              status: inq.orderStatus ?? null,
              buyerName: inq.buyerName ?? null,
              recipientName: inq.recipientName ?? null,
            }
          : null,
        marketplaceMeta: sanitizeMarketplaceMeta(inq.rawData),
      })
    }

    return results
  })

  return {
    ok: true,
    status: 200,
    data: {
      ok: true,
      claimedBy,
      leaseSeconds,
      claimedCount: claimedItems.length,
      items: claimedItems,
    },
  }
}

export async function reportBotDispatchResult(params: {
  workspaceUserId: string
  inquiryId: string
  claimToken: string
  status: 'completed' | 'failed'
  botId: string
  externalAnswerId?: string | null
  externalAnsweredAt?: string | null
  errorCode?: string | null
  errorMessage?: string | null
  allowedMarketplaces?: string[] | null
}): Promise<
  BotServiceResult<{
    ok: true
    idempotent: boolean
    inquiryId: string
    jobId: string
    state: 'completed' | 'failed'
    answeredAt: string | null
    externalAnswerId: string | null
    errorCode: string | null
    errorMessage: string | null
    workerId: string | null
  }>
> {
  if (!isValidUuid(params.inquiryId)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_INQUIRY_ID',
      error: '유효하지 않은 문의 ID입니다.',
    }
  }

  const claimToken = params.claimToken.trim()
  if (!claimToken || claimToken.length > 64) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_CLAIM_TOKEN',
      error: '유효한 claimToken이 필요합니다.',
    }
  }

  let parsedExternalAnsweredAt: Date | null = null
  if (params.externalAnsweredAt) {
    const parsed = new Date(params.externalAnsweredAt)
    if (Number.isNaN(parsed.getTime())) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_ANSWERED_AT',
        error: '유효하지 않은 externalAnsweredAt 날짜 형식입니다.',
      }
    }
    parsedExternalAnsweredAt = parsed
  }

  const externalAnswerId = params.externalAnswerId?.trim().slice(0, 255) || null
  const errorCode = params.errorCode?.trim().slice(0, 80) || null
  const errorMessage = params.errorMessage?.trim().slice(0, 2000) || null
  const botId = params.botId.trim().slice(0, 120) || 'bot'

  if (params.status === 'failed' && !errorMessage && !errorCode) {
    return {
      ok: false,
      status: 400,
      code: 'MISSING_FAILURE_REASON',
      error: '실패 보고 시 errorMessage(또는 failureReason)를 입력해주세요.',
    }
  }

  return db.transaction(async (tx) => {
    const [inquiryRow] = await tx
      .select({
        id: inquiries.id,
        marketplaceId: inquiries.marketplaceId,
        answeredAt: inquiries.answeredAt,
      })
      .from(inquiries)
      .where(and(eq(inquiries.id, params.inquiryId), eq(inquiries.userId, params.workspaceUserId)))
      .for('update')
      .limit(1)

    if (!inquiryRow) {
      return {
        ok: false,
        status: 404,
        code: 'INQUIRY_NOT_FOUND',
        error: '문의를 찾을 수 없습니다.',
      }
    }

    if (!isMarketplaceAllowedForBot(params.allowedMarketplaces ?? null, inquiryRow.marketplaceId)) {
      return {
        ok: false,
        status: 403,
        code: 'MARKETPLACE_FORBIDDEN',
        error: `해당 봇 토큰은 '${inquiryRow.marketplaceId}' 쇼핑몰 결과를 보고할 수 없습니다.`,
      }
    }

    const [job] = await tx
      .select()
      .from(inquiryReplyJobs)
      .where(
        and(
          eq(inquiryReplyJobs.inquiryId, inquiryRow.id),
          eq(inquiryReplyJobs.workspaceId, params.workspaceUserId),
        ),
      )
      .for('update')
      .limit(1)

    if (!job) {
      return {
        ok: false,
        status: 404,
        code: 'JOB_NOT_FOUND',
        error: '해당 문의의 답변 등록 작업을 찾을 수 없습니다.',
      }
    }

    // 1. Idempotent retry check for same claimToken after terminal transition.
    if (job.lastClaimId === claimToken && (job.state === 'completed' || job.state === 'failed')) {
      if (job.state === params.status) {
        return {
          ok: true,
          status: 200,
          data: {
            ok: true,
            idempotent: true,
            inquiryId: inquiryRow.id,
            jobId: job.id,
            state: job.state,
            answeredAt: (inquiryRow.answeredAt ?? job.externalAnsweredAt ?? job.completedAt)?.toISOString() ?? null,
            externalAnswerId: job.marketplaceReceiptId ?? null,
            errorCode: job.lastErrorCode ?? null,
            errorMessage: job.lastErrorSummary ?? null,
            workerId: job.workerId ?? null,
          },
        }
      }
      return {
        ok: false,
        status: 409,
        code: 'INVALID_STATE_TRANSITION',
        error: `이미 '${job.state}' 상태로 확정된 선점 토큰에 다른 상태('${params.status}')를 반영할 수 없습니다.`,
        details: { currentState: job.state },
      }
    }

    // 2. State and claimToken guard.
    if (job.state !== 'processing') {
      return {
        ok: false,
        status: 409,
        code: 'INVALID_STATE_TRANSITION',
        error: `현재 상태('${job.state}')에서는 등록 결과를 반영할 수 없습니다. 처리중(processing) 상태만 허용됩니다.`,
        details: { currentState: job.state },
      }
    }

    if (!job.claimId || job.claimId !== claimToken) {
      return {
        ok: false,
        status: 403,
        code: 'CLAIM_TOKEN_MISMATCH',
        error: '선점 토큰(claimToken)이 일치하지 않습니다. 다른 봇이 재선점했거나 유효하지 않은 토큰입니다.',
      }
    }

    const now = new Date()

    if (params.status === 'completed') {
      const effectiveAnsweredAt = parsedExternalAnsweredAt ?? now

      const [updatedJob] = await tx
        .update(inquiryReplyJobs)
        .set({
          state: 'completed',
          completionSource: 'bot',
          claimId: null,
          lastClaimId: claimToken,
          leaseExpiresAt: null,
          workerId: botId,
          marketplaceReceiptId: externalAnswerId,
          externalAnsweredAt: effectiveAnsweredAt,
          completedAt: now,
          lastErrorCode: null,
          lastErrorSummary: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(inquiryReplyJobs.id, job.id),
            eq(inquiryReplyJobs.state, 'processing'),
            eq(inquiryReplyJobs.claimId, claimToken),
          ),
        )
        .returning()

      if (!updatedJob) {
        return {
          ok: false,
          status: 409,
          code: 'STATE_CONFLICT',
          error: '작업 상태가 동시 변경되었습니다.',
        }
      }

      const [updatedInq] = await tx
        .update(inquiries)
        .set({
          answeredAt: sql`COALESCE(${inquiries.answeredAt}, ${effectiveAnsweredAt.toISOString()}::timestamptz)`,
          updatedAt: now,
        })
        .where(and(eq(inquiries.id, inquiryRow.id), eq(inquiries.userId, params.workspaceUserId)))
        .returning({ answeredAt: inquiries.answeredAt })

      await tx.insert(inquiryReplyEvents).values({
        jobId: updatedJob.id,
        inquiryId: inquiryRow.id,
        workspaceId: params.workspaceUserId,
        eventType: 'completed',
        fromState: 'processing',
        toState: 'completed',
        actorType: 'bot',
        actorId: null,
        draftVersion: updatedJob.draftVersion,
        snapshotRevision: updatedJob.approvedRevision,
        approvedBodySnapshot: updatedJob.approvedText,
        note: externalAnswerId
          ? `${botId} 몰 답변 등록 완료 (영수증: ${externalAnswerId})`
          : `${botId} 몰 답변 등록 완료`,
        metadata: {
          botId,
          claimToken,
          externalAnswerId,
          externalAnsweredAt: effectiveAnsweredAt.toISOString(),
        },
        createdAt: now,
      })

      return {
        ok: true,
        status: 200,
        data: {
          ok: true,
          idempotent: false,
          inquiryId: inquiryRow.id,
          jobId: updatedJob.id,
          state: 'completed',
          answeredAt: (updatedInq?.answeredAt ?? effectiveAnsweredAt).toISOString(),
          externalAnswerId,
          errorCode: null,
          errorMessage: null,
          workerId: botId,
        },
      }
    }

    // status === 'failed'
    const resolvedErrorCode = errorCode || 'POST_FAILED'
    const resolvedErrorSummary = errorMessage || resolvedErrorCode

    const [updatedJob] = await tx
      .update(inquiryReplyJobs)
      .set({
        state: 'failed',
        claimId: null,
        lastClaimId: claimToken,
        leaseExpiresAt: null,
        workerId: botId,
        lastErrorCode: resolvedErrorCode,
        lastErrorSummary: resolvedErrorSummary,
        updatedAt: now,
      })
      .where(
        and(
          eq(inquiryReplyJobs.id, job.id),
          eq(inquiryReplyJobs.state, 'processing'),
          eq(inquiryReplyJobs.claimId, claimToken),
        ),
      )
      .returning()

    if (!updatedJob) {
      return {
        ok: false,
        status: 409,
        code: 'STATE_CONFLICT',
        error: '작업 상태가 동시 변경되었습니다.',
      }
    }

    await tx.insert(inquiryReplyEvents).values({
      jobId: updatedJob.id,
      inquiryId: inquiryRow.id,
      workspaceId: params.workspaceUserId,
      eventType: 'failed',
      fromState: 'processing',
      toState: 'failed',
      actorType: 'bot',
      actorId: null,
      draftVersion: updatedJob.draftVersion,
      snapshotRevision: updatedJob.approvedRevision,
      note: resolvedErrorSummary,
      errorCode: resolvedErrorCode,
      metadata: {
        botId,
        claimToken,
        attempts: updatedJob.attempts,
      },
      createdAt: now,
    })

    return {
      ok: true,
      status: 200,
      data: {
        ok: true,
        idempotent: false,
        inquiryId: inquiryRow.id,
        jobId: updatedJob.id,
        state: 'failed',
        answeredAt: null,
        externalAnswerId: null,
        errorCode: resolvedErrorCode,
        errorMessage: resolvedErrorSummary,
        workerId: botId,
      },
    }
  })
}

/**
 * Marks an inquiry as externally completed (e.g., already answered directly on the marketplace)
 * without requiring a prior dispatch claimToken.
 *
 * Guarantees:
 * - Idempotent (200, idempotent: true) if already completed; never overwrites or downgrades answered_at/answer.
 * - Guards against stomping an active non-expired processing lease (409 ACTIVE_PROCESSING_CONFLICT).
 * - Syncs both `inquiries.answered_at`/`raw_data` and `inquiry_reply_jobs`/`inquiry_reply_events`.
 */
export async function completeInquiryExternally(params: {
  workspaceUserId: string
  inquiryId: string
  botId: string
  answeredAt?: string | null
  answer?: string | null
  externalAnswerId?: string | null
  note?: string | null
  allowedMarketplaces?: string[] | null
}): Promise<
  BotServiceResult<{
    ok: true
    idempotent: boolean
    inquiryId: string
    jobId: string | null
    state: 'completed'
    completionSource: 'external' | 'bot'
    answeredAt: string
    externalAnswerId: string | null
    workerId: string | null
  }>
> {
  if (!isValidUuid(params.inquiryId)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_INQUIRY_ID',
      error: '유효하지 않은 문의 ID입니다.',
    }
  }

  let parsedAnsweredAt: Date | null = null
  if (params.answeredAt) {
    const parsed = new Date(params.answeredAt)
    if (Number.isNaN(parsed.getTime())) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_ANSWERED_AT',
        error: '유효하지 않은 answeredAt 날짜 형식입니다.',
      }
    }
    parsedAnsweredAt = parsed
  }

  const trimmedAnswer = typeof params.answer === 'string' ? params.answer.trim().slice(0, 10000) : ''
  const externalAnswerId = params.externalAnswerId?.trim().slice(0, 255) || null
  const note = typeof params.note === 'string' ? params.note.trim().slice(0, 1000) : ''
  const botId = params.botId.trim().slice(0, 120) || 'bot'

  return db.transaction(async (tx) => {
    const [inquiryRow] = await tx
      .select({
        id: inquiries.id,
        marketplaceId: inquiries.marketplaceId,
        answeredAt: inquiries.answeredAt,
        rawData: inquiries.rawData,
      })
      .from(inquiries)
      .where(and(eq(inquiries.id, params.inquiryId), eq(inquiries.userId, params.workspaceUserId)))
      .for('update')
      .limit(1)

    if (!inquiryRow) {
      return {
        ok: false,
        status: 404,
        code: 'INQUIRY_NOT_FOUND',
        error: '문의를 찾을 수 없습니다.',
      }
    }

    if (!isMarketplaceAllowedForBot(params.allowedMarketplaces ?? null, inquiryRow.marketplaceId)) {
      return {
        ok: false,
        status: 403,
        code: 'MARKETPLACE_FORBIDDEN',
        error: `해당 봇 토큰은 '${inquiryRow.marketplaceId}' 쇼핑몰 문의를 완료 처리할 수 없습니다.`,
      }
    }

    const [currentJob] = await tx
      .select()
      .from(inquiryReplyJobs)
      .where(
        and(
          eq(inquiryReplyJobs.inquiryId, inquiryRow.id),
          eq(inquiryReplyJobs.workspaceId, params.workspaceUserId),
        ),
      )
      .for('update')
      .limit(1)

    const now = new Date()

    // 1. Guard active non-expired bot processing lease.
    if (
      currentJob
      && currentJob.state === 'processing'
      && Boolean(currentJob.claimId)
      && (!currentJob.leaseExpiresAt || currentJob.leaseExpiresAt.getTime() > now.getTime())
    ) {
      return {
        ok: false,
        status: 409,
        code: 'ACTIVE_PROCESSING_CONFLICT',
        error: '현재 다른 담당봇이 답변을 등록 처리 중입니다. 처리 완료 후 다시 확인해 주세요.',
        details: {
          currentState: currentJob.state,
          workerId: currentJob.workerId,
          leaseExpiresAt: currentJob.leaseExpiresAt?.toISOString() ?? null,
        },
      }
    }

    // 2. Idempotent return if already completed on both inquiry and job (never downgrade or overwrite).
    if (inquiryRow.answeredAt !== null && (!currentJob || currentJob.state === 'completed')) {
      return {
        ok: true,
        status: 200,
        data: {
          ok: true,
          idempotent: true,
          inquiryId: inquiryRow.id,
          jobId: currentJob?.id ?? null,
          state: 'completed',
          completionSource: currentJob?.completionSource === 'bot' ? 'bot' : 'external',
          answeredAt: inquiryRow.answeredAt.toISOString(),
          externalAnswerId: currentJob?.marketplaceReceiptId ?? externalAnswerId,
          workerId: currentJob?.workerId ?? null,
        },
      }
    }

    const effectiveAnsweredAt = inquiryRow.answeredAt ?? parsedAnsweredAt ?? now
    const existingRawAnswer =
      inquiryRow.rawData && typeof inquiryRow.rawData.answer === 'string' && inquiryRow.rawData.answer.trim().length > 0
        ? inquiryRow.rawData.answer.trim()
        : null

    const rawPatch: Record<string, unknown> = {
      answeredAt: effectiveAnsweredAt.toISOString(),
      originalStatus: 'completed',
      externalSyncedAt: now.toISOString(),
      externalSyncedBy: botId,
      ...(!existingRawAnswer && trimmedAnswer ? { answer: trimmedAnswer } : {}),
    }

    const [updatedInquiry] = await tx
      .update(inquiries)
      .set({
        answeredAt: sql`COALESCE(${inquiries.answeredAt}, ${effectiveAnsweredAt.toISOString()}::timestamptz)`,
        rawData: sql`COALESCE(${inquiries.rawData}, '{}'::jsonb) || ${JSON.stringify(rawPatch)}::jsonb`,
        updatedAt: now,
      })
      .where(and(eq(inquiries.id, inquiryRow.id), eq(inquiries.userId, params.workspaceUserId)))
      .returning({ answeredAt: inquiries.answeredAt })

    const fromState: InquiryReplyState = (currentJob?.state as InquiryReplyState | undefined) ?? 'pending'
    const nextVersion = (currentJob?.draftVersion ?? 0) + 1

    let savedJob: typeof inquiryReplyJobs.$inferSelect | undefined
    if (!currentJob) {
      const inserted = await tx
        .insert(inquiryReplyJobs)
        .values({
          inquiryId: inquiryRow.id,
          workspaceId: params.workspaceUserId,
          marketplaceId: inquiryRow.marketplaceId,
          state: 'completed',
          draftText: trimmedAnswer,
          draftVersion: nextVersion,
          authorType: 'external',
          completionSource: 'external',
          workerId: botId,
          marketplaceReceiptId: externalAnswerId,
          externalAnsweredAt: effectiveAnsweredAt,
          completedAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: [inquiryReplyJobs.inquiryId] })
        .returning()
      savedJob = inserted[0]
    } else if (currentJob.state !== 'completed') {
      const updated = await tx
        .update(inquiryReplyJobs)
        .set({
          state: 'completed',
          completionSource: 'external',
          claimId: null,
          leaseExpiresAt: null,
          workerId: botId,
          marketplaceReceiptId: externalAnswerId ?? currentJob.marketplaceReceiptId,
          externalAnsweredAt: sql`COALESCE(${inquiryReplyJobs.externalAnsweredAt}, ${effectiveAnsweredAt.toISOString()}::timestamptz)`,
          completedAt: sql`COALESCE(${inquiryReplyJobs.completedAt}, ${now.toISOString()}::timestamptz)`,
          lastErrorCode: null,
          lastErrorSummary: null,
          draftVersion: nextVersion,
          updatedAt: now,
        })
        .where(eq(inquiryReplyJobs.id, currentJob.id))
        .returning()
      savedJob = updated[0]
    } else {
      savedJob = currentJob
    }

    if (savedJob && (!currentJob || currentJob.state !== 'completed')) {
      await tx.insert(inquiryReplyEvents).values({
        jobId: savedJob.id,
        inquiryId: inquiryRow.id,
        workspaceId: params.workspaceUserId,
        eventType: 'external_completed',
        fromState,
        toState: 'completed',
        actorType: 'bot',
        actorId: null,
        draftVersion: savedJob.draftVersion,
        snapshotRevision: savedJob.approvedRevision,
        approvedBodySnapshot: savedJob.approvedText,
        note: note || `${botId} 외부 몰 답변 완료 동기화`,
        metadata: {
          source: 'bot_external_complete',
          botId,
          externalAnswerId,
          externalAnsweredAt: effectiveAnsweredAt.toISOString(),
          hasAnswerText: Boolean(trimmedAnswer),
        },
        createdAt: now,
      })
    }

    return {
      ok: true,
      status: 200,
      data: {
        ok: true,
        idempotent: false,
        inquiryId: inquiryRow.id,
        jobId: savedJob?.id ?? null,
        state: 'completed',
        completionSource: 'external',
        answeredAt: (updatedInquiry?.answeredAt ?? effectiveAnsweredAt).toISOString(),
        externalAnswerId: savedJob?.marketplaceReceiptId ?? externalAnswerId,
        workerId: botId,
      },
    }
  })
}

export function buildInquiryHasMediaSql(): SQL<boolean> {
  return sql<boolean>`(
    COALESCE((${inquiries.rawData}->>'mediaEvidenceReceived')::boolean, false) = true
    OR (jsonb_typeof(${inquiries.rawData}->'attachments') = 'array' AND jsonb_array_length(${inquiries.rawData}->'attachments') > 0)
    OR (jsonb_typeof(${inquiries.rawData}->'images') = 'array' AND jsonb_array_length(${inquiries.rawData}->'images') > 0)
    OR (jsonb_typeof(${inquiries.rawData}->'imageUrls') = 'array' AND jsonb_array_length(${inquiries.rawData}->'imageUrls') > 0)
    OR (jsonb_typeof(${inquiries.rawData}->'image_urls') = 'array' AND jsonb_array_length(${inquiries.rawData}->'image_urls') > 0)
    OR (jsonb_typeof(${inquiries.rawData}->'mediaUrls') = 'array' AND jsonb_array_length(${inquiries.rawData}->'mediaUrls') > 0)
    OR (jsonb_typeof(${inquiries.rawData}->'media_urls') = 'array' AND jsonb_array_length(${inquiries.rawData}->'media_urls') > 0)
    OR (jsonb_typeof(${inquiries.rawData}->'videoUrls') = 'array' AND jsonb_array_length(${inquiries.rawData}->'videoUrls') > 0)
    OR (jsonb_typeof(${inquiries.rawData}->'video_urls') = 'array' AND jsonb_array_length(${inquiries.rawData}->'video_urls') > 0)
    OR (jsonb_typeof(${inquiries.rawData}->'videos') = 'array' AND jsonb_array_length(${inquiries.rawData}->'videos') > 0)
    OR (jsonb_typeof(${inquiries.rawData}->'photoUrls') = 'array' AND jsonb_array_length(${inquiries.rawData}->'photoUrls') > 0)
    OR (jsonb_typeof(${inquiries.rawData}->'photos') = 'array' AND jsonb_array_length(${inquiries.rawData}->'photos') > 0)
    OR ${inquiries.question} ~* 'https?://[^\\s<>''"]+\\.(?:jpe?g|png|webp|gif|bmp|avif|heic|jfif|mp4|mov|webm|m4v)(?:\\?[^\\s<>''"]*)?'
  )`
}

export interface BotInquiryListItem {
  id: string
  marketplaceId: string
  marketplaceName: string
  externalId: string
  marketplaceInquiryId: string
  marketplaceOrderId: string | null
  inquiryType: string
  question: string
  requestedAt: string
  answeredAt: string | null
  channelName: string | null
  sourceUrl: string | null
  detailUrl: string
  attachments: InquiryMediaAttachment[]
  hasMedia: boolean
  hasVideo: boolean
  lastMediaReceivedAt: string | null
  mediaShareRequestedAt: string | null
}

export async function listBotInquiries(params: {
  workspaceUserId: string
  marketplace?: string | null
  allowedMarketplaces?: string[] | null
  inquiryId?: string | null
  hasMedia?: boolean
  limit?: number
}): Promise<BotServiceResult<{ ok: true; count: number; items: BotInquiryListItem[] }>> {
  const normalizedMarketplace = normalizeMarketplaceFilter(params.marketplace)
  if (
    normalizedMarketplace
    && !isMarketplaceAllowedForBot(params.allowedMarketplaces ?? null, normalizedMarketplace)
  ) {
    return {
      ok: false,
      status: 403,
      code: 'MARKETPLACE_FORBIDDEN',
      error: `해당 봇 토큰은 '${normalizedMarketplace}' 쇼핑몰에 접근할 수 없습니다.`,
    }
  }

  if (params.inquiryId && !isValidUuid(params.inquiryId)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_INQUIRY_ID',
      error: '유효하지 않은 inquiryId 형식입니다.',
    }
  }

  const limit = Math.min(Math.max(Math.floor(params.limit ?? 50), 1), 200)
  const conditions: SQL[] = [eq(inquiries.userId, params.workspaceUserId)]

  if (normalizedMarketplace) {
    conditions.push(eq(inquiries.marketplaceId, normalizedMarketplace))
  } else if (params.allowedMarketplaces && params.allowedMarketplaces.length > 0) {
    conditions.push(inArray(inquiries.marketplaceId, params.allowedMarketplaces))
  }

  if (params.inquiryId) {
    conditions.push(eq(inquiries.id, params.inquiryId.trim()))
  }

  if (params.hasMedia) {
    conditions.push(buildInquiryHasMediaSql())
  }

  const rows = await db
    .select({
      id: inquiries.id,
      marketplaceId: inquiries.marketplaceId,
      marketplaceInquiryId: inquiries.marketplaceInquiryId,
      marketplaceOrderId: inquiries.marketplaceOrderId,
      inquiryType: inquiries.inquiryType,
      question: inquiries.question,
      requestedAt: inquiries.requestedAt,
      answeredAt: inquiries.answeredAt,
      rawData: inquiries.rawData,
    })
    .from(inquiries)
    .where(and(...conditions))
    .orderBy(desc(inquiries.updatedAt), desc(inquiries.requestedAt))
    .limit(limit)

  const items: BotInquiryListItem[] = []
  for (const row of rows) {
    const attachments = extractInquiryAttachments(row.rawData, row.question)
    if (params.hasMedia && attachments.length === 0) continue

    const channelMeta = extractInquiryChannelMeta({
      marketplaceId: row.marketplaceId,
      rawData: row.rawData,
      question: row.question,
      marketplaceInquiryId: row.marketplaceInquiryId,
    })
    const rawRec =
      row.rawData && typeof row.rawData === 'object' && !Array.isArray(row.rawData)
        ? (row.rawData as Record<string, unknown>)
        : null
    const lastMediaReceivedAt =
      typeof rawRec?.lastMediaReceivedAt === 'string' ? rawRec.lastMediaReceivedAt : null
    const mediaShareRequestedAt =
      typeof rawRec?.mediaShareRequestedAt === 'string' ? rawRec.mediaShareRequestedAt : null

    items.push({
      id: row.id,
      marketplaceId: row.marketplaceId,
      marketplaceName: marketplaceDisplayName(row.marketplaceId),
      externalId: row.marketplaceInquiryId,
      marketplaceInquiryId: row.marketplaceInquiryId,
      marketplaceOrderId: row.marketplaceOrderId,
      inquiryType: row.inquiryType,
      question: row.question,
      requestedAt: row.requestedAt.toISOString(),
      answeredAt: row.answeredAt ? row.answeredAt.toISOString() : null,
      channelName: channelMeta.channelName,
      sourceUrl: resolveInquirySourceUrl({
        marketplaceId: row.marketplaceId,
        marketplaceInquiryId: row.marketplaceInquiryId,
        inquiryType: row.inquiryType,
        sourceUrl: channelMeta.sourceUrl,
        rawData: row.rawData,
      }),
      detailUrl: buildInquiryDetailUrl(row.id),
      attachments,
      hasMedia: attachments.length > 0,
      hasVideo: attachments.some((a) => a.type === 'video'),
      lastMediaReceivedAt,
      mediaShareRequestedAt,
    })
  }

  return {
    ok: true,
    status: 200,
    data: {
      ok: true,
      count: items.length,
      items,
    },
  }
}
