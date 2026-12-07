'use server'

/**
 * Server actions for invoice upload queueing and held shipment management.
 *
 * These actions create shipment records and add BullMQ jobs
 * for asynchronous invoice upload to marketplace APIs.
 *
 * Also provides reprocessHeldOrder and updateHeldMemo for the
 * /shipping/held management page.
 */

import { assertMenuEdit } from '@/lib/auth/menu-access'
import { db } from '@/lib/db'
import { orders, shipments } from '@/lib/db/schema'
import { eq, and, inArray } from 'drizzle-orm'
import { revalidatePath, revalidateTag } from 'next/cache'
import { createClient } from '@/lib/auth/server'
import { createShipment } from './queries'
import { getCarrierName } from './carrier-codes'
import { queueInvoiceUploadJob } from '@/lib/jobs/queues'
import { logOrderChange } from '@/lib/orders/change-log'
import { releaseShipmentGroupsWithConflictingShipments } from './combined-safety'
import { isExchangeReshipOrder } from '@/lib/orders/exchange-reship'
import { normalizeTrackingNumber } from './tracking-number'

const INVOICE_EDITABLE_STATUSES = new Set(['confirmed', 'preparing'])
const EXCHANGE_RESHIP_INVOICE_EDITABLE_STATUSES = new Set(['new', 'confirmed', 'preparing', 'ready'])

function canRegisterInvoice(status: string, marketplaceStatus?: string | null) {
  return INVOICE_EDITABLE_STATUSES.has(status)
    || (isExchangeReshipOrder(marketplaceStatus) && EXCHANGE_RESHIP_INVOICE_EDITABLE_STATUSES.has(status))
}

/**
 * Queue a single invoice upload.
 *
 * 1. Looks up the order to get marketplace context
 * 2. Creates a shipment record (status: pending)
 * 3. Adds a BullMQ job for async upload
 */
export async function queueInvoiceUpload(
  orderId: string,
  trackingNumber: string,
  carrierId: string,
  userId: string,
): Promise<{ success: boolean; error?: string }> {
  await assertMenuEdit('/shipping/invoice', '/orders', '/shipping/scan')
  try {
    // Look up order for marketplace context
    const [order] = await db
      .select({
        id: orders.id,
        status: orders.status,
        mappedAt: orders.mappedAt,
        marketplaceStatus: orders.marketplaceStatus,
        marketplaceId: orders.marketplaceId,
        marketplaceOrderId: orders.marketplaceOrderId,
        connectionId: orders.connectionId,
        userId: orders.userId,
      })
      .from(orders)
      .where(eq(orders.id, orderId))

    if (!order) {
      return { success: false, error: `Order not found: ${orderId}` }
    }
    if (!order.connectionId) {
      return { success: false, error: '마켓 연동 정보가 없어 송장 전송을 예약할 수 없습니다.' }
    }
    if (!canRegisterInvoice(order.status, order.marketplaceStatus)) {
      return { success: false, error: '확인 상태 주문만 송장 등록할 수 있습니다.' }
    }
    if (!order.mappedAt && !isExchangeReshipOrder(order.marketplaceStatus)) {
      return { success: false, error: '매핑완료된 주문만 송장 등록할 수 있습니다.' }
    }

    // Create shipment record
    const shipment = await createShipment({
      orderId,
      userId,
      trackingNumber,
      carrierId,
      carrierName: getCarrierName(carrierId),
    })

    // Queue upload job
    await queueInvoiceUploadJob({
      orderId,
      shipmentId: shipment.id,
      userId,
      marketplaceId: order.marketplaceId,
      marketplaceOrderId: order.marketplaceOrderId,
      connectionId: order.connectionId,
      trackingNumber,
      carrierId,
      attempt: 1,
    })

    if (order.status === 'confirmed' || (isExchangeReshipOrder(order.marketplaceStatus) && order.status === 'new')) {
      await db
        .update(orders)
        .set({
          status: 'preparing',
          preparingAt: new Date(),
          updatedAt: new Date(),
        })
        .where(and(eq(orders.id, orderId), eq(orders.userId, userId), inArray(orders.status, ['new', 'confirmed'])))
      await logOrderChange({
        orderId,
        userId,
        action: 'invoice.registered',
        title: '송장번호등록',
        description: `${getCarrierName(carrierId)} ${trackingNumber}`,
        before: { status: order.status },
        after: { status: 'preparing', trackingNumber, carrierId },
      })
    }

    await releaseShipmentGroupsWithConflictingShipments(userId, [orderId])

    return { success: true }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    }
  }
}

/**
 * Register a tracking number locally without sending it to the marketplace.
 *
 * The separate "몰에 송장 전송" flow reads these shipment rows and performs
 * the actual marketplace upload later.
 */
export async function registerInvoice(
  orderId: string,
  trackingNumber: string,
  carrierId: string,
  userId: string,
): Promise<{ success: boolean; error?: string }> {
  await assertMenuEdit('/shipping/invoice', '/orders', '/shipping/scan')
  try {
    const carrierName = getCarrierName(carrierId)
    const previousStatus = await db.transaction(async (tx) => {
      const [order] = await tx
        .select({
          id: orders.id,
          status: orders.status,
          mappedAt: orders.mappedAt,
          marketplaceStatus: orders.marketplaceStatus,
          userId: orders.userId,
        })
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
        .limit(1)

      if (!order) {
        throw new Error(`Order not found: ${orderId}`)
      }
      if (!canRegisterInvoice(order.status, order.marketplaceStatus)) {
        throw new Error('확인/출고대기 상태 주문만 송장번호를 등록하거나 변경할 수 있습니다.')
      }
      if (!order.mappedAt && !isExchangeReshipOrder(order.marketplaceStatus)) {
        throw new Error('매핑완료된 주문만 송장 등록할 수 있습니다.')
      }

      const [existing] = await tx
        .select({ id: shipments.id })
        .from(shipments)
        .where(and(eq(shipments.orderId, orderId), eq(shipments.userId, userId)))
        .limit(1)

      if (existing) {
        await tx.update(shipments).set({
          trackingNumber,
          normalizedTrackingNumber: normalizeTrackingNumber(trackingNumber),
          carrierId,
          carrierName,
          uploadStatus: 'pending',
          marketplaceUploadError: null,
          updatedAt: new Date(),
        }).where(eq(shipments.id, existing.id))
      } else {
        await tx.insert(shipments).values({
          orderId,
          userId,
          trackingNumber,
          normalizedTrackingNumber: normalizeTrackingNumber(trackingNumber),
          carrierId,
          carrierName,
        })
      }

      if (order.status === 'confirmed' || (isExchangeReshipOrder(order.marketplaceStatus) && order.status === 'new')) {
        const updated = await tx
          .update(orders)
          .set({
            status: 'preparing',
            preparingAt: new Date(),
            updatedAt: new Date(),
          })
          .where(and(eq(orders.id, orderId), eq(orders.userId, userId), inArray(orders.status, ['new', 'confirmed'])))
          .returning({ id: orders.id })

        if (updated.length === 0) {
          throw new Error('주문 상태를 출고대기로 변경하지 못했습니다.')
        }
      }
      return order.status
    })

    await logOrderChange({
      orderId,
      userId,
      action: 'invoice.registered',
      title: '송장번호등록',
      description: `${carrierName} ${trackingNumber}`,
      before: { status: previousStatus },
      after: { status: 'preparing', trackingNumber, carrierId },
    })

    await releaseShipmentGroupsWithConflictingShipments(userId, [orderId])

    const [saved] = await db
      .select({ id: shipments.id, status: orders.status })
      .from(shipments)
      .innerJoin(orders, eq(orders.id, shipments.orderId))
      .where(and(
        eq(shipments.orderId, orderId),
        eq(shipments.userId, userId),
        eq(shipments.trackingNumber, trackingNumber),
        eq(orders.status, 'preparing'),
      ))
      .limit(1)

    if (!saved) {
      return {
        success: false,
        error: '송장등록 결과 확인에 실패했습니다.',
      }
    }

    return { success: true }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    }
  }
}

/**
 * Queue invoice uploads for multiple orders.
 *
 * Processes each order individually, collecting errors without
 * stopping the batch.
 */
export async function bulkQueueInvoiceUpload(
  uploadOrders: Array<{ orderId: string; trackingNumber: string; carrierId: string }>,
  userId: string,
): Promise<{ queued: number; errors: Array<{ orderId: string; error: string }> }> {
  await assertMenuEdit('/shipping/invoice', '/orders', '/shipping/scan')
  let queued = 0
  const errors: Array<{ orderId: string; error: string }> = []

  for (const item of uploadOrders) {
    const result = await queueInvoiceUpload(
      item.orderId,
      item.trackingNumber,
      item.carrierId,
      userId,
    )

    if (result.success) {
      queued++
    } else {
      errors.push({ orderId: item.orderId, error: result.error || 'Unknown error' })
    }
  }

  return { queued, errors }
}

export async function bulkRegisterInvoice(
  uploadOrders: Array<{ orderId: string; trackingNumber: string; carrierId: string }>,
  userId: string,
): Promise<{ queued: number; errors: Array<{ orderId: string; error: string }> }> {
  await assertMenuEdit('/shipping/invoice', '/orders', '/shipping/scan')
  let queued = 0
  const errors: Array<{ orderId: string; error: string }> = []

  for (const item of uploadOrders) {
    const result = await registerInvoice(
      item.orderId,
      item.trackingNumber,
      item.carrierId,
      userId,
    )

    if (result.success) {
      queued++
    } else {
      errors.push({ orderId: item.orderId, error: result.error || 'Unknown error' })
    }
  }

  return { queued, errors }
}

// ─── Held Shipment Actions ────────────────────────────────────────

/**
 * Reprocess a held order.
 *
 * Deletes the shipment record so the order returns to a no-tracking-number
 * state, resets the order status to 'preparing', and clears any hold flag.
 */
export async function reprocessHeldOrder(
  orderId: string,
): Promise<{ success: boolean; error?: string }> {
  await assertMenuEdit('/shipping/held')
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return { success: false, error: '인증이 필요합니다' }

    await db.transaction(async (tx) => {
      // Delete the shipment record for this order
      await tx
        .delete(shipments)
        .where(and(eq(shipments.orderId, orderId), eq(shipments.userId, user.id)))

      // Reset order status to preparing, clear hold
      await tx
        .update(orders)
        .set({
          status: 'preparing',
          preparingAt: new Date(),
          isHeld: false,
          holdReason: null,
          updatedAt: new Date(),
        })
        .where(and(eq(orders.id, orderId), eq(orders.userId, user.id)))
    })

    revalidatePath('/shipping/held')
    revalidateTag('orders', 'max')
    return { success: true }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : '알 수 없는 오류',
    }
  }
}

/**
 * Update the memo/note on a held order.
 *
 * Stores the memo in holdReason and marks the order as held so it surfaces
 * in the /shipping/held view.
 */
export async function updateHeldMemo(
  orderId: string,
  memo: string,
): Promise<{ success: boolean; error?: string }> {
  await assertMenuEdit('/shipping/held')
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return { success: false, error: '인증이 필요합니다' }

    await db
      .update(orders)
      .set({
        holdReason: memo || null,
        isHeld: true,
        heldAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(orders.id, orderId), eq(orders.userId, user.id)))

    revalidatePath('/shipping/held')
    revalidateTag('orders', 'max')
    return { success: true }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : '알 수 없는 오류',
    }
  }
}
