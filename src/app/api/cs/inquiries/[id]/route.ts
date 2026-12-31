import { NextRequest, NextResponse } from 'next/server'
import { and, desc, eq, isNull, notInArray, sql } from 'drizzle-orm'
import { createClient } from '@/lib/auth/server'
import { assertMenuAccess, assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  extractUnconfirmedPlaceholderReason,
  hasUnconfirmedPlaceholder,
  INQUIRY_REPLY_STATES,
  isRawInquiryDataCompleted,
  isUndefinedInquiryReplyTableError,
  UNCONFIRMED_PLACEHOLDER_APPROVE_ERROR,
  type InquiryAuthorType,
  type InquiryCompletionSource,
  type InquiryReplyState,
} from '@/lib/cs/inquiry-reply'
import { loadLatestInquiryEvidence } from '@/lib/cs/inquiry-evidence'
import { extractInquiryChannelMeta } from '@/lib/cs/kakaobiz'
import { resolveInquirySourceUrl } from '@/lib/cs/inquiry-source-url'
import {
  extractInquiryAttachments,
  extractInquiryImages,
} from '@/lib/cs/inquiry-attachments'
import { db } from '@/lib/db'
import {
  inquiries,
  inquiryReplyEvents,
  inquiryReplyJobs,
} from '@/lib/db/schema'

type LegacyDraftPayload = {
  text?: string
  revision?: string
  status?: 'draft' | 'approved'
  updatedAt?: string
  updatedBy?: string
}

type BotDraftPayload = {
  text?: string
  botId?: string
  needsHumanReview?: boolean
  reviewReason?: string | null
  updatedAt?: string
}

export interface SerializedReplySnapshot {
  state: InquiryReplyState
  draftText: string
  draftVersion: number
  authorType: InquiryAuthorType
  authorId: string | null
  botDraftBy: string | null
  needsHumanReview: boolean
  reviewReason: string | null
  draftUpdatedAt: string | null
  approvedText: string | null
  approvedVersion: number | null
  approvedRevision: string | null
  approvedBy: string | null
  approvedAt: string | null
  holdReason: string | null
  completionSource: InquiryCompletionSource | null
  completedAt: string | null
  externalAnsweredAt: string | null
  marketplaceReceiptId: string | null
  workerId: string | null
  claimed: boolean
  lastErrorCode: string | null
  lastErrorSummary: string | null
}

export interface SerializedReplyEvent {
  id: string
  eventType: string
  fromState: string | null
  toState: string
  actorType: string
  actorId: string | null
  draftVersion: number
  snapshotRevision: string | null
  note: string | null
  errorCode: string | null
  createdAt: string
}

const VALID_POST_ACTIONS = [
  'save',
  'approve',
  'cancel_approval',
  'return_to_draft',
  'hold',
  'complete',
] as const
type PostAction = (typeof VALID_POST_ACTIONS)[number]

interface OrcaInquiryWebhookPayload {
  event: 'inquiry.approved' | 'inquiry.held'
  inquiryId: string
  marketplaceId: string
  externalInquiryId: string
  triggeredAt: string
  holdReason?: string
}

async function notifyOrcaInquiryWebhook(payload: OrcaInquiryWebhookPayload): Promise<void> {
  const rawUrl = process.env.ORCA_INQUIRY_WEBHOOK_URL?.trim()
  if (!rawUrl) return

  let parsedUrl: URL
  try {
    parsedUrl = new URL(rawUrl)
  } catch {
    return
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') return

  await fetch(parsedUrl.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(4000),
  }).catch(() => {})
}

function isKnownState(value: string | null | undefined): value is InquiryReplyState {
  return Boolean(value && (INQUIRY_REPLY_STATES as readonly string[]).includes(value))
}

function isKnownAuthorType(value: string | null | undefined): value is InquiryAuthorType {
  return value === 'manual' || value === 'bot' || value === 'external'
}

function isKnownCompletionSource(
  value: string | null | undefined,
): value is InquiryCompletionSource {
  return value === 'external' || value === 'bot'
}

function extractLegacyDraft(rawData: Record<string, unknown> | null | undefined): LegacyDraftPayload | null {
  const candidate = rawData?._csDraft
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null
  return candidate as LegacyDraftPayload
}

function extractBotDraft(rawData: Record<string, unknown> | null | undefined): BotDraftPayload | null {
  const candidate = rawData?._botDraft ?? rawData?.botDraft
  if (!candidate) return null
  if (typeof candidate === 'string') return { text: candidate }
  if (typeof candidate === 'object' && !Array.isArray(candidate)) {
    return candidate as BotDraftPayload
  }
  return null
}

function buildReplySnapshot(
  inquiryAnsweredAt: Date | null,
  rawData: Record<string, unknown> | null | undefined,
  job: typeof inquiryReplyJobs.$inferSelect | null,
): SerializedReplySnapshot {
  const isCompletedByData = Boolean(inquiryAnsweredAt) || isRawInquiryDataCompleted(rawData)

  if (job) {
    const rawState = isKnownState(job.state) ? job.state : 'pending'
    const effectiveState: InquiryReplyState =
      rawState === 'completed' || rawState === 'processing'
        ? rawState
        : isCompletedByData
          ? 'completed'
          : rawState
    const completionSource: InquiryCompletionSource | null = isKnownCompletionSource(
      job.completionSource,
    )
      ? job.completionSource
      : isCompletedByData
        ? 'external'
        : null
    const completedAtDate = job.completedAt ?? inquiryAnsweredAt
    const needsHumanReview =
      effectiveState !== 'completed'
      && effectiveState !== 'processing'
      && (Boolean(job.needsHumanReview) || hasUnconfirmedPlaceholder(job.draftText))

    return {
      state: effectiveState,
      draftText: job.draftText,
      draftVersion: job.draftVersion,
      authorType: isKnownAuthorType(job.authorType) ? job.authorType : 'manual',
      authorId: job.authorId ?? null,
      botDraftBy: job.botDraftBy ?? null,
      needsHumanReview,
      reviewReason:
        job.reviewReason
        ?? (needsHumanReview ? extractUnconfirmedPlaceholderReason(job.draftText) : null),
      draftUpdatedAt: job.draftUpdatedAt ? job.draftUpdatedAt.toISOString() : null,
      approvedText: job.approvedText ?? null,
      approvedVersion: job.approvedVersion ?? null,
      approvedRevision: job.approvedRevision ?? null,
      approvedBy: job.approvedBy ?? null,
      approvedAt: job.approvedAt ? job.approvedAt.toISOString() : null,
      holdReason: job.holdReason ?? null,
      completionSource,
      completedAt: completedAtDate ? completedAtDate.toISOString() : null,
      externalAnsweredAt: job.externalAnsweredAt
        ? job.externalAnsweredAt.toISOString()
        : inquiryAnsweredAt
          ? inquiryAnsweredAt.toISOString()
          : null,
      marketplaceReceiptId: job.marketplaceReceiptId ?? null,
      workerId: job.workerId ?? null,
      claimed: Boolean(job.claimId),
      lastErrorCode: job.lastErrorCode ?? null,
      lastErrorSummary: job.lastErrorSummary ?? null,
    }
  }

  const legacyDraft = extractLegacyDraft(rawData)
  const botDraft = extractBotDraft(rawData)
  const legacyText = typeof legacyDraft?.text === 'string' ? legacyDraft.text : ''
  const botText = !legacyText && typeof botDraft?.text === 'string' ? botDraft.text : ''
  const initialText = legacyText || botText
  const initialAuthorType: InquiryAuthorType = legacyText
    ? 'manual'
    : botText
      ? 'bot'
      : isCompletedByData
        ? 'external'
        : 'manual'

  const state: InquiryReplyState = isCompletedByData
    ? 'completed'
    : legacyDraft?.status === 'approved'
      ? 'approved'
      : initialText
        ? 'drafted'
        : 'pending'
  const fallbackNeedsReview =
    state !== 'completed'
    && (Boolean(botDraft?.needsHumanReview) || hasUnconfirmedPlaceholder(initialText))

  return {
    state,
    draftText: initialText,
    draftVersion: 0,
    authorType: initialAuthorType,
    authorId: null,
    botDraftBy: typeof botDraft?.botId === 'string' ? botDraft.botId : null,
    needsHumanReview: fallbackNeedsReview,
    reviewReason:
      (typeof botDraft?.reviewReason === 'string' ? botDraft.reviewReason : null)
      ?? (fallbackNeedsReview ? extractUnconfirmedPlaceholderReason(initialText) : null),
    draftUpdatedAt:
      typeof legacyDraft?.updatedAt === 'string'
        ? legacyDraft.updatedAt
        : typeof botDraft?.updatedAt === 'string'
          ? botDraft.updatedAt
          : null,
    approvedText: legacyDraft?.status === 'approved' ? legacyText : null,
    approvedVersion: legacyDraft?.status === 'approved' ? 0 : null,
    approvedRevision:
      legacyDraft?.status === 'approved' && typeof legacyDraft.revision === 'string'
        ? legacyDraft.revision
        : null,
    approvedBy: null,
    approvedAt:
      legacyDraft?.status === 'approved' && typeof legacyDraft.updatedAt === 'string'
        ? legacyDraft.updatedAt
        : null,
    holdReason: null,
    completionSource: inquiryAnsweredAt ? 'external' : null,
    completedAt: inquiryAnsweredAt ? inquiryAnsweredAt.toISOString() : null,
    externalAnsweredAt: inquiryAnsweredAt ? inquiryAnsweredAt.toISOString() : null,
    marketplaceReceiptId: null,
    workerId: null,
    claimed: false,
    lastErrorCode: null,
    lastErrorSummary: null,
  }
}

function buildBackwardCompatibleDraft(reply: SerializedReplySnapshot, legacyRevision?: string) {
  const activeText = reply.approvedText ?? reply.draftText
  if (!activeText && reply.draftVersion === 0 && reply.state === 'pending') {
    return null
  }
  const revisionToken =
    reply.draftVersion > 0
      ? `v${reply.draftVersion}`
      : reply.approvedRevision || legacyRevision || 'v0'
  return {
    text: activeText,
    revision: revisionToken,
    status: (reply.state === 'approved' ? 'approved' : 'draft') as 'draft' | 'approved',
    updatedAt: reply.approvedAt ?? reply.draftUpdatedAt ?? new Date().toISOString(),
  }
}

function serializeEvents(
  rows: Array<typeof inquiryReplyEvents.$inferSelect>,
): SerializedReplyEvent[] {
  return rows.map((row) => ({
    id: row.id,
    eventType: row.eventType,
    fromState: row.fromState ?? null,
    toState: row.toState,
    actorType: row.actorType,
    actorId: row.actorId ?? null,
    draftVersion: row.draftVersion,
    snapshotRevision: row.snapshotRevision ?? null,
    note: row.note ?? null,
    errorCode: row.errorCode ?? null,
    createdAt: row.createdAt.toISOString(),
  }))
}

async function identity(edit: boolean): Promise<
  | { ok: false; error: NextResponse }
  | { ok: true; user: { id: string }; workspace: string; canEdit: boolean }
> {
  const {
    data: { user },
  } = await (await createClient()).auth.getUser()
  if (!user) {
    return { ok: false, error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }
  try {
    if (edit) {
      await assertMenuEdit('/cs/inquiries')
      return {
        ok: true,
        user,
        workspace: await getWorkspaceUserId(user.id),
        canEdit: true,
      }
    }
    await assertMenuAccess('/cs/inquiries')
  } catch (err) {
    const message = err instanceof Error ? err.message : '이 메뉴의 권한이 없습니다.'
    return { ok: false, error: NextResponse.json({ error: message }, { status: 403 }) }
  }

  let canEdit = true
  try {
    await assertMenuEdit('/cs/inquiries')
  } catch {
    canEdit = false
  }

  return {
    ok: true,
    user,
    workspace: await getWorkspaceUserId(user.id),
    canEdit,
  }
}

function toDateOrNull(value: Date | string | null | undefined): Date | null {
  if (!value) return null
  return value instanceof Date ? value : new Date(value)
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await identity(false)
  if (!auth.ok) return auth.error
  const { id } = await params

  type InquiryDetailDbRow = {
    id: string
    marketplaceId: string
    marketplaceInquiryId: string
    inquiryType: string
    question: string
    requestedAt: Date | string
    rawData: Record<string, unknown> | null
    answeredAt: Date | string | null
    orderId: string | null
    marketplaceOrderId: string | null
    job: Record<string, unknown> | null
    events: Array<Record<string, unknown>> | null
  }

  const runCombinedDetailQuery = async (withReplyTables: boolean) => {
    const raw = await db.execute<InquiryDetailDbRow>(sql`
      SELECT
        ${inquiries.id} AS id,
        ${inquiries.marketplaceId} AS "marketplaceId",
        ${inquiries.marketplaceInquiryId} AS "marketplaceInquiryId",
        ${inquiries.inquiryType} AS "inquiryType",
        ${inquiries.question} AS question,
        ${inquiries.requestedAt} AS "requestedAt",
        ${inquiries.rawData} AS "rawData",
        ${inquiries.answeredAt} AS "answeredAt",
        ${inquiries.orderId} AS "orderId",
        ${inquiries.marketplaceOrderId} AS "marketplaceOrderId",
        ${withReplyTables
          ? sql`(
              SELECT row_to_json(j) FROM (
                SELECT
                  ${inquiryReplyJobs.id} AS id,
                  ${inquiryReplyJobs.workspaceId} AS "workspaceId",
                  ${inquiryReplyJobs.inquiryId} AS "inquiryId",
                  ${inquiryReplyJobs.marketplaceId} AS "marketplaceId",
                  ${inquiryReplyJobs.state} AS state,
                  ${inquiryReplyJobs.draftText} AS "draftText",
                  ${inquiryReplyJobs.draftVersion} AS "draftVersion",
                  ${inquiryReplyJobs.authorType} AS "authorType",
                  ${inquiryReplyJobs.authorId} AS "authorId",
                  ${inquiryReplyJobs.botDraftBy} AS "botDraftBy",
                  ${inquiryReplyJobs.needsHumanReview} AS "needsHumanReview",
                  ${inquiryReplyJobs.reviewReason} AS "reviewReason",
                  ${inquiryReplyJobs.draftUpdatedAt} AS "draftUpdatedAt",
                  ${inquiryReplyJobs.approvedText} AS "approvedText",
                  ${inquiryReplyJobs.approvedVersion} AS "approvedVersion",
                  ${inquiryReplyJobs.approvedRevision} AS "approvedRevision",
                  ${inquiryReplyJobs.approvedBy} AS "approvedBy",
                  ${inquiryReplyJobs.approvedAt} AS "approvedAt",
                  ${inquiryReplyJobs.holdReason} AS "holdReason",
                  ${inquiryReplyJobs.completionSource} AS "completionSource",
                  ${inquiryReplyJobs.completedAt} AS "completedAt",
                  ${inquiryReplyJobs.externalAnsweredAt} AS "externalAnsweredAt",
                  ${inquiryReplyJobs.marketplaceReceiptId} AS "marketplaceReceiptId",
                  ${inquiryReplyJobs.workerId} AS "workerId",
                  ${inquiryReplyJobs.claimId} AS "claimId",
                  ${inquiryReplyJobs.claimedAt} AS "claimedAt",
                  ${inquiryReplyJobs.leaseExpiresAt} AS "leaseExpiresAt",
                  ${inquiryReplyJobs.lastClaimId} AS "lastClaimId",
                  ${inquiryReplyJobs.attempts} AS attempts,
                  ${inquiryReplyJobs.lastErrorCode} AS "lastErrorCode",
                  ${inquiryReplyJobs.lastErrorSummary} AS "lastErrorSummary",
                  ${inquiryReplyJobs.createdAt} AS "createdAt",
                  ${inquiryReplyJobs.updatedAt} AS "updatedAt"
                FROM ${inquiryReplyJobs}
                WHERE ${inquiryReplyJobs.inquiryId} = ${inquiries.id}
                  AND ${inquiryReplyJobs.workspaceId} = ${auth.workspace}::uuid
                LIMIT 1
              ) j
            )`
          : sql`NULL::json`} AS job,
        ${withReplyTables
          ? sql`COALESCE(
              (
                SELECT json_agg(e) FROM (
                  SELECT
                    id,
                    event_type AS "eventType",
                    from_state AS "fromState",
                    to_state AS "toState",
                    actor_type AS "actorType",
                    actor_id AS "actorId",
                    draft_version AS "draftVersion",
                    snapshot_revision AS "snapshotRevision",
                    note,
                    error_code AS "errorCode",
                    created_at AS "createdAt"
                  FROM ${inquiryReplyEvents}
                  WHERE ${inquiryReplyEvents.inquiryId} = ${inquiries.id}
                    AND ${inquiryReplyEvents.workspaceId} = ${auth.workspace}::uuid
                  ORDER BY ${inquiryReplyEvents.createdAt} DESC
                  LIMIT 30
                ) e
              ),
              '[]'::json
            )`
          : sql`'[]'::json`} AS events
      FROM ${inquiries}
      WHERE ${inquiries.id} = ${id}::uuid AND ${inquiries.userId} = ${auth.workspace}::uuid
      LIMIT 1
    `)
    return (
      Array.isArray(raw)
        ? raw
        : (raw && typeof raw === 'object' && 'rows' in raw && Array.isArray((raw as { rows: unknown }).rows))
          ? (raw as { rows: InquiryDetailDbRow[] }).rows
          : []
    )[0]
  }

  let row: InquiryDetailDbRow | undefined
  try {
    row = await runCombinedDetailQuery(true)
  } catch (error) {
    if (isUndefinedInquiryReplyTableError(error)) {
      row = await runCombinedDetailQuery(false)
    } else {
      throw error
    }
  }

  if (!row) {
    return NextResponse.json({ error: '문의를 찾을 수 없습니다.' }, { status: 404 })
  }

  const answeredAt = toDateOrNull(row.answeredAt)
  const requestedAt = toDateOrNull(row.requestedAt) ?? new Date()
  const rawJob = row.job
  const job = rawJob
    ? ({
        ...rawJob,
        draftUpdatedAt: toDateOrNull(rawJob.draftUpdatedAt as Date | string | null),
        approvedAt: toDateOrNull(rawJob.approvedAt as Date | string | null),
        completedAt: toDateOrNull(rawJob.completedAt as Date | string | null),
        externalAnsweredAt: toDateOrNull(rawJob.externalAnsweredAt as Date | string | null),
        claimedAt: toDateOrNull(rawJob.claimedAt as Date | string | null),
        leaseExpiresAt: toDateOrNull(rawJob.leaseExpiresAt as Date | string | null),
        createdAt: toDateOrNull(rawJob.createdAt as Date | string | null) ?? new Date(),
        updatedAt: toDateOrNull(rawJob.updatedAt as Date | string | null) ?? new Date(),
      } as typeof inquiryReplyJobs.$inferSelect)
    : null
  const eventRows = (row.events ?? []).map((ev) => ({
    ...ev,
    createdAt: toDateOrNull(ev.createdAt as Date | string | null) ?? new Date(),
  })) as Array<typeof inquiryReplyEvents.$inferSelect>

  const evidence = await loadLatestInquiryEvidence(auth.workspace, {
    inquiryId: row.id,
    orderId: row.orderId,
    marketplaceOrderId: row.marketplaceOrderId,
    rawData: row.rawData,
  })

  const legacyDraft = extractLegacyDraft(row.rawData)
  const reply = buildReplySnapshot(answeredAt, row.rawData, job)
  const compatDraft = buildBackwardCompatibleDraft(reply, legacyDraft?.revision)
  const channelMeta = extractInquiryChannelMeta({
    marketplaceId: row.marketplaceId,
    rawData: row.rawData,
    question: row.question,
    marketplaceInquiryId: row.marketplaceInquiryId,
  })
  const resolvedSourceUrl = resolveInquirySourceUrl({
    marketplaceId: row.marketplaceId,
    marketplaceInquiryId: row.marketplaceInquiryId,
    inquiryType: row.inquiryType,
    sourceUrl: channelMeta.sourceUrl,
    rawData: row.rawData,
  })
  const inquiryImages = extractInquiryImages(row.rawData, row.question)
  const inquiryAttachments = extractInquiryAttachments(row.rawData, row.question)
  const hasMedia = inquiryAttachments.length > 0
  const hasVideo = inquiryAttachments.some((item) => item.type === 'video')
  const rawRecord =
    row.rawData && typeof row.rawData === 'object' && !Array.isArray(row.rawData)
      ? row.rawData
      : null
  const lastMediaReceivedAt =
    typeof rawRecord?.lastMediaReceivedAt === 'string' ? rawRecord.lastMediaReceivedAt : null
  const mediaShareRequestedAt =
    typeof rawRecord?.mediaShareRequestedAt === 'string' ? rawRecord.mediaShareRequestedAt : null
  const followUpMessages = Array.isArray(rawRecord?.followUpMessages)
    ? (rawRecord.followUpMessages as Array<{ text: string; receivedAt: string; mediaUrls?: string[] }>)
    : []

  return NextResponse.json({
    canEdit: auth.canEdit,
    inquiry: {
      id: row.id,
      marketplaceId: row.marketplaceId,
      marketplaceInquiryId: row.marketplaceInquiryId,
      inquiryType: row.inquiryType,
      question: row.question,
      requestedAt,
      answeredAt,
      channelName: channelMeta.channelName,
      sourceUrl: resolvedSourceUrl,
      images: inquiryImages,
      attachments: inquiryAttachments,
      hasMedia,
      hasVideo,
      lastMediaReceivedAt,
      mediaShareRequestedAt,
      followUpMessages,
    },
    reply,
    events: serializeEvents(eventRows),
    draft: compatDraft,
    answeredAt,
    evidence,
  })
}

function resolveExpectedVersion(
  draftVersionInput: unknown,
  revisionInput: unknown,
  currentJob: typeof inquiryReplyJobs.$inferSelect | null,
  legacyDraft: LegacyDraftPayload | null,
): { ok: true; expectedVersion: number } | { ok: false } {
  if (typeof draftVersionInput === 'number') {
    if (!Number.isInteger(draftVersionInput) || draftVersionInput < 0) {
      return { ok: false }
    }
    return { ok: true, expectedVersion: draftVersionInput }
  }

  if (typeof revisionInput === 'string') {
    const trimmed = revisionInput.trim()
    if (!trimmed) {
      if (!currentJob && !legacyDraft) return { ok: true, expectedVersion: 0 }
      if (currentJob && currentJob.draftVersion === 0) return { ok: true, expectedVersion: 0 }
      return { ok: false }
    }
    if (currentJob) {
      if (
        trimmed === `v${currentJob.draftVersion}`
        || trimmed === String(currentJob.draftVersion)
        || (currentJob.approvedRevision && trimmed === currentJob.approvedRevision)
      ) {
        return { ok: true, expectedVersion: currentJob.draftVersion }
      }
      return { ok: false }
    }
    if (legacyDraft?.revision && trimmed === legacyDraft.revision) {
      return { ok: true, expectedVersion: 0 }
    }
    return { ok: false }
  }

  // Omitted version/revision is accepted only for brand-new drafts at version 0.
  if (!currentJob && !legacyDraft) {
    return { ok: true, expectedVersion: 0 }
  }
  return { ok: false }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await identity(true)
  if (!auth.ok) return auth.error

  const body = (await req.json().catch(() => null)) as {
    action?: unknown
    text?: unknown
    reason?: unknown
    draftVersion?: unknown
    revision?: unknown
  } | null

  const rawAction = String(body?.action ?? '')
  if (!(VALID_POST_ACTIONS as readonly string[]).includes(rawAction)) {
    return NextResponse.json({ error: '초안과 작업을 확인해주세요.' }, { status: 400 })
  }
  const action = rawAction as PostAction

  const hasTextField = typeof body?.text === 'string'
  const text = hasTextField ? (body!.text as string).trim() : ''
  if (hasTextField && (body!.text as string).trim().length > 10000) {
    return NextResponse.json({ error: '답변 본문은 10,000자 이내로 작성해주세요.' }, { status: 400 })
  }

  const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''
  if (reason.length > 1000) {
    return NextResponse.json({ error: '사유 메모는 1,000자 이내로 작성해주세요.' }, { status: 400 })
  }

  if (action === 'save' || action === 'approve') {
    if (!text) {
      return NextResponse.json({ error: '초안과 작업을 확인해주세요.' }, { status: 400 })
    }
  }

  if (action === 'approve' && hasUnconfirmedPlaceholder(text)) {
    return NextResponse.json(
      { error: UNCONFIRMED_PLACEHOLDER_APPROVE_ERROR },
      { status: 400 },
    )
  }

  if (
    body?.draftVersion !== undefined
    && (typeof body.draftVersion !== 'number'
      || !Number.isInteger(body.draftVersion)
      || body.draftVersion < 0)
  ) {
    return NextResponse.json({ error: '유효하지 않은 버전 번호입니다.' }, { status: 400 })
  }

  const { id } = await params

  type TxOutcome =
    | { status: 404; payload: Record<string, unknown> }
    | { status: 409; payload: Record<string, unknown> }
    | { status: 503; payload: Record<string, unknown> }
    | { status: 200; payload: Record<string, unknown>; webhookPayload?: OrcaInquiryWebhookPayload }

  let outcome: TxOutcome
  try {
    outcome = await db.transaction(async (tx): Promise<TxOutcome> => {
    const [inquiryRow] = await tx
      .select({
        id: inquiries.id,
        marketplaceId: inquiries.marketplaceId,
        marketplaceInquiryId: inquiries.marketplaceInquiryId,
        answeredAt: inquiries.answeredAt,
        rawData: inquiries.rawData,
      })
      .from(inquiries)
      .where(and(eq(inquiries.id, id), eq(inquiries.userId, auth.workspace)))
      .for('update')
      .limit(1)

    if (!inquiryRow) {
      return { status: 404, payload: { error: '문의를 찾을 수 없습니다.' } }
    }

    const [currentJob] = await tx
      .select()
      .from(inquiryReplyJobs)
      .where(
        and(
          eq(inquiryReplyJobs.inquiryId, id),
          eq(inquiryReplyJobs.workspaceId, auth.workspace),
        ),
      )
      .limit(1)

    const loadEvents = () =>
      tx
        .select()
        .from(inquiryReplyEvents)
        .where(
          and(
            eq(inquiryReplyEvents.inquiryId, id),
            eq(inquiryReplyEvents.workspaceId, auth.workspace),
          ),
        )
        .orderBy(desc(inquiryReplyEvents.createdAt))
        .limit(30)

    const currentSnapshot = buildReplySnapshot(
      inquiryRow.answeredAt,
      inquiryRow.rawData,
      currentJob ?? null,
    )

    // 1. Hard read-only lock for completed, external answered_at, processing, or claimed jobs.
    if (
      inquiryRow.answeredAt !== null
      || currentSnapshot.state === 'completed'
      || currentSnapshot.state === 'processing'
      || currentSnapshot.claimed
    ) {
      return {
        status: 409,
        payload: {
          error: '이미 완료되었거나 처리 중인 문의는 답변을 수정하거나 상태를 변경할 수 없습니다.',
          code: 'LOCKED_STATE',
          reply: currentSnapshot,
          events: serializeEvents(await loadEvents()),
        },
      }
    }

    // 2. CAS version / legacy revision verification.
    const legacyDraft = extractLegacyDraft(inquiryRow.rawData)
    const versionCheck = resolveExpectedVersion(
      body?.draftVersion,
      body?.revision,
      currentJob ?? null,
      legacyDraft,
    )

    const buildConflictResponse = async (
      latestJob: typeof inquiryReplyJobs.$inferSelect | null,
      expectedVer: number | null,
      message = '다른 담당자 또는 작업에 의해 답변 상태/버전이 변경되었습니다. 최신 내용과 내 작성 본문을 비교한 뒤 다시 저장해 주세요.',
      code = 'VERSION_CONFLICT',
    ): Promise<TxOutcome> => {
      const latestSnapshot = buildReplySnapshot(
        inquiryRow.answeredAt,
        inquiryRow.rawData,
        latestJob,
      )
      return {
        status: 409,
        payload: {
          error: message,
          code,
          conflict: {
            expectedVersion: expectedVer,
            currentVersion: latestSnapshot.draftVersion,
            serverState: latestSnapshot.state,
            serverDraftText: latestSnapshot.draftText,
            serverApprovedText: latestSnapshot.approvedText,
            serverUpdatedAt: latestSnapshot.approvedAt ?? latestSnapshot.draftUpdatedAt,
          },
          reply: latestSnapshot,
          events: serializeEvents(await loadEvents()),
        },
      }
    }

    if (!versionCheck.ok || versionCheck.expectedVersion !== currentSnapshot.draftVersion) {
      const attemptedExpected =
        typeof body?.draftVersion === 'number' ? body.draftVersion : null
      return buildConflictResponse(currentJob ?? null, attemptedExpected)
    }

    const expectedVersion = versionCheck.expectedVersion
    const fromState = currentSnapshot.state
    const now = new Date()
    const nextVersion = expectedVersion + 1

    // 3. State transition guards per action.
    if (action === 'save') {
      if (fromState === 'approved') {
        return buildConflictResponse(
          currentJob ?? null,
          expectedVersion,
          '승인 고정된 답변은 먼저 승인 취소를 실행한 뒤 새 버전으로 수정할 수 있습니다.',
          'APPROVAL_LOCKED',
        )
      }
    } else if (action === 'approve') {
      if (fromState === 'approved') {
        return buildConflictResponse(
          currentJob ?? null,
          expectedVersion,
          '이미 몰 등록 대기(승인) 상태입니다. 본문을 수정하려면 먼저 승인 취소를 실행해 주세요.',
          'APPROVAL_LOCKED',
        )
      }
    } else if (action === 'cancel_approval') {
      if (fromState !== 'approved') {
        return buildConflictResponse(
          currentJob ?? null,
          expectedVersion,
          '승인 대기 상태인 문의만 승인 취소가 가능합니다.',
          'INVALID_STATE_TRANSITION',
        )
      }
    } else if (action === 'return_to_draft') {
      if (fromState !== 'approved' && fromState !== 'held' && fromState !== 'failed') {
        return buildConflictResponse(
          currentJob ?? null,
          expectedVersion,
          '승인 대기·보류·실패 상태에서만 초안 복귀가 가능합니다.',
          'INVALID_STATE_TRANSITION',
        )
      }
    }

    // 4. Compute next row values & event details.
    let toState: InquiryReplyState = fromState
    let nextDraftText = currentSnapshot.draftText
    let nextAuthorType: InquiryAuthorType = currentSnapshot.authorType
    let nextAuthorId: string | null = currentSnapshot.authorId
    let nextNeedsHumanReview: boolean = currentJob?.needsHumanReview ?? false
    let nextReviewReason: string | null = currentJob?.reviewReason ?? null
    let nextDraftUpdatedAt: Date | null = currentJob?.draftUpdatedAt ?? null
    let nextApprovedText: string | null = currentJob?.approvedText ?? null
    let nextApprovedVersion: number | null = currentJob?.approvedVersion ?? null
    let nextApprovedRevision: string | null = currentJob?.approvedRevision ?? null
    let nextApprovedBy: string | null = currentJob?.approvedBy ?? null
    let nextApprovedAt: Date | null = currentJob?.approvedAt ?? null
    let nextHoldReason: string | null = currentJob?.holdReason ?? null
    let nextLastClaimId: string | null = currentJob?.lastClaimId ?? null
    let nextLastErrorCode: string | null = currentJob?.lastErrorCode ?? null
    let nextLastErrorSummary: string | null = currentJob?.lastErrorSummary ?? null
    let nextCompletionSource: InquiryCompletionSource | null =
      isKnownCompletionSource(currentJob?.completionSource) ? currentJob.completionSource : null
    let nextCompletedAt: Date | null = currentJob?.completedAt ?? null
    let nextExternalAnsweredAt: Date | null = currentJob?.externalAnsweredAt ?? null
    let eventType = 'draft_saved'
    let eventNote: string | null = null
    let eventSnapshotRevision: string | null = null
    let eventApprovedBody: string | null = null
    const eventMetadata: Record<string, unknown> = {}

    if (action === 'save') {
      toState = 'drafted'
      if (currentSnapshot.authorType === 'bot') {
        eventMetadata.editedFromBotDraft = true
      }
      const placeholderStillPresent = hasUnconfirmedPlaceholder(text)
      nextDraftText = text
      nextAuthorType = 'manual'
      nextAuthorId = auth.user.id
      nextNeedsHumanReview = placeholderStillPresent
      nextReviewReason = placeholderStillPresent
        ? extractUnconfirmedPlaceholderReason(text)
        : null
      nextDraftUpdatedAt = now
      nextApprovedText = null
      nextApprovedVersion = null
      nextApprovedRevision = null
      nextApprovedBy = null
      nextApprovedAt = null
      nextHoldReason = null
      nextLastErrorCode = null
      nextLastErrorSummary = null
      eventType = 'draft_saved'
    } else if (action === 'approve') {
      toState = 'approved'
      const editedOnApprove = text !== currentSnapshot.draftText
      if (editedOnApprove) {
        eventMetadata.editedOnApprove = true
        if (currentSnapshot.authorType === 'bot') {
          eventMetadata.editedFromBotDraft = true
        }
      }
      if (fromState === 'failed') {
        eventMetadata.reapprovedAfterFailure = true
      }
      const snapshotRevision = crypto.randomUUID()
      nextDraftText = text
      nextAuthorType =
        editedOnApprove || currentSnapshot.authorType !== 'bot' ? 'manual' : 'bot'
      nextAuthorId = auth.user.id
      nextNeedsHumanReview = false
      nextReviewReason = null
      nextDraftUpdatedAt = now
      nextApprovedText = text
      nextApprovedVersion = nextVersion
      nextApprovedRevision = snapshotRevision
      nextApprovedBy = auth.user.id
      nextApprovedAt = now
      nextHoldReason = null
      nextLastClaimId = null
      nextLastErrorCode = null
      nextLastErrorSummary = null
      eventType = 'approved'
      eventSnapshotRevision = snapshotRevision
      eventApprovedBody = text
    } else if (action === 'cancel_approval') {
      toState = 'drafted'
      nextApprovedText = null
      nextApprovedVersion = null
      nextApprovedRevision = null
      nextApprovedBy = null
      nextApprovedAt = null
      eventType = 'approval_cancelled'
      eventNote = reason || '선점 전 승인 취소'
    } else if (action === 'return_to_draft') {
      toState = 'drafted'
      nextApprovedText = null
      nextApprovedVersion = null
      nextApprovedRevision = null
      nextApprovedBy = null
      nextApprovedAt = null
      nextHoldReason = null
      eventType = 'returned_to_draft'
      eventNote = reason || null
    } else if (action === 'hold') {
      toState = 'held'
      if (hasTextField && fromState !== 'approved' && text) {
        nextDraftText = text
        nextAuthorType = 'manual'
        nextAuthorId = auth.user.id
        nextDraftUpdatedAt = now
      }
      nextApprovedText = null
      nextApprovedVersion = null
      nextApprovedRevision = null
      nextApprovedBy = null
      nextApprovedAt = null
      nextHoldReason = reason || null
      eventType = 'held'
      eventNote = reason || null
    } else if (action === 'complete') {
      toState = 'completed'
      if (hasTextField && fromState !== 'approved' && text) {
        nextDraftText = text
        nextAuthorType = 'manual'
        nextAuthorId = auth.user.id
        nextDraftUpdatedAt = now
      }
      nextNeedsHumanReview = false
      nextReviewReason = null
      nextHoldReason = null
      nextLastClaimId = null
      nextLastErrorCode = null
      nextLastErrorSummary = null
      nextCompletionSource = 'external'
      nextCompletedAt = now
      nextExternalAnsweredAt = now
      eventType = 'external_completed'
      eventNote = reason || '담당자 직접 답변 완료 처리'
      eventMetadata.manualCompletion = true
    }

    // 5. Persist via atomic SQL-level CAS (`ON CONFLICT DO NOTHING` or `WHERE draft_version = expectedVersion`).
    let savedJob: typeof inquiryReplyJobs.$inferSelect | undefined
    if (!currentJob) {
      const insertedRows = await tx
        .insert(inquiryReplyJobs)
        .values({
          inquiryId: id,
          workspaceId: auth.workspace,
          marketplaceId: inquiryRow.marketplaceId,
          state: toState,
          draftText: nextDraftText,
          draftVersion: nextVersion,
          authorType: nextAuthorType,
          authorId: nextAuthorId,
          needsHumanReview: nextNeedsHumanReview,
          reviewReason: nextReviewReason,
          draftUpdatedAt: nextDraftUpdatedAt,
          approvedText: nextApprovedText,
          approvedVersion: nextApprovedVersion,
          approvedRevision: nextApprovedRevision,
          approvedBy: nextApprovedBy,
          approvedAt: nextApprovedAt,
          holdReason: nextHoldReason,
          completionSource: nextCompletionSource,
          completedAt: nextCompletedAt,
          externalAnsweredAt: nextExternalAnsweredAt,
          lastClaimId: nextLastClaimId,
          lastErrorCode: nextLastErrorCode,
          lastErrorSummary: nextLastErrorSummary,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: [inquiryReplyJobs.inquiryId] })
        .returning()
      savedJob = insertedRows[0]
    } else {
      const updatedRows = await tx
        .update(inquiryReplyJobs)
        .set({
          state: toState,
          draftText: nextDraftText,
          draftVersion: nextVersion,
          authorType: nextAuthorType,
          authorId: nextAuthorId,
          needsHumanReview: nextNeedsHumanReview,
          reviewReason: nextReviewReason,
          draftUpdatedAt: nextDraftUpdatedAt,
          approvedText: nextApprovedText,
          approvedVersion: nextApprovedVersion,
          approvedRevision: nextApprovedRevision,
          approvedBy: nextApprovedBy,
          approvedAt: nextApprovedAt,
          holdReason: nextHoldReason,
          completionSource: nextCompletionSource,
          completedAt: nextCompletedAt,
          externalAnsweredAt: nextExternalAnsweredAt,
          lastClaimId: nextLastClaimId,
          lastErrorCode: nextLastErrorCode,
          lastErrorSummary: nextLastErrorSummary,
          updatedAt: now,
        })
        .where(
          and(
            eq(inquiryReplyJobs.id, currentJob.id),
            eq(inquiryReplyJobs.workspaceId, auth.workspace),
            eq(inquiryReplyJobs.draftVersion, expectedVersion),
            isNull(inquiryReplyJobs.claimId),
            notInArray(inquiryReplyJobs.state, ['processing', 'completed']),
          ),
        )
        .returning()
      savedJob = updatedRows[0]
    }

    if (!savedJob) {
      const [latestJob] = await tx
        .select()
        .from(inquiryReplyJobs)
        .where(
          and(
            eq(inquiryReplyJobs.inquiryId, id),
            eq(inquiryReplyJobs.workspaceId, auth.workspace),
          ),
        )
        .limit(1)
      return buildConflictResponse(latestJob ?? null, expectedVersion)
    }

    // 6. Record append-only audit/snapshot event.
    await tx.insert(inquiryReplyEvents).values({
      jobId: savedJob.id,
      inquiryId: id,
      workspaceId: auth.workspace,
      eventType,
      fromState,
      toState,
      actorType: 'staff',
      actorId: auth.user.id,
      draftVersion: nextVersion,
      snapshotRevision: eventSnapshotRevision,
      approvedBodySnapshot: eventApprovedBody,
      note: eventNote,
      metadata: eventMetadata,
      createdAt: now,
    })

    // 7. Keep `_csDraft` mirror on `inquiries.raw_data` for PR #15 backward compatibility
    // without touching original question, marketplace fields, or answered_at.
    const compatPayload = {
      text: savedJob.approvedText ?? savedJob.draftText,
      revision: `v${savedJob.draftVersion}`,
      status: savedJob.state === 'approved' ? 'approved' : 'draft',
      state: savedJob.state,
      draftVersion: savedJob.draftVersion,
      updatedAt: now.toISOString(),
      updatedBy: auth.user.id,
    }
    const syncedInquiry = await tx
      .update(inquiries)
      .set({
        ...(action === 'complete'
          ? {
              answeredAt: sql`COALESCE(${inquiries.answeredAt}, ${now.toISOString()}::timestamptz)`,
              rawData: sql`jsonb_set(
                COALESCE(${inquiries.rawData}, '{}'::jsonb) || ${JSON.stringify({
                  answeredAt: now.toISOString(),
                  originalStatus: 'completed',
                  manualCompletedAt: now.toISOString(),
                  manualCompletedBy: auth.user.id,
                  ...(text && !(typeof inquiryRow.rawData?.answer === 'string' && inquiryRow.rawData.answer.trim())
                    ? { answer: text }
                    : {}),
                })}::jsonb,
                '{_csDraft}',
                ${JSON.stringify(compatPayload)}::jsonb,
                true
              )`,
            }
          : {
              rawData: sql`jsonb_set(COALESCE(${inquiries.rawData}, '{}'::jsonb), '{_csDraft}', ${JSON.stringify(compatPayload)}::jsonb, true)`,
            }),
        updatedAt: now,
      })
      .where(
        and(
          eq(inquiries.id, id),
          eq(inquiries.userId, auth.workspace),
          isNull(inquiries.answeredAt),
        ),
      )
      .returning({ id: inquiries.id, answeredAt: inquiries.answeredAt })

    if (syncedInquiry.length === 0) {
      // An external answer arrived concurrently during the transaction!
      const [freshInquiry] = await tx
        .select({ answeredAt: inquiries.answeredAt, rawData: inquiries.rawData })
        .from(inquiries)
        .where(and(eq(inquiries.id, id), eq(inquiries.userId, auth.workspace)))
        .limit(1)
      const lockedSnapshot = buildReplySnapshot(
        freshInquiry?.answeredAt ?? now,
        freshInquiry?.rawData,
        savedJob,
      )
      return {
        status: 409,
        payload: {
          error: '판매처에서 이미 답변 완료 처리된 문의입니다. 다시 불러와 확인해주세요.',
          code: 'LOCKED_STATE',
          reply: lockedSnapshot,
          events: serializeEvents(await loadEvents()),
        },
      }
    }

    const nextSnapshot = buildReplySnapshot(
      syncedInquiry[0]?.answeredAt ?? null,
      inquiryRow.rawData,
      savedJob,
    )
    const nextEvents = serializeEvents(await loadEvents())

    let webhookPayload: OrcaInquiryWebhookPayload | undefined
    if (action === 'approve' && savedJob.state === 'approved') {
      webhookPayload = {
        event: 'inquiry.approved',
        inquiryId: inquiryRow.id,
        marketplaceId: inquiryRow.marketplaceId,
        externalInquiryId: inquiryRow.marketplaceInquiryId,
        triggeredAt: now.toISOString(),
      }
    } else if (action === 'hold' && savedJob.state === 'held') {
      const holdSummary = nextHoldReason?.trim().slice(0, 200)
      webhookPayload = {
        event: 'inquiry.held',
        inquiryId: inquiryRow.id,
        marketplaceId: inquiryRow.marketplaceId,
        externalInquiryId: inquiryRow.marketplaceInquiryId,
        triggeredAt: now.toISOString(),
        ...(holdSummary ? { holdReason: holdSummary } : {}),
      }
    }

    return {
      status: 200,
      payload: {
        reply: nextSnapshot,
        events: nextEvents,
        draft: buildBackwardCompatibleDraft(nextSnapshot),
        answeredAt: syncedInquiry[0]?.answeredAt ? syncedInquiry[0].answeredAt.toISOString() : null,
      },
      ...(webhookPayload ? { webhookPayload } : {}),
    }
    })
  } catch (error) {
    if (!isUndefinedInquiryReplyTableError(error)) {
      throw error
    }
    // Pre-migration fallback: preserve `_csDraft` save/approve + manual complete if 0072 DDL is not yet applied.
    if (action === 'complete') {
      const now = new Date()
      const rows = await db
        .update(inquiries)
        .set({
          answeredAt: sql`COALESCE(${inquiries.answeredAt}, ${now.toISOString()}::timestamptz)`,
          rawData: sql`COALESCE(${inquiries.rawData}, '{}'::jsonb) || ${JSON.stringify({
            answeredAt: now.toISOString(),
            originalStatus: 'completed',
            manualCompletedAt: now.toISOString(),
            manualCompletedBy: auth.user.id,
            ...(text ? { answer: text } : {}),
          })}::jsonb`,
          updatedAt: now,
        })
        .where(
          and(
            eq(inquiries.id, id),
            eq(inquiries.userId, auth.workspace),
            isNull(inquiries.answeredAt),
          ),
        )
        .returning({ id: inquiries.id, answeredAt: inquiries.answeredAt })
      if (!rows.length) {
        return NextResponse.json(
          { error: '이미 완료되었거나 찾을 수 없는 문의입니다.' },
          { status: 409 },
        )
      }
      const fallbackReply = buildReplySnapshot(rows[0].answeredAt, null, null)
      return NextResponse.json({
        draft: null,
        reply: fallbackReply,
        events: [],
        answeredAt: rows[0].answeredAt?.toISOString() ?? now.toISOString(),
      })
    }
    if (action !== 'save' && action !== 'approve') {
      return NextResponse.json(
        { error: '답변 상태 전환 테이블 마이그레이션(0072) 적용 후 사용할 수 있습니다.' },
        { status: 503 },
      )
    }
    const revision = typeof body?.revision === 'string' ? body.revision.trim() : ''
    const nextRevision = crypto.randomUUID()
    const nowIso = new Date().toISOString()
    const draft = {
      text,
      revision: nextRevision,
      status: (action === 'approve' ? 'approved' : 'draft') as 'draft' | 'approved',
      updatedAt: nowIso,
      updatedBy: auth.user.id,
    }
    const condition = revision
      ? sql`COALESCE(${inquiries.rawData}, '{}'::jsonb)->'_csDraft'->>'revision' = ${revision}`
      : sql`NOT (COALESCE(${inquiries.rawData}, '{}'::jsonb) ? '_csDraft')`
    const rows = await db
      .update(inquiries)
      .set({
        rawData: sql`jsonb_set(COALESCE(${inquiries.rawData}, '{}'::jsonb), '{_csDraft}', ${JSON.stringify(draft)}::jsonb, true)`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(inquiries.id, id),
          eq(inquiries.userId, auth.workspace),
          sql`${inquiries.answeredAt} IS NULL`,
          condition,
        ),
      )
      .returning({
        id: inquiries.id,
        marketplaceId: inquiries.marketplaceId,
        marketplaceInquiryId: inquiries.marketplaceInquiryId,
      })
    if (!rows.length) {
      return NextResponse.json(
        { error: '초안이 변경되었거나 이미 답변된 문의입니다. 다시 불러와 확인해주세요.' },
        { status: 409 },
      )
    }
    if (action === 'approve') {
      await notifyOrcaInquiryWebhook({
        event: 'inquiry.approved',
        inquiryId: rows[0].id,
        marketplaceId: rows[0].marketplaceId,
        externalInquiryId: rows[0].marketplaceInquiryId,
        triggeredAt: nowIso,
      })
    }
    const fallbackReply = buildReplySnapshot(null, { _csDraft: draft }, null)
    return NextResponse.json({ draft, reply: fallbackReply, events: [] })
  }

  if (outcome.status === 200 && outcome.webhookPayload) {
    await notifyOrcaInquiryWebhook(outcome.webhookPayload)
  }

  return NextResponse.json(outcome.payload, { status: outcome.status })
}
