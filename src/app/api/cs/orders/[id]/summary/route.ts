import { NextRequest, NextResponse } from 'next/server'
import { and, desc, eq } from 'drizzle-orm'
import { createClient } from '@/lib/auth/server'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canUseMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  CLAIM_INSPECTION_VERDICT_LABELS,
  extractClaimInspectionFromRawData,
} from '@/lib/cs/claim-inspection'
import { db } from '@/lib/db'
import { claims, orderItems, orderMemos, orders, shipments } from '@/lib/db/schema'
import { MARKETPLACE_DISPLAY_NAMES } from '@/lib/marketplace/collect-options'
import { CLAIM_STATUS_LABELS } from '@/lib/orders/claim-status'
import type { ClaimStatus } from '@/lib/orders/types'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const ORDER_STATUS_LABELS: Record<string, string> = {
  new: '신규',
  confirmed: '확인',
  preparing: '출고대기',
  ready: '출고준비',
  shipped: '출고완료',
  delivering: '배송중',
  delivered: '배송완료',
  cancelled: '취소',
  return_requested: '반품요청',
  returned: '반품완료',
  exchange_requested: '교환요청',
  exchanged: '교환완료',
}

const CLAIM_TYPE_LABELS: Record<string, string> = {
  cancel: '취소',
  return: '반품',
  exchange: '교환',
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: '유효하지 않은 주문 ID입니다.' }, { status: 400 })
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await getUserMenuAccess(user.id)
  const canRead =
    Boolean(access)
    && ['/cs', '/cs/inquiries', '/orders/claims', '/orders'].some((menu) =>
      canUseMenu(access!, menu),
    )
  if (!canRead) {
    return NextResponse.json({ error: '주문 요약 조회 권한이 없습니다.' }, { status: 403 })
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)

  const [order] = await db
    .select({
      id: orders.id,
      internalNo: orders.internalNo,
      marketplaceId: orders.marketplaceId,
      marketplaceOrderId: orders.marketplaceOrderId,
      status: orders.status,
      marketplaceStatus: orders.marketplaceStatus,
      orderedAt: orders.orderedAt,
      totalAmount: orders.totalAmount,
      shippingFee: orders.shippingFee,
      buyerName: orders.buyerName,
      recipientName: orders.recipientName,
      deliveryMessage: orders.deliveryMessage,
      logisticsMessage: orders.logisticsMessage,
      isHeld: orders.isHeld,
      holdReason: orders.holdReason,
    })
    .from(orders)
    .where(and(eq(orders.id, id), eq(orders.userId, workspaceUserId)))
    .limit(1)

  if (!order) {
    return NextResponse.json({ error: '주문을 찾을 수 없습니다.' }, { status: 404 })
  }

  const [items, shipmentRows, claimRows, memoRows] = await Promise.all([
    db
      .select({
        id: orderItems.id,
        productName: orderItems.productName,
        optionText: orderItems.optionText,
        quantity: orderItems.quantity,
        unitPrice: orderItems.unitPrice,
        sku: orderItems.sku,
        lockedProductName: orderItems.lockedProductName,
        lockedOptionName: orderItems.lockedOptionName,
        lockedQuantity: orderItems.lockedQuantity,
        lockedSku: orderItems.lockedSku,
      })
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id)),
    db
      .select({
        id: shipments.id,
        carrierName: shipments.carrierName,
        trackingNumber: shipments.trackingNumber,
        uploadStatus: shipments.uploadStatus,
        shippedAt: shipments.shippedAt,
      })
      .from(shipments)
      .where(and(eq(shipments.orderId, order.id), eq(shipments.userId, workspaceUserId)))
      .orderBy(desc(shipments.createdAt)),
    db
      .select({
        id: claims.id,
        claimType: claims.claimType,
        claimStatus: claims.claimStatus,
        reason: claims.reason,
        rawData: claims.rawData,
        requestedAt: claims.requestedAt,
      })
      .from(claims)
      .where(and(eq(claims.orderId, order.id), eq(claims.userId, workspaceUserId)))
      .orderBy(desc(claims.requestedAt))
      .limit(10),
    db
      .select({
        id: orderMemos.id,
        memoType: orderMemos.memoType,
        content: orderMemos.content,
        createdAt: orderMemos.createdAt,
      })
      .from(orderMemos)
      .where(and(eq(orderMemos.orderId, order.id), eq(orderMemos.userId, workspaceUserId)))
      .orderBy(desc(orderMemos.createdAt))
      .limit(10),
  ])

  return NextResponse.json(
    {
      order: {
        id: order.id,
        internalNo: order.internalNo,
        marketplaceId: order.marketplaceId,
        marketplaceName: MARKETPLACE_DISPLAY_NAMES[order.marketplaceId] ?? order.marketplaceId,
        marketplaceOrderId: order.marketplaceOrderId,
        status: order.status,
        statusLabel: ORDER_STATUS_LABELS[order.status] ?? order.status,
        marketplaceStatus: order.marketplaceStatus,
        orderedAt: order.orderedAt.toISOString(),
        totalAmount: Number(order.totalAmount ?? 0),
        shippingFee: order.shippingFee != null ? Number(order.shippingFee) : null,
        buyerName: order.buyerName,
        recipientName: order.recipientName,
        deliveryMessage: order.deliveryMessage,
        logisticsMessage: order.logisticsMessage,
        isHeld: order.isHeld,
        holdReason: order.holdReason,
        items: items.map((item) => ({
          id: item.id,
          productName: item.lockedProductName ?? item.productName,
          optionName: item.lockedOptionName ?? item.optionText,
          sku: item.lockedSku ?? item.sku,
          quantity: item.lockedQuantity ?? item.quantity,
          unitPrice: Number(item.unitPrice ?? 0),
        })),
        shipments: shipmentRows.map((s) => ({
          id: s.id,
          carrierName: s.carrierName,
          trackingNumber: s.trackingNumber,
          uploadStatus: s.uploadStatus,
          shippedAt: s.shippedAt ? s.shippedAt.toISOString() : null,
        })),
        claims: claimRows.map((c) => {
          const insp = extractClaimInspectionFromRawData(c.rawData)
          return {
            id: c.id,
            claimType: c.claimType,
            claimTypeLabel: CLAIM_TYPE_LABELS[c.claimType] ?? c.claimType,
            claimStatus: c.claimStatus,
            claimStatusLabel: CLAIM_STATUS_LABELS[c.claimStatus as ClaimStatus] ?? c.claimStatus,
            reason: c.reason,
            requestedAt: c.requestedAt.toISOString(),
            inspectionSummary:
              insp?.status === 'done'
                ? `검수 완료 · ${CLAIM_INSPECTION_VERDICT_LABELS[insp.verdict]}`
                : null,
          }
        }),
        memos: memoRows.map((m) => ({
          id: m.id,
          memoType: m.memoType,
          content: m.content,
          createdAt: m.createdAt.toISOString(),
        })),
      },
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
