import Link from 'next/link'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canEditMenu, canUseMenu } from '@/lib/auth/menu-permissions'
import type { Metadata } from 'next'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getCurrentUser } from '@/lib/auth/current-user'
import { ESA009M_HEADERS, getPurchasingItems, type Esa009mHeader } from '@/lib/purchasing/items'
import { listShipmentCostHistory, type ShipmentCostHistoryRow } from '@/lib/purchasing/shipment-cost-store'
import {
  countPendingCostImportItems,
  listCostImportBatchItems,
  listCostImportBatchesWithSummary,
  listCostImportHistoryBySkus,
} from '@/lib/costs/cost-import-batches'
import { CostsPageClient } from './costs-page-client'
import { CostBatchesReviewPanel } from './cost-batches-review-panel'

export const metadata: Metadata = { title: '품목·원가' }

export default async function CostsPage({
  searchParams,
  exactSku,
  defaultTab,
}: {
  exactSku?: string
  defaultTab?: 'master' | 'batches'
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const requestedTab = single(params.tab)
  const activeTab: 'master' | 'batches' =
    requestedTab === 'batches' || (defaultTab === 'batches' && requestedTab !== 'master')
      ? 'batches'
      : 'master'
  const user = await getCurrentUser()
  if (!user) return null

  const access = await getUserMenuAccess(user.id, user)
  const canCalculateShipmentCost = access && canUseMenu(access, '/purchasing/shipment-costs')
  const canEditCosts = canEditMenu(access, '/costs')
  const userId = await getWorkspaceUserId(user.id)

  const pendingBatchItemCount = await countPendingCostImportItems(userId)

  const tabNav = (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
      <nav aria-label="품목·원가 탭" className="flex flex-wrap items-center gap-2">
        <Link
          href="/costs"
          className={`inline-flex items-center gap-1.5 rounded-md border px-3.5 py-2 text-sm font-medium transition ${
            activeTab === 'master'
              ? 'border-foreground bg-foreground text-background'
              : 'bg-background text-foreground hover:bg-muted'
          }`}
        >
          마스터 품목·원가
        </Link>
        <Link
          href="/costs?tab=batches"
          className={`inline-flex items-center gap-1.5 rounded-md border px-3.5 py-2 text-sm font-medium transition ${
            activeTab === 'batches'
              ? 'border-foreground bg-foreground text-background'
              : 'bg-background text-foreground hover:bg-muted'
          }`}
        >
          <span>회차별 수입원가 검토·확정</span>
          {pendingBatchItemCount > 0 && (
            <span
              className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                activeTab === 'batches'
                  ? 'bg-amber-400 text-slate-950'
                  : 'bg-amber-100 text-amber-900'
              }`}
            >
              미확정 {pendingBatchItemCount.toLocaleString('ko-KR')}건
            </span>
          )}
        </Link>
      </nav>
      {canCalculateShipmentCost && (
        <Link href="/purchasing/shipment-costs" className="rounded-md border bg-background px-3 py-2 text-sm hover:bg-muted">
          회차 원가 계산
        </Link>
      )}
    </div>
  )

  if (activeTab === 'batches') {
    const [{ batches, summary }, batchItems] = await Promise.all([
      listCostImportBatchesWithSummary(userId),
      listCostImportBatchItems(userId),
    ])
    return (
      <div className="space-y-4">
        {tabNav}
        <CostBatchesReviewPanel
          initialBatches={batches}
          initialSummary={summary}
          initialItems={batchItems}
          canEdit={canEditCosts}
          initialBatchCode={single(params.batchCode)?.trim() || undefined}
        />
      </div>
    )
  }

  const page = Math.max(1, Number(single(params.page)) || 1)
  const pageSize = 50
  const search = single(params.search)?.trim() || undefined
  const requestedSort = single(params.sort)
  const sort = requestedSort === 'updatedAt' || requestedSort === 'purchasingStatus'
    ? requestedSort
    : ESA009M_HEADERS.includes(requestedSort as Esa009mHeader) ? requestedSort as Esa009mHeader : 'createdAt'

  const { items, total } = await getPurchasingItems({
    userId,
    page,
    pageSize,
    search,
    exactSku,
    sort,
    direction: sort === 'createdAt' || single(params.direction) === 'desc' ? 'desc' : 'asc',
  })
  const skus = items.map((item) => item.data['품목코드']?.trim()).filter((sku): sku is string => Boolean(sku))
  const [shipmentHistory, costImportHistoryBySku] = await Promise.all([
    listShipmentCostHistory(userId, skus),
    listCostImportHistoryBySkus(userId, skus),
  ])
  const historyBySku = new Map<string, ShipmentCostHistoryRow[]>()
  for (const entry of shipmentHistory) {
    const history = historyBySku.get(entry.sku) ?? []
    history.push(entry)
    historyBySku.set(entry.sku, history)
  }
  const pageCount = Math.max(1, Math.ceil(total / pageSize))

  return (
    <div className="space-y-4">
      {tabNav}
      <CostsPageClient
        headers={ESA009M_HEADERS}
        rows={items.map((item) => {
          const sku = item.data['품목코드']?.trim() ?? ''
          return {
            id: item.id,
            data: item.data,
            hasCustomsDutyHistory: item.hasCustomsDutyHistory,
            shipmentCostHistory: historyBySku.get(sku),
            costImportHistory: costImportHistoryBySku.get(sku),
            purchaseUrlVerificationStatus: item.purchaseUrlVerificationStatus,
            purchasingStatus: item.purchasingStatus,
            purchasingStatusNote: item.purchasingStatusNote,
            updatedAt: item.updatedAt.toISOString(),
          }
        })}
        total={total}
        page={page}
        pageCount={pageCount}
        search={search}
      />
    </div>
  )
}

function single(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value
}
