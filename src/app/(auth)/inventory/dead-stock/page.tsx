import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getProductIntelligenceData } from '@/lib/analytics/product-intelligence-service'
import type { DeadStockFilter } from '@/lib/analytics/product-intelligence-types'
import { DeadStockWorkspace } from './dead-stock-workspace'

export const metadata: Metadata = {
  title: '악성재고',
}

export const dynamic = 'force-dynamic'

function parseInitialGrade(value: string | undefined): DeadStockFilter {
  if (
    value === 'critical_90d' ||
    value === 'warning_60d' ||
    value === 'overstock_180d'
  ) {
    return value
  }
  return 'all_risk'
}

export default async function DeadStockPage({
  searchParams,
}: {
  searchParams?: Promise<{
    grade?: string
    filter?: string
    search?: string
  }>
}) {
  const user = await getCurrentUser()
  if (!user) return null

  const params = await searchParams
  const workspaceUserId = await getWorkspaceUserId(user.id)

  const initialData = await getProductIntelligenceData({
    workspaceUserId,
    section: 'dead_stock',
    period: 'latest_month',
    deadStockFilter: 'all_risk',
    excludeRecentArrivals: true,
    warehouseScope: 'general_only',
    includeReserveExcluded: false,
    deadStockLimit: 5000,
  })

  return (
    <DeadStockWorkspace
      initialData={initialData}
      initialFilter={parseInitialGrade(params?.grade ?? params?.filter)}
      initialSearch={params?.search?.trim() ?? ''}
    />
  )
}
