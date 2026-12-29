/** Split mapped sets only from a frozen per-item component snapshot. */
import { NextRequest, NextResponse } from 'next/server'
import { and, eq, inArray } from 'drizzle-orm'
import { createClient } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { orders } from '@/lib/db/schema'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { splitMappedOrder, MappedSetSplitError } from '@/lib/orders/mapped-set-split'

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

  const targets = await db.select({ id: orders.id }).from(orders)
    .where(and(eq(orders.userId, workspaceUserId), inArray(orders.id, orderIds)))
  if (!targets.length) return NextResponse.json({ error: '주문을 찾을 수 없습니다.' }, { status: 404 })
  let splitOrders = 0
  let createdCopies = 0
  let skipped = 0
  const failures: Array<{ orderId: string; code: string; reason: string }> = []
  for (const target of targets) {
    try {
      const result = await splitMappedOrder(workspaceUserId, user.id, target.id)
      if (result.split) { splitOrders++; createdCopies += result.copies } else skipped++
    } catch (error) {
      if (!(error instanceof MappedSetSplitError)) throw error
      failures.push({ orderId: target.id, code: error.code, reason: error.message })
    }
  }
  if (failures.length && !splitOrders && !skipped) {
    return NextResponse.json({ error: failures[0].reason, code: failures[0].code, failures }, { status: 409 })
  }
  return NextResponse.json({ splitOrders, createdCopies, skipped, failures })
}
