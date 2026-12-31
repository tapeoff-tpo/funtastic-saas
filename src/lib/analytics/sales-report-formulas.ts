/**
 * Exact 19-sheet NAS 매출정리 formula engine.
 *
 * Reproduces Excel `매출보고`, `매출기준 몰내림`, `매출기여도 계산기`,
 * `사이트 수수료 정보`, and `택배박스 비용 정보` cell-for-cell:
 *
 * 1. Confirmed Sales (G) = C (일반) + D (상시행사) + E (행사) + F (배송비+)
 * 2. Remaining Expected Sales (H):
 *    - Special settlement/one-off malls (`쿠팡 로켓배송(신)`, `대량구매`, `11번가 슈팅배송`, `네이버 풀필먼트`):
 *      Uses explicit `★특수몰 매출!H` override (default 0).
 *    - Regular malls: (C + D + F) / progressDays * (monthTotalDays - progressDays).
 * 3. Expected Settlement (L) = G - K (플랫폼 수수료).
 * 4. VAT & Gross Profit (R, S):
 *    - Standard mall:
 *      AI (기타 매입부가세) = (K + P + Q) / 11
 *      AJ (제품원가 매입부가세) = M / 11 (or explicit from ★출고완료DB!AI)
 *      AK (매출부가세) = G / 11
 *      N (부가세) = AK - AJ
 *      R (매출 총 이익금) = G - M - K - P - AK - Q + AJ + AI
 *    - Toss Shopping (`토스쇼핑` R65 special Excel rule):
 *      AJ = M / 11
 *      AK = ((G - K) / 11) - AJ
 *      N = AJ + AK
 *      R = G - M - K - P - AJ - AK - Q
 *    - S (매출 총 이익률) = G > 0 ? R / G : 0
 * 5. Excl-Shipping Margin (T, U, V):
 *    - T = C + D + E - K
 *    - U = T - M - (T / 11)
 *    - V = (C + D + E) > 0 ? U / (C + D + E) : 0
 * 6. B2C Sub Total Exclusion:
 *    - `떠리몰` is kept visible in rows but excluded from B2C Sub Total (matching R80 `SUM(...) - SUMIFS(..., "떠리몰")`).
 * 7. Contribution Grades (`매출기여도 계산기` K4:L9):
 *    - S >= 0.0038, A >= 0.00191, B >= 0.00121, C >= 0.00066, D >= 0.000001, F = 0.
 */

import type {
  ContributionGrade,
  MarginAlertLevel,
  SalesChannelGroup,
  SalesChannelShippingAlert,
  SalesEntitySummaryItem,
  SalesGroupSubtotal,
  SalesOwnerEntityKey,
  SalesReportChannelRowInput,
  SalesShippingPnlMetrics,
} from './sales-report-types'

export const SPECIAL_PROJECTION_EXEMPT_SITES = new Set([
  '쿠팡 로켓배송(신)',
  '대량구매',
  '대량구매 합계',
  '11번가 슈팅배송',
  '네이버 풀필먼트',
])

export const EXCLUDED_SUBTOTAL_SITES = new Set(['떠리몰'])

/**
 * Learned fee rates from Excel `사이트 수수료 정보` sheet (as decimal, e.g., 0.04 = 4%).
 */
export const LEARNED_SITE_FEE_RATES: Record<string, number> = {
  '펀타스틱 B2B': 0.04,
  '펀타스틱 퍼스트몰': 0,
  '도매꾹': 0.0803,
  '온채널': 0,
  '오너클랜': 0.04,
  '도매의신': 0,
  'funN': 0,
  '투비즈온': 0,
  '도매창고': 0,
  '스페셜오퍼': 0,
  '바나나B2B': 0.1,
  '쿠팡 로켓배송(신)': 0,
  '스마일배송': 0,
  '스마일배송(옥션,지마켓)': 0,
  '네이버 풀필먼트': 0,
  '11번가 슈팅배송': 0,
  '대량구매': 0,
  '대량구매 합계': 0,
  '스마트스토어': 0.06,
  'ESM옥션': 0.08,
  '옥션': 0.08,
  'ESM지마켓': 0.13,
  '지마켓': 0.13,
  '11번가': 0.13,
  '쿠팡': 0.11,
  'SSG.COM': 0.25,
  '현대홈쇼핑(3)': 0.25,
  'NS홈쇼핑(신)': 0.25,
  'GS shop': 0.25,
  'CJ온스타일': 0.2,
  '문고리닷컴(신)': 0.15,
  '인테리어T': 0.15,
  '만개의레시피': 0.25,
  '만개스토어': 0.25,
  '에이블리': 0.165,
  '1300K': 0.25,
  '올웨이즈': 0.04,
  '텐바이텐': 0.25,
  '오늘의집': 0.2,
  '집꾸미기': 0.15,
  '집꾸미기(3)': 0.15,
  '카카오톡선물하기': 0.2,
  '카카오스타일 (지그재그, 포스티)': 0.22,
  '카카오톡스토어': 0.04,
  '카카오톡스토어_프로모션': 0.04,
  '티몬': 0.15,
  '티몬(tapeoff)': 0.15,
  '위메프(신)': 0.11,
  '원룸만들기': 0.2,
  '와디즈': 0.08,
  '떠리몰': 0.1,
  '일오삼공': 0.04,
  '리르콤마': 0,
  '집정리(카페24)': 0.04,
  '토스쇼핑': 0.08,
  '인터파크': 0.13,
  '브랜디': 0.25,
  'LG패션': 0.25,
  '롯데온': 0.25,
  '아트박스(신)': 0.25,
  '원어데이_프로모션': 0.15,
}

/**
 * Learned box cost table from Excel `택배박스 비용 정보` (col H: 개당 박스 원가).
 */
export const LEARNED_BOX_COSTS_KRW: Record<string, number> = {
  '1호': 76,
  '2호': 113.3,
  '3호': 160,
  '4호': 160,
  '5호': 200,
  '6호': 290,
  '7호': 360,
  '8호': 440,
  '9호': 720,
  '70호': 477.5,
  '120호': 538.5714,
  '소': 810,
  '중': 960,
  '대': 1520,
  '특대': 2233,
  '도어짐': 440,
  '비닐1호': 19.0488,
  '비닐2호': 26.6483,
  '비닐3호': 41.8944,
  '비닐3호(Air)': 41.8944,
  '비닐4호': 65,
}

export const DEFAULT_CJ_SHIPPING_COST_KRW = 1950
export const DEFAULT_AVG_BOX_COST_KRW = 80

export interface MarketplaceChannelMapping {
  channelGroup: SalesChannelGroup
  salesTypeLabel: string
  siteName: string
  mallName: string
  feeRate: number
  excludedFromSubtotal?: boolean
}

/**
 * Maps SaaS `orders.marketplace_id` to canonical 19-sheet Excel channel metadata.
 */
export const SAAS_MARKETPLACE_CHANNEL_MAP: Record<string, MarketplaceChannelMapping> = {
  'funtastic-b2b': {
    channelGroup: 'B2B',
    salesTypeLabel: 'B2B',
    siteName: '펀타스틱 B2B',
    mallName: '펀타스틱 B2B',
    feeRate: 0.04,
  },
  domeggook: {
    channelGroup: 'B2B',
    salesTypeLabel: 'B2B',
    siteName: '도매꾹',
    mallName: '도매꾹',
    feeRate: 0.0803,
  },
  onchannel: {
    channelGroup: 'B2B',
    salesTypeLabel: 'B2B',
    siteName: '온채널',
    mallName: '온채널',
    feeRate: 0,
  },
  ownerclan: {
    channelGroup: 'B2B',
    salesTypeLabel: 'B2B',
    siteName: '오너클랜',
    mallName: '오너클랜',
    feeRate: 0.04,
  },
  'banana-b2b': {
    channelGroup: 'B2B',
    salesTypeLabel: 'B2B',
    siteName: '바나나B2B',
    mallName: '바나나B2B',
    feeRate: 0.1,
  },
  domesin: {
    channelGroup: 'B2B',
    salesTypeLabel: 'B2B',
    siteName: '도매의신',
    mallName: '도매의신',
    feeRate: 0,
  },
  tobizon: {
    channelGroup: 'B2B',
    salesTypeLabel: 'B2B',
    siteName: '투비즈온',
    mallName: '투비즈온',
    feeRate: 0,
  },
  domechango: {
    channelGroup: 'B2B',
    salesTypeLabel: 'B2B',
    siteName: '도매창고',
    mallName: '도매창고',
    feeRate: 0,
  },
  specialoffer: {
    channelGroup: 'B2B',
    salesTypeLabel: 'B2B',
    siteName: '스페셜오퍼',
    mallName: '스페셜오퍼',
    feeRate: 0,
  },
  'coupang-rocket': {
    channelGroup: 'SPECIAL',
    salesTypeLabel: '특수몰',
    siteName: '쿠팡 로켓배송(신)',
    mallName: '쿠팡 로켓배송(신)',
    feeRate: 0,
  },
  bulk: {
    channelGroup: 'SPECIAL',
    salesTypeLabel: '특수몰',
    siteName: '대량구매',
    mallName: '대량구매 합계',
    feeRate: 0,
  },
  naver: {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: '스마트스토어',
    mallName: '스마트스토어',
    feeRate: 0.06,
  },
  coupang: {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: '쿠팡',
    mallName: '쿠팡',
    feeRate: 0.11,
  },
  ohouse: {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: '오늘의집',
    mallName: '오늘의집',
    feeRate: 0.2,
  },
  cjonestyle: {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: 'CJ온스타일',
    mallName: 'CJ온스타일',
    feeRate: 0.2,
  },
  ssgmall: {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: 'SSG.COM',
    mallName: 'SSG.COM',
    feeRate: 0.25,
  },
  'toss-shopping': {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: '토스쇼핑',
    mallName: '토스쇼핑',
    feeRate: 0.08,
  },
  ably: {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: '에이블리',
    mallName: '에이블리',
    feeRate: 0.165,
  },
  '10x10': {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: '텐바이텐',
    mallName: '텐바이텐',
    feeRate: 0.25,
  },
  'kakao-gift': {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: '카카오톡선물하기',
    mallName: '카카오톡선물하기',
    feeRate: 0.2,
  },
  'kakao-store': {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: '카카오톡스토어_프로모션',
    mallName: '카카오톡스토어',
    feeRate: 0.04,
  },
  zigzag: {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: '카카오스타일 (지그재그, 포스티)',
    mallName: '카카오스타일 (지그재그, 포스티)',
    feeRate: 0.22,
  },
  'hyundai-hmall': {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: '현대홈쇼핑(3)',
    mallName: '현대홈쇼핑(3)',
    feeRate: 0.25,
  },
  'gs-shop': {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: 'GS shop',
    mallName: 'GS shop',
    feeRate: 0.25,
  },
  'ns-mall': {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: 'NS홈쇼핑(신)',
    mallName: 'NS홈쇼핑(신)',
    feeRate: 0.25,
  },
  gmarket: {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: '지마켓',
    mallName: 'ESM지마켓',
    feeRate: 0.13,
  },
  auction: {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: '옥션',
    mallName: 'ESM옥션',
    feeRate: 0.08,
  },
  '11st': {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: '11번가',
    mallName: '11번가',
    feeRate: 0.13,
  },
  always: {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: '올웨이즈',
    mallName: '올웨이즈',
    feeRate: 0.04,
  },
  thirtymall: {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: '떠리몰',
    mallName: '떠리몰',
    feeRate: 0.1,
    excludedFromSubtotal: true,
  },
  oneroommake: {
    channelGroup: 'B2C',
    salesTypeLabel: '입점몰',
    siteName: '원룸만들기',
    mallName: '원룸만들기',
    feeRate: 0.2,
  },
}

export function roundNum(value: number, decimals = 4): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** decimals
  return Math.round(value * factor) / factor
}

export function safeDiv(numerator: number, denominator: number): number {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
    return 0
  }
  return numerator / denominator
}

export function isTossShoppingSite(siteName: string, mallName?: string | null): boolean {
  const s = `${siteName} ${mallName ?? ''}`
  return s.includes('토스쇼핑') || s.includes('toss')
}

export function resolveChannelGroup(salesTypeLabel: string, siteName: string): SalesChannelGroup {
  const t = salesTypeLabel.trim()
  if (t === 'B2B' || t.includes('도매')) return 'B2B'
  if (t === '특수몰' || SPECIAL_PROJECTION_EXEMPT_SITES.has(siteName.trim()) || siteName.includes('스마일배송')) {
    return 'SPECIAL'
  }
  return 'B2C'
}

export interface ChannelMetricCalculationInput {
  siteName: string
  mallName?: string | null
  generalSalesKrw: number
  alwaysEventSalesKrw: number
  eventSalesKrw: number
  paidShippingKrw: number
  feeRate: number | null
  platformFeeKrw?: number | null
  productCostKrw: number
  parcelCount: number
  actualShippingCostKrw: number
  boxCostKrw: number
  progressDays: number
  monthTotalDays: number
  specialExpectedRemainingOverride?: number | null
  explicitPurchaseCostVatKrw?: number | null
  useTossVatFormula?: boolean
}

export interface ChannelMetricCalculationResult {
  confirmedSalesKrw: number
  expectedRemainingSalesKrw: number
  projectedMonthSalesKrw: number
  platformFeeKrw: number
  expectedSettlementKrw: number
  otherInputVatKrw: number
  purchaseCostVatKrw: number
  salesVatKrw: number
  vatNetKrw: number
  grossProfitKrw: number
  grossProfitRate: number
  netSalesExclShippingKrw: number
  profitExclShippingKrw: number
  profitRateExclShipping: number
}

/**
 * Exact 19-sheet Excel formula calculation for one platform/site row.
 */
export function calculateChannelRowMetrics(
  input: ChannelMetricCalculationInput,
): ChannelMetricCalculationResult {
  const C = input.generalSalesKrw || 0
  const D = input.alwaysEventSalesKrw || 0
  const E = input.eventSalesKrw || 0
  const F = input.paidShippingKrw || 0
  const G = C + D + E + F

  // H: Expected remaining sales in month
  const remainingDays = Math.max(0, input.monthTotalDays - input.progressDays)
  const isSpecialExempt = SPECIAL_PROJECTION_EXEMPT_SITES.has(input.siteName.trim())
  let H = 0
  if (isSpecialExempt) {
    H = input.specialExpectedRemainingOverride ?? 0
  } else if (input.progressDays > 0 && remainingDays > 0) {
    H = ((C + D + F) / input.progressDays) * remainingDays
  }
  const I = G + H

  // K: Platform fee
  const feeRate = input.feeRate ?? 0
  const K =
    input.platformFeeKrw !== undefined && input.platformFeeKrw !== null
      ? input.platformFeeKrw
      : G * feeRate

  // L: Expected settlement
  const L = G - K

  // M, P, Q
  const M = input.productCostKrw || 0
  const P = input.actualShippingCostKrw || 0
  const Q = input.boxCostKrw || 0

  // VAT & Gross Profit (R, S)
  const isToss =
    input.useTossVatFormula ?? isTossShoppingSite(input.siteName, input.mallName)
  const AJ =
    input.explicitPurchaseCostVatKrw !== undefined && input.explicitPurchaseCostVatKrw !== null
      ? input.explicitPurchaseCostVatKrw
      : M / 11

  let AI = (K + P + Q) / 11
  let AK = G / 11
  let N = AK - AJ
  let R = G - M - K - P - AK - Q + AJ + AI

  if (isToss) {
    // Exact Excel R65 (토스쇼핑):
    // AK65 = ((G65 - K65) / 11) - AJ65
    // N65 = AJ65 + AK65
    // R65 = G65 - M65 - K65 - P65 - AJ65 - AK65 - Q65
    AI = 0
    AK = (G - K) / 11 - AJ
    N = AJ + AK
    R = G - M - K - P - AJ - AK - Q
  }

  const S = safeDiv(R, G)

  // T, U, V (Shipping-excluded sales, profit, profit rate)
  const salesExclShipping = C + D + E
  const T = salesExclShipping - K
  const U = T - M - T / 11
  const V = safeDiv(U, salesExclShipping)

  return {
    confirmedSalesKrw: roundNum(G, 4),
    expectedRemainingSalesKrw: roundNum(H, 4),
    projectedMonthSalesKrw: roundNum(I, 4),
    platformFeeKrw: roundNum(K, 4),
    expectedSettlementKrw: roundNum(L, 4),
    otherInputVatKrw: roundNum(AI, 4),
    purchaseCostVatKrw: roundNum(AJ, 4),
    salesVatKrw: roundNum(AK, 4),
    vatNetKrw: roundNum(N, 4),
    grossProfitKrw: roundNum(R, 4),
    grossProfitRate: roundNum(S, 6),
    netSalesExclShippingKrw: roundNum(T, 4),
    profitExclShippingKrw: roundNum(U, 4),
    profitRateExclShipping: roundNum(V, 6),
  }
}

/**
 * Computes B2B, SPECIAL, B2C subtotals and Grand Total using exact Excel rules
 * (respecting `excludedFromSubtotal`, e.g., 떠리몰 in B2C).
 */
export function computeGroupSubtotalsAndTotal(channels: SalesReportChannelRowInput[]): {
  groupSubtotals: Record<SalesChannelGroup, SalesGroupSubtotal>
  grandTotal: SalesGroupSubtotal
} {
  const labels: Record<SalesChannelGroup | 'TOTAL', string> = {
    B2B: 'B2B 도매',
    SPECIAL: '특수몰',
    B2C: 'B2C 오픈마켓·종합몰',
    TOTAL: '전체 합계',
  }

  const init = (group: SalesChannelGroup | 'TOTAL'): SalesGroupSubtotal => ({
    group,
    label: labels[group],
    generalSalesKrw: 0,
    alwaysEventSalesKrw: 0,
    eventSalesKrw: 0,
    paidShippingKrw: 0,
    confirmedSalesKrw: 0,
    expectedRemainingSalesKrw: 0,
    projectedMonthSalesKrw: 0,
    platformFeeKrw: 0,
    expectedSettlementKrw: 0,
    productCostKrw: 0,
    vatNetKrw: 0,
    parcelCount: 0,
    actualShippingCostKrw: 0,
    boxCostKrw: 0,
    grossProfitKrw: 0,
    grossProfitRate: 0,
    netSalesExclShippingKrw: 0,
    profitExclShippingKrw: 0,
    profitRateExclShipping: 0,
    salesShare: 0,
    profitShare: 0,
    orderCount: 0,
  })

  const groupSubtotals: Record<SalesChannelGroup, SalesGroupSubtotal> = {
    B2B: init('B2B'),
    SPECIAL: init('SPECIAL'),
    B2C: init('B2C'),
  }

  for (const row of channels) {
    if (row.excludedFromSubtotal) continue
    const bucket = groupSubtotals[row.channelGroup]
    if (!bucket) continue
    bucket.generalSalesKrw += row.generalSalesKrw
    bucket.alwaysEventSalesKrw += row.alwaysEventSalesKrw
    bucket.eventSalesKrw += row.eventSalesKrw
    bucket.paidShippingKrw += row.paidShippingKrw
    bucket.confirmedSalesKrw += row.confirmedSalesKrw
    bucket.expectedRemainingSalesKrw += row.expectedRemainingSalesKrw
    bucket.projectedMonthSalesKrw += row.projectedMonthSalesKrw
    bucket.platformFeeKrw += row.platformFeeKrw
    bucket.expectedSettlementKrw += row.expectedSettlementKrw
    bucket.productCostKrw += row.productCostKrw
    bucket.vatNetKrw += row.vatNetKrw
    bucket.parcelCount += row.parcelCount
    bucket.actualShippingCostKrw += row.actualShippingCostKrw
    bucket.boxCostKrw += row.boxCostKrw
    bucket.grossProfitKrw += row.grossProfitKrw
    bucket.netSalesExclShippingKrw += row.netSalesExclShippingKrw
    bucket.profitExclShippingKrw += row.profitExclShippingKrw
    bucket.orderCount += row.orderCount ?? 0
  }

  const grandTotal = init('TOTAL')
  for (const g of ['B2B', 'SPECIAL', 'B2C'] as const) {
    const sub = groupSubtotals[g]
    sub.grossProfitRate = roundNum(safeDiv(sub.grossProfitKrw, sub.confirmedSalesKrw), 6)
    const subExclShipSales = sub.generalSalesKrw + sub.alwaysEventSalesKrw + sub.eventSalesKrw
    sub.profitRateExclShipping = roundNum(safeDiv(sub.profitExclShippingKrw, subExclShipSales), 6)

    grandTotal.generalSalesKrw += sub.generalSalesKrw
    grandTotal.alwaysEventSalesKrw += sub.alwaysEventSalesKrw
    grandTotal.eventSalesKrw += sub.eventSalesKrw
    grandTotal.paidShippingKrw += sub.paidShippingKrw
    grandTotal.confirmedSalesKrw += sub.confirmedSalesKrw
    grandTotal.expectedRemainingSalesKrw += sub.expectedRemainingSalesKrw
    grandTotal.projectedMonthSalesKrw += sub.projectedMonthSalesKrw
    grandTotal.platformFeeKrw += sub.platformFeeKrw
    grandTotal.expectedSettlementKrw += sub.expectedSettlementKrw
    grandTotal.productCostKrw += sub.productCostKrw
    grandTotal.vatNetKrw += sub.vatNetKrw
    grandTotal.parcelCount += sub.parcelCount
    grandTotal.actualShippingCostKrw += sub.actualShippingCostKrw
    grandTotal.boxCostKrw += sub.boxCostKrw
    grandTotal.grossProfitKrw += sub.grossProfitKrw
    grandTotal.profitExclShippingKrw += sub.profitExclShippingKrw
    grandTotal.orderCount += sub.orderCount
  }

  // Exact Excel T81 = C81 + D81 + E81 - K81, V81 = U81 / (C81 + D81 + E81)
  const grandExclShipSales =
    grandTotal.generalSalesKrw + grandTotal.alwaysEventSalesKrw + grandTotal.eventSalesKrw
  grandTotal.netSalesExclShippingKrw = roundNum(
    grandExclShipSales - grandTotal.platformFeeKrw,
    4,
  )
  grandTotal.grossProfitRate = roundNum(
    safeDiv(grandTotal.grossProfitKrw, grandTotal.confirmedSalesKrw),
    6,
  )
  grandTotal.profitRateExclShipping = roundNum(
    safeDiv(grandTotal.profitExclShippingKrw, grandExclShipSales),
    6,
  )
  grandTotal.salesShare = grandTotal.confirmedSalesKrw > 0 ? 1 : 0
  grandTotal.profitShare = grandTotal.grossProfitKrw !== 0 ? 1 : 0

  for (const g of ['B2B', 'SPECIAL', 'B2C'] as const) {
    const sub = groupSubtotals[g]
    sub.salesShare = roundNum(safeDiv(sub.confirmedSalesKrw, grandTotal.confirmedSalesKrw), 6)
    sub.profitShare = roundNum(safeDiv(sub.grossProfitKrw, grandTotal.grossProfitKrw), 6)
  }

  return { groupSubtotals, grandTotal }
}

/**
 * Computes top KPI derived formulas matching `매출보고` R2..R5:
 * - generalProgressRate = progressDays / monthTotalDays
 * - coupangProgressRate = coupangRoundsDone / coupangRoundsTotal
 * - projectedSettlement = projectedMonthSales * (expectedSettlement / confirmedSales)
 * - projectedGrossProfit = projectedMonthSales * grossProfitRate
 * - projectedNonSpecialSales = projectedMonthSales - specialProjectedMonthSales
 */
export function calculateTopKpiProjections(params: {
  progressDays: number
  monthTotalDays: number
  coupangRocketRoundsDone: number
  coupangRocketRoundsTotal: number
  confirmedSalesKrw: number
  projectedMonthSalesKrw: number
  expectedSettlementKrw: number
  grossProfitKrw: number
  specialProjectedMonthSalesKrw: number
  prevMonthTotalSalesKrw?: number | null
  prev2MonthTotalSalesKrw?: number | null
}): {
  generalProgressRate: number
  coupangProgressRate: number
  grossProfitRate: number
  projectedSettlementKrw: number
  projectedGrossProfitKrw: number
  projectedNonSpecialSalesKrw: number
  prevMonthSamePeriodKrw: number | null
  prev2MonthSamePeriodKrw: number | null
} {
  const generalProgressRate = roundNum(safeDiv(params.progressDays, params.monthTotalDays), 6)
  const coupangProgressRate = roundNum(
    safeDiv(params.coupangRocketRoundsDone, params.coupangRocketRoundsTotal),
    6,
  )
  const grossProfitRate = roundNum(safeDiv(params.grossProfitKrw, params.confirmedSalesKrw), 6)
  const settlementRatio = safeDiv(params.expectedSettlementKrw, params.confirmedSalesKrw)
  const projectedSettlementKrw = roundNum(params.projectedMonthSalesKrw * settlementRatio, 4)
  const projectedGrossProfitKrw = roundNum(params.projectedMonthSalesKrw * grossProfitRate, 4)
  const projectedNonSpecialSalesKrw = roundNum(
    params.projectedMonthSalesKrw - params.specialProjectedMonthSalesKrw,
    4,
  )

  const prevMonthSamePeriodKrw =
    params.prevMonthTotalSalesKrw != null
      ? roundNum(params.prevMonthTotalSalesKrw * generalProgressRate, 4)
      : null
  const prev2MonthSamePeriodKrw =
    params.prev2MonthTotalSalesKrw != null
      ? roundNum(params.prev2MonthTotalSalesKrw * generalProgressRate, 4)
      : null

  return {
    generalProgressRate,
    coupangProgressRate,
    grossProfitRate,
    projectedSettlementKrw,
    projectedGrossProfitKrw,
    projectedNonSpecialSalesKrw,
    prevMonthSamePeriodKrw,
    prev2MonthSamePeriodKrw,
  }
}

/**
 * Exact `매출기여도 계산기` grade calculation (`K4:L9`):
 *   share = ROUND(sales / totalSales, 5)
 *   >= 0.0038   -> S
 *   >= 0.00191  -> A
 *   >= 0.00121  -> B
 *   >= 0.00066  -> C
 *   >= 0.000001 -> D
 *   0           -> F
 */
export function classifyContributionGrade(
  salesKrw: number,
  totalSalesKrw: number,
  isNewProduct = false,
): { contributionShare: number; contributionGrade: ContributionGrade } {
  if (!Number.isFinite(salesKrw) || salesKrw <= 0 || totalSalesKrw <= 0) {
    return {
      contributionShare: 0,
      contributionGrade: isNewProduct ? 'N' : 'F',
    }
  }
  const share = roundNum(salesKrw / totalSalesKrw, 5)
  let grade: ContributionGrade = 'D'
  if (share >= 0.0038) grade = 'S'
  else if (share >= 0.00191) grade = 'A'
  else if (share >= 0.00121) grade = 'B'
  else if (share >= 0.00066) grade = 'C'
  else if (share >= 0.000001) grade = 'D'
  else grade = 'F'

  return { contributionShare: share, contributionGrade: grade }
}

/**
 * Margin alert badge level based on gross profit rate:
 *   < 0%      -> negative (역마진)
 *   0% ~ 5%   -> low (저마진 위험)
 *   5% ~ 20%  -> normal (주의)
 *   20% ~ 35% -> healthy (양호)
 *   >= 35%    -> high (고마진)
 */
export function classifyMarginAlert(profitRate: number, salesKrw: number): MarginAlertLevel {
  if (salesKrw <= 0) return 'normal'
  if (profitRate < 0) return 'negative'
  if (profitRate < 0.05) return 'low'
  if (profitRate >= 0.35) return 'high'
  if (profitRate >= 0.2) return 'healthy'
  return 'normal'
}

/**
 * SKU-level VAT-adjusted net profit calculation (consistent with channel-level formula):
 * netProfit = (sales - platformFee - productCost - shippingAndBoxCost) * (10 / 11)
 */
export function calculateSkuNetProfit(params: {
  salesKrw: number
  platformFeeKrw: number
  productCostKrw: number
  shippingAndBoxCostKrw: number
}): { netProfitKrw: number; profitRate: number; marginAlert: MarginAlertLevel } {
  const preVat =
    params.salesKrw -
    params.platformFeeKrw -
    params.productCostKrw -
    params.shippingAndBoxCostKrw
  const netProfitKrw = roundNum((preVat * 10) / 11, 2)
  const profitRate = roundNum(safeDiv(netProfitKrw, params.salesKrw), 6)
  const marginAlert = classifyMarginAlert(profitRate, params.salesKrw)
  return { netProfitKrw, profitRate, marginAlert }
}

export function getMonthDays(reportMonth: string): number {
  const [y, m] = reportMonth.split('-').map(Number)
  if (!y || !m) return 31
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

export function normalizeOrderIdForDedupe(rawId: string | null | undefined): string {
  const trimmed = String(rawId ?? '').trim()
  if (!trimmed) return ''
  // Domeggook in 6.주문수집 uses "OR77983175" while SaaS uses "77983175"
  if (/^OR\d{6,}$/i.test(trimmed)) {
    return trimmed.slice(2)
  }
  return trimmed
}

export function lookupLearnedFeeRate(siteName: string, mallName?: string | null): number {
  const cleanSite = siteName.trim()
  const cleanMall = (mallName ?? '').trim()
  if (cleanSite in LEARNED_SITE_FEE_RATES) return LEARNED_SITE_FEE_RATES[cleanSite]
  if (cleanMall in LEARNED_SITE_FEE_RATES) return LEARNED_SITE_FEE_RATES[cleanMall]
  for (const [key, rate] of Object.entries(LEARNED_SITE_FEE_RATES)) {
    if (cleanSite.includes(key) || (cleanMall && cleanMall.includes(key))) {
      return rate
    }
  }
  return 0.1
}

export function lookupLearnedBoxCost(boxSize: string | null | undefined): number {
  const clean = String(boxSize ?? '').replace(/[()]/g, '').trim()
  if (!clean) return 0
  if (clean in LEARNED_BOX_COSTS_KRW) return LEARNED_BOX_COSTS_KRW[clean]
  for (const [key, cost] of Object.entries(LEARNED_BOX_COSTS_KRW)) {
    if (clean.includes(key)) return cost
  }
  return 0
}

/**
 * Classifies a channel row into `belload` (벨로드 개인) vs `tapeoff` (테이포프 법인).
 * Checks `ownerEntity` first (critical because B2C `쿠팡` belongs to `벨로드`),
 * then falls back to `siteName`, `mallName`, and `mallAccountId`.
 */
export function normalizeOwnerEntity(row: {
  ownerEntity?: string | null
  siteName?: string | null
  mallName?: string | null
  mallAccountId?: string | null
}): 'tapeoff' | 'belload' {
  const combined = `${row.ownerEntity ?? ''} ${row.siteName ?? ''} ${row.mallName ?? ''} ${row.mallAccountId ?? ''}`.toLowerCase()
  if (combined.includes('벨로드') || combined.includes('belload')) {
    return 'belload'
  }
  return 'tapeoff'
}

export function formatOwnerEntityLabel(entity: 'tapeoff' | 'belload'): string {
  return entity === 'belload' ? '벨로드' : '테이포프'
}

export function parseOwnerEntityParam(raw: string | null | undefined): SalesOwnerEntityKey {
  const v = (raw ?? '').trim().toLowerCase()
  if (v === 'tapeoff' || v === '테이포프') return 'tapeoff'
  if (v === 'belload' || v === '벨로드') return 'belload'
  return 'all'
}

export function filterChannelsByEntity(
  channels: SalesReportChannelRowInput[],
  entity: SalesOwnerEntityKey,
): SalesReportChannelRowInput[] {
  if (entity === 'all') return channels
  return channels.filter((row) => normalizeOwnerEntity(row) === entity)
}

/**
 * Computes exact entity-level breakdown (`all`, `tapeoff`, `belload`) guaranteeing
 * `tapeoff + belload === all` across every additive metric (0-won discrepancy).
 */
export function computeEntityBreakdown(
  channels: SalesReportChannelRowInput[],
): Record<SalesOwnerEntityKey, SalesEntitySummaryItem> {
  const tapeoffRows = channels.filter((c) => normalizeOwnerEntity(c) === 'tapeoff')
  const belloadRows = channels.filter((c) => normalizeOwnerEntity(c) === 'belload')

  const allAgg = computeGroupSubtotalsAndTotal(channels).grandTotal
  const tapeoffAgg = computeGroupSubtotalsAndTotal(tapeoffRows).grandTotal
  const belloadAgg = computeGroupSubtotalsAndTotal(belloadRows).grandTotal

  const buildItem = (
    entity: SalesOwnerEntityKey,
    label: string,
    rows: SalesReportChannelRowInput[],
    agg: SalesGroupSubtotal,
  ): SalesEntitySummaryItem => {
    const salesExclShippingKrw = agg.generalSalesKrw + agg.alwaysEventSalesKrw + agg.eventSalesKrw
    const netShippingPnlKrw = agg.paidShippingKrw - agg.actualShippingCostKrw - agg.boxCostKrw
    const activeChannelCount = rows.filter(
      (r) => !r.excludedFromSubtotal && r.confirmedSalesKrw > 0,
    ).length
    const totalChannelCount = rows.filter((r) => !r.excludedFromSubtotal).length

    return {
      entity,
      label,
      confirmedSalesKrw: agg.confirmedSalesKrw,
      salesExclShippingKrw,
      paidShippingKrw: agg.paidShippingKrw,
      expectedSettlementKrw: agg.expectedSettlementKrw,
      platformFeeKrw: agg.platformFeeKrw,
      productCostKrw: agg.productCostKrw,
      actualShippingCostKrw: agg.actualShippingCostKrw,
      boxCostKrw: agg.boxCostKrw,
      vatNetKrw: agg.vatNetKrw,
      parcelCount: agg.parcelCount,
      grossProfitKrw: agg.grossProfitKrw,
      grossProfitRate: agg.grossProfitRate,
      profitExclShippingKrw: agg.profitExclShippingKrw,
      profitRateExclShipping: agg.profitRateExclShipping,
      netShippingPnlKrw,
      salesShare: roundNum(safeDiv(agg.confirmedSalesKrw, allAgg.confirmedSalesKrw), 6),
      profitShare: roundNum(safeDiv(agg.grossProfitKrw, allAgg.grossProfitKrw), 6),
      activeChannelCount,
      totalChannelCount,
    }
  }

  return {
    all: buildItem('all', '종합 전체 (테이포프+벨로드)', channels, allAgg),
    tapeoff: buildItem('tapeoff', '테이포프 (법인)', tapeoffRows, tapeoffAgg),
    belload: buildItem('belload', '벨로드 (개인)', belloadRows, belloadAgg),
  }
}

/**
 * Computes Shipping P&L Bridge & margin-comparison diagnostics for any subtotal/entity/period.
 */
export function computeShippingPnlMetrics(input: {
  generalSalesKrw: number
  alwaysEventSalesKrw: number
  eventSalesKrw: number
  paidShippingKrw: number
  confirmedSalesKrw: number
  parcelCount: number
  actualShippingCostKrw: number
  boxCostKrw: number
  grossProfitRate: number
  profitRateExclShipping: number
}): SalesShippingPnlMetrics {
  const pureProductSalesKrw =
    (input.generalSalesKrw || 0) +
    (input.alwaysEventSalesKrw || 0) +
    (input.eventSalesKrw || 0)
  const paidShippingKrw = input.paidShippingKrw || 0
  const confirmedSalesKrw = input.confirmedSalesKrw || pureProductSalesKrw + paidShippingKrw
  const parcelCount = input.parcelCount || 0
  const actualShippingCostKrw = input.actualShippingCostKrw || 0
  const boxCostKrw = input.boxCostKrw || 0
  const totalLogisticsCostKrw = actualShippingCostKrw + boxCostKrw
  const netShippingPnlKrw = paidShippingKrw - totalLogisticsCostKrw

  const avgShippingCostPerParcelKrw = roundNum(safeDiv(actualShippingCostKrw, parcelCount), 0)
  const avgNetShippingPerParcelKrw = roundNum(safeDiv(netShippingPnlKrw, parcelCount), 0)
  const shippingErosionRate =
    netShippingPnlKrw < 0 && pureProductSalesKrw > 0
      ? roundNum(safeDiv(-netShippingPnlKrw, pureProductSalesKrw), 6)
      : 0

  const grossProfitRate = input.grossProfitRate || 0
  const profitRateExclShipping = input.profitRateExclShipping || 0
  const marginDiffPctPoints = roundNum((grossProfitRate - profitRateExclShipping) * 100, 2)

  let marginInterpretation: string
  if (confirmedSalesKrw <= 0) {
    marginInterpretation = '집계된 매출이 없습니다.'
  } else if (netShippingPnlKrw > 0 && marginDiffPctPoints >= 0) {
    marginInterpretation = `유상배송비 수지 흑자가 최종 이익률을 +${marginDiffPctPoints.toFixed(2)}%p 끌어올리고 있습니다 (상품 단독 마진도 함께 점검).`
  } else if (netShippingPnlKrw < 0 && marginDiffPctPoints < 0) {
    marginInterpretation = `무료배송·센터입고 물류비 적자(${(shippingErosionRate * 100).toFixed(1)}%)가 상품 단독 이익률을 ${Math.abs(marginDiffPctPoints).toFixed(2)}%p 잠식하고 있습니다.`
  } else if (netShippingPnlKrw < 0 && marginDiffPctPoints >= 0) {
    marginInterpretation = `배송비 수지는 적자(${(shippingErosionRate * 100).toFixed(1)}%)이나 매입부가세 공제·수수료 구조로 최종 이익률이 유지되고 있습니다.`
  } else {
    marginInterpretation = `유상배송비가 매출 분모에 포함되면서 최종 이익률이 상품 단독 대비 ${marginDiffPctPoints.toFixed(2)}%p 변동했습니다.`
  }

  return {
    pureProductSalesKrw,
    paidShippingKrw,
    confirmedSalesKrw,
    parcelCount,
    actualShippingCostKrw,
    boxCostKrw,
    totalLogisticsCostKrw,
    netShippingPnlKrw,
    avgShippingCostPerParcelKrw,
    avgNetShippingPerParcelKrw,
    shippingErosionRate,
    grossProfitRate,
    profitRateExclShipping,
    marginDiffPctPoints,
    marginInterpretation,
  }
}

export const FREE_SHIPPING_EROSION_ALERT_THRESHOLD = 0.1

export function getChannelRowNetShippingPnl(row: SalesReportChannelRowInput): number {
  return (row.paidShippingKrw || 0) - (row.actualShippingCostKrw || 0) - (row.boxCostKrw || 0)
}

export function classifyChannelShippingAlert(
  row: SalesReportChannelRowInput,
): SalesChannelShippingAlert {
  const pureProductSalesKrw =
    (row.generalSalesKrw || 0) + (row.alwaysEventSalesKrw || 0) + (row.eventSalesKrw || 0)
  const paidShippingKrw = row.paidShippingKrw || 0
  const actualShippingCostKrw = row.actualShippingCostKrw || 0
  const boxCostKrw = row.boxCostKrw || 0
  const totalLogisticsCostKrw = actualShippingCostKrw + boxCostKrw
  const netShippingPnlKrw = paidShippingKrw - totalLogisticsCostKrw
  const erosionRate =
    netShippingPnlKrw < 0 && pureProductSalesKrw > 0
      ? roundNum(safeDiv(-netShippingPnlKrw, pureProductSalesKrw), 6)
      : 0

  const ownerEntity = normalizeOwnerEntity(row)
  const channelKey = `${ownerEntity}::${row.channelGroup}::${row.siteName}::${row.mallAccountId ?? ''}`
  const isCenterInboundChannel =
    row.channelGroup === 'SPECIAL' ||
    row.siteName.includes('로켓') ||
    row.siteName.includes('풀필먼트') ||
    row.siteName.includes('슈팅배송')

  if (netShippingPnlKrw >= 0 || (row.confirmedSalesKrw <= 0 && totalLogisticsCostKrw <= 0)) {
    return {
      channelKey,
      siteName: row.siteName,
      mallAccountId: row.mallAccountId,
      channelGroup: row.channelGroup,
      ownerEntity,
      alertType: 'none',
      pureProductSalesKrw,
      paidShippingKrw,
      actualShippingCostKrw,
      boxCostKrw,
      totalLogisticsCostKrw,
      netShippingPnlKrw,
      erosionRate: 0,
      grossProfitRate: row.grossProfitRate,
      profitRateExclShipping: row.profitRateExclShipping,
      badgeLabel: '',
      actionHint: null,
    }
  }

  if (isCenterInboundChannel) {
    return {
      channelKey,
      siteName: row.siteName,
      mallAccountId: row.mallAccountId,
      channelGroup: row.channelGroup,
      ownerEntity,
      alertType: 'center_inbound',
      pureProductSalesKrw,
      paidShippingKrw,
      actualShippingCostKrw,
      boxCostKrw,
      totalLogisticsCostKrw,
      netShippingPnlKrw,
      erosionRate,
      grossProfitRate: row.grossProfitRate,
      profitRateExclShipping: row.profitRateExclShipping,
      badgeLabel: '센터입고 물류비 부담',
      actionHint: '센터 입고 회차별 합적·물류비 단가 및 박스 효율 점검 권장',
    }
  }

  if (erosionRate >= FREE_SHIPPING_EROSION_ALERT_THRESHOLD) {
    return {
      channelKey,
      siteName: row.siteName,
      mallAccountId: row.mallAccountId,
      channelGroup: row.channelGroup,
      ownerEntity,
      alertType: 'free_shipping_erosion',
      pureProductSalesKrw,
      paidShippingKrw,
      actualShippingCostKrw,
      boxCostKrw,
      totalLogisticsCostKrw,
      netShippingPnlKrw,
      erosionRate,
      grossProfitRate: row.grossProfitRate,
      profitRateExclShipping: row.profitRateExclShipping,
      badgeLabel: `무배 택배비 잠식 주의 (상품매출의 ${(erosionRate * 100).toFixed(1)}%)`,
      actionHint: '객단가 상향 · 1+1/세트 묶음 구성 또는 무료배송 기준가 점검 권장',
    }
  }

  return {
    channelKey,
    siteName: row.siteName,
    mallAccountId: row.mallAccountId,
    channelGroup: row.channelGroup,
    ownerEntity,
    alertType: 'shipping_deficit',
    pureProductSalesKrw,
    paidShippingKrw,
    actualShippingCostKrw,
    boxCostKrw,
    totalLogisticsCostKrw,
    netShippingPnlKrw,
    erosionRate,
    grossProfitRate: row.grossProfitRate,
    profitRateExclShipping: row.profitRateExclShipping,
    badgeLabel: `배송비 적자 (상품매출의 ${(erosionRate * 100).toFixed(1)}%)`,
    actionHint: '유상배송비 조건 또는 묶음 출고 비중 점검 권장',
  }
}

export function getChannelShippingAlerts(
  channels: SalesReportChannelRowInput[],
): SalesChannelShippingAlert[] {
  return channels
    .filter((c) => !c.excludedFromSubtotal && (c.confirmedSalesKrw > 0 || c.actualShippingCostKrw > 0))
    .map(classifyChannelShippingAlert)
    .filter((a) => a.alertType !== 'none')
    .sort((a, b) => a.netShippingPnlKrw - b.netShippingPnlKrw)
}
