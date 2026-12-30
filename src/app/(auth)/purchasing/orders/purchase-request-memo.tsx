'use client'

import { useRef, useState, type FormEvent } from 'react'
import { PURCHASE_URGENCY_STATUS_LABELS } from '@/lib/purchasing/purchase-urgency'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

export function PurchaseRequestMemo({ id, label, memo, productName, completed = false, urgency }: {
  id: string
  label: string
  completed?: boolean
  urgency?: { automatic: boolean; manual: boolean | null; editable: boolean }
  memo: string | null
  productName: string
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [savedMemo, setSavedMemo] = useState(memo?.trim() ?? '')
  const [draft, setDraft] = useState(savedMemo)
  const [manualUrgent, setManualUrgent] = useState(urgency?.manual ?? null)
  const [draftUrgent, setDraftUrgent] = useState(manualUrgent)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const isUrgent = manualUrgent ?? urgency?.automatic ?? false
  const statusLabel = isUrgent ? PURCHASE_URGENCY_STATUS_LABELS.urgent : label
  const memoChanged = draft.trim() !== savedMemo
  const urgencyChanged = urgency?.editable === true && draftUrgent !== manualUrgent

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const nextMemo = draft.trim()
    if ((!memoChanged && !urgencyChanged) || saving) return

    setSaving(true)
    setError('')
    try {
      const response = await fetch(`/api/purchasing/purchase-requests/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(memoChanged ? { memo: nextMemo || null } : {}),
          ...(urgencyChanged ? { manualUrgent: draftUrgent } : {}),
        }),
      })
      if (!response.ok) {
        const result = await response.json().catch(() => null)
        throw new Error(result?.error ?? '발주 정보를 저장하지 못했습니다.')
      }
      setSavedMemo(nextMemo)
      if (urgencyChanged) setManualUrgent(draftUrgent)
      dialog.current?.close()
    } catch (error) {
      setError(error instanceof Error ? error.message : '발주 정보를 저장하지 못했습니다.')
    } finally {
      setSaving(false)
    }
  }

  return <>
    <button
      type="button"
      className="cursor-pointer rounded-md hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2"
      aria-haspopup="dialog"
      aria-label={savedMemo ? `${statusLabel} (특이사항)` : urgency?.editable ? `${statusLabel} 상태 설정` : `${statusLabel} 특이사항 추가`}
      onClick={() => {
        setDraft(savedMemo)
        setDraftUrgent(manualUrgent)
        setError('')
        dialog.current?.showModal()
      }}
    >
      <Badge variant={completed && !savedMemo ? 'default' : 'secondary'}
        className={isUrgent
          ? 'border-orange-400 bg-orange-100 font-semibold text-orange-950 dark:border-orange-400 dark:bg-orange-950 dark:text-orange-200'
          : savedMemo ? 'border-amber-300 bg-amber-100 text-amber-900' : undefined}>
        {statusLabel}{savedMemo && ' (특이사항)'}
      </Badge>
    </button>
    <dialog
      ref={dialog}
      aria-label={urgency?.editable ? '발주요청 설정' : '발주 특이사항'}
      className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-lg rounded-lg border bg-background p-5 text-left text-foreground shadow-xl backdrop:bg-black/40"
      onCancel={(event) => { if (saving) event.preventDefault() }}
    >
      <form onSubmit={save} className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold">{urgency?.editable ? '발주요청 설정' : '발주 특이사항'}</h2>
          <p className="mt-1 break-words text-sm text-muted-foreground">{productName}</p>
        </div>
        {urgency?.editable && (
          <div className="space-y-1 rounded-md border p-3">
            <label className="block space-y-1 text-sm font-medium">
              <span>구매 우선순위</span>
              <select value={String(draftUrgent)} disabled={saving}
                onChange={(event) => {
                  const value = event.target.value
                  setDraftUrgent(value === 'null' ? null : value === 'true')
                }}
                className="block h-8 w-full rounded-md border bg-background px-2 text-sm">
                <option value="null">자동 판정 ({urgency.automatic ? '긴급구매' : '일반 발주요청'})</option>
                <option value="true">긴급구매</option>
                <option value="false">일반 발주요청</option>
              </select>
            </label>
          </div>
        )}
        <label className="block space-y-1 text-sm font-medium">
          <span>구매 담당자 메모</span>
          <textarea
            className="block w-full rounded-md border bg-background px-3 py-2 text-sm"
            rows={5}
            maxLength={1000}
            placeholder="구매 담당자가 확인해야 할 내용을 입력하세요."
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            disabled={saving}
          />
        </label>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={saving} onClick={() => dialog.current?.close()}>닫기</Button>
          <Button type="submit" disabled={saving || (!memoChanged && !urgencyChanged)}>{saving ? '저장 중' : '저장'}</Button>
        </div>
      </form>
    </dialog>
  </>
}
