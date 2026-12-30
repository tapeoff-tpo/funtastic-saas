import { NextRequest, NextResponse } from 'next/server'
import { and, desc, eq, or, sql } from 'drizzle-orm'
import { createClient } from '@/lib/auth/server'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { extractClaimInspectionFromRawData } from '@/lib/cs/claim-inspection'
import { db } from '@/lib/db'
import { claims, orderItems, orders, shipments } from '@/lib/db/schema'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function readRawString(rawData: unknown, keys: readonly string[]): string | null {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return null
  const record = rawData as Record<string, unknown>
  for (const key of keys) {
    const val = record[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return null
}

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const q = req.nextUrl.searchParams.get('q')?.trim()
  if (!q) return NextResponse.json({ error: '검색어가 필요합니다.' }, { status: 400 })

  let orderId: string | null = null

  if (UUID_RE.test(q)) {
    const [match] = await db
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.userId, workspaceUserId), eq(orders.id, q)))
      .limit(1)
    orderId = match?.id ?? null
  }

  if (!orderId) {
    const [shipmentMatch] = await db
      .select({ orderId: shipments.orderId })
      .from(shipments)
      .where(and(eq(shipments.userId, workspaceUserId), eq(shipments.trackingNumber, q)))
      .limit(1)
    orderId = shipmentMatch?.orderId ?? null
  }

  if (!orderId) {
    const [orderMatch] = await db
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.userId, workspaceUserId),
          or(eq(orders.marketplaceOrderId, q), eq(orders.internalNo, q)),
        ),
      )
      .limit(1)
    orderId = orderMatch?.id ?? null
  }

  if (!orderId) {
    // Support looking up orderless claims (order_id IS NULL) by claim ID, marketplaceClaimId, or raw marketplaceOrderId.
    const claimPredicates = [
      eq(claims.marketplaceClaimId, q),
      sql`${claims.rawData}->>'marketplaceOrderId' = ${q}`,
    ]
    if (UUID_RE.test(q)) {
      claimPredicates.push(eq(claims.id, q))
    }
    const [standalone] = await db
      .select({
        id: claims.id,
        orderId: claims.orderId,
        marketplaceId: claims.marketplaceId,
        marketplaceClaimId: claims.marketplaceClaimId,
        claimType: claims.claimType,
        claimStatus: claims.claimStatus,
        reason: claims.reason,
        rawData: claims.rawData,
        requestedAt: claims.requestedAt,
      })
      .from(claims)
      .where(and(eq(claims.userId, workspaceUserId), or(...claimPredicates)))
      .orderBy(desc(claims.requestedAt))
      .limit(1)

    if (!standalone) {
      return NextResponse.json({ error: '주문 또는 클레임을 찾을 수 없습니다.' }, { status: 404 })
    }

    if (standalone.orderId) {
      orderId = standalone.orderId
    } else {
      return NextResponse.json({
        order: null,
        standaloneClaim: {
          id: standalone.id,
          marketplaceId: standalone.marketplaceId,
          marketplaceClaimId: standalone.marketplaceClaimId,
          marketplaceOrderId: readRawString(standalone.rawData, ['marketplaceOrderId']),
          claimType: standalone.claimType,
          claimStatus: standalone.claimStatus,
          reason: standalone.reason,
          productName: readRawString(standalone.rawData, [
            'productName',
            'productTitle',
            'itemTitle',
            'goods_name',
          ]),
          optionName: readRawString(standalone.rawData, ['optionName', 'optionText']),
          buyerName: readRawString(standalone.rawData, [
            'buyerName',
            'ordererCompanyName',
            'ordererName',
          ]),
          requestedAt: standalone.requestedAt,
          inspection: extractClaimInspectionFromRawData(standalone.rawData),
        },
      })
    }
  }

  const [order] = await db
    .select({
      id: orders.id,
      internalNo: orders.internalNo,
      marketplaceId: orders.marketplaceId,
      marketplaceOrderId: orders.marketplaceOrderId,
      status: orders.status,
      buyerName: orders.buyerName,
      recipientName: orders.recipientName,
      recipientPhone: orders.recipientPhone,
      recipientPhone2: orders.recipientPhone2,
      orderedAt: orders.orderedAt,
      collectedAt: orders.collectedAt,
      logisticsMessage: orders.logisticsMessage,
      deliveryMessage: orders.deliveryMessage,
    })
    .from(orders)
    .where(and(eq(orders.userId, workspaceUserId), eq(orders.id, orderId)))
    .limit(1)

  if (!order) return NextResponse.json({ error: '주문을 찾을 수 없습니다.' }, { status: 404 })

  const [items, claimRows, shipmentRows] = await Promise.all([
    db
      .select({
        id: orderItems.id,
        productName: orderItems.productName,
        optionText: orderItems.optionText,
        quantity: orderItems.quantity,
        sku: orderItems.sku,
      })
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id)),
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
      .where(and(eq(claims.userId, workspaceUserId), eq(claims.orderId, order.id)))
      .orderBy(desc(claims.requestedAt)),
    db
      .select({
        id: shipments.id,
        trackingNumber: shipments.trackingNumber,
        carrierName: shipments.carrierName,
        uploadStatus: shipments.uploadStatus,
      })
      .from(shipments)
      .where(and(eq(shipments.userId, workspaceUserId), eq(shipments.orderId, order.id)))
      .orderBy(desc(shipments.createdAt)),
  ])

  return NextResponse.json({
    order: {
      ...order,
      items,
      claims: claimRows.map((row) => ({
        id: row.id,
        claimType: row.claimType,
        claimStatus: row.claimStatus,
        reason: row.reason,
        requestedAt: row.requestedAt,
        inspection: extractClaimInspectionFromRawData(row.rawData),
      })),
      shipments: shipmentRows,
    },
    standaloneClaim: null,
  })
}
