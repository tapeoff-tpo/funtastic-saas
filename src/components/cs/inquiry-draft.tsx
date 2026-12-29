'use client'

import { useEffect, useState } from 'react'
import { inquiryPhase1HandoffStatus } from '@/lib/cs/handoff-readiness'
import {
  hasUnconfirmedPlaceholder,
  INQUIRY_REPLY_STATE_LABELS,
  type InquiryAuthorType,
  type InquiryCompletionSource,
  type InquiryReplyState,
} from '@/lib/cs/inquiry-reply'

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
  draftUpdatedAt: string | null
  approvedText: string | null
  approvedVersion: number | null
  approvedRevision: string | null
  approvedBy: string | null
  approvedAt: string | null
  holdReason: string | null
  completionSource: InquiryCompletionSource | null
  completedAt: string | null
  claimed: boolean
  lastErrorCode: string | null
  lastErrorSummary: string | null
  botDispatchEnabled: false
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
  reply?: ReplySnapshot
  events?: ReplyEvent[]
  draft: LegacyDraft | null
  answeredAt: string | null
  evidence: {
    orderId: string | null
    orderStatus: string | null
    collectedAt: string | null
    orderUpdatedAt: string | null
    marketplaceOrderId: string | null
    items: Array<{ name: string; option: string | null; quantity: number }>
    masterProducts: Array<{ sku: string; name: string; description: string | null; updatedAt: string }>
    delivery: Array<{ carrier: string; tracking: string; shippedAt: string | null; updatedAt: string }>
    history: Array<{ question: string; answeredAt: string; marketplaceId: string }>
  }
}

type PostAction = 'save' | 'approve' | 'cancel_approval' | 'return_to_draft' | 'hold'

const EVENT_TYPE_LABELS: Record<string, string> = {
  draft_saved: '임시 저장',
  bot_draft_saved: '봇 초안 저장',
  approved: '승인 (스냅샷 고정)',
  approval_cancelled: '승인 취소 (수정 전환)',
  returned_to_draft: '반려 / 초안 복귀',
  held: '보류 전환',
  external_completed: '외부 몰 답변 확인',
  processing_started: '처리중 전환',
  completed: '답변 등록 완료',
  failed: '답변 등록 실패',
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
  if (authorType === 'bot') return '봇 초안'
  if (authorType === 'external') return '외부 판매처'
  return '수기 작성'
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
  return {
    state,
    draftText: data.draft?.text ?? '',
    draftVersion: 0,
    authorType: data.answeredAt && !data.draft ? 'external' : 'manual',
    authorId: null,
    draftUpdatedAt: data.draft?.updatedAt ?? null,
    approvedText: data.draft?.status === 'approved' ? data.draft.text : null,
    approvedVersion: data.draft?.status === 'approved' ? 0 : null,
    approvedRevision: data.draft?.status === 'approved' ? data.draft.revision : null,
    approvedBy: null,
    approvedAt: data.draft?.status === 'approved' ? data.draft.updatedAt : null,
    holdReason: null,
    completionSource: data.answeredAt ? 'external' : null,
    completedAt: data.answeredAt,
    claimed: false,
    lastErrorCode: null,
    lastErrorSummary: null,
    botDispatchEnabled: false,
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
  initialData = null,
  initialInquiryId,
  onDirtyChange,
  onStateSynced,
}: {
  id: string
  initialData?: InquiryDetailData | null
  initialInquiryId?: string
  onDirtyChange: (dirty: boolean) => void
  onStateSynced?: (nextState: InquiryReplyState, nextLabel: string) => void
}) {
  const bootstrap = initialInquiryId === id && initialData?.reply && typeof initialData.canEdit === 'boolean' ? initialData : null
  const [data, setData] = useState<InquiryDetailData | null>(bootstrap)
  const [text, setText] = useState(() => bootstrap ? activeSnapshotText(deriveFallbackReply(bootstrap)) : '')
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
    if (bootstrap) return () => controller.abort()
    setData(null)
    fetch(`/api/cs/inquiries/${id}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error('근거와 초안을 불러오지 못했습니다.')
        return res.json() as Promise<InquiryDetailData>
      })
      .then((value) => {
        setData(value)
        const reply = deriveFallbackReply(value)
        setText(activeSnapshotText(reply))
        onDirtyChange(false)
      })
      .catch((e) => {
        if (e.name !== 'AbortError') setError(e.message)
      })
    return () => controller.abort()
  }, [id, onDirtyChange, bootstrap])

  const reply = data ? deriveFallbackReply(data) : null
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
    if (
      action === 'approve'
      && !window.confirm(
        '저장된 답변을 승인(등록 대기 스냅샷 고정)하시겠습니까? Phase 1에서는 외부 판매처에 자동 발송되지 않습니다.',
      )
    ) {
      return
    }
    if (
      action === 'cancel_approval'
      && !window.confirm('승인 스냅샷을 해제하고 초안 수정 상태로 되돌리시겠습니까?')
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
              ?? '다른 작업에서 버전이 변경되었습니다. 최신 본문과 비교한 뒤 다시 저장해 주세요.',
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
        throw new Error(result?.error ?? '저장하지 못했습니다.')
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
            }
          : current,
      )
      setText(nextText)
      setReasonNote('')
      setConflict(null)
      onDirtyChange(false)
      onStateSynced?.(nextReply.state, INQUIRY_REPLY_STATE_LABELS[nextReply.state])

      if (action === 'save') setNotice(`초안이 임시 저장되었습니다 (v${nextReply.draftVersion}).`)
      else if (action === 'approve') setNotice(`승인 스냅샷이 고정되었습니다 (v${nextReply.draftVersion}).`)
      else if (action === 'cancel_approval') setNotice('승인이 취소되어 초안 편집이 가능합니다.')
      else if (action === 'return_to_draft') setNotice('초안 상태로 복귀되었습니다.')
      else if (action === 'hold') setNotice('보류 상태로 전환되었습니다.')
    } catch (e) {
      setError(e instanceof Error ? e.message : '저장하지 못했습니다.')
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

      if (adoptServerText || freshLocked) {
        setText(serverText)
        onDirtyChange(false)
        setNotice(
          freshLocked
            ? `서버 최신 상태(${INQUIRY_REPLY_STATE_LABELS[freshReply.state]}, v${freshReply.draftVersion})가 잠금 상태여서 최신 본문을 불러왔습니다.`
            : `서버 최신 본문(v${freshReply.draftVersion})을 불러왔습니다.`,
        )
      } else {
        onDirtyChange(text.trim() !== serverText.trim())
        setNotice(
          `기준 버전을 서버 최신(v${freshReply.draftVersion})으로 갱신했습니다. 내 편집 본문을 확인한 뒤 임시 저장을 눌러주세요.`,
        )
      }
      onStateSynced?.(freshReply.state, INQUIRY_REPLY_STATE_LABELS[freshReply.state])
    } catch (e) {
      setError(e instanceof Error ? e.message : '최신 상태를 불러오지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  async function copyCurrentBody() {
    if (!text.trim()) return
    await navigator.clipboard.writeText(text)
    setNotice('답변 본문을 클립보드에 복사했습니다. 판매처 등록 시 직접 붙여넣어 확인하세요.')
  }

  if (!data || !reply) {
    return <p className="text-sm text-amber-800">{error || '근거와 초안을 불러오는 중...'}</p>
  }

  const hasPlaceholder = hasUnconfirmedPlaceholder(text)
  const events = data.events ?? []

  return (
    <section className="space-y-3 rounded border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-gray-950">답변 근거와 수기 답변·승인</h3>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span
            className={`inline-flex rounded-full px-2 py-0.5 font-medium ring-1 ${stateBadgeTone(
              reply.state,
            )}`}
          >
            {INQUIRY_REPLY_STATE_LABELS[reply.state]}
          </span>
          <span className="rounded bg-gray-100 px-2 py-0.5 text-gray-700">
            출처: {authorTypeLabel(reply.authorType)}
          </span>
          <span className="rounded bg-gray-100 px-2 py-0.5 font-mono text-gray-700">
            v{reply.draftVersion}
          </span>
        </div>
      </div>

      {/* Phase 1 External Dispatch Disabled Banner */}
      <div className="rounded border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs text-amber-900">
        <strong>Phase 1 운영 안내:</strong> 외부 판매처 자동 등록 및 답변봇 발송은 현재{' '}
        <strong>비활성</strong>입니다. 승인 시 사스 내부 불변 스냅샷으로 고정되며 실제 판매처 답변은 직접 등록·확인해야 합니다.
      </div>

      {/* PR #15 Evidence Summary */}
      <div className="space-y-1.5 rounded border border-gray-200 bg-gray-50/80 p-2.5 text-xs text-gray-700">
        <div className="font-semibold text-gray-900">사스 답변 참고 근거</div>
        <p>
          주문:{' '}
          {data.evidence.orderId
            ? `${data.evidence.orderStatus} (수집 ${formatDateTimeKo(data.evidence.collectedAt)}, 갱신 ${formatDateTimeKo(data.evidence.orderUpdatedAt)})`
            : '연결된 주문 없음'}
        </p>
        <p>
          수집 상품:{' '}
          {data.evidence.items.length
            ? data.evidence.items
                .map((item) => `${item.name} ${item.option ?? ''} ${item.quantity}개`)
                .join(', ')
            : '확인 불가'}
        </p>
        <p>
          품목 마스터 (주문 SKU 일치 후보):{' '}
          {data.evidence.masterProducts.length
            ? data.evidence.masterProducts
                .map(
                  (p) =>
                    `${p.sku} ${p.name}${p.description ? `: ${p.description}` : ''} (갱신 ${formatDateTimeKo(p.updatedAt)})`,
                )
                .join(' / ')
            : '일치 항목 없음'}
        </p>
        <p>
          배송 기록:{' '}
          {data.evidence.delivery.length
            ? data.evidence.delivery
                .map(
                  (d) =>
                    `${d.carrier} ${d.tracking} (출고 ${formatDateTimeKo(d.shippedAt)}, 갱신 ${formatDateTimeKo(d.updatedAt)})`,
                )
                .join(', ')
            : '사스에 기록 없음'}
        </p>
        <p>
          같은 주문의 답변 이력:{' '}
          {data.evidence.history.length
            ? data.evidence.history
                .map(
                  (h) =>
                    `${h.marketplaceId} ${formatDateTimeKo(h.answeredAt)} 문의: ${h.question}`,
                )
                .join(' / ')
            : '확인된 기록 없음'}
        </p>
        <p className="text-amber-800">
          과거 답변 본문은 저장 여부를 확인할 수 없어 표시하지 않습니다. 위 정보는 사스 기록이며 판매처 실시간 상품·배송 상태는 직접 확인하세요.
        </p>
      </div>

      {/* State-specific Alerts (Hold / Failure / Completed / Bot Draft / Approval Snapshot) */}
      {reply.state === 'held' && (
        <div className="rounded border border-orange-200 bg-orange-50 px-2.5 py-2 text-xs text-orange-900">
          <strong>보류 상태:</strong> {reply.holdReason || '기록된 보류 사유 없음'}
        </div>
      )}

      {reply.state === 'failed' && (
        <div className="rounded border border-rose-200 bg-rose-50 px-2.5 py-2 text-xs text-rose-900">
          <strong>등록 실패 기록:</strong>{' '}
          {[reply.lastErrorCode, reply.lastErrorSummary].filter(Boolean).join(' — ')
            || '상세 오류 코드 없음'}
        </div>
      )}

      {reply.authorType === 'bot' && !editorReadOnly && (
        <div className="rounded border border-sky-200 bg-sky-50 px-2.5 py-2 text-xs text-sky-900">
          봇이 생성한 초안이 불러와졌습니다. 내용을 직접 검토·수정한 뒤 임시 저장하면 수기 검토 초안으로 갱신됩니다.
        </div>
      )}

      {reply.state === 'approved' && !hardLocked && (
        <div className="rounded border border-indigo-200 bg-indigo-50 px-2.5 py-2 text-xs text-indigo-900">
          <strong>승인 불변 스냅샷 고정됨</strong> (승인 시각: {formatDateTimeKo(reply.approvedAt)}, 버전 v
          {reply.approvedVersion ?? reply.draftVersion}). 내용을 수정하려면 먼저{' '}
          <strong>승인 취소</strong> 또는 <strong>반려(초안 복귀)</strong>를 눌러 새 버전으로 전환하세요.
        </div>
      )}

      {reply.state === 'processing' && (
        <div className="rounded border border-blue-200 bg-blue-50 px-2.5 py-2 text-xs text-blue-900">
          <strong>처리중 잠금:</strong> 답변 등록 처리 중인 문의는 본문 수정 및 승인 취소가 잠겨 있습니다(읽기 전용).
        </div>
      )}

      {(reply.state === 'completed' || Boolean(data.answeredAt)) && (
        <div className="rounded border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-xs text-emerald-900">
          <strong>완료된 문의 (읽기 전용):</strong>{' '}
          {reply.completionSource === 'bot'
            ? '몰 답변 등록 완료'
            : '외부 판매처 답변 시각(answered_at) 확인 완료'}{' '}
          ({formatDateTimeKo(reply.completedAt ?? data.answeredAt)})
        </div>
      )}

      {/* 409 Optimistic Concurrency Conflict Diff Panel */}
      {conflict && (
        <div
          role="alert"
          className="space-y-2 rounded border border-red-300 bg-red-50 p-3 text-xs text-red-950"
        >
          <div className="font-semibold">
            버전 충돌 감지 (내 편집 기준 v{conflict.expectedVersion ?? 0} → 서버 최신 v
            {conflict.currentVersion}, 상태:{' '}
            {INQUIRY_REPLY_STATE_LABELS[conflict.serverState] ?? conflict.serverState})
          </div>
          <p>
            다른 담당자 또는 수집 동기화로 서버 상태가 변경되었습니다. 아래 서버 최신 본문과 현재 작성 중인 본문을 비교한 뒤 선택해 주세요.
          </p>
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
                  내 편집본 유지하고 v{conflict.currentVersion} 기준으로 갱신
                </button>
              )}
          </div>
        </div>
      )}

      {/* Meta Status Line */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-600">
        <span>
          내부 상태: <strong>{INQUIRY_REPLY_STATE_LABELS[reply.state]}</strong>
          {reply.draftUpdatedAt ? ` · 최근 저장 ${formatDateTimeKo(reply.draftUpdatedAt)}` : ''}
          {dirty ? ' · (저장되지 않은 수정 있음)' : ''}
        </span>
        {!editorReadOnly && (
          <button
            type="button"
            className="rounded border bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            disabled={busy || editorReadOnly}
            onClick={() => {
              if (
                text
                && !window.confirm(
                  '현재 편집 내용을 확인 필요 항목이 포함된 기본 초안으로 교체하시겠습니까?',
                )
              ) {
                return
              }
              const product = data.evidence.items[0]?.name
              const generated = `안녕하세요. 문의해 주셔서 감사합니다.\n${
                product ? `문의하신 ${product} 관련 내용을 확인하고 있습니다.\n` : ''
              }[확인 필요: 문의에 대한 답변을 작성해 주세요]\n감사합니다.`
              setText(generated)
              onDirtyChange(generated.trim() !== baselineText.trim())
            }}
          >
            확인 항목이 포함된 초안 만들기
          </button>
        )}
      </div>

      {/* Answer Editor / Read-Only Body */}
      <textarea
        aria-label="문의 답변 초안"
        value={text}
        readOnly={editorReadOnly}
        onChange={(e) => {
          if (editorReadOnly) return
          const nextValue = e.target.value
          setText(nextValue)
          onDirtyChange(nextValue.trim() !== baselineText.trim())
        }}
        rows={7}
        className={`w-full rounded border p-2 text-sm ${
          editorReadOnly ? 'bg-gray-50 text-gray-700' : 'bg-white text-gray-900'
        }`}
        placeholder={
          hardLocked
            ? '외부 판매처 답변 완료 또는 처리중 잠금 상태입니다 (사스 저장 답변 본문 없음).'
            : '문의 원문과 사스 근거를 확인한 뒤 답변을 작성하세요.'
        }
      />

      {/* Optional Reason Input for Hold / Return to Draft */}
      {canEdit && !hardLocked && (
        <div className="space-y-1">
          <label htmlFor={`inquiry-reason-${id}`} className="block text-xs font-medium text-gray-600">
            보류 / 반려 사유 메모 (선택)
          </label>
          <input
            id={`inquiry-reason-${id}`}
            type="text"
            value={reasonNote}
            onChange={(e) => setReasonNote(e.target.value)}
            maxLength={1000}
            placeholder="보류 또는 반려(초안 복귀) 시 참고 사유를 남길 수 있습니다."
            className="h-8 w-full rounded border bg-white px-2 text-xs text-gray-900"
          />
        </div>
      )}

      {/* Action Buttons */}
      <div className="flex flex-wrap items-center gap-2">
        {canEdit && !hardLocked && !approvalLocked && (
          <>
            <button
              type="button"
              className="rounded bg-gray-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-800 disabled:opacity-50"
              disabled={busy || !text.trim()}
              onClick={() => submit('save')}
            >
              임시 저장
            </button>
            <button
              type="button"
              className="rounded bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              disabled={
                busy
                || dirty
                || reply.state !== 'drafted'
                || !text.trim()
                || hasPlaceholder
              }
              title={
                dirty
                  ? '수정한 내용을 먼저 임시 저장해 주세요.'
                  : hasPlaceholder
                    ? '[확인 필요] 항목을 모두 작성한 뒤 승인할 수 있습니다.'
                    : reply.state !== 'drafted'
                      ? '초안을 임시 저장한 뒤 승인할 수 있습니다.'
                      : undefined
              }
              onClick={() => submit('approve')}
            >
              승인 / 등록 요청
            </button>
            {(reply.state === 'held' || reply.state === 'failed') && reply.draftText && (
              <button
                type="button"
                className="rounded border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                disabled={busy || dirty}
                title={
                  dirty
                    ? '본문을 수정한 경우 임시 저장을 눌러 초안 상태로 전환해 주세요.'
                    : undefined
                }
                onClick={() => submit('return_to_draft')}
              >
                초안 복귀
              </button>
            )}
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
              승인 취소 (수정 전환)
            </button>
            <button
              type="button"
              className="rounded border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-900 hover:bg-rose-100 disabled:opacity-50"
              disabled={busy}
              onClick={() => submit('return_to_draft')}
            >
              반려 (초안 복귀)
            </button>
            <button
              type="button"
              className="rounded border border-orange-300 bg-orange-50 px-3 py-1.5 text-xs font-medium text-orange-900 hover:bg-orange-100 disabled:opacity-50"
              disabled={busy}
              onClick={() => submit('hold')}
            >
              보류 전환
            </button>
          </>
        )}

        {text.trim() && (
          <button
            type="button"
            className="rounded border border-gray-200 bg-white px-2.5 py-1.5 text-xs text-gray-600 hover:bg-gray-50"
            onClick={copyCurrentBody}
          >
            본문 복사
          </button>
        )}
      </div>

      {!canEdit && (
        <p className="text-xs text-gray-500">
          조회 전용 계정입니다. 답변 저장·승인·보류 전환은 수정 권한이 필요합니다.
        </p>
      )}

      {hasPlaceholder && !editorReadOnly && (
        <p className="text-xs text-amber-800">
          본문에 <code>[확인 필요: ...]</code> 표시가 남아 있어 임시 저장만 가능하며 승인은 제한됩니다.
        </p>
      )}

      <p className="text-xs text-amber-800">
        담당봇 전달: {inquiryPhase1HandoffStatus(reply.state, dirty, Boolean(data.answeredAt))}
      </p>

      {notice && <p className="text-xs font-medium text-emerald-700">{notice}</p>}

      {error && (
        <p role="alert" className="text-xs font-medium text-red-700">
          {error}
        </p>
      )}

      {/* Append-only Event History */}
      {events.length > 0 && (
        <details className="rounded border border-gray-200 bg-gray-50/70 text-xs">
          <summary className="cursor-pointer px-2.5 py-1.5 font-medium text-gray-700">
            답변 상태 변경 이력 ({events.length}건)
          </summary>
          <ul className="divide-y divide-gray-200 border-t border-gray-200 px-2.5 py-1">
            {events.map((ev) => (
              <li key={ev.id} className="py-1.5 text-gray-600">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="font-medium text-gray-900">
                    {EVENT_TYPE_LABELS[ev.eventType] ?? ev.eventType} (v{ev.draftVersion})
                    {ev.snapshotRevision ? ` · rev:${ev.snapshotRevision.slice(0, 8)}` : ''}
                  </span>
                  <span className="text-[11px] text-gray-400">
                    {formatDateTimeKo(ev.createdAt)}
                  </span>
                </div>
                {ev.note && <div className="mt-0.5 text-gray-700">사유: {ev.note}</div>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
