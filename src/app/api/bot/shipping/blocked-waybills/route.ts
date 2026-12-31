/**
 * GET / POST /api/bot/shipping/blocked-waybills
 *
 * 사방넷·외부 선출력 취소송장(SaaS `orders` 또는 `shipments`에 미등록된 건 포함)을
 * 물류 바코드 스캔 즉시 차단 + 사무실 회수·폐기 목록(`미회수 N건`) 대상으로 직접 등록·조회하는 API.
 *
 * 인증:
 * - 봇 토큰: `Authorization: Bearer $BOT_INGEST_API_TOKEN` 또는 `X-Bot-Token: <token>`
 * - 관리자 세션: 로그인된 세션 (`/shipping/scan`, `/orders`, `/shipping/held` 권한)
 * - 미인증 요청은 항상 HTTP 401 JSON 반환 (307 로그인 리다이렉트 없음).
 */

import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { authenticateBotOrderBulkIdentity } from '@/lib/bot-ingest/auth'
import { assertMenuAccess, assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { db } from '@/lib/db'
import { userProfiles } from '@/lib/db/schema'
import { eq } from 'drizzle-orm'
import {
  listExternalBlockedWaybills,
  parseExternalBlockedWaybillsPayload,
  upsertExternalBlockedWaybills,
} from '@/lib/shipping/cancelled-waybill-recall'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

async function resolveSessionLabel(userId: string): Promise<string> {
  try {
    const [profile] = await db
      .select({ displayName: userProfiles.displayName, email: userProfiles.email })
      .from(userProfiles)
      .where(eq(userProfiles.id, userId))
      .limit(1)
    if (profile?.displayName?.trim()) return profile.displayName.trim()
    if (profile?.email?.trim()) return profile.email.trim()
  } catch {
    // Fallback when user_profiles is absent in minimal test DBs
  }
  return '사무실 담당자'
}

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

  const rawStatus = req.nextUrl.searchParams.get('status')?.trim()
  const statusFilter =
    rawStatus === 'pending' || rawStatus === 'recalled_and_discarded' ? rawStatus : 'all'
  const rawFollowup = req.nextUrl.searchParams.get('followup')?.trim().toLowerCase()
  const followupFilter = rawFollowup === 'pending' ? 'pending' : 'all'

  const data = await listExternalBlockedWaybills(workspaceUserId, statusFilter, followupFilter)
  return NextResponse.json({ ok: true, ...data }, { status: 200, headers: NO_STORE })
}

export async function POST(req: NextRequest) {
  const identity = await authenticateBotOrderBulkIdentity(req)
  if (!identity.ok) {
    return NextResponse.json({ error: identity.error }, { status: identity.status, headers: NO_STORE })
  }

  let rawBody: unknown
  try {
    rawBody = await req.json()
  } catch {
    return NextResponse.json(
      { error: '유효하지 않은 JSON 본문입니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const queryDryRun = req.nextUrl.searchParams.get('dryRun')?.trim().toLowerCase()
  const defaultDryRun = queryDryRun === 'true' || queryDryRun === '1'
  const defaultSourceType =
    identity.authType === 'session' ? 'manual_office' : 'external_preprint'

  const parsed = parseExternalBlockedWaybillsPayload(rawBody, {
    defaultDryRun,
    defaultSourceType,
  })
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400, headers: NO_STORE })
  }

  let workspaceUserId: string
  let actorUserId: string | null = null
  let registeredBy: string
  let allowedMarketplaces: string[] | null = null

  if (identity.authType === 'session') {
    try {
      if (parsed.data.dryRun) {
        await assertMenuAccess('/shipping/scan', '/orders', '/shipping/held')
      } else {
        await assertMenuEdit('/shipping/scan', '/orders', '/shipping/held')
      }
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '수정 권한이 없습니다.' },
        { status: 403, headers: NO_STORE },
      )
    }
    workspaceUserId = await getWorkspaceUserId(identity.sessionUserId)
    actorUserId = identity.sessionUserId
    registeredBy = await resolveSessionLabel(identity.sessionUserId)
  } else {
    workspaceUserId = identity.workspaceUserId
    registeredBy = identity.botId
    allowedMarketplaces = identity.allowedMarketplaces
  }

  try {
    const report = await upsertExternalBlockedWaybills({
      workspaceUserId,
      actorUserId,
      registeredBy,
      allowedMarketplaces,
      dryRun: parsed.data.dryRun,
      reopenRecalled: parsed.data.reopenRecalled,
      defaultSourceType: parsed.data.defaultSourceType,
      rawItems: parsed.data.rawItems,
    })

    if (!report.dryRun && (report.summary.inserted > 0 || report.summary.updated > 0 || report.summary.syncedOrders > 0)) {
      revalidatePath('/shipping/scan')
      revalidatePath('/orders')
      revalidateTag('orders', 'max')
    }

    return NextResponse.json(report, { status: 200, headers: NO_STORE })
  } catch (error) {
    console.error(
      '[Bot/BlockedWaybills] Error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '선출력 취소송장 등록 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
