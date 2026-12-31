/**
 * Non-blocking Orca webhook dispatcher for office cancelled-waybill recall confirmation.
 * Reuses the existing `ORCA_INQUIRY_WEBHOOK_URL` environment variable with a 4-second
 * AbortSignal timeout so Vercel Serverless completes the POST before freezing while
 * never failing the recall scan HTTP 200 response.
 */

export interface OrcaWaybillCancelRecalledOrder {
  marketplaceId: string
  marketplaceOrderId: string | null
  orderId: string | null
}

export interface OrcaWaybillCancelRecalledPayload {
  event: 'waybill.cancel_recalled'
  trackingNumber: string
  marketplaceId: string
  marketplaceOrderId: string | null
  orderId: string | null
  recallType: string
  cancelledOrders: OrcaWaybillCancelRecalledOrder[]
  recalledAt: string
}

export interface OrcaInboundPicklistShareItem {
  rank: number
  sku: string
  productDisplayName: string
  location: string | null
  boxNo: string | null
  palletTag: string | null
  inboundQty: number
  separateQty: number
  remainingPutawayQty: number
  invoiceCount: number
  supplyStatus: string
}

export interface OrcaInboundPicklistSharePayload {
  event: 'inbound.picklist_share_requested'
  targetDate: string
  selectedScheduleKey: string | null
  requestedBy: string
  requestedAt: string
  summary: {
    skuCount: number
    totalInboundQty: number
    totalSeparateQty: number
    totalRemainingPutawayQty: number
    shippableOrderCount: number
    companionNormalLineCount: number
    nextVesselSkuCount: number
    nextVesselQty: number
    cancelBlockedCount: number
    cancelBlockedMatchingTodayCount: number
    allSufficient: boolean
  }
  unloadingPicklist: OrcaInboundPicklistShareItem[]
  cancelBlockedMatchingTodayCount: number
  shareText: string
}

async function postOrcaWebhook(payload: unknown): Promise<{ configured: boolean; sent: boolean }> {
  const rawUrl = process.env.ORCA_INQUIRY_WEBHOOK_URL?.trim()
  if (!rawUrl) return { configured: false, sent: false }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(rawUrl)
  } catch {
    return { configured: false, sent: false }
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { configured: false, sent: false }
  }

  try {
    const res = await fetch(parsedUrl.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000),
    })
    return { configured: true, sent: res.ok }
  } catch {
    return { configured: true, sent: false }
  }
}

export async function notifyOrcaWaybillCancelRecalled(
  payload: OrcaWaybillCancelRecalledPayload,
): Promise<boolean> {
  const result = await postOrcaWebhook(payload)
  return result.sent
}

export async function notifyOrcaInboundPicklistShareRequested(
  payload: OrcaInboundPicklistSharePayload,
): Promise<{ configured: boolean; sent: boolean }> {
  return postOrcaWebhook(payload)
}
