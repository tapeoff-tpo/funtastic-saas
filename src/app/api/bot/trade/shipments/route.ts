/**
 * GET / POST /api/bot/trade/shipments
 *
 * SaaS 무역탭 항차(수입 선적·물량·적재방식 · 유니패스 통관수리 · 화물24 경합배차 · 피클 기사통화) 조회 및
 * 비파괴 부분 Upsert API.
 *
 * 인증:
 * - 봇 토큰: `Authorization: Bearer $BOT_INGEST_API_TOKEN` 또는 `X-Bot-Token: <token>`
 * - 관리자 세션: 로그인 세션 (`/purchasing/import-documents`, `/purchasing/china-shipments`, `/purchasing/inbound-board` 권한)
 * - 미인증 요청은 항상 HTTP 401 JSON 반환 (307 로그인 리다이렉트 없음).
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
  listTradeShipments,
  parseTradeShipmentsBatchPayload,
  upsertTradeShipments,
} from '@/lib/trade/trade-shipments'
import { isUnipassConfigured } from '@/lib/trade/unipass'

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

export async function GET(req: NextRequest) {
  const identity = await authenticateBotOrderBulkIdentity(req)
  if (!identity.ok) {
    return NextResponse.json({ error: identity.error }, { status: identity.status, headers: NO_STORE })
  }

  let workspaceUserId: string
  if (identity.authType === 'session') {
    try {
      await assertMenuAccess(...TRADE_MENUS)
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '무역 메뉴 조회 권한이 없습니다.' },
        { status: 403, headers: NO_STORE },
      )
    }
    workspaceUserId = await getWorkspaceUserId(identity.sessionUserId)
  } else {
    workspaceUserId = identity.workspaceUserId
  }

  const sp = req.nextUrl.searchParams
  const rawLimit = sp.get('limit')?.trim()
  const limit = rawLimit ? Number.parseInt(rawLimit, 10) : 50

  try {
    const { shipments, summary } = await listTradeShipments(workspaceUserId, {
      id: sp.get('id'),
      blNumber: sp.get('blNumber') ?? sp.get('bl_number'),
      customsStatus: sp.get('customsStatus') ?? sp.get('customs_status'),
      dispatchStatus: sp.get('dispatchStatus') ?? sp.get('dispatch_status'),
      pickleCallStatus: sp.get('pickleCallStatus') ?? sp.get('pickle_call_status'),
      loadingType: sp.get('loadingType') ?? sp.get('loading_type'),
      q: sp.get('q'),
      limit: Number.isFinite(limit) ? limit : 50,
    })

    return NextResponse.json(
      {
        ok: true,
        count: shipments.length,
        summary,
        unipassConfigured: isUnipassConfigured(),
        shipments,
      },
      { status: 200, headers: NO_STORE },
    )
  } catch (error) {
    console.error(
      '[Bot/TradeShipments] GET error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '무역 항차 목록 조회 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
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
  const parsed = parseTradeShipmentsBatchPayload(rawBody, defaultDryRun)
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400, headers: NO_STORE })
  }

  let workspaceUserId: string
  let updatedBy: string

  if (identity.authType === 'session') {
    try {
      if (parsed.dryRun) {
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
    const result = await upsertTradeShipments({
      workspaceUserId,
      updatedBy,
      defaultSource: identity.authType === 'session' ? 'manual' : 'bot',
      dryRun: parsed.dryRun,
      items: parsed.items,
    })

    if (!result.dryRun) {
      revalidatePath('/purchasing/import-documents')
      revalidatePath('/purchasing/china-shipments')
    }

    return NextResponse.json(result, { status: 200, headers: NO_STORE })
  } catch (error) {
    console.error(
      '[Bot/TradeShipments] POST error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '무역 항차 저장 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
