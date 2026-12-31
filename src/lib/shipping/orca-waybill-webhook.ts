/**
 * Non-blocking Orca webhook dispatcher for office recall, 4-category scan,
 * warehouse return/exchange inspection, and inbound picklist sharing.
 *
 * Reuses `ORCA_INQUIRY_WEBHOOK_URL` with a 4-second AbortSignal timeout so Vercel
 * Serverless delivers the POST before freezing while never failing HTTP 200 responses.
 *
 * All payloads strictly exclude customer PII (names, phone numbers, addresses) and
 * populate the top-level Orca webhook `pick` fields:
 *   event, inquiryId, marketplaceId, externalInquiryId, holdReason,
 *   trackingNumber, marketplaceOrderId, orderId
 */

export type OfficeRecallCategory =
  | 'cancel'
  | 'unshipped_soldout'
  | 'exchange_return'
  | 'special_review'

export interface OrcaWaybillCancelRecalledOrder {
  marketplaceId: string
  marketplaceOrderId: string | null
  orderId: string | null
}

export interface OrcaWaybillItemSummary {
  sku: string | null
  productName: string
  optionName: string | null
  quantity: number
}

export interface OrcaWaybillRemainingNormalItem extends OrcaWaybillItemSummary {
  marketplaceId: string
  marketplaceOrderId: string | null
}

export interface OrcaWaybillCancelRecalledPayload {
  event: 'waybill.cancel_recalled'
  trackingNumber: string
  marketplaceId: string
  marketplaceOrderId: string | null
  orderId: string | null
  inquiryId?: string | null
  externalInquiryId?: string | null
  holdReason?: string | null
  recallId?: string | null
  recallType: string
  category?: OfficeRecallCategory
  subReason?: string
  classificationReason?: string
  isSpecial?: boolean
  sabangnetOrderId?: string | null
  matchedInboundDate?: string | null
  items?: OrcaWaybillItemSummary[]
  cancelledOrders: OrcaWaybillCancelRecalledOrder[]
  remainingNormalItems?: OrcaWaybillRemainingNormalItem[]
  recalledAt: string
}

export interface OrcaOfficeWaybillWebhookPayload {
  event: 'waybill.cancel_recalled' | 'waybill.office_scanned'
  trackingNumber: string
  marketplaceId: string
  marketplaceOrderId: string | null
  orderId: string | null
  inquiryId: string | null
  externalInquiryId: string | null
  holdReason: string
  recallId: string
  recallType?: string
  category: OfficeRecallCategory
  subReason: string
  classificationReason: string
  isSpecial: boolean
  sabangnetOrderId: string | null
  matchedInboundDate: string | null
  items: OrcaWaybillItemSummary[]
  cancelledOrders: OrcaWaybillCancelRecalledOrder[]
  remainingNormalItems: OrcaWaybillRemainingNormalItem[]
  recalledAt: string
}

export interface OrcaClaimWarehouseInspectedPayload {
  event: 'claim.warehouse_inspected'
  trackingNumber: string
  marketplaceId: string
  marketplaceOrderId: string | null
  orderId: string | null
  inquiryId: string | null
  externalInquiryId: string
  holdReason: string
  recallId: string
  claimId: string | null
  sabangnetOrderId: string | null
  inspectionResult: 'normal_remorse' | 'issue_flagged'
  claimType: 'return' | 'exchange'
  customerReason: string | null
  issueTags: string[]
  warehouseMemo: string | null
  inspectionMediaUrls: string[]
  restockEligible: boolean
  items: OrcaWaybillItemSummary[]
  inspectedAt: string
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

export function sanitizeWebhookHoldToken(value: string | null | undefined, maxLen = 140): string {
  if (!value) return ''
  return value.replace(/[\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen)
}

export function buildOfficeScanHoldReason(params: {
  category: OfficeRecallCategory
  recallId: string
  sabangnetOrderId: string | null
  subReason: string
  classificationReason: string
}): string {
  const parts = [
    `category:${params.category}`,
    `recallId:${params.recallId}`,
    `sabangnet:${sanitizeWebhookHoldToken(params.sabangnetOrderId, 80)}`,
    `subReason:${sanitizeWebhookHoldToken(params.subReason, 60)}`,
    `reason:${sanitizeWebhookHoldToken(params.classificationReason, 160)}`,
  ]
  return parts.join('|')
}

export function buildWarehouseInspectedHoldReason(params: {
  inspectionResult: 'normal_remorse' | 'issue_flagged'
  claimType: 'return' | 'exchange'
  recallId: string
  sabangnetOrderId: string | null
  issueTags: string[]
  warehouseMemo: string | null
}): string {
  if (params.inspectionResult === 'normal_remorse') {
    return [
      'result:normal_remorse',
      `claimType:${params.claimType}`,
      `recallId:${params.recallId}`,
      `sabangnet:${sanitizeWebhookHoldToken(params.sabangnetOrderId, 80)}`,
      'action:auto_complete_site_and_sabangnet',
    ].join('|')
  }
  const issueList = params.issueTags.length > 0 ? params.issueTags.join(',') : 'other_issue'
  const reasonText = sanitizeWebhookHoldToken(params.warehouseMemo || issueList, 160)
  return [
    'result:issue_flagged',
    `claimType:${params.claimType}`,
    `issue:${sanitizeWebhookHoldToken(issueList, 80)}`,
    `recallId:${params.recallId}`,
    `sabangnet:${sanitizeWebhookHoldToken(params.sabangnetOrderId, 80)}`,
    `reason:${reasonText}`,
  ].join('|')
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

export async function notifyOrcaOfficeWaybillScanned(
  payload: OrcaOfficeWaybillWebhookPayload,
): Promise<{ configured: boolean; sent: boolean }> {
  return postOrcaWebhook(payload)
}

export async function notifyOrcaClaimWarehouseInspected(
  payload: OrcaClaimWarehouseInspectedPayload,
): Promise<{ configured: boolean; sent: boolean }> {
  return postOrcaWebhook(payload)
}

export async function notifyOrcaInboundPicklistShareRequested(
  payload: OrcaInboundPicklistSharePayload,
): Promise<{ configured: boolean; sent: boolean }> {
  return postOrcaWebhook(payload)
}
