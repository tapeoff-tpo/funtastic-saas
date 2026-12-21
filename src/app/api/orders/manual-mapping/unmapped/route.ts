import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { assertMenuAccess } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  MANUAL_MAPPING_MENUS,
  listUnmappedOrderItemsForCollect,
} from '@/lib/orders/manual-mapping'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  }

  try {
    await assertMenuAccess(...MANUAL_MAPPING_MENUS)
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '접근 권한이 없습니다.' },
      { status: 403 },
    )
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const sp = req.nextUrl.searchParams
  const rawOrderIds = sp.get('orderIds') ?? ''
  const orderIds = rawOrderIds
    .split(',')
    .map((id) => id.trim())
    .filter((id) => UUID_PATTERN.test(id))
  const marketplaceId = sp.get('marketplaceId')?.trim() || undefined
  const q = sp.get('q')?.trim() || undefined
  const limitRaw = Number.parseInt(sp.get('limit') ?? '200', 10)
  const limit = Number.isFinite(limitRaw) ? Math.min(500, Math.max(1, limitRaw)) : 200

  try {
    const result = await listUnmappedOrderItemsForCollect(workspaceUserId, {
      orderIds: orderIds.length > 0 ? orderIds : undefined,
      marketplaceId,
      q,
      limit,
    })

    return NextResponse.json(result, {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    })
  } catch (error) {
    console.error('[ManualMapping/Unmapped] Error:', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json(
      { error: '미매핑 주문 목록을 불러오지 못했습니다.' },
      { status: 500 },
    )
  }
}
