/** Mapped sets have no immutable per-component snapshot and cannot be split safely. */
import { NextRequest, NextResponse } from 'next/server'
import { and, eq, inArray } from 'drizzle-orm'
import { createClient } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { orders } from '@/lib/db/schema'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { hasAnySetSplit } from '@/lib/orders/pre-mapping-set-split-meta'

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const workspaceUserId = await getWorkspaceUserId(user.id)

  let body: { orderIds?: unknown }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'invalid JSON' }, { status: 400 })
  }
  const orderIds = Array.isArray(body?.orderIds)
    ? Array.from(new Set(body.orderIds.filter((id): id is string => typeof id === 'string' && id.length > 0)))
    : []
  if (!orderIds.length) return NextResponse.json({ error: 'orderIds must be a non-empty array' }, { status: 400 })

  const targets = await db.select({ rawData: orders.rawData, mappedAt: orders.mappedAt })
    .from(orders)
    .where(and(eq(orders.userId, workspaceUserId), inArray(orders.id, orderIds)))
  if (!targets.length) return NextResponse.json({ error: '주문을 찾을 수 없습니다.' }, { status: 404 })

  if (targets.some((order) => order.mappedAt && !hasAnySetSplit(order.rawData))) {
    return NextResponse.json({
      code: 'mapped_component_snapshot_unavailable',
      error: '매핑 완료 시점의 구성품별 확정 기록이 없어 원본과 확정값을 보존하며 분리할 수 없습니다. 세트 분리를 차단했습니다.',
    }, { status: 409 })
  }
  return NextResponse.json({ splitOrders: 0, createdCopies: 0, skipped: targets.length })
}
