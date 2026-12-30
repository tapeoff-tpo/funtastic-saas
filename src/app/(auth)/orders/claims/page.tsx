import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canEditMenu } from '@/lib/auth/menu-permissions'
import { isManualCsRegistrationPaused } from '@/lib/cs/manual-registration-config'
import { BotBatchIngestPanel } from '@/components/cs/bot-batch-ingest-panel'
import { CsCollectPanel } from '@/components/cs/cs-collect-panel'
import { ManualRegistration } from '@/components/cs/manual-registration'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { getClaims, type ClaimSortMode } from '@/lib/orders/claims-queries'
import {
  CLAIM_EXCEPTION_STATUS_STEPS,
  CLAIM_MAIN_STATUS_STEPS,
} from '@/lib/orders/claim-status'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { ClaimsTable } from './claims-table'
import type { Metadata } from 'next'
import type { ClaimType } from '@/lib/orders/types'

export const metadata: Metadata = {
  title: '클레임 관리',
}

const CLAIM_TYPE_TABS: { label: string; value: ClaimType | '' }[] = [
  { label: '전체', value: '' },
  { label: '반품', value: 'return' },
  { label: '교환', value: 'exchange' },
  { label: '취소', value: 'cancel' },
]

function asString(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '')
}

export default async function ClaimsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await getCurrentUser()

  if (!user) {
    redirect('/login')
  }

  const [params, workspaceUserId, access] = await Promise.all([
    searchParams,
    getWorkspaceUserId(user.id),
    getUserMenuAccess(user.id, user),
  ])
  const claimType = (asString(params.claimType) as ClaimType | '') || undefined
  const rawClaimStatus = asString(params.claimStatus) || undefined
  const marketplace = asString(params.marketplace).trim() || undefined
  const search = asString(params.search).trim() || undefined
  const sort: ClaimSortMode = asString(params.sort) === 'latest' ? 'latest' : 'open_first'
  const rawPage = Number(asString(params.page) || '1')
  const page = Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1

  const canEditClaims = canEditMenu(access, '/orders/claims')
  const showManualRegistration = !isManualCsRegistrationPaused() && canEditClaims

  const { claims, total, marketplaces, statusCounts, normalizedClaimStatus } = await getClaims(
    workspaceUserId,
    {
      claimType,
      claimStatus: rawClaimStatus,
      marketplace,
      search,
      sort,
      page,
      pageSize: 50,
    },
  )

  function filterUrl(key: string, value: string) {
    const sp = new URLSearchParams()
    if (key !== 'claimType' && claimType) sp.set('claimType', claimType)
    if (key !== 'claimStatus' && normalizedClaimStatus) sp.set('claimStatus', normalizedClaimStatus)
    if (key !== 'marketplace' && marketplace) sp.set('marketplace', marketplace)
    if (key !== 'search' && search) sp.set('search', search)
    if (key !== 'sort' && sort !== 'open_first') sp.set('sort', sort)
    if (value) sp.set(key, value)
    const qs = sp.toString()
    return `/orders/claims${qs ? `?${qs}` : ''}`
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">클레임 관리</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            조회 {total.toLocaleString('ko-KR')}건 (전체 {statusCounts.total.toLocaleString('ko-KR')}건)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Link
            href="/cs"
            className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-3 py-1.5 font-medium text-blue-800 hover:bg-blue-100"
          >
            상품검수/CS에서 실물 검수하기
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
          <Link
            href="/cs/inquiries"
            className="inline-flex items-center gap-1 rounded-md border bg-white px-3 py-1.5 font-medium text-gray-700 hover:bg-gray-50"
          >
            일반 문의
          </Link>
        </div>
      </div>

      {/* Claim type tabs */}
      <div className="flex gap-2 border-b">
        {CLAIM_TYPE_TABS.map((tab) => {
          const isActive = (claimType ?? '') === tab.value
          return (
            <Link
              key={tab.value || 'all-type'}
              href={filterUrl('claimType', tab.value)}
              className={`border-b-2 px-4 py-2 text-sm font-medium transition-colors ${
                isActive
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 hover:text-gray-700'
              }`}
            >
              {tab.label}
            </Link>
          )
        })}
      </div>

      {/* Main 3-step progression: 접수 → 진행중 → 완료 + separate exception states (반려 · 철회) */}
      <section aria-label="반품·교환 진행 단계별 현황" className="space-y-3 rounded-lg border bg-white p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <Link
              href={filterUrl('claimStatus', '')}
              aria-current={normalizedClaimStatus === '' ? 'true' : undefined}
              className={`rounded-full px-3 py-1 font-medium transition-colors ${
                normalizedClaimStatus === ''
                  ? 'bg-gray-900 text-white'
                  : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
              }`}
            >
              전체 {statusCounts.total.toLocaleString('ko-KR')}건
            </Link>
            <Link
              href={filterUrl('claimStatus', 'open')}
              aria-current={normalizedClaimStatus === 'open' ? 'true' : undefined}
              className={`rounded-full px-3 py-1 font-medium transition-colors ${
                normalizedClaimStatus === 'open'
                  ? 'bg-amber-600 text-white'
                  : 'bg-amber-50 text-amber-800 hover:bg-amber-100'
              }`}
            >
              진행 필요(접수+진행중) {statusCounts.open.toLocaleString('ko-KR')}건
            </Link>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs" aria-label="예외·종결 상태">
            <span className="text-[11px] font-medium text-gray-500">예외·종결:</span>
            {CLAIM_EXCEPTION_STATUS_STEPS.map((step) => {
              const isActive = normalizedClaimStatus === step.value
              const stepCount = statusCounts[step.value]
              return (
                <Link
                  key={step.value}
                  href={filterUrl('claimStatus', step.value)}
                  aria-current={isActive ? 'true' : undefined}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 font-medium transition-colors ${
                    isActive ? step.activeClass : step.cardClass
                  }`}
                >
                  <span>{step.label}</span>
                  <span>{stepCount.toLocaleString('ko-KR')}</span>
                </Link>
              )
            })}
          </div>
        </div>

        {/* Ordered 3-step main flow */}
        <div
          aria-label="클레임 기본 진행 순서"
          className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[1fr_auto_1fr_auto_1fr]"
        >
          {CLAIM_MAIN_STATUS_STEPS.map((step, index) => {
            const isActive = normalizedClaimStatus === step.value
            const stepCount = statusCounts[step.value]
            return (
              <div key={step.value} className="contents">
                <Link
                  href={filterUrl('claimStatus', step.value)}
                  aria-current={isActive ? 'true' : undefined}
                  className={`flex items-center justify-between rounded-md border px-3.5 py-2.5 transition-colors ${
                    isActive ? step.activeClass : step.cardClass
                  }`}
                >
                  <div>
                    <div className="text-sm font-semibold">{step.label}</div>
                    <div className={`text-[11px] ${isActive ? 'opacity-90' : 'text-gray-600'}`}>
                      {step.description}
                    </div>
                  </div>
                  <div className="text-lg font-bold tabular-nums">
                    {stepCount.toLocaleString('ko-KR')}
                    <span className="ml-0.5 text-xs font-medium">건</span>
                  </div>
                </Link>
                {index < CLAIM_MAIN_STATUS_STEPS.length - 1 && (
                  <ArrowRight
                    aria-hidden="true"
                    className="hidden h-4 w-4 text-gray-400 sm:block"
                  />
                )}
              </div>
            )
          })}
        </div>
      </section>

      {canEditClaims && (
        <div className="flex flex-wrap items-center gap-2">
          <CsCollectPanel
            buttonLabel="API 클레임 수집"
            runningLabel="API 수집 중..."
            scope="claims"
            method="api"
            lookbackDays={7}
            compact
          />
          <CsCollectPanel
            buttonLabel="RPA 클레임 수집"
            runningLabel="RPA 수집 중..."
            scope="claims"
            method="rpa"
            lookbackDays={7}
            compact
          />
        </div>
      )}

      {showManualRegistration && <ManualRegistration source="claim" defaultType={claimType} />}
      {canEditClaims && (
        <BotBatchIngestPanel
          defaultEntityType="claim"
          title="클레임 JSON / CSV 일괄 안전 등록"
        />
      )}

      {/* Marketplace, sort, and search bar */}
      <form action="/orders/claims" className="grid gap-2 sm:grid-cols-[180px_150px_1fr_auto]">
        {claimType && <input type="hidden" name="claimType" value={claimType} />}
        {normalizedClaimStatus && (
          <input type="hidden" name="claimStatus" value={normalizedClaimStatus} />
        )}
        <select name="marketplace" defaultValue={marketplace ?? ''} className="h-9 rounded border bg-white px-2 text-sm">
          <option value="">전체 쇼핑몰</option>
          {marketplaces.map((m) => (
            <option key={m.value} value={m.value}>{m.label}</option>
          ))}
        </select>
        <select name="sort" defaultValue={sort} className="h-9 rounded border bg-white px-2 text-sm">
          <option value="open_first">접수→진행중→완료 순</option>
          <option value="latest">최신순</option>
        </select>
        <input
          type="text"
          name="search"
          defaultValue={search ?? ''}
          placeholder="클레임번호, 주문번호, 구매자, 상품명, 사유 검색"
          className="h-9 rounded border bg-white px-3 text-sm"
        />
        <button
          type="submit"
          className="h-9 rounded bg-gray-900 px-4 text-sm font-medium text-white hover:bg-gray-800"
        >
          검색
        </button>
      </form>

      {/* Claims table */}
      <ClaimsTable claims={claims} total={total} page={page} pageSize={50} />
    </div>
  )
}
