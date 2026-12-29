import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { CsCollectPanel } from '@/components/cs/cs-collect-panel'
import { redirect } from 'next/navigation'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getClaims } from '@/lib/orders/claims-queries'
import {
  CLAIM_EXCEPTION_STATUS_STEPS,
  CLAIM_MAIN_STATUS_STEPS,
} from '@/lib/orders/claim-status'
import { ClaimsTable } from '@/app/(auth)/orders/claims/claims-table'
import type { ClaimType } from '@/lib/orders/types'

const TYPE_LABELS: Record<ClaimType, string> = {
  cancel: '취소',
  return: '반품',
  exchange: '교환',
}

export async function CsClaimPage({
  claimType,
  page,
}: {
  claimType: ClaimType
  page: number
}) {
  const user = await getCurrentUser()
  if (!user) redirect('/login')

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const { claims, total, statusCounts } = await getClaims(workspaceUserId, {
    claimType,
    page,
    pageSize: 50,
  })
  const label = TYPE_LABELS[claimType]

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{label} 관리</h1>
          <p className="mt-1 text-sm text-muted-foreground">전체 {total.toLocaleString('ko-KR')}건</p>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/cs" className="inline-flex h-9 items-center rounded-md border bg-white px-3 text-sm font-medium text-gray-700 hover:bg-gray-50">
            CS 대시보드
          </Link>
          <Link href={`/orders/claims?claimType=${claimType}`} className="inline-flex h-9 items-center rounded-md border bg-white px-3 text-sm font-medium text-gray-700 hover:bg-gray-50">
            전체 클레임
          </Link>
        </div>
      </div>

      <section aria-label={`${label} 진행 단계 현황`} className="space-y-2 rounded-lg border bg-white p-3">
        <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[1fr_auto_1fr_auto_1fr]">
          {CLAIM_MAIN_STATUS_STEPS.map((step, index) => (
            <div key={step.value} className="contents">
              <Link
                href={`/orders/claims?claimType=${claimType}&claimStatus=${step.value}`}
                className={`flex items-center justify-between rounded-md border px-3 py-2 transition-colors ${step.cardClass}`}
              >
                <span className="text-sm font-semibold">{step.label}</span>
                <span className="text-base font-bold tabular-nums">
                  {statusCounts[step.value].toLocaleString('ko-KR')}건
                </span>
              </Link>
              {index < CLAIM_MAIN_STATUS_STEPS.length - 1 && (
                <ArrowRight aria-hidden="true" className="hidden h-4 w-4 text-gray-400 sm:block" />
              )}
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-gray-500">예외·종결:</span>
          {CLAIM_EXCEPTION_STATUS_STEPS.map((step) => (
            <Link
              key={step.value}
              href={`/orders/claims?claimType=${claimType}&claimStatus=${step.value}`}
              className={`rounded-full border px-2.5 py-0.5 font-medium ${step.cardClass}`}
            >
              {step.label} {statusCounts[step.value].toLocaleString('ko-KR')}건
            </Link>
          ))}
        </div>
      </section>

      <div className="flex flex-wrap gap-2">
        <CsCollectPanel buttonLabel="API 클레임 수집" runningLabel="API 수집 중..." scope="claims" method="api" lookbackDays={7} compact />
        <CsCollectPanel buttonLabel="RPA 클레임 수집" runningLabel="RPA 수집 중..." scope="claims" method="rpa" lookbackDays={7} compact />
      </div>

      <ClaimsTable claims={claims} total={total} page={page} pageSize={50} />
    </div>
  )
}
