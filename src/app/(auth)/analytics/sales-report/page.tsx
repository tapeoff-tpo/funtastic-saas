import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  getSalesReportAnnualDetail,
  getSalesReportDetail,
} from '@/lib/analytics/sales-report-service'
import { parseOwnerEntityParam } from '@/lib/analytics/sales-report-formulas'
import { SalesReportDashboard } from './sales-report-dashboard'

export const metadata: Metadata = {
  title: '월별 매출보고 · 손익 분석',
}

export const dynamic = 'force-dynamic'

export default async function SalesReportPage({
  searchParams,
}: {
  searchParams?: Promise<{
    mode?: string
    year?: string
    month?: string
    snapshot?: string
    entity?: string
  }>
}) {
  const user = await getCurrentUser()
  if (!user) return null

  const params = (await searchParams) ?? {}
  const workspaceUserId = await getWorkspaceUserId(user.id)
  const isAnnual = params.mode?.trim().toLowerCase() === 'annual'
  const year = params.year?.trim() || '2026'
  const initialEntity = parseOwnerEntityParam(params.entity)

  const initialData = await (isAnnual
    ? getSalesReportAnnualDetail({
        workspaceUserId,
        year,
      })
    : getSalesReportDetail({
        workspaceUserId,
        reportMonth: params.month ?? null,
        snapshotKey: params.snapshot ?? null,
      })
  ).catch((error) => {
    console.error('[SalesReportPage] load failed:', error instanceof Error ? error.message : 'unknown')
    return null
  })

  return <SalesReportDashboard initialData={initialData} initialEntity={initialEntity} />
}
