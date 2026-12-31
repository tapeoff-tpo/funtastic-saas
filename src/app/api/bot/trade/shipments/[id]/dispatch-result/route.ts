/**
 * POST /api/bot/trade/shipments/[id]/dispatch-result
 *
 * 화물24 경합 배차 결과(5톤 vs 2.5톤×2 선배차 채택 및 반대편 취소, 시작/합의 운임, 기사·차량)와
 * 피클(Pickle.app) 기사 통화 결과(까대기 수락 여부, 인천 항동7가 상차 ETA, 광주 직동창고 도착 ETA, 통화 요약)를
 * 비파괴 부분 업데이트(Partial Update)로 실시간 기록합니다.
 *
 * `[id]` 파라미터는 항차 UUID뿐만 아니라 URL 인코딩된 B/L 번호 또는 출고코드(shipmentCode)도 자동 매칭합니다.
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
  parseTradeShipmentPatch,
  updateTradeShipmentDispatchResult,
} from '@/lib/trade/trade-shipments'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }
const TRADE_MENUS = [
  '/purchasing/import-documents',
  '/purchasing/china-shipments',
  '/purchasing/inbound-board',
] as const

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
    // Minimal test DB fallback
  }
  return '무역 담당자'
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const identity = await authenticateBotOrderBulkIdentity(req)
  if (!identity.ok) {
    return NextResponse.json({ error: identity.error }, { status: identity.status, headers: NO_STORE })
  }

  const { id } = await context.params
  const identifier = id?.trim() ?? ''
  if (!identifier) {
    return NextResponse.json({ error: '항차 ID 또는 B/L 번호가 필요합니다.' }, { status: 400, headers: NO_STORE })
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
  const bodyObj = rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
    ? (rawBody as Record<string, unknown>)
    : null
  const dryRun =
    bodyObj?.dryRun !== undefined
      ? Boolean(bodyObj.dryRun)
      : queryDryRun === 'true' || queryDryRun === '1'

  const parsed = parseTradeShipmentPatch(rawBody)
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400, headers: NO_STORE })
  }

  let workspaceUserId: string
  let updatedBy: string

  if (identity.authType === 'session') {
    try {
      if (dryRun) {
        await assertMenuAccess(...TRADE_MENUS)
      } else {
        await assertMenuEdit(...TRADE_MENUS)
      }
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '무역 메뉴 수정 권한이 없습니다.' },
        { status: 403, headers: NO_STORE },
      )
    }
    workspaceUserId = await getWorkspaceUserId(identity.sessionUserId)
    updatedBy = await resolveSessionLabel(identity.sessionUserId)
  } else {
    workspaceUserId = identity.workspaceUserId
    updatedBy = identity.botId
  }

  try {
    const result = await updateTradeShipmentDispatchResult({
      workspaceUserId,
      identifier,
      updatedBy,
      dryRun,
      patch: parsed.data,
    })

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE })
    }

    if (!result.dryRun) {
      revalidatePath('/purchasing/import-documents')
      revalidatePath('/purchasing/china-shipments')
    }

    return NextResponse.json(result, { status: 200, headers: NO_STORE })
  } catch (error) {
    console.error(
      '[Bot/TradeShipments/DispatchResult] POST error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '배차·통화 결과 저장 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
