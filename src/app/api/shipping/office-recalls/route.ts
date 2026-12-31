/**
 * GET / POST /api/shipping/office-recalls
 *
 * 사무실 [회수송장 스캔·폐기](/shipping/office-recall) 및 물류 [상품검수/CS](/cs) 교환·반품 바코드 스캔 API.
 */

import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { createClient } from '@/lib/auth/server'
import { assertMenuAccess, assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  listOfficeWaybillRecalls,
  scanOfficeRecallWaybill,
  type OfficeRecallCategory,
  type SiteProcessStatus,
  type SpecialReviewStatus,
  type WarehouseInspectionStatus,
} from '@/lib/shipping/office-recall-hub'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }

  try {
    await assertMenuAccess('/shipping/office-recall', '/shipping/scan', '/orders', '/shipping/held', '/cs', '/orders/claims')
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '권한이 없습니다.' },
      { status: 403, headers: NO_STORE },
    )
  }

  const sp = req.nextUrl.searchParams
  const rawTab = sp.get('tab')?.trim()
  const tab =
    rawTab === 'all'
    || rawTab === 'cancel'
    || rawTab === 'unshipped_soldout'
    || rawTab === 'exchange_return'
    || rawTab === 'special_review'
    || rawTab === 'pending_unrecalled'
    || rawTab === 'problem_alerts'
      ? rawTab
      : undefined
  const rawCategory = sp.get('category')?.trim() as OfficeRecallCategory | 'all' | undefined
  const rawRecallStatus = sp.get('recallStatus')?.trim() as 'recalled_and_discarded' | 'pending' | 'all' | undefined
  const rawFollowup = sp.get('followup')?.trim() === 'pending' ? 'pending' : 'all'
  const rawSpecialStatus = sp.get('specialStatus')?.trim() as SpecialReviewStatus | 'all' | undefined
  const rawInspection = sp.get('inspectionResult')?.trim() as WarehouseInspectionStatus | 'all' | undefined
  const rawSiteStatus = sp.get('siteProcessStatus')?.trim() as SiteProcessStatus | 'all' | undefined
  const trackingNumber = sp.get('trackingNumber')?.trim() || null
  const search = sp.get('search')?.trim() || null
  const date = sp.get('date')?.trim() || null
  const rawLimit = Number.parseInt(sp.get('limit') ?? '200', 10)

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const data = await listOfficeWaybillRecalls(workspaceUserId, {
    tab,
    category: rawCategory,
    recallStatus: rawRecallStatus,
    followup: rawFollowup,
    specialStatus: rawSpecialStatus,
    inspectionResult: rawInspection,
    siteProcessStatus: rawSiteStatus,
    trackingNumber,
    search,
    date,
    limit: Number.isFinite(rawLimit) ? rawLimit : 200,
  })

  return NextResponse.json({ ok: true, ...data }, { status: 200, headers: NO_STORE })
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
    await assertMenuEdit('/shipping/office-recall', '/shipping/scan', '/orders', '/shipping/held', '/cs', '/orders/claims')
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '수정 권한이 없습니다.' },
      { status: 403, headers: NO_STORE },
    )
  }

  let body: {
    trackingNumber?: unknown
    forcedCategory?: unknown
    memo?: unknown
    sourceMode?: unknown
    claimId?: unknown
  }
  try {
    body = (await req.json()) as typeof body
  } catch {
    return NextResponse.json({ error: '유효하지 않은 JSON 본문입니다.' }, { status: 400, headers: NO_STORE })
  }

  const rawTrackingNumber = String(body.trackingNumber ?? '').trim()
  if (!rawTrackingNumber) {
    return NextResponse.json({ error: '운송장번호가 필요합니다.' }, { status: 400, headers: NO_STORE })
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const { httpStatus, payload } = await scanOfficeRecallWaybill({
    workspaceUserId,
    actorUserId: user.id,
    actorEmail: user.email ?? null,
    rawTrackingNumber,
    forcedCategory: typeof body.forcedCategory === 'string' ? (body.forcedCategory as OfficeRecallCategory | 'auto') : 'auto',
    memo: typeof body.memo === 'string' ? body.memo : null,
    sourceMode: body.sourceMode === 'warehouse_return_scan' ? 'warehouse_return_scan' : 'office_recall',
    claimId: typeof body.claimId === 'string' ? body.claimId : null,
  })

  if (httpStatus === 200) {
    revalidatePath('/shipping/office-recall')
    revalidatePath('/shipping/scan')
    revalidatePath('/cs')
    revalidateTag('orders', 'max')
  }

  return NextResponse.json(payload, { status: httpStatus, headers: NO_STORE })
}
