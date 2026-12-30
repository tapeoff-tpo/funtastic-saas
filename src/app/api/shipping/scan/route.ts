/**
 * GET / POST /api/shipping/scan
 *
 * 바코드 스캔 캐시 조회 및 스캔 처리 (KST Asia/Seoul 기준).
 * 운송장번호로 shipments 조회 → 정상/중복(기출고 포함)/비정상 판정.
 *
 * - 기출고(orders.status IN shipped/delivering/delivered) 또는 전송완료(upload_status IN uploaded/confirmed):
 *   DB 상태를 절대 다운그레이드하지 않고 duplicate + alreadyShipped=true 반환.
 * - 정상: shippedAt 기록, uploadStatus = 'pending', orders.status preparing -> ready 승격.
 * - 중복: 오늘(KST) 이미 스캔된 운송장.
 * - 비정상: 시스템에 없거나 보류/취소/물류메세지 주문.
 */

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { shipments, orders, orderItems, scanLogs } from '@/lib/db/schema'
import { eq, and, gte, count, or, inArray, notInArray, sql } from 'drizzle-orm'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getKstStartOfDay } from '@/lib/shipping/kst-date'
import { normalizeTrackingNumber } from '@/lib/shipping/tracking-number'

const SHIPPED_ORDER_STATUSES = new Set(['shipped', 'delivering', 'delivered'])
const UPLOADED_SHIPMENT_STATUSES = new Set(['uploaded', 'confirmed'])

export async function GET() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const todayStart = getKstStartOfDay()
  const todayStartIso = todayStart.toISOString()

  type ScanCacheQueryRow = {
    shipments: Array<{
      trackingNumber: string
      carrierName: string
      shippedAt: string | null
      uploadStatus: string
      orderStatus: string
      recipientName: string | null
      marketplaceId: string | null
      marketplaceOrderId: string | null
    }> | null
    todayCount: number | string | null
  }

  const rawResult = await db.execute<ScanCacheQueryRow>(sql`
    SELECT
      COALESCE(
        (
          SELECT json_agg(row_data) FROM (
            SELECT
              ${shipments.trackingNumber} AS "trackingNumber",
              ${shipments.carrierName} AS "carrierName",
              ${shipments.shippedAt} AS "shippedAt",
              ${shipments.uploadStatus} AS "uploadStatus",
              ${orders.status} AS "orderStatus",
              ${orders.recipientName} AS "recipientName",
              ${orders.marketplaceId} AS "marketplaceId",
              ${orders.marketplaceOrderId} AS "marketplaceOrderId"
            FROM ${shipments}
            INNER JOIN ${orders} ON ${orders.id} = ${shipments.orderId}
            WHERE ${shipments.userId} = ${workspaceUserId}::uuid
              AND ${orders.isHeld} = false
              AND ${orders.status} IN ('preparing', 'ready')
          ) row_data
        ),
        '[]'::json
      ) AS shipments,
      (
        SELECT COUNT(*)::int
        FROM ${shipments}
        WHERE ${shipments.userId} = ${workspaceUserId}::uuid
          AND ${shipments.shippedAt} >= ${todayStartIso}::timestamptz
      ) AS "todayCount"
  `)

  const summary = (
    Array.isArray(rawResult)
      ? rawResult
      : (rawResult && typeof rawResult === 'object' && 'rows' in rawResult && Array.isArray((rawResult as { rows: unknown }).rows))
        ? (rawResult as { rows: ScanCacheQueryRow[] }).rows
        : []
  )[0]
  const rows = summary?.shipments ?? []
  const readyPendingCount = rows.filter(
    (row) => row.orderStatus === 'ready' && row.uploadStatus === 'pending',
  ).length

  return NextResponse.json({
    shipments: rows.map((row) => ({
      trackingNumber: row.trackingNumber,
      carrierName: row.carrierName,
      shippedToday: Boolean(row.shippedAt && new Date(row.shippedAt) >= todayStart),
      orderStatus: row.orderStatus,
      uploadStatus: row.uploadStatus,
      order: row.recipientName
        ? {
            recipientName: row.recipientName,
            marketplaceId: row.marketplaceId ?? '',
            marketplaceOrderId: row.marketplaceOrderId ?? '',
          }
        : null,
    })),
    todayCount: Number(summary?.todayCount ?? 0),
    readyPendingCount,
  })
}

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  let body: { trackingNumber: string; includeTodayCount?: boolean }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const rawScanValue = String(body.trackingNumber ?? '').trim()
  const scanValue = normalizeTrackingNumber(rawScanValue)
  if (!scanValue) {
    return NextResponse.json({ error: '운송장번호 없음' }, { status: 400 })
  }
  const workspaceUserId = await getWorkspaceUserId(user.id)

  const shipmentSelect = {
    id: shipments.id,
    orderId: shipments.orderId,
    trackingNumber: shipments.trackingNumber,
    carrierId: shipments.carrierId,
    carrierName: shipments.carrierName,
    shippedAt: shipments.shippedAt,
    uploadStatus: shipments.uploadStatus,
    orderStatus: orders.status,
    isHeld: orders.isHeld,
    logisticsMessage: orders.logisticsMessage,
    marketplaceStatus: orders.marketplaceStatus,
    marketplaceId: orders.marketplaceId,
    marketplaceOrderId: orders.marketplaceOrderId,
  }

  const exactTrackingShipments = await db
    .select(shipmentSelect)
    .from(shipments)
    .innerJoin(orders, eq(orders.id, shipments.orderId))
    .where(
      and(
        eq(shipments.userId, workspaceUserId),
        eq(shipments.normalizedTrackingNumber, scanValue),
      ),
    )

  const matchingShipments =
    exactTrackingShipments.length > 0
      ? exactTrackingShipments
      : await db
          .select(shipmentSelect)
          .from(shipments)
          .innerJoin(orders, eq(orders.id, shipments.orderId))
          .where(
            and(
              eq(shipments.userId, workspaceUserId),
              or(
                eq(
                  sql<string>`upper(regexp_replace(${shipments.trackingNumber}, '[^0-9A-Za-z]', '', 'g'))`,
                  scanValue,
                ),
                eq(orders.marketplaceOrderId, rawScanValue),
                eq(orders.marketplaceOrderId, scanValue),
                eq(orders.internalNo, rawScanValue),
                eq(orders.internalNo, scanValue),
              ),
            ),
          )

  // 비정상: 시스템에 없는 운송장
  if (matchingShipments.length === 0) {
    await db.insert(scanLogs).values({
      userId: workspaceUserId,
      shipmentId: null,
      orderId: null,
      trackingNumber: scanValue,
      status: 'not_found',
    })
    return NextResponse.json({
      status: 'not_found',
      message: '비정상입니다',
      tts: '비정상입니다',
    })
  }

  const matchedTrackingNumber = normalizeTrackingNumber(
    matchingShipments[0]?.trackingNumber ?? scanValue,
  )
  const groupedShipments = matchingShipments
  const invalidGroup = groupedShipments.filter(
    (shipment) =>
      shipment.isHeld
      || shipment.orderStatus === 'cancelled'
      || Boolean(shipment.logisticsMessage?.trim()),
  )
  if (invalidGroup.length > 0) {
    await db.insert(scanLogs).values(
      groupedShipments.map((shipment) => ({
        userId: workspaceUserId,
        shipmentId: shipment.id,
        orderId: shipment.orderId,
        trackingNumber: matchedTrackingNumber,
        status: 'not_found',
      })),
    )
    return NextResponse.json({
      status: 'not_found',
      message: '비정상입니다: 같은 주문묶음 안에 처리할 수 없는 주문이 있습니다',
      tts: '비정상입니다',
    })
  }

  // 안전 가드 1: 이미 출고완료(shipped/delivering/delivered) 또는 송장 전송 완료(uploaded/confirmed) 주문 재스캔 차단
  // 절대 upload_status를 'pending'으로 다운그레이드하지 않습니다.
  const alreadyShippedOrUploaded = groupedShipments.filter(
    (shipment) =>
      SHIPPED_ORDER_STATUSES.has(shipment.orderStatus)
      || UPLOADED_SHIPMENT_STATUSES.has(shipment.uploadStatus),
  )
  if (alreadyShippedOrUploaded.length > 0) {
    const shipment = alreadyShippedOrUploaded[0]
    const [order] = await db
      .select({
        recipientName: orders.recipientName,
        marketplaceId: orders.marketplaceId,
        marketplaceOrderId: orders.marketplaceOrderId,
      })
      .from(orders)
      .where(eq(orders.id, shipment.orderId))
      .limit(1)

    await db.insert(scanLogs).values({
      userId: workspaceUserId,
      shipmentId: shipment.id,
      orderId: shipment.orderId,
      trackingNumber: matchedTrackingNumber,
      status: 'duplicate',
    })

    return NextResponse.json({
      status: 'duplicate',
      alreadyShipped: true,
      message: '이미 출고(송장 전송) 완료된 주문입니다',
      tts: '이미 출고 완료된 주문입니다',
      order: order ?? null,
    })
  }

  // 안전 가드 2: KST(Asia/Seoul) 00:00 기준 오늘 이미 스캔된 송장 중복 판정
  const todayStart = getKstStartOfDay()
  const pendingShipments = groupedShipments.filter(
    (shipment) => !shipment.shippedAt || new Date(shipment.shippedAt) < todayStart,
  )
  if (pendingShipments.length === 0) {
    const shipment = groupedShipments[0]
    const [order] = await db
      .select({
        recipientName: orders.recipientName,
        marketplaceId: orders.marketplaceId,
        marketplaceOrderId: orders.marketplaceOrderId,
      })
      .from(orders)
      .where(eq(orders.id, shipment.orderId))
      .limit(1)

    await db.insert(scanLogs).values({
      userId: workspaceUserId,
      shipmentId: shipment.id,
      orderId: shipment.orderId,
      trackingNumber: matchedTrackingNumber,
      status: 'duplicate',
    })

    return NextResponse.json({
      status: 'duplicate',
      alreadyShipped: false,
      message: '중복입니다',
      tts: '중복입니다',
      order: order ?? null,
    })
  }

  // 정상: 출고 스캔 기록 + 주문 상태를 출고준비(ready)로 전환
  const now = new Date()
  const pendingShipmentIds = pendingShipments.map((shipment) => shipment.id)
  const pendingOrderIds = pendingShipments.map((shipment) => shipment.orderId)

  await db.transaction(async (tx) => {
    await tx
      .update(shipments)
      .set({
        shippedAt: now,
        uploadStatus: 'pending',
        updatedAt: now,
      })
      .where(
        and(
          inArray(shipments.id, pendingShipmentIds),
          notInArray(shipments.uploadStatus, ['uploaded', 'confirmed']),
        ),
      )

    if (pendingOrderIds.length > 0) {
      await tx
        .update(orders)
        .set({ status: 'ready', updatedAt: now })
        .where(and(inArray(orders.id, pendingOrderIds), eq(orders.status, 'preparing')))
    }
  })

  await db.insert(scanLogs).values(
    pendingShipments.map((shipment) => ({
      userId: workspaceUserId,
      shipmentId: shipment.id,
      orderId: shipment.orderId,
      trackingNumber: matchedTrackingNumber,
      status: 'ok',
    })),
  )

  const primaryShipment = pendingShipments[0]

  const [order] = await db
    .select({
      id: orders.id,
      recipientName: orders.recipientName,
      recipientPhone: orders.recipientPhone,
      marketplaceId: orders.marketplaceId,
      marketplaceOrderId: orders.marketplaceOrderId,
    })
    .from(orders)
    .where(eq(orders.id, primaryShipment.orderId))
    .limit(1)

  const items = order
    ? await db
        .select({ productName: orderItems.productName, quantity: orderItems.quantity })
        .from(orderItems)
        .where(eq(orderItems.orderId, order.id))
    : []

  const todayCount =
    body.includeTodayCount === false
      ? null
      : await db
          .select({ value: count() })
          .from(shipments)
          .where(
            and(eq(shipments.userId, workspaceUserId), gte(shipments.shippedAt, todayStart)),
          )

  return NextResponse.json({
    status: 'ok',
    message: '정상입니다',
    tts: '정상입니다',
    trackingNumber: matchedTrackingNumber,
    carrierId: primaryShipment.carrierId,
    carrierName: primaryShipment.carrierName,
    order: order ?? null,
    items,
    todayCount: todayCount ? Number(todayCount[0]?.value ?? 0) : undefined,
    processedCount: pendingShipments.length,
  })
}
