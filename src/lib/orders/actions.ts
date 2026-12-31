/**
 * Order business logic actions.
 *
 * Status transitions, hold/release management, and bulk operations.
 * All actions validate business rules before modifying data.
 */

import { db } from '@/lib/db'
import { orders } from '@/lib/db/schema'
import { and, eq, inArray } from 'drizzle-orm'
import type { OrderStatus } from './types'
import { isValidTransition } from './types'
import { deductForOrder, restoreForOrder } from '@/lib/inventory/actions'
import { lockOrderItemsForOrders } from './locking'
import { logOrderChange, logOrderChanges } from './change-log'
import { isPreMappingSetSourceParent } from './pre-mapping-set-split-meta'

type ActionResult = { success: boolean; error?: string }

const INVENTORY_DEDUCTED_STATUSES = new Set<OrderStatus>([
  'shipped',
  'delivering',
  'delivered',
])

function requiresInventoryDeduction(from: OrderStatus, to: OrderStatus): boolean {
  return !INVENTORY_DEDUCTED_STATUSES.has(from)
    && INVENTORY_DEDUCTED_STATUSES.has(to)
}

function requiresInventoryRestore(from: OrderStatus, to: OrderStatus): boolean {
  return INVENTORY_DEDUCTED_STATUSES.has(from)
    && !INVENTORY_DEDUCTED_STATUSES.has(to)
}

/**
 * Update order status with transition validation.
 * Rejects invalid transitions and held orders (per D-11).
 */
export async function updateOrderStatus(
  orderId: string,
  newStatus: OrderStatus,
): Promise<ActionResult> {
  try {
    return await db.transaction(async (tx) => {
    // Lock the row for update
    const [order] = await tx
      .select({
        id: orders.id,
        userId: orders.userId,
        status: orders.status,
        isHeld: orders.isHeld,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .for('update')

    if (!order) {
      return { success: false, error: 'Order not found' }
    }

    if (order.isHeld) {
      return { success: false, error: 'Cannot change status: order is held' }
    }

    if (!isValidTransition(order.status, newStatus)) {
      return {
        success: false,
        error: `Invalid transition from '${order.status}' to '${newStatus}'`,
      }
    }

    await tx
      .update(orders)
      .set({
        status: newStatus,
        previousStatus: order.status,
        // 출고준비 전환 시점 기록 — 상세 페이지의 '출고준비일자' 표시용.
        // 다른 상태 전환은 기록하지 않으므로 undefined 분기.
        ...(newStatus === 'preparing' ? { preparingAt: new Date() } : {}),
        updatedAt: new Date(),
      })
      .where(eq(orders.id, orderId))
    await logOrderChange({
      orderId,
      userId: order.userId,
      action: 'status.changed',
      title: '주문상태변경',
      description: `${order.status} → ${newStatus}`,
      before: { status: order.status },
      after: { status: newStatus },
    }, tx)

    // Inventory hooks: auto-deduct on ship, auto-restore on cancel from shipped/delivering
    if (newStatus === 'shipped') {
      await lockOrderItemsForOrders(tx, order.userId, [orderId])
      await deductForOrder(tx, order.userId, orderId)
    } else if (
      newStatus === 'cancelled' &&
      (order.status === 'shipped' || order.status === 'delivering')
    ) {
      await restoreForOrder(tx, order.userId, orderId)
    }

      return { success: true }
    })
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : '주문 상태를 변경하지 못했습니다.',
    }
  }
}

/**
 * Hold an order with a reason (per D-11).
 * Stores current status as previousStatus for later restoration.
 */
export async function holdOrder(
  orderId: string,
  reason: string,
  options?: { userId?: string; actorId?: string },
): Promise<ActionResult> {
  return db.transaction(async (tx) => {
    const whereClause = options?.userId
      ? and(eq(orders.id, orderId), eq(orders.userId, options.userId))
      : eq(orders.id, orderId)

    const [order] = await tx
      .select({
        id: orders.id,
        userId: orders.userId,
        status: orders.status,
        isHeld: orders.isHeld,
      })
      .from(orders)
      .where(whereClause)
      .for('update')

    if (!order) {
      return { success: false, error: 'Order not found' }
    }

    if (order.isHeld) {
      return { success: false, error: 'Order is already held' }
    }

    if (order.status === 'shipped' || order.status === 'delivering' || order.status === 'delivered') {
      return { success: false, error: '이미 출고완료된 주문은 출고보류로 전환할 수 없습니다.' }
    }

    const now = new Date()
    await tx
      .update(orders)
      .set({
        isHeld: true,
        holdReason: reason,
        heldAt: now,
        previousStatus: order.status,
        updatedAt: now,
      })
      .where(eq(orders.id, orderId))

    await logOrderChange(
      {
        orderId,
        userId: order.userId,
        actorId: options?.actorId ?? null,
        action: 'order.held',
        title: '출고보류/출고차단 설정',
        description: reason,
        before: { status: order.status, isHeld: false },
        after: { status: order.status, isHeld: true, holdReason: reason },
      },
      tx,
    )

    return { success: true }
  })
}

/**
 * Release a held order, restoring previous status (per D-11).
 */
export async function releaseOrder(
  orderId: string,
  options?: { userId?: string; actorId?: string },
): Promise<ActionResult> {
  return db.transaction(async (tx) => {
    const whereClause = options?.userId
      ? and(eq(orders.id, orderId), eq(orders.userId, options.userId))
      : eq(orders.id, orderId)

    const [order] = await tx
      .select({
        id: orders.id,
        userId: orders.userId,
        status: orders.status,
        isHeld: orders.isHeld,
        holdReason: orders.holdReason,
        previousStatus: orders.previousStatus,
        rawData: orders.rawData,
      })
      .from(orders)
      .where(whereClause)
      .for('update')

    if (!order) {
      return { success: false, error: 'Order not found' }
    }

    if (isPreMappingSetSourceParent(order.rawData)) {
      return { success: false, error: '세트 분리 원본 주문은 보류를 해제할 수 없습니다.' }
    }
    if (!order.isHeld) {
      return { success: false, error: 'Order is not held' }
    }

    const restoredStatus = order.previousStatus ?? order.status
    const now = new Date()
    await tx
      .update(orders)
      .set({
        isHeld: false,
        holdReason: null,
        heldAt: null,
        status: restoredStatus,
        previousStatus: null,
        updatedAt: now,
      })
      .where(eq(orders.id, orderId))

    await logOrderChange(
      {
        orderId,
        userId: order.userId,
        actorId: options?.actorId ?? null,
        action: 'order.released',
        title: '출고보류/출고차단 해제',
        description: order.holdReason ? `해제됨 (기존 사유: ${order.holdReason})` : '출고보류 해제',
        before: { status: order.status, isHeld: true, holdReason: order.holdReason },
        after: { status: restoredStatus, isHeld: false, holdReason: null },
      },
      tx,
    )

    return { success: true }
  })
}

/**
 * Bulk update status for multiple orders.
 * Validates each order individually, returns per-order results.
 */
export async function bulkUpdateStatus(
  orderIds: string[],
  newStatus: OrderStatus,
): Promise<{ updated: number; errors: Array<{ orderId: string; error: string }> }> {
  const errors: Array<{ orderId: string; error: string }> = []
  let updated = 0

  for (const orderId of orderIds) {
    const result = await updateOrderStatus(orderId, newStatus)
    if (result.success) {
      updated++
    } else {
      errors.push({ orderId, error: result.error ?? 'Unknown error' })
    }
  }

  return { updated, errors }
}

/**
 * Manual status override for admin/user operations.
 *
 * Unlike updateOrderStatus(), this intentionally does not validate workflow
 * direction or trigger marketplace calls. Inventory is still synchronized when
 * the manual change crosses the shipment boundary.
 */
export async function forceBulkUpdateStatus(
  userId: string,
  orderIds: string[],
  newStatus: OrderStatus,
): Promise<{ updated: number; errors: Array<{ orderId: string; error: string }> }> {
  const uniqueIds = Array.from(new Set(orderIds.filter(Boolean)))
  if (uniqueIds.length === 0) return { updated: 0, errors: [] }

  const ownedOrders = await db
    .select({ id: orders.id, status: orders.status, mappedAt: orders.mappedAt })
    .from(orders)
    .where(and(eq(orders.userId, userId), inArray(orders.id, uniqueIds)))

  const ownedIds = new Set(ownedOrders.map((order) => order.id))
  const errors: Array<{ orderId: string; error: string }> = uniqueIds
    .filter((id) => !ownedIds.has(id))
    .map((orderId) => ({ orderId, error: 'Order not found' }))
  if (newStatus === 'confirmed') {
    errors.push(
      ...ownedOrders
        .filter((order) => !order.mappedAt)
        .map((order) => ({ orderId: order.id, error: '매핑 완료 전에는 확인으로 이동할 수 없습니다.' })),
    )
  }

  if (ownedOrders.length === 0) return { updated: 0, errors }

  const blockedIds = new Set(errors.map((error) => error.orderId).filter(Boolean))
  const orderIdsToUpdate = ownedOrders
    .filter((order) => !blockedIds.has(order.id))
    .map((order) => order.id)
  if (orderIdsToUpdate.length === 0) return { updated: 0, errors }
  let result: Array<{ id: string }>
  try {
    result = await db.transaction(async (tx) => {
    // Lock before deciding whether this is the first shipment transition.
    // This serializes concurrent manual updates for the same order and prevents
    // a double inventory deduction.
    const lockedOrders = await tx
      .select({ id: orders.id, status: orders.status, mappedAt: orders.mappedAt, rawData: orders.rawData })
      .from(orders)
      .where(and(eq(orders.userId, userId), inArray(orders.id, orderIdsToUpdate)))
      .for('update')

    const lockedIds = new Set(lockedOrders.map((order) => order.id))
    const missingAfterLock = orderIdsToUpdate
      .filter((orderId) => !lockedIds.has(orderId))
      .map((orderId) => ({ orderId, error: 'Order not found' }))
    errors.push(...missingAfterLock)

    errors.push(...lockedOrders
      .filter((order) => isPreMappingSetSourceParent(order.rawData))
      .map((order) => ({ orderId: order.id, error: '세트 분리 원본 주문의 상태를 변경할 수 없습니다.' })))
    const lockedBlockedIds = new Set(errors.map((error) => error.orderId).filter(Boolean))
    const updateableOrders = lockedOrders.filter((order) => !lockedBlockedIds.has(order.id))
    if (updateableOrders.length === 0) return []

    const updatedOrders = await tx
      .update(orders)
      .set({
        status: newStatus,
        previousStatus: null,
        isHeld: false,
        holdReason: null,
        heldAt: null,
        ...(newStatus === 'preparing' ? { preparingAt: new Date() } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(orders.userId, userId), inArray(orders.id, updateableOrders.map((order) => order.id))))
      .returning({ id: orders.id })

    await logOrderChanges(updateableOrders.map((order) => ({
      orderId: order.id,
      userId,
      action: 'status.changed',
      title: '주문상태변경',
      description: `${order.status} → ${newStatus}`,
      before: { status: order.status },
      after: { status: newStatus },
      metadata: { source: 'manual-bulk' },
    })), tx)

    const ordersToDeduct = updateableOrders.filter((order) => requiresInventoryDeduction(order.status, newStatus))
    if (ordersToDeduct.length > 0) {
      const orderIdsToDeduct = ordersToDeduct.map((order) => order.id)
      await lockOrderItemsForOrders(tx, userId, orderIdsToDeduct)
      for (const orderId of orderIdsToDeduct) {
        await deductForOrder(tx, userId, orderId)
      }
    }

    const ordersToRestore = updateableOrders.filter((order) => requiresInventoryRestore(order.status, newStatus))
    if (ordersToRestore.length > 0) {
      for (const order of ordersToRestore) {
        await restoreForOrder(tx, userId, order.id)
      }
    }

      return updatedOrders
    })
  } catch (error) {
    return {
      updated: 0,
      errors: [{
        orderId: '',
        error: error instanceof Error ? error.message : '주문 상태를 변경하지 못했습니다.',
      }],
    }
  }

  return { updated: result.length, errors }
}
