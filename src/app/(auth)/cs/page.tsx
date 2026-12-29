import { GET as getInquiryDetail } from '@/app/api/cs/inquiries/[id]/route'
import type { InquiryDetailData } from '@/components/cs/inquiry-draft'
import type { NextRequest } from 'next/server'
import { redirect } from 'next/navigation'
import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canUseMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getCsTickets, type CsFilters, type CsTicket } from '@/lib/cs/queries'
import { CsWorkbench, type SerializableCsTicket } from './cs-workbench'

export const metadata: Metadata = {
  title: 'CS 작업함',
}

function asString(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value
}

function serializeTicket(ticket: CsTicket): SerializableCsTicket {
  return {
    ...ticket,
    requestedAt: ticket.requestedAt.toISOString(),
    updatedAt: ticket.updatedAt.toISOString(),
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

  const filters: CsFilters = {
    source: (asString(params.source) as CsFilters['source']) || 'all',
    workstream: (asString(params.workstream) as CsFilters['workstream']) || 'all',
    marketplace: asString(params.marketplace),
    status: asString(params.status),
    search: asString(params.search),
    page: Number.isFinite(page) ? page : 1,
    pageSize: 25,
  }

  const result = await getCsTickets(workspaceUserId, filters)
  const firstTicket = result.tickets[0]
  const initialDraftData =
    firstTicket?.source === 'inquiry' && access && canUseMenu(access, '/cs/inquiries')
      ? await loadInitialInquiry(firstTicket.id)
      : null
  const initialInquiryDraft =
    firstTicket && initialDraftData
      ? { inquiryId: firstTicket.id, data: initialDraftData }
      : null

  return (
    <CsWorkbench
      tickets={result.tickets.map(serializeTicket)}
      stats={result.stats}
      total={result.total}
      marketplaces={result.marketplaces}
      page={filters.page ?? 1}
      pageSize={filters.pageSize ?? 25}
      initialInquiryDraft={initialInquiryDraft}
      filters={{
        source: filters.source ?? 'all',
        workstream: filters.workstream ?? 'all',
        marketplace: filters.marketplace ?? '',
        status: filters.status ?? '',
        search: filters.search ?? '',
      }}
    />
  )
}

async function loadInitialInquiry(id: string): Promise<InquiryDetailData | null> {
  const response = await getInquiryDetail({} as NextRequest, { params: Promise.resolve({ id }) })
  return response.ok ? await response.json() as InquiryDetailData : null
}
