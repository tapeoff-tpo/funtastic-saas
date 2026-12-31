/**
 * GET /api/bot/shipping/reprint-queue
 *
 * 전산 재고 반영 전 무역탭·다우오피스 입고리스트 기반 선입선출(FIFO) 재출력 대기열 및
 * 쇼핑몰 취소 승인 가능 회수송장 목록을 조회하는 API (봇 + 관리자 UI 공용).
 */

import { NextRequest, NextResponse } from 'next/server'
import { authenticateBotOrderBulkIdentity } from '@/lib/bot-ingest/auth'
import { assertMenuAccess } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { buildInboundReprintQueueView } from '@/lib/shipping/inbound-reprint-queue'
import { buildInboundUnloadingPicklist } from '@/lib/shipping/inbound-unloading-picklist'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

export async function GET(req: NextRequest) {
  const identity = await authenticateBotOrderBulkIdentity(req)
  if (!identity.ok) {
    return NextResponse.json({ error: identity.error }, { status: identity.status, headers: NO_STORE })
  }

  let workspaceUserId: string
  if (identity.authType === 'session') {
    try {
      await assertMenuAccess('/shipping/scan', '/orders', '/shipping/held')
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '권한이 없습니다.' },
        { status: 403, headers: NO_STORE },
      )
    }
    workspaceUserId = await getWorkspaceUserId(identity.sessionUserId)
  } else {
    workspaceUserId = identity.workspaceUserId
  }

  const targetDate = req.nextUrl.searchParams.get('date')?.trim() || null
  const scheduleKey = req.nextUrl.searchParams.get('scheduleKey')?.trim() || null
  const rawFollowup = req.nextUrl.searchParams.get('followup')?.trim().toLowerCase()
  const followupFilter = rawFollowup === 'pending' ? 'pending' : 'all'
  const rawIncludePicklist = req.nextUrl.searchParams.get('includePicklist')?.trim().toLowerCase()
  const includePicklist = rawIncludePicklist === 'true' || rawIncludePicklist === '1'

  try {
    const view = await buildInboundReprintQueueView(workspaceUserId, {
      targetDate,
      scheduleKey,
      followupFilter,
    })

    if (!includePicklist) {
      return NextResponse.json({ ok: true, ...view }, { status: 200, headers: NO_STORE })
    }

    const picklistReport = await buildInboundUnloadingPicklist(workspaceUserId, {
      targetDate: view.targetDate,
      scheduleKey: view.selectedScheduleKey,
      precomputedView: view,
    })

    return NextResponse.json(
      {
        ok: true,
        ...view,
        unloadingPicklist: picklistReport.unloadingPicklist,
        unloadingPicklistSummary: picklistReport.summary,
        unloadingPicklistOrderDetails: picklistReport.orderDetails,
        unloadingPicklistNextVessel: picklistReport.nextVesselWaiting,
        unloadingPicklistCancelBlocked: picklistReport.cancelBlocked,
        unloadingPicklistShareText: picklistReport.shareText,
        unloadingPicklistFilename: picklistReport.filename,
      },
      { status: 200, headers: NO_STORE },
    )
  } catch (error) {
    console.error(
      '[Bot/ReprintQueue] Error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '재출력 대기열 조회 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
