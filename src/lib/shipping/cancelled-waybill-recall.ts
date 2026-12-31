import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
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
import { logOrderChange } from '@/lib/orders/change-log'
import { normalizeTrackingNumber } from '@/lib/shipping/tracking-number'

export type WaybillBlockErrorCode =
  | 'CANCELLED_ORDER_BLOCKED'
  | 'PARTIAL_CANCEL_BLOCKED'

export type OrderBlockCategory =
  | 'cancelled'
  | 'cancel_requested'
  | 'cancel_claim'
  | 'hold'
  | 'normal'

export type WaybillRecallStatus = 'pending' | 'recalled_and_discarded'

export type WaybillRecallType =
  | 'full_cancel'
  | 'partial_cancel_combined'
  | 'manual_hold'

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
  recallStatus: WaybillRecallStatus
  blockReasonCode: WaybillBlockErrorCode
  isPartialCancelCombined: boolean
  logisticsBlockedAt: string | null
  logisticsBlockedCount: number
  recalledAt: string | null
  recalledBy: string | null
  recalledByLabel: string | null
  blockedOrders: WaybillOrderSummary[]
  remainingNormalOrders: WaybillOrderSummary[]
  latestActivityAt: string
}

export interface OfficeRecallScanResult {
  outcome:
    | 'recalled_full'
    | 'recalled_partial_combined'
    | 'normal_order_rejected'
    | 'already_recalled'
    | 'not_found'
  rejected?: boolean
  errorCode?: string
  recallStatus?: WaybillRecallStatus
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
    .filter((r) => r.recallStatus !== 'recalled_and_discarded')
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

      pending.push({
        trackingNumber: evaluation.trackingNumber,
        normalizedTrackingNumber: evaluation.normalizedTrackingNumber,
        carrierName: evaluation.carrierName,
        recallType: evaluation.recallType,
        recallTypeLabel: evaluation.recallTypeLabel,
        recallStatus: 'pending',
        blockReasonCode: evaluation.errorCode,
        isPartialCancelCombined: evaluation.isPartialCancelCombined,
        logisticsBlockedAt: recallRecord?.logisticsBlockedAt
          ? recallRecord.logisticsBlockedAt.toISOString()
          : null,
        logisticsBlockedCount: recallRecord?.logisticsBlockedCount ?? 0,
        recalledAt: null,
        recalledBy: null,
        recalledByLabel: null,
        blockedOrders: evaluation.blockedOrders,
        remainingNormalOrders: evaluation.remainingNormalOrders,
        latestActivityAt: new Date(latestTimestamp || Date.now()).toISOString(),
      })
    }
  }

  pending.sort((a, b) => {
    // Prioritize logistics-blocked items slightly or sort newest first
    const aBlocked = a.logisticsBlockedAt ? 1 : 0
    const bBlocked = b.logisticsBlockedAt ? 1 : 0
    if (aBlocked !== bBlocked) return bBlocked - aBlocked
    return new Date(b.latestActivityAt).getTime() - new Date(a.latestActivityAt).getTime()
  })

  const completed: CancelledWaybillRecallListItem[] = recallRows
    .filter((row) => row.recallStatus === 'recalled_and_discarded')
    .sort((a, b) => (b.recalledAt?.getTime() ?? 0) - (a.recalledAt?.getTime() ?? 0))
    .slice(0, 50)
    .map((row) => {
      const snap = (row.snapshot ?? {}) as Record<string, unknown>
      const isPartial =
        Boolean(snap.isPartialCancelCombined) || row.blockReasonCode === 'PARTIAL_CANCEL_BLOCKED'
      const recallType: WaybillRecallType =
        (snap.recallType as WaybillRecallType | undefined)
        ?? (isPartial ? 'partial_cancel_combined' : 'full_cancel')
      const recallTypeLabel =
        typeof snap.recallTypeLabel === 'string' && snap.recallTypeLabel
          ? snap.recallTypeLabel
          : recallType === 'partial_cancel_combined'
            ? '부분취소 합포장'
            : recallType === 'manual_hold'
              ? '출고보류'
              : '전체취소'
      return {
        trackingNumber: row.trackingNumber,
        normalizedTrackingNumber: row.normalizedTrackingNumber,
        carrierName: typeof snap.carrierName === 'string' ? snap.carrierName : '',
        recallType,
        recallTypeLabel,
        recallStatus: 'recalled_and_discarded',
        blockReasonCode: (row.blockReasonCode as WaybillBlockErrorCode) ?? 'CANCELLED_ORDER_BLOCKED',
        isPartialCancelCombined: isPartial,
        logisticsBlockedAt: row.logisticsBlockedAt ? row.logisticsBlockedAt.toISOString() : null,
        logisticsBlockedCount: row.logisticsBlockedCount ?? 0,
        recalledAt: row.recalledAt ? row.recalledAt.toISOString() : null,
        recalledBy: row.recalledBy ?? null,
        recalledByLabel: row.recalledByLabel ?? null,
        blockedOrders: Array.isArray(snap.blockedOrders)
          ? (snap.blockedOrders as WaybillOrderSummary[])
          : [],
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
  const resolvedDisplay = matchedRows[0]?.trackingNumber ?? rawInput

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

    return {
      httpStatus: 200,
      payload: {
        outcome: 'already_recalled',
        recallStatus: 'recalled_and_discarded',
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

  // Case ③: Safety guard — Normal order waybill scanned in office discard mode!
  if (!evaluation || !evaluation.blocked) {
    return {
      httpStatus: 409,
      payload: {
        outcome: 'normal_order_rejected',
        rejected: true,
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

  // Case ① / ②: Valid cancelled / hold / partial-cancel combined waybill -> confirm recall & discard!
  const now = new Date()
  const actorLabel = await resolveActorLabel(params.actorUserId, params.actorEmail)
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
    })

  // Record audit trail on blocked order(s) — never mutate remaining normal orders!
  for (const blockedOrder of evaluation.blockedOrders) {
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

  if (evaluation.isPartialCancelCombined) {
    const remainingText = formatRemainingItemsSummary(evaluation.remainingNormalOrders)
    const msg = remainingText
      ? `부분취소 합포장 송장 회수 완료 — 취소 외 잔여 정상 품목(${remainingText})은 새 송장 재출력 대상입니다`
      : '부분취소 합포장 송장 회수 완료 — 취소 외 잔여 정상 품목은 새 송장 재출력 대상입니다'

    return {
      httpStatus: 200,
      payload: {
        outcome: 'recalled_partial_combined',
        recallStatus: 'recalled_and_discarded',
        isPartialCancelCombined: true,
        trackingNumber: resolvedDisplay,
        normalizedTrackingNumber: resolvedNormalized,
        carrierName: evaluation.carrierName,
        recalledAt: (saved?.recalledAt ?? now).toISOString(),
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

  const fullMsg = '이 제품·이 송장이 정상 회수 확인되었습니다 — 이제 송장을 폐기하세요'
  return {
    httpStatus: 200,
    payload: {
      outcome: 'recalled_full',
      recallStatus: 'recalled_and_discarded',
      isPartialCancelCombined: false,
      trackingNumber: resolvedDisplay,
      normalizedTrackingNumber: resolvedNormalized,
      carrierName: evaluation.carrierName,
      recalledAt: (saved?.recalledAt ?? now).toISOString(),
      recalledByLabel: actorLabel,
      logisticsBlockedAt: saved?.logisticsBlockedAt
        ? saved.logisticsBlockedAt.toISOString()
        : null,
      bannerTitle: fullMsg,
      message: fullMsg,
      ttsText: '회수 확인되었습니다. 이제 송장을 폐기하세요',
      blockedOrders: evaluation.blockedOrders,
      remainingNormalOrders: [],
    },
  }
}
