import { createClient } from '@/lib/auth/server'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canEditMenu } from '@/lib/auth/menu-permissions'
import { isManualCsRegistrationPaused } from '@/lib/cs/manual-registration-config'
import { BotBatchIngestPanel } from '@/components/cs/bot-batch-ingest-panel'
import { ManualRegistration } from '@/components/cs/manual-registration'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { getClaims, type ClaimSortMode } from '@/lib/orders/claims-queries'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { ClaimsTable } from './claims-table'
import type { Metadata } from 'next'
import type { ClaimType, ClaimStatus } from '@/lib/orders/types'

export const metadata: Metadata = {
  title: '클레임 관리',
}

const CLAIM_TYPE_TABS: { label: string; value: ClaimType | '' }[] = [
  { label: '전체', value: '' },
  { label: '취소', value: 'cancel' },
  { label: '반품', value: 'return' },
  { label: '교환', value: 'exchange' },
]

const CLAIM_STATUS_TABS: { label: string; value: ClaimStatus | 'open' | '' }[] = [
  { label: '전체', value: '' },
  { label: '미처리 전체', value: 'open' },
  { label: '접수', value: 'requested' },
  { label: '처리중', value: 'processing' },
  { label: '완료', value: 'completed' },
  { label: '반려', value: 'rejected' },
  { label: '철회', value: 'withdrawn' },
]

function asString(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '')
}

export default async function ClaimsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    redirect('/login')
  }

  const params = await searchParams
  const claimType = (asString(params.claimType) as ClaimType | '') || undefined
  const claimStatus = (asString(params.claimStatus) as ClaimStatus | 'open' | '') || undefined
  const marketplace = asString(params.marketplace).trim() || undefined
  const search = asString(params.search).trim() || undefined
  const sort: ClaimSortMode = asString(params.sort) === 'latest' ? 'latest' : 'open_first'
  const rawPage = Number(asString(params.page) || '1')
  const page = Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const access = await getUserMenuAccess(user.id)
  const canEditClaims = canEditMenu(access, '/orders/claims')
  const showManualRegistration = !isManualCsRegistrationPaused() && canEditClaims

  const { claims, total, marketplaces } = await getClaims(workspaceUserId, {
    claimType,
    claimStatus,
    marketplace,
    search,
    sort,
    page,
    pageSize: 50,
  })

  function filterUrl(key: string, value: string) {
    const sp = new URLSearchParams()
    if (key !== 'claimType' && claimType) sp.set('claimType', claimType)
    if (key !== 'claimStatus' && claimStatus) sp.set('claimStatus', claimStatus)
    if (key !== 'marketplace' && marketplace) sp.set('marketplace', marketplace)
    if (key !== 'search' && search) sp.set('search', search)
    if (key !== 'sort' && sort !== 'open_first') sp.set('sort', sort)
    if (value) sp.set(key, value)
    const qs = sp.toString()
    return `/orders/claims${qs ? `?${qs}` : ''}`
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">클레임 관리</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          전체 {total.toLocaleString('ko-KR')}건의 클레임
        </p>
      </div>

      {showManualRegistration && <ManualRegistration source="claim" defaultType={claimType} />}
      {canEditClaims && (
        <BotBatchIngestPanel
          defaultEntityType="claim"
          title="클레임 JSON / CSV 일괄 안전 등록"
        />
      )}

      {/* Claim type filter */}
      <div className="flex gap-2 border-b">
        {CLAIM_TYPE_TABS.map((tab) => {
          const isActive = (claimType ?? '') === tab.value
          return (
            <Link
              key={tab.value || 'all-type'}
              href={filterUrl('claimType', tab.value)}
              className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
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

      {/* Claim status filter */}
      <div className="flex gap-2 flex-wrap">
        {CLAIM_STATUS_TABS.map((tab) => {
          const isActive = (claimStatus ?? '') === tab.value
          return (
            <Link
              key={tab.value || 'all-status'}
              href={filterUrl('claimStatus', tab.value)}
              className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                isActive
                  ? 'bg-blue-600 text-white'
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              {tab.label}
            </Link>
          )
        })}
      </div>

      {/* Marketplace, sort, and search bar */}
      <form action="/orders/claims" className="grid gap-2 sm:grid-cols-[180px_150px_1fr_auto]">
        {claimType && <input type="hidden" name="claimType" value={claimType} />}
        {claimStatus && <input type="hidden" name="claimStatus" value={claimStatus} />}
        <select name="marketplace" defaultValue={marketplace ?? ''} className="h-9 rounded border bg-white px-2 text-sm">
          <option value="">전체 쇼핑몰</option>
          {marketplaces.map((m) => (
            <option key={m.value} value={m.value}>{m.label}</option>
          ))}
        </select>
        <select name="sort" defaultValue={sort} className="h-9 rounded border bg-white px-2 text-sm">
          <option value="open_first">미처리 우선</option>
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
