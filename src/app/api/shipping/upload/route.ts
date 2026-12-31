/**
 * POST /api/shipping/upload
 *
 * 스캔 완료된 shipments를 각 마켓플레이스 API로 운송장 전송.
 * body: { shipmentIds?: string[] }  — 없으면 오늘 pending 전체 처리
 *
 * 각 shipment → order → adapter.uploadInvoice() 순으로 처리.
 */

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { shipments, orders, marketplaceConnections, jobLogs, claims } from '@/lib/db/schema'
import { eq, and, inArray, isNotNull, gte, ne, or, sql } from 'drizzle-orm'
import { readCredential } from '@/lib/auth/admin'
import { marketplaceRegistry } from '@/lib/marketplace/registry'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getIntegrationMethod } from '@/lib/marketplace/integration-methods'
import { getKstStartOfDay } from '@/lib/shipping/kst-date'
import { markShipmentUploadedAndOrderShipped } from '@/lib/shipping/upload-status'
import { logOrderChange } from '@/lib/orders/change-log'
import { getMarketplaceScrapeQueue, queueInvoiceUploadJob } from '@/lib/jobs/queues'
import '@/lib/marketplace/adapters/configs'

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const workspaceUserId = await getWorkspaceUserId(user.id)

  let body: { shipmentIds?: string[]; orderIds?: string[] } = {}
  try { body = await req.json() } catch { /* empty body = upload all today's pending */ }

  // Fetch target shipments (KST Asia/Seoul day boundary + include prior-day 'ready' pending uploads)
  const todayStart = getKstStartOfDay()
  const targetConditions = [
    eq(shipments.userId, workspaceUserId),
    isNotNull(shipments.trackingNumber),
    eq(orders.isHeld, false),
    ne(orders.status, 'cancelled'),
    sql`COALESCE(${orders.marketplaceCollectionStatus}, '') <> 'cancelled'`,
    sql`NOT EXISTS (
      SELECT 1 FROM ${claims}
      WHERE ${claims.userId} = ${workspaceUserId}::uuid
        AND ${claims.claimType} = 'cancel'
        AND ${claims.claimStatus} NOT IN ('rejected', 'withdrawn')
        AND ${claims.orderId} = ${orders.id}
    )`,
  ]

  if (body.shipmentIds?.length) {
    targetConditions.push(inArray(shipments.id, body.shipmentIds))
  } else if (body.orderIds?.length) {
    targetConditions.push(inArray(shipments.orderId, body.orderIds))
  } else {
    targetConditions.push(eq(shipments.uploadStatus, 'pending'))
    targetConditions.push(
      or(
        and(isNotNull(shipments.shippedAt), gte(shipments.shippedAt, todayStart)),
        eq(orders.status, 'ready'),
      )!,
    )
  }

  let targetShipments = await db
    .select({
      id: shipments.id,
      orderId: shipments.orderId,
      trackingNumber: shipments.trackingNumber,
      carrierId: shipments.carrierId,
      uploadStatus: shipments.uploadStatus,
      uploadAttempts: shipments.uploadAttempts,
    })
    .from(shipments)
    .innerJoin(orders, eq(shipments.orderId, orders.id))
    .where(and(...targetConditions))

  if (targetShipments.length === 0) {
    return NextResponse.json({ message: '전송할 건이 없습니다', uploaded: 0, failed: 0, results: [] })
  }

  // Fetch related orders
  let orderIds = targetShipments.map((s) => s.orderId)
  let orderRows = await db
    .select({
      id: orders.id,
      marketplaceId: orders.marketplaceId,
      marketplaceOrderId: orders.marketplaceOrderId,
      connectionId: orders.connectionId,
      rawData: orders.rawData,
      recipientName: orders.recipientName,
    })
    .from(orders)
    .where(inArray(orders.id, orderIds))

  if (body.orderIds?.length && targetShipments.length > 0) {
    const orderById = new Map(orderRows.map((o) => [o.id, o]))
    const siblingConditions = targetShipments.flatMap((shipment) => {
      const order = orderById.get(shipment.orderId)
      if (!order?.marketplaceOrderId || !shipment.trackingNumber || !shipment.carrierId) return []
      return [and(
        eq(orders.marketplaceId, order.marketplaceId),
        eq(orders.marketplaceOrderId, order.marketplaceOrderId),
        eq(shipments.trackingNumber, shipment.trackingNumber),
        eq(shipments.carrierId, shipment.carrierId),
      )]
    })

    if (siblingConditions.length > 0) {
      const siblingShipments = await db
        .select({
          id: shipments.id,
          orderId: shipments.orderId,
          trackingNumber: shipments.trackingNumber,
          carrierId: shipments.carrierId,
          uploadStatus: shipments.uploadStatus,
          uploadAttempts: shipments.uploadAttempts,
        })
        .from(shipments)
        .innerJoin(orders, eq(shipments.orderId, orders.id))
        .where(and(
          eq(shipments.userId, workspaceUserId),
          isNotNull(shipments.trackingNumber),
          or(...siblingConditions),
        ))

      const byShipmentId = new Map(targetShipments.map((shipment) => [shipment.id, shipment]))
      for (const shipment of siblingShipments) byShipmentId.set(shipment.id, shipment)
      targetShipments = Array.from(byShipmentId.values())
      orderIds = targetShipments.map((s) => s.orderId)
      orderRows = await db
        .select({
          id: orders.id,
          marketplaceId: orders.marketplaceId,
          marketplaceOrderId: orders.marketplaceOrderId,
          connectionId: orders.connectionId,
          rawData: orders.rawData,
          recipientName: orders.recipientName,
        })
        .from(orders)
        .where(inArray(orders.id, orderIds))
    }
  }

  const orderMap = new Map(orderRows.map((o) => [o.id, o]))
  const resultIdentity = (shipment: (typeof targetShipments)[number]) => ({
    shipmentId: shipment.id,
    orderId: shipment.orderId,
    marketplaceOrderId: orderMap.get(shipment.orderId)?.marketplaceOrderId ?? shipment.orderId,
    trackingNumber: shipment.trackingNumber,
  })

  const results: Array<{
    shipmentId: string
    orderId: string
    marketplaceOrderId: string
    trackingNumber: string
    success: boolean
    queued?: boolean
    jobLogId?: string
    error?: string
    marketplaceId?: string
  }> = []
  const queue = getMarketplaceScrapeQueue()

  // Group by marketplaceId + connectionId for adapter reuse
  const groups = new Map<string, typeof targetShipments>()
  for (const s of targetShipments) {
    const order = orderMap.get(s.orderId)
    if (!order) continue
    const key = `${order.marketplaceId}:${order.connectionId}`
    const g = groups.get(key) ?? []
    g.push(s)
    groups.set(key, g)
  }

  for (const [, groupShipments] of groups) {
    const order = orderMap.get(groupShipments[0].orderId)
    if (!order) continue
    const { marketplaceId, connectionId } = order

    // Skip if no connection (Excel import orders)
    if (!connectionId) {
      for (const s of groupShipments) {
        await markShipmentUploadedAndOrderShipped(s.id, s.orderId, s.uploadAttempts)
        results.push({ ...resultIdentity(s), success: true, marketplaceId })
      }
      continue
    }

    // Load adapter config + credentials
    let adapterConfig: ReturnType<typeof marketplaceRegistry.get> | null = null
    try { adapterConfig = marketplaceRegistry.get(marketplaceId) } catch {
      for (const s of groupShipments) {
        results.push({ ...resultIdentity(s), success: false, error: `${marketplaceId}: 어댑터 미등록`, marketplaceId })
      }
      continue
    }

    // Get storeAlias for credential key suffix
    const [conn] = await db
      .select({
        storeAlias: marketplaceConnections.storeAlias,
        authType: marketplaceConnections.authType,
        isManual: marketplaceConnections.isManual,
      })
      .from(marketplaceConnections)
      .where(eq(marketplaceConnections.id, connectionId))
      .limit(1)

    if (getIntegrationMethod(marketplaceId, { authType: conn?.authType, isManual: conn?.isManual }) === 'rpa') {
      for (const s of groupShipments) {
        const ord = orderMap.get(s.orderId)
        if (!ord) {
          results.push({
            ...resultIdentity(s),
            success: false,
            error: '주문 정보를 찾지 못했습니다.',
            marketplaceId,
          })
          continue
        }

        const [logRow] = await db
          .insert(jobLogs)
          .values({
            jobType: 'scrape-upload-invoice',
            marketplaceId,
            connectionId,
            status: 'queued',
            progressMessage: '로컬 마켓 에이전트 대기 중... PC에서 start-market-agent.cmd가 실행 중이어야 합니다.',
          })
          .returning({ id: jobLogs.id })

        await db.update(shipments).set({
          uploadStatus: 'uploading',
          marketplaceUploadError: null,
          updatedAt: new Date(),
        }).where(eq(shipments.id, s.id))
        await logOrderChange({
          orderId: s.orderId,
          userId: workspaceUserId,
          actorId: user.id,
          action: 'invoice.send_requested',
          title: 'RPA 송장 송신시작',
          description: s.trackingNumber,
          after: { uploadStatus: 'uploading', trackingNumber: s.trackingNumber },
          metadata: { shipmentId: s.id, marketplaceId },
        })

        await queue.add(
          `manual-scrape-invoice-${marketplaceId}-${Date.now()}-${s.id}`,
          {
            marketplaceId,
            connectionId,
            userId: workspaceUserId,
            jobType: 'upload-invoice',
            jobLogId: logRow.id,
            orderId: ord.marketplaceOrderId,
            shipmentId: s.id,
            invoice: {
              trackingNumber: s.trackingNumber,
              carrierId: s.carrierId,
              rawData: ord.rawData,
            },
          },
          {
            removeOnComplete: { count: 100 },
            removeOnFail: { count: 100 },
          },
        )

        results.push({
          ...resultIdentity(s),
          success: true,
          queued: true,
          jobLogId: logRow.id,
          marketplaceId,
        })
      }
      continue
    }

    const aliasTag = (conn?.storeAlias && conn.storeAlias !== 'default') ? `_${conn.storeAlias}` : ''

    let credError = false
    for (const key of adapterConfig.config.requiredCredentials) {
      const val = await readCredential(marketplaceId, workspaceUserId, `${key}${aliasTag}`)
      if (!val) { credError = true; break }
    }
    if (credError) {
      for (const s of groupShipments) {
        results.push({ ...resultIdentity(s), success: false, error: '인증 정보 없음', marketplaceId })
      }
      continue
    }

    for (const s of groupShipments) {
      const ord = orderMap.get(s.orderId)
      if (!ord) {
        results.push({ ...resultIdentity(s), success: false, error: '주문 정보를 찾지 못했습니다.', marketplaceId })
        continue
      }

      const [logRow] = await db
        .insert(jobLogs)
        .values({
          jobType: 'invoice-upload',
          marketplaceId,
          connectionId,
          status: 'queued',
          progressMessage: '송장 송신 작업 대기 중',
        })
        .returning({ id: jobLogs.id })

      await db.update(shipments).set({
        uploadStatus: 'uploading',
        marketplaceUploadError: null,
        updatedAt: new Date(),
      }).where(eq(shipments.id, s.id))
      await logOrderChange({
        orderId: s.orderId,
        userId: workspaceUserId,
        actorId: user.id,
        action: 'invoice.send_requested',
        title: 'API 송장 송신시작',
        description: s.trackingNumber,
        after: { uploadStatus: 'uploading', trackingNumber: s.trackingNumber },
        metadata: { shipmentId: s.id, marketplaceId },
      })

      try {
        await queueInvoiceUploadJob({
          orderId: s.orderId,
          shipmentId: s.id,
          userId: workspaceUserId,
          marketplaceId,
          marketplaceOrderId: ord.marketplaceOrderId,
          connectionId,
          trackingNumber: s.trackingNumber,
          carrierId: s.carrierId,
          attempt: s.uploadAttempts + 1,
          jobLogId: logRow.id,
        })

        results.push({
          ...resultIdentity(s),
          success: true,
          queued: true,
          jobLogId: logRow.id,
          marketplaceId,
        })
      } catch (error) {
        await db.update(shipments).set({
          uploadStatus: 'failed',
          marketplaceUploadError: error instanceof Error ? error.message : 'Unknown upload error',
          uploadAttempts: s.uploadAttempts + 1,
          updatedAt: new Date(),
        }).where(eq(shipments.id, s.id))
        results.push({
          ...resultIdentity(s),
          success: false,
          jobLogId: logRow.id,
          marketplaceId,
          error: error instanceof Error ? error.message : 'Unknown upload error',
        })
      }
    }
  }

  const queued = results.filter((r) => r.queued).length
  const uploaded = results.filter((r) => r.success && !r.queued).length
  const failed = results.filter((r) => !r.success).length
  const jobLogIds = results.flatMap((result) => result.jobLogId ? [result.jobLogId] : [])

  return NextResponse.json({ uploaded, queued, failed, total: results.length, results, jobLogIds })
}
