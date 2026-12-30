import Link from 'next/link'
import { redirect } from 'next/navigation'
import type { Metadata } from 'next'
import { ClipboardList, MessageSquareText, Smartphone } from 'lucide-react'
import { CsCollectPanel } from '@/components/cs/cs-collect-panel'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canEditMenu, canUseMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getCsTickets, type CsFilters, type CsSortMode, type CsTicket } from '@/lib/cs/queries'
import { CsWorkbench, type SerializableCsTicket } from './cs-workbench'

export const metadata: Metadata = {
  title: '상품검수/CS',
}

function asString(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value
}

function serializeTicket(ticket: CsTicket): SerializableCsTicket {
  return {
    ...ticket,
    requestedAt: ticket.requestedAt.toISOString(),
    updatedAt: ticket.updatedAt.toISOString(),
    answeredAt: ticket.answeredAt ? ticket.answeredAt.toISOString() : null,
  }
}

export default async function CsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await getCurrentUser()
  if (!user) redirect('/login')

  const [workspaceUserId, access, params] = await Promise.all([
    getWorkspaceUserId(user.id),
    getUserMenuAccess(user.id, user),
    searchParams,
  ])
  const page = Number(asString(params.page) ?? '1')
  const rawSort = asString(params.sort)
  const sort: CsSortMode = rawSort === 'latest' ? 'latest' : 'open_first'

  // /cs (상품검수/CS) is strictly dedicated to return/exchange claims;
  // general customer inquiries live exclusively in /cs/inquiries.
  const filters: CsFilters = {
    source: 'claim',
    workstream: (asString(params.workstream) as CsFilters['workstream']) || 'all',
    marketplace: asString(params.marketplace),
    status: asString(params.status),
    search: asString(params.search),
    sort,
    page: Number.isFinite(page) ? page : 1,
    pageSize: 25,
  }

  const result = await getCsTickets(workspaceUserId, filters)
  const canEditClaims =
    canEditMenu(access, '/cs') || canEditMenu(access, '/orders/claims')
  const canOpenClaimsList = Boolean(access && canUseMenu(access, '/orders/claims'))
  const canOpenInquiries = Boolean(access && canUseMenu(access, '/cs/inquiries'))

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {canEditClaims && (
            <>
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
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {canOpenClaimsList && (
            <Link
              href="/orders/claims"
              className="inline-flex items-center gap-1 rounded border bg-white px-2.5 py-1 font-medium text-gray-700 hover:bg-gray-50"
            >
              <ClipboardList className="h-3.5 w-3.5" />
              클레임 관리 전체보기
            </Link>
          )}
          <Link
            href="/mobile/inspection"
            className="inline-flex items-center gap-1 rounded border bg-white px-2.5 py-1 font-medium text-gray-700 hover:bg-gray-50"
          >
            <Smartphone className="h-3.5 w-3.5" />
            모바일 상품검수
          </Link>
          {canOpenInquiries && (
            <Link
              href="/cs/inquiries"
              className="inline-flex items-center gap-1 rounded border bg-white px-2.5 py-1 font-medium text-gray-700 hover:bg-gray-50"
            >
              <MessageSquareText className="h-3.5 w-3.5" />
              일반 문의
            </Link>
          )}
        </div>
      </div>

      <CsWorkbench
        tickets={result.tickets.map(serializeTicket)}
        stats={result.stats}
        total={result.total}
        marketplaces={result.marketplaces}
        page={filters.page ?? 1}
        pageSize={filters.pageSize ?? 25}
        basePath="/cs"
        fixedSource="claim"
        title="상품검수 / CS (교환·반품 전용)"
        filters={{
          source: 'claim',
          workstream: filters.workstream ?? 'all',
          marketplace: filters.marketplace ?? '',
          status: filters.status ?? '',
          search: filters.search ?? '',
          sort,
        }}
      />
    </div>
  )
}
