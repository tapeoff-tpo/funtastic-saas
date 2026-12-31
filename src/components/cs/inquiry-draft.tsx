'use client'

import { useEffect, useState } from 'react'
import {
  formatInquiryFailureMessage,
  hasUnconfirmedPlaceholder,
  INQUIRY_REPLY_STATE_LABELS,
  UNCONFIRMED_PLACEHOLDER_APPROVE_ERROR,
  type InquiryAuthorType,
  type InquiryCompletionSource,
  type InquiryReplyState,
} from '@/lib/cs/inquiry-reply'
import { isKakaoBizMarketplace, isSafeInquirySourceUrl } from '@/lib/cs/kakaobiz'
import type { LatestInquiryEvidence } from '@/lib/cs/inquiry-evidence'
import type { InquiryMediaAttachment } from '@/lib/cs/inquiry-attachments'

type LegacyDraft = {
  text: string
  revision: string
  status: 'draft' | 'approved'
  updatedAt: string
}

type ReplySnapshot = {
  state: InquiryReplyState
  draftText: string
  draftVersion: number
  authorType: InquiryAuthorType
  authorId: string | null
  botDraftBy?: string | null
  needsHumanReview?: boolean
  reviewReason?: string | null
  draftUpdatedAt: string | null
  approvedText: string | null
  approvedVersion: number | null
  approvedRevision: string | null
  approvedBy: string | null
  approvedAt: string | null
  holdReason: string | null
  completionSource: InquiryCompletionSource | null
  completedAt: string | null
  externalAnsweredAt?: string | null
  marketplaceReceiptId?: string | null
  workerId?: string | null
  claimed: boolean
  lastErrorCode: string | null
  lastErrorSummary: string | null
}

type ReplyEvent = {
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

type VersionConflictInfo = {
  expectedVersion: number | null
  currentVersion: number
  serverState: InquiryReplyState
  serverDraftText: string
  serverApprovedText: string | null
  serverUpdatedAt: string | null
}

export type InquiryDetailData = {
  canEdit?: boolean
  inquiry?: {
    id?: string
    marketplaceId?: string
    marketplaceInquiryId?: string
    question?: string
    channelName?: string | null
    sourceUrl?: string | null
    images?: string[]
    attachments?: InquiryMediaAttachment[]
    hasMedia?: boolean
    hasVideo?: boolean
    lastMediaReceivedAt?: string | null
    mediaShareRequestedAt?: string | null
    followUpMessages?: Array<{ text: string; receivedAt: string; mediaUrls?: string[] }>
  }
  reply?: ReplySnapshot
  events?: ReplyEvent[]
  draft: LegacyDraft | null
  answeredAt: string | null
  evidence: Partial<LatestInquiryEvidence> & {
    orderId: string | null
    orderStatus: string | null
    collectedAt: string | null
    orderUpdatedAt: string | null
    marketplaceOrderId: string | null
    items: Array<{
      name: string
      option: string | null
      quantity: number
      sku?: string | null
      lockedProductName?: string | null
      lockedOptionName?: string | null
      lockedQuantity?: number | null
    }>
    masterProducts: Array<{
      sku: string
      name: string
      description: string | null
      status?: string | null
      purchasingStatus?: string | null
      purchasingStatusNote?: string | null
      warehouseLocation?: string | null
      updatedAt: string
    }>
    delivery: Array<{
      carrier: string
      tracking: string
      shippedAt: string | null
      updatedAt: string
    }>
    inventory?: Array<{
      sku: string
      productName: string
      warehouseZone: string | null
      sectorCode: string | null
      optionName: string | null
      totalStock: number
      reservedStock: number
      availableStock: number
      defectiveStock: number
      updatedAt: string
    }>
  }
}

type PostAction = 'save' | 'approve' | 'cancel_approval' | 'return_to_draft' | 'hold' | 'complete'

const EVENT_TYPE_LABELS: Record<string, string> = {
  draft_saved: '임시 저장',
  bot_draft_saved: '답변봇 초안 저장',
  approved: '승인 (몰 등록 요청)',
  approval_cancelled: '승인 취소',
  returned_to_draft: '초안 복귀',
  held: '보류',
  external_completed: '판매처 답변 완료 확인',
  processing_started: '담당봇 등록 시작',
  lease_expired_reclaimed: '선점 만료 재할당',
  completed: '몰 답변 등록 완료',
  failed: '몰 답변 등록 실패',
}

function formatDateTimeKo(value: string | null | undefined): string {
  if (!value) return '-'
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return value
  return new Intl.DateTimeFormat('ko-KR', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Seoul',
  }).format(parsed)
}

function authorTypeLabel(authorType: InquiryAuthorType): string {
  if (authorType === 'bot') return '답변봇 초안'
  if (authorType === 'external') return '판매처 답변'
  return '담당자 작성'
}

function stateBadgeTone(state: InquiryReplyState): string {
  switch (state) {
    case 'completed':
      return 'bg-emerald-50 text-emerald-800 ring-emerald-200'
    case 'processing':
      return 'bg-blue-50 text-blue-800 ring-blue-200'
    case 'approved':
      return 'bg-indigo-50 text-indigo-800 ring-indigo-200'
    case 'drafted':
      return 'bg-sky-50 text-sky-800 ring-sky-200'
    case 'held':
      return 'bg-orange-50 text-orange-800 ring-orange-200'
    case 'failed':
      return 'bg-rose-50 text-rose-800 ring-rose-200'
    default:
      return 'bg-amber-50 text-amber-800 ring-amber-200'
  }
}

function deriveFallbackReply(data: InquiryDetailData): ReplySnapshot {
  if (data.reply) return data.reply
  const state: InquiryReplyState = data.answeredAt
    ? 'completed'
    : data.draft?.status === 'approved'
      ? 'approved'
      : data.draft?.text
        ? 'drafted'
        : 'pending'
  const draftText = data.draft?.text ?? ''
  return {
    state,
    draftText,
    draftVersion: 0,
    authorType: data.answeredAt && !data.draft ? 'external' : 'manual',
    authorId: null,
    botDraftBy: null,
    needsHumanReview: state !== 'completed' && hasUnconfirmedPlaceholder(draftText),
    reviewReason: null,
    draftUpdatedAt: data.draft?.updatedAt ?? null,
    approvedText: data.draft?.status === 'approved' ? data.draft.text : null,
    approvedVersion: data.draft?.status === 'approved' ? 0 : null,
    approvedRevision: data.draft?.status === 'approved' ? data.draft.revision : null,
    approvedBy: null,
    approvedAt: data.draft?.status === 'approved' ? data.draft.updatedAt : null,
    holdReason: null,
    completionSource: data.answeredAt ? 'external' : null,
    completedAt: data.answeredAt,
    externalAnsweredAt: data.answeredAt,
    marketplaceReceiptId: null,
    workerId: null,
    claimed: false,
    lastErrorCode: null,
    lastErrorSummary: null,
  }
}

function activeSnapshotText(reply: ReplySnapshot): string {
  if (reply.state === 'approved' || reply.state === 'processing' || reply.state === 'completed') {
    return reply.approvedText ?? reply.draftText
  }
  return reply.draftText
}

export function InquiryDraft({
  id,
  marketplaceId,
  channelName,
  sourceUrl,
  initialData = null,
  initialInquiryId,
  onDirtyChange,
  onStateSynced,
  onInquiryMetaLoaded,
}: {
  id: string
  marketplaceId?: string
  channelName?: string | null
  sourceUrl?: string | null
  initialData?: InquiryDetailData | null
  initialInquiryId?: string
  onDirtyChange: (dirty: boolean) => void
  onStateSynced?: (nextState: InquiryReplyState, nextLabel: string) => void
  onInquiryMetaLoaded?: (meta: {
    id: string
    question?: string
    images?: string[]
    attachments?: InquiryMediaAttachment[]
    sourceUrl?: string | null
    lastMediaReceivedAt?: string | null
    mediaShareRequestedAt?: string | null
    followUpMessages?: Array<{ text: string; receivedAt: string; mediaUrls?: string[] }>
  }) => void
}) {
  const bootstrap =
    initialInquiryId === id && initialData?.reply && typeof initialData.canEdit === 'boolean'
      ? initialData
      : null
  const [data, setData] = useState<InquiryDetailData | null>(bootstrap)
  const [text, setText] = useState(() =>
    bootstrap ? activeSnapshotText(deriveFallbackReply(bootstrap)) : '',
  )
  const [reasonNote, setReasonNote] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [conflict, setConflict] = useState<VersionConflictInfo | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setConflict(null)
    setError('')
    setNotice('')
    setReasonNote('')
    if (bootstrap) {
      if (bootstrap.inquiry) {
        onInquiryMetaLoaded?.({
          id,
          question: bootstrap.inquiry.question,
          images: bootstrap.inquiry.images,
          attachments: bootstrap.inquiry.attachments,
          sourceUrl: bootstrap.inquiry.sourceUrl,
          lastMediaReceivedAt: bootstrap.inquiry.lastMediaReceivedAt,
          mediaShareRequestedAt: bootstrap.inquiry.mediaShareRequestedAt,
          followUpMessages: bootstrap.inquiry.followUpMessages,
        })
      }
      return () => controller.abort()
    }
    setData(null)
    fetch(`/api/cs/inquiries/${id}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error('문의 상세 정보를 불러오지 못했습니다.')
        return res.json() as Promise<InquiryDetailData>
      })
      .then((value) => {
        setData(value)
        if (value.inquiry) {
          onInquiryMetaLoaded?.({
            id,
            question: value.inquiry.question,
            images: value.inquiry.images,
            attachments: value.inquiry.attachments,
            sourceUrl: value.inquiry.sourceUrl,
            lastMediaReceivedAt: value.inquiry.lastMediaReceivedAt,
            mediaShareRequestedAt: value.inquiry.mediaShareRequestedAt,
            followUpMessages: value.inquiry.followUpMessages,
          })
        }
        const reply = deriveFallbackReply(value)
        setText(activeSnapshotText(reply))
        onDirtyChange(false)
      })
      .catch((e) => {
        if (e.name !== 'AbortError') setError(e.message)
      })
    return () => controller.abort()
  }, [id, onDirtyChange, onInquiryMetaLoaded, bootstrap])

  const reply = data ? deriveFallbackReply(data) : null
  const effectiveMarketplaceId = data?.inquiry?.marketplaceId ?? marketplaceId ?? ''
  const isKakaoBiz = isKakaoBizMarketplace(effectiveMarketplaceId)
  const effectiveChannelName = data?.inquiry?.channelName ?? channelName ?? null
  const effectiveSourceUrl = isSafeInquirySourceUrl(data?.inquiry?.sourceUrl)
    ? data.inquiry.sourceUrl
    : isSafeInquirySourceUrl(sourceUrl)
      ? sourceUrl
      : null
  const approveButtonLabel = isKakaoBiz ? '승인(카톡 발송 요청)' : '승인(몰 등록 요청)'
  const baselineText = reply ? activeSnapshotText(reply) : ''
  const canEdit = data?.canEdit !== false
  const hardLocked = Boolean(
    data?.answeredAt
      || reply?.state === 'completed'
      || reply?.state === 'processing'
      || reply?.claimed,
  )
  const approvalLocked = reply?.state === 'approved'
  const editorReadOnly = !canEdit || hardLocked || approvalLocked
  const dirty = Boolean(reply && !editorReadOnly && text.trim() !== baselineText.trim())

  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  async function submit(action: PostAction) {
    if (!data || !reply) return
    if (action === 'approve' && hasUnconfirmedPlaceholder(text)) {
      setError(UNCONFIRMED_PLACEHOLDER_APPROVE_ERROR)
      return
    }
    if (
      action === 'cancel_approval'
      && !window.confirm('등록 요청을 취소하고 답변을 다시 수정하시겠습니까?')
    ) {
      return
    }
    if (
      action === 'complete'
      && !window.confirm(
        '쇼핑몰에서 이미 답변이 완료된 문의인가요? 완료 처리하면 읽기 전용으로 잠기며 등록완료로 반영됩니다.',
      )
    ) {
      return
    }

    setBusy(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch(`/api/cs/inquiries/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          text,
          reason: reasonNote,
          draftVersion: reply.draftVersion,
          revision: data.draft?.revision ?? '',
        }),
      })
      const result = await response.json().catch(() => ({}))

      if (response.status === 409) {
        if (result?.code === 'VERSION_CONFLICT' && result?.conflict) {
          setConflict(result.conflict as VersionConflictInfo)
          setError(
            result.error
              ?? '다른 작업에서 버전이 변경되었습니다. 최신 본문과 비교한 뒤 다시 진행해 주세요.',
          )
          return
        }
        if (result?.reply) {
          setData((current) =>
            current
              ? {
                  ...current,
                  reply: result.reply as ReplySnapshot,
                  events: (result.events as ReplyEvent[] | undefined) ?? current.events,
                }
              : current,
          )
        }
        throw new Error(result?.error ?? '상태 충돌이 발생했습니다. 다시 확인해 주세요.')
      }

      if (!response.ok) {
        throw new Error(result?.error ?? '처리하지 못했습니다.')
      }

      const nextReply: ReplySnapshot = result.reply
        ? (result.reply as ReplySnapshot)
        : deriveFallbackReply({ ...data, draft: result.draft ?? null })
      const nextText = activeSnapshotText(nextReply)

      setData((current) =>
        current
          ? {
              ...current,
              reply: nextReply,
              draft: (result.draft as LegacyDraft | null | undefined) ?? current.draft,
              events: (result.events as ReplyEvent[] | undefined) ?? current.events,
              answeredAt:
                (result.answeredAt as string | null | undefined)
                ?? (nextReply.state === 'completed' ? nextReply.completedAt : current.answeredAt),
            }
          : current,
      )
      setText(nextText)
      setReasonNote('')
      setConflict(null)
      onDirtyChange(false)
      onStateSynced?.(nextReply.state, INQUIRY_REPLY_STATE_LABELS[nextReply.state])

      if (action === 'approve') {
        setNotice(
          isKakaoBiz
            ? '승인되었습니다. 문자 발송봇이 해당 카카오비즈니스 채널로 답변을 발송합니다.'
            : '승인되었습니다. 담당봇이 쇼핑몰에 답변을 등록합니다.',
        )
      } else if (action === 'hold') {
        setNotice('보류 처리되었습니다.')
      } else if (action === 'complete') {
        setNotice('답변 완료 처리되었습니다.')
      } else if (action === 'save') {
        setNotice('초안이 임시 저장되었습니다.')
      } else if (action === 'cancel_approval') {
        setNotice('등록 요청이 취소되어 다시 수정할 수 있습니다.')
      } else if (action === 'return_to_draft') {
        setNotice('초안 상태로 되돌렸습니다.')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '처리하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  async function refreshFromServer(adoptServerText: boolean) {
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`/api/cs/inquiries/${id}`)
      if (!res.ok) throw new Error('최신 상태를 다시 불러오지 못했습니다.')
      const fresh = (await res.json()) as InquiryDetailData
      const freshReply = deriveFallbackReply(fresh)
      const serverText = activeSnapshotText(freshReply)
      const freshLocked = Boolean(
        fresh.answeredAt
          || freshReply.state === 'completed'
          || freshReply.state === 'processing'
          || freshReply.state === 'approved'
          || freshReply.claimed,
      )

      setData(fresh)
      setConflict(null)
      if (fresh.inquiry) {
        onInquiryMetaLoaded?.({
          id,
          question: fresh.inquiry.question,
          images: fresh.inquiry.images,
          attachments: fresh.inquiry.attachments,
          sourceUrl: fresh.inquiry.sourceUrl,
          lastMediaReceivedAt: fresh.inquiry.lastMediaReceivedAt,
          mediaShareRequestedAt: fresh.inquiry.mediaShareRequestedAt,
          followUpMessages: fresh.inquiry.followUpMessages,
        })
      }

      if (adoptServerText || freshLocked) {
        setText(serverText)
        onDirtyChange(false)
        setNotice(
          freshLocked
            ? `서버 최신 상태(${INQUIRY_REPLY_STATE_LABELS[freshReply.state]})를 불러왔습니다.`
            : '서버 최신 본문을 불러왔습니다.',
        )
      } else {
        onDirtyChange(text.trim() !== serverText.trim())
        setNotice('기준 버전을 최신으로 맞췄습니다. 내용을 확인한 뒤 승인 또는 저장해 주세요.')
      }
      onStateSynced?.(freshReply.state, INQUIRY_REPLY_STATE_LABELS[freshReply.state])
    } catch (e) {
      setError(e instanceof Error ? e.message : '최신 상태를 불러오지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  if (!data || !reply) {
    return <p className="text-sm text-gray-500">{error || '문의 상세와 초안을 불러오는 중...'}</p>
  }

  const hasPlaceholder = hasUnconfirmedPlaceholder(text)
  const needsHumanReview =
    !hardLocked && (Boolean(reply.needsHumanReview) || hasPlaceholder)
  const events = data.events ?? []
  const inventoryRows = data.evidence.inventory ?? []

  return (
    <section className="space-y-3.5 rounded-md border border-gray-200 bg-white p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <h3 className="font-semibold text-gray-950">최신 주문·배송·재고 및 답변 검수</h3>
          {needsHumanReview && (
            <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900 ring-1 ring-amber-400">
              확인 필요
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span
            className={`inline-flex rounded-full px-2 py-0.5 font-medium ring-1 ${stateBadgeTone(
              reply.state,
            )}`}
          >
            {INQUIRY_REPLY_STATE_LABELS[reply.state]}
          </span>
          <span className="rounded bg-gray-100 px-2 py-0.5 text-gray-700">
            {authorTypeLabel(reply.authorType)}
          </span>
        </div>
      </div>

      {/* Compact KakaoBusiness channel & chat link line */}
      {isKakaoBiz && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-200 bg-amber-50/60 px-2.5 py-1.5 text-xs text-gray-800">
          <div className="flex flex-wrap items-center gap-1.5">
            {effectiveChannelName && (
              <span className="inline-flex items-center rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-950 ring-1 ring-amber-300">
                [{effectiveChannelName}]
              </span>
            )}
            <span className="text-gray-700">
              승인 시 문자 발송봇이 해당 카카오비즈니스 채널로 발송합니다.
            </span>
          </div>
          {effectiveSourceUrl && (
            <a
              href={effectiveSourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex shrink-0 items-center font-medium text-indigo-700 underline underline-offset-2 hover:text-indigo-900"
            >
              채팅방 열기
            </a>
          )}
        </div>
      )}

      {/* Latest Order / Product / Delivery / Inventory Summary (NO past answers) */}
      <div className="space-y-1.5 rounded-md border border-gray-200 bg-gray-50/80 p-3 text-xs leading-relaxed text-gray-700">
        <div className="font-semibold text-gray-900">최신 주문·배송·재고 요약</div>
        <p>
          주문:{' '}
          {data.evidence.orderId
            ? `${data.evidence.orderStatus ?? '-'}${
                data.evidence.order?.marketplaceStatus
                  ? ` (${data.evidence.order.marketplaceStatus})`
                  : ''
              } · 갱신 ${formatDateTimeKo(data.evidence.orderUpdatedAt ?? data.evidence.collectedAt)}`
            : '연결된 주문 없음'}
        </p>
        <p>
          주문 상품:{' '}
          {data.evidence.items.length
            ? data.evidence.items
                .map((item) => {
                  const name = item.lockedProductName ?? item.name
                  const option = item.lockedOptionName ?? item.option
                  const qty = item.lockedQuantity ?? item.quantity
                  return `${name}${option ? ` (${option})` : ''} ${qty}개${item.sku ? ` [${item.sku}]` : ''}`
                })
                .join(', ')
            : '연결된 주문 상품 없음'}
        </p>
        {data.evidence.masterProducts.length > 0 && (
          <p>
            상품 정보:{' '}
            {data.evidence.masterProducts
              .map(
                (p) =>
                  `${p.sku} ${p.name}${p.purchasingStatus ? ` (${p.purchasingStatus})` : ''}${
                    p.description ? ` - ${p.description}` : ''
                  }`,
              )
              .join(' / ')}
          </p>
        )}
        <p>
          배송 정보:{' '}
          {data.evidence.delivery.length
            ? data.evidence.delivery
                .map(
                  (d) =>
                    `${d.carrier} ${d.tracking}${d.shippedAt ? ` (출고 ${formatDateTimeKo(d.shippedAt)})` : ''}`,
                )
                .join(', ')
            : '등록된 송장 없음'}
        </p>
        <p>
          재고 현황:{' '}
          {inventoryRows.length
            ? inventoryRows
                .map(
                  (inv) =>
                    `${inv.sku}${inv.warehouseZone ? `(${inv.warehouseZone})` : ''}: 가용 ${inv.availableStock}개 / 총 ${inv.totalStock}개`,
                )
                .join(' · ')
            : '조회된 재고 정보 없음'}
        </p>
      </div>

      {/* Human Review Callout */}
      {needsHumanReview && (
        <div
          role="status"
          className="rounded border border-amber-300 bg-amber-50 px-2.5 py-2 text-xs text-amber-950"
        >
          <strong>[확인 필요]</strong>{' '}
          {reply.reviewReason || '답변 본문의 확인 필요 항목을 검토·수정한 뒤 승인해 주세요.'}
        </div>
      )}

      {/* State Alerts */}
      {reply.state === 'held' && (
        <div className="rounded border border-orange-200 bg-orange-50 px-2.5 py-2 text-xs text-orange-900">
          <strong>보류됨:</strong> {reply.holdReason || '보류 사유 없음'}
        </div>
      )}

      {reply.state === 'failed' && (
        <div
          role="alert"
          className="rounded border border-rose-300 bg-rose-50 px-2.5 py-2 text-xs text-rose-950"
        >
          <strong>{isKakaoBiz ? '카톡 발송 실패:' : '몰 등록 실패:'}</strong>{' '}
          {formatInquiryFailureMessage(reply.lastErrorCode, reply.lastErrorSummary)}
          <div className="mt-1 text-[11px] text-rose-800">
            답변을 수정한 뒤 <strong>{approveButtonLabel}</strong>을 다시 누르거나 <strong>보류</strong>할 수 있습니다.
          </div>
        </div>
      )}

      {reply.state === 'approved' && !hardLocked && (
        <div className="rounded border border-indigo-200 bg-indigo-50 px-2.5 py-2 text-xs text-indigo-900">
          <strong>등록대기:</strong> 승인 완료 ({formatDateTimeKo(reply.approvedAt)}).{' '}
          {isKakaoBiz
            ? '문자 발송봇이 해당 카카오비즈니스 채널로 순차 발송합니다.'
            : '쇼핑몰 담당봇이 순차적으로 답변을 등록합니다.'}
        </div>
      )}

      {reply.state === 'processing' && (
        <div className="rounded border border-blue-200 bg-blue-50 px-2.5 py-2 text-xs text-blue-900">
          <strong>처리중:</strong>{' '}
          {isKakaoBiz
            ? '문자 발송봇이 해당 카카오비즈니스 채널로 답변을 발송하고 있습니다. 완료될 때까지 수정할 수 없습니다.'
            : '담당봇이 쇼핑몰에 답변을 등록하고 있습니다. 완료될 때까지 수정할 수 없습니다.'}
        </div>
      )}

      {(reply.state === 'completed' || Boolean(data.answeredAt)) && (
        <div className="rounded border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-xs text-emerald-900">
          <strong>등록완료:</strong>{' '}
          {reply.completionSource === 'bot'
            ? isKakaoBiz
              ? '카카오비즈니스 답변 발송이 완료되었습니다.'
              : '쇼핑몰 답변 등록이 완료되었습니다.'
            : '판매처 답변 완료가 확인되었습니다.'}{' '}
          ({formatDateTimeKo(reply.externalAnsweredAt ?? reply.completedAt ?? data.answeredAt)})
        </div>
      )}

      {/* 409 Optimistic Concurrency Conflict Diff Panel */}
      {conflict && (
        <div
          role="alert"
          className="space-y-2 rounded border border-red-300 bg-red-50 p-3 text-xs text-red-950"
        >
          <div className="font-semibold">
            다른 작업과 수정 충돌이 발생했습니다 (최신 상태:{' '}
            {INQUIRY_REPLY_STATE_LABELS[conflict.serverState] ?? conflict.serverState})
          </div>
          <div className="rounded border border-red-200 bg-white p-2">
            <div className="mb-1 font-medium text-gray-700">
              서버 최신 본문 ({formatDateTimeKo(conflict.serverUpdatedAt)})
            </div>
            <pre className="max-h-32 overflow-auto whitespace-pre-wrap font-sans text-gray-900">
              {(conflict.serverApprovedText ?? conflict.serverDraftText) || '(비어 있음)'}
            </pre>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => refreshFromServer(true)}
              className="rounded border border-red-300 bg-white px-2.5 py-1 font-medium text-red-900 hover:bg-red-100 disabled:opacity-50"
            >
              서버 최신 본문 불러오기
            </button>
            {conflict.serverState !== 'completed'
              && conflict.serverState !== 'processing'
              && conflict.serverState !== 'approved' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => refreshFromServer(false)}
                  className="rounded bg-red-700 px-2.5 py-1 font-medium text-white hover:bg-red-800 disabled:opacity-50"
                >
                  내 편집본 유지하고 최신 기준으로 맞추기
                </button>
              )}
          </div>
        </div>
      )}

      {/* Draft Editor */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-xs text-gray-600">
          <label htmlFor={`inquiry-draft-${id}`} className="font-medium text-gray-800">
            답변 초안
          </label>
          <span>
            {reply.draftUpdatedAt ? `최근 수정 ${formatDateTimeKo(reply.draftUpdatedAt)}` : ''}
            {dirty ? ' · 수정 중' : ''}
          </span>
        </div>
        <textarea
          id={`inquiry-draft-${id}`}
          aria-label="문의 답변 초안"
          value={text}
          readOnly={editorReadOnly}
          onChange={(e) => {
            if (editorReadOnly) return
            const nextValue = e.target.value
            setText(nextValue)
            onDirtyChange(nextValue.trim() !== baselineText.trim())
          }}
          rows={9}
          className={`min-h-[220px] w-full resize-y rounded-md border p-3 text-sm leading-relaxed ${
            editorReadOnly
              ? 'bg-gray-50 text-gray-700'
              : needsHumanReview
                ? 'border-amber-300 bg-white text-gray-900'
                : 'bg-white text-gray-900'
          }`}
          placeholder={
            hardLocked
              ? '답변 등록이 진행 중이거나 완료된 문의입니다.'
              : `답변 초안을 확인·수정한 뒤 ${approveButtonLabel}을 눌러주세요.`
          }
        />
      </div>

      {/* Compact Optional Hold Reason */}
      {canEdit && !hardLocked && (
        <input
          id={`inquiry-reason-${id}`}
          aria-label="보류 사유 메모"
          type="text"
          value={reasonNote}
          onChange={(e) => setReasonNote(e.target.value)}
          maxLength={1000}
          placeholder="보류 사유 메모 (선택)"
          className="h-8 w-full rounded border bg-white px-2 text-xs text-gray-900"
        />
      )}

      {/* Simplified Core Actions */}
      <div className="flex flex-wrap items-center gap-2">
        {canEdit && !hardLocked && !approvalLocked && (
          <>
            <button
              type="button"
              className="rounded bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              disabled={busy || !text.trim() || hasPlaceholder}
              title={
                hasPlaceholder
                  ? UNCONFIRMED_PLACEHOLDER_APPROVE_ERROR
                  : !text.trim()
                    ? '답변 내용을 입력해주세요.'
                    : undefined
              }
              onClick={() => submit('approve')}
            >
              {approveButtonLabel}
            </button>
            {reply.state !== 'held' && (
              <button
                type="button"
                className="rounded border border-orange-300 bg-orange-50 px-3 py-1.5 text-xs font-medium text-orange-900 hover:bg-orange-100 disabled:opacity-50"
                disabled={busy}
                onClick={() => submit('hold')}
              >
                보류
              </button>
            )}
            <button
              type="button"
              className="rounded border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
              disabled={busy}
              title="쇼핑몰에서 직접 답변을 완료한 문의일 때 완료 처리합니다."
              onClick={() => submit('complete')}
            >
              완료 처리
            </button>
            <button
              type="button"
              className="ml-auto rounded border border-gray-200 bg-white px-2.5 py-1.5 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-50"
              disabled={busy || !text.trim() || (!dirty && reply.state === 'drafted')}
              onClick={() => submit('save')}
            >
              임시 저장
            </button>
          </>
        )}

        {canEdit && !hardLocked && approvalLocked && (
          <>
            <button
              type="button"
              className="rounded border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50"
              disabled={busy}
              onClick={() => submit('cancel_approval')}
            >
              승인 취소
            </button>
            <button
              type="button"
              className="rounded border border-orange-300 bg-orange-50 px-3 py-1.5 text-xs font-medium text-orange-900 hover:bg-orange-100 disabled:opacity-50"
              disabled={busy}
              onClick={() => submit('hold')}
            >
              보류
            </button>
            <button
              type="button"
              className="ml-auto rounded border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
              disabled={busy}
              title="쇼핑몰에서 이미 답변이 완료된 문의일 때 완료 처리합니다."
              onClick={() => submit('complete')}
            >
              완료 처리
            </button>
          </>
        )}
      </div>

      {!canEdit && (
        <p className="text-xs text-gray-500">
          조회 전용 계정입니다. 승인·보류 처리는 수정 권한이 필요합니다.
        </p>
      )}

      {hasPlaceholder && !editorReadOnly && (
        <p role="alert" className="text-xs font-medium text-amber-800">
          {UNCONFIRMED_PLACEHOLDER_APPROVE_ERROR}
        </p>
      )}

      {notice && <p className="text-xs font-medium text-emerald-700">{notice}</p>}

      {error && (
        <p role="alert" className="text-xs font-medium text-red-700">
          {error}
        </p>
      )}

      {/* Collapsible Event History */}
      {events.length > 0 && (
        <details className="rounded border border-gray-200 bg-gray-50/70 text-xs">
          <summary className="cursor-pointer px-2.5 py-1.5 font-medium text-gray-700">
            처리 이력 ({events.length}건)
          </summary>
          <ul className="divide-y divide-gray-200 border-t border-gray-200 px-2.5 py-1">
            {events.map((ev) => (
              <li key={ev.id} className="py-1.5 text-gray-600">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="font-medium text-gray-900">
                    {EVENT_TYPE_LABELS[ev.eventType] ?? ev.eventType}
                  </span>
                  <span className="text-[11px] text-gray-400">
                    {formatDateTimeKo(ev.createdAt)}
                  </span>
                </div>
                {ev.note && <div className="mt-0.5 text-gray-700">{ev.note}</div>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
