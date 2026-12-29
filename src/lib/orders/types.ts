/**
 * Order domain types and business rules.
 *
 * Defines the order status workflow, Korean labels,
 * valid transitions, and filter interfaces for queries.
 */

export type OrderStatus =
  | 'new'
  | 'confirmed'
  | 'preparing'
  | 'ready'
  | 'shipped'
  | 'delivering'
  | 'delivered'
  | 'cancelled'

export type ClaimType = 'cancel' | 'return' | 'exchange'

export type ClaimStatus = 'requested' | 'processing' | 'completed' | 'rejected' | 'withdrawn'

export type MarketplaceCollectionStatus =
  | 'new'
  | 'ready'
  | 'shipping'
  | 'delivered'
  | 'cancelled'
  | 'claim'
  | 'unknown'

/** Korean labels for order statuses (per D-07) */
export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  new: '신규',
  confirmed: '확인',
  preparing: '출고대기',
  ready: '출고준비',
  shipped: '출고완료',
  delivering: '배송중',
  delivered: '배송완료',
  cancelled: '취소',
}

/**
 * Valid status transitions per D-07.
 * Terminal statuses (delivered, cancelled) have no valid next states.
 */
export const VALID_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  new: ['confirmed', 'cancelled'],
  confirmed: ['preparing', 'cancelled'],
  preparing: ['ready', 'cancelled'],
  ready: ['shipped', 'cancelled'],
  shipped: ['delivering', 'cancelled'],
  delivering: ['delivered'],
  delivered: [],
  cancelled: [],
}

/** Check if a status transition is valid */
export function isValidTransition(from: OrderStatus, to: OrderStatus): boolean {
  return VALID_TRANSITIONS[from]?.includes(to) ?? false
}

export type MappingStatus = 'mapped' | 'partial' | 'unmapped'

export type OrderSearchField =
  | 'all'
  | 'buyerName'
  | 'recipientName'
  | 'marketplaceOrderId'
  | 'internalNo'
  | 'sku'
  | 'marketplaceProductCode'
  | 'collectedProductName'
  | 'confirmedProductName'
  | 'recipientPhone'
  | 'recipientPhone2'
  | 'buyerPhone'
  | 'buyerPhone2'
  | 'trackingNumber'
  | 'logisticsMessage'

export type OrderDateField = 'orderedAt' | 'collectedAt' | 'shippedAt'

export type ScanFilter = 'scanned' | 'unscanned'
export type ScanResultFilter = 'ok' | 'duplicate' | 'not_found'

/** 주문 처리 단계 (워크플로우) */
export type OrderStage =
  | 'prep'        // 출고 준비 (매핑 필요 ∪ 확정 대기) — 매핑 먼저, 그 다음 몰 통보
  | 'mapping'     // 매핑 필요 (prep의 하위)
  | 'confirm'     // 확정 대기 (prep의 하위, 신규 + 매핑완료)
  | 'invoice'     // 송장 발급 (주문확인, 송장 없음)
  | 'shipping'    // 출고 대기 (출고대기/준비중, 송장 있음)
  | 'done'        // 완료 (출고/배송중/배송완료)

/** Filter interface for order listing queries */
export interface OrderFilters {
  page?: number
  pageSize?: number
  /** Scope to a specific user — REQUIRED for production queries (security + perf). */
  userId?: string
  status?: OrderStatus
  statuses?: OrderStatus[]
  marketplace?: string
  marketplaces?: string[]
  carrierId?: string
  search?: string
  searchField?: OrderSearchField
  /**
   * Internal query helper: SKU candidates resolved from confirmed product names.
   * Includes exact internal SKUs and base SKU prefixes for imported marketplace rows.
   */
  confirmedProductSearchSkus?: string[]
  dateField?: OrderDateField
  scan?: ScanFilter
  scanResult?: ScanResultFilter
  dateFrom?: string
  dateTo?: string
  sort?: string
  order?: 'asc' | 'desc'
  claimType?: ClaimType
  mapping?: 'mapped' | 'unmapped' | 'all'
  /**
   * 자동 보관 분류.
   * mapping: 사방넷 검수에서 확정 반영되어 mappedAt 이 찍힌 주문만 조회.
   * all: 보관 여부와 무관하게 조회.
   * undefined: 기본 주문관리에서는 자동 보관 주문을 숨긴다.
   */
  archive?: 'mapping' | 'all'
  orderSource?: 'saas' | 'sabangnet'
  stage?: OrderStage
  /** Filter to only held (미발송) orders */
  isHeld?: boolean
  /** Exclude held (미발송) orders from status/claim tabs so one order appears in one status bucket. */
  excludeHeld?: boolean
  /**
   * Phase 8 — 취소 탭 통합 필터.
   * true → orders.status='cancelled' OR claims.claimType='cancel' (distinct)
   */
  cancelTab?: boolean
  /**
   * 신규 매핑 작업 탭용 필터.
   * true → 클레임 레코드가 있거나 마켓 원상태가 취소/반품/교환인 주문 제외.
   */
  excludeClaimLikeOrders?: boolean
  /**
   * 사은품(order_items.fulfillment_code = 'gift')이 1건 이상 포함된 주문만 조회.
   */
  hasGift?: boolean
  /**
   * Expensive enrichment for inline mapping display. Keep false for fast tab switches.
   */
  includeMappingDetails?: boolean
  /**
   * Expensive per-item stock lookup. Keep false for fast order list tab switches.
   */
  includeStock?: boolean
}

/**
 * Phase 8 — Dashboard 9탭 + claim 카운트 stats.
 * status counts (7) + claim counts (3) + cancelTabCount (distinct OR).
 */
export interface OrderStats {
  // status counts (orders.status)
  new: number
  confirmed: number
  preparing: number
  ready: number
  shipped: number
  delivering: number
  delivered: number
  cancelled: number
  // claim counts — DISTINCT order_id per claimType
  claimCancel: number
  claimExchange: number
  claimReturn: number
  /**
   * 취소 탭 통합 카운트 — DISTINCT order_id WHERE
   * orders.status='cancelled' OR claims.claimType='cancel'.
   * 단일 SQL로 정확 계산. (B-3)
   */
  cancelTabCount: number
  // legacy/aux fields (backward compat for older callers)
  total?: number
  /** legacy alias for claimCancel — kept for transitional callers; prefer claimCancel */
  cancel?: number
  /** legacy alias for claimReturn — kept for transitional callers */
  return?: number
  /** legacy alias for claimExchange — kept for transitional callers */
  exchange?: number
  /** count of orders.is_held=true */
  held?: number
  /** legacy alias for `new` (avoid TS reserved-word collision in older callers) */
  newCount?: number
}

/**
 * Phase 8 — Order list row returned by getOrders.
 * Wraps the orders schema with computed fields (claim summary, shipment, mapping status,
 * inquiry indicator) and a normalized items[] (with displayName + shippingCost).
 */
export interface OrderListItem {
  id: string
  marketplaceId: string
  marketplaceOrderId: string
  marketplaceCollectionStatus?: MarketplaceCollectionStatus | null
  buyerName: string
  buyerPhone?: string | null
  recipientName?: string | null
  recipientPhone?: string | null
  status: OrderStatus
  orderedAt: Date | string
  collectedAt?: Date | string | null
  totalAmount: string
  isHeld: boolean
  holdReason?: string | null
  logisticsMessage?: string | null
  /** Phase 8 — 마켓에서 수집된 배송구분 (prepaid|cod|free|unknown) */
  shippingType: string | null
  /** Phase 8 — 마켓에서 수집된 배송비 (KRW, numeric => string) */
  shippingFee: string | null
  claimType?: ClaimType | null
  claimId?: string | null
  claimStatus?: ClaimStatus | null
  claimReason?: string | null
  invoiceStatus?: string | null
  trackingNumber?: string | null
  carrierName?: string | null
  mappingStatus?: MappingStatus
  shipmentGroupId?: string | null
  shipmentGroupKey?: string | null
  /** Phase 8 — 이 주문에 마켓 문의가 1건 이상 존재하는가 */
  hasInquiries: boolean
  items: Array<{
    id: string
    marketplaceItemId: string | null
    productName: string
    /** Phase 8 — product_name_mappings.display_name (매핑 없을 때 null → fallback to productName) */
    displayName: string | null
    /** 출고 잠금/매핑 기준 확정 내부 옵션명 */
    displayOptionName?: string | null
    /** 출고완료 스냅샷 잠금 시각 */
    lockedAt?: Date | string | null
    optionText: string | null
    quantity: number
    sku: string | null
    fulfillmentCode?: string | null
    giftRuleName?: string | null
    /** Phase 8 — products.shipping_cost (SaaS 등록 원가, NULL 가능) */
    shippingCost: string | null
  }>
}
