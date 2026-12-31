/**
 * POST /api/bot/trade/shipments/[id]/unipass-sync
 *
 * 관세청 유니패스 화물통관진행정보 오픈API(cargCsclPrgsInfoQrySvc) 조회 및 항차 통관상태 갱신.
 * 환경변수(`UNIPASS_API_KEY` 또는 `UNIPASS_CARGO_API_KEY`) 미설정 시 에러 대신
 * "유니패스 API 키 미설정 — 오카 봇 자동 푸시 연동 중" 안내 메시지를 반환합니다.
 */

import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { authenticateBotOrderBulkIdentity } from '@/lib/bot-ingest/auth'
import { assertMenuAccess, assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  resolveTradeShipmentByIdentifier,
  updateTradeShipmentDispatchResult,
} from '@/lib/trade/trade-shipments'
import { queryUnipassCargoProgress } from '@/lib/trade/unipass'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }
const TRADE_MENUS = [
  '/purchasing/import-documents',
  '/purchasing/china-shipments',
  '/purchasing/inbound-board',
] as const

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

  const queryDryRun = req.nextUrl.searchParams.get('dryRun')?.trim().toLowerCase()
  let dryRun = queryDryRun === 'true' || queryDryRun === '1'
  let overrideBlNumber: string | null = null
  let overrideCargoMtNo: string | null = null
  let overrideBlYear: string | null = null

  try {
    const body = (await req.json()) as Record<string, unknown> | null
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      if (body.dryRun !== undefined) dryRun = Boolean(body.dryRun)
      if (typeof body.blNumber === 'string' && body.blNumber.trim()) overrideBlNumber = body.blNumber.trim()
      if (typeof body.cargoMtNo === 'string' && body.cargoMtNo.trim()) overrideCargoMtNo = body.cargoMtNo.trim()
      if (typeof body.blYear === 'string' && body.blYear.trim()) overrideBlYear = body.blYear.trim()
    }
  } catch {
    // Empty body is allowed for UI button clicks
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
    updatedBy = '유니패스 조회'
  } else {
    workspaceUserId = identity.workspaceUserId
    updatedBy = identity.botId
  }

  const { row: existing, chinaFallback } = await resolveTradeShipmentByIdentifier(
    workspaceUserId,
    identifier,
  )

  if (!existing && !chinaFallback) {
    return NextResponse.json(
      { error: `해당 항차(ID 또는 B/L: ${identifier})를 찾을 수 없습니다.` },
      { status: 404, headers: NO_STORE },
    )
  }

  const blNumber = overrideBlNumber ?? existing?.blNumber ?? null
  const cargoMtNo = overrideCargoMtNo ?? existing?.cargoMtNo ?? null
  const blYear =
    overrideBlYear
    ?? existing?.departureDate?.slice(0, 4)
    ?? existing?.expectedArrivalDate?.slice(0, 4)
    ?? chinaFallback?.plannedOutboundDate?.slice(0, 4)
    ?? null

  const lookup = await queryUnipassCargoProgress({
    blNumber,
    cargoMtNo,
    blYear,
  })

  if (!lookup.configured) {
    return NextResponse.json(
      {
        ok: true,
        configured: false,
        synced: false,
        message: lookup.message,
      },
      { status: 200, headers: NO_STORE },
    )
  }

  if (!lookup.ok) {
    return NextResponse.json(
      {
        ok: false,
        configured: true,
        synced: false,
        error: lookup.message,
      },
      { status: 502, headers: NO_STORE },
    )
  }

  if (!lookup.synced) {
    return NextResponse.json(
      {
        ok: true,
        configured: true,
        synced: false,
        message: lookup.message,
      },
      { status: 200, headers: NO_STORE },
    )
  }

  const updated = await updateTradeShipmentDispatchResult({
    workspaceUserId,
    identifier: existing?.id ?? identifier,
    updatedBy,
    dryRun,
    patch: {
      customsStatus: lookup.customsStatus,
      customsClearedAt: lookup.customsClearedAt ? new Date(lookup.customsClearedAt) : undefined,
      cargoMtNo: lookup.cargoMtNo ?? undefined,
      customsProgressSummary: lookup.customsProgressSummary ?? undefined,
      customsSyncedAt: new Date(),
      customsRawPayload: lookup.rawSummary ?? undefined,
    },
  })

  if (!updated.ok) {
    return NextResponse.json({ error: updated.error }, { status: updated.status, headers: NO_STORE })
  }

  if (!dryRun) {
    revalidatePath('/purchasing/import-documents')
  }

  return NextResponse.json(
    {
      ok: true,
      configured: true,
      synced: true,
      dryRun,
      message: lookup.message,
      shipment: updated.shipment,
    },
    { status: 200, headers: NO_STORE },
  )
}
