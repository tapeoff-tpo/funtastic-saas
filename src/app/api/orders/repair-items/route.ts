import { NextResponse } from 'next/server'
import { and, eq } from 'drizzle-orm'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canEditMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { db } from '@/lib/db'
import { orders, orderItems, shipments } from '@/lib/db/schema'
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
      const matches = await tx.select().from(orders).where(and(eq(orders.userId, workspaceId), eq(orders.marketplaceId, input.marketplaceId), eq(orders.marketplaceOrderId, input.orderNumber)))
      if (matches.length !== 1 || matches[0].id !== input.orderId) throw new Error('ineligible')
      const order = matches[0]
      const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id))
      if (items.length !== 1) throw new Error('ineligible')
      const shipmentRows = await tx.select({ id: shipments.id }).from(shipments).where(eq(shipments.orderId, order.id)).limit(1)
      const reasons = ['CONCURRENT_COPY_GUARD_UNAVAILABLE', 'MARKETPLACE_STATE_UNVERIFIED']
      if (order.status !== 'new') reasons.push('LOCAL_STATUS_NOT_NEW')
      if (order.mappedAt) reasons.push('ORDER_MAPPED')
      if (order.isCopy) reasons.push('COPY_ORDER')
      if (shipmentRows.length) reasons.push('SHIPMENT_RECORD_PRESENT')
      const marketplaceStatus = order.marketplaceStatus?.trim()
      if (!marketplaceStatus) reasons.push('MARKETPLACE_STATUS_MISSING')
      else if (/취소|cancel|출고완료|배송완료|배송중|shipped|deliver/i.test(marketplaceStatus)) reasons.push('MARKETPLACE_STATUS_BLOCKED')
      const update = planRepair(input, items[0])
      const token = repairToken(workspaceId, input, order, items[0])
      return {
        applied: false,
        canApply: false,
        previewToken: token,
        fields: Object.keys(update),
        evidence: { localStatus: order.status === 'new' ? 'new' : 'not_new', shipmentRecord: shipmentRows.length ? 'present' : 'none', marketplaceState: marketplaceStatus ? 'stored_unverified' : 'missing' },
        reasons,
      }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
    // No external status proof or shared per-key lock exists yet. Never write even
    // when a caller supplies a preview token or stored status looks favorable.
    return response(result, input.apply ? 409 : 200)
  } catch {
    return response({ error: 'Repair rejected or concurrent change detected' }, 409)
  }
}
