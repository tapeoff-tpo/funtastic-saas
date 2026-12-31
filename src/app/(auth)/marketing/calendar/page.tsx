import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canAccessPage, canEditMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { listMarketingCalendarEvents } from '@/lib/marketing/calendar-service'
import { getKstTodayYmd, type MarketingCalendarEventDto } from '@/lib/marketing/calendar-types'
import { MarketingCalendarDashboard } from './marketing-calendar-dashboard'

export const metadata: Metadata = {
  title: '마케팅 캘린더 · 전 채널 기획전·프로모션·가드레일',
}

export default async function MarketingCalendarPage() {
  const user = await getCurrentUser()
  if (!user) return null

  const [access, workspaceUserId] = await Promise.all([
    getUserMenuAccess(user.id, user),
    getWorkspaceUserId(user.id),
  ])
  if (!access || !canAccessPage(access, '/marketing/calendar')) return null

  const canEdit = canEditMenu(access, '/marketing/calendar')
  const todayYmd = getKstTodayYmd()

  let initialEvents: MarketingCalendarEventDto[] = []
  try {
    const result = await listMarketingCalendarEvents(workspaceUserId)
    initialEvents = result.events
  } catch (error) {
    console.error(
      '[MarketingCalendarPage] listMarketingCalendarEvents error:',
      error instanceof Error ? error.message : 'unknown',
    )
    initialEvents = []
  }

  return (
    <div className="min-w-0 space-y-4">
      <MarketingCalendarDashboard
        initialEvents={initialEvents}
        canEdit={canEdit}
        todayYmd={todayYmd}
      />
    </div>
  )
}
