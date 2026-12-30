'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { ClaimType } from '@/lib/orders/types'

export function ManualRegistration({
  source,
  defaultType,
  compact = false,
}: {
  source: 'inquiry' | 'claim'
  defaultType?: ClaimType
  compact?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const router = useRouter()

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setError('')
    const form = event.currentTarget
    try {
      const response = await fetch('/api/cs/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...Object.fromEntries(new FormData(form)), source }),
      })
      const data = await response.json()
      if (!response.ok) {
        setError(data.error ?? '등록에 실패했습니다.')
        return
      }
      form.reset()
      setOpen(false)
      router.refresh()
    } catch {
      setError('등록에 실패했습니다. 다시 시도해주세요.')
    } finally {
      setPending(false)
    }
  }

  const typeOptions = source === 'claim'
    ? [['cancel', '취소'], ['exchange', '교환'], ['return', '반품']]
    : [['product', '상품문의'], ['callcenter', '고객문의'], ['online', '온라인문의']]

  const statusOptions = source === 'claim'
    ? [['requested', '접수'], ['processing', '진행중'], ['completed', '완료'], ['rejected', '반려'], ['withdrawn', '철회']]
    : [['requested', '미답변'], ['completed', '답변완료']]

  return (
    <div
      className={
        compact
          ? `${open ? 'w-full p-3' : 'px-2.5 py-1'} rounded border bg-white text-xs`
          : 'rounded border p-3 text-sm'
      }
    >
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="font-medium text-blue-700 hover:underline"
      >
        {open ? '닫기' : '수기 등록'}
      </button>
      {open && (
        <form onSubmit={submit} className="mt-3 grid gap-2 md:grid-cols-2">
          {source === 'claim' && (
            <p className="md:col-span-2 text-amber-800">
              수기 클레임은 주문에 연결되지 않으며 출고를 자동으로 차단하지 않습니다. 해당 주문의 출고 여부를 별도로 확인하세요.
            </p>
          )}
          <label>
            판매처
            <input name="marketplaceId" required maxLength={50} className="block w-full rounded border p-2" />
          </label>
          <label>
            원본번호
            <input name="referenceId" required maxLength={200} className="block w-full rounded border p-2" />
          </label>
          <label>
            주문번호{source === 'inquiry' ? ' (선택)' : ''}
            <input name="orderNumber" required={source === 'claim'} maxLength={255} className="block w-full rounded border p-2" />
          </label>
          <label>
            유형
            <select name="type" defaultValue={defaultType} className="block w-full rounded border p-2">
              {typeOptions.map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
          <label>
            상태
            <select name="status" className="block w-full rounded border p-2">
              {statusOptions.map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
          <label className="md:col-span-2">
            원문
            <textarea name="originalText" required className="block w-full rounded border p-2" />
          </label>
          {source === 'claim' && (
            <>
              <label>
                상품명 (선택)
                <input name="productName" maxLength={300} className="block w-full rounded border p-2" />
              </label>
              <label>
                처리 메모 (선택)
                <input
                  name="processingMemo"
                  maxLength={2000}
                  placeholder="예: CJ반품수거접수 완료(예약번호: ...)"
                  className="block w-full rounded border p-2"
                />
              </label>
              <label className="md:col-span-2">
                첨부 사진 URL (선택, 줄바꿈으로 구분 · http/https URL만 허용)
                <textarea
                  name="images"
                  rows={2}
                  placeholder="https://example.com/photo1.webp"
                  className="block w-full rounded border p-2 font-mono text-xs"
                />
              </label>
            </>
          )}
          {error && <p role="alert" className="text-red-600">{error}</p>}
          <button
            disabled={pending}
            className="rounded bg-blue-600 p-2 text-white disabled:opacity-50"
          >
            {pending ? '등록 중...' : '등록'}
          </button>
        </form>
      )}
    </div>
  )
}
