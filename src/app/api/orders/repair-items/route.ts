import { NextResponse } from 'next/server'
import { and, eq, sql } from 'drizzle-orm'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canEditMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { db } from '@/lib/db'
import { claims, orders, orderItems, shipments } from '@/lib/db/schema'
import { logOrderChange } from '@/lib/orders/change-log'
import { assessRepairOrder, planRepair, repairRequest, repairToken } from '@/lib/orders/repair-items'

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
      const [order] = await tx.select().from(orders).where(and(eq(orders.id, input.orderId), eq(orders.userId, workspaceId), eq(orders.marketplaceId, input.marketplaceId), eq(orders.marketplaceOrderId, input.orderNumber))).for('update')
      if (!order) throw new Error('ineligible')
      const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id)).for('update')
      if (items.length !== 1) throw new Error('ineligible')
      const shipmentRows = await tx.select({ id: shipments.id }).from(shipments).where(eq(shipments.orderId, order.id)).for('update')
      const claimRows = await tx.select({ id: claims.id }).from(claims).where(eq(claims.orderId, order.id)).for('update')
      const reasons = assessRepairOrder(order, shipmentRows.length > 0, claimRows.length > 0)
      const update = planRepair(input, items[0])
      const token = repairToken(workspaceId, input, order, items[0])
      const fields = Object.keys(update)
      if (!input.apply) return { applied: false, canApply: reasons.length === 0, previewToken: token, fields, reasons, evidence: { localStatus: order.status === 'new' ? 'new' : 'not_new', marketplaceState: order.marketplaceStatus?.trim() ? 'stored' : 'missing', shipmentRecord: shipmentRows.length ? 'present' : 'none', claimRecord: claimRows.length ? 'present' : 'none' } }
      if (reasons.length || input.previewToken !== token) throw new Error('ineligible')
      const changed = await tx.update(orderItems).set(update).where(and(
        eq(orderItems.id, input.itemId), eq(orderItems.orderId, order.id), eq(orderItems.productName, items[0].productName),
        sql`${orderItems.sku} IS NOT DISTINCT FROM ${items[0].sku}`,
        sql`${orderItems.optionText} IS NOT DISTINCT FROM ${items[0].optionText}`,
        sql`${orderItems.marketplaceItemId} IS NOT DISTINCT FROM ${items[0].marketplaceItemId}`,
      )).returning({ id: orderItems.id })
      if (changed.length !== 1) throw new Error('concurrent change')
      await logOrderChange({ orderId: order.id, userId: workspaceId, actorId: user.id, action: 'items.source_repaired', title: '수집 품목 복구', metadata: { fields, previewToken: token } }, tx)
      return { applied: true, fields }
    })
    return response(result)
  } catch {
    return response({ error: 'Repair rejected or concurrent change detected' }, 409)
  }
}
