import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canAccessPage, canEditMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { listSettlementCalendarData } from '@/lib/analytics/settlement-calendar-service'
import {
  computeSettlementSummary,
  getKstCurrentMonth,
  getKstTodayYmd,
  isValidYearMonth,
  type SettlementCalendarPageData,
} from '@/lib/analytics/settlement-calendar-types'
import { SettlementCalendar } from './settlement-calendar'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: '정산 캘린더 · 월별 입금 스케줄 & 플랫폼 정산 가이드',
}

export default async function SettlementCalendarPage({
  searchParams,
}: {
  searchParams?: Promise<{ month?: string }>
}) {
  const user = await getCurrentUser()
  if (!user) redirect('/login')

  const [access, workspaceUserId] = await Promise.all([
    getUserMenuAccess(user.id, user),
    getWorkspaceUserId(user.id),
  ])
  if (!access || !canAccessPage(access, '/analytics/settlements')) return null

  const canEdit = canEditMenu(access, '/analytics/settlements')
  const todayYmd = getKstTodayYmd()
  const requestedMonth = (await searchParams)?.month?.trim()
  const selectedMonth =
    requestedMonth && isValidYearMonth(requestedMonth) ? requestedMonth : getKstCurrentMonth()

  let initialData: SettlementCalendarPageData
  try {
    initialData = await listSettlementCalendarData(workspaceUserId, {
      month: selectedMonth,
      todayYmd,
    })
  } catch (error) {
    console.error(
      '[SettlementCalendarPage] listSettlementCalendarData error:',
      error instanceof Error ? error.message : 'unknown',
    )
    initialData = {
      month: selectedMonth,
      todayYmd,
      entries: [],
      rules: [],
      summary: computeSettlementSummary(selectedMonth, [], todayYmd),
      availableMonths: [selectedMonth],
    }
  }

  return (
    <div className="min-w-0 space-y-4">
      <SettlementCalendar initialData={initialData} canEdit={canEdit} />
    </div>
  )
}
