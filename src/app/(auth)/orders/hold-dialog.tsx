'use client'

import { useState, useTransition } from 'react'
import { holdOrderAction, releaseOrderAction } from './actions'
import { toast } from 'sonner'

interface HoldDialogProps {
  orderId: string
  isHeld: boolean
  holdReason?: string | null
  disabled?: boolean
  onChanged?: () => void
}

const QUICK_HOLD_REASONS = [
  '전화 취소 요청',
  '긴급 출고 확인 필요',
  '부분취소/합포장 확인',
  '재고 확인 필요',
] as const

/**
 * Hold/release controls for a single order (출고보류/출고차단).
 * Works on orders with or without tracking numbers prior to shipment completion.
 */
export function HoldDialog({
  orderId,
  isHeld,
  holdReason,
  disabled = false,
  onChanged,
}: HoldDialogProps) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [isPending, startTransition] = useTransition()

  const handleHold = () => {
    const trimmed = reason.trim()
    if (!trimmed) {
      toast.error('출고보류 사유를 입력해주세요')
      return
    }
    startTransition(async () => {
      const result = await holdOrderAction(orderId, trimmed)
      if (result.success) {
        toast.success('출고보류/출고차단 처리되었습니다 (물류 바코드 스캔 즉시 차단)')
        setOpen(false)
        setReason('')
        onChanged?.()
      } else {
        toast.error(result.error ?? '출고보류 처리에 실패했습니다')
      }
    })
  }

  const handleRelease = () => {
    if (!window.confirm('이 주문의 출고보류/출고차단을 해제하시겠습니까?')) return
    startTransition(async () => {
      const result = await releaseOrderAction(orderId)
      if (result.success) {
        toast.success('출고보류가 해제되었습니다')
        onChanged?.()
      } else {
        toast.error(result.error ?? '출고보류 해제에 실패했습니다')
      }
    })
  }

  if (isHeld) {
    return (
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={handleRelease}
          disabled={isPending || disabled}
          className="rounded border border-orange-300 bg-orange-50 px-2.5 py-1 text-xs font-medium text-orange-700 hover:bg-orange-100 disabled:opacity-50"
          title={holdReason ?? '보류 사유 없음'}
        >
          {isPending ? '처리중...' : '출고보류 해제'}
        </button>
      </div>
    )
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={disabled || isPending}
        className="rounded border border-red-300 bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
      >
        출고보류/출고차단
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setOpen(false)
              setReason('')
            }
          }}
        >
          <div className="w-full max-w-md rounded-lg bg-white p-6 shadow-xl">
            <h3 className="text-lg font-semibold text-red-700">출고보류 / 출고차단</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              출고보류 설정 시 운송장이 이미 출력된 주문도 물류 바코드 스캔에서 &quot;오류입니다&quot; 경고와 함께 즉시 차단됩니다.
            </p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {QUICK_HOLD_REASONS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setReason(preset)}
                  className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-100"
                >
                  {preset}
                </button>
              ))}
            </div>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="보류/차단 사유를 입력하세요 (예: 고객 전화 취소)..."
              className="mt-3 w-full rounded-md border px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-red-500"
              rows={3}
              autoFocus
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  setReason('')
                }}
                className="rounded-md border px-4 py-2 text-sm hover:bg-muted"
              >
                취소
              </button>
              <button
                type="button"
                onClick={handleHold}
                disabled={isPending || !reason.trim()}
                className="rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                {isPending ? '처리중...' : '출고보류/차단 적용'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

interface BulkHoldDialogProps {
  orderIds: string[]
  onComplete: () => void
}

/**
 * Bulk hold dialog for multiple selected orders.
 */
export function BulkHoldDialog({ orderIds, onComplete }: BulkHoldDialogProps) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [isPending, startTransition] = useTransition()

  const handleBulkHold = () => {
    if (!reason.trim()) {
      toast.error('보류 사유를 입력해주세요')
      return
    }
    startTransition(async () => {
      let success = 0
      let failed = 0
      for (const orderId of orderIds) {
        const result = await holdOrderAction(orderId, reason)
        if (result.success) success++
        else failed++
      }
      if (failed === 0) {
        toast.success(`${success}건의 주문이 출고보류/차단 처리되었습니다`)
      } else {
        toast.warning(`${success}건 성공, ${failed}건 실패`)
      }
      setOpen(false)
      setReason('')
      onComplete()
    })
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-md border border-orange-300 px-3 py-1.5 text-sm text-orange-700 hover:bg-orange-50"
      >
        일괄 출고보류
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="w-full max-w-md rounded-lg bg-white p-6 shadow-xl">
            <h3 className="text-lg font-semibold">일괄 출고보류/차단 ({orderIds.length}건)</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              선택한 {orderIds.length}건의 주문을 출고보류(스캔 차단)합니다.
            </p>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="보류 사유를 입력하세요..."
              className="mt-4 w-full rounded-md border px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary"
              rows={3}
              autoFocus
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  setReason('')
                }}
                className="rounded-md border px-4 py-2 text-sm hover:bg-muted"
              >
                취소
              </button>
              <button
                type="button"
                onClick={handleBulkHold}
                disabled={isPending || !reason.trim()}
                className="rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                {isPending ? '처리중...' : '일괄 출고보류'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
