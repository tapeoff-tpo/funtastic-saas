/**
 * GET / POST /api/shipping/scan
 *
 * 바코드 스캔 캐시 조회 및 스캔 처리 (KST Asia/Seoul 기준).
 * 운송장번호로 동일 송장 묶음(합포장 포함) 전체 주문·클레임을 전수 검사하여
 * 취소·취소요청·출고보류·활성 취소클레임·부분취소 합포장 건을 서버/트랜잭션 차원에서 100% 차단합니다.
 *
 * - 취소/보류/부분취소 합포장 차단: HTTP 409 + blocked=true + errorCode + ttsText='오류입니다' + 물류 차단시각 기록.
 *   상태 전이(shippedAt/uploadStatus/orders.status) 및 재고 차감 0건.
 * - 기출고(orders.status IN shipped/delivering/delivered) 또는 전송완료(upload_status IN uploaded/confirmed):
 *   DB 상태를 절대 다운그레이드하지 않고 duplicate + alreadyShipped=true 반환.
 * - 정상: 트랜잭션 잠금 재검증 후 shippedAt 기록, uploadStatus='pending', orders.status preparing -> ready 승격.
 * - 중복: 오늘(KST) 이미 스캔된 운송장.
 * - 비정상: 시스템에 없거나 물류메세지 확인 필요 주문.
 */

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { shipments, orders, orderItems, scanLogs, claims } from '@/lib/db/schema'
import { eq, and, gte, count, inArray, notInArray, sql } from 'drizzle-orm'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getKstStartOfDay } from '@/lib/shipping/kst-date'
import { normalizeTrackingNumber } from '@/lib/shipping/tracking-number'
import {
  buildExternalBlockedEvaluation,
  classifyCancelOrHoldStatus,
  evaluateWaybillGroup,
  findRegisteredBlockedWaybill,
  findShipmentsForWaybill,
  loadOrderItemsAndClaimsForRows,
  recordLogisticsBlockedScan,
} from '@/lib/shipping/cancelled-waybill-recall'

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
              AND COALESCE(${orders.marketplaceCollectionStatus}, '') <> 'cancelled'
              AND COALESCE(${orders.marketplaceStatus}, '') !~* '(취소|cancel|출고보류|출고중지|발송중지|shipping_hold)'
              AND NOT EXISTS (
                SELECT 1 FROM ${claims}
                WHERE ${claims.userId} = ${workspaceUserId}::uuid
                  AND ${claims.claimType} = 'cancel'
                  AND ${claims.claimStatus} NOT IN ('rejected', 'withdrawn')
                  AND (
                    ${claims.orderId} = ${orders.id}
                    OR (
                      ${claims.orderId} IS NULL
                      AND ${claims.marketplaceId} = ${orders.marketplaceId}
                      AND COALESCE(${claims.rawData}->>'marketplaceOrderId', '') = ${orders.marketplaceOrderId}
                    )
                  )
              )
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

  const matchingShipments = await findShipmentsForWaybill(workspaceUserId, rawScanValue)

  // 최우선 가드 0: SaaS shipments/orders에 미등록된 사방넷·외부 선출력 취소송장(오너클랜 등) 직접 차단
  if (matchingShipments.length === 0) {
    const externalBlocked = await findRegisteredBlockedWaybill(workspaceUserId, rawScanValue)
    if (externalBlocked) {
      const now = new Date()
      const extEval = buildExternalBlockedEvaluation(externalBlocked)
      await db.insert(scanLogs).values({
        userId: workspaceUserId,
        shipmentId: null,
        orderId: externalBlocked.externalOrderId ?? null,
        trackingNumber: extEval.normalizedTrackingNumber,
        status: 'not_found',
      })
      const recallInfo = await recordLogisticsBlockedScan({
        workspaceUserId,
        actorUserId: user.id,
        evaluation: extEval,
        now,
      })
      return NextResponse.json(
        {
          status: 'blocked',
          blocked: true,
          errorCode: extEval.errorCode ?? 'CANCELLED_ORDER_BLOCKED',
          ttsText: extEval.ttsText ?? '오류입니다',
          tts: extEval.ttsText ?? '오류입니다',
          bannerTitle: extEval.bannerTitle,
          actionInstruction: extEval.actionInstruction,
          message: extEval.actionInstruction,
          trackingNumber: extEval.trackingNumber,
          normalizedTrackingNumber: extEval.normalizedTrackingNumber,
          carrierId: extEval.carrierId,
          carrierName: extEval.carrierName,
          isPartialCancelCombined: false,
          recallType: extEval.recallType,
          recallTypeLabel: extEval.recallTypeLabel,
          sourceType: externalBlocked.sourceType,
          blockedOrders: extEval.blockedOrders,
          remainingNormalOrders: [],
          waybillRecallStatus: recallInfo.recallStatus,
          logisticsBlockedAt: recallInfo.logisticsBlockedAt,
        },
        { status: 409 },
      )
    }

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

  // ── HARD BLOCK 1: 동일 송장(합포장 묶음 포함) 전체 주문·클레임 전수 취소/보류 검사 ──
  const { itemsByOrderId, candidateClaims } = await loadOrderItemsAndClaimsForRows(
    workspaceUserId,
    groupedShipments,
  )
  let evaluation = evaluateWaybillGroup(groupedShipments, itemsByOrderId, candidateClaims)

  // SaaS shipments/orders에 존재하지만 아직 취소 미반영된 송장 또는 이미 사무실에서 폐기된 구 송장도 최우선 차단
  if (!evaluation.blocked) {
    const externalBlocked = await findRegisteredBlockedWaybill(workspaceUserId, matchedTrackingNumber)
    if (
      externalBlocked
      && (externalBlocked.recallStatus === 'pending'
        || externalBlocked.recallStatus === 'recalled_and_discarded'
        || externalBlocked.discardedWaybillKind === 'discarded_unshipped_waybill')
    ) {
      evaluation = buildExternalBlockedEvaluation(externalBlocked)
    }
  }

  if (evaluation.blocked && evaluation.errorCode) {
    const now = new Date()
    await db.insert(scanLogs).values(
      groupedShipments.map((shipment) => ({
        userId: workspaceUserId,
        shipmentId: shipment.shipmentId,
        orderId: shipment.orderId,
        trackingNumber: matchedTrackingNumber,
        status: 'not_found',
      })),
    )

    const recallInfo = await recordLogisticsBlockedScan({
      workspaceUserId,
      actorUserId: user.id,
      evaluation,
      now,
    })

    return NextResponse.json(
      {
        status: 'blocked',
        blocked: true,
        errorCode: evaluation.errorCode,
        ttsText: evaluation.ttsText ?? '오류입니다',
        tts: evaluation.ttsText ?? '오류입니다',
        bannerTitle: evaluation.bannerTitle,
        actionInstruction: evaluation.actionInstruction,
        message: evaluation.actionInstruction,
        trackingNumber: evaluation.trackingNumber,
        normalizedTrackingNumber: evaluation.normalizedTrackingNumber,
        carrierId: evaluation.carrierId,
        carrierName: evaluation.carrierName,
        isPartialCancelCombined: evaluation.isPartialCancelCombined,
        recallType: evaluation.recallType,
        recallTypeLabel: evaluation.recallTypeLabel,
        blockedOrders: evaluation.blockedOrders,
        remainingNormalOrders: evaluation.remainingNormalOrders,
        waybillRecallStatus: recallInfo.recallStatus,
        logisticsBlockedAt: recallInfo.logisticsBlockedAt,
      },
      { status: 409 },
    )
  }

  // 비정상(물류메세지 확인 필요): 취소/보류는 아니지만 물류메세지가 존재하는 묶음
  const logisticsMessageGroup = groupedShipments.filter((shipment) =>
    Boolean(shipment.logisticsMessage?.trim()),
  )
  if (logisticsMessageGroup.length > 0) {
    await db.insert(scanLogs).values(
      groupedShipments.map((shipment) => ({
        userId: workspaceUserId,
        shipmentId: shipment.shipmentId,
        orderId: shipment.orderId,
        trackingNumber: matchedTrackingNumber,
        status: 'not_found',
      })),
    )
    return NextResponse.json({
      status: 'not_found',
      message: '비정상입니다: 같은 주문묶음 안에 물류메세지 확인이 필요한 주문이 있습니다',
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
      shipmentId: shipment.shipmentId,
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
      shipmentId: shipment.shipmentId,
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

  // 정상: 트랜잭션 내부 행 잠금(FOR UPDATE)으로 동시 취소/보류 전환 여부를 최종 검증한 뒤 출고준비(ready)로 승격
  const now = new Date()
  const pendingShipmentIds = pendingShipments.map((shipment) => shipment.shipmentId)
  const pendingOrderIds = Array.from(new Set(pendingShipments.map((shipment) => shipment.orderId)))
  const allGroupOrderIds = Array.from(new Set(groupedShipments.map((shipment) => shipment.orderId)))

  const txResult = await db.transaction(async (tx) => {
    const lockedOrders = await tx
      .select({
        id: orders.id,
        status: orders.status,
        isHeld: orders.isHeld,
        marketplaceStatus: orders.marketplaceStatus,
        marketplaceCollectionStatus: orders.marketplaceCollectionStatus,
      })
      .from(orders)
      .where(and(eq(orders.userId, workspaceUserId), inArray(orders.id, allGroupOrderIds)))
      .for('update')

    const raceBlocked = lockedOrders.some(
      (ord) =>
        ord.isHeld
        || classifyCancelOrHoldStatus(ord.status) !== null
        || classifyCancelOrHoldStatus(ord.marketplaceStatus) !== null
        || ord.marketplaceCollectionStatus === 'cancelled',
    )
    if (raceBlocked) {
      return { blockedInTx: true as const }
    }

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
        .where(
          and(
            inArray(orders.id, pendingOrderIds),
            eq(orders.status, 'preparing'),
            eq(orders.isHeld, false),
          ),
        )
    }

    return { blockedInTx: false as const }
  })

  if (txResult.blockedInTx) {
    // Re-evaluate fresh state and return standard 409 hard-block
    const freshRows = await findShipmentsForWaybill(workspaceUserId, rawScanValue)
    const freshMeta = await loadOrderItemsAndClaimsForRows(workspaceUserId, freshRows)
    const freshEval = evaluateWaybillGroup(freshRows, freshMeta.itemsByOrderId, freshMeta.candidateClaims)
    const recallInfo = await recordLogisticsBlockedScan({
      workspaceUserId,
      actorUserId: user.id,
      evaluation: freshEval,
      now,
    })
    return NextResponse.json(
      {
        status: 'blocked',
        blocked: true,
        errorCode: freshEval.errorCode ?? 'CANCELLED_ORDER_BLOCKED',
        ttsText: freshEval.ttsText ?? '오류입니다',
        tts: freshEval.ttsText ?? '오류입니다',
        bannerTitle: freshEval.bannerTitle ?? '출고 금지 (취소건)',
        actionInstruction:
          freshEval.actionInstruction
          ?? '출고 금지 (취소건) — 현장에서 폐기하지 말고 송장을 사무실로 전달해 주세요!',
        message:
          freshEval.actionInstruction
          ?? '출고 금지 (취소건) — 현장에서 폐기하지 말고 송장을 사무실로 전달해 주세요!',
        trackingNumber: freshEval.trackingNumber,
        normalizedTrackingNumber: freshEval.normalizedTrackingNumber,
        carrierId: freshEval.carrierId,
        carrierName: freshEval.carrierName,
        isPartialCancelCombined: freshEval.isPartialCancelCombined,
        recallType: freshEval.recallType,
        recallTypeLabel: freshEval.recallTypeLabel,
        blockedOrders: freshEval.blockedOrders,
        remainingNormalOrders: freshEval.remainingNormalOrders,
        waybillRecallStatus: recallInfo.recallStatus,
        logisticsBlockedAt: recallInfo.logisticsBlockedAt,
      },
      { status: 409 },
    )
  }

  await db.insert(scanLogs).values(
    pendingShipments.map((shipment) => ({
      userId: workspaceUserId,
      shipmentId: shipment.shipmentId,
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
