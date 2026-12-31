import { redirect } from 'next/navigation'
import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canEditMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { isManualCsRegistrationPaused } from '@/lib/cs/manual-registration-config'
import {
  getClaims,
  type ClaimSortMode,
  type ClaimUrgentFilter,
  type ClaimWithOrder,
} from '@/lib/orders/claims-queries'
import type { ClaimType } from '@/lib/orders/types'
import {
  ClaimsControlTower,
  type SerializableClaimRow,
} from './claims-control-tower'

export const metadata: Metadata = {
  title: '클레임 관리',
}

const VALID_URGENT = new Set<ClaimUrgentFilter>([
  'issue_hold',
  'fee_dispute',
  'pickup_delayed',
  'issue_or_fee',
  'unrecalled_cancel',
])

function asString(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '')
}

function serializeClaim(claim: ClaimWithOrder): SerializableClaimRow {
  return {
    id: claim.id,
    orderId: claim.orderId,
    marketplaceId: claim.marketplaceId,
    marketplaceName: claim.marketplaceName,
    marketplaceClaimId: claim.marketplaceClaimId,
    claimType: claim.claimType,
    claimStatus: claim.claimStatus,
    reason: claim.reason,
    originalReason: claim.originalReason,
    processingMemo: claim.processingMemo,
    images: claim.images,
    media: claim.media ?? [],
    workflow: claim.workflow,
    inspection: claim.inspection,
    requestedAt: claim.requestedAt.toISOString(),
    updatedAt: claim.updatedAt.toISOString(),
    buyerName: claim.buyerName,
    recipientName: claim.recipientName,
    marketplaceOrderId: claim.marketplaceOrderId,
    productName: claim.productName,
    optionName: claim.optionName,
    sku: claim.sku ?? null,
    quantity: claim.quantity ?? 1,
    warehouseLocation: claim.warehouseLocation ?? null,
    availableStock: claim.availableStock ?? null,
    sabangnetOrderId: claim.sabangnetOrderId ?? null,
    originalTrackingNumber: claim.originalTrackingNumber ?? null,
    originalCarrier: claim.originalCarrier ?? null,
    returnTrackingNumber: claim.returnTrackingNumber ?? null,
    reshipTrackingNumber: claim.reshipTrackingNumber ?? null,
    sourceUrl: claim.sourceUrl ?? null,
    faultType: claim.faultType ?? null,
    reasonCategory: claim.reasonCategory ?? null,
    linkedRecall: claim.linkedRecall ?? null,
  }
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

  const rawClaimType = asString(params.claimType).trim()
  const claimType: ClaimType | undefined =
    rawClaimType === 'return' || rawClaimType === 'exchange' || rawClaimType === 'cancel'
      ? rawClaimType
      : undefined
  const rawUrgent = asString(params.urgent).trim() as ClaimUrgentFilter | ''
  const urgent: ClaimUrgentFilter | undefined =
    rawUrgent && VALID_URGENT.has(rawUrgent) ? rawUrgent : undefined

  // Default to active open claims (미종결 진행중 기본 노출, 완료 건 기본 숨김)
  // unless an explicit claimStatus param (completed, all, requested, processing, rejected, withdrawn) is given.
  const rawClaimStatusParam = asString(params.claimStatus).trim()
  const effectiveClaimStatus = rawClaimStatusParam || 'open'

  const marketplace = asString(params.marketplace).trim() || undefined
  const search = asString(params.search).trim() || undefined
  const sort: ClaimSortMode = asString(params.sort) === 'latest' ? 'latest' : 'open_first'
  const rawPage = Number(asString(params.page) || '1')
  const page = Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1

  const canEditClaims = canEditMenu(access, '/orders/claims')
  const showManualRegistration = !isManualCsRegistrationPaused() && canEditClaims

  const result = await getClaims(workspaceUserId, {
    claimType,
    claimStatus: effectiveClaimStatus,
    urgent,
    marketplace,
    search,
    sort,
    page,
    pageSize: 50,
  })

  return (
    <ClaimsControlTower
      claims={result.claims.map(serializeClaim)}
      total={result.total}
      page={page}
      pageSize={50}
      marketplaces={result.marketplaces}
      marketplaceCounts={result.marketplaceCounts}
      statusCounts={result.statusCounts}
      typeCounts={result.typeCounts}
      urgentCounts={result.urgentCounts}
      unrecalledCancelItems={result.unrecalledCancelItems}
      activeFilters={{
        claimType,
        claimStatus: result.normalizedClaimStatus,
        urgent,
        marketplace,
        search,
        sort,
      }}
      canEditClaims={canEditClaims}
      showManualRegistration={showManualRegistration}
    />
  )
}
