import { GET as getInquiryDetail } from '@/app/api/cs/inquiries/[id]/route'
import type { InquiryDetailData } from '@/components/cs/inquiry-draft'
import type { NextRequest } from 'next/server'
import { redirect } from 'next/navigation'
import type { Metadata } from 'next'
import { BotBatchIngestPanel } from '@/components/cs/bot-batch-ingest-panel'
import { CsCollectPanel } from '@/components/cs/cs-collect-panel'
import { ManualRegistration } from '@/components/cs/manual-registration'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canEditMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { isManualCsRegistrationPaused } from '@/lib/cs/manual-registration-config'
import { getInquiryWorkbenchData } from '@/lib/cs/inquiry-workbench-queries'
import { normalizeInquiryPageSize } from '@/lib/cs/inquiry-reply'
import type { CsFilters, CsTicket } from '@/lib/cs/queries'
import { CsWorkbench, type SerializableCsTicket } from '../cs-workbench'

export const metadata: Metadata = {
  title: '문의',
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

export default async function CsInquiriesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await getCurrentUser()
  if (!user) redirect('/login')

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const access = await getUserMenuAccess(user.id, user)
  const canEditInquiries = canEditMenu(access, '/cs/inquiries')
  const showManualRegistration = !isManualCsRegistrationPaused() && canEditInquiries
  const params = await searchParams
  const rawPage = Number(asString(params.page) ?? '1')
  const page = Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1
  const pageSize = normalizeInquiryPageSize(asString(params.pageSize))
  const workstream = (asString(params.workstream) as CsFilters['workstream']) || 'all'
  const marketplace = asString(params.marketplace) ?? ''
  const search = asString(params.search) ?? ''
  const rawHasMedia = asString(params.hasMedia)?.trim().toLowerCase()
  const hasMedia = rawHasMedia === 'true' || rawHasMedia === '1'
  const requestedInquiryId = asString(params.inquiryId)?.trim() || ''

  const result = await getInquiryWorkbenchData(workspaceUserId, {
    workstream,
    marketplace,
    replyStatus: asString(params.replyStatus),
    legacyStatus: asString(params.status),
    search,
    ...(hasMedia ? { hasMedia: true } : {}),
    sort: asString(params.sort) === 'latest' ? 'latest' : 'open_first',
    page,
    pageSize,
  })

  const matchedRequestedTicket = requestedInquiryId
    ? result.tickets.find((ticket) => ticket.id === requestedInquiryId)
    : undefined
  const firstTicket = matchedRequestedTicket ?? result.tickets[0]
  const initialDraftData = firstTicket ? await loadInitialInquiry(firstTicket.id) : null
  const initialInquiryDraft = firstTicket && initialDraftData ? { inquiryId: firstTicket.id, data: initialDraftData } : null

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <CsCollectPanel
          buttonLabel="API 문의 수집"
          runningLabel="API 수집 중..."
          scope="inquiries"
          method="api"
          lookbackDays={7}
          compact
        />
        <CsCollectPanel
          buttonLabel="RPA 문의 수집"
          runningLabel="RPA 수집 중..."
          scope="inquiries"
          method="rpa"
          lookbackDays={7}
          compact
        />
        {showManualRegistration && <ManualRegistration source="inquiry" compact />}
        {canEditInquiries && (
          <BotBatchIngestPanel
            defaultEntityType="inquiry"
            title="문의 JSON / CSV 일괄 안전 등록"
            compact
          />
        )}
      </div>
      <CsWorkbench
        tickets={result.tickets.map(serializeTicket)}
        stats={result.stats}
        total={result.total}
        marketplaces={result.marketplaces}
        page={page}
        pageSize={pageSize}
        basePath="/cs/inquiries"
        fixedSource="inquiry"
        title="문의"
        showBarcodeLookup={false}
        showInspectionTools={false}
        initialSelectedId={firstTicket?.id ?? null}
        initialInquiryDraft={initialInquiryDraft}
        inquirySummary={result.summary}
        replyStatus={result.normalizedReplyStatus}
        filters={{
          source: 'inquiry',
          workstream,
          marketplace,
          status: result.normalizedReplyStatus,
          search,
          ...(hasMedia ? { hasMedia: true } : {}),
          sort: asString(params.sort) === 'latest' ? 'latest' : 'open_first',
        }}
      />
    </div>
  )
}

async function loadInitialInquiry(id: string): Promise<InquiryDetailData | null> {
  const response = await getInquiryDetail({} as NextRequest, { params: Promise.resolve({ id }) })
  return response.ok ? await response.json() as InquiryDetailData : null
}
