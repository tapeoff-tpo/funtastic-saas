import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { z } from 'zod'
import { createClient } from '@/lib/auth/server'
import { assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  MANUAL_MAPPING_MENUS,
  listAllUnmappedOrderIds,
  safeRematchOrders,
} from '@/lib/orders/manual-mapping'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const rematchSchema = z.object({
  orderIds: z.array(z.string().uuid()).max(500).optional(),
  scope: z.enum(['batch', 'all-unmapped']).optional().default('batch'),
})

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  }

  try {
    await assertMenuEdit(...MANUAL_MAPPING_MENUS)
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '수정 권한이 없습니다.' },
      { status: 403 },
    )
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: '잘못된 JSON 요청입니다.' }, { status: 400 })
  }

  const parsed = rematchSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((issue) => issue.message).join(', ') },
      { status: 400 },
    )
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)

  try {
    const targetOrderIds = parsed.data.scope === 'all-unmapped'
      ? await listAllUnmappedOrderIds(workspaceUserId, 500)
      : (parsed.data.orderIds ?? [])

    if (targetOrderIds.length === 0) {
      return NextResponse.json({
        targetOrderCount: 0,
        matchedOrders: 0,
        failedOrders: 0,
        failures: [],
        remainingUnmappedOrders: 0,
        remainingUnmappedItems: 0,
      }, {
        headers: { 'Cache-Control': 'no-store, max-age=0' },
      })
    }

    const result = await safeRematchOrders(workspaceUserId, user.id, targetOrderIds)

    if (result.matchedOrders > 0) {
      revalidateTag('orders', 'max')
      revalidatePath('/orders')
      revalidatePath('/orders/collect')
      revalidatePath('/products/mapping')
    }

    return NextResponse.json(result, {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    })
  } catch (error) {
    console.error('[ManualMapping/Rematch] Error:', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json(
      { error: '미매핑 주문 재매칭 중 오류가 발생했습니다.' },
      { status: 500 },
    )
  }
}
