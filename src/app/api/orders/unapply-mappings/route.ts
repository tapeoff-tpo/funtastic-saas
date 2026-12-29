import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { createClient } from '@/lib/auth/server'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { db } from '@/lib/db'
import { orderItems, orders } from '@/lib/db/schema'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { logOrderChanges } from '@/lib/orders/change-log'
import { hasAnySetSplit } from '@/lib/orders/pre-mapping-set-split-meta'

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const userId = await getWorkspaceUserId(user.id)
  let body: { orderIds?: string[] }
  try { body = await req.json() } catch { return NextResponse.json({ error: 'invalid JSON' }, { status: 400 }) }
  const ids = Array.isArray(body?.orderIds) ? [...new Set(body.orderIds.filter((id): id is string => typeof id === 'string' && id.length > 0))] : []
  if (!ids.length) return NextResponse.json({ error: 'orderIds must be a non-empty array' }, { status: 400 })
  const result = await db.transaction(async (tx) => {
    const selected = await tx.select({ id: orders.id, status: orders.status, rawData: orders.rawData })
      .from(orders).where(and(eq(orders.userId, userId), inArray(orders.id, ids))).orderBy(asc(orders.id)).for('update')
    if (selected.some((order) => hasAnySetSplit(order.rawData) || !['new', 'confirmed'].includes(order.status))) return null
    const selectedIds = selected.map((order) => order.id)
    if (!selectedIds.length) return { unmappedOrders: 0, removedSources: 0, clearedItems: 0 }
    const items = await tx.update(orderItems).set({
      lockedSku: null, lockedProductName: null, lockedOptionName: null, lockedQuantity: null,
      lockedMappingCodeId: null, lockedMappingCode: null, lockedComponents: null, lockedAt: null, lockedByUserId: null,
    }).where(inArray(orderItems.orderId, selectedIds)).returning({ id: orderItems.id })
    await tx.update(orders).set({ mappedAt: null, mappedByUserId: null, status: 'new', updatedAt: new Date() })
      .where(and(eq(orders.userId, userId), inArray(orders.id, selectedIds)))
    await logOrderChanges(selectedIds.map((orderId) => ({ orderId, userId, actorId: user.id, action: 'mapping.removed', title: '주문 매핑 해제' })), tx)
    return { unmappedOrders: selectedIds.length, removedSources: 0, clearedItems: items.length }
  })
  if (!result) return NextResponse.json({ error: '세트 분리 주문이나 신규·확인 상태가 아닌 주문은 매핑을 해제할 수 없습니다.' }, { status: 409 })
  revalidateTag('orders', 'max')
  revalidatePath('/orders')
  return NextResponse.json(result)
}
