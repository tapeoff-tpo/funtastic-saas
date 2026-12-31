import ExcelJS from 'exceljs'
import { and, desc, eq, inArray, ne, or, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  cancelledWaybillRecalls,
  claims,
  inquiries,
  orderMemos,
  orders,
  shipments,
  unshippedReprintQueue,
  userProfiles,
} from '@/lib/db/schema'
import { isMarketplaceAllowedForBot } from '@/lib/bot-ingest/auth'
import { normalizeBotMarketplaceId } from '@/lib/bot-ingest/marketplaces'
import { resolveMarketplaceDisplayName } from '@/lib/marketplace/collect-options'
import { logOrderChange } from '@/lib/orders/change-log'
import { formatShippingAddress } from '@/lib/orders/shipping-address'
import { normalizeTrackingNumber } from '@/lib/shipping/tracking-number'
import {
  evaluateWaybillGroup,
  extractCancelFollowupInfo,
  findShipmentsForWaybill,
  isActiveCancelClaim,
  loadOrderItemsAndClaimsForRows,
  normalizeCancelFollowupStatusValue,
  type CancelFollowupStatus,
  type CancelledWaybillRecallRow,
  type ClaimRecordForBlockCheck,
  type RawShipmentOrderRow,
  type WaybillOrderSummary,
} from '@/lib/shipping/cancelled-waybill-recall'
import {
  detectSoldoutForOrders,
  enqueueUnshippedReprintRows,
  expandOrderComponentsForReprint,
  getKstTodayDateString,
  isOptionalTableMissingError,
  normalizeIsoDate,
  normalizeSkuKey,
} from '@/lib/shipping/inbound-reprint-queue'
import {
  buildOfficeScanHoldReason,
  buildWarehouseInspectedHoldReason,
  notifyOrcaClaimWarehouseInspected,
  notifyOrcaOfficeWaybillScanned,
  type OfficeRecallCategory,
  type OrcaClaimWarehouseInspectedPayload,
  type OrcaOfficeWaybillWebhookPayload,
  type OrcaWaybillRemainingNormalItem,
} from '@/lib/shipping/orca-waybill-webhook'
import { loadSkuWarehouseEnrichment } from '@/lib/cs/claims-enrichment'

export type { CancelFollowupStatus, OfficeRecallCategory }

export type SpecialReviewStatus = 'not_applicable' | 'pending_bot' | 'bot_investigating' | 'resolved'
export type ExchangeReturnStatus = 'not_applicable' | 'pending' | 'in_progress' | 'completed' | 'failed'
export type WarehouseInspectionStatus = 'not_applicable' | 'pending' | 'normal_remorse' | 'issue_flagged'
export type SiteProcessStatus =
  | 'not_applicable'
  | 'pending'
  | 'auto_processing'
  | 'completed'
  | 'hold_issue'
  | 'failed'
export type SabangnetClaimStatus = 'not_applicable' | 'pending' | 'in_progress' | 'completed' | 'failed'
export type RestockStatus = 'not_applicable' | 'pending' | 'completed' | 'blocked_defective'
export type ExchangeReturnClaimType = 'return' | 'exchange'

export const WAREHOUSE_ISSUE_TAG_DEFINITIONS = [
  {
    code: 'damaged_defective',
    label: '실물 파손·불량 확인 (공장/택배 귀책 판정 필요)',
    shortLabel: '파손·불량',
  },
  {
    code: 'used_or_missing_parts',
    label: '사용흔적 · 구성품 누락 · 박스 훼손 (환불 차감·거부 확인)',
    shortLabel: '사용흔적·누락·훼손',
  },
  {
    code: 'wrong_item_or_qty',
    label: '수량 불일치 · 타상품 오반품',
    shortLabel: '수량불일치·오반품',
  },
  {
    code: 'fault_dispute',
    label: '고객 불량 주장 vs 물류 실물 정상 (반품배송비 귀책 분쟁 우려)',
    shortLabel: '귀책 분쟁',
  },
  {
    code: 'fee_manual_check',
    label: '반품배송비 직접 송금·차감 수동 확인 필요',
    shortLabel: '배송비 수동확인',
  },
  {
    code: 'other_issue',
    label: '기타 특이사항',
    shortLabel: '기타',
  },
] as const

export type WarehouseIssueTagCode = (typeof WAREHOUSE_ISSUE_TAG_DEFINITIONS)[number]['code']

const VALID_OFFICE_CATEGORIES = new Set<OfficeRecallCategory>([
  'cancel',
  'unshipped_soldout',
  'exchange_return',
  'special_review',
])
const VALID_FOLLOWUP_STATUSES = new Set<CancelFollowupStatus>([
  'pending',
  'in_progress',
  'completed',
  'failed',
  'not_applicable',
])
const VALID_SPECIAL_STATUSES = new Set<SpecialReviewStatus>([
  'not_applicable',
  'pending_bot',
  'bot_investigating',
  'resolved',
])
const VALID_EXCHANGE_STATUSES = new Set<ExchangeReturnStatus>([
  'not_applicable',
  'pending',
  'in_progress',
  'completed',
  'failed',
])
const VALID_WAREHOUSE_INSPECTION_STATUSES = new Set<WarehouseInspectionStatus>([
  'not_applicable',
  'pending',
  'normal_remorse',
  'issue_flagged',
])
const VALID_SITE_PROCESS_STATUSES = new Set<SiteProcessStatus>([
  'not_applicable',
  'pending',
  'auto_processing',
  'completed',
  'hold_issue',
  'failed',
])
const VALID_SABANGNET_CLAIM_STATUSES = new Set<SabangnetClaimStatus>([
  'not_applicable',
  'pending',
  'in_progress',
  'completed',
  'failed',
])
const VALID_RESTOCK_STATUSES = new Set<RestockStatus>([
  'not_applicable',
  'pending',
  'completed',
  'blocked_defective',
])
const VALID_ISSUE_TAG_CODES = new Set<string>(
  WAREHOUSE_ISSUE_TAG_DEFINITIONS.map((d) => d.code),
)

export const OFFICE_RECALL_TTS_BY_CATEGORY: Record<OfficeRecallCategory, string> = {
  cancel: '취소 폐기',
  unshipped_soldout: '품절 미발 기록',
  exchange_return: '교환 반품 확인',
  special_review: '특이건 확인 필요',
}

export const OFFICE_RECALL_CATEGORY_LABELS: Record<OfficeRecallCategory, string> = {
  cancel: '취소',
  unshipped_soldout: '품절미발송',
  exchange_return: '교환·반품',
  special_review: '특이건',
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHIPPED_ORDER_STATUSES = new Set(['shipped', 'delivering', 'delivered'])
const UPLOADED_SHIPMENT_STATUSES = new Set(['uploaded', 'confirmed'])
const INACTIVE_CLAIM_STATUSES = new Set(['rejected', 'withdrawn'])

const CHANGE_INQUIRY_RE =
  /(옵션\s*변경|주소\s*변경|배송지\s*변경|색상\s*변경|사이즈\s*변경|수량\s*변경|변경\s*요청|변경해\s*주|출고\s*보류|발송\s*보류|보류\s*요청|보류해)/i
const EXCHANGE_RETURN_INQUIRY_RE = /(교환|반품|반송|회수\s*요청|맞교환|환불\s*요청)/i
const SELLER_FAULT_REASON_RE =
  /(불량|파손|훼손|깨짐|깨져|금이|오배송|다른\s*상품|오발송|누락|하자|고장|작동\s*안|불량품|파손품|defect|damage|broken|wrong\s*item|missing)/i
const REMORSE_REASON_RE = /(단순\s*변심|변심|마음에|필요\s*없|주문\s*실수|오주문|remorse|change[_\s-]*of[_\s-]*mind)/i

export interface DetachedShipmentBackup {
  orderId: string
  trackingNumber: string
  normalizedTrackingNumber: string
  carrierId: string
  carrierName: string
  uploadStatus: string
  shippedAt: string | null
  originalOrderStatus: string
}

export interface OfficeRecallItemDetail {
  sku: string | null
  productName: string
  optionName: string | null
  quantity: number
  availableStock?: number | null
  warehouseLocation?: string | null
}

export interface OfficeRecallCustomerMedia {
  url: string
  kind: 'image' | 'video'
  label?: string | null
}

export interface OfficeRecallHubItem {
  id: string
  trackingNumber: string
  normalizedTrackingNumber: string
  recallStatus: 'pending' | 'recalled_and_discarded' | 'undone'
  category: OfficeRecallCategory
  categoryLabel: string
  subReason: string
  classificationReason: string
  classificationSource: string
  isSpecial: boolean
  isProblemAlert: boolean
  sourceType: string
  marketplaceId: string | null
  marketplaceName: string
  marketplaceOrderId: string | null
  sabangnetOrderId: string | null
  orderId: string | null
  items: OfficeRecallItemDetail[]
  remainingNormalItems: OrcaWaybillRemainingNormalItem[]
  warehouseLocation: string | null
  matchedInboundDate: string | null
  reprintStatus: string | null
  cancelApprovalReady: boolean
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
  exchangeReturnStatus: ExchangeReturnStatus
  exchangeReturnUpdatedAt: string | null
  linkedClaimId: string | null
  linkedInquiryId: string | null
  claimType: ExchangeReturnClaimType | null
  customerClaimReason: string | null
  customerClaimsSellerFault: boolean
  customerMedia: OfficeRecallCustomerMedia[]
  warehouseInspectionStatus: WarehouseInspectionStatus
  warehouseInspectedAt: string | null
  warehouseInspectedByLabel: string | null
  warehouseIssueTags: string[]
  warehouseMemo: string | null
  warehouseMediaUrls: string[]
  restockEligible: boolean | null
  siteProcessStatus: SiteProcessStatus
  siteProcessedAt: string | null
  siteProcessNote: string | null
  sabangnetClaimStatus: SabangnetClaimStatus
  sabangnetClaimProcessedAt: string | null
  restockStatus: RestockStatus
  specialReviewStatus: SpecialReviewStatus
  specialReviewNote: string | null
  specialReviewUpdatedAt: string | null
  logisticsBlockedAt: string | null
  logisticsBlockedCount: number
  recalledAt: string | null
  recalledByLabel: string | null
  registeredAt: string | null
  registeredBy: string | null
  webhookNotifiedAt: string | null
  webhookLastEvent: string | null
  updatedAt: string
  createdAt: string
}

export interface OfficeRecallHubSummary {
  todayScannedTotal: number
  totalDiscarded: number
  cancelTotal: number
  cancelCompleted: number
  cancelPending: number
  unshippedTotal: number
  unshippedEtaMatched: number
  unshippedEtaUnknown: number
  exchangeReturnTotal: number
  exchangeReturnPending: number
  warehouseInspectionPending: number
  warehouseNormalRemorse: number
  warehouseIssueHold: number
  specialReviewTotal: number
  specialReviewPending: number
  problemAlertCount: number
  unrecalledPendingCount: number
}

export interface OfficeRecallScanResponse {
  ok: true
  alreadyRecalled: boolean
  id: string
  trackingNumber: string
  normalizedTrackingNumber: string
  category: OfficeRecallCategory
  categoryLabel: string
  subReason: string
  classificationReason: string
  isSpecial: boolean
  ttsText: string
  webhookSent: boolean
  webhookEvent: string | null
  reprintQueueIds: string[]
  matchedInboundEta: { expectedDate: string; title: string; sourceLabel: string } | null
  item: OfficeRecallHubItem
}

function readRawString(
  raw: Record<string, unknown> | null | undefined,
  keys: readonly string[],
): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  for (const key of keys) {
    const val = raw[key]
    if (typeof val === 'string') {
      const trimmed = val.trim()
      if (trimmed && trimmed !== '-') return trimmed
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      return String(val)
    }
  }
  return null
}

function extractSabangnetOrderIdFromRaw(raw: Record<string, unknown> | null | undefined): string | null {
  return readRawString(raw, [
    'sabangnetOrderId',
    'sabangnet_order_id',
    'sabangnetOrderNo',
    'sabangnet_order_no',
    'sabangnetIdx',
    'IDX',
    'idx',
    '주문번호(사방넷)',
    '사방넷주문번호',
  ])
}

export function detectCustomerSellerFault(reasonText: string | null | undefined): boolean {
  const text = (reasonText ?? '').trim()
  if (!text) return false
  if (SELLER_FAULT_REASON_RE.test(text)) return true
  if (REMORSE_REASON_RE.test(text)) return false
  return false
}

function extractMediaUrlsFromRaw(raw: Record<string, unknown> | null | undefined): OfficeRecallCustomerMedia[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
  const out: OfficeRecallCustomerMedia[] = []
  const seen = new Set<string>()
  const pushUrl = (rawUrl: unknown, hintKind?: 'image' | 'video', label?: string | null) => {
    if (typeof rawUrl !== 'string') return
    const trimmed = rawUrl.trim()
    if (!trimmed || seen.has(trimmed)) return
    if (!/^https?:\/\//i.test(trimmed) && !trimmed.startsWith('/')) return
    seen.add(trimmed)
    const isVideo =
      hintKind === 'video' || /\.(mp4|mov|webm|m4v)(\?|$)/i.test(trimmed)
    out.push({ url: trimmed, kind: isVideo ? 'video' : 'image', label: label ?? null })
  }

  for (const key of ['images', 'imageUrls', 'photoUrls', 'mediaUrls', 'attachments', 'files']) {
    const val = raw[key]
    if (!Array.isArray(val)) continue
    for (const entry of val) {
      if (typeof entry === 'string') {
        pushUrl(entry)
      } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const rec = entry as Record<string, unknown>
        const url = rec.url ?? rec.src ?? rec.imageUrl ?? rec.fileUrl
        const kind =
          rec.kind === 'video' || rec.type === 'video' || String(rec.mimeType ?? '').startsWith('video/')
            ? 'video'
            : 'image'
        const label = typeof rec.name === 'string' ? rec.name : typeof rec.label === 'string' ? rec.label : null
        pushUrl(url, kind, label)
      }
    }
  }
  return out.slice(0, 12)
}

async function resolveActorLabel(actorUserId: string | null, fallbackEmail?: string | null): Promise<string> {
  if (actorUserId) {
    try {
      const [profile] = await db
        .select({ displayName: userProfiles.displayName, email: userProfiles.email })
        .from(userProfiles)
        .where(eq(userProfiles.id, actorUserId))
        .limit(1)
      if (profile?.displayName?.trim()) return profile.displayName.trim()
      if (profile?.email?.trim()) return profile.email.trim()
    } catch {
      // Optional table fallback
    }
  }
  return fallbackEmail?.trim() || '사무실 담당자'
}

export function resolveEffectiveOfficeCategory(
  row: Pick<
    CancelledWaybillRecallRow,
    'officeCategory' | 'recallCategory' | 'sourceType' | 'blockReasonCode'
  >,
): OfficeRecallCategory {
  if (row.officeCategory && VALID_OFFICE_CATEGORIES.has(row.officeCategory as OfficeRecallCategory)) {
    // Also honor legacy rows before 0085 backfill if officeCategory defaulted to 'cancel'
    if (
      row.officeCategory === 'cancel'
      && (row.recallCategory === 'soldout_unshipped' || row.sourceType === 'sabangnet_unshipped')
    ) {
      return 'unshipped_soldout'
    }
    if (
      row.officeCategory === 'cancel'
      && (row.recallCategory === 'partial_cancel' || row.blockReasonCode === 'PARTIAL_CANCEL_BLOCKED')
    ) {
      return 'special_review'
    }
    return row.officeCategory as OfficeRecallCategory
  }
  if (row.recallCategory === 'soldout_unshipped' || row.sourceType === 'sabangnet_unshipped') {
    return 'unshipped_soldout'
  }
  if (row.recallCategory === 'exchange_return') return 'exchange_return'
  if (row.recallCategory === 'partial_cancel' || row.recallCategory === 'special_review') {
    return 'special_review'
  }
  return 'cancel'
}

function isRowProblemAlert(row: {
  recallStatus: string
  category: OfficeRecallCategory
  specialReviewStatus: SpecialReviewStatus
  warehouseInspectionStatus: WarehouseInspectionStatus
  siteProcessStatus: SiteProcessStatus
}): boolean {
  if (row.recallStatus === 'undone') return false
  if (row.category === 'special_review' && row.specialReviewStatus !== 'resolved') return true
  if (
    row.category === 'exchange_return'
    && (row.warehouseInspectionStatus === 'issue_flagged' || row.siteProcessStatus === 'hold_issue')
  ) {
    return true
  }
  return false
}

export function serializeOfficeRecallRow(
  row: CancelledWaybillRecallRow,
  reprintStatusByTracking?: Map<string, string>,
): OfficeRecallHubItem {
  const snap = (row.snapshot ?? {}) as Record<string, unknown>
  const category = resolveEffectiveOfficeCategory(row)
  const followup = extractCancelFollowupInfo(row)

  const snapItems = Array.isArray(snap.items) ? (snap.items as OfficeRecallItemDetail[]) : []
  const snapBlockedOrders = Array.isArray(snap.blockedOrders)
    ? (snap.blockedOrders as WaybillOrderSummary[])
    : []
  const snapRemainingNormalItems = Array.isArray(snap.remainingNormalItems)
    ? (snap.remainingNormalItems as OrcaWaybillRemainingNormalItem[])
    : Array.isArray(snap.remainingNormalOrders)
      ? (snap.remainingNormalOrders as WaybillOrderSummary[]).flatMap((ord) =>
          ord.items.map((it) => ({
            sku: it.sku,
            productName: it.productName,
            optionName: it.optionText,
            quantity: it.quantity,
            marketplaceId: ord.marketplaceId,
            marketplaceOrderId: ord.marketplaceOrderId !== '-' ? ord.marketplaceOrderId : null,
          })),
        )
      : []

  let items: OfficeRecallItemDetail[] = snapItems
  if (items.length === 0 && snapBlockedOrders.length > 0) {
    items = snapBlockedOrders.flatMap((ord) =>
      ord.items.map((it) => ({
        sku: it.sku ?? null,
        productName: it.productName,
        optionName: it.optionText ?? null,
        quantity: it.quantity,
      })),
    )
  }
  if (items.length === 0 && (row.externalProductName || row.externalSku)) {
    items = [
      {
        sku: row.externalSku ?? null,
        productName: row.externalProductName ?? row.externalSku ?? '-',
        optionName: row.externalOptionName ?? null,
        quantity: row.externalQuantity && row.externalQuantity > 0 ? row.externalQuantity : 1,
      },
    ]
  }

  const primaryBlocked = snapBlockedOrders[0]
  const marketplaceId =
    row.externalMarketplaceId
    ?? (primaryBlocked?.marketplaceId && primaryBlocked.marketplaceId !== 'external'
      ? primaryBlocked.marketplaceId
      : null)
  const marketplaceName = marketplaceId
    ? resolveMarketplaceDisplayName(marketplaceId)
    : '미매칭/사방넷'
  const marketplaceOrderId =
    row.externalMarketplaceOrderId
    ?? (primaryBlocked?.marketplaceOrderId && primaryBlocked.marketplaceOrderId !== '-'
      ? primaryBlocked.marketplaceOrderId
      : null)

  const customerMedia = Array.isArray(snap.customerMedia)
    ? (snap.customerMedia as OfficeRecallCustomerMedia[])
    : []
  const warehouseLocation =
    typeof snap.warehouseLocation === 'string' && snap.warehouseLocation.trim()
      ? snap.warehouseLocation.trim()
      : items.find((i) => i.warehouseLocation)?.warehouseLocation ?? null

  const specialReviewStatus: SpecialReviewStatus = VALID_SPECIAL_STATUSES.has(
    row.specialReviewStatus as SpecialReviewStatus,
  )
    ? (row.specialReviewStatus as SpecialReviewStatus)
    : category === 'special_review'
      ? 'pending_bot'
      : 'not_applicable'

  const exchangeReturnStatus: ExchangeReturnStatus = VALID_EXCHANGE_STATUSES.has(
    row.exchangeReturnStatus as ExchangeReturnStatus,
  )
    ? (row.exchangeReturnStatus as ExchangeReturnStatus)
    : category === 'exchange_return'
      ? 'pending'
      : 'not_applicable'

  const warehouseInspectionStatus: WarehouseInspectionStatus = VALID_WAREHOUSE_INSPECTION_STATUSES.has(
    row.warehouseInspectionStatus as WarehouseInspectionStatus,
  )
    ? (row.warehouseInspectionStatus as WarehouseInspectionStatus)
    : category === 'exchange_return'
      ? 'pending'
      : 'not_applicable'

  const siteProcessStatus: SiteProcessStatus = VALID_SITE_PROCESS_STATUSES.has(
    row.siteProcessStatus as SiteProcessStatus,
  )
    ? (row.siteProcessStatus as SiteProcessStatus)
    : category === 'exchange_return'
      ? 'pending'
      : 'not_applicable'

  const sabangnetClaimStatus: SabangnetClaimStatus = VALID_SABANGNET_CLAIM_STATUSES.has(
    row.sabangnetClaimStatus as SabangnetClaimStatus,
  )
    ? (row.sabangnetClaimStatus as SabangnetClaimStatus)
    : category === 'exchange_return'
      ? 'pending'
      : 'not_applicable'

  const restockStatus: RestockStatus = VALID_RESTOCK_STATUSES.has(row.restockStatus as RestockStatus)
    ? (row.restockStatus as RestockStatus)
    : 'not_applicable'

  const subReason =
    row.officeSubReason
    ?? (category === 'unshipped_soldout'
      ? 'pre_registered_unshipped'
      : category === 'special_review'
        ? 'partial_bundle_conflict'
        : category === 'exchange_return'
          ? 'exchange_claim'
          : 'pre_registered_cancel')

  const classificationReason =
    row.classificationReason?.trim()
    || row.externalReason?.trim()
    || (category === 'unshipped_soldout'
      ? '품절·미발송 회수 기록'
      : category === 'exchange_return'
        ? '교환·반품 회수 송장 확인'
        : category === 'special_review'
          ? '특이건 — 총괄봇 확인 필요'
          : '취소 차단 등록 송장')

  const recallStatus = (
    row.recallStatus === 'recalled_and_discarded' || row.recallStatus === 'undone'
      ? row.recallStatus
      : 'pending'
  ) as 'pending' | 'recalled_and_discarded' | 'undone'

  const isProblem = isRowProblemAlert({
    recallStatus,
    category,
    specialReviewStatus,
    warehouseInspectionStatus,
    siteProcessStatus,
  })

  return {
    id: row.id,
    trackingNumber: row.trackingNumber,
    normalizedTrackingNumber: row.normalizedTrackingNumber,
    recallStatus,
    category,
    categoryLabel: OFFICE_RECALL_CATEGORY_LABELS[category],
    subReason,
    classificationReason,
    classificationSource: row.classificationSource || 'auto',
    isSpecial: category === 'special_review',
    isProblemAlert: isProblem,
    sourceType: row.sourceType || 'saas_order',
    marketplaceId,
    marketplaceName,
    marketplaceOrderId,
    sabangnetOrderId: row.sabangnetOrderId ?? null,
    orderId: row.externalOrderId ?? (primaryBlocked && UUID_RE.test(primaryBlocked.orderId) ? primaryBlocked.orderId : null),
    items,
    remainingNormalItems: snapRemainingNormalItems,
    warehouseLocation,
    matchedInboundDate: row.matchedInboundDate ?? null,
    reprintStatus: reprintStatusByTracking?.get(row.normalizedTrackingNumber) ?? null,
    cancelApprovalReady: Boolean(row.cancelApprovalReady),
    ...followup,
    exchangeReturnStatus,
    exchangeReturnUpdatedAt: row.exchangeReturnUpdatedAt ? row.exchangeReturnUpdatedAt.toISOString() : null,
    linkedClaimId: row.linkedClaimId ?? null,
    linkedInquiryId: row.linkedInquiryId ?? null,
    claimType:
      row.exchangeReturnClaimType === 'return' || row.exchangeReturnClaimType === 'exchange'
        ? row.exchangeReturnClaimType
        : null,
    customerClaimReason: row.customerClaimReason ?? null,
    customerClaimsSellerFault: Boolean(row.customerClaimsSellerFault),
    customerMedia,
    warehouseInspectionStatus,
    warehouseInspectedAt: row.warehouseInspectedAt ? row.warehouseInspectedAt.toISOString() : null,
    warehouseInspectedByLabel: row.warehouseInspectedByLabel ?? null,
    warehouseIssueTags: Array.isArray(row.warehouseIssueTags) ? row.warehouseIssueTags : [],
    warehouseMemo: row.warehouseMemo ?? null,
    warehouseMediaUrls: Array.isArray(row.warehouseMediaUrls) ? row.warehouseMediaUrls : [],
    restockEligible: row.restockEligible ?? null,
    siteProcessStatus,
    siteProcessedAt: row.siteProcessedAt ? row.siteProcessedAt.toISOString() : null,
    siteProcessNote: row.siteProcessNote ?? null,
    sabangnetClaimStatus,
    sabangnetClaimProcessedAt: row.sabangnetClaimProcessedAt
      ? row.sabangnetClaimProcessedAt.toISOString()
      : null,
    restockStatus,
    specialReviewStatus,
    specialReviewNote: row.specialReviewNote ?? null,
    specialReviewUpdatedAt: row.specialReviewUpdatedAt ? row.specialReviewUpdatedAt.toISOString() : null,
    logisticsBlockedAt: row.logisticsBlockedAt ? row.logisticsBlockedAt.toISOString() : null,
    logisticsBlockedCount: row.logisticsBlockedCount ?? 0,
    recalledAt: row.recalledAt ? row.recalledAt.toISOString() : null,
    recalledByLabel: row.recalledByLabel ?? null,
    registeredAt: row.registeredAt ? row.registeredAt.toISOString() : null,
    registeredBy: row.registeredBy ?? null,
    webhookNotifiedAt: row.webhookNotifiedAt ? row.webhookNotifiedAt.toISOString() : null,
    webhookLastEvent: row.webhookLastEvent ?? null,
    updatedAt: row.updatedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  }
}

interface MatchedExchangeReturnContext {
  claimId: string | null
  inquiryId: string | null
  claimType: ExchangeReturnClaimType | null
  customerReason: string | null
  customerClaimsSellerFault: boolean
  customerMedia: OfficeRecallCustomerMedia[]
  hasChangeInquiryConflict: boolean
  changeInquirySummary: string | null
  extraOrderIds: string[]
}

async function findClaimsAndInquiriesContext(params: {
  workspaceUserId: string
  normalizedTrackingNumber: string
  matchedRows: RawShipmentOrderRow[]
  candidateClaims: ClaimRecordForBlockCheck[]
}): Promise<MatchedExchangeReturnContext> {
  const { workspaceUserId, normalizedTrackingNumber, matchedRows } = params
  const orderIds = Array.from(new Set(matchedRows.map((r) => r.orderId)))
  const mktOrderIds = Array.from(new Set(matchedRows.map((r) => r.marketplaceOrderId).filter(Boolean)))

  // 1. Also search claims directly by return/collect tracking number in raw_data
  //    (so scanning a return waybill / 반송장 immediately matches the claim even if shipments only has outbound waybill!)
  let directTrackingClaims: Array<ClaimRecordForBlockCheck & { marketplaceClaimId?: string }> = []
  try {
    const rawClaimRows = await db
      .select({
        id: claims.id,
        orderId: claims.orderId,
        marketplaceId: claims.marketplaceId,
        marketplaceClaimId: claims.marketplaceClaimId,
        claimType: claims.claimType,
        claimStatus: claims.claimStatus,
        reason: claims.reason,
        rawData: claims.rawData,
      })
      .from(claims)
      .where(
        and(
          eq(claims.userId, workspaceUserId),
          sql`upper(regexp_replace(
            COALESCE(
              ${claims.rawData}->>'returnTrackingNumber',
              ${claims.rawData}->>'returnInvoiceNo',
              ${claims.rawData}->>'collectTrackingNumber',
              ${claims.rawData}->>'collectInvoiceNo',
              ${claims.rawData}->>'returnWaybillNo',
              ${claims.rawData}->>'trackingNumber',
              ${claims.rawData}->>'invoiceNo',
              ''
            ),
            '[^0-9A-Za-z]', '', 'g'
          )) = ${normalizedTrackingNumber}`,
        ),
      )
      .limit(10)

    directTrackingClaims = rawClaimRows.map((c) => ({
      ...c,
      rawData: (c.rawData as Record<string, unknown> | null) ?? null,
    }))
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }

  const allClaimsMap = new Map<string, ClaimRecordForBlockCheck>()
  for (const c of [...directTrackingClaims, ...params.candidateClaims]) {
    allClaimsMap.set(c.id, c)
  }
  const allClaims = Array.from(allClaimsMap.values())

  const activeExchangeReturnClaims = allClaims.filter((c) => {
    const status = (c.claimStatus ?? '').trim().toLowerCase()
    if (INACTIVE_CLAIM_STATUSES.has(status)) return false
    const t = (c.claimType ?? '').trim().toLowerCase()
    return t === 'exchange' || t === 'return'
  })

  // 2. Search inquiries linked by orderId, marketplaceOrderId, or tracking number in raw_data
  let matchedInquiries: Array<{
    id: string
    orderId: string | null
    marketplaceId: string
    marketplaceOrderId: string | null
    inquiryType: string
    question: string
    answeredAt: Date | null
    rawData: Record<string, unknown> | null
  }> = []
  try {
    const inqConds = [
      sql`upper(regexp_replace(
        COALESCE(
          ${inquiries.rawData}->>'returnTrackingNumber',
          ${inquiries.rawData}->>'trackingNumber',
          ${inquiries.rawData}->>'invoiceNo',
          ''
        ),
        '[^0-9A-Za-z]', '', 'g'
      )) = ${normalizedTrackingNumber}`,
    ]
    if (orderIds.length > 0) {
      inqConds.push(inArray(inquiries.orderId, orderIds))
    }
    if (mktOrderIds.length > 0) {
      inqConds.push(inArray(inquiries.marketplaceOrderId, mktOrderIds))
    }

    const inqRows = await db
      .select({
        id: inquiries.id,
        orderId: inquiries.orderId,
        marketplaceId: inquiries.marketplaceId,
        marketplaceOrderId: inquiries.marketplaceOrderId,
        inquiryType: inquiries.inquiryType,
        question: inquiries.question,
        answeredAt: inquiries.answeredAt,
        rawData: inquiries.rawData,
      })
      .from(inquiries)
      .where(and(eq(inquiries.userId, workspaceUserId), or(...inqConds)!))
      .orderBy(desc(inquiries.requestedAt))
      .limit(10)

    matchedInquiries = inqRows.map((r) => ({
      ...r,
      rawData: (r.rawData as Record<string, unknown> | null) ?? null,
    }))
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }

  // Also check order_memos for change/hold conflicts
  let memoChangeConflict: string | null = null
  if (orderIds.length > 0) {
    try {
      const memos = await db
        .select({ content: orderMemos.content })
        .from(orderMemos)
        .where(inArray(orderMemos.orderId, orderIds))
        .orderBy(desc(orderMemos.createdAt))
        .limit(10)
      const hit = memos.find((m) => CHANGE_INQUIRY_RE.test(m.content))
      if (hit) {
        memoChangeConflict = hit.content.trim().slice(0, 120)
      }
    } catch (error) {
      if (!isOptionalTableMissingError(error)) throw error
    }
  }

  // Unanswered change inquiry check
  const unansweredChangeInq = matchedInquiries.find(
    (inq) => !inq.answeredAt && CHANGE_INQUIRY_RE.test(`${inq.inquiryType} ${inq.question}`),
  )
  const exchangeReturnInq = matchedInquiries.find((inq) =>
    EXCHANGE_RETURN_INQUIRY_RE.test(`${inq.inquiryType} ${inq.question}`),
  )

  const primaryClaim = activeExchangeReturnClaims[0] ?? null
  let claimType: ExchangeReturnClaimType | null = null
  if (primaryClaim) {
    claimType = primaryClaim.claimType === 'exchange' ? 'exchange' : 'return'
  } else if (exchangeReturnInq) {
    claimType = /교환|exchange/i.test(`${exchangeReturnInq.inquiryType} ${exchangeReturnInq.question}`)
      ? 'exchange'
      : 'return'
  }

  const customerReason =
    primaryClaim?.reason?.trim()
    || readRawString(primaryClaim?.rawData, ['reason', 'claimReason', 'detailReason'])
    || exchangeReturnInq?.question?.trim()?.slice(0, 200)
    || null

  const customerMedia: OfficeRecallCustomerMedia[] = []
  const seenMedia = new Set<string>()
  for (const m of [
    ...extractMediaUrlsFromRaw(primaryClaim?.rawData),
    ...matchedInquiries.flatMap((inq) => extractMediaUrlsFromRaw(inq.rawData)),
  ]) {
    if (!seenMedia.has(m.url)) {
      seenMedia.add(m.url)
      customerMedia.push(m)
    }
  }

  const extraOrderIds = Array.from(
    new Set(
      [
        ...directTrackingClaims.map((c) => c.orderId),
        ...matchedInquiries.map((inq) => inq.orderId),
      ].filter((id): id is string => Boolean(id && UUID_RE.test(id) && !orderIds.includes(id))),
    ),
  )

  return {
    claimId: primaryClaim?.id ?? null,
    inquiryId: exchangeReturnInq?.id ?? unansweredChangeInq?.id ?? matchedInquiries[0]?.id ?? null,
    claimType,
    customerReason,
    customerClaimsSellerFault: detectCustomerSellerFault(customerReason),
    customerMedia,
    hasChangeInquiryConflict: Boolean(unansweredChangeInq || memoChangeConflict),
    changeInquirySummary: unansweredChangeInq
      ? `미해결 변경/보류 문의: ${unansweredChangeInq.question.trim().slice(0, 100)}`
      : memoChangeConflict
        ? `주문 변경/보류 메모: ${memoChangeConflict}`
        : null,
    extraOrderIds,
  }
}

async function loadWarehouseInventoryMeta(
  workspaceUserId: string,
  skus: string[],
): Promise<Map<string, { availableStock: number; location: string | null }>> {
  const result = new Map<string, { availableStock: number; location: string | null }>()
  const uniqueSkus = Array.from(new Set(skus.map((s) => s.trim()).filter(Boolean)))
  if (uniqueSkus.length === 0) return result

  try {
    const enriched = await loadSkuWarehouseEnrichment(workspaceUserId, { skus: uniqueSkus })
    for (const [key, info] of enriched.bySku.entries()) {
      const formattedLocation =
        info.primaryZone && info.warehouseLocation && info.warehouseLocation !== info.primaryZone && !info.warehouseLocation.includes(info.primaryZone)
          ? `${info.primaryZone} · ${info.warehouseLocation}`
          : info.warehouseLocation ?? info.primaryZone ?? null
      result.set(key, {
        availableStock: info.availableStock ?? 0,
        location: formattedLocation,
      })
    }
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }
  return result
}

async function dispatchOfficeScanWebhook(params: {
  row: CancelledWaybillRecallRow
  category: OfficeRecallCategory
  subReason: string
  classificationReason: string
  items: OfficeRecallItemDetail[]
  cancelledOrders: Array<{ marketplaceId: string; marketplaceOrderId: string | null; orderId: string | null }>
  remainingNormalItems: OrcaWaybillRemainingNormalItem[]
  recalledAtIso: string
}): Promise<{ event: 'waybill.cancel_recalled' | 'waybill.office_scanned'; sent: boolean }> {
  const { row, category, subReason, classificationReason, items, cancelledOrders, remainingNormalItems, recalledAtIso } =
    params
  const event: 'waybill.cancel_recalled' | 'waybill.office_scanned' =
    category === 'cancel' ? 'waybill.cancel_recalled' : 'waybill.office_scanned'

  const primaryOrder = cancelledOrders[0]
  const marketplaceId =
    primaryOrder?.marketplaceId
    ?? row.externalMarketplaceId
    ?? 'external'
  const marketplaceOrderId =
    primaryOrder?.marketplaceOrderId
    ?? row.externalMarketplaceOrderId
    ?? null
  const orderId =
    primaryOrder?.orderId
    ?? (row.externalOrderId && UUID_RE.test(row.externalOrderId) ? row.externalOrderId : null)

  const holdReason = buildOfficeScanHoldReason({
    category,
    recallId: row.id,
    sabangnetOrderId: row.sabangnetOrderId ?? null,
    subReason,
    classificationReason,
  })

  const payload: OrcaOfficeWaybillWebhookPayload = {
    event,
    trackingNumber: row.normalizedTrackingNumber,
    marketplaceId,
    marketplaceOrderId,
    orderId,
    inquiryId: row.linkedInquiryId ?? null,
    externalInquiryId: row.sabangnetOrderId ?? null,
    holdReason,
    recallId: row.id,
    recallType:
      category === 'cancel'
        ? 'full_cancel'
        : category === 'unshipped_soldout'
          ? 'soldout_unshipped'
          : category === 'exchange_return'
            ? 'exchange_return'
            : 'special_review',
    category,
    subReason,
    classificationReason,
    isSpecial: category === 'special_review',
    sabangnetOrderId: row.sabangnetOrderId ?? null,
    matchedInboundDate: row.matchedInboundDate ?? null,
    items: items.map((it) => ({
      sku: it.sku,
      productName: it.productName,
      optionName: it.optionName,
      quantity: it.quantity,
    })),
    cancelledOrders,
    remainingNormalItems,
    recalledAt: recalledAtIso,
  }

  const res = await notifyOrcaOfficeWaybillScanned(payload)
  if (res.configured) {
    try {
      await db
        .update(cancelledWaybillRecalls)
        .set({
          webhookNotifiedAt: new Date(),
          webhookLastEvent: event,
        })
        .where(eq(cancelledWaybillRecalls.id, row.id))
    } catch {
      // Non-fatal metadata update
    }
  }
  return { event, sent: res.sent }
}

function resolveCategoryDbFields(params: {
  category: OfficeRecallCategory
  subReason: string
  existing?: CancelledWaybillRecallRow | null
}): {
  recallCategory: string
  discardedWaybillKind: string
  blockReasonCode: string
  cancelApprovalReady: boolean
  sabangnetCancelStatus: CancelFollowupStatus
  mallCancelStatus: CancelFollowupStatus
  cjCancelStatus: CancelFollowupStatus
  exchangeReturnStatus: ExchangeReturnStatus
  specialReviewStatus: SpecialReviewStatus
  warehouseInspectionStatus: WarehouseInspectionStatus
  siteProcessStatus: SiteProcessStatus
  sabangnetClaimStatus: SabangnetClaimStatus
} {
  const { category, subReason, existing } = params
  const keepOrDefaultCancel = (
    cur: string | null | undefined,
    fallback: CancelFollowupStatus,
  ): CancelFollowupStatus => {
    if (cur === 'completed' || cur === 'in_progress') return cur
    if (cur === 'not_applicable' && fallback === 'not_applicable') return 'not_applicable'
    return fallback
  }

  if (category === 'cancel') {
    return {
      recallCategory: 'cancel',
      discardedWaybillKind: 'cancelled_waybill',
      blockReasonCode: 'CANCELLED_ORDER_BLOCKED',
      cancelApprovalReady: true,
      sabangnetCancelStatus: keepOrDefaultCancel(existing?.sabangnetCancelStatus, 'pending'),
      mallCancelStatus: keepOrDefaultCancel(existing?.mallCancelStatus, 'pending'),
      cjCancelStatus: keepOrDefaultCancel(existing?.cjCancelStatus, 'pending'),
      exchangeReturnStatus: 'not_applicable',
      specialReviewStatus:
        existing?.officeCategory === 'special_review' ? 'resolved' : 'not_applicable',
      warehouseInspectionStatus: 'not_applicable',
      siteProcessStatus: 'not_applicable',
      sabangnetClaimStatus: 'not_applicable',
    }
  }

  if (category === 'unshipped_soldout') {
    return {
      recallCategory: 'soldout_unshipped',
      discardedWaybillKind: 'discarded_unshipped_waybill',
      blockReasonCode: 'DISCARDED_WAYBILL_BLOCKED',
      cancelApprovalReady: false,
      sabangnetCancelStatus: keepOrDefaultCancel(existing?.sabangnetCancelStatus, 'not_applicable'),
      mallCancelStatus: keepOrDefaultCancel(existing?.mallCancelStatus, 'not_applicable'),
      cjCancelStatus: keepOrDefaultCancel(existing?.cjCancelStatus, 'not_applicable'),
      exchangeReturnStatus: 'not_applicable',
      specialReviewStatus:
        existing?.officeCategory === 'special_review' ? 'resolved' : 'not_applicable',
      warehouseInspectionStatus: 'not_applicable',
      siteProcessStatus: 'not_applicable',
      sabangnetClaimStatus: 'not_applicable',
    }
  }

  if (category === 'exchange_return') {
    const keepInsp =
      existing?.warehouseInspectionStatus === 'normal_remorse'
      || existing?.warehouseInspectionStatus === 'issue_flagged'
        ? (existing.warehouseInspectionStatus as WarehouseInspectionStatus)
        : 'pending'
    const keepSite =
      existing?.siteProcessStatus && existing.siteProcessStatus !== 'not_applicable'
        ? (existing.siteProcessStatus as SiteProcessStatus)
        : 'pending'
    const keepSabang =
      existing?.sabangnetClaimStatus && existing.sabangnetClaimStatus !== 'not_applicable'
        ? (existing.sabangnetClaimStatus as SabangnetClaimStatus)
        : 'pending'
    const keepExch =
      existing?.exchangeReturnStatus && existing.exchangeReturnStatus !== 'not_applicable'
        ? (existing.exchangeReturnStatus as ExchangeReturnStatus)
        : 'pending'

    return {
      recallCategory: 'exchange_return',
      discardedWaybillKind: 'exchange_return_waybill',
      blockReasonCode: 'EXCHANGE_RETURN_BLOCKED',
      cancelApprovalReady: false,
      sabangnetCancelStatus: 'not_applicable',
      mallCancelStatus: 'not_applicable',
      cjCancelStatus: 'not_applicable',
      exchangeReturnStatus: keepExch,
      specialReviewStatus:
        existing?.officeCategory === 'special_review' ? 'resolved' : 'not_applicable',
      warehouseInspectionStatus: keepInsp,
      siteProcessStatus: keepSite,
      sabangnetClaimStatus: keepSabang,
    }
  }

  // special_review
  const isPartialBundle = subReason === 'partial_bundle_conflict'
  const keepSpecial =
    existing?.specialReviewStatus === 'bot_investigating'
    || existing?.specialReviewStatus === 'resolved'
      ? (existing.specialReviewStatus as SpecialReviewStatus)
      : 'pending_bot'

  return {
    recallCategory: isPartialBundle ? 'partial_cancel' : 'special_review',
    discardedWaybillKind: 'special_review_waybill',
    blockReasonCode: isPartialBundle ? 'PARTIAL_CANCEL_BLOCKED' : 'SPECIAL_REVIEW_BLOCKED',
    cancelApprovalReady: isPartialBundle,
    sabangnetCancelStatus: isPartialBundle
      ? keepOrDefaultCancel(existing?.sabangnetCancelStatus, 'pending')
      : keepOrDefaultCancel(existing?.sabangnetCancelStatus, 'not_applicable'),
    mallCancelStatus: isPartialBundle
      ? keepOrDefaultCancel(existing?.mallCancelStatus, 'pending')
      : keepOrDefaultCancel(existing?.mallCancelStatus, 'not_applicable'),
    cjCancelStatus: isPartialBundle
      ? keepOrDefaultCancel(existing?.cjCancelStatus, 'pending')
      : keepOrDefaultCancel(existing?.cjCancelStatus, 'not_applicable'),
    exchangeReturnStatus: 'not_applicable',
    specialReviewStatus: keepSpecial,
    warehouseInspectionStatus: 'not_applicable',
    siteProcessStatus: 'not_applicable',
    sabangnetClaimStatus: 'not_applicable',
  }
}

/**
 * Core 4-Category Office Recall Scan & Discard Engine.
 * Supports both `/shipping/office-recall` (4-category auto-classification + immediate discard)
 * and `/cs` warehouse return/exchange barcode scan (`sourceMode: 'warehouse_return_scan'`).
 */
export async function scanOfficeRecallWaybill(params: {
  workspaceUserId: string
  actorUserId: string
  actorEmail?: string | null
  rawTrackingNumber: string
  forcedCategory?: OfficeRecallCategory | 'auto' | null
  memo?: string | null
  sourceMode?: 'office_recall' | 'warehouse_return_scan'
  claimId?: string | null
}): Promise<{ httpStatus: number; payload: OfficeRecallScanResponse | { error: string } }> {
  const rawInput = params.rawTrackingNumber.trim()
  const normalizedInput = normalizeTrackingNumber(rawInput)
  if (!normalizedInput) {
    return {
      httpStatus: 400,
      payload: { error: '운송장번호를 스캔하거나 입력해주세요.' },
    }
  }

  const now = new Date()
  const actorLabel = await resolveActorLabel(params.actorUserId, params.actorEmail)
  const sourceMode = params.sourceMode ?? 'office_recall'
  const forcedCategory =
    params.forcedCategory && params.forcedCategory !== 'auto' && VALID_OFFICE_CATEGORIES.has(params.forcedCategory)
      ? params.forcedCategory
      : sourceMode === 'warehouse_return_scan'
        ? 'exchange_return'
        : null

  // 1. Query shipments/orders + existing recall + existing reprint queue
  let matchedRows = await findShipmentsForWaybill(params.workspaceUserId, rawInput)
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

  let existingReprintRows: Array<{ id: string; status: string; marketplaceId: string; marketplaceOrderId: string }> = []
  try {
    existingReprintRows = await db
      .select({
        id: unshippedReprintQueue.id,
        status: unshippedReprintQueue.status,
        marketplaceId: unshippedReprintQueue.marketplaceId,
        marketplaceOrderId: unshippedReprintQueue.marketplaceOrderId,
      })
      .from(unshippedReprintQueue)
      .where(
        and(
          eq(unshippedReprintQueue.userId, params.workspaceUserId),
          eq(unshippedReprintQueue.normalizedDiscardedTrackingNumber, resolvedNormalized),
        ),
      )
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }

  // Idempotent return if already recalled & discarded (and NOT switching into warehouse return scan for a non-exchange row)
  if (
    existingRecall
    && existingRecall.recallStatus === 'recalled_and_discarded'
    && (!forcedCategory || resolveEffectiveOfficeCategory(existingRecall) === forcedCategory)
  ) {
    const serialized = serializeOfficeRecallRow(existingRecall)
    return {
      httpStatus: 200,
      payload: {
        ok: true,
        alreadyRecalled: true,
        id: serialized.id,
        trackingNumber: serialized.trackingNumber,
        normalizedTrackingNumber: serialized.normalizedTrackingNumber,
        category: serialized.category,
        categoryLabel: serialized.categoryLabel,
        subReason: serialized.subReason,
        classificationReason: serialized.classificationReason,
        isSpecial: serialized.isSpecial,
        ttsText:
          sourceMode === 'warehouse_return_scan'
            ? OFFICE_RECALL_TTS_BY_CATEGORY.exchange_return
            : '이미 폐기된 송장입니다',
        webhookSent: false,
        webhookEvent: null,
        reprintQueueIds: existingReprintRows.map((r) => r.id),
        matchedInboundEta: serialized.matchedInboundDate
          ? { expectedDate: serialized.matchedInboundDate, title: '매칭 입고일정', sourceLabel: '입고일정' }
          : null,
        item: serialized,
      },
    }
  }

  // 2. Load order items, claims, inquiries, and check return-waybill direct claim match
  let { itemsByOrderId, candidateClaims } = await loadOrderItemsAndClaimsForRows(
    params.workspaceUserId,
    matchedRows,
  )

  let explicitClaimFallback: {
    id: string
    orderId: string | null
    marketplaceId: string
    marketplaceOrderId: string | null
    productName: string | null
    optionName: string | null
    sku: string | null
    quantity: number
    claimType: ExchangeReturnClaimType
    reason: string | null
    rawData: Record<string, unknown> | null
  } | null = null

  if (params.claimId && UUID_RE.test(params.claimId.trim())) {
    try {
      const [explicitClaim] = await db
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
            eq(claims.userId, params.workspaceUserId),
            eq(claims.id, params.claimId.trim()),
          ),
        )
        .limit(1)

      if (explicitClaim) {
        const raw = (explicitClaim.rawData as Record<string, unknown> | null) ?? null
        candidateClaims = [
          {
            id: explicitClaim.id,
            orderId: explicitClaim.orderId,
            marketplaceId: explicitClaim.marketplaceId,
            claimType: explicitClaim.claimType,
            claimStatus: explicitClaim.claimStatus,
            reason: explicitClaim.reason,
            rawData: raw,
          },
          ...candidateClaims.filter((c) => c.id !== explicitClaim.id),
        ]
        explicitClaimFallback = {
          id: explicitClaim.id,
          orderId: explicitClaim.orderId,
          marketplaceId: explicitClaim.marketplaceId,
          marketplaceOrderId: readRawString(raw, ['marketplaceOrderId', 'orderNo']),
          productName: readRawString(raw, ['productName', 'productTitle', 'itemTitle', 'goods_name']),
          optionName: readRawString(raw, ['optionName', 'optionText', 'option_text']),
          sku: readRawString(raw, ['sku', 'internalSku']),
          quantity: Math.max(1, Number(raw?.quantity ?? 1) || 1),
          claimType: explicitClaim.claimType === 'exchange' ? 'exchange' : 'return',
          reason: explicitClaim.reason ?? readRawString(raw, ['originalReason', 'originalText', 'reason']),
          rawData: raw,
        }
      }
    } catch (error) {
      if (!isOptionalTableMissingError(error)) throw error
    }
  }

  const csContext = await findClaimsAndInquiriesContext({
    workspaceUserId: params.workspaceUserId,
    normalizedTrackingNumber: resolvedNormalized,
    matchedRows,
    candidateClaims,
  })
  if (explicitClaimFallback?.orderId && UUID_RE.test(explicitClaimFallback.orderId)) {
    const knownOrderIds = new Set(matchedRows.map((r) => r.orderId))
    if (!knownOrderIds.has(explicitClaimFallback.orderId) && !csContext.extraOrderIds.includes(explicitClaimFallback.orderId)) {
      csContext.extraOrderIds.push(explicitClaimFallback.orderId)
    }
  }

  // If a return waybill matched a claim/inquiry with an orderId that wasn't in shipments, load that order!
  if (csContext.extraOrderIds.length > 0) {
    const extraOrders = await db
      .select({
        id: orders.id,
        status: orders.status,
        isHeld: orders.isHeld,
        holdReason: orders.holdReason,
        logisticsMessage: orders.logisticsMessage,
        marketplaceStatus: orders.marketplaceStatus,
        marketplaceCollectionStatus: orders.marketplaceCollectionStatus,
        marketplaceId: orders.marketplaceId,
        marketplaceOrderId: orders.marketplaceOrderId,
        recipientName: orders.recipientName,
        rawData: orders.rawData,
        updatedAt: orders.updatedAt,
      })
      .from(orders)
      .where(
        and(
          eq(orders.userId, params.workspaceUserId),
          inArray(orders.id, csContext.extraOrderIds),
        ),
      )

    if (extraOrders.length > 0) {
      const syntheticRows: RawShipmentOrderRow[] = extraOrders.map((ord) => ({
        shipmentId: `return:${resolvedNormalized}:${ord.id}`,
        orderId: ord.id,
        trackingNumber: resolvedDisplay,
        normalizedTrackingNumber: resolvedNormalized,
        carrierId: 'CJGLS',
        carrierName: 'CJ대한통운',
        shippedAt: null,
        uploadStatus: 'pending',
        shipmentUpdatedAt: ord.updatedAt,
        orderStatus: ord.status,
        isHeld: ord.isHeld,
        holdReason: ord.holdReason,
        logisticsMessage: ord.logisticsMessage,
        marketplaceStatus: ord.marketplaceStatus,
        marketplaceCollectionStatus: ord.marketplaceCollectionStatus,
        marketplaceId: ord.marketplaceId,
        marketplaceOrderId: ord.marketplaceOrderId,
        recipientName: ord.recipientName,
        rawData: (ord.rawData as Record<string, unknown> | null) ?? null,
        orderUpdatedAt: ord.updatedAt,
      }))
      matchedRows = [...matchedRows, ...syntheticRows]
      const reloaded = await loadOrderItemsAndClaimsForRows(params.workspaceUserId, matchedRows)
      itemsByOrderId = reloaded.itemsByOrderId
      candidateClaims = reloaded.candidateClaims
    }
  }

  const evaluation =
    matchedRows.length > 0
      ? evaluateWaybillGroup(matchedRows, itemsByOrderId, candidateClaims)
      : null

  // 3. Soldout, warehouse inventory & inbound schedule check
  const soldoutCheck =
    matchedRows.length > 0
      ? await detectSoldoutForOrders({
          workspaceUserId: params.workspaceUserId,
          orderRows: matchedRows.map((r) => ({
            orderId: r.orderId,
            logisticsMessage: r.logisticsMessage,
            holdReason: r.holdReason,
          })),
        })
      : {
          isSoldout: false,
          reasons: [] as string[],
          expandedItemsByOrderId: new Map(),
          matchedInboundEta: null,
        }

  const allOrderItemsFlat = Array.from(itemsByOrderId.values()).flat()
  const allSkus = Array.from(
    new Set(
      [
        ...allOrderItemsFlat.map((i) => i.sku),
        existingRecall?.externalSku ?? null,
      ].filter((s): s is string => Boolean(s && s.trim())),
    ),
  )
  const invMetaBySku = await loadWarehouseInventoryMeta(params.workspaceUserId, allSkus)

  // Check partial soldout on multi-order / multi-SKU bundle
  let hasSoldoutSkuInBundle = false
  let hasInStockSkuInBundle = false
  if (matchedRows.length > 1 || allOrderItemsFlat.length > 1) {
    for (const item of allOrderItemsFlat) {
      if (!item.sku) continue
      const inv = invMetaBySku.get(normalizeSkuKey(item.sku))
      if (!inv) continue
      if (inv.availableStock <= 0) hasSoldoutSkuInBundle = true
      else hasInStockSkuInBundle = true
    }
  }
  const isPartialSoldoutBundle = hasSoldoutSkuInBundle && hasInStockSkuInBundle

  // Check shipped/uploaded conflict
  const hasRealShipmentRow = matchedRows.some((r) => !r.shipmentId.startsWith('return:'))
  const hasShippedConflict =
    hasRealShipmentRow
    && matchedRows.some(
      (r) =>
        SHIPPED_ORDER_STATUSES.has(r.orderStatus) || UPLOADED_SHIPMENT_STATUSES.has(r.uploadStatus),
    )

  const hasExchangeReturnSignal = Boolean(csContext.claimId || csContext.claimType)
  const isPreRegisteredCancel = Boolean(
    existingRecall
      && existingRecall.recallStatus === 'pending'
      && resolveEffectiveOfficeCategory(existingRecall) === 'cancel',
  )
  const isPreRegisteredUnshipped = Boolean(
    existingRecall
      && existingRecall.recallStatus === 'pending'
      && resolveEffectiveOfficeCategory(existingRecall) === 'unshipped_soldout',
  )

  const hasAnyKnownRecord =
    matchedRows.length > 0
    || Boolean(existingRecall && existingRecall.recallStatus !== 'undone')
    || existingReprintRows.length > 0
    || hasExchangeReturnSignal

  // 4. Auto-Classification Decision Tree (Priority: special_review > cancel > exchange_return > unshipped_soldout)
  let category: OfficeRecallCategory
  let subReason: string
  let classificationReason: string
  const classificationSource = forcedCategory
    ? sourceMode === 'warehouse_return_scan'
      ? 'warehouse_scan'
      : 'manual_scan'
    : 'auto'

  if (forcedCategory) {
    category = forcedCategory
    if (forcedCategory === 'cancel') {
      subReason = isPreRegisteredCancel ? 'pre_registered_cancel' : 'manual_cancel'
      classificationReason = params.memo?.trim() || '수동 지정 — 취소 송장 회수·폐기'
    } else if (forcedCategory === 'unshipped_soldout') {
      subReason = soldoutCheck.isSoldout ? 'soldout_zero_stock' : 'manual_unshipped_soldout'
      classificationReason =
        params.memo?.trim()
        || (soldoutCheck.reasons.length > 0
          ? soldoutCheck.reasons.join(' / ')
          : '수동 지정 — 품절·미발송 회수 기록')
    } else if (forcedCategory === 'exchange_return') {
      subReason = csContext.claimId
        ? csContext.claimType === 'exchange'
          ? 'exchange_claim'
          : 'return_claim'
        : sourceMode === 'warehouse_return_scan'
          ? 'warehouse_return_scan'
          : 'manual_exchange_return'
      classificationReason =
        params.memo?.trim()
        || (csContext.customerReason
          ? `교환·반품 회수 확인 (${csContext.customerReason.slice(0, 80)})`
          : '교환·반품 회수 송장 — 물류 실물 검수 대기')
    } else {
      subReason = !hasAnyKnownRecord ? 'unmatched_waybill' : 'manual_special'
      classificationReason = params.memo?.trim() || '수동 지정 — 특이건 점검 요청'
    }
  } else if (evaluation?.isPartialCancelCombined || isPartialSoldoutBundle) {
    // ①a: Partial cancel or partial soldout combined bundle
    category = 'special_review'
    subReason = 'partial_bundle_conflict'
    classificationReason = evaluation?.isPartialCancelCombined
      ? `합포장 부분취소 충돌 — 취소 외 잔여 정상 ${evaluation.remainingNormalOrders.length}건 새 송장 재출력 필요`
      : '합포장 부분품절 충돌 — 재고 부족 품목과 정상 출고 가능 품목이 혼재되어 분리 재출력 필요'
  } else if (!hasAnyKnownRecord) {
    // ①b: Unmatched / unregistered waybill -> NEVER 404! Save as special_review immediately
    category = 'special_review'
    subReason = 'unmatched_waybill'
    classificationReason = '주문/사방넷 미매칭 선출력 송장 — 총괄봇 사방넷 실시간 역추적 필요'
  } else if (hasShippedConflict && !hasExchangeReturnSignal) {
    // ①c: Already shipped/uploaded in SaaS yet paper waybill arrived at office (without return/exchange claim)
    category = 'special_review'
    subReason = 'shipped_status_conflict'
    classificationReason =
      '전산 출고완료(기집화) 충돌 — 이미 출고완료 처리된 송장이 사무실로 회수됨 (기출고 원장 보존·총괄봇 확인 필요)'
  } else if (csContext.hasChangeInquiryConflict && !evaluation?.blocked && !isPreRegisteredCancel) {
    // ①c: Unresolved option/address change inquiry or hold memo conflict
    category = 'special_review'
    subReason = 'inquiry_change_conflict'
    classificationReason = csContext.changeInquirySummary || '미해결 옵션/주소 변경 문의 또는 보류 메모 충돌'
  } else if (isPreRegisteredCancel || (evaluation?.blocked && !isPreRegisteredUnshipped)) {
    // ②: Cancel
    category = 'cancel'
    const hasCancelClaim = candidateClaims.some(isActiveCancelClaim)
    subReason = isPreRegisteredCancel
      ? 'pre_registered_cancel'
      : hasCancelClaim
        ? 'cancel_claim'
        : 'order_cancelled'
    classificationReason = isPreRegisteredCancel
      ? existingRecall?.externalReason?.trim() || '취소 차단 등록 송장 회수·폐기 완료'
      : evaluation?.blockedOrders[0]?.blockReason
        ? `취소 확인 (${evaluation.blockedOrders[0].blockReason})`
        : '취소 주문 송장 회수·폐기 완료'
  } else if (hasExchangeReturnSignal) {
    // ③: Exchange / Return
    category = 'exchange_return'
    subReason = csContext.claimId
      ? csContext.claimType === 'exchange'
        ? 'exchange_claim'
        : 'return_claim'
      : 'exchange_return_inquiry'
    classificationReason = csContext.customerReason
      ? `${csContext.claimType === 'exchange' ? '교환' : '반품'} 접수 연결 — ${csContext.customerReason.slice(0, 80)}`
      : `${csContext.claimType === 'exchange' ? '교환' : '반품'} 클레임·문의 연결 송장 — 물류 검수 대기`
  } else {
    // ④: Unshipped / Soldout (including normal unshipped single waybill physically brought up from warehouse!)
    category = 'unshipped_soldout'
    if (isPreRegisteredUnshipped) {
      subReason = 'pre_registered_unshipped'
      classificationReason = existingRecall?.externalReason?.trim() || '사방넷 미발송장 등록건 회수·폐기'
    } else if (soldoutCheck.isSoldout) {
      subReason = 'soldout_zero_stock'
      classificationReason = soldoutCheck.reasons.join(' / ')
    } else {
      subReason = 'field_unshipped_shortage'
      classificationReason = params.memo?.trim() || '현장 미출고·실재고 확인 회수'
    }
  }

  // 5. Build rich item & order snapshots (PII-free in webhook & hub items!)
  const itemDetails: OfficeRecallItemDetail[] = []
  if (matchedRows.length > 0) {
    for (const row of matchedRows) {
      const ordItems = itemsByOrderId.get(row.orderId) ?? []
      for (const it of ordItems) {
        const inv = it.sku ? invMetaBySku.get(normalizeSkuKey(it.sku)) : undefined
        itemDetails.push({
          sku: it.sku ?? null,
          productName: it.productName,
          optionName: it.optionText ?? null,
          quantity: it.quantity,
          availableStock: inv?.availableStock ?? null,
          warehouseLocation: inv?.location ?? null,
        })
      }
    }
  } else if (existingRecall && (existingRecall.externalProductName || existingRecall.externalSku)) {
    const inv = existingRecall.externalSku
      ? invMetaBySku.get(normalizeSkuKey(existingRecall.externalSku))
      : undefined
    itemDetails.push({
      sku: existingRecall.externalSku ?? null,
      productName: existingRecall.externalProductName ?? existingRecall.externalSku ?? '-',
      optionName: existingRecall.externalOptionName ?? null,
      quantity: existingRecall.externalQuantity && existingRecall.externalQuantity > 0
        ? existingRecall.externalQuantity
        : 1,
      availableStock: inv?.availableStock ?? null,
      warehouseLocation: inv?.location ?? null,
    })
  } else if (explicitClaimFallback && (explicitClaimFallback.productName || explicitClaimFallback.sku)) {
    const inv = explicitClaimFallback.sku
      ? invMetaBySku.get(normalizeSkuKey(explicitClaimFallback.sku))
      : undefined
    itemDetails.push({
      sku: explicitClaimFallback.sku,
      productName: explicitClaimFallback.productName ?? explicitClaimFallback.sku ?? '-',
      optionName: explicitClaimFallback.optionName,
      quantity: explicitClaimFallback.quantity,
      availableStock: inv?.availableStock ?? null,
      warehouseLocation: inv?.location ?? null,
    })
  }

  const remainingNormalItems: OrcaWaybillRemainingNormalItem[] = []
  if (evaluation?.isPartialCancelCombined) {
    for (const ord of evaluation.remainingNormalOrders) {
      for (const it of ord.items) {
        remainingNormalItems.push({
          sku: it.sku ?? null,
          productName: it.productName,
          optionName: it.optionText ?? null,
          quantity: it.quantity,
          marketplaceId: ord.marketplaceId,
          marketplaceOrderId: ord.marketplaceOrderId !== '-' ? ord.marketplaceOrderId : null,
        })
      }
    }
  } else if (isPartialSoldoutBundle) {
    for (const row of matchedRows) {
      for (const it of itemsByOrderId.get(row.orderId) ?? []) {
        const inv = it.sku ? invMetaBySku.get(normalizeSkuKey(it.sku)) : undefined
        if (inv && inv.availableStock > 0) {
          remainingNormalItems.push({
            sku: it.sku ?? null,
            productName: it.productName,
            optionName: it.optionText ?? null,
            quantity: it.quantity,
            marketplaceId: row.marketplaceId,
            marketplaceOrderId: row.marketplaceOrderId,
          })
        }
      }
    }
  }

  const primaryMatchedRow = matchedRows[0]
  const sabangnetOrderId =
    existingRecall?.sabangnetOrderId
    ?? matchedRows.map((r) => extractSabangnetOrderIdFromRaw(r.rawData)).find(Boolean)
    ?? null

  const warehouseLocation = itemDetails.find((i) => i.warehouseLocation)?.warehouseLocation ?? null
  const matchedInboundDate =
    soldoutCheck.matchedInboundEta?.expectedDate ?? existingRecall?.matchedInboundDate ?? null

  // 6. Detach active unshipped shipments ONLY when category === 'unshipped_soldout' (and order is NOT shipped!)
  //    Store full DetachedShipmentBackup in snapshot so [실수 스캔 취소] (undo) can 100% restore them!
  const detachedShipments: DetachedShipmentBackup[] = []
  if (category === 'unshipped_soldout' && hasRealShipmentRow) {
    const unshippedRows = matchedRows.filter(
      (r) =>
        !r.shipmentId.startsWith('return:')
        && !SHIPPED_ORDER_STATUSES.has(r.orderStatus)
        && !UPLOADED_SHIPMENT_STATUSES.has(r.uploadStatus),
    )
    const unshippedOrderIds = Array.from(new Set(unshippedRows.map((r) => r.orderId)))
    for (const r of unshippedRows) {
      detachedShipments.push({
        orderId: r.orderId,
        trackingNumber: r.trackingNumber,
        normalizedTrackingNumber: r.normalizedTrackingNumber,
        carrierId: r.carrierId,
        carrierName: r.carrierName,
        uploadStatus: r.uploadStatus,
        shippedAt: r.shippedAt ? r.shippedAt.toISOString() : null,
        originalOrderStatus: r.orderStatus,
      })
    }
    if (unshippedOrderIds.length > 0) {
      await db
        .delete(shipments)
        .where(
          and(
            eq(shipments.userId, params.workspaceUserId),
            eq(shipments.normalizedTrackingNumber, resolvedNormalized),
            inArray(shipments.orderId, unshippedOrderIds),
            ne(shipments.uploadStatus, 'uploaded'),
            ne(shipments.uploadStatus, 'confirmed'),
          ),
        )
      await db
        .update(orders)
        .set({ status: 'confirmed', updatedAt: now })
        .where(
          and(
            eq(orders.userId, params.workspaceUserId),
            inArray(orders.id, unshippedOrderIds),
            inArray(orders.status, ['preparing', 'ready']),
          ),
        )
    }
  }

  // 7. Upsert into cancelled_waybill_recalls (preserving existing metadata!)
  const dbFields = resolveCategoryDbFields({ category, subReason, existing: existingRecall })
  const effectiveSourceType =
    !hasAnyKnownRecord && category === 'special_review'
      ? 'unmatched_unknown'
      : sourceMode === 'warehouse_return_scan'
        ? 'warehouse_return_scan'
        : existingRecall?.sourceType && existingRecall.recallStatus !== 'undone'
          ? existingRecall.sourceType
          : matchedRows.length > 0
            ? 'saas_order'
            : 'office_scan'

  const existingSnap = (existingRecall?.snapshot ?? {}) as Record<string, unknown>
  const wasPreRegisteredPending = Boolean(
    existingRecall && existingRecall.recallStatus === 'pending',
  )

  const blockedOrdersForSnap: WaybillOrderSummary[] =
    evaluation && evaluation.blockedOrders.length > 0
      ? evaluation.blockedOrders
      : evaluation && evaluation.allOrders.length > 0
        ? evaluation.allOrders
        : Array.isArray(existingSnap.blockedOrders)
          ? (existingSnap.blockedOrders as WaybillOrderSummary[])
          : []

  const nextSnapshot: Record<string, unknown> = {
    ...existingSnap,
    carrierName: primaryMatchedRow?.carrierName ?? (existingSnap.carrierName as string | undefined) ?? '',
    recallType:
      category === 'cancel'
        ? 'full_cancel'
        : category === 'unshipped_soldout'
          ? 'soldout_unshipped'
          : category === 'exchange_return'
            ? 'exchange_return'
            : subReason === 'partial_bundle_conflict'
              ? 'partial_cancel_combined'
              : 'special_review',
    recallTypeLabel: OFFICE_RECALL_CATEGORY_LABELS[category],
    isPartialCancelCombined: subReason === 'partial_bundle_conflict',
    items: itemDetails,
    remainingNormalItems,
    blockedOrders: blockedOrdersForSnap,
    remainingNormalOrders: evaluation?.remainingNormalOrders ?? [],
    customerMedia: csContext.customerMedia,
    warehouseLocation,
    wasPreRegisteredPending,
    detachedShipments:
      detachedShipments.length > 0
        ? detachedShipments
        : Array.isArray(existingSnap.detachedShipments)
          ? existingSnap.detachedShipments
          : [],
  }

  const extMarketplaceId =
    existingRecall?.externalMarketplaceId
    ?? primaryMatchedRow?.marketplaceId
    ?? explicitClaimFallback?.marketplaceId
    ?? null
  const extMarketplaceOrderId =
    existingRecall?.externalMarketplaceOrderId
    ?? primaryMatchedRow?.marketplaceOrderId
    ?? explicitClaimFallback?.marketplaceOrderId
    ?? null
  const extOrderId =
    existingRecall?.externalOrderId
    ?? (primaryMatchedRow?.orderId && UUID_RE.test(primaryMatchedRow.orderId)
      ? primaryMatchedRow.orderId
      : explicitClaimFallback?.orderId && UUID_RE.test(explicitClaimFallback.orderId)
        ? explicitClaimFallback.orderId
        : null)
  const extSku = existingRecall?.externalSku ?? itemDetails[0]?.sku ?? null
  const extProductName = existingRecall?.externalProductName ?? itemDetails[0]?.productName ?? null
  const extOptionName = existingRecall?.externalOptionName ?? itemDetails[0]?.optionName ?? null
  const extQuantity = (() => {
    const q = existingRecall?.externalQuantity ?? itemDetails[0]?.quantity ?? null
    return q && q > 0 ? q : null
  })()

  const claimTypeToStore: ExchangeReturnClaimType | null =
    category === 'exchange_return'
      ? csContext.claimType ?? (existingRecall?.exchangeReturnClaimType as ExchangeReturnClaimType | null) ?? 'return'
      : (existingRecall?.exchangeReturnClaimType as ExchangeReturnClaimType | null) ?? null

  const [savedRow] = await db
    .insert(cancelledWaybillRecalls)
    .values({
      userId: params.workspaceUserId,
      normalizedTrackingNumber: resolvedNormalized,
      trackingNumber: resolvedDisplay,
      recallStatus: 'recalled_and_discarded',
      recallCategory: dbFields.recallCategory,
      officeCategory: category,
      officeSubReason: subReason,
      classificationReason,
      classificationSource,
      sabangnetOrderId,
      matchedInboundDate,
      cancelApprovalReady: dbFields.cancelApprovalReady,
      discardedWaybillKind: dbFields.discardedWaybillKind,
      blockReasonCode: dbFields.blockReasonCode,
      sourceType: effectiveSourceType,
      externalMarketplaceId: extMarketplaceId,
      externalMarketplaceOrderId: extMarketplaceOrderId,
      externalOrderId: extOrderId,
      externalSku: extSku,
      externalProductName: extProductName,
      externalOptionName: extOptionName,
      externalQuantity: extQuantity,
      externalReason: params.memo?.trim() || existingRecall?.externalReason || classificationReason,
      sabangnetCancelStatus: dbFields.sabangnetCancelStatus,
      mallCancelStatus: dbFields.mallCancelStatus,
      cjCancelStatus: dbFields.cjCancelStatus,
      exchangeReturnStatus: dbFields.exchangeReturnStatus,
      exchangeReturnUpdatedAt: category === 'exchange_return' ? now : null,
      specialReviewStatus: dbFields.specialReviewStatus,
      specialReviewUpdatedAt: category === 'special_review' ? now : null,
      linkedClaimId: csContext.claimId ?? existingRecall?.linkedClaimId ?? null,
      linkedInquiryId: csContext.inquiryId ?? existingRecall?.linkedInquiryId ?? null,
      exchangeReturnClaimType: claimTypeToStore,
      customerClaimReason: csContext.customerReason ?? existingRecall?.customerClaimReason ?? null,
      customerClaimsSellerFault:
        csContext.customerClaimsSellerFault || Boolean(existingRecall?.customerClaimsSellerFault),
      warehouseInspectionStatus: dbFields.warehouseInspectionStatus,
      siteProcessStatus: dbFields.siteProcessStatus,
      sabangnetClaimStatus: dbFields.sabangnetClaimStatus,
      restockStatus: category === 'exchange_return' ? 'pending' : 'not_applicable',
      logisticsBlockedAt: existingRecall?.logisticsBlockedAt ?? null,
      logisticsBlockedCount: existingRecall?.logisticsBlockedCount ?? 0,
      logisticsBlockedBy: existingRecall?.logisticsBlockedBy ?? null,
      recalledAt: now,
      recalledBy: params.actorUserId,
      recalledByLabel: actorLabel,
      undoneAt: null,
      undoneBy: null,
      undoneByLabel: null,
      undoneReason: null,
      snapshot: nextSnapshot,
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
        recallCategory: dbFields.recallCategory,
        officeCategory: category,
        officeSubReason: subReason,
        classificationReason,
        classificationSource,
        sabangnetOrderId: sabangnetOrderId ?? sql`${cancelledWaybillRecalls.sabangnetOrderId}`,
        matchedInboundDate: matchedInboundDate ?? sql`${cancelledWaybillRecalls.matchedInboundDate}`,
        cancelApprovalReady: dbFields.cancelApprovalReady,
        discardedWaybillKind: dbFields.discardedWaybillKind,
        blockReasonCode: dbFields.blockReasonCode,
        sourceType: effectiveSourceType,
        externalMarketplaceId: extMarketplaceId ?? sql`${cancelledWaybillRecalls.externalMarketplaceId}`,
        externalMarketplaceOrderId:
          extMarketplaceOrderId ?? sql`${cancelledWaybillRecalls.externalMarketplaceOrderId}`,
        externalOrderId: extOrderId ?? sql`${cancelledWaybillRecalls.externalOrderId}`,
        externalSku: extSku ?? sql`${cancelledWaybillRecalls.externalSku}`,
        externalProductName: extProductName ?? sql`${cancelledWaybillRecalls.externalProductName}`,
        externalOptionName: extOptionName ?? sql`${cancelledWaybillRecalls.externalOptionName}`,
        externalQuantity: extQuantity ?? sql`${cancelledWaybillRecalls.externalQuantity}`,
        externalReason: params.memo?.trim() || existingRecall?.externalReason || classificationReason,
        sabangnetCancelStatus: dbFields.sabangnetCancelStatus,
        mallCancelStatus: dbFields.mallCancelStatus,
        cjCancelStatus: dbFields.cjCancelStatus,
        exchangeReturnStatus: dbFields.exchangeReturnStatus,
        exchangeReturnUpdatedAt: category === 'exchange_return' ? now : sql`${cancelledWaybillRecalls.exchangeReturnUpdatedAt}`,
        specialReviewStatus: dbFields.specialReviewStatus,
        specialReviewUpdatedAt: category === 'special_review' ? now : sql`${cancelledWaybillRecalls.specialReviewUpdatedAt}`,
        linkedClaimId: csContext.claimId ?? sql`${cancelledWaybillRecalls.linkedClaimId}`,
        linkedInquiryId: csContext.inquiryId ?? sql`${cancelledWaybillRecalls.linkedInquiryId}`,
        exchangeReturnClaimType: claimTypeToStore ?? sql`${cancelledWaybillRecalls.exchangeReturnClaimType}`,
        customerClaimReason: csContext.customerReason ?? sql`${cancelledWaybillRecalls.customerClaimReason}`,
        customerClaimsSellerFault:
          csContext.customerClaimsSellerFault || Boolean(existingRecall?.customerClaimsSellerFault),
        warehouseInspectionStatus: dbFields.warehouseInspectionStatus,
        siteProcessStatus: dbFields.siteProcessStatus,
        sabangnetClaimStatus: dbFields.sabangnetClaimStatus,
        recalledAt: now,
        recalledBy: params.actorUserId,
        recalledByLabel: actorLabel,
        undoneAt: null,
        undoneBy: null,
        undoneByLabel: null,
        undoneReason: null,
        snapshot: nextSnapshot,
        updatedAt: now,
      },
    })
    .returning()

  // 8. Enqueue into unshipped_reprint_queue for unshipped_soldout OR partial_bundle_conflict remaining normal items
  let reprintQueueIds: string[] = []
  try {
    if (category === 'unshipped_soldout') {
      const orderMetaById = new Map<
        string,
        { orderedAt: Date | null; recipientName: string | null; shippingAddress: string | null }
      >()
      const matchedOrderIds = Array.from(new Set(matchedRows.map((r) => r.orderId)))
      if (matchedOrderIds.length > 0) {
        const metaRows = await db
          .select({
            id: orders.id,
            orderedAt: orders.orderedAt,
            recipientName: orders.recipientName,
            shippingAddress: orders.shippingAddress,
          })
          .from(orders)
          .where(inArray(orders.id, matchedOrderIds))
        for (const m of metaRows) {
          orderMetaById.set(m.id, {
            orderedAt: m.orderedAt,
            recipientName: m.recipientName,
            shippingAddress: formatShippingAddress(m.shippingAddress) || null,
          })
        }
      }

      const entries =
        matchedRows.length > 0
          ? Array.from(new Map(matchedRows.map((r) => [r.orderId, r])).values()).map((r) => {
              const meta = orderMetaById.get(r.orderId)
              const expanded = soldoutCheck.expandedItemsByOrderId.get(r.orderId) ?? []
              const ordItems = itemsByOrderId.get(r.orderId) ?? []
              return {
                originType: (isPreRegisteredUnshipped ? 'sabangnet_unshipped' : 'soldout_unshipped') as
                  | 'sabangnet_unshipped'
                  | 'soldout_unshipped',
                orderId: r.orderId,
                marketplaceId: r.marketplaceId,
                marketplaceOrderId: r.marketplaceOrderId,
                discardedTrackingNumber: resolvedDisplay,
                orderedAt: meta?.orderedAt ?? now,
                recipientName: meta?.recipientName ?? null,
                shippingAddress: meta?.shippingAddress ?? null,
                items:
                  expanded.length > 0
                    ? expanded
                    : ordItems.map((it) => ({
                        sku: it.sku,
                        productName: it.productName,
                        optionName: it.optionText,
                        quantity: it.quantity,
                      })),
                memo: classificationReason,
              }
            })
          : [
              {
                originType: (isPreRegisteredUnshipped ? 'sabangnet_unshipped' : 'soldout_unshipped') as
                  | 'sabangnet_unshipped'
                  | 'soldout_unshipped',
                orderId: extOrderId,
                marketplaceId: extMarketplaceId ?? 'external',
                marketplaceOrderId: extMarketplaceOrderId ?? resolvedNormalized,
                discardedTrackingNumber: resolvedDisplay,
                orderedAt: now,
                recipientName: existingRecall?.externalRecipientName ?? null,
                shippingAddress: existingRecall?.externalShippingAddress ?? null,
                items: itemDetails.map((it) => ({
                  sku: it.sku,
                  productName: it.productName,
                  optionName: it.optionName,
                  quantity: it.quantity,
                })),
                memo: classificationReason,
              },
            ]

      reprintQueueIds = await enqueueUnshippedReprintRows({
        workspaceUserId: params.workspaceUserId,
        actorUserId: params.actorUserId,
        actorLabel,
        entries,
      })
    } else if (
      category === 'special_review'
      && subReason === 'partial_bundle_conflict'
      && evaluation?.isPartialCancelCombined
      && evaluation.remainingNormalOrders.length > 0
    ) {
      const remOrderIds = evaluation.remainingNormalOrders
        .map((o) => o.orderId)
        .filter((id) => UUID_RE.test(id))
      const expandedRem = await expandOrderComponentsForReprint(params.workspaceUserId, remOrderIds)
      reprintQueueIds = await enqueueUnshippedReprintRows({
        workspaceUserId: params.workspaceUserId,
        actorUserId: params.actorUserId,
        actorLabel,
        entries: evaluation.remainingNormalOrders.map((rem) => {
          const exp = UUID_RE.test(rem.orderId) ? (expandedRem.get(rem.orderId) ?? []) : []
          return {
            originType: 'partial_cancel_remainder' as const,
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
            memo: '합포장 부분취소 잔여 정상 품목 — 새 송장 재출력 대기',
          }
        }),
      })
    }
  } catch (error) {
    if (!isOptionalTableMissingError(error)) {
      console.error('[OfficeRecall] Reprint queue enqueue warning:', error instanceof Error ? error.message : error)
    }
  }

  // 9. Audit log on matched SaaS orders (non-fatal)
  for (const orderId of Array.from(new Set(matchedRows.map((r) => r.orderId)))) {
    if (!UUID_RE.test(orderId)) continue
    try {
      await logOrderChange({
        orderId,
        userId: params.workspaceUserId,
        actorId: params.actorUserId,
        action: `office_recall.${category}`,
        title: `사무실 회수송장 스캔·폐기 (${OFFICE_RECALL_CATEGORY_LABELS[category]})`,
        description: `${resolvedDisplay} — ${classificationReason} (${actorLabel})`,
        after: {
          officeCategory: category,
          subReason,
          recallStatus: 'recalled_and_discarded',
        },
      })
    } catch {
      // Optional change log table
    }
  }

  // 10. Dispatch Orca Webhook (non-blocking 4s timeout, 0 PII, all top-level pick fields)
  const cancelledOrdersForWebhook =
    blockedOrdersForSnap.length > 0
      ? blockedOrdersForSnap.map((ord) => ({
          marketplaceId: ord.marketplaceId,
          marketplaceOrderId:
            ord.marketplaceOrderId && ord.marketplaceOrderId !== '-' ? ord.marketplaceOrderId : null,
          orderId: UUID_RE.test(ord.orderId) ? ord.orderId : null,
        }))
      : extMarketplaceId || extMarketplaceOrderId || extOrderId
        ? [
            {
              marketplaceId: extMarketplaceId ?? 'external',
              marketplaceOrderId: extMarketplaceOrderId,
              orderId: extOrderId,
            },
          ]
        : []

  const webhookResult = await dispatchOfficeScanWebhook({
    row: savedRow,
    category,
    subReason,
    classificationReason,
    items: itemDetails,
    cancelledOrders: cancelledOrdersForWebhook,
    remainingNormalItems,
    recalledAtIso: (savedRow.recalledAt ?? now).toISOString(),
  })

  const serialized = serializeOfficeRecallRow(
    {
      ...savedRow,
      webhookLastEvent: webhookResult.event,
      webhookNotifiedAt: webhookResult.sent ? now : savedRow.webhookNotifiedAt,
    },
    reprintQueueIds.length > 0
      ? new Map([[resolvedNormalized, 'awaiting_inbound_reprint']])
      : undefined,
  )

  return {
    httpStatus: 200,
    payload: {
      ok: true,
      alreadyRecalled: false,
      id: serialized.id,
      trackingNumber: serialized.trackingNumber,
      normalizedTrackingNumber: serialized.normalizedTrackingNumber,
      category,
      categoryLabel: OFFICE_RECALL_CATEGORY_LABELS[category],
      subReason,
      classificationReason,
      isSpecial: category === 'special_review',
      ttsText: OFFICE_RECALL_TTS_BY_CATEGORY[category],
      webhookSent: webhookResult.sent,
      webhookEvent: webhookResult.event,
      reprintQueueIds,
      matchedInboundEta: soldoutCheck.matchedInboundEta,
      item: serialized,
    },
  }
}

/**
 * Undo an accidental office recall scan (`[실수 스캔 취소]`).
 * Restores any detached active `shipments` rows and original order status,
 * marks pending `unshipped_reprint_queue` entries as `cancelled_excluded`,
 * and reverts `cancelled_waybill_recalls` back to `pending` (if pre-registered) or `undone`.
 */
export async function undoOfficeWaybillRecall(params: {
  workspaceUserId: string
  actorUserId: string
  actorEmail?: string | null
  idOrTracking: string
  reason?: string | null
}): Promise<
  | {
      ok: true
      id: string
      trackingNumber: string
      restoredRecallStatus: 'pending' | 'undone'
      restoredShipmentCount: number
      excludedReprintCount: number
      message: string
    }
  | { ok: false; status: 404 | 400; error: string }
> {
  const key = params.idOrTracking.trim()
  if (!key) return { ok: false, status: 400, error: '취소할 회수 레코드 ID 또는 운송장번호가 필요합니다.' }

  const normalizedKey = normalizeTrackingNumber(key)
  const [existing] = await db
    .select()
    .from(cancelledWaybillRecalls)
    .where(
      and(
        eq(cancelledWaybillRecalls.userId, params.workspaceUserId),
        UUID_RE.test(key)
          ? eq(cancelledWaybillRecalls.id, key)
          : eq(cancelledWaybillRecalls.normalizedTrackingNumber, normalizedKey),
      ),
    )
    .limit(1)

  if (!existing) {
    return { ok: false, status: 404, error: '회수 송장 이력을 찾을 수 없습니다.' }
  }

  const now = new Date()
  const actorLabel = await resolveActorLabel(params.actorUserId, params.actorEmail)
  const undoReason = params.reason?.trim() || '사무실 실수 스캔 취소'
  const snap = (existing.snapshot ?? {}) as Record<string, unknown>
  const detached = Array.isArray(snap.detachedShipments)
    ? (snap.detachedShipments as DetachedShipmentBackup[])
    : []
  const wasPreRegisteredPending = Boolean(snap.wasPreRegisteredPending)

  let restoredShipmentCount = 0
  let excludedReprintCount = 0

  await db.transaction(async (tx) => {
    // 1. Restore detached active shipments (non-destructive: skip if already exists or order shipped/cancelled)
    for (const backup of detached) {
      if (!UUID_RE.test(backup.orderId)) continue
      const [ord] = await tx
        .select({ id: orders.id, status: orders.status })
        .from(orders)
        .where(and(eq(orders.id, backup.orderId), eq(orders.userId, params.workspaceUserId)))
        .limit(1)
      if (!ord || SHIPPED_ORDER_STATUSES.has(ord.status) || ord.status === 'cancelled') continue

      const [alreadyHasShipment] = await tx
        .select({ id: shipments.id })
        .from(shipments)
        .where(
          and(
            eq(shipments.userId, params.workspaceUserId),
            eq(shipments.orderId, backup.orderId),
            eq(shipments.normalizedTrackingNumber, backup.normalizedTrackingNumber),
          ),
        )
        .limit(1)

      if (!alreadyHasShipment) {
        await tx.insert(shipments).values({
          orderId: backup.orderId,
          userId: params.workspaceUserId,
          trackingNumber: backup.trackingNumber,
          normalizedTrackingNumber: backup.normalizedTrackingNumber,
          carrierId: backup.carrierId || 'CJGLS',
          carrierName: backup.carrierName || 'CJ대한통운',
          uploadStatus:
            backup.uploadStatus === 'pending'
            || backup.uploadStatus === 'uploading'
            || backup.uploadStatus === 'uploaded'
            || backup.uploadStatus === 'failed'
            || backup.uploadStatus === 'confirmed'
              ? backup.uploadStatus
              : 'pending',
          shippedAt: backup.shippedAt ? new Date(backup.shippedAt) : null,
          createdAt: now,
          updatedAt: now,
        })
        restoredShipmentCount += 1
      }

      if (
        ord.status === 'confirmed'
        && (backup.originalOrderStatus === 'preparing' || backup.originalOrderStatus === 'ready')
      ) {
        await tx
          .update(orders)
          .set({ status: backup.originalOrderStatus, updatedAt: now })
          .where(and(eq(orders.id, backup.orderId), eq(orders.userId, params.workspaceUserId)))
      }
    }

    // 2. Mark pending unshipped_reprint_queue entries as cancelled_excluded
    try {
      const updatedReprints = await tx
        .update(unshippedReprintQueue)
        .set({
          status: 'cancelled_excluded',
          cancelledExcludedAt: now,
          memo: `실수 스캔 취소 (${actorLabel})`,
          updatedAt: now,
        })
        .where(
          and(
            eq(unshippedReprintQueue.userId, params.workspaceUserId),
            eq(unshippedReprintQueue.normalizedDiscardedTrackingNumber, existing.normalizedTrackingNumber),
            inArray(unshippedReprintQueue.status, ['awaiting_inbound_reprint', 'ready_for_reprint']),
          ),
        )
        .returning({ id: unshippedReprintQueue.id })
      excludedReprintCount = updatedReprints.length
    } catch (error) {
      if (!isOptionalTableMissingError(error)) throw error
    }

    // 3. Update cancelled_waybill_recalls status safely (non-destructive)
    const nextStatus = wasPreRegisteredPending ? 'pending' : 'undone'
    await tx
      .update(cancelledWaybillRecalls)
      .set({
        recallStatus: nextStatus,
        cancelApprovalReady: false,
        recalledAt: null,
        recalledBy: null,
        recalledByLabel: null,
        undoneAt: now,
        undoneBy: params.actorUserId,
        undoneByLabel: actorLabel,
        undoneReason: undoReason,
        snapshot: { ...snap, detachedShipments: [] },
        updatedAt: now,
      })
      .where(eq(cancelledWaybillRecalls.id, existing.id))
  })

  return {
    ok: true,
    id: existing.id,
    trackingNumber: existing.trackingNumber,
    restoredRecallStatus: wasPreRegisteredPending ? 'pending' : 'undone',
    restoredShipmentCount,
    excludedReprintCount,
    message:
      restoredShipmentCount > 0
        ? `실수 스캔 취소 완료 — 활성 송장 ${restoredShipmentCount}건이 원래 출고 상태로 안전 복원되었습니다.`
        : '실수 스캔 취소 완료 — 회수·폐기 상태가 안전하게 해제되었습니다.',
  }
}

/**
 * Warehouse physical inspection completion for Exchange/Return waybills (`[검수 완료]` 2-branch UI).
 * - Branch A (`normal_remorse`): usable restock + simple remorse -> queues site & Sabangnet auto-processing,
 *   with automatic seller-fault dispute guard when customer originally claimed defect/damage/wrong item!
 * - Branch B (`issue_flagged`): flags issue tags + memo + optional media URLs -> holds site auto-processing
 *   (`siteProcessStatus: 'hold_issue'`) and surfaces immediately in `[🚨 문제·특이건 확인 필요]`!
 * Both branches fire real-time Orca webhook `event: 'claim.warehouse_inspected'` (0 PII, pick-compatible).
 */
export async function inspectWarehouseReturnWaybill(params: {
  workspaceUserId: string
  actorUserId: string
  actorEmail?: string | null
  idOrTracking: string
  inspectionResult: 'normal_remorse' | 'issue_flagged'
  claimType?: ExchangeReturnClaimType | null
  issueTags?: string[]
  warehouseMemo?: string | null
  inspectionMediaUrls?: string[]
  restockEligible?: boolean
  confirmFaultDisputeOverride?: boolean
}): Promise<
  | {
      ok: true
      needsFaultDisputeConfirm?: boolean
      warning?: string
      webhookSent: boolean
      item: OfficeRecallHubItem
    }
  | { ok: false; status: 400 | 404; error: string }
> {
  const key = params.idOrTracking.trim()
  if (!key) return { ok: false, status: 400, error: '검수할 송장 ID 또는 운송장번호가 필요합니다.' }

  const normalizedKey = normalizeTrackingNumber(key)
  const [existing] = await db
    .select()
    .from(cancelledWaybillRecalls)
    .where(
      and(
        eq(cancelledWaybillRecalls.userId, params.workspaceUserId),
        UUID_RE.test(key)
          ? eq(cancelledWaybillRecalls.id, key)
          : eq(cancelledWaybillRecalls.normalizedTrackingNumber, normalizedKey),
      ),
    )
    .limit(1)

  if (!existing) {
    return { ok: false, status: 404, error: '해당 교환·반품 송장 레코드를 찾을 수 없습니다.' }
  }

  // Automatic fault-dispute safety guard:
  // Customer claimed defect/damage/wrong item, yet warehouse clicked "이상없음 · 정상입고 (단순변심)"
  if (
    params.inspectionResult === 'normal_remorse'
    && existing.customerClaimsSellerFault
    && !params.confirmFaultDisputeOverride
  ) {
    return {
      ok: true,
      needsFaultDisputeConfirm: true,
      warning:
        '고객 불량 주장 vs 실물 정상 — 반품배송비 귀책 확인 필요(문제건으로 분류 권장)',
      webhookSent: false,
      item: serializeOfficeRecallRow(existing),
    }
  }

  const now = new Date()
  const actorLabel = await resolveActorLabel(params.actorUserId, params.actorEmail)
  const cleanTags = Array.from(
    new Set(
      (params.issueTags ?? [])
        .map((t) => String(t).trim())
        .filter((t) => VALID_ISSUE_TAG_CODES.has(t)),
    ),
  )
  const cleanMediaUrls = Array.from(
    new Set(
      (params.inspectionMediaUrls ?? [])
        .map((u) => String(u).trim())
        .filter((u) => /^https?:\/\//i.test(u) || u.startsWith('/')),
    ),
  ).slice(0, 12)
  const memoText = params.warehouseMemo?.trim().slice(0, 1000) || null
  const claimType: ExchangeReturnClaimType =
    params.claimType === 'exchange' || params.claimType === 'return'
      ? params.claimType
      : existing.exchangeReturnClaimType === 'exchange'
        ? 'exchange'
        : 'return'

  const isNormal = params.inspectionResult === 'normal_remorse'
  const restockEligible =
    typeof params.restockEligible === 'boolean' ? params.restockEligible : isNormal

  const nextSiteStatus: SiteProcessStatus = isNormal ? 'pending' : 'hold_issue'
  const nextSabangnetClaimStatus: SabangnetClaimStatus = 'pending'
  const nextRestockStatus: RestockStatus = restockEligible ? 'pending' : 'blocked_defective'
  const nextExchangeStatus: ExchangeReturnStatus = isNormal ? 'in_progress' : 'pending'
  const finalTags = isNormal ? [] : cleanTags.length > 0 ? cleanTags : ['other_issue']

  const [updated] = await db
    .update(cancelledWaybillRecalls)
    .set({
      officeCategory: 'exchange_return',
      recallCategory: 'exchange_return',
      recallStatus: 'recalled_and_discarded',
      exchangeReturnClaimType: claimType,
      exchangeReturnStatus: nextExchangeStatus,
      exchangeReturnUpdatedAt: now,
      warehouseInspectionStatus: params.inspectionResult,
      warehouseInspectedAt: now,
      warehouseInspectedBy: params.actorUserId,
      warehouseInspectedByLabel: actorLabel,
      warehouseIssueTags: finalTags,
      warehouseMemo: memoText,
      warehouseMediaUrls: cleanMediaUrls,
      restockEligible,
      siteProcessStatus: nextSiteStatus,
      siteProcessNote: isNormal
        ? '물류 단순변심 정상입고 완료 — 사이트/사방넷 자동처리 대기'
        : memoText || `물류 검수 문제 발견 (${finalTags.join(', ')}) — 자동처리 보류`,
      sabangnetClaimStatus: nextSabangnetClaimStatus,
      restockStatus: nextRestockStatus,
      updatedAt: now,
    })
    .where(eq(cancelledWaybillRecalls.id, existing.id))
    .returning()

  // Fire real-time Orca webhook: event = "claim.warehouse_inspected" (0 PII, pick-compatible!)
  const serialized = serializeOfficeRecallRow(updated)
  const holdReason = buildWarehouseInspectedHoldReason({
    inspectionResult: params.inspectionResult,
    claimType,
    recallId: updated.id,
    sabangnetOrderId: updated.sabangnetOrderId ?? null,
    issueTags: finalTags,
    warehouseMemo: memoText,
  })

  const webhookPayload: OrcaClaimWarehouseInspectedPayload = {
    event: 'claim.warehouse_inspected',
    trackingNumber: updated.normalizedTrackingNumber,
    marketplaceId: serialized.marketplaceId ?? 'external',
    marketplaceOrderId: serialized.marketplaceOrderId,
    orderId: serialized.orderId,
    inquiryId: updated.linkedInquiryId ?? null,
    externalInquiryId: updated.id,
    holdReason,
    recallId: updated.id,
    claimId: updated.linkedClaimId ?? null,
    sabangnetOrderId: updated.sabangnetOrderId ?? null,
    inspectionResult: params.inspectionResult,
    claimType,
    customerReason: updated.customerClaimReason ?? null,
    issueTags: finalTags,
    warehouseMemo: memoText,
    inspectionMediaUrls: cleanMediaUrls,
    restockEligible,
    items: serialized.items.map((it) => ({
      sku: it.sku,
      productName: it.productName,
      optionName: it.optionName,
      quantity: it.quantity,
    })),
    inspectedAt: now.toISOString(),
  }

  const whRes = await notifyOrcaClaimWarehouseInspected(webhookPayload)
  if (whRes.configured) {
    try {
      await db
        .update(cancelledWaybillRecalls)
        .set({ webhookNotifiedAt: now, webhookLastEvent: 'claim.warehouse_inspected' })
        .where(eq(cancelledWaybillRecalls.id, updated.id))
    } catch {
      // Non-fatal
    }
  }

  return {
    ok: true,
    webhookSent: whRes.sent,
    item: {
      ...serialized,
      webhookLastEvent: whRes.configured ? 'claim.warehouse_inspected' : serialized.webhookLastEvent,
      webhookNotifiedAt: whRes.sent ? now.toISOString() : serialized.webhookNotifiedAt,
    },
  }
}

/**
 * List & summarize all Office Recall Hub items (including pre-registered pending recalls,
 * all 4 categories, and warehouse return/exchange inspection statuses).
 */
export async function listOfficeWaybillRecalls(
  workspaceUserId: string,
  filters: {
    tab?: 'all' | 'cancel' | 'unshipped_soldout' | 'exchange_return' | 'special_review' | 'pending_unrecalled' | 'problem_alerts'
    category?: OfficeRecallCategory | 'all' | null
    recallStatus?: 'recalled_and_discarded' | 'pending' | 'all' | null
    followup?: 'pending' | 'all' | null
    specialStatus?: SpecialReviewStatus | 'all' | null
    inspectionResult?: WarehouseInspectionStatus | 'all' | null
    siteProcessStatus?: SiteProcessStatus | 'all' | null
    trackingNumber?: string | null
    search?: string | null
    date?: string | null
    limit?: number
  } = {},
): Promise<{
  summary: OfficeRecallHubSummary
  total: number
  items: OfficeRecallHubItem[]
}> {
  const allRows = await db
    .select()
    .from(cancelledWaybillRecalls)
    .where(
      and(
        eq(cancelledWaybillRecalls.userId, workspaceUserId),
        ne(cancelledWaybillRecalls.recallStatus, 'undone'),
      ),
    )
    .orderBy(desc(cancelledWaybillRecalls.updatedAt))
    .limit(1000)

  // Map reprint queue statuses by normalized tracking number
  const reprintStatusByTracking = new Map<string, string>()
  try {
    const rqRows = await db
      .select({
        tracking: unshippedReprintQueue.normalizedDiscardedTrackingNumber,
        status: unshippedReprintQueue.status,
      })
      .from(unshippedReprintQueue)
      .where(eq(unshippedReprintQueue.userId, workspaceUserId))
    for (const r of rqRows) {
      if (!reprintStatusByTracking.has(r.tracking) || r.status === 'reprinted') {
        reprintStatusByTracking.set(r.tracking, r.status)
      }
    }
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }

  const allItems = allRows.map((row) => serializeOfficeRecallRow(row, reprintStatusByTracking))
  const todayKst = getKstTodayDateString()

  const discardedItems = allItems.filter((i) => i.recallStatus === 'recalled_and_discarded')
  const pendingUnrecalledItems = allItems.filter((i) => i.recallStatus === 'pending')

  const cancelItems = discardedItems.filter((i) => i.category === 'cancel')
  const cancelCompleted = cancelItems.filter(
    (i) =>
      (i.mallCancelStatus === 'completed' || i.mallCancelStatus === 'not_applicable')
      && (i.sabangnetCancelStatus === 'completed' || i.sabangnetCancelStatus === 'not_applicable'),
  ).length

  const unshippedItems = discardedItems.filter((i) => i.category === 'unshipped_soldout')
  const unshippedEtaMatched = unshippedItems.filter((i) => Boolean(i.matchedInboundDate)).length

  const exchangeItems = discardedItems.filter((i) => i.category === 'exchange_return')
  const exchangePending = exchangeItems.filter((i) => i.exchangeReturnStatus !== 'completed').length
  const warehouseInspectionPending = exchangeItems.filter(
    (i) => i.warehouseInspectionStatus === 'pending',
  ).length
  const warehouseNormalRemorse = exchangeItems.filter(
    (i) => i.warehouseInspectionStatus === 'normal_remorse' && i.siteProcessStatus !== 'hold_issue',
  ).length
  const warehouseIssueHold = exchangeItems.filter(
    (i) => i.warehouseInspectionStatus === 'issue_flagged' || i.siteProcessStatus === 'hold_issue',
  ).length

  const specialItems = discardedItems.filter((i) => i.category === 'special_review')
  const specialPending = specialItems.filter((i) => i.specialReviewStatus !== 'resolved').length
  const problemAlertCount = specialPending + warehouseIssueHold

  const summary: OfficeRecallHubSummary = {
    todayScannedTotal: discardedItems.filter(
      (i) => i.recalledAt && getKstTodayDateString(new Date(i.recalledAt)) === todayKst,
    ).length,
    totalDiscarded: discardedItems.length,
    cancelTotal: cancelItems.length,
    cancelCompleted,
    cancelPending: cancelItems.length - cancelCompleted,
    unshippedTotal: unshippedItems.length,
    unshippedEtaMatched,
    unshippedEtaUnknown: unshippedItems.length - unshippedEtaMatched,
    exchangeReturnTotal: exchangeItems.length,
    exchangeReturnPending: exchangePending,
    warehouseInspectionPending,
    warehouseNormalRemorse,
    warehouseIssueHold,
    specialReviewTotal: specialItems.length,
    specialReviewPending: specialPending,
    problemAlertCount,
    unrecalledPendingCount: pendingUnrecalledItems.length,
  }

  let filtered = allItems

  // Apply tab filter (UI-oriented)
  if (filters.tab === 'pending_unrecalled') {
    filtered = filtered.filter((i) => i.recallStatus === 'pending')
  } else if (filters.tab === 'problem_alerts') {
    filtered = filtered.filter((i) => i.isProblemAlert)
  } else if (
    filters.tab === 'cancel'
    || filters.tab === 'unshipped_soldout'
    || filters.tab === 'exchange_return'
    || filters.tab === 'special_review'
  ) {
    filtered = filtered.filter(
      (i) => i.recallStatus === 'recalled_and_discarded' && i.category === filters.tab,
    )
  } else if (filters.tab === 'all') {
    filtered = filtered.filter((i) => i.recallStatus === 'recalled_and_discarded')
  }

  // Apply explicit API query filters
  if (filters.recallStatus && filters.recallStatus !== 'all') {
    filtered = filtered.filter((i) => i.recallStatus === filters.recallStatus)
  }
  if (filters.category && filters.category !== 'all') {
    filtered = filtered.filter((i) => i.category === filters.category)
  }
  if (filters.specialStatus && filters.specialStatus !== 'all') {
    filtered = filtered.filter((i) => i.specialReviewStatus === filters.specialStatus)
  }
  if (filters.inspectionResult && filters.inspectionResult !== 'all') {
    filtered = filtered.filter((i) => i.warehouseInspectionStatus === filters.inspectionResult)
  }
  if (filters.siteProcessStatus && filters.siteProcessStatus !== 'all') {
    filtered = filtered.filter((i) => i.siteProcessStatus === filters.siteProcessStatus)
  }
  if (filters.followup === 'pending') {
    filtered = filtered.filter((i) => {
      if (i.recallStatus !== 'recalled_and_discarded') return false
      if (i.category === 'cancel') {
        const mallDone = i.mallCancelStatus === 'completed' || i.mallCancelStatus === 'not_applicable'
        const sabangDone =
          i.sabangnetCancelStatus === 'completed' || i.sabangnetCancelStatus === 'not_applicable'
        return !mallDone || !sabangDone
      }
      if (i.category === 'special_review') return i.specialReviewStatus !== 'resolved'
      if (i.category === 'exchange_return') {
        return (
          i.exchangeReturnStatus !== 'completed'
          || i.warehouseInspectionStatus === 'pending'
          || i.siteProcessStatus === 'pending'
          || i.siteProcessStatus === 'hold_issue'
          || i.sabangnetClaimStatus === 'pending'
        )
      }
      if (i.category === 'unshipped_soldout') {
        return i.reprintStatus !== 'reprinted' && i.reprintStatus !== 'cancelled_excluded'
      }
      return false
    })
  }
  if (filters.trackingNumber) {
    const norm = normalizeTrackingNumber(filters.trackingNumber)
    if (norm) {
      filtered = filtered.filter(
        (i) => i.normalizedTrackingNumber === norm || i.normalizedTrackingNumber.includes(norm),
      )
    }
  }
  if (filters.date) {
    const isoDay = normalizeIsoDate(filters.date)
    if (isoDay) {
      filtered = filtered.filter((i) => {
        const refTs = i.recalledAt ?? i.registeredAt ?? i.updatedAt
        return refTs ? getKstTodayDateString(new Date(refTs)) === isoDay : false
      })
    }
  }
  if (filters.search?.trim()) {
    const q = filters.search.trim().toLowerCase()
    const qNorm = normalizeTrackingNumber(q).toLowerCase()
    filtered = filtered.filter((i) => {
      const hay = [
        i.trackingNumber,
        i.normalizedTrackingNumber,
        i.marketplaceOrderId ?? '',
        i.sabangnetOrderId ?? '',
        i.marketplaceName,
        i.classificationReason,
        i.specialReviewNote ?? '',
        i.warehouseMemo ?? '',
        ...i.items.flatMap((it) => [it.sku ?? '', it.productName, it.optionName ?? '']),
      ]
        .join(' ')
        .toLowerCase()
      return hay.includes(q) || (qNorm.length >= 4 && i.normalizedTrackingNumber.toLowerCase().includes(qNorm))
    })
  }

  const limit = Math.min(Math.max(filters.limit ?? 200, 1), 500)
  return {
    summary,
    total: filtered.length,
    items: filtered.slice(0, limit),
  }
}

function parseOptionalDateValue(value: unknown): { provided: boolean; date: Date | null; invalid?: boolean } {
  if (value === undefined) return { provided: false, date: null }
  if (value === null || value === '') return { provided: true, date: null }
  if (typeof value !== 'string') return { provided: true, date: null, invalid: true }
  const parsed = new Date(value.trim())
  if (Number.isNaN(parsed.getTime())) return { provided: true, date: null, invalid: true }
  return { provided: true, date: parsed }
}

/**
 * Unified non-destructive partial update / reclassification / bot callback processor
 * used by BOTH `PATCH /api/shipping/office-recalls/[id]` and `POST/PATCH /api/bot/shipping/office-recalls`.
 */
export async function patchOfficeWaybillRecalls(params: {
  workspaceUserId: string
  actorUserId: string | null
  updatedBy: string
  allowedMarketplaces: string[] | null
  dryRun: boolean
  isBot: boolean
  rawItems: Array<{ index: number; raw: Record<string, unknown> }>
}): Promise<{
  ok: boolean
  dryRun: boolean
  summary: {
    received: number
    updated: number
    wouldUpdate: number
    notFound: number
    enqueuedForReprint: number
    syncedCancelledOrders: number
    errors: number
  }
  results: Array<{
    index: number
    id: string | null
    trackingNumber: string | null
    status: 'updated' | 'would_update' | 'not_found' | 'error'
    reasonCode: string
    message: string
    item: OfficeRecallHubItem | null
  }>
}> {
  const { workspaceUserId, actorUserId, updatedBy, allowedMarketplaces, dryRun, isBot, rawItems } = params
  const now = new Date()

  let updatedCount = 0
  let wouldUpdateCount = 0
  let notFoundCount = 0
  let enqueuedForReprint = 0
  let syncedCancelledOrders = 0
  let errors = 0
  const results: Array<{
    index: number
    id: string | null
    trackingNumber: string | null
    status: 'updated' | 'would_update' | 'not_found' | 'error'
    reasonCode: string
    message: string
    item: OfficeRecallHubItem | null
  }> = []

  for (const { index, raw } of rawItems) {
    const rawId = readRawString(raw, ['recallId', 'id', 'recall_id'])
    const rawTracking = readRawString(raw, [
      'trackingNumber',
      'tracking_number',
      'waybillNumber',
      '운송장번호',
    ])
    const normalizedTracking = rawTracking ? normalizeTrackingNumber(rawTracking) : ''

    if ((!rawId || !UUID_RE.test(rawId)) && !normalizedTracking) {
      errors += 1
      results.push({
        index,
        id: rawId,
        trackingNumber: rawTracking,
        status: 'error',
        reasonCode: 'MISSING_IDENTIFIER',
        message: 'recallId(UUID) 또는 trackingNumber 중 하나는 필수입니다.',
        item: null,
      })
      continue
    }

    const [existing] = await db
      .select()
      .from(cancelledWaybillRecalls)
      .where(
        and(
          eq(cancelledWaybillRecalls.userId, workspaceUserId),
          rawId && UUID_RE.test(rawId)
            ? eq(cancelledWaybillRecalls.id, rawId)
            : eq(cancelledWaybillRecalls.normalizedTrackingNumber, normalizedTracking),
        ),
      )
      .limit(1)

    if (!existing) {
      notFoundCount += 1
      errors += 1
      results.push({
        index,
        id: rawId,
        trackingNumber: rawTracking,
        status: 'not_found',
        reasonCode: 'OFFICE_RECALL_NOT_FOUND',
        message: '해당 회수송장 레코드를 찾을 수 없습니다.',
        item: null,
      })
      continue
    }

    // Validate optional enum fields
    const rawCategory = readRawString(raw, ['category', 'officeCategory', 'office_category'])
    let nextCategory = resolveEffectiveOfficeCategory(existing)
    const categoryChanged = Boolean(rawCategory && rawCategory !== nextCategory)
    if (rawCategory) {
      if (!VALID_OFFICE_CATEGORIES.has(rawCategory as OfficeRecallCategory)) {
        errors += 1
        results.push({
          index,
          id: existing.id,
          trackingNumber: existing.trackingNumber,
          status: 'error',
          reasonCode: 'INVALID_CATEGORY',
          message: 'category는 cancel, unshipped_soldout, exchange_return, special_review 중 하나여야 합니다.',
          item: null,
        })
        continue
      }
      nextCategory = rawCategory as OfficeRecallCategory
    }

    const checkEnum = <T extends string>(
      keys: readonly string[],
      validSet: Set<T>,
      label: string,
    ): { provided: boolean; value?: T; error?: string } => {
      for (const k of keys) {
        if (raw[k] !== undefined && raw[k] !== null && raw[k] !== '') {
          const v = String(raw[k]).trim().toLowerCase()
          if (!validSet.has(v as T)) {
            return { provided: true, error: `${label} 값이 유효하지 않습니다 (${v}).` }
          }
          return { provided: true, value: v as T }
        }
      }
      return { provided: false }
    }

    const mallStatusIn = checkEnum(['mallCancelStatus', 'mall_cancel_status'], VALID_FOLLOWUP_STATUSES, 'mallCancelStatus')
    const sabangStatusIn = checkEnum(['sabangnetCancelStatus', 'sabangnet_cancel_status'], VALID_FOLLOWUP_STATUSES, 'sabangnetCancelStatus')
    const cjStatusIn = checkEnum(['cjCancelStatus', 'cj_cancel_status'], VALID_FOLLOWUP_STATUSES, 'cjCancelStatus')
    const exchStatusIn = checkEnum(['exchangeReturnStatus', 'exchange_return_status'], VALID_EXCHANGE_STATUSES, 'exchangeReturnStatus')
    const specStatusIn = checkEnum(['specialReviewStatus', 'special_review_status'], VALID_SPECIAL_STATUSES, 'specialReviewStatus')
    const whStatusIn = checkEnum(
      ['warehouseInspectionStatus', 'warehouse_inspection_status', 'inspectionResult'],
      VALID_WAREHOUSE_INSPECTION_STATUSES,
      'warehouseInspectionStatus',
    )
    const siteStatusIn = checkEnum(['siteProcessStatus', 'site_process_status'], VALID_SITE_PROCESS_STATUSES, 'siteProcessStatus')
    const sabangClaimIn = checkEnum(['sabangnetClaimStatus', 'sabangnet_claim_status'], VALID_SABANGNET_CLAIM_STATUSES, 'sabangnetClaimStatus')
    const restockIn = checkEnum(['restockStatus', 'restock_status'], VALID_RESTOCK_STATUSES, 'restockStatus')

    const firstEnumErr =
      mallStatusIn.error
      ?? sabangStatusIn.error
      ?? cjStatusIn.error
      ?? exchStatusIn.error
      ?? specStatusIn.error
      ?? whStatusIn.error
      ?? siteStatusIn.error
      ?? sabangClaimIn.error
      ?? restockIn.error

    if (firstEnumErr) {
      errors += 1
      results.push({
        index,
        id: existing.id,
        trackingNumber: existing.trackingNumber,
        status: 'error',
        reasonCode: 'INVALID_STATUS',
        message: firstEnumErr,
        item: null,
      })
      continue
    }

    const rawMarketplace = readRawString(raw, ['marketplace', 'marketplaceId', 'marketplace_id'])
    let nextMarketplaceId = existing.externalMarketplaceId
    if (rawMarketplace) {
      const normMkt = normalizeBotMarketplaceId(rawMarketplace)
      if (!normMkt) {
        errors += 1
        results.push({
          index,
          id: existing.id,
          trackingNumber: existing.trackingNumber,
          status: 'error',
          reasonCode: 'INVALID_MARKETPLACE',
          message: `유효하지 않은 판매처입니다: ${rawMarketplace}`,
          item: null,
        })
        continue
      }
      if (!isMarketplaceAllowedForBot(allowedMarketplaces, normMkt)) {
        errors += 1
        results.push({
          index,
          id: existing.id,
          trackingNumber: existing.trackingNumber,
          status: 'error',
          reasonCode: 'MARKETPLACE_FORBIDDEN',
          message: `이 토큰에는 ${normMkt} 수정 권한이 없습니다.`,
          item: null,
        })
        continue
      }
      nextMarketplaceId = normMkt
    }

    const nextSubReason =
      readRawString(raw, ['subReason', 'officeSubReason', 'office_sub_reason'])
      ?? (categoryChanged
        ? isBot
          ? `bot_reclassified_${nextCategory}`
          : `manual_reclassified_${nextCategory}`
        : existing.officeSubReason)
    const nextClassReason =
      readRawString(raw, ['classificationReason', 'classification_reason', 'reason'])
      ?? existing.classificationReason
    const nextMarketplaceOrderId =
      readRawString(raw, ['marketplaceOrderId', 'marketplace_order_id', 'orderNumber'])
      ?? existing.externalMarketplaceOrderId
    const nextSabangnetOrderId =
      readRawString(raw, ['sabangnetOrderId', 'sabangnet_order_id'])
      ?? existing.sabangnetOrderId
    const rawOrderId = readRawString(raw, ['orderId', 'order_id'])
    const nextOrderId =
      rawOrderId && UUID_RE.test(rawOrderId) ? rawOrderId : existing.externalOrderId
    const nextSku = readRawString(raw, ['sku', 'externalSku']) ?? existing.externalSku
    const nextProductName = readRawString(raw, ['productName', 'externalProductName']) ?? existing.externalProductName
    const nextOptionName = readRawString(raw, ['optionName', 'externalOptionName']) ?? existing.externalOptionName
    const rawQty = raw.quantity ?? raw.qty
    const nextQty =
      typeof rawQty === 'number' && Number.isSafeInteger(rawQty) && rawQty > 0
        ? rawQty
        : typeof rawQty === 'string' && /^\d+$/.test(rawQty.trim()) && Number(rawQty.trim()) > 0
          ? Number(rawQty.trim())
          : existing.externalQuantity
    const rawInboundDate = readRawString(raw, ['matchedInboundDate', 'matched_inbound_date'])
    const nextInboundDate = rawInboundDate ? normalizeIsoDate(rawInboundDate) ?? existing.matchedInboundDate : existing.matchedInboundDate

    const mallAtParsed = parseOptionalDateValue(raw.mallCancelApprovedAt ?? raw.mall_cancel_approved_at)
    const sabangAtParsed = parseOptionalDateValue(raw.sabangnetCancelledAt ?? raw.sabangnet_cancelled_at)
    const cjAtParsed = parseOptionalDateValue(raw.cjCancelledAt ?? raw.cj_cancelled_at)
    const whAtParsed = parseOptionalDateValue(raw.warehouseInspectedAt ?? raw.warehouse_inspected_at)
    const siteAtParsed = parseOptionalDateValue(raw.siteProcessedAt ?? raw.site_processed_at)
    const sabangClaimAtParsed = parseOptionalDateValue(raw.sabangnetClaimProcessedAt ?? raw.sabangnet_claim_processed_at)

    // Start from category defaults ONLY when category actually changed, otherwise preserve every untouched field!
    const catDefaults = categoryChanged
      ? resolveCategoryDbFields({
          category: nextCategory,
          subReason: nextSubReason ?? 'reclassified',
          existing,
        })
      : null

    const nextSabangStatus: CancelFollowupStatus =
      sabangStatusIn.value
      ?? catDefaults?.sabangnetCancelStatus
      ?? normalizeCancelFollowupStatusValue(existing.sabangnetCancelStatus)
    const nextSabangAt = sabangAtParsed.provided
      ? sabangAtParsed.date
      : sabangStatusIn.value === 'completed'
        ? existing.sabangnetCancelledAt ?? now
        : existing.sabangnetCancelledAt
    const nextSabangErr =
      raw.sabangnetErrorMessage !== undefined || raw.sabangnetCancelError !== undefined
        ? readRawString(raw, ['sabangnetErrorMessage', 'sabangnetCancelError'])?.slice(0, 1000) ?? null
        : sabangStatusIn.value === 'completed'
          ? null
          : existing.sabangnetCancelError

    const nextMallStatus: CancelFollowupStatus =
      mallStatusIn.value
      ?? catDefaults?.mallCancelStatus
      ?? normalizeCancelFollowupStatusValue(existing.mallCancelStatus)
    const nextMallAt = mallAtParsed.provided
      ? mallAtParsed.date
      : mallStatusIn.value === 'completed'
        ? existing.mallCancelApprovedAt ?? now
        : existing.mallCancelApprovedAt
    const nextMallErr =
      raw.mallErrorMessage !== undefined || raw.mallCancelError !== undefined
        ? readRawString(raw, ['mallErrorMessage', 'mallCancelError'])?.slice(0, 1000) ?? null
        : mallStatusIn.value === 'completed'
          ? null
          : existing.mallCancelError

    const nextCjStatus: CancelFollowupStatus =
      cjStatusIn.value
      ?? catDefaults?.cjCancelStatus
      ?? normalizeCancelFollowupStatusValue(existing.cjCancelStatus)
    const nextCjAt = cjAtParsed.provided
      ? cjAtParsed.date
      : cjStatusIn.value === 'completed'
        ? existing.cjCancelledAt ?? now
        : existing.cjCancelledAt

    const nextSpecStatus: SpecialReviewStatus =
      specStatusIn.value
      ?? catDefaults?.specialReviewStatus
      ?? (existing.specialReviewStatus as SpecialReviewStatus)
    const nextSpecNote =
      raw.specialReviewNote !== undefined || raw.special_review_note !== undefined
        ? readRawString(raw, ['specialReviewNote', 'special_review_note'])?.slice(0, 1000) ?? null
        : existing.specialReviewNote

    const nextWhStatus: WarehouseInspectionStatus =
      whStatusIn.value
      ?? catDefaults?.warehouseInspectionStatus
      ?? (existing.warehouseInspectionStatus as WarehouseInspectionStatus)
    const nextWhAt = whAtParsed.provided
      ? whAtParsed.date
      : whStatusIn.value === 'normal_remorse' || whStatusIn.value === 'issue_flagged'
        ? existing.warehouseInspectedAt ?? now
        : existing.warehouseInspectedAt
    const nextWhTags = Array.isArray(raw.warehouseIssueTags)
      ? raw.warehouseIssueTags.map((t) => String(t).trim()).filter((t) => VALID_ISSUE_TAG_CODES.has(t))
      : existing.warehouseIssueTags ?? []
    const nextWhMemo =
      raw.warehouseMemo !== undefined || raw.warehouse_memo !== undefined
        ? readRawString(raw, ['warehouseMemo', 'warehouse_memo'])?.slice(0, 1000) ?? null
        : existing.warehouseMemo
    const nextRestockEligible =
      typeof raw.restockEligible === 'boolean' ? raw.restockEligible : existing.restockEligible

    const nextSiteStatus: SiteProcessStatus =
      siteStatusIn.value
      ?? catDefaults?.siteProcessStatus
      ?? (existing.siteProcessStatus as SiteProcessStatus)
    const nextSiteAt = siteAtParsed.provided
      ? siteAtParsed.date
      : siteStatusIn.value === 'completed'
        ? existing.siteProcessedAt ?? now
        : existing.siteProcessedAt
    const nextSiteNote =
      raw.siteProcessNote !== undefined || raw.site_process_note !== undefined
        ? readRawString(raw, ['siteProcessNote', 'site_process_note'])?.slice(0, 1000) ?? null
        : existing.siteProcessNote

    const nextSabangClaimStatus: SabangnetClaimStatus =
      sabangClaimIn.value
      ?? catDefaults?.sabangnetClaimStatus
      ?? (existing.sabangnetClaimStatus as SabangnetClaimStatus)
    const nextSabangClaimAt = sabangClaimAtParsed.provided
      ? sabangClaimAtParsed.date
      : sabangClaimIn.value === 'completed'
        ? existing.sabangnetClaimProcessedAt ?? now
        : existing.sabangnetClaimProcessedAt

    const nextRestockStatus: RestockStatus =
      restockIn.value ?? (existing.restockStatus as RestockStatus)

    // Auto-complete exchangeReturnStatus when both siteProcessStatus & sabangnetClaimStatus are completed
    let nextExchStatus: ExchangeReturnStatus =
      exchStatusIn.value
      ?? catDefaults?.exchangeReturnStatus
      ?? (existing.exchangeReturnStatus as ExchangeReturnStatus)
    if (
      !exchStatusIn.provided
      && nextCategory === 'exchange_return'
      && nextSiteStatus === 'completed'
      && nextSabangClaimStatus === 'completed'
    ) {
      nextExchStatus = 'completed'
    } else if (!exchStatusIn.provided && nextSiteStatus === 'hold_issue') {
      nextExchStatus = 'pending'
    }

    const nextNote =
      raw.note !== undefined || raw.memo !== undefined || raw.cancelFollowupNote !== undefined
        ? readRawString(raw, ['note', 'memo', 'cancelFollowupNote'])?.slice(0, 1000) ?? null
        : existing.cancelFollowupNote

    const existingSnap = (existing.snapshot ?? {}) as Record<string, unknown>
    const updatedItemsSnap: OfficeRecallItemDetail[] =
      nextProductName || nextSku
        ? [
            {
              sku: nextSku ?? null,
              productName: nextProductName ?? nextSku ?? '-',
              optionName: nextOptionName ?? null,
              quantity: nextQty && nextQty > 0 ? nextQty : 1,
            },
          ]
        : Array.isArray(existingSnap.items)
          ? (existingSnap.items as OfficeRecallItemDetail[])
          : []

    if (dryRun) {
      wouldUpdateCount += 1
      results.push({
        index,
        id: existing.id,
        trackingNumber: existing.trackingNumber,
        status: 'would_update',
        reasonCode: 'WOULD_UPDATE_OFFICE_RECALL',
        message: '회수송장 분류 및 후속 처리 상태를 갱신할 예정입니다.',
        item: serializeOfficeRecallRow({
          ...existing,
          officeCategory: nextCategory,
          officeSubReason: nextSubReason,
          classificationReason: nextClassReason,
          sabangnetOrderId: nextSabangnetOrderId,
          matchedInboundDate: nextInboundDate,
          externalMarketplaceId: nextMarketplaceId,
          externalMarketplaceOrderId: nextMarketplaceOrderId,
          externalOrderId: nextOrderId,
          externalSku: nextSku,
          externalProductName: nextProductName,
          externalOptionName: nextOptionName,
          externalQuantity: nextQty,
          sabangnetCancelStatus: nextSabangStatus,
          sabangnetCancelledAt: nextSabangAt,
          sabangnetCancelError: nextSabangErr,
          mallCancelStatus: nextMallStatus,
          mallCancelApprovedAt: nextMallAt,
          mallCancelError: nextMallErr,
          cjCancelStatus: nextCjStatus,
          cjCancelledAt: nextCjAt,
          exchangeReturnStatus: nextExchStatus,
          specialReviewStatus: nextSpecStatus,
          specialReviewNote: nextSpecNote,
          warehouseInspectionStatus: nextWhStatus,
          warehouseInspectedAt: nextWhAt,
          warehouseIssueTags: nextWhTags,
          warehouseMemo: nextWhMemo,
          restockEligible: nextRestockEligible,
          siteProcessStatus: nextSiteStatus,
          siteProcessedAt: nextSiteAt,
          siteProcessNote: nextSiteNote,
          sabangnetClaimStatus: nextSabangClaimStatus,
          sabangnetClaimProcessedAt: nextSabangClaimAt,
          restockStatus: nextRestockStatus,
          cancelFollowupNote: nextNote,
          snapshot: { ...existingSnap, items: updatedItemsSnap },
        }),
      })
      continue
    }

    const [saved] = await db
      .update(cancelledWaybillRecalls)
      .set({
        officeCategory: nextCategory,
        recallCategory: catDefaults?.recallCategory ?? existing.recallCategory,
        discardedWaybillKind: catDefaults?.discardedWaybillKind ?? existing.discardedWaybillKind,
        blockReasonCode: catDefaults?.blockReasonCode ?? existing.blockReasonCode,
        cancelApprovalReady: catDefaults?.cancelApprovalReady ?? existing.cancelApprovalReady,
        officeSubReason: nextSubReason,
        classificationReason: nextClassReason,
        classificationSource: categoryChanged
          ? isBot
            ? 'bot_reclassify'
            : 'manual_reclassify'
          : existing.classificationSource,
        sabangnetOrderId: nextSabangnetOrderId,
        matchedInboundDate: nextInboundDate,
        externalMarketplaceId: nextMarketplaceId,
        externalMarketplaceOrderId: nextMarketplaceOrderId,
        externalOrderId: nextOrderId,
        externalSku: nextSku,
        externalProductName: nextProductName,
        externalOptionName: nextOptionName,
        externalQuantity: nextQty,
        sabangnetCancelStatus: nextSabangStatus,
        sabangnetCancelledAt: nextSabangAt,
        sabangnetCancelError: nextSabangErr,
        mallCancelStatus: nextMallStatus,
        mallCancelApprovedAt: nextMallAt,
        mallCancelError: nextMallErr,
        cjCancelStatus: nextCjStatus,
        cjCancelledAt: nextCjAt,
        exchangeReturnStatus: nextExchStatus,
        exchangeReturnUpdatedAt: exchStatusIn.provided || categoryChanged ? now : existing.exchangeReturnUpdatedAt,
        specialReviewStatus: nextSpecStatus,
        specialReviewNote: nextSpecNote,
        specialReviewUpdatedAt:
          specStatusIn.provided || raw.specialReviewNote !== undefined || categoryChanged
            ? now
            : existing.specialReviewUpdatedAt,
        warehouseInspectionStatus: nextWhStatus,
        warehouseInspectedAt: nextWhAt,
        warehouseIssueTags: nextWhTags,
        warehouseMemo: nextWhMemo,
        restockEligible: nextRestockEligible,
        siteProcessStatus: nextSiteStatus,
        siteProcessedAt: nextSiteAt,
        siteProcessNote: nextSiteNote,
        sabangnetClaimStatus: nextSabangClaimStatus,
        sabangnetClaimProcessedAt: nextSabangClaimAt,
        restockStatus: nextRestockStatus,
        cancelFollowupNote: nextNote,
        cancelFollowupUpdatedBy: updatedBy,
        cancelFollowupUpdatedAt: now,
        snapshot: { ...existingSnap, items: updatedItemsSnap },
        updatedAt: now,
      })
      .where(eq(cancelledWaybillRecalls.id, existing.id))
      .returning()

    // Side effects on category switch
    if (categoryChanged && nextCategory === 'unshipped_soldout') {
      try {
        const ids = await enqueueUnshippedReprintRows({
          workspaceUserId,
          actorUserId,
          actorLabel: updatedBy,
          entries: [
            {
              originType: 'soldout_unshipped',
              orderId: nextOrderId,
              marketplaceId: nextMarketplaceId ?? 'external',
              marketplaceOrderId: nextMarketplaceOrderId ?? existing.normalizedTrackingNumber,
              discardedTrackingNumber: existing.trackingNumber,
              orderedAt: now,
              items: updatedItemsSnap.map((it) => ({
                sku: it.sku,
                productName: it.productName,
                optionName: it.optionName,
                quantity: it.quantity,
              })),
              memo: nextClassReason ?? '품절미발송 재분류 연동',
            },
          ],
        })
        enqueuedForReprint += ids.length
      } catch (error) {
        if (!isOptionalTableMissingError(error)) throw error
      }
    } else if (categoryChanged && resolveEffectiveOfficeCategory(existing) === 'unshipped_soldout') {
      try {
        await db
          .update(unshippedReprintQueue)
          .set({
            status: 'cancelled_excluded',
            cancelledExcludedAt: now,
            memo: `유형 변경(${OFFICE_RECALL_CATEGORY_LABELS[nextCategory]})으로 재출력 제외`,
            updatedAt: now,
          })
          .where(
            and(
              eq(unshippedReprintQueue.userId, workspaceUserId),
              eq(unshippedReprintQueue.normalizedDiscardedTrackingNumber, existing.normalizedTrackingNumber),
              inArray(unshippedReprintQueue.status, ['awaiting_inbound_reprint', 'ready_for_reprint']),
            ),
          )
      } catch (error) {
        if (!isOptionalTableMissingError(error)) throw error
      }
    }

    // Sync linked unshipped cancel-requested SaaS order when mallCancelStatus transitions to 'completed'
    if (nextMallStatus === 'completed' && nextOrderId && UUID_RE.test(nextOrderId)) {
      const [ord] = await db
        .select({ id: orders.id, status: orders.status })
        .from(orders)
        .where(and(eq(orders.id, nextOrderId), eq(orders.userId, workspaceUserId)))
        .limit(1)
      if (ord && !SHIPPED_ORDER_STATUSES.has(ord.status) && ord.status !== 'cancelled') {
        await db
          .update(orders)
          .set({
            status: 'cancelled',
            previousStatus: ord.status,
            marketplaceStatus: '취소완료',
            marketplaceCollectionStatus: 'cancelled',
            updatedAt: now,
          })
          .where(and(eq(orders.id, ord.id), eq(orders.userId, workspaceUserId)))
        syncedCancelledOrders += 1
      }
    }

    // Optional webhook re-notification on manual UI reclassification
    const shouldNotifyWebhook =
      !isBot && categoryChanged && raw.notifyWebhook !== false
    if (shouldNotifyWebhook) {
      await dispatchOfficeScanWebhook({
        row: saved,
        category: nextCategory,
        subReason: nextSubReason ?? 'manual_reclassify',
        classificationReason: nextClassReason ?? OFFICE_RECALL_CATEGORY_LABELS[nextCategory],
        items: updatedItemsSnap,
        cancelledOrders:
          nextMarketplaceId || nextMarketplaceOrderId || nextOrderId
            ? [
                {
                  marketplaceId: nextMarketplaceId ?? 'external',
                  marketplaceOrderId: nextMarketplaceOrderId,
                  orderId: nextOrderId,
                },
              ]
            : [],
        remainingNormalItems: [],
        recalledAtIso: (saved.recalledAt ?? now).toISOString(),
      })
    }

    updatedCount += 1
    results.push({
      index,
      id: saved.id,
      trackingNumber: saved.trackingNumber,
      status: 'updated',
      reasonCode: 'UPDATED_OFFICE_RECALL',
      message: '회수송장 정보를 갱신했습니다.',
      item: serializeOfficeRecallRow(saved),
    })
  }

  return {
    ok: errors === 0,
    dryRun,
    summary: {
      received: rawItems.length,
      updated: updatedCount,
      wouldUpdate: wouldUpdateCount,
      notFound: notFoundCount,
      enqueuedForReprint,
      syncedCancelledOrders,
      errors,
    },
    results,
  }
}

/**
 * Generates multi-sheet Excel (.xlsx) workbook for Office Recall Hub (ZERO PII!).
 */
export async function generateOfficeRecallsWorkbook(items: OfficeRecallHubItem[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Funtastic SaaS'
  wb.created = new Date()

  const sheets: Array<{ name: string; rows: OfficeRecallHubItem[] }> = [
    { name: '전체_회수폐기', rows: items.filter((i) => i.recallStatus === 'recalled_and_discarded') },
    {
      name: '취소_처리현황',
      rows: items.filter((i) => i.recallStatus === 'recalled_and_discarded' && i.category === 'cancel'),
    },
    {
      name: '품절미발송_기록부',
      rows: items.filter((i) => i.recallStatus === 'recalled_and_discarded' && i.category === 'unshipped_soldout'),
    },
    {
      name: '교환반품_검수',
      rows: items.filter((i) => i.recallStatus === 'recalled_and_discarded' && i.category === 'exchange_return'),
    },
    {
      name: '특이건_점검',
      rows: items.filter((i) => i.recallStatus === 'recalled_and_discarded' && i.category === 'special_review'),
    },
    { name: '물류_미회수대기', rows: items.filter((i) => i.recallStatus === 'pending') },
  ]

  const formatKst = (iso: string | null) => {
    if (!iso) return ''
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    return new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d)
  }

  for (const spec of sheets) {
    const ws = wb.addWorksheet(spec.name)
    ws.columns = [
      { header: '시각(KST)', key: 'ts', width: 18 },
      { header: '상태', key: 'status', width: 12 },
      { header: '운송장번호', key: 'tracking', width: 18 },
      { header: '분류', key: 'category', width: 12 },
      { header: '판매처', key: 'marketplace', width: 14 },
      { header: '쇼핑몰주문번호', key: 'orderId', width: 24 },
      { header: '사방넷번호', key: 'sabangnetId', width: 18 },
      { header: 'SKU', key: 'sku', width: 16 },
      { header: '상품명', key: 'productName', width: 32 },
      { header: '옵션', key: 'optionName', width: 18 },
      { header: '수량', key: 'qty', width: 8 },
      { header: '판정사유', key: 'reason', width: 36 },
      { header: '입고예정일', key: 'eta', width: 13 },
      { header: '후속처리상태', key: 'followup', width: 38 },
      { header: '메모/비고', key: 'note', width: 30 },
    ]

    ws.getRow(1).font = { bold: true }

    for (const item of spec.rows) {
      const firstItem = item.items[0]
      const followupText =
        item.category === 'cancel'
          ? `쇼핑몰:${item.mallCancelStatus} / 사방넷:${item.sabangnetCancelStatus} / CJ:${item.cjCancelStatus}`
          : item.category === 'unshipped_soldout'
            ? `재출력:${item.reprintStatus ?? 'awaiting_inbound_reprint'}`
            : item.category === 'exchange_return'
              ? `물류검수:${item.warehouseInspectionStatus} / 사이트:${item.siteProcessStatus} / 사방넷:${item.sabangnetClaimStatus}`
              : `총괄봇점검:${item.specialReviewStatus}`

      ws.addRow({
        ts: formatKst(item.recalledAt ?? item.registeredAt ?? item.updatedAt),
        status: item.recallStatus === 'recalled_and_discarded' ? '폐기완료' : '미회수',
        tracking: item.trackingNumber,
        category: item.categoryLabel,
        marketplace: item.marketplaceName,
        orderId: item.marketplaceOrderId ?? '',
        sabangnetId: item.sabangnetOrderId ?? '',
        sku: firstItem?.sku ?? '',
        productName: firstItem?.productName ?? '',
        optionName: firstItem?.optionName ?? '',
        qty: firstItem?.quantity ?? '',
        reason: item.classificationReason,
        eta: item.matchedInboundDate ?? '',
        followup: followupText,
        note: item.specialReviewNote ?? item.warehouseMemo ?? item.siteProcessNote ?? item.cancelFollowupNote ?? '',
      })
    }
  }

  const rawBuf = await wb.xlsx.writeBuffer()
  return Buffer.from(rawBuf)
}
