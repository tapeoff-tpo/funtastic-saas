import { and, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  cancelledWaybillRecalls,
  claims,
  orderItems,
  orders,
  shipments,
  userProfiles,
} from '@/lib/db/schema'
import { resolveMarketplaceDisplayName } from '@/lib/marketplace/collect-options'
import { isMarketplaceAllowedForBot } from '@/lib/bot-ingest/auth'
import { normalizeBotMarketplaceId } from '@/lib/bot-ingest/marketplaces'
import { logOrderChange } from '@/lib/orders/change-log'
import { formatShippingAddress } from '@/lib/orders/shipping-address'
import { normalizeTrackingNumber } from '@/lib/shipping/tracking-number'
import {
  notifyOrcaWaybillCancelRecalled,
  type OrcaWaybillCancelRecalledPayload,
} from '@/lib/shipping/orca-waybill-webhook'
import {
  detectSoldoutForOrders,
  enqueueUnshippedReprintRows,
  expandOrderComponentsForReprint,
} from '@/lib/shipping/inbound-reprint-queue'

export type WaybillBlockErrorCode =
  | 'CANCELLED_ORDER_BLOCKED'
  | 'PARTIAL_CANCEL_BLOCKED'
  | 'DISCARDED_WAYBILL_BLOCKED'
  | 'UNSHIPPED_HOLD_BLOCKED'
  | 'EXCHANGE_RETURN_BLOCKED'
  | 'SPECIAL_REVIEW_BLOCKED'

export type OrderBlockCategory =
  | 'cancelled'
  | 'cancel_requested'
  | 'cancel_claim'
  | 'hold'
  | 'soldout_unshipped'
  | 'normal'

export type WaybillRecallStatus = 'pending' | 'recalled_and_discarded' | 'undone'

export type WaybillRecallType =
  | 'full_cancel'
  | 'partial_cancel_combined'
  | 'manual_hold'
  | 'external_preprint'
  | 'soldout_unshipped'

export type WaybillSourceType =
  | 'saas_order'
  | 'external_preprint'
  | 'manual_office'
  | 'sabangnet_unshipped'
  | 'unmatched_unknown'
  | 'office_scan'
  | 'warehouse_return_scan'

export type CancelFollowupStatus = 'pending' | 'in_progress' | 'completed' | 'failed' | 'not_applicable'

export interface WaybillCancelFollowupInfo {
  sabangnetCancelStatus: CancelFollowupStatus
  sabangnetCancelledAt: string | null
  sabangnetCancelError: string | null
  mallCancelStatus: CancelFollowupStatus
  mallCancelApprovedAt: string | null
  mallCancelError: string | null
  cjCancelStatus: CancelFollowupStatus
  cjCancelledAt: string | null
  cancelFollowupError: string | null
  cancelFollowupNote: string | null
  cancelFollowupUpdatedBy: string | null
  cancelFollowupUpdatedAt: string | null
}

export interface WaybillOrderItemSummary {
  orderItemId: string
  marketplaceItemId: string | null
  productName: string
  optionText: string | null
  quantity: number
  sku: string | null
}

export interface WaybillOrderSummary {
  orderId: string
  shipmentId: string
  marketplaceId: string
  marketplaceName: string
  marketplaceOrderId: string
  recipientName: string
  orderStatus: string
  isHeld: boolean
  holdReason: string | null
  marketplaceStatus: string | null
  uploadStatus: string
  shippedAt: string | null
  blockCategory: OrderBlockCategory
  blockReason: string | null
  items: WaybillOrderItemSummary[]
}

export interface WaybillBlockEvaluation {
  trackingNumber: string
  normalizedTrackingNumber: string
  carrierId: string
  carrierName: string
  blocked: boolean
  errorCode: WaybillBlockErrorCode | null
  isPartialCancelCombined: boolean
  recallType: WaybillRecallType | null
  recallTypeLabel: string | null
  ttsText: string | null
  bannerTitle: string | null
  actionInstruction: string | null
  blockedOrders: WaybillOrderSummary[]
  remainingNormalOrders: WaybillOrderSummary[]
  allOrders: WaybillOrderSummary[]
}

export interface CancelledWaybillRecallListItem {
  trackingNumber: string
  normalizedTrackingNumber: string
  carrierName: string
  recallType: WaybillRecallType
  recallTypeLabel: string
  recallCategory?: 'cancel' | 'soldout_unshipped' | 'partial_cancel'
  cancelApprovalReady?: boolean
  discardedWaybillKind?: 'cancelled_waybill' | 'discarded_unshipped_waybill' | null
  recallStatus: WaybillRecallStatus
  sourceType?: WaybillSourceType
  blockReasonCode: WaybillBlockErrorCode
  isPartialCancelCombined: boolean
  logisticsBlockedAt: string | null
  logisticsBlockedCount: number
  recalledAt: string | null
  recalledBy: string | null
  recalledByLabel: string | null
  sabangnetCancelStatus: CancelFollowupStatus
  sabangnetCancelledAt: string | null
  sabangnetCancelError: string | null
  mallCancelStatus: CancelFollowupStatus
  mallCancelApprovedAt: string | null
  mallCancelError: string | null
  cjCancelStatus: CancelFollowupStatus
  cjCancelledAt: string | null
  cancelFollowupError: string | null
  cancelFollowupNote: string | null
  cancelFollowupUpdatedBy: string | null
  cancelFollowupUpdatedAt: string | null
  blockedOrders: WaybillOrderSummary[]
  remainingNormalOrders: WaybillOrderSummary[]
  latestActivityAt: string
}

export interface OfficeRecallScanResult {
  outcome:
    | 'recalled_full'
    | 'recalled_partial_combined'
    | 'recalled_soldout_unshipped'
    | 'normal_order_rejected'
    | 'already_recalled'
    | 'not_found'
  rejected?: boolean
  errorCode?: string
  recallStatus?: WaybillRecallStatus
  recallCategory?: 'cancel' | 'soldout_unshipped' | 'partial_cancel'
  cancelApprovalReady?: boolean
  discardedWaybillKind?: 'cancelled_waybill' | 'discarded_unshipped_waybill' | null
  sabangnetCancelStatus?: CancelFollowupStatus
  sabangnetCancelledAt?: string | null
  sabangnetCancelError?: string | null
  mallCancelStatus?: CancelFollowupStatus
  mallCancelApprovedAt?: string | null
  mallCancelError?: string | null
  cjCancelStatus?: CancelFollowupStatus
  cjCancelledAt?: string | null
  cancelFollowupError?: string | null
  cancelFollowupNote?: string | null
  canForceSoldoutRecall?: boolean
  confirmPrompt?: string
  reprintQueueIds?: string[]
  soldoutReasons?: string[]
  matchedInboundEta?: { expectedDate: string; title: string; sourceLabel: string } | null
  isPartialCancelCombined?: boolean
  trackingNumber: string
  normalizedTrackingNumber: string
  carrierName?: string
  recalledAt?: string | null
  recalledByLabel?: string | null
  logisticsBlockedAt?: string | null
  bannerTitle: string
  message: string
  ttsText: string
  blockedOrders: WaybillOrderSummary[]
  remainingNormalOrders: WaybillOrderSummary[]
  normalOrders?: WaybillOrderSummary[]
}

export const LOGISTICS_CANCEL_TTS_TEXT = '오류입니다'
export const LOGISTICS_CANCEL_ACTION_INSTRUCTION =
  '출고 금지 (취소건) — 현장에서 폐기하지 말고 송장을 사무실로 전달해 주세요!'
export const LOGISTICS_PARTIAL_CANCEL_ACTION_INSTRUCTION =
  '출고 금지 (취소건 · 합포장 내 취소건 포함) — 현장에서 폐기하지 말고 송장을 사무실로 전달해 주세요!'
export const OFFICE_NORMAL_ORDER_WARNING =
  '정상 주문 송장입니다! 취소건이 아니니 폐기하지 마세요'

const INACTIVE_CLAIM_STATUSES = new Set(['rejected', 'withdrawn'])
const SHIPPED_ORDER_STATUSES = new Set(['shipped', 'delivering', 'delivered'])
const UPLOADED_SHIPMENT_STATUSES = new Set(['uploaded', 'confirmed'])

const CANCEL_OR_HOLD_EXACT_TOKENS = new Set([
  'cancelled',
  'canceled',
  'cancel',
  'cancel_requested',
  'cancel_request',
  'canceling',
  'cancelling',
  'cancel_done',
  'cancel_complete',
  'cancel_completed',
  'cancelled_order',
  'hold',
  'held',
  'shipping_hold',
  'ship_hold',
  'hold_shipment',
  'stop_shipment',
  '취소',
  '취소요청',
  '취소완료',
  '취소승인요청',
  '판매사취소요청',
  '공급사주문취소',
  '판매사주문취소',
  '구매취소',
  '판매취소',
  '주문취소',
  '배송취소',
  '출고보류',
  '출고중지',
  '발송보류',
  '발송중지',
])

const WITHDRAWN_OR_REJECTED_PATTERNS = [
  /철회/i,
  /거절/i,
  /거부/i,
  /반려/i,
  /보류\s*해제/i,
  /차단\s*해제/i,
  /withdrawn/i,
  /rejected/i,
  /cancel[_\s-]*reject/i,
  /cancel[_\s-]*withdraw/i,
]

const CANCEL_COMPLETE_PATTERNS = [
  /^cancell?ed$/i,
  /cancel[_\s-]*(done|complete|completed|approved)/i,
  /^cancell?ed-/i,
  /취소\s*완료/i,
  /배송\s*취소/i,
  /구매\s*취소/i,
  /판매\s*취소/i,
  /공급사\s*주문\s*취소/i,
  /판매사\s*주문\s*취소/i,
  /주문\s*취소/i,
  /^취소$/,
]

const CANCEL_REQUEST_PATTERNS = [
  /cancel[_\s-]*(req|request|requested|ing)/i,
  /^canceling/i,
  /^cancelling/i,
  /취소\s*(요청|접수|승인\s*요청|진행|대기|신청)/i,
  /판매사\s*취소\s*요청/i,
  /출고\s*중지/i,
  /발송\s*중지/i,
  /stop[_\s-]*ship/i,
]

const HOLD_PATTERNS = [
  /^(shipping[_\s-]*)?hold$/i,
  /^held$/i,
  /hold[_\s-]*ship/i,
  /출고\s*보류/i,
  /발송\s*보류/i,
  /출고\s*차단/i,
]

function normalizeStatusText(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeStatusToken(value: string | null | undefined): string {
  return normalizeStatusText(value).toLowerCase().replace(/[\s-]+/g, '_')
}

export function isWithdrawnOrRejectedStatus(value: string | null | undefined): boolean {
  const text = normalizeStatusText(value)
  if (!text) return false
  return WITHDRAWN_OR_REJECTED_PATTERNS.some((pattern) => pattern.test(text))
}

/**
 * Classifies a raw order/marketplace status string into cancel/hold severity.
 * Returns null if normal (or explicitly withdrawn/rejected).
 */
export function classifyCancelOrHoldStatus(
  value: string | null | undefined,
): 'cancelled' | 'cancel_requested' | 'hold' | null {
  const text = normalizeStatusText(value)
  if (!text) return null
  if (isWithdrawnOrRejectedStatus(text)) return null

  const token = normalizeStatusToken(text)
  if (CANCEL_REQUEST_PATTERNS.some((p) => p.test(text)) || token === 'cancel_requested' || token === 'cancel_request') {
    return 'cancel_requested'
  }
  if (HOLD_PATTERNS.some((p) => p.test(text)) || token === 'hold' || token === 'held' || token === 'shipping_hold') {
    return 'hold'
  }
  if (CANCEL_COMPLETE_PATTERNS.some((p) => p.test(text)) || CANCEL_OR_HOLD_EXACT_TOKENS.has(token)) {
    return 'cancelled'
  }
  if (text.includes('취소') || token.includes('cancel')) {
    return 'cancel_requested'
  }
  return null
}

export interface ClaimRecordForBlockCheck {
  id: string
  orderId: string | null
  marketplaceId: string
  claimType: string
  claimStatus: string
  reason: string | null
  rawData: Record<string, unknown> | null
}

export function isActiveCancelClaim(claim: ClaimRecordForBlockCheck): boolean {
  const normalizedClaimStatus = normalizeStatusToken(claim.claimStatus)
  if (INACTIVE_CLAIM_STATUSES.has(normalizedClaimStatus)) return false

  const rawOriginalStatus =
    claim.rawData && typeof claim.rawData.originalStatus === 'string'
      ? claim.rawData.originalStatus
      : null
  if (isWithdrawnOrRejectedStatus(rawOriginalStatus)) return false

  const normalizedType = normalizeStatusToken(claim.claimType)
  if (normalizedType === 'cancel' || normalizedType.includes('cancel') || claim.claimType.includes('취소')) {
    return true
  }

  if (rawOriginalStatus && classifyCancelOrHoldStatus(rawOriginalStatus) !== null) {
    return true
  }

  return false
}

function readRawStringField(rawData: Record<string, unknown> | null | undefined, keys: readonly string[]): string | null {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return null
  for (const key of keys) {
    const val = rawData[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
    if (typeof val === 'number' && Number.isSafeInteger(val)) return String(val)
  }
  return null
}

function doesClaimMatchOrder(
  claim: ClaimRecordForBlockCheck,
  order: {
    id: string
    marketplaceId: string
    marketplaceOrderId: string
    itemMarketplaceIds: Set<string>
  },
): boolean {
  if (claim.orderId && claim.orderId === order.id) return true
  if (claim.marketplaceId !== order.marketplaceId) return false

  const claimOrderId = readRawStringField(claim.rawData, [
    'marketplaceOrderId',
    'marketplace_order_id',
    'orderNumber',
    'orderId',
    'orderNo',
  ])
  if (claimOrderId && claimOrderId === order.marketplaceOrderId) return true

  const claimProductOrderId = readRawStringField(claim.rawData, [
    'productOrderId',
    'orderProductId',
    'marketplaceItemId',
  ])
  if (claimProductOrderId && order.itemMarketplaceIds.has(claimProductOrderId)) return true

  return false
}

export interface RawShipmentOrderRow {
  shipmentId: string
  orderId: string
  trackingNumber: string
  normalizedTrackingNumber: string
  carrierId: string
  carrierName: string
  shippedAt: Date | null
  uploadStatus: string
  shipmentUpdatedAt?: Date | null
  orderStatus: string
  isHeld: boolean
  holdReason: string | null
  logisticsMessage: string | null
  marketplaceStatus: string | null
  marketplaceCollectionStatus: string | null
  marketplaceId: string
  marketplaceOrderId: string
  recipientName: string
  rawData: Record<string, unknown> | null
  orderUpdatedAt?: Date | null
}

export function evaluateOrderBlockStatus(
  row: RawShipmentOrderRow,
  matchedClaims: ClaimRecordForBlockCheck[],
): { isBlocked: boolean; category: OrderBlockCategory; reason: string | null } {
  const activeCancelClaims = matchedClaims.filter(isActiveCancelClaim)
  const hasOnlyInactiveCancelClaims =
    matchedClaims.length > 0
    && activeCancelClaims.length === 0
    && matchedClaims.every(
      (c) =>
        normalizeStatusToken(c.claimType) === 'cancel'
        && INACTIVE_CLAIM_STATUSES.has(normalizeStatusToken(c.claimStatus)),
    )

  const orderStatusClass = classifyCancelOrHoldStatus(row.orderStatus)
  if (orderStatusClass === 'cancelled') {
    return {
      isBlocked: true,
      category: 'cancelled',
      reason: row.marketplaceStatus?.trim()
        ? `취소완료 (${row.marketplaceStatus.trim()})`
        : '취소완료',
    }
  }
  if (orderStatusClass === 'cancel_requested') {
    return {
      isBlocked: true,
      category: 'cancel_requested',
      reason: row.marketplaceStatus?.trim() || '취소요청',
    }
  }
  if (orderStatusClass === 'hold') {
    return {
      isBlocked: true,
      category: 'hold',
      reason: row.holdReason?.trim() ? `출고보류 (${row.holdReason.trim()})` : '출고보류',
    }
  }

  if (activeCancelClaims.length > 0) {
    const primaryClaim = activeCancelClaims[0]
    const claimStatusLabel =
      primaryClaim.claimStatus === 'completed'
        ? '완료'
        : primaryClaim.claimStatus === 'processing'
          ? '진행중'
          : '접수'
    const detail = primaryClaim.reason?.trim()
    return {
      isBlocked: true,
      category: 'cancel_claim',
      reason: detail
        ? `취소 클레임(${claimStatusLabel}): ${detail}`
        : `취소 클레임(${claimStatusLabel})`,
    }
  }

  const mktStatusClass = classifyCancelOrHoldStatus(row.marketplaceStatus)
  if (mktStatusClass) {
    const rawLabel = row.marketplaceStatus?.trim() ?? ''
    if (mktStatusClass === 'cancelled') {
      return {
        isBlocked: true,
        category: 'cancelled',
        reason: rawLabel ? `취소 (${rawLabel})` : '취소',
      }
    }
    if (mktStatusClass === 'cancel_requested') {
      return {
        isBlocked: true,
        category: 'cancel_requested',
        reason: rawLabel || '취소요청',
      }
    }
    return {
      isBlocked: true,
      category: 'hold',
      reason: rawLabel || '출고보류',
    }
  }

  if (
    !hasOnlyInactiveCancelClaims
    && classifyCancelOrHoldStatus(row.marketplaceCollectionStatus) !== null
  ) {
    return {
      isBlocked: true,
      category: 'cancel_requested',
      reason: row.holdReason?.trim() || '마켓 취소 상태 동기화',
    }
  }

  if (row.isHeld) {
    const holdText = row.holdReason?.trim()
    return {
      isBlocked: true,
      category: 'hold',
      reason: holdText ? `출고보류 (${holdText})` : '출고보류(수동)',
    }
  }

  return { isBlocked: false, category: 'normal', reason: null }
}

function buildOrderSummary(
  row: RawShipmentOrderRow,
  items: WaybillOrderItemSummary[],
  block: { isBlocked: boolean; category: OrderBlockCategory; reason: string | null },
): WaybillOrderSummary {
  const rawMallName =
    row.rawData && typeof row.rawData.mallName === 'string' ? row.rawData.mallName : undefined
  return {
    orderId: row.orderId,
    shipmentId: row.shipmentId,
    marketplaceId: row.marketplaceId,
    marketplaceName: resolveMarketplaceDisplayName(row.marketplaceId, rawMallName),
    marketplaceOrderId: row.marketplaceOrderId,
    recipientName: row.recipientName,
    orderStatus: row.orderStatus,
    isHeld: row.isHeld,
    holdReason: row.holdReason,
    marketplaceStatus: row.marketplaceStatus,
    uploadStatus: row.uploadStatus,
    shippedAt: row.shippedAt ? row.shippedAt.toISOString() : null,
    blockCategory: block.category,
    blockReason: block.reason,
    items,
  }
}

export function evaluateWaybillGroup(
  rows: RawShipmentOrderRow[],
  itemsByOrderId: Map<string, WaybillOrderItemSummary[]>,
  allCandidateClaims: ClaimRecordForBlockCheck[],
): WaybillBlockEvaluation {
  const first = rows[0]
  const normalizedTracking = first.normalizedTrackingNumber || normalizeTrackingNumber(first.trackingNumber)
  const displayTracking = first.trackingNumber

  // Deduplicate by orderId (one order could theoretically have multiple rows if joined, keep first shipment)
  const uniqueRowsByOrderId = new Map<string, RawShipmentOrderRow>()
  for (const row of rows) {
    if (!uniqueRowsByOrderId.has(row.orderId)) {
      uniqueRowsByOrderId.set(row.orderId, row)
    }
  }
  const uniqueRows = Array.from(uniqueRowsByOrderId.values())

  const blockedOrders: WaybillOrderSummary[] = []
  const remainingNormalOrders: WaybillOrderSummary[] = []
  const allOrders: WaybillOrderSummary[] = []

  for (const row of uniqueRows) {
    const items = itemsByOrderId.get(row.orderId) ?? []
    const itemMarketplaceIds = new Set(
      items.map((item) => item.marketplaceItemId).filter((id): id is string => Boolean(id)),
    )
    const matchedClaims = allCandidateClaims.filter((claim) =>
      doesClaimMatchOrder(claim, {
        id: row.orderId,
        marketplaceId: row.marketplaceId,
        marketplaceOrderId: row.marketplaceOrderId,
        itemMarketplaceIds,
      }),
    )

    const block = evaluateOrderBlockStatus(row, matchedClaims)
    const summary = buildOrderSummary(row, items, block)
    allOrders.push(summary)
    if (block.isBlocked) {
      blockedOrders.push(summary)
    } else {
      remainingNormalOrders.push(summary)
    }
  }

  if (blockedOrders.length === 0) {
    return {
      trackingNumber: displayTracking,
      normalizedTrackingNumber: normalizedTracking,
      carrierId: first.carrierId,
      carrierName: first.carrierName,
      blocked: false,
      errorCode: null,
      isPartialCancelCombined: false,
      recallType: null,
      recallTypeLabel: null,
      ttsText: null,
      bannerTitle: null,
      actionInstruction: null,
      blockedOrders: [],
      remainingNormalOrders,
      allOrders,
    }
  }

  const isPartialCancelCombined = remainingNormalOrders.length > 0
  const allOnlyManualHold =
    !isPartialCancelCombined && blockedOrders.every((order) => order.blockCategory === 'hold')

  const errorCode: WaybillBlockErrorCode = isPartialCancelCombined
    ? 'PARTIAL_CANCEL_BLOCKED'
    : 'CANCELLED_ORDER_BLOCKED'

  const recallType: WaybillRecallType = isPartialCancelCombined
    ? 'partial_cancel_combined'
    : allOnlyManualHold
      ? 'manual_hold'
      : 'full_cancel'

  const recallTypeLabel =
    recallType === 'partial_cancel_combined'
      ? '부분취소 합포장'
      : recallType === 'manual_hold'
        ? '출고보류'
        : '전체취소'

  const bannerTitle = isPartialCancelCombined
    ? '출고 금지 (취소건 · 합포장 내 취소건 포함)'
    : allOnlyManualHold
      ? '출고 금지 (출고보류건)'
      : '출고 금지 (취소건)'

  const actionInstruction = isPartialCancelCombined
    ? LOGISTICS_PARTIAL_CANCEL_ACTION_INSTRUCTION
    : LOGISTICS_CANCEL_ACTION_INSTRUCTION

  return {
    trackingNumber: displayTracking,
    normalizedTrackingNumber: normalizedTracking,
    carrierId: first.carrierId,
    carrierName: first.carrierName,
    blocked: true,
    errorCode,
    isPartialCancelCombined,
    recallType,
    recallTypeLabel,
    ttsText: LOGISTICS_CANCEL_TTS_TEXT,
    bannerTitle,
    actionInstruction,
    blockedOrders,
    remainingNormalOrders,
    allOrders,
  }
}

export async function loadOrderItemsAndClaimsForRows(
  workspaceUserId: string,
  rows: RawShipmentOrderRow[],
): Promise<{
  itemsByOrderId: Map<string, WaybillOrderItemSummary[]>
  candidateClaims: ClaimRecordForBlockCheck[]
}> {
  const orderIds = Array.from(new Set(rows.map((row) => row.orderId)))
  const itemsByOrderId = new Map<string, WaybillOrderItemSummary[]>()
  if (orderIds.length === 0) {
    return { itemsByOrderId, candidateClaims: [] }
  }

  const itemRows = await db
    .select({
      id: orderItems.id,
      orderId: orderItems.orderId,
      marketplaceItemId: orderItems.marketplaceItemId,
      productName: orderItems.productName,
      optionText: orderItems.optionText,
      quantity: orderItems.quantity,
      sku: orderItems.sku,
      lockedProductName: orderItems.lockedProductName,
      lockedOptionName: orderItems.lockedOptionName,
      lockedQuantity: orderItems.lockedQuantity,
      lockedSku: orderItems.lockedSku,
    })
    .from(orderItems)
    .where(inArray(orderItems.orderId, orderIds))

  for (const item of itemRows) {
    const list = itemsByOrderId.get(item.orderId) ?? []
    list.push({
      orderItemId: item.id,
      marketplaceItemId: item.marketplaceItemId,
      productName: item.lockedProductName ?? item.productName,
      optionText: item.lockedOptionName ?? item.optionText,
      quantity: item.lockedQuantity ?? item.quantity,
      sku: item.lockedSku ?? item.sku,
    })
    itemsByOrderId.set(item.orderId, list)
  }

  const marketplaceIds = Array.from(new Set(rows.map((row) => row.marketplaceId)))
  const claimRows = await db
    .select({
      id: claims.id,
      orderId: claims.orderId,
      marketplaceId: claims.marketplaceId,
      claimType: claims.claimType,
      claimStatus: claims.claimStatus,
      reason: claims.reason,
      rawData: claims.rawData,
    })
    .from(claims)
    .where(
      and(
        eq(claims.userId, workspaceUserId),
        or(
          inArray(claims.orderId, orderIds),
          and(isNull(claims.orderId), inArray(claims.marketplaceId, marketplaceIds)),
        )!,
      ),
    )

  return {
    itemsByOrderId,
    candidateClaims: claimRows.map((c) => ({
      ...c,
      rawData: (c.rawData as Record<string, unknown> | null) ?? null,
    })),
  }
}

export async function findShipmentsForWaybill(
  workspaceUserId: string,
  rawInput: string,
): Promise<RawShipmentOrderRow[]> {
  const rawScanValue = rawInput.trim()
  const scanValue = normalizeTrackingNumber(rawScanValue)
  if (!scanValue) return []

  const selectFields = {
    shipmentId: shipments.id,
    orderId: shipments.orderId,
    trackingNumber: shipments.trackingNumber,
    normalizedTrackingNumber: shipments.normalizedTrackingNumber,
    carrierId: shipments.carrierId,
    carrierName: shipments.carrierName,
    shippedAt: shipments.shippedAt,
    uploadStatus: shipments.uploadStatus,
    shipmentUpdatedAt: shipments.updatedAt,
    orderStatus: orders.status,
    isHeld: orders.isHeld,
    holdReason: orders.holdReason,
    logisticsMessage: orders.logisticsMessage,
    marketplaceStatus: orders.marketplaceStatus,
    marketplaceCollectionStatus: orders.marketplaceCollectionStatus,
    marketplaceId: orders.marketplaceId,
    marketplaceOrderId: orders.marketplaceOrderId,
    recipientName: orders.recipientName,
    rawData: orders.rawData,
    orderUpdatedAt: orders.updatedAt,
  }

  let matched = await db
    .select(selectFields)
    .from(shipments)
    .innerJoin(orders, eq(orders.id, shipments.orderId))
    .where(
      and(
        eq(shipments.userId, workspaceUserId),
        eq(shipments.normalizedTrackingNumber, scanValue),
      ),
    )

  if (matched.length === 0) {
    matched = await db
      .select(selectFields)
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
  }

  if (matched.length === 0) return []

  // Ensure ALL sibling orders sharing the same normalized tracking number are loaded
  // (e.g. if the scan matched via marketplaceOrderId/internalNo on a combined package).
  const matchedNormalizedTrackings = Array.from(
    new Set(
      matched
        .map((row) => row.normalizedTrackingNumber || normalizeTrackingNumber(row.trackingNumber))
        .filter(Boolean),
    ),
  )

  if (matchedNormalizedTrackings.length > 0) {
    const allGrouped = await db
      .select(selectFields)
      .from(shipments)
      .innerJoin(orders, eq(orders.id, shipments.orderId))
      .where(
        and(
          eq(shipments.userId, workspaceUserId),
          or(
            inArray(shipments.normalizedTrackingNumber, matchedNormalizedTrackings),
            inArray(
              sql<string>`upper(regexp_replace(${shipments.trackingNumber}, '[^0-9A-Za-z]', '', 'g'))`,
              matchedNormalizedTrackings,
            ),
          ),
        ),
      )
    if (allGrouped.length > 0) {
      matched = allGrouped
    }
  }

  return matched.map((row) => ({
    ...row,
    rawData: (row.rawData as Record<string, unknown> | null) ?? null,
  }))
}

export type CancelledWaybillRecallRow = typeof cancelledWaybillRecalls.$inferSelect

const VALID_CANCEL_FOLLOWUP_STATUSES = new Set<CancelFollowupStatus>([
  'pending',
  'in_progress',
  'completed',
  'failed',
  'not_applicable',
])

export function normalizeCancelFollowupStatusValue(
  value: string | null | undefined,
): CancelFollowupStatus {
  if (value && VALID_CANCEL_FOLLOWUP_STATUSES.has(value as CancelFollowupStatus)) {
    return value as CancelFollowupStatus
  }
  return 'pending'
}

export function extractCancelFollowupInfo(
  row: Partial<CancelledWaybillRecallRow> | null | undefined,
): WaybillCancelFollowupInfo {
  const sabangnetCancelError = row?.sabangnetCancelError?.trim() || null
  const mallCancelError = row?.mallCancelError?.trim() || null
  const combinedError =
    row?.cancelFollowupError?.trim()
    || [sabangnetCancelError, mallCancelError].filter(Boolean).join(' / ')
    || null
  return {
    sabangnetCancelStatus: normalizeCancelFollowupStatusValue(row?.sabangnetCancelStatus),
    sabangnetCancelledAt: row?.sabangnetCancelledAt ? row.sabangnetCancelledAt.toISOString() : null,
    sabangnetCancelError,
    mallCancelStatus: normalizeCancelFollowupStatusValue(row?.mallCancelStatus),
    mallCancelApprovedAt: row?.mallCancelApprovedAt ? row.mallCancelApprovedAt.toISOString() : null,
    mallCancelError,
    cjCancelStatus: normalizeCancelFollowupStatusValue(row?.cjCancelStatus),
    cjCancelledAt: row?.cjCancelledAt ? row.cjCancelledAt.toISOString() : null,
    cancelFollowupError: combinedError,
    cancelFollowupNote: row?.cancelFollowupNote?.trim() || null,
    cancelFollowupUpdatedBy: row?.cancelFollowupUpdatedBy?.trim() || null,
    cancelFollowupUpdatedAt: row?.cancelFollowupUpdatedAt
      ? row.cancelFollowupUpdatedAt.toISOString()
      : null,
  }
}

export function isCancelFollowupPending(
  info: Pick<WaybillCancelFollowupInfo, 'sabangnetCancelStatus' | 'mallCancelStatus'>,
): boolean {
  const sabangnetDone =
    info.sabangnetCancelStatus === 'completed' || info.sabangnetCancelStatus === 'not_applicable'
  const mallDone =
    info.mallCancelStatus === 'completed' || info.mallCancelStatus === 'not_applicable'
  return !sabangnetDone || !mallDone
}

export function isExternalBlockedWaybillRow(
  row: Pick<
    CancelledWaybillRecallRow,
    | 'sourceType'
    | 'recallCategory'
    | 'discardedWaybillKind'
    | 'externalMarketplaceId'
    | 'externalProductName'
    | 'externalMarketplaceOrderId'
  > | null | undefined,
): boolean {
  if (!row) return false
  return (
    row.sourceType === 'external_preprint'
    || row.sourceType === 'manual_office'
    || row.sourceType === 'sabangnet_unshipped'
    || row.recallCategory === 'soldout_unshipped'
    || row.discardedWaybillKind === 'discarded_unshipped_waybill'
    || Boolean(row.externalMarketplaceId || row.externalProductName || row.externalMarketplaceOrderId)
  )
}

export function buildExternalBlockedEvaluation(
  row: CancelledWaybillRecallRow,
): WaybillBlockEvaluation {
  const isDiscardedWaybill =
    row.discardedWaybillKind === 'discarded_unshipped_waybill'
    || row.recallStatus === 'recalled_and_discarded'
  const isSoldoutUnshipped =
    row.recallCategory === 'soldout_unshipped' || row.sourceType === 'sabangnet_unshipped'

  const snap = (row.snapshot ?? {}) as Record<string, unknown>
  const snapBlockedOrders = Array.isArray(snap.blockedOrders)
    ? (snap.blockedOrders as WaybillOrderSummary[])
    : []

  const marketplaceId = row.externalMarketplaceId?.trim() || 'external'
  const marketplaceName =
    marketplaceId === 'external'
      ? '외부/사방넷'
      : resolveMarketplaceDisplayName(marketplaceId)
  const cancelStatus = isSoldoutUnshipped
    ? 'soldout_unshipped'
    : row.externalCancelStatus === 'cancelled'
      ? 'cancelled'
      : 'cancel_requested'
  const defaultReason = isDiscardedWaybill
    ? '사무실에서 이미 회수·폐기된 구 송장'
    : isSoldoutUnshipped
      ? '품절·미발송 회수대상'
      : cancelStatus === 'cancelled'
        ? '선출력 취소완료'
        : '선출력 취소요청'
  const reasonLabel = row.externalReason?.trim() || defaultReason

  const items: WaybillOrderItemSummary[] = row.externalProductName?.trim()
    ? [
        {
          orderItemId: `ext-item-${row.normalizedTrackingNumber}`,
          marketplaceItemId: null,
          productName: row.externalProductName.trim(),
          optionText: row.externalOptionName?.trim() || null,
          quantity: row.externalQuantity && row.externalQuantity > 0 ? row.externalQuantity : 1,
          sku: row.externalSku?.trim() || null,
        },
      ]
    : []

  const fallbackOrder: WaybillOrderSummary = {
    orderId: row.externalOrderId ?? `external:${row.normalizedTrackingNumber}`,
    shipmentId: `external:${row.normalizedTrackingNumber}`,
    marketplaceId,
    marketplaceName,
    marketplaceOrderId: row.externalMarketplaceOrderId?.trim() || '-',
    recipientName: row.externalRecipientName?.trim() || '',
    orderStatus: cancelStatus,
    isHeld: cancelStatus !== 'cancelled',
    holdReason: reasonLabel,
    marketplaceStatus: isSoldoutUnshipped
      ? '미발송장 보유중'
      : cancelStatus === 'cancelled'
        ? '취소완료'
        : '취소요청',
    uploadStatus: 'pending',
    shippedAt: null,
    blockCategory: isSoldoutUnshipped
      ? 'soldout_unshipped'
      : cancelStatus === 'cancelled'
        ? 'cancelled'
        : 'cancel_requested',
    blockReason: reasonLabel,
    items,
  }

  const blockedOrders = snapBlockedOrders.length > 0 ? snapBlockedOrders : [fallbackOrder]

  const errorCode: WaybillBlockErrorCode = isDiscardedWaybill
    ? 'DISCARDED_WAYBILL_BLOCKED'
    : isSoldoutUnshipped
      ? 'UNSHIPPED_HOLD_BLOCKED'
      : 'CANCELLED_ORDER_BLOCKED'

  const bannerTitle = isDiscardedWaybill
    ? '출고 금지 — 사무실에서 이미 회수·폐기된 구 송장입니다!'
    : isSoldoutUnshipped
      ? '출고 금지 (품절·미발송 회수대상)'
      : '출고 금지 (취소건 · 선출력 취소송장)'

  const actionInstruction = isDiscardedWaybill
    ? '출고 금지 — 사무실에서 이미 회수·폐기된 구 송장입니다! 현장에서 출고하지 말고 폐기·사무실 확인해 주세요!'
    : isSoldoutUnshipped
      ? '출고 금지 (품절·미발송 회수대상) — 현장에서 폐기하지 말고 송장을 사무실로 전달해 주세요!'
      : LOGISTICS_CANCEL_ACTION_INSTRUCTION

  return {
    trackingNumber: row.trackingNumber,
    normalizedTrackingNumber: row.normalizedTrackingNumber,
    carrierId: 'ETC',
    carrierName: typeof snap.carrierName === 'string' ? snap.carrierName : '',
    blocked: true,
    errorCode,
    isPartialCancelCombined: false,
    recallType: isSoldoutUnshipped ? 'soldout_unshipped' : 'external_preprint',
    recallTypeLabel: isSoldoutUnshipped
      ? '품절·미발송 회수대기'
      : row.sourceType === 'manual_office'
        ? '수동 선출력 취소'
        : '선출력 취소',
    ttsText: LOGISTICS_CANCEL_TTS_TEXT,
    bannerTitle,
    actionInstruction,
    blockedOrders,
    remainingNormalOrders: [],
    allOrders: blockedOrders,
  }
}

export async function findRegisteredBlockedWaybill(
  workspaceUserId: string,
  rawInput: string,
): Promise<CancelledWaybillRecallRow | null> {
  const normalized = normalizeTrackingNumber(rawInput)
  if (!normalized) return null

  const [row] = await db
    .select()
    .from(cancelledWaybillRecalls)
    .where(
      and(
        eq(cancelledWaybillRecalls.userId, workspaceUserId),
        eq(cancelledWaybillRecalls.normalizedTrackingNumber, normalized),
      ),
    )
    .limit(1)

  if (!row || row.recallStatus === 'undone') return null
  if (
    isExternalBlockedWaybillRow(row)
    || row.recallStatus === 'recalled_and_discarded'
    || row.discardedWaybillKind === 'discarded_unshipped_waybill'
    || row.discardedWaybillKind === 'exchange_return_waybill'
    || row.discardedWaybillKind === 'special_review_waybill'
  ) {
    return row
  }
  return null
}

export async function recordLogisticsBlockedScan(params: {
  workspaceUserId: string
  actorUserId: string
  evaluation: WaybillBlockEvaluation
  now?: Date
}): Promise<{ recallStatus: WaybillRecallStatus; logisticsBlockedAt: string }> {
  const now = params.now ?? new Date()
  const { workspaceUserId, actorUserId, evaluation } = params

  const snapshot = {
    carrierName: evaluation.carrierName,
    recallType: evaluation.recallType,
    recallTypeLabel: evaluation.recallTypeLabel,
    isPartialCancelCombined: evaluation.isPartialCancelCombined,
    blockedOrders: evaluation.blockedOrders,
    remainingNormalOrders: evaluation.remainingNormalOrders,
  }

  const [upserted] = await db
    .insert(cancelledWaybillRecalls)
    .values({
      userId: workspaceUserId,
      normalizedTrackingNumber: evaluation.normalizedTrackingNumber,
      trackingNumber: evaluation.trackingNumber,
      recallStatus: 'pending',
      blockReasonCode: evaluation.errorCode,
      logisticsBlockedAt: now,
      logisticsBlockedCount: 1,
      logisticsBlockedBy: actorUserId,
      snapshot,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        cancelledWaybillRecalls.userId,
        cancelledWaybillRecalls.normalizedTrackingNumber,
      ],
      set: {
        trackingNumber: evaluation.trackingNumber,
        blockReasonCode: evaluation.errorCode,
        logisticsBlockedAt: now,
        logisticsBlockedCount: sql`${cancelledWaybillRecalls.logisticsBlockedCount} + 1`,
        logisticsBlockedBy: actorUserId,
        snapshot,
        updatedAt: now,
      },
    })
    .returning({
      recallStatus: cancelledWaybillRecalls.recallStatus,
      logisticsBlockedAt: cancelledWaybillRecalls.logisticsBlockedAt,
    })

  return {
    recallStatus: (upserted?.recallStatus as WaybillRecallStatus) ?? 'pending',
    logisticsBlockedAt: (upserted?.logisticsBlockedAt ?? now).toISOString(),
  }
}

function isAlreadyDispatchedOutOfWarehouse(row: RawShipmentOrderRow): boolean {
  return (
    SHIPPED_ORDER_STATUSES.has(row.orderStatus)
    && UPLOADED_SHIPMENT_STATUSES.has(row.uploadStatus)
  ) || UPLOADED_SHIPMENT_STATUSES.has(row.uploadStatus)
}

export async function listCancelledWaybillRecalls(
  workspaceUserId: string,
  options: { followupFilter?: 'pending' | 'all' } = {},
): Promise<{
  pendingCount: number
  pending: CancelledWaybillRecallListItem[]
  completed: CancelledWaybillRecallListItem[]
}> {
  const recallRows = await db
    .select()
    .from(cancelledWaybillRecalls)
    .where(eq(cancelledWaybillRecalls.userId, workspaceUserId))
    .orderBy(desc(cancelledWaybillRecalls.updatedAt))

  const recallByTracking = new Map(
    recallRows.map((row) => [row.normalizedTrackingNumber, row]),
  )

  // Find candidate tracking numbers that have a blocked order (cancelled, held, cancel-like status, active cancel claim)
  // OR have a pending logistics-blocked recall record.
  const activeCancelClaimRows = await db
    .select({
      orderId: claims.orderId,
      marketplaceId: claims.marketplaceId,
      rawData: claims.rawData,
    })
    .from(claims)
    .where(
      and(
        eq(claims.userId, workspaceUserId),
        eq(claims.claimType, 'cancel'),
        sql`${claims.claimStatus} NOT IN ('rejected', 'withdrawn')`,
      ),
    )

  const claimOrderIds = Array.from(
    new Set(
      activeCancelClaimRows
        .map((c) => c.orderId)
        .filter((id): id is string => Boolean(id)),
    ),
  )
  const unlinkedClaimOrderNumbers = Array.from(
    new Set(
      activeCancelClaimRows
        .filter((c) => !c.orderId)
        .map((c) =>
          readRawStringField(c.rawData as Record<string, unknown> | null, [
            'marketplaceOrderId',
            'marketplace_order_id',
            'orderNumber',
            'orderId',
          ]),
        )
        .filter((id): id is string => Boolean(id)),
    ),
  )

  const pendingRecallTrackings = recallRows
    .filter((r) => r.recallStatus === 'pending')
    .map((r) => r.normalizedTrackingNumber)

  const candidateConditions = [
    eq(orders.status, 'cancelled'),
    eq(orders.isHeld, true),
    eq(orders.marketplaceCollectionStatus, 'cancelled'),
    sql`COALESCE(${orders.marketplaceStatus}, '') ~* '(취소|cancel|보류|출고중지|발송중지|hold)'`,
  ]
  if (claimOrderIds.length > 0) {
    candidateConditions.push(inArray(orders.id, claimOrderIds))
  }
  if (unlinkedClaimOrderNumbers.length > 0) {
    candidateConditions.push(inArray(orders.marketplaceOrderId, unlinkedClaimOrderNumbers))
  }
  if (pendingRecallTrackings.length > 0) {
    candidateConditions.push(inArray(shipments.normalizedTrackingNumber, pendingRecallTrackings))
  }

  const seedShipments = await db
    .select({
      normalizedTrackingNumber: shipments.normalizedTrackingNumber,
      trackingNumber: shipments.trackingNumber,
    })
    .from(shipments)
    .innerJoin(orders, eq(orders.id, shipments.orderId))
    .where(
      and(
        eq(shipments.userId, workspaceUserId),
        isNotNull(shipments.trackingNumber),
        sql`TRIM(${shipments.trackingNumber}) <> ''`,
        or(...candidateConditions)!,
      ),
    )

  const candidateTrackings = Array.from(
    new Set(
      seedShipments
        .map((row) => row.normalizedTrackingNumber || normalizeTrackingNumber(row.trackingNumber))
        .filter(Boolean),
    ),
  )

  const pending: CancelledWaybillRecallListItem[] = []

  if (candidateTrackings.length > 0) {
    const groupedRows = await db
      .select({
        shipmentId: shipments.id,
        orderId: shipments.orderId,
        trackingNumber: shipments.trackingNumber,
        normalizedTrackingNumber: shipments.normalizedTrackingNumber,
        carrierId: shipments.carrierId,
        carrierName: shipments.carrierName,
        shippedAt: shipments.shippedAt,
        uploadStatus: shipments.uploadStatus,
        shipmentUpdatedAt: shipments.updatedAt,
        orderStatus: orders.status,
        isHeld: orders.isHeld,
        holdReason: orders.holdReason,
        logisticsMessage: orders.logisticsMessage,
        marketplaceStatus: orders.marketplaceStatus,
        marketplaceCollectionStatus: orders.marketplaceCollectionStatus,
        marketplaceId: orders.marketplaceId,
        marketplaceOrderId: orders.marketplaceOrderId,
        recipientName: orders.recipientName,
        rawData: orders.rawData,
        orderUpdatedAt: orders.updatedAt,
      })
      .from(shipments)
      .innerJoin(orders, eq(orders.id, shipments.orderId))
      .where(
        and(
          eq(shipments.userId, workspaceUserId),
          inArray(shipments.normalizedTrackingNumber, candidateTrackings),
        ),
      )

    const typedRows: RawShipmentOrderRow[] = groupedRows.map((row) => ({
      ...row,
      rawData: (row.rawData as Record<string, unknown> | null) ?? null,
    }))

    const { itemsByOrderId, candidateClaims } = await loadOrderItemsAndClaimsForRows(
      workspaceUserId,
      typedRows,
    )

    const rowsByTracking = new Map<string, RawShipmentOrderRow[]>()
    for (const row of typedRows) {
      const key = row.normalizedTrackingNumber || normalizeTrackingNumber(row.trackingNumber)
      if (!key) continue
      const list = rowsByTracking.get(key) ?? []
      list.push(row)
      rowsByTracking.set(key, list)
    }

    for (const [normTracking, rows] of rowsByTracking) {
      const recallRecord = recallByTracking.get(normTracking)
      if (recallRecord?.recallStatus === 'recalled_and_discarded') {
        continue
      }

      const evaluation = evaluateWaybillGroup(rows, itemsByOrderId, candidateClaims)
      if (!evaluation.blocked || !evaluation.errorCode || !evaluation.recallType || !evaluation.recallTypeLabel) {
        continue
      }

      // Skip already-uploaded/dispatched historical orders UNLESS logistics actually scanned and blocked them.
      const hasLogisticsBlock = Boolean(recallRecord?.logisticsBlockedAt)
      const allAlreadyDispatched = rows.every(isAlreadyDispatchedOutOfWarehouse)
      if (allAlreadyDispatched && !hasLogisticsBlock) {
        continue
      }

      const latestTimestamp = Math.max(
        recallRecord?.logisticsBlockedAt?.getTime() ?? 0,
        ...rows.map((r) => Math.max(r.orderUpdatedAt?.getTime() ?? 0, r.shipmentUpdatedAt?.getTime() ?? 0)),
      )

      const followup = extractCancelFollowupInfo(recallRecord)
      pending.push({
        trackingNumber: evaluation.trackingNumber,
        normalizedTrackingNumber: evaluation.normalizedTrackingNumber,
        carrierName: evaluation.carrierName,
        recallType: evaluation.recallType,
        recallTypeLabel: evaluation.recallTypeLabel,
        recallStatus: 'pending',
        sourceType: (recallRecord?.sourceType as WaybillSourceType | undefined) ?? 'saas_order',
        blockReasonCode: evaluation.errorCode,
        isPartialCancelCombined: evaluation.isPartialCancelCombined,
        logisticsBlockedAt: recallRecord?.logisticsBlockedAt
          ? recallRecord.logisticsBlockedAt.toISOString()
          : null,
        logisticsBlockedCount: recallRecord?.logisticsBlockedCount ?? 0,
        recalledAt: null,
        recalledBy: null,
        recalledByLabel: null,
        ...followup,
        blockedOrders: evaluation.blockedOrders,
        remainingNormalOrders: evaluation.remainingNormalOrders,
        latestActivityAt: new Date(latestTimestamp || Date.now()).toISOString(),
      })
    }
  }

  // Also include externally / manually registered pre-printed cancelled waybills
  // even when they have no `shipments` or `orders` row in SaaS (e.g. Ownerclan / Sabangnet pre-prints).
  const pendingTrackingsSet = new Set(pending.map((item) => item.normalizedTrackingNumber))
  for (const row of recallRows) {
    if (row.recallStatus === 'recalled_and_discarded' || row.recallStatus === 'undone') continue
    if (!isExternalBlockedWaybillRow(row)) continue
    if (pendingTrackingsSet.has(row.normalizedTrackingNumber)) continue

    const extEval = buildExternalBlockedEvaluation(row)
    const followup = extractCancelFollowupInfo(row)
    const latestMs = Math.max(
      row.logisticsBlockedAt?.getTime() ?? 0,
      row.registeredAt?.getTime() ?? 0,
      row.updatedAt?.getTime() ?? 0,
    )
    pending.push({
      trackingNumber: extEval.trackingNumber,
      normalizedTrackingNumber: extEval.normalizedTrackingNumber,
      carrierName: extEval.carrierName,
      recallType: extEval.recallType ?? 'external_preprint',
      recallTypeLabel: extEval.recallTypeLabel ?? '선출력 취소',
      recallCategory: (row.recallCategory as 'cancel' | 'soldout_unshipped' | 'partial_cancel') ?? 'cancel',
      cancelApprovalReady: Boolean(row.cancelApprovalReady),
      discardedWaybillKind:
        (row.discardedWaybillKind as 'cancelled_waybill' | 'discarded_unshipped_waybill' | null) ?? null,
      recallStatus: 'pending',
      sourceType: (row.sourceType as WaybillSourceType) ?? 'external_preprint',
      blockReasonCode: extEval.errorCode ?? 'CANCELLED_ORDER_BLOCKED',
      isPartialCancelCombined: false,
      logisticsBlockedAt: row.logisticsBlockedAt ? row.logisticsBlockedAt.toISOString() : null,
      logisticsBlockedCount: row.logisticsBlockedCount ?? 0,
      recalledAt: null,
      recalledBy: null,
      recalledByLabel: null,
      ...followup,
      blockedOrders: extEval.blockedOrders,
      remainingNormalOrders: [],
      latestActivityAt: new Date(latestMs || Date.now()).toISOString(),
    })
    pendingTrackingsSet.add(row.normalizedTrackingNumber)
  }

  pending.sort((a, b) => {
    // Prioritize logistics-blocked items slightly or sort newest first
    const aBlocked = a.logisticsBlockedAt ? 1 : 0
    const bBlocked = b.logisticsBlockedAt ? 1 : 0
    if (aBlocked !== bBlocked) return bBlocked - aBlocked
    return new Date(b.latestActivityAt).getTime() - new Date(a.latestActivityAt).getTime()
  })

  const completed: CancelledWaybillRecallListItem[] = recallRows
    .filter((row) => {
      if (row.recallStatus !== 'recalled_and_discarded') return false
      if (options.followupFilter === 'pending') {
        if (!row.cancelApprovalReady || row.recallCategory === 'soldout_unshipped') return false
        return isCancelFollowupPending(extractCancelFollowupInfo(row))
      }
      return true
    })
    .sort((a, b) => (b.recalledAt?.getTime() ?? 0) - (a.recalledAt?.getTime() ?? 0))
    .slice(0, 50)
    .map((row) => {
      const snap = (row.snapshot ?? {}) as Record<string, unknown>
      const followup = extractCancelFollowupInfo(row)
      const isExternal = isExternalBlockedWaybillRow(row)
      const extFallback = isExternal ? buildExternalBlockedEvaluation(row) : null
      const isPartial =
        Boolean(snap.isPartialCancelCombined) || row.blockReasonCode === 'PARTIAL_CANCEL_BLOCKED'
      const recallType: WaybillRecallType =
        (snap.recallType as WaybillRecallType | undefined)
        ?? (isExternal
          ? 'external_preprint'
          : isPartial
            ? 'partial_cancel_combined'
            : 'full_cancel')
      const recallTypeLabel =
        typeof snap.recallTypeLabel === 'string' && snap.recallTypeLabel
          ? snap.recallTypeLabel
          : recallType === 'partial_cancel_combined'
            ? '부분취소 합포장'
            : recallType === 'manual_hold'
              ? '출고보류'
              : recallType === 'external_preprint'
                ? '선출력 취소'
                : '전체취소'
      const blockedOrdersFromSnap = Array.isArray(snap.blockedOrders)
        ? (snap.blockedOrders as WaybillOrderSummary[])
        : []
      return {
        trackingNumber: row.trackingNumber,
        normalizedTrackingNumber: row.normalizedTrackingNumber,
        carrierName: typeof snap.carrierName === 'string' ? snap.carrierName : '',
        recallType,
        recallTypeLabel,
        recallCategory: (row.recallCategory as 'cancel' | 'soldout_unshipped' | 'partial_cancel') ?? 'cancel',
        cancelApprovalReady: Boolean(row.cancelApprovalReady),
        discardedWaybillKind:
          (row.discardedWaybillKind as 'cancelled_waybill' | 'discarded_unshipped_waybill' | null) ?? null,
        recallStatus: 'recalled_and_discarded',
        sourceType: (row.sourceType as WaybillSourceType) ?? 'saas_order',
        blockReasonCode: (row.blockReasonCode as WaybillBlockErrorCode) ?? 'CANCELLED_ORDER_BLOCKED',
        isPartialCancelCombined: isPartial,
        logisticsBlockedAt: row.logisticsBlockedAt ? row.logisticsBlockedAt.toISOString() : null,
        logisticsBlockedCount: row.logisticsBlockedCount ?? 0,
        recalledAt: row.recalledAt ? row.recalledAt.toISOString() : null,
        recalledBy: row.recalledBy ?? null,
        recalledByLabel: row.recalledByLabel ?? null,
        ...followup,
        blockedOrders:
          blockedOrdersFromSnap.length > 0
            ? blockedOrdersFromSnap
            : (extFallback?.blockedOrders ?? []),
        remainingNormalOrders: Array.isArray(snap.remainingNormalOrders)
          ? (snap.remainingNormalOrders as WaybillOrderSummary[])
          : [],
        latestActivityAt: (row.recalledAt ?? row.updatedAt).toISOString(),
      }
    })

  return {
    pendingCount: pending.length,
    pending,
    completed,
  }
}

async function resolveActorLabel(actorUserId: string, fallbackEmail?: string | null): Promise<string> {
  try {
    const [profile] = await db
      .select({
        displayName: userProfiles.displayName,
        email: userProfiles.email,
      })
      .from(userProfiles)
      .where(eq(userProfiles.id, actorUserId))
      .limit(1)
    if (profile?.displayName?.trim()) return profile.displayName.trim()
    if (profile?.email?.trim()) return profile.email.trim()
  } catch {
    // Fallback when user_profiles is absent in minimal test schemas
  }
  return fallbackEmail?.trim() || '사무실 담당자'
}

function formatRemainingItemsSummary(remainingOrders: WaybillOrderSummary[]): string {
  const parts: string[] = []
  for (const order of remainingOrders) {
    for (const item of order.items) {
      const opt = item.optionText ? ` (${item.optionText})` : ''
      parts.push(`${item.productName}${opt} ×${item.quantity}`)
    }
    if (order.items.length === 0) {
      parts.push(`${order.marketplaceOrderId}`)
    }
  }
  return parts.join(', ')
}

export async function confirmOfficeWaybillRecall(params: {
  workspaceUserId: string
  actorUserId: string
  actorEmail?: string | null
  rawTrackingNumber: string
  forceSoldoutRecall?: boolean
  memo?: string | null
}): Promise<{ httpStatus: number; payload: OfficeRecallScanResult }> {
  const rawInput = params.rawTrackingNumber.trim()
  const normalizedInput = normalizeTrackingNumber(rawInput)
  if (!normalizedInput) {
    return {
      httpStatus: 400,
      payload: {
        outcome: 'not_found',
        trackingNumber: rawInput,
        normalizedTrackingNumber: '',
        bannerTitle: '운송장번호 없음',
        message: '운송장번호를 스캔하거나 입력해주세요.',
        ttsText: '오류입니다',
        blockedOrders: [],
        remainingNormalOrders: [],
      },
    }
  }

  const matchedRows = await findShipmentsForWaybill(params.workspaceUserId, rawInput)
  const resolvedNormalized =
    matchedRows[0]?.normalizedTrackingNumber
    || (matchedRows[0] ? normalizeTrackingNumber(matchedRows[0].trackingNumber) : normalizedInput)
  let resolvedDisplay = matchedRows[0]?.trackingNumber ?? rawInput

  const [existingRecall] = await db
    .select()
    .from(cancelledWaybillRecalls)
    .where(
      and(
        eq(cancelledWaybillRecalls.userId, params.workspaceUserId),
        eq(cancelledWaybillRecalls.normalizedTrackingNumber, resolvedNormalized),
      ),
    )
    .limit(1)

  if (!matchedRows[0]?.trackingNumber && existingRecall?.trackingNumber) {
    resolvedDisplay = existingRecall.trackingNumber
  }

  if (matchedRows.length === 0 && !existingRecall) {
    return {
      httpStatus: 404,
      payload: {
        outcome: 'not_found',
        trackingNumber: rawInput,
        normalizedTrackingNumber: normalizedInput,
        bannerTitle: '등록되지 않은 송장입니다',
        message: '시스템에 등록되지 않은 운송장번호입니다.',
        ttsText: '오류입니다',
        blockedOrders: [],
        remainingNormalOrders: [],
      },
    }
  }

  let evaluation: WaybillBlockEvaluation | null = null
  if (matchedRows.length > 0) {
    const { itemsByOrderId, candidateClaims } = await loadOrderItemsAndClaimsForRows(
      params.workspaceUserId,
      matchedRows,
    )
    evaluation = evaluateWaybillGroup(matchedRows, itemsByOrderId, candidateClaims)
    if (!evaluation.blocked && existingRecall && isExternalBlockedWaybillRow(existingRecall)) {
      evaluation = buildExternalBlockedEvaluation(existingRecall)
    }
  } else if (existingRecall && isExternalBlockedWaybillRow(existingRecall)) {
    evaluation = buildExternalBlockedEvaluation(existingRecall)
  }

  // Case ④: Already recalled & discarded (idempotent)
  if (existingRecall?.recallStatus === 'recalled_and_discarded') {
    const snap = (existingRecall.snapshot ?? {}) as Record<string, unknown>
    const blockedOrders = evaluation?.blockedOrders.length
      ? evaluation.blockedOrders
      : Array.isArray(snap.blockedOrders)
        ? (snap.blockedOrders as WaybillOrderSummary[])
        : []
    const remainingNormalOrders = evaluation?.remainingNormalOrders.length
      ? evaluation.remainingNormalOrders
      : Array.isArray(snap.remainingNormalOrders)
        ? (snap.remainingNormalOrders as WaybillOrderSummary[])
        : []
    const recalledAtIso = existingRecall.recalledAt ? existingRecall.recalledAt.toISOString() : null
    const kstTime = existingRecall.recalledAt
      ? new Intl.DateTimeFormat('ko-KR', {
          timeZone: 'Asia/Seoul',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).format(existingRecall.recalledAt)
      : '-'

    const existingFollowup = extractCancelFollowupInfo(existingRecall)
    return {
      httpStatus: 200,
      payload: {
        outcome: 'already_recalled',
        recallStatus: 'recalled_and_discarded',
        recallCategory: (existingRecall.recallCategory as 'cancel' | 'soldout_unshipped' | 'partial_cancel') ?? 'cancel',
        cancelApprovalReady: Boolean(existingRecall.cancelApprovalReady),
        discardedWaybillKind:
          (existingRecall.discardedWaybillKind as 'cancelled_waybill' | 'discarded_unshipped_waybill' | null) ?? null,
        ...existingFollowup,
        isPartialCancelCombined:
          evaluation?.isPartialCancelCombined
          ?? Boolean(snap.isPartialCancelCombined)
          ?? existingRecall.blockReasonCode === 'PARTIAL_CANCEL_BLOCKED',
        trackingNumber: resolvedDisplay,
        normalizedTrackingNumber: resolvedNormalized,
        carrierName: evaluation?.carrierName ?? (typeof snap.carrierName === 'string' ? snap.carrierName : ''),
        recalledAt: recalledAtIso,
        recalledByLabel: existingRecall.recalledByLabel,
        logisticsBlockedAt: existingRecall.logisticsBlockedAt
          ? existingRecall.logisticsBlockedAt.toISOString()
          : null,
        bannerTitle: '이미 회수·폐기 확인이 완료된 송장입니다',
        message: `이미 회수·폐기 확인이 완료된 송장입니다 (확인 시각: ${kstTime}${existingRecall.recalledByLabel ? ` · ${existingRecall.recalledByLabel}` : ''})`,
        ttsText: '이미 회수 확인이 완료된 송장입니다',
        blockedOrders,
        remainingNormalOrders,
      },
    }
  }

  // ── Case B: Soldout / Unshipped Waybill Recall & Discard -> awaiting_inbound_reprint ──
  const isRegisteredSoldoutUnshipped =
    existingRecall?.recallCategory === 'soldout_unshipped'
    || existingRecall?.sourceType === 'sabangnet_unshipped'

  const isCancelOrHoldBlocked = Boolean(evaluation?.blocked && !isRegisteredSoldoutUnshipped)

  if (!isCancelOrHoldBlocked) {
    let isSoldout = Boolean(isRegisteredSoldoutUnshipped || params.forceSoldoutRecall)
    let soldoutReasons: string[] = isRegisteredSoldoutUnshipped
      ? [existingRecall?.externalReason?.trim() || '사방넷 미발송장 보유중 등록건']
      : params.forceSoldoutRecall
        ? ['사무실 품절·미발송 강제 회수 확인']
        : []
    let matchedInboundEta: { expectedDate: string; title: string; sourceLabel: string } | null = null
    let expandedByOrderId = new Map<string, Array<{ sku: string | null; productName: string; optionName?: string | null; quantity: number }>>()

    if (matchedRows.length > 0) {
      const soldoutCheck = await detectSoldoutForOrders({
        workspaceUserId: params.workspaceUserId,
        orderRows: matchedRows.map((r) => ({
          orderId: r.orderId,
          logisticsMessage: r.logisticsMessage,
          holdReason: r.holdReason,
        })),
      })
      expandedByOrderId = soldoutCheck.expandedItemsByOrderId
      matchedInboundEta = soldoutCheck.matchedInboundEta
      if (soldoutCheck.isSoldout) {
        isSoldout = true
        soldoutReasons = [...soldoutReasons, ...soldoutCheck.reasons]
      }
    }

    // ── Case C: Normal order safety guard (requires 1-click confirmation or forceSoldoutRecall) ──
    if (!isSoldout) {
      return {
        httpStatus: 409,
        payload: {
          outcome: 'normal_order_rejected',
          rejected: true,
          canForceSoldoutRecall: true,
          confirmPrompt: '일반 정상 주문입니다 — 품절 미발송 회수 처리할까요?',
          errorCode: 'NORMAL_ORDER_DO_NOT_DISCARD',
          trackingNumber: resolvedDisplay,
          normalizedTrackingNumber: resolvedNormalized,
          carrierName: evaluation?.carrierName ?? '',
          bannerTitle: OFFICE_NORMAL_ORDER_WARNING,
          message: OFFICE_NORMAL_ORDER_WARNING,
          ttsText: '정상 주문 송장입니다. 폐기하지 마세요',
          blockedOrders: [],
          remainingNormalOrders: evaluation?.remainingNormalOrders ?? [],
          normalOrders: evaluation?.allOrders ?? [],
        },
      }
    }

    // Execute Case B: record discarded_unshipped_waybill, detach unshipped active shipments, enqueue awaiting_inbound_reprint!
    const now = new Date()
    const actorLabel = await resolveActorLabel(params.actorUserId, params.actorEmail)
    const soldoutOrders: WaybillOrderSummary[] =
      evaluation && evaluation.allOrders.length > 0
        ? evaluation.allOrders.map((ord) => ({
            ...ord,
            blockCategory: 'soldout_unshipped',
            blockReason: soldoutReasons.join(' / ') || '품절 미발송 회수·폐기',
          }))
        : existingRecall
          ? buildExternalBlockedEvaluation(existingRecall).blockedOrders
          : []

    const soldoutSnapshot = {
      carrierName: evaluation?.carrierName ?? '',
      recallType: 'soldout_unshipped',
      recallTypeLabel: '품절·미발송 폐기',
      isPartialCancelCombined: false,
      soldoutReasons,
      blockedOrders: soldoutOrders,
      remainingNormalOrders: [],
    }

    const [savedSoldout] = await db
      .insert(cancelledWaybillRecalls)
      .values({
        userId: params.workspaceUserId,
        normalizedTrackingNumber: resolvedNormalized,
        trackingNumber: resolvedDisplay,
        recallStatus: 'recalled_and_discarded',
        recallCategory: 'soldout_unshipped',
        cancelApprovalReady: false,
        discardedWaybillKind: 'discarded_unshipped_waybill',
        blockReasonCode: 'DISCARDED_WAYBILL_BLOCKED',
        sourceType: existingRecall?.sourceType ?? 'saas_order',
        externalMarketplaceId: existingRecall?.externalMarketplaceId ?? soldoutOrders[0]?.marketplaceId ?? null,
        externalMarketplaceOrderId:
          existingRecall?.externalMarketplaceOrderId ?? soldoutOrders[0]?.marketplaceOrderId ?? null,
        externalOrderId:
          existingRecall?.externalOrderId
          ?? (soldoutOrders[0]?.orderId && /^[0-9a-f-]{36}$/i.test(soldoutOrders[0].orderId)
            ? soldoutOrders[0].orderId
            : null),
        externalProductName:
          existingRecall?.externalProductName ?? soldoutOrders[0]?.items[0]?.productName ?? null,
        externalOptionName:
          existingRecall?.externalOptionName ?? soldoutOrders[0]?.items[0]?.optionText ?? null,
        externalQuantity: (() => {
          const candidate = existingRecall?.externalQuantity ?? soldoutOrders[0]?.items[0]?.quantity ?? null
          return candidate && candidate > 0 ? candidate : null
        })(),
        externalReason: params.memo?.trim() || soldoutReasons.join(' / ') || '품절 미발송 송장 회수·폐기',
        logisticsBlockedAt: existingRecall?.logisticsBlockedAt ?? null,
        logisticsBlockedCount: existingRecall?.logisticsBlockedCount ?? 0,
        logisticsBlockedBy: existingRecall?.logisticsBlockedBy ?? null,
        recalledAt: now,
        recalledBy: params.actorUserId,
        recalledByLabel: actorLabel,
        snapshot: soldoutSnapshot,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          cancelledWaybillRecalls.userId,
          cancelledWaybillRecalls.normalizedTrackingNumber,
        ],
        set: {
          trackingNumber: resolvedDisplay,
          recallStatus: 'recalled_and_discarded',
          recallCategory: 'soldout_unshipped',
          cancelApprovalReady: false,
          discardedWaybillKind: 'discarded_unshipped_waybill',
          blockReasonCode: 'DISCARDED_WAYBILL_BLOCKED',
          recalledAt: now,
          recalledBy: params.actorUserId,
          recalledByLabel: actorLabel,
          snapshot: soldoutSnapshot,
          updatedAt: now,
        },
      })
      .returning({
        recalledAt: cancelledWaybillRecalls.recalledAt,
        logisticsBlockedAt: cancelledWaybillRecalls.logisticsBlockedAt,
      })

    // Detach active unshipped shipment rows from SaaS orders so new tracking numbers can be issued cleanly
    const unshippedMatchedOrderIds = Array.from(
      new Set(
        matchedRows
          .filter(
            (r) =>
              !SHIPPED_ORDER_STATUSES.has(r.orderStatus)
              && !UPLOADED_SHIPMENT_STATUSES.has(r.uploadStatus),
          )
          .map((r) => r.orderId),
      ),
    )

    if (unshippedMatchedOrderIds.length > 0) {
      await db
        .delete(shipments)
        .where(
          and(
            eq(shipments.userId, params.workspaceUserId),
            eq(shipments.normalizedTrackingNumber, resolvedNormalized),
            inArray(shipments.orderId, unshippedMatchedOrderIds),
            ne(shipments.uploadStatus, 'uploaded'),
            ne(shipments.uploadStatus, 'confirmed'),
          ),
        )

      await db
        .update(orders)
        .set({
          status: 'confirmed',
          updatedAt: now,
        })
        .where(
          and(
            eq(orders.userId, params.workspaceUserId),
            inArray(orders.id, unshippedMatchedOrderIds),
            inArray(orders.status, ['preparing', 'ready']),
          ),
        )

      for (const orderId of unshippedMatchedOrderIds) {
        try {
          await logOrderChange({
            orderId,
            userId: params.workspaceUserId,
            actorId: params.actorUserId,
            action: 'waybill.discarded_unshipped',
            title: '품절 미발송 송장 회수·폐기 (입고대기 재출력 큐 전환)',
            description: `폐기 구송장 ${resolvedDisplay} (${actorLabel})`,
            after: {
              discardedWaybillKind: 'discarded_unshipped_waybill',
              reprintStatus: 'awaiting_inbound_reprint',
            },
            metadata: {
              normalizedTrackingNumber: resolvedNormalized,
              soldoutReasons,
            },
          })
        } catch {
          // Optional change log table
        }
      }
    }

    // Fetch orderedAt & shippingAddress for matched SaaS orders for FIFO ordering
    const orderMetaById = new Map<
      string,
      { orderedAt: Date | null; recipientName: string | null; shippingAddress: string | null }
    >()
    const matchedOrderIdList = Array.from(new Set(matchedRows.map((r) => r.orderId)))
    if (matchedOrderIdList.length > 0) {
      const ordMetaRows = await db
        .select({
          id: orders.id,
          orderedAt: orders.orderedAt,
          recipientName: orders.recipientName,
          shippingAddress: orders.shippingAddress,
        })
        .from(orders)
        .where(inArray(orders.id, matchedOrderIdList))
      for (const m of ordMetaRows) {
        orderMetaById.set(m.id, {
          orderedAt: m.orderedAt,
          recipientName: m.recipientName,
          shippingAddress: formatShippingAddress(m.shippingAddress) || null,
        })
      }
    }

    const UUID_CHECK = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    const queueEntries = soldoutOrders.map((ord) => {
      const validOrderId = UUID_CHECK.test(ord.orderId) ? ord.orderId : null
      const meta = validOrderId ? orderMetaById.get(validOrderId) : undefined
      const expanded = validOrderId ? (expandedByOrderId.get(validOrderId) ?? []) : []
      const items =
        expanded.length > 0
          ? expanded
          : ord.items.map((it) => ({
              sku: it.sku,
              productName: it.productName,
              optionName: it.optionText,
              quantity: it.quantity,
            }))

      return {
        originType: (isRegisteredSoldoutUnshipped ? 'sabangnet_unshipped' : 'soldout_unshipped') as
          | 'sabangnet_unshipped'
          | 'soldout_unshipped',
        orderId: validOrderId,
        marketplaceId: ord.marketplaceId,
        marketplaceOrderId: ord.marketplaceOrderId,
        discardedTrackingNumber: resolvedDisplay,
        orderedAt: meta?.orderedAt ?? now,
        recipientName: meta?.recipientName ?? existingRecall?.externalRecipientName ?? (ord.recipientName || null),
        shippingAddress: meta?.shippingAddress ?? existingRecall?.externalShippingAddress ?? null,
        items,
        memo: params.memo?.trim() || soldoutReasons.join(' / ') || '품절 미발송 송장 회수·폐기',
      }
    })

    const reprintQueueIds = await enqueueUnshippedReprintRows({
      workspaceUserId: params.workspaceUserId,
      actorUserId: params.actorUserId,
      actorLabel,
      entries: queueEntries,
    })

    const etaSuffix = matchedInboundEta
      ? ` · 입고예정: ${matchedInboundEta.expectedDate} (${matchedInboundEta.sourceLabel})`
      : ''
    const soldoutMsg = `품절 미발송 송장 회수·폐기 기록 완료 — 종이 송장을 폐기하세요! (입고 시 새 송장 재출력 대상에 자동 등록됨${etaSuffix})`

    return {
      httpStatus: 200,
      payload: {
        outcome: 'recalled_soldout_unshipped',
        recallStatus: 'recalled_and_discarded',
        recallCategory: 'soldout_unshipped',
        cancelApprovalReady: false,
        discardedWaybillKind: 'discarded_unshipped_waybill',
        reprintQueueIds,
        soldoutReasons,
        matchedInboundEta,
        isPartialCancelCombined: false,
        trackingNumber: resolvedDisplay,
        normalizedTrackingNumber: resolvedNormalized,
        carrierName: evaluation?.carrierName ?? '',
        recalledAt: (savedSoldout?.recalledAt ?? now).toISOString(),
        recalledByLabel: actorLabel,
        logisticsBlockedAt: savedSoldout?.logisticsBlockedAt
          ? savedSoldout.logisticsBlockedAt.toISOString()
          : null,
        bannerTitle: '품절 미발송 송장 회수·폐기 완료 — 종이 송장을 폐기하세요!',
        message: soldoutMsg,
        ttsText: '품절 미발송 송장 회수 완료. 종이 송장을 폐기하세요',
        blockedOrders: soldoutOrders,
        remainingNormalOrders: [],
      },
    }
  }

  // Case A (① / ②): Valid cancelled / hold / partial-cancel combined waybill -> confirm recall & discard!
  if (!evaluation) {
    return {
      httpStatus: 404,
      payload: {
        outcome: 'not_found',
        trackingNumber: resolvedDisplay,
        normalizedTrackingNumber: resolvedNormalized,
        bannerTitle: '등록되지 않은 송장입니다',
        message: '시스템에 등록되지 않은 운송장번호입니다.',
        ttsText: '오류입니다',
        blockedOrders: [],
        remainingNormalOrders: [],
      },
    }
  }
  const now = new Date()
  const actorLabel = await resolveActorLabel(params.actorUserId, params.actorEmail)
  const recallCategory: 'cancel' | 'partial_cancel' = evaluation.isPartialCancelCombined
    ? 'partial_cancel'
    : 'cancel'
  const snapshot = {
    carrierName: evaluation.carrierName,
    recallType: evaluation.recallType,
    recallTypeLabel: evaluation.recallTypeLabel,
    isPartialCancelCombined: evaluation.isPartialCancelCombined,
    blockedOrders: evaluation.blockedOrders,
    remainingNormalOrders: evaluation.remainingNormalOrders,
  }

  const [saved] = await db
    .insert(cancelledWaybillRecalls)
    .values({
      userId: params.workspaceUserId,
      normalizedTrackingNumber: resolvedNormalized,
      trackingNumber: resolvedDisplay,
      recallStatus: 'recalled_and_discarded',
      recallCategory,
      cancelApprovalReady: true,
      discardedWaybillKind: 'cancelled_waybill',
      blockReasonCode: evaluation.errorCode,
      logisticsBlockedAt: existingRecall?.logisticsBlockedAt ?? null,
      logisticsBlockedCount: existingRecall?.logisticsBlockedCount ?? 0,
      logisticsBlockedBy: existingRecall?.logisticsBlockedBy ?? null,
      recalledAt: now,
      recalledBy: params.actorUserId,
      recalledByLabel: actorLabel,
      snapshot,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        cancelledWaybillRecalls.userId,
        cancelledWaybillRecalls.normalizedTrackingNumber,
      ],
      set: {
        trackingNumber: resolvedDisplay,
        recallStatus: 'recalled_and_discarded',
        recallCategory,
        cancelApprovalReady: true,
        discardedWaybillKind: 'cancelled_waybill',
        blockReasonCode: evaluation.errorCode,
        recalledAt: now,
        recalledBy: params.actorUserId,
        recalledByLabel: actorLabel,
        snapshot,
        updatedAt: now,
      },
    })
    .returning({
      recalledAt: cancelledWaybillRecalls.recalledAt,
      logisticsBlockedAt: cancelledWaybillRecalls.logisticsBlockedAt,
      sabangnetCancelStatus: cancelledWaybillRecalls.sabangnetCancelStatus,
      sabangnetCancelledAt: cancelledWaybillRecalls.sabangnetCancelledAt,
      sabangnetCancelError: cancelledWaybillRecalls.sabangnetCancelError,
      mallCancelStatus: cancelledWaybillRecalls.mallCancelStatus,
      mallCancelApprovedAt: cancelledWaybillRecalls.mallCancelApprovedAt,
      mallCancelError: cancelledWaybillRecalls.mallCancelError,
      cjCancelStatus: cancelledWaybillRecalls.cjCancelStatus,
      cjCancelledAt: cancelledWaybillRecalls.cjCancelledAt,
      cancelFollowupError: cancelledWaybillRecalls.cancelFollowupError,
      cancelFollowupNote: cancelledWaybillRecalls.cancelFollowupNote,
      cancelFollowupUpdatedBy: cancelledWaybillRecalls.cancelFollowupUpdatedBy,
      cancelFollowupUpdatedAt: cancelledWaybillRecalls.cancelFollowupUpdatedAt,
    })

  // Record audit trail on blocked SaaS order(s) — skip synthetic external:* IDs, never mutate remaining normal orders!
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  for (const blockedOrder of evaluation.blockedOrders) {
    if (!UUID_RE.test(blockedOrder.orderId)) continue
    try {
      await logOrderChange({
        orderId: blockedOrder.orderId,
        userId: params.workspaceUserId,
        actorId: params.actorUserId,
        action: 'waybill.recalled_and_discarded',
        title: evaluation.isPartialCancelCombined
          ? '부분취소 합포장 송장 회수·폐기 확인'
          : '취소송장 회수·폐기 확인',
        description: `${resolvedDisplay} (${actorLabel})`,
        after: {
          recallStatus: 'recalled_and_discarded',
          trackingNumber: resolvedDisplay,
          isPartialCancelCombined: evaluation.isPartialCancelCombined,
        },
        metadata: {
          normalizedTrackingNumber: resolvedNormalized,
          remainingNormalOrderIds: evaluation.remainingNormalOrders.map((o) => o.orderId),
        },
      })
    } catch {
      // Do not fail recall confirmation if optional change-log table is absent in minimal test DBs
    }
  }

  const savedRecalledAtIso = (saved?.recalledAt ?? now).toISOString()
  const savedFollowup = extractCancelFollowupInfo(saved)

  // Real-time Orca webhook notification (non-blocking with 4s timeout so Vercel Serverless delivers it before freezing).
  // Fired ONLY on first transition to recalled_and_discarded (cancelApprovalReady = true); never includes PII.
  const cancelledOrdersForWebhook = evaluation.blockedOrders.map((ord) => ({
    marketplaceId: ord.marketplaceId,
    marketplaceOrderId:
      ord.marketplaceOrderId && ord.marketplaceOrderId !== '-' ? ord.marketplaceOrderId : null,
    orderId: UUID_RE.test(ord.orderId) ? ord.orderId : null,
  }))
  const primaryCancelledForWebhook = cancelledOrdersForWebhook[0]
  const webhookPayload: OrcaWaybillCancelRecalledPayload = {
    event: 'waybill.cancel_recalled',
    trackingNumber: resolvedNormalized,
    marketplaceId:
      primaryCancelledForWebhook?.marketplaceId
      ?? existingRecall?.externalMarketplaceId
      ?? 'external',
    marketplaceOrderId:
      primaryCancelledForWebhook?.marketplaceOrderId
      ?? existingRecall?.externalMarketplaceOrderId
      ?? null,
    orderId:
      primaryCancelledForWebhook?.orderId
      ?? (existingRecall?.externalOrderId && UUID_RE.test(existingRecall.externalOrderId)
        ? existingRecall.externalOrderId
        : null),
    recallType: evaluation.recallType ?? 'full_cancel',
    cancelledOrders: cancelledOrdersForWebhook,
    recalledAt: savedRecalledAtIso,
  }
  await notifyOrcaWaybillCancelRecalled(webhookPayload)

  if (evaluation.isPartialCancelCombined) {
    // Enqueue remaining normal orders into reprint queue so they can be cleanly re-printed
    let partialReprintQueueIds: string[] = []
    try {
      const remOrderIds = evaluation.remainingNormalOrders
        .map((o) => o.orderId)
        .filter((id) => UUID_RE.test(id))
      const expandedRem = await expandOrderComponentsForReprint(params.workspaceUserId, remOrderIds)
      partialReprintQueueIds = await enqueueUnshippedReprintRows({
        workspaceUserId: params.workspaceUserId,
        actorUserId: params.actorUserId,
        actorLabel,
        entries: evaluation.remainingNormalOrders.map((rem) => {
          const exp = UUID_RE.test(rem.orderId) ? (expandedRem.get(rem.orderId) ?? []) : []
          return {
            originType: 'partial_cancel_remainder',
            orderId: UUID_RE.test(rem.orderId) ? rem.orderId : null,
            marketplaceId: rem.marketplaceId,
            marketplaceOrderId: rem.marketplaceOrderId,
            discardedTrackingNumber: resolvedDisplay,
            orderedAt: now,
            recipientName: rem.recipientName || null,
            items:
              exp.length > 0
                ? exp
                : rem.items.map((it) => ({
                    sku: it.sku,
                    productName: it.productName,
                    optionName: it.optionText,
                    quantity: it.quantity,
                  })),
            memo: '부분취소 합포장 잔여 정상 품목 — 새 송장 재출력 대상',
          }
        }),
      })
    } catch {
      // Do not fail partial recall confirmation if optional reprint queue table is absent in minimal test DBs
    }

    const remainingText = formatRemainingItemsSummary(evaluation.remainingNormalOrders)
    const msg = remainingText
      ? `부분취소 합포장 송장 회수 완료 — 취소 외 잔여 정상 품목(${remainingText})은 새 송장 재출력 대상입니다`
      : '부분취소 합포장 송장 회수 완료 — 취소 외 잔여 정상 품목은 새 송장 재출력 대상입니다'

    return {
      httpStatus: 200,
      payload: {
        outcome: 'recalled_partial_combined',
        recallStatus: 'recalled_and_discarded',
        recallCategory: 'partial_cancel',
        cancelApprovalReady: true,
        discardedWaybillKind: 'cancelled_waybill',
        ...savedFollowup,
        reprintQueueIds: partialReprintQueueIds,
        isPartialCancelCombined: true,
        trackingNumber: resolvedDisplay,
        normalizedTrackingNumber: resolvedNormalized,
        carrierName: evaluation.carrierName,
        recalledAt: savedRecalledAtIso,
        recalledByLabel: actorLabel,
        logisticsBlockedAt: saved?.logisticsBlockedAt
          ? saved.logisticsBlockedAt.toISOString()
          : null,
        bannerTitle: msg,
        message: msg,
        ttsText: '부분취소 합포장 송장 회수 완료. 잔여 정상 품목은 새 송장을 재출력하세요',
        blockedOrders: evaluation.blockedOrders,
        remainingNormalOrders: evaluation.remainingNormalOrders,
      },
    }
  }

  const fullMsg =
    '취소 송장 회수·폐기 확인 완료 — 이제 쇼핑몰 취소 승인을 진행할 수 있습니다 (이 제품·이 송장이 정상 회수 확인되었습니다 — 이제 송장을 폐기하세요)'
  return {
    httpStatus: 200,
    payload: {
      outcome: 'recalled_full',
      recallStatus: 'recalled_and_discarded',
      recallCategory: 'cancel',
      cancelApprovalReady: true,
      discardedWaybillKind: 'cancelled_waybill',
      ...savedFollowup,
      isPartialCancelCombined: false,
      trackingNumber: resolvedDisplay,
      normalizedTrackingNumber: resolvedNormalized,
      carrierName: evaluation.carrierName,
      recalledAt: savedRecalledAtIso,
      recalledByLabel: actorLabel,
      logisticsBlockedAt: saved?.logisticsBlockedAt
        ? saved.logisticsBlockedAt.toISOString()
        : null,
      bannerTitle: '취소 송장 회수·폐기 확인 완료 — 쇼핑몰 취소 승인 가능 (종이 송장 즉시 폐기)',
      message: fullMsg,
      ttsText: '회수 확인되었습니다. 이제 송장을 폐기하세요',
      blockedOrders: evaluation.blockedOrders,
      remainingNormalOrders: [],
    },
  }
}

// ─── External / Pre-printed Blocked Waybills Registration ──────────────────────

export interface RawExternalBlockedWaybillInput {
  trackingNumber?: unknown
  tracking_number?: unknown
  waybillNumber?: unknown
  운송장번호?: unknown
  marketplace?: unknown
  marketplaceId?: unknown
  marketplace_id?: unknown
  mall?: unknown
  판매처?: unknown
  marketplaceOrderId?: unknown
  marketplace_order_id?: unknown
  orderId?: unknown
  orderNumber?: unknown
  주문번호?: unknown
  productName?: unknown
  productSummary?: unknown
  product_name?: unknown
  상품명?: unknown
  optionName?: unknown
  optionText?: unknown
  option_name?: unknown
  옵션?: unknown
  quantity?: unknown
  qty?: unknown
  수량?: unknown
  cancelStatus?: unknown
  cancel_status?: unknown
  status?: unknown
  reason?: unknown
  memo?: unknown
  cancelReason?: unknown
  사유?: unknown
  sourceType?: unknown
}

export interface NormalizedExternalBlockedWaybillItem {
  index: number
  trackingNumber: string
  normalizedTrackingNumber: string
  marketplaceId: string
  marketplaceName: string
  marketplaceOrderId: string | null
  productName: string | null
  optionName: string | null
  quantity: number
  cancelStatus: 'cancelled' | 'cancel_requested'
  reason: string
  sourceType: 'external_preprint' | 'manual_office'
}

export interface UpsertExternalBlockedWaybillItemResult {
  index: number
  trackingNumber: string | null
  normalizedTrackingNumber: string | null
  marketplaceId: string | null
  marketplaceOrderId: string | null
  status:
    | 'inserted'
    | 'updated'
    | 'would_insert'
    | 'would_update'
    | 'preserved_recalled'
    | 'error'
  recallStatus: WaybillRecallStatus | null
  linkedOrderId: string | null
  syncedOrderCount: number
  preservedShippedOrder: boolean
  reasonCode: string
  message: string
}

export interface UpsertExternalBlockedWaybillsReport {
  ok: boolean
  dryRun: boolean
  reopenRecalled: boolean
  summary: {
    received: number
    inserted: number
    updated: number
    wouldInsert: number
    wouldUpdate: number
    preservedRecalled: number
    linkedOrders: number
    syncedOrders: number
    errors: number
  }
  results: UpsertExternalBlockedWaybillItemResult[]
}

function readFirstNonEmptyText(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const val = record[key]
    if (typeof val === 'string') {
      const trimmed = val.trim()
      if (trimmed && trimmed !== '-') return trimmed
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      return String(val)
    }
  }
  return null
}

function readPositiveQuantity(
  record: Record<string, unknown>,
  keys: readonly string[],
): number {
  for (const key of keys) {
    const val = record[key]
    if (val === undefined || val === null || val === '') continue
    const num = typeof val === 'number' ? Math.trunc(val) : Number.parseInt(String(val).trim(), 10)
    if (Number.isSafeInteger(num) && num > 0) return num
  }
  return 1
}

export function parseExternalBlockedWaybillsPayload(
  rawBody: unknown,
  options: {
    defaultDryRun?: boolean
    defaultSourceType: 'external_preprint' | 'manual_office'
  },
):
  | {
      ok: true
      data: {
        dryRun: boolean
        reopenRecalled: boolean
        rawItems: Array<{ index: number; raw: Record<string, unknown> }>
        defaultSourceType: 'external_preprint' | 'manual_office'
      }
    }
  | { ok: false; error: string } {
  if (Array.isArray(rawBody)) {
    if (rawBody.length === 0) {
      return { ok: false, error: '등록할 취소송장 목록이 비어 있습니다.' }
    }
    const rawItems: Array<{ index: number; raw: Record<string, unknown> }> = []
    for (let i = 0; i < rawBody.length; i += 1) {
      const entry = rawBody[i]
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { ok: false, error: `items[${i}]는 JSON 객체여야 합니다.` }
      }
      rawItems.push({ index: i, raw: entry as Record<string, unknown> })
    }
    return {
      ok: true,
      data: {
        dryRun: options.defaultDryRun ?? false,
        reopenRecalled: false,
        rawItems,
        defaultSourceType: options.defaultSourceType,
      },
    }
  }

  if (!rawBody || typeof rawBody !== 'object') {
    return { ok: false, error: '요청 본문은 JSON 객체 또는 배열이어야 합니다.' }
  }

  const obj = rawBody as Record<string, unknown>
  const dryRun =
    typeof obj.dryRun === 'boolean' ? obj.dryRun : (options.defaultDryRun ?? false)
  const reopenRecalled = obj.reopenRecalled === true
  const listCandidate = Array.isArray(obj.items)
    ? obj.items
    : Array.isArray(obj.waybills)
      ? obj.waybills
      : null

  const rawItems: Array<{ index: number; raw: Record<string, unknown> }> = []
  if (listCandidate) {
    if (listCandidate.length === 0) {
      return { ok: false, error: 'items 배열은 최소 1건 이상이어야 합니다.' }
    }
    if (listCandidate.length > 500) {
      return { ok: false, error: '요청당 최대 500건까지 등록할 수 있습니다.' }
    }
    const topMarketplace = readFirstNonEmptyText(obj, ['marketplace', 'marketplaceId', 'marketplace_id'])
    const topReason = readFirstNonEmptyText(obj, ['reason', 'memo'])
    for (let i = 0; i < listCandidate.length; i += 1) {
      const entry = listCandidate[i]
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { ok: false, error: `items[${i}]는 JSON 객체여야 합니다.` }
      }
      const rec = entry as Record<string, unknown>
      rawItems.push({
        index: i,
        raw: {
          ...(topMarketplace && !rec.marketplace && !rec.marketplaceId && !rec.marketplace_id
            ? { marketplace: topMarketplace }
            : {}),
          ...(topReason && !rec.reason && !rec.memo ? { reason: topReason } : {}),
          ...rec,
        },
      })
    }
  } else {
    rawItems.push({ index: 0, raw: obj })
  }

  return {
    ok: true,
    data: {
      dryRun,
      reopenRecalled,
      rawItems,
      defaultSourceType: options.defaultSourceType,
    },
  }
}

export async function upsertExternalBlockedWaybills(params: {
  workspaceUserId: string
  actorUserId: string | null
  registeredBy: string
  allowedMarketplaces: string[] | null
  dryRun: boolean
  reopenRecalled: boolean
  defaultSourceType: 'external_preprint' | 'manual_office'
  rawItems: Array<{ index: number; raw: Record<string, unknown> }>
}): Promise<UpsertExternalBlockedWaybillsReport> {
  const {
    workspaceUserId,
    actorUserId,
    registeredBy,
    allowedMarketplaces,
    dryRun,
    reopenRecalled,
    defaultSourceType,
    rawItems,
  } = params

  const results: UpsertExternalBlockedWaybillItemResult[] = []
  let inserted = 0
  let updated = 0
  let wouldInsert = 0
  let wouldUpdate = 0
  let preservedRecalled = 0
  let linkedOrders = 0
  let syncedOrders = 0
  let errors = 0

  const now = new Date()

  for (const { index, raw } of rawItems) {
    const rawTracking = readFirstNonEmptyText(raw, [
      'trackingNumber',
      'tracking_number',
      'waybillNumber',
      '운송장번호',
    ])
    const normalizedTracking = rawTracking ? normalizeTrackingNumber(rawTracking) : ''
    if (!rawTracking || !normalizedTracking || normalizedTracking.length > 100) {
      errors += 1
      results.push({
        index,
        trackingNumber: rawTracking,
        normalizedTrackingNumber: normalizedTracking || null,
        marketplaceId: null,
        marketplaceOrderId: null,
        status: 'error',
        recallStatus: null,
        linkedOrderId: null,
        syncedOrderCount: 0,
        preservedShippedOrder: false,
        reasonCode: 'MISSING_TRACKING_NUMBER',
        message: '유효한 운송장번호(trackingNumber)가 필요합니다.',
      })
      continue
    }

    const rawMarketplace = readFirstNonEmptyText(raw, [
      'marketplace',
      'marketplaceId',
      'marketplace_id',
      'mall',
      '판매처',
    ])
    const normalizedMarketplace = rawMarketplace
      ? normalizeBotMarketplaceId(rawMarketplace)
      : null
    if (!normalizedMarketplace) {
      errors += 1
      results.push({
        index,
        trackingNumber: rawTracking,
        normalizedTrackingNumber: normalizedTracking,
        marketplaceId: rawMarketplace,
        marketplaceOrderId: null,
        status: 'error',
        recallStatus: null,
        linkedOrderId: null,
        syncedOrderCount: 0,
        preservedShippedOrder: false,
        reasonCode: 'INVALID_MARKETPLACE',
        message: '유효한 판매처(marketplace)가 필요합니다 (예: ownerclan, ssg, ably, coupang, funtastic-b2b).',
      })
      continue
    }

    if (!isMarketplaceAllowedForBot(allowedMarketplaces, normalizedMarketplace)) {
      errors += 1
      results.push({
        index,
        trackingNumber: rawTracking,
        normalizedTrackingNumber: normalizedTracking,
        marketplaceId: normalizedMarketplace,
        marketplaceOrderId: null,
        status: 'error',
        recallStatus: null,
        linkedOrderId: null,
        syncedOrderCount: 0,
        preservedShippedOrder: false,
        reasonCode: 'MARKETPLACE_FORBIDDEN',
        message: `이 토큰에는 ${normalizedMarketplace} 등록 권한이 없습니다.`,
      })
      continue
    }

    const marketplaceOrderId = readFirstNonEmptyText(raw, [
      'marketplaceOrderId',
      'marketplace_order_id',
      'orderId',
      'orderNumber',
      '주문번호',
    ])
    const productName = readFirstNonEmptyText(raw, [
      'productName',
      'productSummary',
      'product_name',
      '상품명',
    ])
    const optionName = readFirstNonEmptyText(raw, [
      'optionName',
      'optionText',
      'option_name',
      '옵션',
    ])
    const quantity = readPositiveQuantity(raw, ['quantity', 'qty', '수량'])
    const rawCancelStatus = readFirstNonEmptyText(raw, [
      'cancelStatus',
      'cancel_status',
      'status',
    ])
    const classifiedStatus = classifyCancelOrHoldStatus(rawCancelStatus)
    const cancelStatus: 'cancelled' | 'cancel_requested' =
      classifiedStatus === 'cancelled' ? 'cancelled' : 'cancel_requested'
    const reason = (
      readFirstNonEmptyText(raw, ['reason', 'memo', 'cancelReason', '사유'])
      ?? '사방넷 선출력 취소송장 — 사무실 회수 대상'
    ).slice(0, 500)
    const explicitSourceType = raw.sourceType === 'manual_office' || raw.sourceType === 'external_preprint'
      ? raw.sourceType
      : defaultSourceType

    const itemOutcome = await db.transaction(async (tx) => {
      // 1. Auto-link matching SaaS order(s) if present in workspace
      let linkedOrderId: string | null = null
      let syncedOrderCount = 0
      let preservedShippedOrder = false

      if (marketplaceOrderId) {
        const matchedOrders = await tx
          .select({
            id: orders.id,
            isCopy: orders.isCopy,
            status: orders.status,
            previousStatus: orders.previousStatus,
            isHeld: orders.isHeld,
            holdReason: orders.holdReason,
            heldAt: orders.heldAt,
            marketplaceStatus: orders.marketplaceStatus,
            marketplaceCollectionStatus: orders.marketplaceCollectionStatus,
          })
          .from(orders)
          .where(
            and(
              eq(orders.userId, workspaceUserId),
              eq(orders.marketplaceId, normalizedMarketplace),
              eq(orders.marketplaceOrderId, marketplaceOrderId),
            ),
          )

        const sortedOrders = [...matchedOrders].sort((a, b) => Number(a.isCopy) - Number(b.isCopy))
        linkedOrderId = sortedOrders[0]?.id ?? null

        for (const ord of sortedOrders) {
          if (SHIPPED_ORDER_STATUSES.has(ord.status)) {
            preservedShippedOrder = true
            continue
          }
          if (dryRun) {
            if (ord.status !== 'cancelled' && (cancelStatus === 'cancelled' || !ord.isHeld)) {
              syncedOrderCount += 1
            }
            continue
          }

          if (cancelStatus === 'cancelled' && ord.status !== 'cancelled') {
            await tx
              .update(orders)
              .set({
                status: 'cancelled',
                previousStatus: ord.status,
                marketplaceStatus: '취소완료',
                marketplaceCollectionStatus: 'cancelled',
                updatedAt: now,
              })
              .where(and(eq(orders.id, ord.id), eq(orders.userId, workspaceUserId)))
            syncedOrderCount += 1
            try {
              await logOrderChange(
                {
                  orderId: ord.id,
                  userId: workspaceUserId,
                  actorId: actorUserId,
                  action: 'external.blocked_waybill_sync',
                  title: '선출력 취소송장 등록에 따른 취소 차단 동기화',
                  description: `${rawTracking} — ${reason}`,
                  before: { status: ord.status, isHeld: ord.isHeld },
                  after: { status: 'cancelled', trackingNumber: rawTracking },
                },
                tx,
              )
            } catch {
              // Ignore optional change-log absence in minimal test DBs
            }
          } else if (cancelStatus === 'cancel_requested' && ord.status !== 'cancelled') {
            const holdReasonText = `[선출력 취소송장] ${reason}`.slice(0, 300)
            const needsUpdate =
              !ord.isHeld
              || ord.marketplaceCollectionStatus !== 'cancelled'
              || classifyCancelOrHoldStatus(ord.marketplaceStatus) === null
            if (needsUpdate) {
              await tx
                .update(orders)
                .set({
                  isHeld: true,
                  holdReason: ord.holdReason?.trim() ? ord.holdReason : holdReasonText,
                  heldAt: ord.heldAt ?? now,
                  previousStatus: ord.isHeld ? ord.previousStatus : ord.status,
                  marketplaceStatus:
                    classifyCancelOrHoldStatus(ord.marketplaceStatus) !== null
                      ? ord.marketplaceStatus
                      : '취소요청',
                  marketplaceCollectionStatus: 'cancelled',
                  updatedAt: now,
                })
                .where(and(eq(orders.id, ord.id), eq(orders.userId, workspaceUserId)))
              syncedOrderCount += 1
              try {
                await logOrderChange(
                  {
                    orderId: ord.id,
                    userId: workspaceUserId,
                    actorId: actorUserId,
                    action: 'external.blocked_waybill_sync',
                    title: '선출력 취소송장 등록에 따른 출고차단 설정',
                    description: `${rawTracking} — ${reason}`,
                    before: { status: ord.status, isHeld: ord.isHeld },
                    after: { isHeld: true, trackingNumber: rawTracking },
                  },
                  tx,
                )
              } catch {
                // Ignore optional change-log absence in minimal test DBs
              }
            }
          }
        }
      }

      // 2. Check existing cancelled_waybill_recalls row
      const [existing] = await tx
        .select()
        .from(cancelledWaybillRecalls)
        .where(
          and(
            eq(cancelledWaybillRecalls.userId, workspaceUserId),
            eq(cancelledWaybillRecalls.normalizedTrackingNumber, normalizedTracking),
          ),
        )
        .limit(1)

      if (existing && existing.recallStatus === 'recalled_and_discarded' && !reopenRecalled) {
        if (!dryRun && linkedOrderId && !existing.externalOrderId) {
          await tx
            .update(cancelledWaybillRecalls)
            .set({ externalOrderId: linkedOrderId, updatedAt: now })
            .where(eq(cancelledWaybillRecalls.id, existing.id))
        }
        return {
          status: 'preserved_recalled' as const,
          recallStatus: 'recalled_and_discarded' as const,
          linkedOrderId: linkedOrderId ?? existing.externalOrderId ?? null,
          syncedOrderCount,
          preservedShippedOrder,
          reasonCode: 'ALREADY_RECALLED_PRESERVED',
          message: '이미 사무실 회수·폐기가 완료된 송장입니다. 완료 상태를 유지했습니다.',
        }
      }

      const previewRow: CancelledWaybillRecallRow = {
        id: existing?.id ?? 'preview',
        userId: workspaceUserId,
        normalizedTrackingNumber: normalizedTracking,
        trackingNumber: rawTracking,
        recallStatus: 'pending',
        recallCategory: 'cancel',
        cancelApprovalReady: false,
        discardedWaybillKind: null,
        blockReasonCode: 'CANCELLED_ORDER_BLOCKED',
        logisticsBlockedAt: existing?.logisticsBlockedAt ?? null,
        logisticsBlockedCount: existing?.logisticsBlockedCount ?? 0,
        logisticsBlockedBy: existing?.logisticsBlockedBy ?? null,
        recalledAt: reopenRecalled ? null : (existing?.recalledAt ?? null),
        recalledBy: reopenRecalled ? null : (existing?.recalledBy ?? null),
        recalledByLabel: reopenRecalled ? null : (existing?.recalledByLabel ?? null),
        sourceType: explicitSourceType,
        officeCategory: 'cancel',
        officeSubReason: 'pre_registered_cancel',
        classificationReason: reason,
        classificationSource: 'auto',
        sabangnetOrderId: existing?.sabangnetOrderId ?? null,
        matchedInboundDate: existing?.matchedInboundDate ?? null,
        externalMarketplaceId: normalizedMarketplace,
        externalMarketplaceOrderId: marketplaceOrderId,
        externalOrderId: linkedOrderId,
        externalSku: null,
        externalProductName: productName,
        externalOptionName: optionName,
        externalQuantity: quantity,
        externalRecipientName: null,
        externalShippingAddress: null,
        externalCancelStatus: cancelStatus,
        externalReason: reason,
        registeredBy,
        registeredAt: existing?.registeredAt ?? now,
        sabangnetCancelStatus: existing?.sabangnetCancelStatus ?? 'pending',
        sabangnetCancelledAt: existing?.sabangnetCancelledAt ?? null,
        sabangnetCancelError: existing?.sabangnetCancelError ?? null,
        mallCancelStatus: existing?.mallCancelStatus ?? 'pending',
        mallCancelApprovedAt: existing?.mallCancelApprovedAt ?? null,
        mallCancelError: existing?.mallCancelError ?? null,
        cjCancelStatus: existing?.cjCancelStatus ?? 'pending',
        cjCancelledAt: existing?.cjCancelledAt ?? null,
        exchangeReturnStatus: existing?.exchangeReturnStatus ?? 'not_applicable',
        exchangeReturnUpdatedAt: existing?.exchangeReturnUpdatedAt ?? null,
        specialReviewStatus: existing?.specialReviewStatus ?? 'not_applicable',
        specialReviewNote: existing?.specialReviewNote ?? null,
        specialReviewUpdatedAt: existing?.specialReviewUpdatedAt ?? null,
        linkedClaimId: existing?.linkedClaimId ?? null,
        linkedInquiryId: existing?.linkedInquiryId ?? null,
        exchangeReturnClaimType: existing?.exchangeReturnClaimType ?? null,
        customerClaimReason: existing?.customerClaimReason ?? null,
        customerClaimsSellerFault: existing?.customerClaimsSellerFault ?? false,
        warehouseInspectionStatus: existing?.warehouseInspectionStatus ?? 'not_applicable',
        warehouseInspectedAt: existing?.warehouseInspectedAt ?? null,
        warehouseInspectedBy: existing?.warehouseInspectedBy ?? null,
        warehouseInspectedByLabel: existing?.warehouseInspectedByLabel ?? null,
        warehouseIssueTags: existing?.warehouseIssueTags ?? [],
        warehouseMemo: existing?.warehouseMemo ?? null,
        warehouseMediaUrls: existing?.warehouseMediaUrls ?? [],
        restockEligible: existing?.restockEligible ?? null,
        siteProcessStatus: existing?.siteProcessStatus ?? 'not_applicable',
        siteProcessedAt: existing?.siteProcessedAt ?? null,
        siteProcessNote: existing?.siteProcessNote ?? null,
        sabangnetClaimStatus: existing?.sabangnetClaimStatus ?? 'not_applicable',
        sabangnetClaimProcessedAt: existing?.sabangnetClaimProcessedAt ?? null,
        restockStatus: existing?.restockStatus ?? 'not_applicable',
        undoneAt: existing?.undoneAt ?? null,
        undoneBy: existing?.undoneBy ?? null,
        undoneByLabel: existing?.undoneByLabel ?? null,
        undoneReason: existing?.undoneReason ?? null,
        webhookNotifiedAt: existing?.webhookNotifiedAt ?? null,
        webhookLastEvent: existing?.webhookLastEvent ?? null,
        cancelFollowupError: existing?.cancelFollowupError ?? null,
        cancelFollowupNote: existing?.cancelFollowupNote ?? null,
        cancelFollowupUpdatedBy: existing?.cancelFollowupUpdatedBy ?? null,
        cancelFollowupUpdatedAt: existing?.cancelFollowupUpdatedAt ?? null,
        snapshot: {},
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      }
      const extEval = buildExternalBlockedEvaluation(previewRow)
      const snapshot = {
        carrierName: '',
        recallType: extEval.recallType,
        recallTypeLabel: extEval.recallTypeLabel,
        isPartialCancelCombined: false,
        blockedOrders: extEval.blockedOrders,
        remainingNormalOrders: [],
      }

      if (dryRun) {
        return {
          status: existing ? ('would_update' as const) : ('would_insert' as const),
          recallStatus: 'pending' as const,
          linkedOrderId,
          syncedOrderCount,
          preservedShippedOrder,
          reasonCode: existing ? 'WOULD_UPDATE_BLOCKED_WAYBILL' : 'WOULD_INSERT_BLOCKED_WAYBILL',
          message: existing
            ? '기존 선출력 취소송장 차단 정보를 갱신할 예정입니다.'
            : '신규 선출력 취소송장 차단·회수 대상으로 등록할 예정입니다.',
        }
      }

      if (existing) {
        await tx
          .update(cancelledWaybillRecalls)
          .set({
            trackingNumber: rawTracking,
            recallStatus: 'pending',
            blockReasonCode: 'CANCELLED_ORDER_BLOCKED',
            ...(reopenRecalled ? { recalledAt: null, recalledBy: null, recalledByLabel: null } : {}),
            sourceType: explicitSourceType,
            externalMarketplaceId: normalizedMarketplace,
            externalMarketplaceOrderId: marketplaceOrderId ?? existing.externalMarketplaceOrderId,
            externalOrderId: linkedOrderId ?? existing.externalOrderId,
            externalProductName: productName ?? existing.externalProductName,
            externalOptionName: optionName ?? existing.externalOptionName,
            externalQuantity: quantity,
            externalCancelStatus: cancelStatus,
            externalReason: reason,
            registeredBy,
            registeredAt: existing.registeredAt ?? now,
            snapshot,
            updatedAt: now,
          })
          .where(eq(cancelledWaybillRecalls.id, existing.id))

        return {
          status: 'updated' as const,
          recallStatus: 'pending' as const,
          linkedOrderId: linkedOrderId ?? existing.externalOrderId ?? null,
          syncedOrderCount,
          preservedShippedOrder,
          reasonCode: 'UPDATED_BLOCKED_WAYBILL',
          message: '선출력 취소송장 차단·회수 정보를 갱신했습니다.',
        }
      }

      await tx.insert(cancelledWaybillRecalls).values({
        userId: workspaceUserId,
        normalizedTrackingNumber: normalizedTracking,
        trackingNumber: rawTracking,
        recallStatus: 'pending',
        blockReasonCode: 'CANCELLED_ORDER_BLOCKED',
        sourceType: explicitSourceType,
        externalMarketplaceId: normalizedMarketplace,
        externalMarketplaceOrderId: marketplaceOrderId,
        externalOrderId: linkedOrderId,
        externalProductName: productName,
        externalOptionName: optionName,
        externalQuantity: quantity,
        externalCancelStatus: cancelStatus,
        externalReason: reason,
        registeredBy,
        registeredAt: now,
        snapshot,
        createdAt: now,
        updatedAt: now,
      })

      return {
        status: 'inserted' as const,
        recallStatus: 'pending' as const,
        linkedOrderId,
        syncedOrderCount,
        preservedShippedOrder,
        reasonCode: 'INSERTED_BLOCKED_WAYBILL',
        message: '선출력 취소송장을 물류 스캔 차단 및 사무실 회수 대상으로 등록했습니다.',
      }
    })

    if (itemOutcome.linkedOrderId) linkedOrders += 1
    syncedOrders += itemOutcome.syncedOrderCount
    if (itemOutcome.status === 'inserted') inserted += 1
    else if (itemOutcome.status === 'updated') updated += 1
    else if (itemOutcome.status === 'would_insert') wouldInsert += 1
    else if (itemOutcome.status === 'would_update') wouldUpdate += 1
    else if (itemOutcome.status === 'preserved_recalled') preservedRecalled += 1

    results.push({
      index,
      trackingNumber: rawTracking,
      normalizedTrackingNumber: normalizedTracking,
      marketplaceId: normalizedMarketplace,
      marketplaceOrderId,
      ...itemOutcome,
    })
  }

  return {
    ok: errors === 0,
    dryRun,
    reopenRecalled,
    summary: {
      received: rawItems.length,
      inserted,
      updated,
      wouldInsert,
      wouldUpdate,
      preservedRecalled,
      linkedOrders,
      syncedOrders,
      errors,
    },
    results,
  }
}

export async function listExternalBlockedWaybills(
  workspaceUserId: string,
  statusFilter: 'pending' | 'recalled_and_discarded' | 'all' = 'all',
  followupFilter: 'pending' | 'all' = 'all',
) {
  const conditions = [eq(cancelledWaybillRecalls.userId, workspaceUserId)]
  if (followupFilter === 'pending') {
    conditions.push(eq(cancelledWaybillRecalls.recallStatus, 'recalled_and_discarded'))
    conditions.push(eq(cancelledWaybillRecalls.cancelApprovalReady, true))
    conditions.push(inArray(cancelledWaybillRecalls.recallCategory, ['cancel', 'partial_cancel']))
    conditions.push(
      or(
        inArray(cancelledWaybillRecalls.sabangnetCancelStatus, ['pending', 'in_progress', 'failed']),
        inArray(cancelledWaybillRecalls.mallCancelStatus, ['pending', 'in_progress', 'failed']),
      )!,
    )
  } else {
    conditions.push(inArray(cancelledWaybillRecalls.sourceType, ['external_preprint', 'manual_office']))
    if (statusFilter !== 'all') {
      conditions.push(eq(cancelledWaybillRecalls.recallStatus, statusFilter))
    }
  }

  const rows = await db
    .select()
    .from(cancelledWaybillRecalls)
    .where(and(...conditions))
    .orderBy(desc(cancelledWaybillRecalls.updatedAt))
    .limit(500)

  const items = rows.map((row) => {
    const snap = (row.snapshot ?? {}) as Record<string, unknown>
    const blockedOrders = Array.isArray(snap.blockedOrders)
      ? (snap.blockedOrders as WaybillOrderSummary[])
      : []
    const primaryOrder = blockedOrders[0]
    const primaryItem = primaryOrder?.items?.[0]
    const marketplaceId = row.externalMarketplaceId ?? primaryOrder?.marketplaceId ?? null
    const marketplaceOrderId =
      row.externalMarketplaceOrderId
      ?? (primaryOrder?.marketplaceOrderId && primaryOrder.marketplaceOrderId !== '-'
        ? primaryOrder.marketplaceOrderId
        : null)
    const followup = extractCancelFollowupInfo(row)

    return {
      id: row.id,
      trackingNumber: row.trackingNumber,
      normalizedTrackingNumber: row.normalizedTrackingNumber,
      sourceType: row.sourceType,
      recallStatus: row.recallStatus,
      recallCategory: row.recallCategory,
      cancelApprovalReady: Boolean(row.cancelApprovalReady),
      marketplaceId,
      marketplaceName: marketplaceId ? resolveMarketplaceDisplayName(marketplaceId) : '외부/사방넷',
      marketplaceOrderId,
      linkedOrderId: row.externalOrderId,
      productName: row.externalProductName ?? primaryItem?.productName ?? null,
      optionName: row.externalOptionName ?? primaryItem?.optionText ?? null,
      quantity: row.externalQuantity ?? primaryItem?.quantity ?? 1,
      cancelStatus: row.externalCancelStatus,
      reason: row.externalReason ?? primaryOrder?.blockReason ?? null,
      registeredBy: row.registeredBy,
      registeredAt: row.registeredAt ? row.registeredAt.toISOString() : null,
      logisticsBlockedAt: row.logisticsBlockedAt ? row.logisticsBlockedAt.toISOString() : null,
      logisticsBlockedCount: row.logisticsBlockedCount,
      recalledAt: row.recalledAt ? row.recalledAt.toISOString() : null,
      recalledByLabel: row.recalledByLabel,
      ...followup,
    }
  })

  return {
    total: items.length,
    pendingCount: items.filter((item) => item.recallStatus === 'pending').length,
    followupPendingCount: items.filter(
      (item) =>
        item.recallStatus === 'recalled_and_discarded'
        && item.cancelApprovalReady
        && isCancelFollowupPending(item),
    ).length,
    items,
  }
}

// ─── Cancel Follow-up Result Recording (Sabangnet / Mall / CJ) ────────────────

export interface RecordWaybillCancelResultItemOutcome {
  index: number
  trackingNumber: string | null
  normalizedTrackingNumber: string | null
  status: 'updated' | 'would_update' | 'not_found' | 'error'
  reasonCode: string
  message: string
  syncedCancelledOrderIds: string[]
  preservedShippedOrder: boolean
  followup: WaybillCancelFollowupInfo | null
}

export interface RecordWaybillCancelResultsReport {
  ok: boolean
  dryRun: boolean
  summary: {
    received: number
    updated: number
    wouldUpdate: number
    notFound: number
    syncedCancelledOrders: number
    errors: number
  }
  results: RecordWaybillCancelResultItemOutcome[]
}

function parseOptionalIsoDate(value: unknown): { provided: boolean; date: Date | null; invalid?: boolean } {
  if (value === undefined) return { provided: false, date: null }
  if (value === null || value === '') return { provided: true, date: null }
  if (typeof value !== 'string') return { provided: true, date: null, invalid: true }
  const trimmed = value.trim()
  if (!trimmed) return { provided: true, date: null }
  const parsed = new Date(trimmed)
  if (Number.isNaN(parsed.getTime())) return { provided: true, date: null, invalid: true }
  return { provided: true, date: parsed }
}

function parseFollowupChannelUpdate(
  raw: Record<string, unknown>,
  keys: {
    statusKeys: readonly string[]
    boolKeys: readonly string[]
    atKeys: readonly string[]
    errorKeys?: readonly string[]
  },
): {
  provided: boolean
  status?: CancelFollowupStatus
  atProvided: boolean
  at?: Date | null
  errorProvided: boolean
  error?: string | null
  invalidError?: string
} {
  let rawStatus: unknown = undefined
  for (const key of keys.statusKeys) {
    if (raw[key] !== undefined) {
      rawStatus = raw[key]
      break
    }
  }

  let rawBool: unknown = undefined
  for (const key of keys.boolKeys) {
    if (raw[key] !== undefined) {
      rawBool = raw[key]
      break
    }
  }

  let rawAt: unknown = undefined
  for (const key of keys.atKeys) {
    if (raw[key] !== undefined) {
      rawAt = raw[key]
      break
    }
  }

  let errorProvided = false
  let errorVal: string | null = null
  if (keys.errorKeys) {
    for (const key of keys.errorKeys) {
      if (raw[key] !== undefined) {
        errorProvided = true
        if (typeof raw[key] === 'string' && raw[key].trim()) {
          errorVal = raw[key].trim().slice(0, 1000)
        } else {
          errorVal = null
        }
        break
      }
    }
  }

  const parsedAt = parseOptionalIsoDate(rawAt)
  if (parsedAt.invalid) {
    return {
      provided: false,
      atProvided: true,
      errorProvided,
      invalidError: `유효하지 않은 날짜 형식입니다 (${keys.atKeys[0]}).`,
    }
  }

  let status: CancelFollowupStatus | undefined
  if (rawStatus !== undefined && rawStatus !== null && rawStatus !== '') {
    if (typeof rawStatus !== 'string') {
      return {
        provided: false,
        atProvided: parsedAt.provided,
        errorProvided,
        invalidError: `유효하지 않은 상태 값입니다 (${keys.statusKeys[0]}).`,
      }
    }
    const normalized = rawStatus.trim().toLowerCase()
    if (!VALID_CANCEL_FOLLOWUP_STATUSES.has(normalized as CancelFollowupStatus)) {
      return {
        provided: false,
        atProvided: parsedAt.provided,
        errorProvided,
        invalidError: `${keys.statusKeys[0]}는 pending, in_progress, completed, failed, not_applicable 중 하나여야 합니다.`,
      }
    }
    status = normalized as CancelFollowupStatus
  } else if (typeof rawBool === 'boolean') {
    status = rawBool ? 'completed' : 'pending'
  } else if (parsedAt.provided && parsedAt.date) {
    status = 'completed'
  }

  const provided = status !== undefined || parsedAt.provided || errorProvided
  return {
    provided,
    status,
    atProvided: parsedAt.provided,
    at: parsedAt.date,
    errorProvided,
    error: errorVal,
  }
}

export function parseWaybillCancelResultPayload(
  rawBody: unknown,
  options: { defaultDryRun?: boolean } = {},
):
  | {
      ok: true
      data: {
        dryRun: boolean
        rawItems: Array<{ index: number; raw: Record<string, unknown> }>
      }
    }
  | { ok: false; error: string } {
  if (Array.isArray(rawBody)) {
    if (rawBody.length === 0) {
      return { ok: false, error: '기록할 취소 처리 결과 항목이 비어 있습니다.' }
    }
    if (rawBody.length > 500) {
      return { ok: false, error: '요청당 최대 500건까지 처리할 수 있습니다.' }
    }
    const rawItems: Array<{ index: number; raw: Record<string, unknown> }> = []
    for (let i = 0; i < rawBody.length; i += 1) {
      const entry = rawBody[i]
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { ok: false, error: `items[${i}]는 JSON 객체여야 합니다.` }
      }
      rawItems.push({ index: i, raw: entry as Record<string, unknown> })
    }
    return {
      ok: true,
      data: { dryRun: options.defaultDryRun ?? false, rawItems },
    }
  }

  if (!rawBody || typeof rawBody !== 'object') {
    return { ok: false, error: '요청 본문은 JSON 객체 또는 배열이어야 합니다.' }
  }

  const obj = rawBody as Record<string, unknown>
  const dryRun =
    typeof obj.dryRun === 'boolean' ? obj.dryRun : (options.defaultDryRun ?? false)
  const list = Array.isArray(obj.items)
    ? obj.items
    : Array.isArray(obj.results)
      ? obj.results
      : null

  const rawItems: Array<{ index: number; raw: Record<string, unknown> }> = []
  if (list) {
    if (list.length === 0) {
      return { ok: false, error: 'items 배열은 최소 1건 이상이어야 합니다.' }
    }
    if (list.length > 500) {
      return { ok: false, error: '요청당 최대 500건까지 처리할 수 있습니다.' }
    }
    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i]
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { ok: false, error: `items[${i}]는 JSON 객체여야 합니다.` }
      }
      rawItems.push({ index: i, raw: entry as Record<string, unknown> })
    }
  } else {
    rawItems.push({ index: 0, raw: obj })
  }

  return { ok: true, data: { dryRun, rawItems } }
}

export async function recordWaybillCancelResults(params: {
  workspaceUserId: string
  actorUserId: string | null
  updatedBy: string
  allowedMarketplaces: string[] | null
  dryRun: boolean
  rawItems: Array<{ index: number; raw: Record<string, unknown> }>
}): Promise<RecordWaybillCancelResultsReport> {
  const { workspaceUserId, actorUserId, updatedBy, allowedMarketplaces, dryRun, rawItems } = params
  const now = new Date()
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

  const results: RecordWaybillCancelResultItemOutcome[] = []
  let updated = 0
  let wouldUpdate = 0
  let notFound = 0
  let syncedCancelledOrders = 0
  let errors = 0

  for (const { index, raw } of rawItems) {
    const rawTracking = readFirstNonEmptyText(raw, [
      'trackingNumber',
      'tracking_number',
      'waybillNumber',
      '운송장번호',
    ])
    const normalizedTracking = rawTracking ? normalizeTrackingNumber(rawTracking) : ''
    if (!rawTracking || !normalizedTracking || normalizedTracking.length > 100) {
      errors += 1
      results.push({
        index,
        trackingNumber: rawTracking,
        normalizedTrackingNumber: normalizedTracking || null,
        status: 'error',
        reasonCode: 'MISSING_TRACKING_NUMBER',
        message: '유효한 운송장번호(trackingNumber)가 필요합니다.',
        syncedCancelledOrderIds: [],
        preservedShippedOrder: false,
        followup: null,
      })
      continue
    }

    const sabangnetUpdate = parseFollowupChannelUpdate(raw, {
      statusKeys: ['sabangnetCancelStatus', 'sabangnet_cancel_status'],
      boolKeys: ['sabangnetCancelled', 'sabangnet_cancelled'],
      atKeys: ['sabangnetCancelledAt', 'sabangnet_cancelled_at'],
      errorKeys: ['sabangnetErrorMessage', 'sabangnet_error_message', 'sabangnetCancelError'],
    })
    const mallUpdate = parseFollowupChannelUpdate(raw, {
      statusKeys: ['mallCancelStatus', 'mall_cancel_status'],
      boolKeys: ['mallCancelApproved', 'mall_cancel_approved'],
      atKeys: ['mallCancelApprovedAt', 'mall_cancel_approved_at'],
      errorKeys: ['mallErrorMessage', 'mall_error_message', 'mallCancelError'],
    })
    const cjUpdate = parseFollowupChannelUpdate(raw, {
      statusKeys: ['cjCancelStatus', 'cj_cancel_status'],
      boolKeys: ['cjCancelled', 'cj_cancelled'],
      atKeys: ['cjCancelledAt', 'cj_cancelled_at'],
    })

    const validationErr =
      sabangnetUpdate.invalidError ?? mallUpdate.invalidError ?? cjUpdate.invalidError
    if (validationErr) {
      errors += 1
      results.push({
        index,
        trackingNumber: rawTracking,
        normalizedTrackingNumber: normalizedTracking,
        status: 'error',
        reasonCode: 'INVALID_FIELD',
        message: validationErr,
        syncedCancelledOrderIds: [],
        preservedShippedOrder: false,
        followup: null,
      })
      continue
    }

    const hasSharedError =
      raw.errorMessage !== undefined
      || raw.error_message !== undefined
      || raw.cancelFollowupError !== undefined
    const sharedErrorText = readFirstNonEmptyText(raw, [
      'errorMessage',
      'error_message',
      'cancelFollowupError',
    ])?.slice(0, 1000) ?? null

    const hasNote =
      raw.note !== undefined || raw.memo !== undefined || raw.cancelFollowupNote !== undefined
    const noteText = readFirstNonEmptyText(raw, ['note', 'memo', 'cancelFollowupNote'])?.slice(0, 1000) ?? null

    if (
      !sabangnetUpdate.provided
      && !mallUpdate.provided
      && !cjUpdate.provided
      && !hasSharedError
      && !hasNote
    ) {
      errors += 1
      results.push({
        index,
        trackingNumber: rawTracking,
        normalizedTrackingNumber: normalizedTracking,
        status: 'error',
        reasonCode: 'NO_FIELDS_TO_UPDATE',
        message:
          '갱신할 상태 필드가 없습니다 (sabangnetCancelStatus, mallCancelStatus, cjCancelStatus, errorMessage, note 중 1개 이상 필요).',
        syncedCancelledOrderIds: [],
        preservedShippedOrder: false,
        followup: null,
      })
      continue
    }

    const optionalMarketplaceOrderId = readFirstNonEmptyText(raw, [
      'marketplaceOrderId',
      'marketplace_order_id',
      'orderNumber',
    ])
    const optionalOrderId = readFirstNonEmptyText(raw, ['orderId', 'order_id'])

    const itemOutcome = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(cancelledWaybillRecalls)
        .where(
          and(
            eq(cancelledWaybillRecalls.userId, workspaceUserId),
            eq(cancelledWaybillRecalls.normalizedTrackingNumber, normalizedTracking),
          ),
        )
        .limit(1)

      if (!existing) {
        return {
          status: 'not_found' as const,
          reasonCode: 'WAYBILL_RECALL_NOT_FOUND',
          message: `운송장 ${rawTracking}에 해당하는 회수/차단 송장 이력을 찾을 수 없습니다.`,
          syncedCancelledOrderIds: [] as string[],
          preservedShippedOrder: false,
          followup: null as WaybillCancelFollowupInfo | null,
        }
      }

      // Check marketplace permission if token is scoped to specific marketplaces
      const snap = (existing.snapshot ?? {}) as Record<string, unknown>
      const snapBlockedOrders = Array.isArray(snap.blockedOrders)
        ? (snap.blockedOrders as WaybillOrderSummary[])
        : []
      const snapRemainingOrders = Array.isArray(snap.remainingNormalOrders)
        ? (snap.remainingNormalOrders as WaybillOrderSummary[])
        : []
      const rowMarkets = Array.from(
        new Set(
          [
            existing.externalMarketplaceId,
            ...snapBlockedOrders.map((o) => o.marketplaceId),
          ].filter((m): m is string => Boolean(m && m !== 'external')),
        ),
      )
      if (
        allowedMarketplaces
        && allowedMarketplaces.length > 0
        && rowMarkets.length > 0
        && !rowMarkets.some((m) => isMarketplaceAllowedForBot(allowedMarketplaces, m))
      ) {
        return {
          status: 'error' as const,
          reasonCode: 'MARKETPLACE_FORBIDDEN',
          message: `이 토큰에는 해당 송장의 판매처(${rowMarkets.join(', ')}) 업데이트 권한이 없습니다.`,
          syncedCancelledOrderIds: [] as string[],
          preservedShippedOrder: false,
          followup: null as WaybillCancelFollowupInfo | null,
        }
      }

      // Partial-update merge: preserve all untouched channels verbatim!
      let nextSabangnetStatus = normalizeCancelFollowupStatusValue(existing.sabangnetCancelStatus)
      let nextSabangnetAt: Date | null = existing.sabangnetCancelledAt ?? null
      let nextSabangnetErr: string | null = existing.sabangnetCancelError ?? null

      if (sabangnetUpdate.provided) {
        if (sabangnetUpdate.status !== undefined) {
          nextSabangnetStatus = sabangnetUpdate.status
          if (sabangnetUpdate.status === 'completed') {
            nextSabangnetAt = sabangnetUpdate.atProvided
              ? (sabangnetUpdate.at ?? now)
              : (existing.sabangnetCancelledAt ?? now)
            if (!sabangnetUpdate.errorProvided) {
              nextSabangnetErr = null
            }
          } else if (sabangnetUpdate.status === 'not_applicable') {
            nextSabangnetAt = sabangnetUpdate.atProvided ? (sabangnetUpdate.at ?? null) : null
            if (!sabangnetUpdate.errorProvided) {
              nextSabangnetErr = null
            }
          } else if (sabangnetUpdate.status === 'pending' || sabangnetUpdate.status === 'in_progress' || sabangnetUpdate.status === 'failed') {
            if (sabangnetUpdate.atProvided) {
              nextSabangnetAt = sabangnetUpdate.at ?? null
            } else {
              nextSabangnetAt = null
            }
            if (sabangnetUpdate.status === 'failed' && !sabangnetUpdate.errorProvided && sharedErrorText) {
              nextSabangnetErr = sharedErrorText
            } else if (sabangnetUpdate.status === 'pending' && !sabangnetUpdate.errorProvided) {
              nextSabangnetErr = null
            }
          }
        } else if (sabangnetUpdate.atProvided) {
          nextSabangnetAt = sabangnetUpdate.at ?? null
        }
        if (sabangnetUpdate.errorProvided) {
          nextSabangnetErr = sabangnetUpdate.error ?? null
        }
      }

      let nextMallStatus = normalizeCancelFollowupStatusValue(existing.mallCancelStatus)
      let nextMallAt: Date | null = existing.mallCancelApprovedAt ?? null
      let nextMallErr: string | null = existing.mallCancelError ?? null

      if (mallUpdate.provided) {
        if (mallUpdate.status !== undefined) {
          nextMallStatus = mallUpdate.status
          if (mallUpdate.status === 'completed') {
            nextMallAt = mallUpdate.atProvided
              ? (mallUpdate.at ?? now)
              : (existing.mallCancelApprovedAt ?? now)
            if (!mallUpdate.errorProvided) {
              nextMallErr = null
            }
          } else if (mallUpdate.status === 'not_applicable') {
            nextMallAt = mallUpdate.atProvided ? (mallUpdate.at ?? null) : null
            if (!mallUpdate.errorProvided) {
              nextMallErr = null
            }
          } else if (mallUpdate.status === 'pending' || mallUpdate.status === 'in_progress' || mallUpdate.status === 'failed') {
            if (mallUpdate.atProvided) {
              nextMallAt = mallUpdate.at ?? null
            } else {
              nextMallAt = null
            }
            if (mallUpdate.status === 'failed' && !mallUpdate.errorProvided && sharedErrorText) {
              nextMallErr = sharedErrorText
            } else if (mallUpdate.status === 'pending' && !mallUpdate.errorProvided) {
              nextMallErr = null
            }
          }
        } else if (mallUpdate.atProvided) {
          nextMallAt = mallUpdate.at ?? null
        }
        if (mallUpdate.errorProvided) {
          nextMallErr = mallUpdate.error ?? null
        }
      }

      let nextCjStatus = normalizeCancelFollowupStatusValue(existing.cjCancelStatus)
      let nextCjAt: Date | null = existing.cjCancelledAt ?? null
      if (cjUpdate.provided) {
        if (cjUpdate.status !== undefined) {
          nextCjStatus = cjUpdate.status
          if (cjUpdate.status === 'completed') {
            nextCjAt = cjUpdate.atProvided ? (cjUpdate.at ?? now) : (existing.cjCancelledAt ?? now)
          } else if (cjUpdate.atProvided) {
            nextCjAt = cjUpdate.at ?? null
          } else {
            nextCjAt = null
          }
        } else if (cjUpdate.atProvided) {
          nextCjAt = cjUpdate.at ?? null
        }
      }

      // Compute unified cancelFollowupError cleanly across partial updates
      let nextFollowupError: string | null
      if (hasSharedError) {
        nextFollowupError = sharedErrorText
      } else {
        const activeErrors: string[] = []
        if (nextSabangnetStatus === 'failed' && nextSabangnetErr) {
          activeErrors.push(`사방넷: ${nextSabangnetErr}`)
        }
        if (nextMallStatus === 'failed' && nextMallErr) {
          activeErrors.push(`쇼핑몰: ${nextMallErr}`)
        }
        if (activeErrors.length > 0) {
          nextFollowupError = activeErrors.join(' / ')
        } else if (
          nextSabangnetStatus !== 'failed'
          && nextMallStatus !== 'failed'
          && nextCjStatus !== 'failed'
        ) {
          nextFollowupError = null
        } else {
          nextFollowupError = existing.cancelFollowupError ?? null
        }
      }

      const nextNote = hasNote ? noteText : (existing.cancelFollowupNote ?? null)

      const nextFollowupInfo: WaybillCancelFollowupInfo = {
        sabangnetCancelStatus: nextSabangnetStatus,
        sabangnetCancelledAt: nextSabangnetAt ? nextSabangnetAt.toISOString() : null,
        sabangnetCancelError: nextSabangnetErr,
        mallCancelStatus: nextMallStatus,
        mallCancelApprovedAt: nextMallAt ? nextMallAt.toISOString() : null,
        mallCancelError: nextMallErr,
        cjCancelStatus: nextCjStatus,
        cjCancelledAt: nextCjAt ? nextCjAt.toISOString() : null,
        cancelFollowupError: nextFollowupError,
        cancelFollowupNote: nextNote,
        cancelFollowupUpdatedBy: updatedBy,
        cancelFollowupUpdatedAt: now.toISOString(),
      }

      // Identify linked unshipped cancel-requested SaaS orders to sync to `cancelled` when mallCancelStatus === 'completed'
      const syncedIds: string[] = []
      let preservedShippedOrder = false

      if (nextMallStatus === 'completed') {
        const remainingNormalOrderIds = new Set(
          snapRemainingOrders.map((o) => o.orderId).filter((id) => UUID_RE.test(id)),
        )
        const candidateOrderIds = new Set<string>()
        if (existing.externalOrderId && UUID_RE.test(existing.externalOrderId)) {
          candidateOrderIds.add(existing.externalOrderId)
        }
        if (optionalOrderId && UUID_RE.test(optionalOrderId)) {
          candidateOrderIds.add(optionalOrderId)
        }
        for (const bo of snapBlockedOrders) {
          if (UUID_RE.test(bo.orderId)) {
            candidateOrderIds.add(bo.orderId)
          }
        }
        for (const remId of remainingNormalOrderIds) {
          candidateOrderIds.delete(remId)
        }

        const candidateMktOrderIds = new Set<string>()
        if (existing.externalMarketplaceOrderId) {
          candidateMktOrderIds.add(existing.externalMarketplaceOrderId)
        }
        if (optionalMarketplaceOrderId) {
          candidateMktOrderIds.add(optionalMarketplaceOrderId)
        }
        for (const bo of snapBlockedOrders) {
          if (bo.marketplaceOrderId && bo.marketplaceOrderId !== '-') {
            candidateMktOrderIds.add(bo.marketplaceOrderId)
          }
        }

        // Also check shipments for this tracking number
        const shipmentRows = await tx
          .select({ orderId: shipments.orderId })
          .from(shipments)
          .where(
            and(
              eq(shipments.userId, workspaceUserId),
              eq(shipments.normalizedTrackingNumber, normalizedTracking),
            ),
          )
        for (const s of shipmentRows) {
          if (!remainingNormalOrderIds.has(s.orderId)) {
            candidateOrderIds.add(s.orderId)
          }
        }

        const lookupConds = []
        if (candidateOrderIds.size > 0) {
          lookupConds.push(inArray(orders.id, Array.from(candidateOrderIds)))
        }
        if (candidateMktOrderIds.size > 0) {
          lookupConds.push(inArray(orders.marketplaceOrderId, Array.from(candidateMktOrderIds)))
        }

        if (lookupConds.length > 0) {
          const matchedOrders = await tx
            .select({
              id: orders.id,
              marketplaceId: orders.marketplaceId,
              marketplaceOrderId: orders.marketplaceOrderId,
              status: orders.status,
              isHeld: orders.isHeld,
              marketplaceStatus: orders.marketplaceStatus,
              marketplaceCollectionStatus: orders.marketplaceCollectionStatus,
            })
            .from(orders)
            .where(and(eq(orders.userId, workspaceUserId), or(...lookupConds)!))

          const matchedOrderIdList = matchedOrders.map((o) => o.id)
          const activeCancelClaimOrderIds = new Set<string>()
          if (matchedOrderIdList.length > 0) {
            const claimRows = await tx
              .select({ orderId: claims.orderId })
              .from(claims)
              .where(
                and(
                  eq(claims.userId, workspaceUserId),
                  eq(claims.claimType, 'cancel'),
                  sql`${claims.claimStatus} NOT IN ('rejected', 'withdrawn')`,
                  inArray(claims.orderId, matchedOrderIdList),
                ),
              )
            for (const c of claimRows) {
              if (c.orderId) activeCancelClaimOrderIds.add(c.orderId)
            }
          }

          for (const ord of matchedOrders) {
            if (remainingNormalOrderIds.has(ord.id)) continue
            // If matched only by marketplaceOrderId, verify marketplace matches rowMarkets (when known)
            if (
              !candidateOrderIds.has(ord.id)
              && rowMarkets.length > 0
              && !rowMarkets.includes(ord.marketplaceId)
            ) {
              continue
            }
            if (SHIPPED_ORDER_STATUSES.has(ord.status)) {
              preservedShippedOrder = true
              continue
            }
            if (ord.status === 'cancelled') continue

            const isCancelPendingOrder =
              ord.isHeld
              || ord.marketplaceCollectionStatus === 'cancelled'
              || classifyCancelOrHoldStatus(ord.marketplaceStatus) !== null
              || activeCancelClaimOrderIds.has(ord.id)
              || existing.externalOrderId === ord.id

            if (!isCancelPendingOrder) continue

            if (!dryRun) {
              await tx
                .update(orders)
                .set({
                  status: 'cancelled',
                  previousStatus: ord.status,
                  marketplaceStatus: '취소완료',
                  marketplaceCollectionStatus: 'cancelled',
                  updatedAt: now,
                })
                .where(and(eq(orders.id, ord.id), eq(orders.userId, workspaceUserId)))
              try {
                await logOrderChange(
                  {
                    orderId: ord.id,
                    userId: workspaceUserId,
                    actorId: actorUserId,
                    action: 'waybill.mall_cancel_approved',
                    title: '쇼핑몰 취소승인 완료 동기화',
                    description: `송장 ${existing.trackingNumber} 후속 취소 처리 (${updatedBy})`,
                    before: { status: ord.status, marketplaceStatus: ord.marketplaceStatus },
                    after: { status: 'cancelled', marketplaceStatus: '취소완료' },
                  },
                  tx,
                )
              } catch {
                // Ignore optional change-log absence in minimal test DBs
              }
            }
            syncedIds.push(ord.id)
          }
        }
      }

      if (dryRun) {
        return {
          status: 'would_update' as const,
          reasonCode: 'WOULD_UPDATE_CANCEL_RESULT',
          message: '사방넷/쇼핑몰 취소 처리 결과를 갱신할 예정입니다.',
          syncedCancelledOrderIds: syncedIds,
          preservedShippedOrder,
          followup: nextFollowupInfo,
        }
      }

      await tx
        .update(cancelledWaybillRecalls)
        .set({
          sabangnetCancelStatus: nextSabangnetStatus,
          sabangnetCancelledAt: nextSabangnetAt,
          sabangnetCancelError: nextSabangnetErr,
          mallCancelStatus: nextMallStatus,
          mallCancelApprovedAt: nextMallAt,
          mallCancelError: nextMallErr,
          cjCancelStatus: nextCjStatus,
          cjCancelledAt: nextCjAt,
          cancelFollowupError: nextFollowupError,
          cancelFollowupNote: nextNote,
          cancelFollowupUpdatedBy: updatedBy,
          cancelFollowupUpdatedAt: now,
          updatedAt: now,
        })
        .where(eq(cancelledWaybillRecalls.id, existing.id))

      return {
        status: 'updated' as const,
        reasonCode: 'UPDATED_CANCEL_RESULT',
        message: '사방넷/쇼핑몰 취소 처리 결과를 기록했습니다.',
        syncedCancelledOrderIds: syncedIds,
        preservedShippedOrder,
        followup: nextFollowupInfo,
      }
    })

    if (itemOutcome.status === 'updated') updated += 1
    else if (itemOutcome.status === 'would_update') wouldUpdate += 1
    else if (itemOutcome.status === 'not_found') {
      notFound += 1
      errors += 1
    } else if (itemOutcome.status === 'error') {
      errors += 1
    }
    syncedCancelledOrders += itemOutcome.syncedCancelledOrderIds.length

    results.push({
      index,
      trackingNumber: rawTracking,
      normalizedTrackingNumber: normalizedTracking,
      ...itemOutcome,
    })
  }

  return {
    ok: errors === 0,
    dryRun,
    summary: {
      received: rawItems.length,
      updated,
      wouldUpdate,
      notFound,
      syncedCancelledOrders,
      errors,
    },
    results,
  }
}
