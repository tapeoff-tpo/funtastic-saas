import { NextResponse } from 'next/server'
import { and, eq } from 'drizzle-orm'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canEditMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { db } from '@/lib/db'
import { orders, orderItems, shipments } from '@/lib/db/schema'
import { logOrderChange } from '@/lib/orders/change-log'
import { planRepair, repairRequest, repairToken } from '@/lib/orders/repair-items'

const headers = { 'Cache-Control': 'private, no-store' }
const response = (body: object, status = 200) => NextResponse.json(body, { status, headers })

export async function POST(request: Request) {
  const user = await getCurrentUser()
  if (!user || user.mustChangePassword) return response({ error: 'Unauthorized' }, 401)
  const access = await getUserMenuAccess(user.id, user)
  if (!canEditMenu(access, '/orders')) return response({ error: 'Forbidden' }, 403)
  let body: unknown
  try { body = await request.json() } catch { return response({ error: 'Invalid request' }, 400) }
  const parsed = repairRequest.safeParse(body)
  if (!parsed.success) return response({ error: 'Invalid request' }, 400)
  const input = parsed.data
  const workspaceId = await getWorkspaceUserId(user.id)
  try {
    const result = await db.transaction(async tx => {
      // Serializability protects the absence of split rows and shipments as well as row locks.
      const matches = await tx.select().from(orders).where(and(eq(orders.userId, workspaceId), eq(orders.marketplaceId, input.marketplaceId), eq(orders.marketplaceOrderId, input.orderNumber))).for('update')
      if (matches.length !== 1 || matches[0].id !== input.orderId) throw new Error('ineligible')
      const order = matches[0]
      if (order.status !== 'new' || order.mappedAt || order.isCopy || (order.marketplaceStatus != null && order.marketplaceStatus.trim().toLowerCase() !== 'new')) throw new Error('ineligible')
      const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id)).for('update')
      if (items.length !== 1) throw new Error('ineligible')
      const shipmentRows = await tx.select({ id: shipments.id }).from(shipments).where(eq(shipments.orderId, order.id)).limit(1)
      if (shipmentRows.length) throw new Error('ineligible')
      const update = planRepair(input, items[0])
      const token = repairToken(workspaceId, input, order, items[0])
      if (!input.apply) return { applied: false, previewToken: token, fields: Object.keys(update) }
      if (input.previewToken !== token) throw new Error('ineligible')
      await tx.update(orderItems).set(update).where(and(eq(orderItems.id, input.itemId), eq(orderItems.orderId, order.id)))
      await logOrderChange({ orderId: order.id, userId: workspaceId, actorId: user.id, action: 'items.source_repaired', title: '수집 품목 복구', metadata: { fields: Object.keys(update), previewToken: token } }, tx)
      return { applied: true, fields: Object.keys(update) }
    }, { isolationLevel: 'serializable' })
    return response(result)
  } catch {
    return response({ error: 'Repair rejected or concurrent change detected' }, 409)
  }
}
