'use client'

import { useTransition } from 'react'
import { RefreshCw } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import type { CnyKrwReferenceRate } from '@/lib/new-products/cny-cost'
import { calculateAppliedPurchaseExchangeRateKrw } from '@/lib/purchasing/purchase-costs'

const rateFormat = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 })

export function PurchaseExchangeRate({ reference }: { reference: CnyKrwReferenceRate }) {
  const router = useRouter()
  const [isRefreshing, startRefresh] = useTransition()
  const appliedRate = calculateAppliedPurchaseExchangeRateKrw(reference.rate)

  return (
    <div className="flex items-start justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2 sm:items-center">
      <div role="status" aria-busy={isRefreshing} className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1 text-xs">
        <p>
          <span className="text-muted-foreground">현재 조회 기준환율 </span>
          <strong className="whitespace-nowrap tabular-nums">{rateFormat.format(reference.rate)}원/元</strong>
          <span className="ml-1 text-muted-foreground">
            {reference.source === 'fallback'
              ? '(환율 조회 실패 · 임시값)'
              : reference.date ? `(고시일 ${reference.date})` : ''}
          </span>
        </p>
        <p>
          <span className="text-muted-foreground">원화 계산 적용환율 </span>
          <strong className="whitespace-nowrap tabular-nums">
            {appliedRate === null ? '—' : `${rateFormat.format(appliedRate)}원/元`}
          </strong>
          <span className="ml-1 text-muted-foreground">(기준환율 × 1.05)</span>
        </p>
        <p className="text-muted-foreground">기존 발주에 저장된 환율이 있으면 해당 환율을 우선 적용합니다.</p>
      </div>
      <Button type="button" variant="outline" size="xs" disabled={isRefreshing}
        onClick={() => startRefresh(() => router.refresh())}>
        <RefreshCw aria-hidden="true" className={isRefreshing ? 'size-3 animate-spin' : 'size-3'} />
        {isRefreshing ? '조회 중…' : '새로고침'}
      </Button>
    </div>
  )
}
