/**
 * GET / POST /api/bot/shipping/inbound-schedules
 *
 * 다우오피스 게시판 입고리스트(예: 20261231_입고리스트_위해_내부용.xlsx) 및 수동 입고일정 동기화 API.
 * 전산 재고(/inventory) 반영 이전에도 실물 입고예정 수량만으로 FIFO 재출력 배정에 사용됩니다.
 */

import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { eq } from 'drizzle-orm'
import { authenticateBotOrderBulkIdentity } from '@/lib/bot-ingest/auth'
import { assertMenuAccess, assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { db } from '@/lib/db'
import { userProfiles } from '@/lib/db/schema'
import {
  getKstTodayDateString,
  loadUnifiedInboundSupply,
  parseInboundSchedulePayload,
  upsertInboundSchedule,
} from '@/lib/shipping/inbound-reprint-queue'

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
    // Minimal test schema fallback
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
      await assertMenuAccess('/shipping/scan', '/orders', '/purchasing/inbound-board')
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

  const targetDate = req.nextUrl.searchParams.get('date')?.trim() || getKstTodayDateString()
  const { schedules, supplyLines } = await loadUnifiedInboundSupply(workspaceUserId, targetDate)

  return NextResponse.json(
    {
      ok: true,
      targetDate,
      scheduleCount: schedules.length,
      schedules,
      items: supplyLines,
    },
    { status: 200, headers: NO_STORE },
  )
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

  const defaultSource = identity.authType === 'session' ? 'manual' : 'daouoffice'
  const parsed = parseInboundSchedulePayload(rawBody, defaultSource)
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400, headers: NO_STORE })
  }

  let workspaceUserId: string
  let registeredBy: string

  if (identity.authType === 'session') {
    try {
      await assertMenuEdit('/shipping/scan', '/orders', '/purchasing/inbound-board')
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '수정 권한이 없습니다.' },
        { status: 403, headers: NO_STORE },
      )
    }
    workspaceUserId = await getWorkspaceUserId(identity.sessionUserId)
    registeredBy = await resolveSessionLabel(identity.sessionUserId)
  } else {
    workspaceUserId = identity.workspaceUserId
    registeredBy = identity.botId
  }

  try {
    const result = await upsertInboundSchedule({
      workspaceUserId,
      registeredBy,
      payload: parsed.data,
    })

    revalidatePath('/shipping/scan')
    return NextResponse.json(result, { status: 200, headers: NO_STORE })
  } catch (error) {
    console.error(
      '[Bot/InboundSchedules] Error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '입고리스트 등록 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
