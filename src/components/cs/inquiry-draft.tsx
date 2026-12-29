'use client'

import { useEffect, useRef, useState } from 'react'
import { inquiryHandoffStatus } from '@/lib/cs/handoff-readiness'
import type { InquiryDraftDetails } from '@/lib/cs/queries'

type Data = InquiryDraftDetails

export function InquiryDraft({
  id,
  initialData,
  initialInquiryId,
  onDirtyChange,
}: {
  id: string
  initialData?: InquiryDraftDetails | null
  initialInquiryId?: string
  onDirtyChange: (dirty: boolean) => void
}) {
  const matchedInitialData =
    initialData && (initialInquiryId === undefined || initialInquiryId === id) ? initialData : null

  const [loaded, setLoaded] = useState<{ forId: string; value: Data } | null>(() =>
    matchedInitialData ? { forId: id, value: matchedInitialData } : null,
  )
  const [textState, setTextState] = useState<{ forId: string; value: string }>(() => ({
    forId: id,
    value: matchedInitialData?.draft?.text ?? '',
  }))
  const [errorState, setErrorState] = useState<{ forId: string; value: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const skipInitialFetchForIdRef = useRef<string | null>(matchedInitialData ? id : null)

  const data = loaded?.forId === id ? loaded.value : null
  const text = textState.forId === id ? textState.value : ''
  const error = errorState?.forId === id ? errorState.value : ''

  useEffect(() => {
    if (skipInitialFetchForIdRef.current === id) {
      onDirtyChange(false)
      return
    }

    skipInitialFetchForIdRef.current = null
    const controller = new AbortController()
    fetch(`/api/cs/inquiries/${id}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error('근거와 초안을 불러오지 못했습니다.')
        return res.json() as Promise<Data>
      })
      .then((value) => {
        setLoaded({ forId: id, value })
        setTextState({ forId: id, value: value.draft?.text ?? '' })
        setErrorState(null)
        onDirtyChange(false)
      })
      .catch((e) => {
        if (e.name !== 'AbortError') setErrorState({ forId: id, value: e.message })
      })
    return () => controller.abort()
  }, [id, onDirtyChange])

  useEffect(() => {
    if (text.trim() === (data?.draft?.text ?? '')) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [text, data])

  async function submit(action: 'save' | 'approve') {
    if (action === 'approve' && !window.confirm('저장된 초안을 승인하시겠습니까? 몰에는 게시되지 않습니다.')) return
    setBusy(true)
    setErrorState(null)
    try {
      const response = await fetch(`/api/cs/inquiries/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, text, revision: data?.draft?.revision ?? '' }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '저장하지 못했습니다.')
      setLoaded((current) =>
        current && current.forId === id
          ? { forId: id, value: { ...current.value, draft: result.draft } }
          : current,
      )
      setTextState({ forId: id, value: result.draft.text })
      onDirtyChange(false)
    } catch (e) {
      setErrorState({
        forId: id,
        value: e instanceof Error ? e.message : '저장하지 못했습니다.',
      })
    } finally {
      setBusy(false)
    }
  }

  if (!data) return <p className="text-sm text-amber-800">{error || '근거와 초안을 불러오는 중...'}</p>
  const dirty = text.trim() !== (data.draft?.text ?? '')
  const hasPlaceholder = /\[확인 필요[^\]]*\]/.test(text)

  return (
    <section className="space-y-2 rounded border p-3 text-sm">
      <h3 className="font-semibold">답변 근거와 초안</h3>
      <p>
        주문:{' '}
        {data.evidence.orderId
          ? `${data.evidence.orderStatus} (수집 ${data.evidence.collectedAt ?? '시각 미확인'}, 갱신 ${data.evidence.orderUpdatedAt ?? '미확인'})`
          : '연결된 주문 없음'}
      </p>
      <p>
        수집 상품:{' '}
        {data.evidence.items.length
          ? data.evidence.items.map((item) => `${item.name} ${item.option ?? ''} ${item.quantity}개`).join(', ')
          : '확인 불가'}
      </p>
      <p>
        품목 마스터 (주문 SKU와 정확히 일치한 후보):{' '}
        {data.evidence.masterProducts.length
          ? data.evidence.masterProducts
              .map((p) => `${p.sku} ${p.name}${p.description ? `: ${p.description}` : ''} (갱신 ${p.updatedAt})`)
              .join(' / ')
          : '일치 항목 없음'}
      </p>
      <p>
        배송 기록:{' '}
        {data.evidence.delivery.length
          ? data.evidence.delivery
              .map((d) => `${d.carrier} ${d.tracking} (출고 ${d.shippedAt ?? '미확인'}, 갱신 ${d.updatedAt})`)
              .join(', ')
          : '사스에 기록 없음'}
      </p>
      <p>
        같은 주문의 답변 이력:{' '}
        {data.evidence.history.length
          ? data.evidence.history.map((h) => `${h.marketplaceId} ${h.answeredAt} 문의: ${h.question}`).join(' / ')
          : '확인된 기록 없음'}
      </p>
      <p className="text-amber-800">
        과거 답변 본문은 저장 여부를 확인할 수 없어 표시하지 않습니다. 위 정보는 사스 기록이며 판매처 실시간 상품·배송 상태는 직접 확인하세요.
      </p>
      <p>
        내부 초안 상태: {data.draft ? (data.draft.status === 'approved' ? '승인됨' : '작성 중') : '미작성'}
        {dirty && data.draft ? ' (저장되지 않은 수정 있음)' : ''}
      </p>
      <button
        type="button"
        className="rounded border px-3 py-1 disabled:opacity-50"
        disabled={busy || !!data.answeredAt}
        onClick={() => {
          if (text && !window.confirm('현재 편집 내용을 확인 필요 항목이 포함된 초안으로 교체하시겠습니까?')) return
          const product = data.evidence.items[0]?.name
          const generated = `안녕하세요. 문의해 주셔서 감사합니다.\n${product ? `문의하신 ${product} 관련 내용을 확인하고 있습니다.\n` : ''}[확인 필요: 문의에 대한 답변을 작성해 주세요]\n감사합니다.`
          setTextState({ forId: id, value: generated })
          onDirtyChange(generated.trim() !== (data.draft?.text ?? ''))
        }}
      >
        확인 항목이 포함된 초안 만들기
      </button>
      <textarea
        aria-label="문의 답변 초안"
        value={text}
        onChange={(e) => {
          setTextState({ forId: id, value: e.target.value })
          onDirtyChange(e.target.value.trim() !== (data.draft?.text ?? ''))
        }}
        rows={7}
        className="w-full rounded border p-2"
        placeholder="근거를 확인한 뒤 답변을 작성하세요."
      />
      <div className="flex gap-2">
        <button
          type="button"
          className="rounded border px-3 py-1 disabled:opacity-50"
          disabled={busy || !text.trim() || !!data.answeredAt}
          onClick={() => submit('save')}
        >
          초안 저장
        </button>
        <button
          type="button"
          className="rounded border px-3 py-1 disabled:opacity-50"
          disabled={busy || dirty || !data.draft || hasPlaceholder || data.draft.status === 'approved' || !!data.answeredAt}
          onClick={() => submit('approve')}
        >
          저장된 초안 승인
        </button>
      </div>
      <p className="text-amber-800">
        담당봇 전달: {inquiryHandoffStatus(Boolean(data.answeredAt), dirty, data.draft?.status === 'approved')}. 승인은 내부 기록입니다.
      </p>
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
    </section>
  )
}
