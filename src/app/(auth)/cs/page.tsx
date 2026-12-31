import { redirect } from 'next/navigation'
import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canEditMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { isManualCsRegistrationPaused } from '@/lib/cs/manual-registration-config'
import { getClaims, type ClaimWithOrder } from '@/lib/orders/claims-queries'
import {
  listOfficeWaybillRecalls,
  type OfficeRecallHubItem,
} from '@/lib/shipping/office-recall-hub'
import { resolveClaimSourceUrl, type LinkedRecallSummary } from '@/lib/cs/claims-presentation'
import {
  WarehouseCsWorkstation,
  type SerializableWarehouseClaimItem,
} from './warehouse-cs-workstation'

export const metadata: Metadata = {
  title: '상품검수/CS',
}

function asString(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '')
}

function recallToSummary(r: OfficeRecallHubItem): LinkedRecallSummary {
  return {
    id: r.id,
    trackingNumber: r.trackingNumber,
    warehouseInspectionStatus: r.warehouseInspectionStatus,
    warehouseInspectedAt: r.warehouseInspectedAt,
    warehouseInspectedByLabel: r.warehouseInspectedByLabel,
    warehouseIssueTags: r.warehouseIssueTags,
    warehouseMemo: r.warehouseMemo,
    warehouseMediaUrls: r.warehouseMediaUrls,
    restockEligible: r.restockEligible,
    siteProcessStatus: r.siteProcessStatus,
    siteProcessedAt: r.siteProcessedAt,
    siteProcessNote: r.siteProcessNote,
    sabangnetClaimStatus: r.sabangnetClaimStatus,
    sabangnetClaimProcessedAt: r.sabangnetClaimProcessedAt,
    restockStatus: r.restockStatus,
    exchangeReturnStatus: r.exchangeReturnStatus,
    customerMedia: r.customerMedia,
  }
}

function claimToWorkstationItem(claim: ClaimWithOrder): SerializableWarehouseClaimItem {
  return {
    key: `claim:${claim.id}`,
    claimId: claim.id,
    recallId: claim.linkedRecall?.id ?? null,
    orderId: claim.orderId,
    claimType: claim.claimType === 'exchange' ? 'exchange' : 'return',
    claimStatus: claim.claimStatus,
    marketplaceId: claim.marketplaceId,
    marketplaceName: claim.marketplaceName,
    marketplaceClaimId: claim.marketplaceClaimId,
    marketplaceOrderId: claim.marketplaceOrderId,
    sabangnetOrderId: claim.sabangnetOrderId ?? null,
    productName: claim.productName,
    optionName: claim.optionName,
    sku: claim.sku ?? null,
    quantity: claim.quantity ?? 1,
    warehouseLocation: claim.warehouseLocation ?? null,
    availableStock: claim.availableStock ?? null,
    originalTrackingNumber: claim.originalTrackingNumber ?? null,
    originalCarrier: claim.originalCarrier ?? null,
    returnTrackingNumber: claim.returnTrackingNumber ?? null,
    reshipTrackingNumber: claim.reshipTrackingNumber ?? null,
    buyerName: claim.buyerName,
    recipientName: claim.recipientName,
    reason: claim.reason,
    originalReason: claim.originalReason,
    processingMemo: claim.processingMemo,
    faultType: claim.faultType ?? null,
    reasonCategory: claim.reasonCategory ?? null,
    sourceUrl: claim.sourceUrl ?? null,
    requestedAt: claim.requestedAt.toISOString(),
    updatedAt: claim.updatedAt.toISOString(),
    images: claim.images,
    media: claim.media ?? [],
    inspection: claim.inspection,
    workflow: claim.workflow,
    linkedRecall: claim.linkedRecall ?? null,
  }
}

function standaloneRecallToWorkstationItem(r: OfficeRecallHubItem): SerializableWarehouseClaimItem {
  const first = r.items[0]
  return {
    key: `recall:${r.id}`,
    claimId: r.linkedClaimId ?? null,
    recallId: r.id,
    orderId: r.orderId ?? null,
    claimType: r.claimType === 'exchange' ? 'exchange' : 'return',
    claimStatus: r.exchangeReturnStatus === 'completed' ? 'completed' : 'processing',
    marketplaceId: r.marketplaceId ?? 'external',
    marketplaceName: r.marketplaceName,
    marketplaceClaimId: null,
    marketplaceOrderId: r.marketplaceOrderId ?? null,
    sabangnetOrderId: r.sabangnetOrderId ?? null,
    productName: first?.productName ?? r.classificationReason,
    optionName: first?.optionName ?? null,
    sku: first?.sku ?? null,
    quantity: first?.quantity ?? 1,
    warehouseLocation: r.warehouseLocation ?? first?.warehouseLocation ?? null,
    availableStock: first?.availableStock ?? null,
    originalTrackingNumber: null,
    originalCarrier: null,
    returnTrackingNumber: r.trackingNumber,
    reshipTrackingNumber: null,
    buyerName: null,
    recipientName: null,
    reason: r.customerClaimReason ?? r.classificationReason,
    originalReason: r.customerClaimReason ?? r.classificationReason,
    processingMemo: r.warehouseMemo ?? null,
    faultType: r.customerClaimsSellerFault ? 'seller' : null,
    reasonCategory: null,
    sourceUrl: resolveClaimSourceUrl({ marketplaceId: r.marketplaceId }),
    requestedAt: r.recalledAt ?? r.createdAt,
    updatedAt: r.updatedAt,
    images: (r.customerMedia ?? []).filter((m) => m.kind === 'image').map((m) => m.url),
    media: [
      ...(r.customerMedia ?? []).map((m) => ({
        url: m.url,
        kind: m.kind,
        label: m.label,
        source: 'customer' as const,
      })),
      ...(r.warehouseMediaUrls ?? []).map((url) => ({
        url,
        kind: /\.(mp4|mov|webm|m4v)(\?|$)/i.test(url) ? ('video' as const) : ('image' as const),
        label: '물류 검수 증빙',
        source: 'warehouse' as const,
      })),
    ],
    inspection: null,
    workflow: null,
    linkedRecall: recallToSummary(r),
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

  const initialSearch = asString(params.search).trim()
  const initialMarketplace = asString(params.marketplace).trim()
  const canEditCs = canEditMenu(access, '/cs')
  const showManualRegistration = !isManualCsRegistrationPaused() && canEditCs

  // /cs (상품검수/CS) is strictly dedicated to return/exchange claims;
  // general customer inquiries live exclusively in /cs/inquiries.
  const [claimsResult, recallResult] = await Promise.all([
    getClaims(workspaceUserId, {
      claimTypes: ['return', 'exchange'],
      claimStatus: '',
      sort: 'open_first',
      page: 1,
      pageSize: 200,
    }),
    listOfficeWaybillRecalls(workspaceUserId, {
      category: 'exchange_return',
      limit: 200,
    }).catch(() => ({ items: [] as OfficeRecallHubItem[] })),
  ])

  const mergedItems: SerializableWarehouseClaimItem[] = claimsResult.claims.map(claimToWorkstationItem)
  const knownClaimIds = new Set(mergedItems.map((i) => i.claimId).filter(Boolean))
  const knownRecallIds = new Set(mergedItems.map((i) => i.recallId).filter(Boolean))

  // Prepend standalone scanned exchange/return recalls that aren't already represented by a claim row
  for (const rec of recallResult.items) {
    if (rec.recallStatus === 'undone') continue
    if (rec.linkedClaimId && knownClaimIds.has(rec.linkedClaimId)) continue
    if (knownRecallIds.has(rec.id)) continue
    mergedItems.unshift(standaloneRecallToWorkstationItem(rec))
  }

  return (
    <WarehouseCsWorkstation
      initialItems={mergedItems}
      marketplaces={claimsResult.marketplaces}
      initialSearch={initialSearch}
      initialMarketplace={initialMarketplace}
      canEdit={canEditCs}
      showManualRegistration={showManualRegistration}
    />
  )
}
