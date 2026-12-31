import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { assertMenuAccess } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  getSkuCostBatchTimeline,
  listCostImportBatchItems,
  listCostImportBatchesWithSummary,
} from '@/lib/costs/cost-import-batches'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401, headers: NO_STORE })
  }

  try {
    await assertMenuAccess('/costs')
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '품목·원가 조회 권한이 없습니다.' },
      { status: 403, headers: NO_STORE },
    )
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const sp = req.nextUrl.searchParams

  const timelineSku = sp.get('timelineSku')?.trim()
  if (timelineSku) {
    try {
      const timeline = await getSkuCostBatchTimeline(workspaceUserId, timelineSku)
      return NextResponse.json(
        { ok: true, sku: timelineSku, timeline },
        { status: 200, headers: NO_STORE },
      )
    } catch {
      return NextResponse.json(
        { error: 'SKU 회차 원가 추이 조회에 실패했습니다.' },
        { status: 500, headers: NO_STORE },
      )
    }
  }

  try {
    const [{ batches, summary }, items] = await Promise.all([
      listCostImportBatchesWithSummary(workspaceUserId),
      listCostImportBatchItems(workspaceUserId, {
        batchId: sp.get('batchId'),
        batchCode: sp.get('batchCode'),
        sku: sp.get('sku'),
        confirmStatus: sp.get('confirmStatus'),
        anomaly: sp.get('anomaly'),
        q: sp.get('q'),
      }),
    ])

    return NextResponse.json(
      { ok: true, summary, batches, items },
      { status: 200, headers: NO_STORE },
    )
  } catch {
    return NextResponse.json(
      { error: '회차별 수입원가 목록 조회에 실패했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
