/**
 * POST /api/shipping/reprint-queue/share-picklist
 *
 * 피클(종석 과장님 / 물류 현장) 원클릭 공유용 요약 텍스트를 생성해 반환하고,
 * 동시에 `ORCA_INQUIRY_WEBHOOK_URL`로 `event: "inbound.picklist_share_requested"` 비차단 POST 웹훅을
 * 발송(4초 타임아웃)하여 오카 총괄봇/피클 자동 공유 파이프라인을 트리거합니다.
 * 고객명·연락처·주소 등 개인정보(PII)는 일절 포함하지 않습니다.
 */

import { NextRequest, NextResponse } from 'next/server'
import { eq } from 'drizzle-orm'
import { createClient } from '@/lib/auth/server'
import { assertMenuAccess } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { db } from '@/lib/db'
import { userProfiles } from '@/lib/db/schema'
import { buildInboundUnloadingPicklist } from '@/lib/shipping/inbound-unloading-picklist'
import { notifyOrcaInboundPicklistShareRequested } from '@/lib/shipping/orca-waybill-webhook'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

async function resolveRequesterLabel(userId: string): Promise<string> {
  try {
    const [profile] = await db
      .select({ displayName: userProfiles.displayName, email: userProfiles.email })
      .from(userProfiles)
      .where(eq(userProfiles.id, userId))
      .limit(1)
    if (profile?.displayName?.trim()) return profile.displayName.trim()
    if (profile?.email?.trim()) return profile.email.trim()
  } catch {
    // Minimal schema fallback
  }
  return '물류담당자'
}

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }

  try {
    await assertMenuAccess('/shipping/scan', '/orders', '/shipping/held', '/purchasing/import-documents')
  } catch {
    return NextResponse.json(
      { error: '이 메뉴에 접근할 권한이 없습니다.' },
      { status: 403, headers: NO_STORE },
    )
  }

  let body: { date?: unknown; scheduleKey?: unknown } = {}
  try {
    const parsed = await req.json()
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as { date?: unknown; scheduleKey?: unknown }
    }
  } catch {
    // Empty body allowed (defaults to today KST)
  }

  const targetDate = typeof body.date === 'string' && body.date.trim() ? body.date.trim() : null
  const scheduleKey =
    typeof body.scheduleKey === 'string' && body.scheduleKey.trim() ? body.scheduleKey.trim() : null

  try {
    const [workspaceUserId, requestedBy] = await Promise.all([
      getWorkspaceUserId(user.id),
      resolveRequesterLabel(user.id),
    ])

    const report = await buildInboundUnloadingPicklist(workspaceUserId, {
      targetDate,
      scheduleKey,
    })

    const webhookResult = await notifyOrcaInboundPicklistShareRequested({
      event: 'inbound.picklist_share_requested',
      targetDate: report.targetDate,
      selectedScheduleKey: report.selectedScheduleKey,
      requestedBy,
      requestedAt: new Date().toISOString(),
      summary: report.summary,
      unloadingPicklist: report.unloadingPicklist.map((row) => ({
        rank: row.rank,
        sku: row.sku,
        productDisplayName: row.productDisplayName,
        location: row.location,
        boxNo: row.boxNo,
        palletTag: row.palletTag,
        inboundQty: row.inboundQty,
        separateQty: row.separateQty,
        remainingPutawayQty: row.remainingPutawayQty,
        invoiceCount: row.invoiceCount,
        supplyStatus: row.supplyStatus,
      })),
      cancelBlockedMatchingTodayCount: report.summary.cancelBlockedMatchingTodayCount,
      shareText: report.shareText,
    })

    return NextResponse.json(
      {
        ok: true,
        targetDate: report.targetDate,
        selectedScheduleKey: report.selectedScheduleKey,
        filename: report.filename,
        summary: report.summary,
        unloadingPicklist: report.unloadingPicklist,
        shareText: report.shareText,
        webhookConfigured: webhookResult.configured,
        webhookSent: webhookResult.sent,
      },
      { status: 200, headers: NO_STORE },
    )
  } catch (error) {
    console.error(
      '[ReprintQueue/SharePicklist] Error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '피클 공유 요약 생성 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
