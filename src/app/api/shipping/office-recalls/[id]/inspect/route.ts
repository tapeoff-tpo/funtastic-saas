/**
 * POST /api/shipping/office-recalls/[id]/inspect
 *
 * 물류 실물 확인 후 원클릭 [검수 완료] 2분기 API:
 * - normal_remorse: 이상없음 · 정상입고 완료 (단순변심 자동처리 큐 진입 + claim.warehouse_inspected 웹훅)
 *   (단, 고객이 불량/파손/오배송 주장 시 귀책 분쟁 확인 안전장치 반환)
 * - issue_flagged: 문제있음 · 확인필요 (사이트 자동처리 보류 hold_issue + 문제·특이건 알람 + 웹훅)
 */

import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { createClient } from '@/lib/auth/server'
import { assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  inspectWarehouseReturnWaybill,
  type ExchangeReturnClaimType,
} from '@/lib/shipping/office-recall-hub'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }

  try {
    await assertMenuEdit('/cs', '/orders/claims', '/shipping/office-recall', '/shipping/scan')
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '검수 완료 권한이 없습니다.' },
      { status: 403, headers: NO_STORE },
    )
  }

  const { id } = await context.params
  let body: {
    inspectionResult?: unknown
    claimType?: unknown
    issueTags?: unknown
    warehouseMemo?: unknown
    inspectionMediaUrls?: unknown
    restockEligible?: unknown
    confirmFaultDisputeOverride?: unknown
  }
  try {
    body = (await req.json()) as typeof body
  } catch {
    return NextResponse.json({ error: '유효하지 않은 JSON 본문입니다.' }, { status: 400, headers: NO_STORE })
  }

  const rawResult = String(body.inspectionResult ?? '').trim()
  if (rawResult !== 'normal_remorse' && rawResult !== 'issue_flagged') {
    return NextResponse.json(
      { error: 'inspectionResult는 normal_remorse 또는 issue_flagged 여야 합니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const res = await inspectWarehouseReturnWaybill({
    workspaceUserId,
    actorUserId: user.id,
    actorEmail: user.email ?? null,
    idOrTracking: id,
    inspectionResult: rawResult,
    claimType:
      body.claimType === 'exchange' || body.claimType === 'return'
        ? (body.claimType as ExchangeReturnClaimType)
        : null,
    issueTags: Array.isArray(body.issueTags) ? body.issueTags.map(String) : undefined,
    warehouseMemo: typeof body.warehouseMemo === 'string' ? body.warehouseMemo : null,
    inspectionMediaUrls: Array.isArray(body.inspectionMediaUrls)
      ? body.inspectionMediaUrls.map(String)
      : undefined,
    restockEligible: typeof body.restockEligible === 'boolean' ? body.restockEligible : undefined,
    confirmFaultDisputeOverride: body.confirmFaultDisputeOverride === true,
  })

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status, headers: NO_STORE })
  }

  if (!res.needsFaultDisputeConfirm) {
    revalidatePath('/shipping/office-recall')
    revalidatePath('/cs')
    revalidatePath('/orders/claims')
    revalidateTag('orders', 'max')
  }

  return NextResponse.json(res, { status: 200, headers: NO_STORE })
}
