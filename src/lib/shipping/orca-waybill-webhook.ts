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

export async function notifyOrcaWaybillCancelRecalled(
  payload: OrcaWaybillCancelRecalledPayload,
): Promise<boolean> {
  const rawUrl = process.env.ORCA_INQUIRY_WEBHOOK_URL?.trim()
  if (!rawUrl) return false

  let parsedUrl: URL
  try {
    parsedUrl = new URL(rawUrl)
  } catch {
    return false
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return false
  }

  try {
    const res = await fetch(parsedUrl.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000),
    })
    return res.ok
  } catch {
    return false
  }
}
