/**
 * GET / POST /api/shipping/scan/recall
 *
 * 사무실 2단계 취소송장 회수·폐기 검증 API.
 * - GET: 미회수 취소송장 목록(물류 차단스캔 유무 포함) + 최근 회수·폐기 완료 목록 반환
 * - POST: 사무실 바코드 재스캔 시 회수·폐기 확인(recalled_and_discarded) 처리
 *   * 전체취소/출고보류 송장: 정상 회수 확인 + 폐기 지시
 *   * 부분취소 합포장 송장: 구 송장 회수·폐기 완료 + 잔여 정상 품목 새 송장 재출력 안내
 *   * 정상 주문 송장 오스캔: HTTP 409 거부 (폐기 금지 경고)
 *   * 이미 회수·폐기 완료된 송장: 멱등 안내
 */

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  confirmOfficeWaybillRecall,
  listCancelledWaybillRecalls,
} from '@/lib/shipping/cancelled-waybill-recall'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

export async function GET(req?: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }

  const rawFollowup = req?.nextUrl?.searchParams.get('followup')?.trim().toLowerCase()
  const followupFilter = rawFollowup === 'pending' ? 'pending' : 'all'

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const data = await listCancelledWaybillRecalls(workspaceUserId, { followupFilter })

  return NextResponse.json(data, { status: 200, headers: NO_STORE })
}

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }

  let body: { trackingNumber?: unknown; forceSoldoutRecall?: unknown; memo?: unknown }
  try {
    body = (await req.json()) as {
      trackingNumber?: unknown
      forceSoldoutRecall?: unknown
      memo?: unknown
    }
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400, headers: NO_STORE })
  }

  const rawTrackingNumber = String(body.trackingNumber ?? '').trim()
  if (!rawTrackingNumber) {
    return NextResponse.json(
      { error: '운송장번호가 필요합니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const { httpStatus, payload } = await confirmOfficeWaybillRecall({
    workspaceUserId,
    actorUserId: user.id,
    actorEmail: user.email ?? null,
    rawTrackingNumber,
    forceSoldoutRecall: body.forceSoldoutRecall === true,
    memo: typeof body.memo === 'string' ? body.memo : null,
  })

  return NextResponse.json(payload, { status: httpStatus, headers: NO_STORE })
}
