import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getProductIntelligenceData } from '@/lib/analytics/product-intelligence-service'
import { ProductIntelligenceDashboard } from './product-intelligence-dashboard'

export const metadata: Metadata = {
  title: '상품 · 재고 판매분석',
}

export const dynamic = 'force-dynamic'

function parseInitialTab(value: string | undefined): 'best' | 'new' | 'dead' {
  if (value === 'new' || value === 'new_products') return 'new'
  if (value === 'dead' || value === 'dead_stock') return 'dead'
  return 'best'
}

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams?: Promise<{
    tab?: string
    period?: string
    month?: string
    entity?: string
  }>
}) {
  const user = await getCurrentUser()
  if (!user) return null

  const params = await searchParams
  const workspaceUserId = await getWorkspaceUserId(user.id)
  const requestedPeriod =
    params?.period?.trim() ||
    (params?.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(params.month) ? params.month : 'latest_month')

  const initialData = await getProductIntelligenceData({
    workspaceUserId,
    period: requestedPeriod,
    entity: params?.entity?.trim() || 'all',
    bestLimit: 150,
    newLimit: 200,
    deadStockLimit: 400,
  })

  return (
    <ProductIntelligenceDashboard
      initialData={initialData}
      initialTab={parseInitialTab(params?.tab)}
    />
  )
}
