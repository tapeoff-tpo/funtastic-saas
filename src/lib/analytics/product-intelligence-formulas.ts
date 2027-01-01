/**
 * Pure computation, classification & normalization formulas for Product & Inventory Intelligence.
 *
 * Strictly zero DB imports — directly unit-testable in isolation.
 */

import { roundNum, safeDiv } from './sales-report-formulas'
import type {
  DeadStockGrade,
  DeadStockReserveExclusionSource,
  DeadStockWarehouseScope,
  NewProductReactionStatus,
  SkuChannelBreakdownItem,
  UnitCostSource,
} from './product-intelligence-types'

export const MAJOR_EXPANSION_CHANNELS = [
  '스마트스토어',
  '오늘의집',
  '에이블리',
  'SSG.COM',
  '쿠팡(윙)',
  '지그재그',
  '토스쇼핑',
  '텐바이텐',
] as const

export const B2B_CHANNEL_NAMES = new Set([
  '펀타스틱B2B',
  '도매꾹',
  '오너클랜',
  '온채널',
  '바나나B2B',
  '도매의신',
  '도매창고',
  '투비즈온',
  '대량 특판',
])

export const SPECIAL_CHANNEL_NAMES = new Set([
  '쿠팡 로켓배송',
  '대량 특판',
  '스마일배송',
  '슈팅배송',
  '네이버 풀필먼트',
])

const CHANNEL_COLORS: Record<string, string> = {
  '펀타스틱B2B': '#4f46e5',
  '도매꾹': '#2563eb',
  '오너클랜': '#0284c7',
  '온채널': '#0ea5e9',
  '바나나B2B': '#eab308',
  '도매의신': '#6366f1',
  '쿠팡 로켓배송': '#e11d48',
  '쿠팡(윙)': '#f43f5e',
  '대량 특판': '#be123c',
  '스마트스토어': '#10b981',
  '오늘의집': '#06b6d4',
  '에이블리': '#ec4899',
  '토스쇼핑': '#3b82f6',
  'CJ온스타일': '#8b5cf6',
  '텐바이텐': '#ef4444',
  '카카오톡선물하기': '#f59e0b',
  'SSG.COM': '#d97706',
  '지그재그': '#f472b6',
  'GS shop': '#14b8a6',
  '현대홈쇼핑': '#059669',
  '지마켓/옥션': '#22c55e',
  '11번가': '#dc2626',
  '올웨이즈': '#f97316',
  '원룸만들기': '#7c3aed',
}

const FALLBACK_COLORS = [
  '#64748b',
  '#475569',
  '#0d9488',
  '#7c3aed',
  '#ea580c',
  '#0891b2',
]

export function getChannelColor(channelName: string): string {
  if (CHANNEL_COLORS[channelName]) return CHANNEL_COLORS[channelName]
  let hash = 0
  for (let i = 0; i < channelName.length; i++) {
    hash = (hash * 31 + channelName.charCodeAt(i)) >>> 0
  }
  return FALLBACK_COLORS[hash % FALLBACK_COLORS.length]
}

export function getChannelGroup(channelName: string): 'B2B' | 'SPECIAL' | 'B2C' {
  if (B2B_CHANNEL_NAMES.has(channelName)) return 'B2B'
  if (SPECIAL_CHANNEL_NAMES.has(channelName)) return 'SPECIAL'
  return 'B2C'
}

/**
 * Normalizes raw marketplace names/IDs across `outbound_reflection_lines`, `orders`,
 * and `channel_sales_lines` into unified human-readable Korean channel labels.
 */
export function normalizeChannelLabel(rawNameOrId: string | null | undefined): string {
  const raw = (rawNameOrId ?? '').trim()
  if (!raw) return '기타 채널'
  const lower = raw.toLowerCase()

  if (lower === 'funtastic-b2b' || raw.includes('펀타스틱')) return '펀타스틱B2B'
  if (lower === 'domeggook' || raw.includes('도매꾹')) return '도매꾹'
  if (lower === 'ownerclan' || raw.includes('오너클랜')) return '오너클랜'
  if (lower === 'onchannel' || raw.includes('온채널')) return '온채널'
  if (lower === 'banana-b2b' || raw.includes('바나나')) return '바나나B2B'
  if (lower === 'domesin' || raw.includes('도매의신')) return '도매의신'
  if (lower === 'domechango' || raw.includes('도매창고')) return '도매창고'
  if (lower === 'tobizon' || raw.includes('투비즈온')) return '투비즈온'

  if (lower === 'rocket' || raw.includes('로켓배송') || raw.includes('로켓')) return '쿠팡 로켓배송'
  if (lower === 'bulk' || raw.includes('대량')) return '대량 특판'
  if (lower === 'coupang' || raw === '쿠팡' || raw.includes('쿠팡')) return '쿠팡(윙)'

  if (lower === 'naver' || raw.includes('스마트스토어') || raw.includes('네이버')) return '스마트스토어'
  if (lower === 'ohouse' || raw.includes('오늘의집')) return '오늘의집'
  if (lower === 'ably' || raw.includes('에이블리')) return '에이블리'
  if (lower === 'toss-shopping' || raw.includes('토스')) return '토스쇼핑'
  if (lower === 'cjonestyle' || lower === 'cjonstyle' || raw.includes('CJ온스타일') || raw.includes('cj온스타일')) {
    return 'CJ온스타일'
  }
  if (lower === '10x10' || raw.includes('텐바이텐')) return '텐바이텐'
  if (lower === 'kakao-gift' || raw.includes('카카오톡선물') || raw.includes('선물하기')) return '카카오톡선물하기'
  if (lower === 'zigzag' || raw.includes('지그재그') || raw.includes('카카오스타일')) return '지그재그'
  if (lower === 'ssgmall' || lower === 'ssg' || raw.includes('SSG') || raw.includes('신세계')) return 'SSG.COM'
  if (lower === 'gs-shop' || raw.includes('GS') || raw.includes('gs')) return 'GS shop'
  if (lower === 'hyundai-hmall' || raw.includes('현대홈쇼핑')) return '현대홈쇼핑'
  if (lower === 'gmarket' || lower === 'auction' || raw.includes('지마켓') || raw.includes('옥션')) return '지마켓/옥션'
  if (lower === '11st' || raw.includes('11번가')) return '11번가'
  if (lower === 'always' || raw.includes('올웨이즈')) return '올웨이즈'
  if (raw.includes('원룸만들기')) return '원룸만들기'
  if (lower === 'thirtymall' || raw.includes('떠리몰')) return '떠리몰'
  if (raw.includes('카카오톡스토어') || raw.includes('톡스토어')) return '카카오톡스토어'

  return raw
}

/**
 * Multi-source unit cost fallback resolver.
 * Priority:
 * 1) products.cost_price (> 0)
 * 2) products.metadata->'esa009m'->>'works 신규 원가' / 'works 기존 원가' (> 0)
 * 3) latest cost_import_batch_items.calculated_unit_cost_krw (> 0)
 * 4) latest sales_report_sku_rows.unit_cost_krw (> 0)
 */
export function resolveUnitCostWithFallback(input: {
  masterCostPrice?: number | null
  worksCost?: number | null
  importBatchUnitCost?: number | null
  salesReportUnitCost?: number | null
}): { unitCostKrw: number | null; costSource: UnitCostSource } {
  const valid = (v: number | null | undefined): number | null =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? roundNum(v, 2) : null

  const cp = valid(input.masterCostPrice)
  if (cp !== null) return { unitCostKrw: cp, costSource: 'master_cost_price' }

  const wc = valid(input.worksCost)
  if (wc !== null) return { unitCostKrw: wc, costSource: 'works_cost' }

  const ic = valid(input.importBatchUnitCost)
  if (ic !== null) return { unitCostKrw: ic, costSource: 'import_batch' }

  const sc = valid(input.salesReportUnitCost)
  if (sc !== null) return { unitCostKrw: sc, costSource: 'sales_report' }

  return { unitCostKrw: null, costSource: 'missing' }
}

export function formatUnitCostSourceLabel(source: UnitCostSource): string {
  switch (source) {
    case 'master_cost_price':
      return '마스터 원가'
    case 'works_cost':
      return 'Works 원가'
    case 'import_batch':
      return '최신 수입원가'
    case 'sales_report':
      return '매출보고 원가'
    case 'missing':
      return '원가 미등록'
  }
}

/**
 * Builds sorted channel breakdown items with share (0..1) & colors.
 */
export function buildChannelBreakdown(
  entries: Array<{ channelName: string; quantity: number; salesKrw: number; orderCount: number }>,
): SkuChannelBreakdownItem[] {
  const merged = new Map<
    string,
    { channelName: string; quantity: number; salesKrw: number; orderCount: number }
  >()
  for (const e of entries) {
    if (e.quantity <= 0 && e.salesKrw <= 0) continue
    const label = normalizeChannelLabel(e.channelName)
    const acc = merged.get(label) ?? { channelName: label, quantity: 0, salesKrw: 0, orderCount: 0 }
    acc.quantity += Math.max(0, e.quantity)
    acc.salesKrw += Math.max(0, e.salesKrw)
    acc.orderCount += Math.max(0, e.orderCount)
    merged.set(label, acc)
  }

  const list = Array.from(merged.values()).sort(
    (a, b) => b.quantity - a.quantity || b.salesKrw - a.salesKrw,
  )
  const totalQty = list.reduce((s, x) => s + x.quantity, 0)
  const totalSales = list.reduce((s, x) => s + x.salesKrw, 0)

  return list.map((item) => {
    const share =
      totalQty > 0
        ? roundNum(item.quantity / totalQty, 4)
        : totalSales > 0
          ? roundNum(item.salesKrw / totalSales, 4)
          : 0
    return {
      channelName: item.channelName,
      channelGroup: getChannelGroup(item.channelName),
      quantity: item.quantity,
      salesKrw: roundNum(item.salesKrw, 0),
      orderCount: item.orderCount,
      share,
      color: getChannelColor(item.channelName),
    }
  })
}

/**
 * Determines whether a best-selling SKU is overly concentrated in 1~2 channels
 * and should expand into major unentered B2C / vertical channels.
 */
export function evaluateChannelExpansion(input: {
  salesKrw: number
  quantity: number
  contributionGrade: string
  channels: SkuChannelBreakdownItem[]
}): {
  recommendExpansion: boolean
  top2ChannelShare: number
  suggestedChannels: string[]
  expansionHint: string | null
} {
  if (input.channels.length === 0) {
    return {
      recommendExpansion: false,
      top2ChannelShare: 0,
      suggestedChannels: [],
      expansionHint: null,
    }
  }

  const top2Share = roundNum(
    input.channels.slice(0, 2).reduce((sum, c) => sum + c.share, 0),
    4,
  )
  const presentSet = new Set(input.channels.filter((c) => c.quantity > 0 || c.salesKrw > 0).map((c) => c.channelName))
  const missingMajor = MAJOR_EXPANSION_CHANNELS.filter((ch) => !presentSet.has(ch))

  const isProvenSeller =
    input.salesKrw >= 300_000 ||
    input.quantity >= 20 ||
    input.contributionGrade === 'S' ||
    input.contributionGrade === 'A' ||
    input.contributionGrade === 'B'

  const isConcentrated = top2Share >= 0.75 || input.channels.length <= 2
  const recommendExpansion = isProvenSeller && isConcentrated && missingMajor.length >= 3

  if (!recommendExpansion) {
    return {
      recommendExpansion: false,
      top2ChannelShare: top2Share,
      suggestedChannels: [],
      expansionHint: null,
    }
  }

  const suggested = missingMajor.slice(0, 4)
  const topNames = input.channels
    .slice(0, 2)
    .map((c) => `${c.channelName} ${Math.round(c.share * 100)}%`)
    .join(' · ')
  const expansionHint = `${topNames} 집중 — ${suggested.slice(0, 3).join(', ')} 미진출 확장 추천`

  return {
    recommendExpansion: true,
    top2ChannelShare: top2Share,
    suggestedChannels: suggested,
    expansionHint,
  }
}

/**
 * Evaluates stockout risk for active/best-selling products.
 */
export function evaluateStockoutAlert(input: {
  availableStockQty: number
  trailing30dQty: number
  periodQty: number
  periodDays: number
}): {
  dailyVelocity: number
  daysOfStockRemaining: number | null
  stockoutAlert: boolean
  stockoutLabel: string | null
} {
  const dailyVelocity =
    input.trailing30dQty > 0
      ? roundNum(input.trailing30dQty / 30, 2)
      : input.periodQty > 0 && input.periodDays > 0
        ? roundNum(input.periodQty / input.periodDays, 2)
        : 0

  if (dailyVelocity <= 0) {
    return {
      dailyVelocity: 0,
      daysOfStockRemaining: null,
      stockoutAlert: false,
      stockoutLabel: null,
    }
  }

  if (input.availableStockQty <= 0) {
    return {
      dailyVelocity,
      daysOfStockRemaining: 0,
      stockoutAlert: true,
      stockoutLabel: '품절 (재고 0)',
    }
  }

  const days = Math.floor(input.availableStockQty / dailyVelocity)
  const stockoutAlert = days <= 14
  return {
    dailyVelocity,
    daysOfStockRemaining: days,
    stockoutAlert,
    stockoutLabel: stockoutAlert ? `품절 주의 (잔여 D-${days}일)` : null,
  }
}

/**
 * Classifies initial market reaction for new products.
 */
export function classifyNewProductReaction(input: {
  cumulativeSoldQty: number
  baseStockQty: number
  currentStockQty: number
  activeChannelCount: number
  daysSinceLaunch: number | null
}): {
  sellThroughRate: number
  reactionStatus: NewProductReactionStatus
  reactionLabel: string
  reactionHint: string
} {
  const sellThroughRate =
    input.baseStockQty > 0
      ? roundNum(Math.min(1, safeDiv(input.cumulativeSoldQty, input.baseStockQty)), 4)
      : 0

  if (
    (sellThroughRate >= 0.35 && input.cumulativeSoldQty >= 10) ||
    input.cumulativeSoldQty >= 30 ||
    (input.activeChannelCount >= 3 && input.cumulativeSoldQty >= 10)
  ) {
    return {
      sellThroughRate,
      reactionStatus: 'hot',
      reactionLabel: '🔥 초동 히트',
      reactionHint: '재발주 점검 & 미진출 몰 즉시 확산 권장',
    }
  }

  if (
    input.cumulativeSoldQty === 0 ||
    (input.cumulativeSoldQty <= 2 && input.currentStockQty >= 20 && (input.daysSinceLaunch ?? 0) >= 14)
  ) {
    return {
      sellThroughRate,
      reactionStatus: 'stalled',
      reactionLabel: '⚠️ 미개시 · 노출 보강 필요',
      reactionHint: '도매꾹 쇼케이스 · 스마트스토어/지그재그 기획전 노출 점검 권장',
    }
  }

  return {
    sellThroughRate,
    reactionStatus: 'steady',
    reactionLabel: '✅ 순항 중',
    reactionHint: '초기 판매 발생 중 · 상세페이지/리뷰 유지',
  }
}

/**
 * Classifies dead/overstock warehouse inventory and assigns an actionable liquidation prescription.
 */
export function classifyDeadStock(input: {
  currentStockQty: number
  unitCostKrw: number | null
  sold30dQty: number
  sold60dQty: number
  sold90dQty: number
  lastSoldChannel: string | null
  deadStockDaysThreshold?: 60 | 90
}): {
  tiedUpCapitalKrw: number
  estimatedClearanceDays: number | null
  estimatedClearanceMonths: number | null
  grade: DeadStockGrade
  gradeLabel: string
  prescriptionCode: 'b2b_bulk' | 'b2c_bundle' | 'gift_conversion' | 'monitor'
  prescriptionLabel: string
} {
  const unitCost = input.unitCostKrw && input.unitCostKrw > 0 ? input.unitCostKrw : 0
  const tiedUpCapitalKrw = roundNum(Math.max(0, input.currentStockQty) * unitCost, 0)
  const dailyVelocity90d = input.sold90dQty > 0 ? input.sold90dQty / 90 : 0
  const estimatedClearanceDays =
    dailyVelocity90d > 0 ? Math.round(input.currentStockQty / dailyVelocity90d) : null
  const estimatedClearanceMonths =
    estimatedClearanceDays !== null ? roundNum(estimatedClearanceDays / 30, 1) : null

  let grade: DeadStockGrade = 'healthy'
  let gradeLabel = '정상 회전'

  if (input.sold90dQty <= 0) {
    grade = 'critical_90d'
    gradeLabel = '🚨 심각 악성 (90일+ 무판매)'
  } else if (input.sold60dQty <= 0) {
    grade = 'warning_60d'
    gradeLabel = '⚠️ 중기 무판매 (60일 무판매)'
  } else if (estimatedClearanceDays !== null && estimatedClearanceDays >= 180) {
    grade = 'overstock_180d'
    gradeLabel = '🐢 과잉 저회전 (소진예상 180일+)'
  } else if (input.currentStockQty >= 300 || tiedUpCapitalKrw >= 1_000_000) {
    grade = 'high_volume'
    gradeLabel = '📦 대량 보유 재고'
  }

  // Prescription logic
  let prescriptionCode: 'b2b_bulk' | 'b2c_bundle' | 'gift_conversion' | 'monitor' = 'monitor'
  let prescriptionLabel = '정상 판매 모니터링'

  if (grade === 'critical_90d' || grade === 'warning_60d' || grade === 'overstock_180d') {
    const normalizedLast = input.lastSoldChannel ? normalizeChannelLabel(input.lastSoldChannel) : null
    if (unitCost > 0 && unitCost <= 1200 && input.currentStockQty >= 100) {
      prescriptionCode = 'gift_conversion'
      prescriptionLabel = '저단가 사은품 전환 검토'
    } else if (
      input.currentStockQty >= 150 ||
      tiedUpCapitalKrw >= 500_000 ||
      (normalizedLast !== null && B2B_CHANNEL_NAMES.has(normalizedLast))
    ) {
      prescriptionCode = 'b2b_bulk'
      prescriptionLabel = '도매꾹/펀타스틱B2B 대량 묶음·쇼케이스 특가 추천'
    } else {
      prescriptionCode = 'b2c_bundle'
      prescriptionLabel = '지그재그/에이블리 주말특가 · 1+1 번들 기획전 추천'
    }
  } else if (grade === 'high_volume') {
    prescriptionCode = 'b2b_bulk'
    prescriptionLabel = '대량 보유 품목 · B2B/특판 프로모션 병행 검토'
  }

  return {
    tiedUpCapitalKrw,
    estimatedClearanceDays,
    estimatedClearanceMonths,
    grade,
    gradeLabel,
    prescriptionCode,
    prescriptionLabel,
  }
}

/**
 * Resolves smart default period key so entering on 2027-01-01 never shows an empty 0-KRW screen
 * when the current KST month has no confirmed report snapshot yet.
 */
export function resolveSmartDefaultPeriod(params: {
  requestedPeriod?: string | null
  currentKstMonth: string
  confirmedMonthsDesc: string[]
}): {
  resolvedPeriodKey: 'latest_month' | 'last_3m' | 'annual_2026' | 'current_month' | 'custom_month'
  targetMonths: string[]
  isLiveAggregate: boolean
  label: string
} {
  const req = (params.requestedPeriod ?? '').trim().toLowerCase()
  const latestConfirmed = params.confirmedMonthsDesc[0] ?? null

  if (req === 'current_month') {
    const hasConfirmedCurrent = params.confirmedMonthsDesc.includes(params.currentKstMonth)
    return {
      resolvedPeriodKey: 'current_month',
      targetMonths: [params.currentKstMonth],
      isLiveAggregate: !hasConfirmedCurrent,
      label: hasConfirmedCurrent
        ? `${params.currentKstMonth} 확정 마감`
        : `이번 달 실시간 (${params.currentKstMonth})`,
    }
  }

  if (req === 'last_3m') {
    const months = params.confirmedMonthsDesc.slice(0, 3).reverse()
    const rangeLabel =
      months.length >= 2
        ? `${months[0].replace('-', '.')}~${months[months.length - 1].slice(5)}`
        : months[0] ?? params.currentKstMonth
    return {
      resolvedPeriodKey: 'last_3m',
      targetMonths: months,
      isLiveAggregate: months.length === 0,
      label: `최근 3개월 (${rangeLabel})`,
    }
  }

  if (req === 'annual_2026' || /^annual_\d{4}$/.test(req)) {
    const year = req.slice(7)
    const months = params.confirmedMonthsDesc.filter((m) => m.startsWith(`${year}-`)).reverse()
    return {
      resolvedPeriodKey: 'annual_2026',
      targetMonths: months,
      isLiveAggregate: months.length === 0,
      label: `${year} 연간 누계 (${months.length}개월)`,
    }
  }

  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(req)) {
    const hasConfirmed = params.confirmedMonthsDesc.includes(req)
    return {
      resolvedPeriodKey: 'custom_month',
      targetMonths: [req],
      isLiveAggregate: !hasConfirmed,
      label: hasConfirmed ? `${req} 확정 마감` : `${req} 실시간 집계`,
    }
  }

  // Default ('latest_month' or omitted): use current month only if confirmed snapshot exists;
  // otherwise smart-select latest confirmed closing month (e.g. 2026-12)!
  if (params.confirmedMonthsDesc.includes(params.currentKstMonth)) {
    return {
      resolvedPeriodKey: 'latest_month',
      targetMonths: [params.currentKstMonth],
      isLiveAggregate: false,
      label: `최신 확정월 (${params.currentKstMonth})`,
    }
  }

  if (latestConfirmed) {
    return {
      resolvedPeriodKey: 'latest_month',
      targetMonths: [latestConfirmed],
      isLiveAggregate: false,
      label: `최신 확정월 (${latestConfirmed})`,
    }
  }

  return {
    resolvedPeriodKey: 'current_month',
    targetMonths: [params.currentKstMonth],
    isLiveAggregate: true,
    label: `이번 달 실시간 (${params.currentKstMonth})`,
  }
}

export function getCurrentKstDateString(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

/**
 * Pre-seeded Coupang reserve & brand-protected SKUs that are NOT dead/overstock.
 * Persisted overrides in `products.metadata->'deadStockReserve'` take precedence so users
 * can restore any default SKU or add any additional SKU (including studio props) from PC, Mobile PWA, or Bot API.
 */
export const DEFAULT_DEAD_STOCK_RESERVE_EXCLUSIONS: Readonly<
  Record<string, { reason: string }>
> = {
  '103341-0001': { reason: '쿠팡 납품 비축용 (디터드 3단 칼갈이)' },
  '102436-0001': { reason: '쿠팡 납품 비축용 (UD 속옷세제 500ml)' },
  '102436-0002': { reason: '쿠팡 납품 비축용 (UD 속옷세제 1L)' },
  '110376-0001': { reason: '브랜드 가격보호 (할인처분 제외)' },
  '110376-0002': { reason: '브랜드 가격보호 (할인처분 제외)' },
  '109564-0001': { reason: '브랜드/주력 보호 품목' },
  '109564-0002': { reason: '브랜드/주력 보호 품목' },
  '108300-0001': { reason: '쿠팡/주력 비축 재고' },
}

export function resolveDeadStockReserveExclusion(input: {
  sku: string
  dbExcludedRaw?: string | boolean | null
  dbReason?: string | null
}): {
  isReserveExcluded: boolean
  reserveExclusionReason: string | null
  reserveExclusionSource: DeadStockReserveExclusionSource
} {
  const normalizedSku = input.sku.trim()
  const raw =
    typeof input.dbExcludedRaw === 'boolean'
      ? input.dbExcludedRaw
        ? 'true'
        : 'false'
      : typeof input.dbExcludedRaw === 'string'
        ? input.dbExcludedRaw.trim().toLowerCase()
        : null

  if (raw === 'true') {
    return {
      isReserveExcluded: true,
      reserveExclusionReason: input.dbReason?.trim() || '쿠팡·전용 비축재고',
      reserveExclusionSource: 'manual',
    }
  }
  if (raw === 'false') {
    return {
      isReserveExcluded: false,
      reserveExclusionReason: null,
      reserveExclusionSource: 'none',
    }
  }

  const preset = DEFAULT_DEAD_STOCK_RESERVE_EXCLUSIONS[normalizedSku]
  if (preset) {
    return {
      isReserveExcluded: true,
      reserveExclusionReason: preset.reason,
      reserveExclusionSource: 'default_coupang',
    }
  }

  return {
    isReserveExcluded: false,
    reserveExclusionReason: null,
    reserveExclusionSource: 'none',
  }
}

export function parseDeadStockWarehouseScope(
  value: string | null | undefined,
  fallback: DeadStockWarehouseScope = 'general_only',
): DeadStockWarehouseScope {
  const v = (value ?? '').trim().toLowerCase()
  if (v === 'all' || v === 'all_warehouses' || v === 'include_coupang') return 'all'
  if (v === 'general_only' || v === 'warehouse_1' || v === 'exclude_coupang') return 'general_only'
  return fallback
}

export type DeadStockSortKey = 'capital' | 'stock' | 'unsold_days' | 'clearance_days'

export function sortDeadStockRows<
  T extends {
    tiedUpCapitalKrw: number
    currentStockQty: number
    daysSinceLastSale: number | null
    estimatedClearanceDays: number | null
  },
>(rows: T[], sortKey: DeadStockSortKey = 'capital'): T[] {
  return [...rows].sort((a, b) => {
    if (sortKey === 'stock') {
      return b.currentStockQty - a.currentStockQty || b.tiedUpCapitalKrw - a.tiedUpCapitalKrw
    }
    if (sortKey === 'unsold_days') {
      // null = 최근 1년 판매기록 없음 -> 가장 긴 무판매 기간으로 최상단 정렬
      const aDays = a.daysSinceLastSale ?? Number.MAX_SAFE_INTEGER
      const bDays = b.daysSinceLastSale ?? Number.MAX_SAFE_INTEGER
      return bDays - aDays || b.tiedUpCapitalKrw - a.tiedUpCapitalKrw
    }
    if (sortKey === 'clearance_days') {
      // null = 무회전(판매없음) -> 소진기간 무한대로 최상단 정렬
      const aClear = a.estimatedClearanceDays ?? Number.MAX_SAFE_INTEGER
      const bClear = b.estimatedClearanceDays ?? Number.MAX_SAFE_INTEGER
      return bClear - aClear || b.tiedUpCapitalKrw - a.tiedUpCapitalKrw
    }
    return b.tiedUpCapitalKrw - a.tiedUpCapitalKrw || b.currentStockQty - a.currentStockQty
  })
}

export function formatDeadStockActionPrescription(input: {
  prescriptionCode: 'b2b_bulk' | 'b2c_bundle' | 'gift_conversion' | 'monitor'
  unitCostKrw: number | null
  currentStockQty: number
}): {
  badgeLabel: string
  detailHint: string
} {
  if (input.prescriptionCode === 'gift_conversion') {
    return {
      badgeLabel: '사은품·세트 구성 전환',
      detailHint: '저단가 소형 재고 — 인기 상품 사은품·추가구성품 묶음 소진 권장',
    }
  }
  if (input.prescriptionCode === 'b2b_bulk') {
    return {
      badgeLabel: '도매꾹·펀타스틱B2B 대량 묶음 특가',
      detailHint: '대량 보유·묶인 자금 큼 — 도매꾹 쇼케이스·B2B 박스/묶음 특판 우선 검토',
    }
  }
  if (input.prescriptionCode === 'b2c_bundle') {
    return {
      badgeLabel: '1+1/3팩 묶음 박리다매(올웨이즈·토스)',
      detailHint: '배송비 절감 효과가 큰 2~3개 묶음 박리다매(올웨이즈·토스·떠리몰) 추천',
    }
  }
  if (input.unitCostKrw !== null && input.unitCostKrw <= 1500 && input.currentStockQty >= 50) {
    return {
      badgeLabel: '사은품·세트 구성 전환',
      detailHint: '소형 저단가 품목 — 세트 구성 또는 사은품 활용 검토',
    }
  }
  return {
    badgeLabel: '판매 추이 모니터링',
    detailHint: '정상 회전 구간 — 가격·노출 유지',
  }
}

export const CLEARANCE_CHANNEL_FEE_PRESETS = [
  { key: 'always', label: '올웨이즈', feeRate: 0.04, note: '저수수료 1+1·묶음 박리다매 최적' },
  { key: 'domeggook', label: '도매꾹·B2B', feeRate: 0.07, note: '대량 묶음·쇼케이스 특판 기준' },
  { key: 'toss', label: '토스·특가몰', feeRate: 0.08, note: '공동구매·주말특가 기준' },
  { key: 'general', label: '일반 B2C몰', feeRate: 0.12, note: '스마트스토어·쿠팡·에이블리 등 일반 기준' },
] as const

export type ClearanceChannelPresetKey = (typeof CLEARANCE_CHANNEL_FEE_PRESETS)[number]['key']

export interface ClearanceBundleTier {
  bundleQty: 1 | 2 | 3
  label: string
  productCostKrw: number
  shippingAndBoxKrw: number
  totalDirectCostKrw: number
  breakEvenPriceKrw: number
  breakEvenPerUnitKrw: number
  perUnitSavingsRateVsSingle: number // 0..1
  recommendedPriceKrw: number
  recommendedPerUnitKrw: number
  recommendedFeeKrw: number
  recommendedNetProfitKrw: number
  recommendedMarginRate: number // 0..1
  estimatedOrdersToClear: number
}

/**
 * Calculates break-even (원금 회수가) and recommended clearance prices for
 * single (1개), 1+1 bundle (2개), and 3-pack (3개) offers.
 * Rounds prices up to the nearest 100 KRW so the floor never loses money.
 */
export function calculateClearanceBundleSimulation(input: {
  unitCostKrw: number | null
  currentStockQty: number
  shippingAndBoxKrw?: number
  feeRate?: number
  targetMarginRate?: number
}): ClearanceBundleTier[] {
  if (input.unitCostKrw === null || !Number.isFinite(input.unitCostKrw) || input.unitCostKrw <= 0) {
    return []
  }

  const shippingAndBoxKrw = Math.max(0, Math.round(input.shippingAndBoxKrw ?? 2000))
  const feeRate = Math.max(0, Math.min(0.45, input.feeRate ?? 0.04))
  const targetMarginRate = Math.max(0.02, Math.min(0.35, input.targetMarginRate ?? 0.1))
  const stockQty = Math.max(0, Math.floor(input.currentStockQty))

  const roundUp100 = (n: number) => Math.ceil(n / 100) * 100

  const tiers: Array<{ qty: 1 | 2 | 3; label: string }> = [
    { qty: 1, label: '단품 (1개)' },
    { qty: 2, label: '2개 (1+1) 묶음' },
    { qty: 3, label: '3개 묶음' },
  ]

  let singleBreakEvenUnit = 0

  return tiers.map(({ qty, label }) => {
    const productCostKrw = roundNum(input.unitCostKrw! * qty, 0)
    const totalDirectCostKrw = productCostKrw + shippingAndBoxKrw
    const breakEvenPriceKrw = roundUp100(totalDirectCostKrw / (1 - feeRate))
    const breakEvenPerUnitKrw = Math.round(breakEvenPriceKrw / qty)

    if (qty === 1) {
      singleBreakEvenUnit = breakEvenPerUnitKrw
    }

    const perUnitSavingsRateVsSingle =
      qty === 1 || singleBreakEvenUnit <= 0
        ? 0
        : roundNum(Math.max(0, (singleBreakEvenUnit - breakEvenPerUnitKrw) / singleBreakEvenUnit), 4)

    const denom = Math.max(0.15, 1 - feeRate - targetMarginRate)
    const recommendedPriceKrw = Math.max(breakEvenPriceKrw + 100, roundUp100(totalDirectCostKrw / denom))
    const recommendedPerUnitKrw = Math.round(recommendedPriceKrw / qty)
    const recommendedFeeKrw = roundNum(recommendedPriceKrw * feeRate, 0)
    const recommendedNetProfitKrw = roundNum(
      recommendedPriceKrw - recommendedFeeKrw - totalDirectCostKrw,
      0,
    )
    const recommendedMarginRate = roundNum(safeDiv(recommendedNetProfitKrw, recommendedPriceKrw), 4)
    const estimatedOrdersToClear = stockQty > 0 ? Math.ceil(stockQty / qty) : 0

    return {
      bundleQty: qty,
      label,
      productCostKrw,
      shippingAndBoxKrw,
      totalDirectCostKrw,
      breakEvenPriceKrw,
      breakEvenPerUnitKrw,
      perUnitSavingsRateVsSingle,
      recommendedPriceKrw,
      recommendedPerUnitKrw,
      recommendedFeeKrw,
      recommendedNetProfitKrw,
      recommendedMarginRate,
      estimatedOrdersToClear,
    }
  })
}
