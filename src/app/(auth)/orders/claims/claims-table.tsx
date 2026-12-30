'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { ClaimWorkflowEditor } from '@/components/cs/claim-workflow-editor'
import { updateClaimStatus, updateClaimMemo } from '@/lib/orders/claims-actions'
import {
  CLAIM_MAIN_STATUS_STEPS,
  CLAIM_STATUS_LABELS,
  CLAIM_STATUS_STYLES,
  getClaimRowTransitions,
} from '@/lib/orders/claim-status'
import type { ClaimWithOrder } from '@/lib/orders/claims-queries'
import type { ClaimStatus } from '@/lib/orders/types'

interface ClaimsTableProps {
  claims: ClaimWithOrder[]
  total: number
  page: number
  pageSize: number
}

const CLAIM_TYPE_LABELS: Record<string, string> = {
  cancel: '취소',
  return: '반품',
  exchange: '교환',
}

const CLAIM_TYPE_STYLES: Record<string, string> = {
  cancel: 'bg-gray-100 text-gray-700',
  return: 'bg-amber-100 text-amber-700',
  exchange: 'bg-blue-100 text-blue-700',
}

function ClaimImageThumbnail({ url, index }: { url: string; index: number }) {
  const [failed, setFailed] = useState(false)

  if (failed) {
    return (
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        title="원본 이미지 새 탭에서 열기"
        className="inline-flex h-14 items-center rounded border border-dashed border-gray-300 bg-gray-50 px-2 text-[11px] font-medium text-blue-700 hover:bg-blue-50 hover:underline"
      >
        사진 {index + 1} 열기 ↗
      </a>
    )
  }

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title={`첨부 사진 ${index + 1} 원본 열기`}
      className="group relative block h-14 w-14 overflow-hidden rounded border border-gray-200 bg-gray-50 hover:border-blue-400"
    >
      {/* External marketplace/R2 attachment URLs come from arbitrary validated hosts */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={url}
        alt={`클레임 첨부 사진 ${index + 1}`}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="h-full w-full object-cover transition-transform group-hover:scale-105"
      />
    </a>
  )
}

function ClaimRow({ claim }: { claim: ClaimWithOrder }) {
  const initialProcessingMemo = claim.processingMemo ?? ''
  const [memo, setMemo] = useState(initialProcessingMemo)
  const [memoStatus, setMemoStatus] = useState<'idle' | 'saved' | 'error'>('idle')
  const [isPending, startTransition] = useTransition()
  const router = useRouter()
  const isCancelClaim = claim.claimType === 'cancel'
  const transitions = getClaimRowTransitions(claim.claimStatus)
  const originalReason = claim.originalReason ?? claim.reason ?? null
  const images = claim.images ?? []

  function handleStatusUpdate(status: ClaimStatus) {
    startTransition(async () => {
      await updateClaimStatus(claim.id, status)
      router.refresh()
    })
  }

  function handleMemoBlur() {
    const trimmed = memo.trim()
    if (trimmed === initialProcessingMemo.trim()) return
    startTransition(async () => {
      const res = await updateClaimMemo(claim.id, trimmed)
      setMemoStatus(res.success ? 'saved' : 'error')
      if (res.success) router.refresh()
    })
  }

  const requestedAt = new Date(claim.requestedAt).toLocaleDateString('ko-KR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })

  return (
    <tr className="border-b align-top hover:bg-gray-50">
      {/* 마켓 */}
      <td className="px-3 py-3 text-sm text-gray-700">
        {claim.marketplaceName}
        <br />
        <span className="text-xs text-gray-500">{claim.marketplaceId} · {claim.marketplaceClaimId}</span>
      </td>

      {/* 주문번호 */}
      <td className="px-3 py-3 text-sm font-mono text-gray-600 max-w-[170px] break-all">
        <div>{claim.marketplaceOrderId ?? '-'}</div>
        {!claim.orderId && (
          <span className="mt-1 inline-flex rounded bg-slate-100 px-1.5 py-0.5 font-sans text-[10px] font-medium text-slate-600">
            원주문 미연동
          </span>
        )}
      </td>

      {/* 구매자 */}
      <td className="px-3 py-3 text-sm">{claim.buyerName ?? '-'}</td>

      {/* 상품명 */}
      <td data-no-translate className="px-3 py-3 text-sm text-gray-700 max-w-[200px] break-words">
        <div>{claim.productName ?? '-'}</div>
        {claim.optionName && (
          <div className="mt-0.5 text-xs text-gray-500">{claim.optionName}</div>
        )}
      </td>

      {/* 클레임유형 */}
      <td className="px-3 py-3">
        <span
          className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
            CLAIM_TYPE_STYLES[claim.claimType] ?? 'bg-gray-100 text-gray-700'
          }`}
        >
          {CLAIM_TYPE_LABELS[claim.claimType] ?? claim.claimType}
        </span>
      </td>

      {/* 상태 */}
      <td className="px-3 py-3">
        <div className="flex flex-col items-start gap-1">
          <span
            className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
              CLAIM_STATUS_STYLES[claim.claimStatus] ?? 'bg-gray-100 text-gray-700'
            }`}
          >
            {CLAIM_STATUS_LABELS[claim.claimStatus] ?? claim.claimStatus}
          </span>
          {!isCancelClaim && (
            <div className="flex items-center gap-1 text-[10px] text-gray-400">
              {CLAIM_MAIN_STATUS_STEPS.map((step, idx) => (
                <span key={step.value} className="inline-flex items-center gap-1">
                  <span
                    className={
                      claim.claimStatus === step.value
                        ? 'font-semibold text-gray-900'
                        : ''
                    }
                  >
                    {step.label}
                  </span>
                  {idx < CLAIM_MAIN_STATUS_STEPS.length - 1 && <span>→</span>}
                </span>
              ))}
            </div>
          )}
        </div>
      </td>

      {/* 접수일 */}
      <td className="px-3 py-3 text-sm text-gray-600 whitespace-nowrap">{requestedAt}</td>

      {/* 사유 / 첨부사진 / 처리 메모 */}
      <td className="px-3 py-3 min-w-[260px] max-w-[400px]">
        <div className="space-y-2">
          {originalReason && (
            <div className="rounded border border-gray-200 bg-gray-50 px-2.5 py-1.5">
              <div className="text-[10px] font-semibold text-gray-500">고객 상세사유</div>
              <p className="mt-0.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-gray-800">
                {originalReason}
              </p>
            </div>
          )}

          {images.length > 0 && (
            <div className="space-y-1">
              <span className="inline-flex items-center rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
                첨부 사진 {images.length}장
              </span>
              <div className="flex flex-wrap gap-1.5">
                {images.map((url, idx) => (
                  <ClaimImageThumbnail key={`${claim.id}-img-${idx}`} url={url} index={idx} />
                ))}
              </div>
            </div>
          )}

          <div>
            <div className="mb-0.5 flex items-center justify-between text-[10px] font-semibold text-gray-500">
              <span>처리 메모</span>
              {memoStatus === 'saved' && <span className="text-emerald-600">저장됨</span>}
              {memoStatus === 'error' && <span className="text-rose-600">저장 실패</span>}
            </div>
            <textarea
              aria-label="처리 메모"
              value={memo}
              onChange={(e) => {
                setMemo(e.target.value)
                if (memoStatus !== 'idle') setMemoStatus('idle')
              }}
              onBlur={handleMemoBlur}
              disabled={isPending}
              rows={2}
              placeholder="처리 메모 입력 (수거 예약번호 등)..."
              className="w-full min-w-[220px] resize-y rounded border border-gray-200 px-2 py-1 text-xs text-gray-700 focus:border-blue-400 focus:outline-none disabled:opacity-50"
            />
          </div>
        </div>
      </td>

      <td className="px-3 py-3">
        <ClaimWorkflowEditor id={claim.id} workflow={claim.workflow} />
      </td>

      {/* 액션 (접수 → 진행중 → 완료 순서 + 예외 상태 별도 구분) */}
      <td className="px-3 py-3">
        {!isCancelClaim && (
          <div className="flex flex-col gap-1">
            {transitions.mainSteps.map((nextStatus) => {
              const isPrimaryNext = nextStatus === transitions.primaryNext
              const buttonTone =
                nextStatus === 'requested'
                  ? 'bg-amber-50 text-amber-800 hover:bg-amber-100'
                  : nextStatus === 'processing'
                    ? isPrimaryNext
                      ? 'bg-blue-600 text-white hover:bg-blue-700'
                      : 'bg-blue-50 text-blue-700 hover:bg-blue-100'
                    : isPrimaryNext
                      ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                      : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
              return (
                <button
                  key={nextStatus}
                  type="button"
                  onClick={() => handleStatusUpdate(nextStatus)}
                  disabled={isPending}
                  className={`whitespace-nowrap rounded px-2 py-1 text-xs font-medium disabled:opacity-50 ${buttonTone}`}
                >
                  {CLAIM_STATUS_LABELS[nextStatus]}
                </button>
              )
            })}
            <div className="mt-1 flex flex-col gap-1 border-t border-gray-100 pt-1">
              {transitions.exceptionSteps.map((exStatus) => (
                <button
                  key={exStatus}
                  type="button"
                  onClick={() => handleStatusUpdate(exStatus)}
                  disabled={isPending}
                  className={`whitespace-nowrap rounded px-2 py-1 text-[11px] font-medium disabled:opacity-50 ${
                    exStatus === 'rejected'
                      ? 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  {CLAIM_STATUS_LABELS[exStatus]}
                </button>
              ))}
            </div>
          </div>
        )}
      </td>
    </tr>
  )
}

export function ClaimsTable({ claims, total, page, pageSize }: ClaimsTableProps) {
  const router = useRouter()
  const totalPages = Math.ceil(total / pageSize)

  if (claims.length === 0) {
    return (
      <div className="rounded-lg border border-dashed py-16 text-center text-gray-400">
        클레임이 없습니다.
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="overflow-x-auto rounded-lg border">
        <table className="min-w-full text-left">
          <thead className="bg-gray-50 text-xs font-medium text-gray-500 uppercase tracking-wide">
            <tr>
              <th className="px-3 py-3">마켓</th>
              <th className="px-3 py-3">마켓 주문번호</th>
              <th className="px-3 py-3">구매자</th>
              <th className="px-3 py-3">상품명</th>
              <th className="px-3 py-3">클레임유형</th>
              <th className="px-3 py-3">상태</th>
              <th className="px-3 py-3">접수일</th>
              <th className="px-3 py-3">사유 / 사진 / 처리메모</th>
              <th className="px-3 py-3">물류 / 담당 / 몰</th>
              <th className="px-3 py-3">액션</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 bg-white">
            {claims.map((claim) => (
              <ClaimRow key={claim.id} claim={claim} />
            ))}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between text-sm text-gray-600">
          <span>
            {((page - 1) * pageSize + 1).toLocaleString('ko-KR')}–
            {Math.min(page * pageSize, total).toLocaleString('ko-KR')} / {total.toLocaleString('ko-KR')}건
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                const sp = new URLSearchParams(window.location.search)
                sp.set('page', String(page - 1))
                router.push(`/orders/claims?${sp.toString()}`)
              }}
              disabled={page <= 1}
              className="rounded border px-3 py-1 disabled:opacity-40 hover:bg-gray-50"
            >
              이전
            </button>
            <span className="px-2 py-1">
              {page} / {totalPages}
            </span>
            <button
              type="button"
              onClick={() => {
                const sp = new URLSearchParams(window.location.search)
                sp.set('page', String(page + 1))
                router.push(`/orders/claims?${sp.toString()}`)
              }}
              disabled={page >= totalPages}
              className="rounded border px-3 py-1 disabled:opacity-40 hover:bg-gray-50"
            >
              다음
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
