import ExcelJS from 'exceljs'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  cancelledWaybillRecalls,
  claims,
  inventory,
  orders,
  products,
  type UnshippedReprintQueueItemPayload,
} from '@/lib/db/schema'
import { resolveMarketplaceDisplayName } from '@/lib/marketplace/collect-options'
import {
  buildInboundReprintQueueView,
  expandOrderComponentsForReprint,
  formatBoxNoToken,
  getKstTodayDateString,
  isOptionalTableMissingError,
  loadUnifiedInboundSupply,
  matchSupplyLinesForItem,
  mergeBoxNoSegments,
  normalizeInboundMatchName,
  normalizeIsoDate,
  normalizeSkuKey,
  type InboundReprintQueueView,
  type UnifiedInboundSupplyLine,
} from '@/lib/shipping/inbound-reprint-queue'

const CANCEL_TEXT_RE = /(취소|cancel|출고중지|발송중지|배송취소)/i

export interface UnloadingPicklistSkuRow {
  rank: number
  category: string
  sku: string
  productName: string
  optionName: string | null
  productDisplayName: string
  location: string | null
  boxNo: string | null
  palletTag: string | null
  inboundQty: number
  separateQty: number
  remainingPutawayQty: number
  invoiceCount: number
  supplyStatus: '충족' | '부족'
  shortageQty: number
  hasCompanionNormalItems: boolean
  pendingRecallOrderCount: number
  scheduleTitles: string[]
  note: string
}

export interface UnloadingPicklistOrderDetailRow {
  seq: number
  marketplaceId: string
  marketplaceName: string
  marketplaceOrderId: string
  isCombined: boolean
  combinedItemCount: number
  combinedLabel: string
  role: 'unloading_pick' | 'companion_warehouse_pick'
  roleLabel: string
  sku: string
  productName: string
  optionName: string | null
  productDisplayName: string
  requiredQty: number
  boxNo: string | null
  location: string | null
  sourceBucket: 'reprint_queue' | 'pending_recall'
  note: string
}

export interface UnloadingPicklistNextVesselSkuRow {
  category: string
  sku: string
  productName: string
  optionName: string | null
  productDisplayName: string
  waitingOrderCount: number
  requiredQty: number
  expectedDate: string | null
  scheduleTitle: string | null
  note: string
}

export interface UnloadingPicklistCancelBlockedRow {
  category: string
  marketplaceId: string
  marketplaceName: string
  marketplaceOrderId: string
  sku: string
  productName: string
  optionName: string | null
  productDisplayName: string
  quantity: number
  matchesTodayInbound: boolean
  boxNo: string | null
  reason: string
}

export interface InboundUnloadingPicklistSummary {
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

export interface InboundUnloadingPicklistReport {
  targetDate: string
  selectedScheduleKey: string | null
  generatedAt: string
  filename: string
  summary: InboundUnloadingPicklistSummary
  unloadingPicklist: UnloadingPicklistSkuRow[]
  orderDetails: UnloadingPicklistOrderDetailRow[]
  nextVesselWaiting: UnloadingPicklistNextVesselSkuRow[]
  cancelBlocked: UnloadingPicklistCancelBlockedRow[]
  shareText: string
}

function formatProductDisplay(productName: string, optionName?: string | null): string {
  const name = productName.trim()
  const opt = optionName?.trim()
  if (!opt || opt === '-' || name.includes(opt)) return name
  return `${name} / ${opt}`
}

function formatShortDateMmDd(isoDate: string): string {
  const match = isoDate.match(/^\d{4}-(\d{2})-(\d{2})$/)
  if (!match) return isoDate
  return `${Number.parseInt(match[1], 10)}/${Number.parseInt(match[2], 10)}`
}

function sanitizeCancelReason(raw?: string | null): string {
  if (!raw) return '취소 차단 — 출고 금지'
  const trimmed = raw.trim()
  if (!trimmed) return '취소 차단 — 출고 금지'
  // Strip any phone-like sequences just in case
  const safe = trimmed.replace(/\b0\d{1,2}[-.\s]?\d{3,4}[-.\s]?\d{4}\b/g, '[비공개]')
  return safe.length > 80 ? `${safe.slice(0, 77)}...` : safe
}

export function formatUnloadingPicklistShareText(params: {
  targetDate: string
  summary: InboundUnloadingPicklistSummary
  unloadingPicklist: UnloadingPicklistSkuRow[]
}): string {
  const { targetDate, summary, unloadingPicklist } = params
  const mmdd = formatShortDateMmDd(targetDate)

  if (unloadingPicklist.length === 0) {
    const extras: string[] = []
    if (summary.nextVesselSkuCount > 0) {
      extras.push(`차기항차 대기 ${summary.nextVesselSkuCount}종(${summary.nextVesselQty}개)`)
    }
    if (summary.cancelBlockedMatchingTodayCount > 0) {
      extras.push(`금일입고 취소 출고금지 주의 ${summary.cancelBlockedMatchingTodayCount}건`)
    }
    return `[${mmdd} 입고 하차 즉시 분리 피킹표] 창고 적치 전 하차 즉시 분리 대상 없음${
      extras.length > 0 ? ` (${extras.join(' · ')})` : ''
    }`
  }

  const lines: string[] = [
    `[${mmdd} 입고 하차 즉시 분리 피킹표] 창고 적치 전 총 ${summary.skuCount}종 ${summary.totalSeparateQty}개 선분리 → 미발송 ${summary.shippableOrderCount}송장 즉시 출고 가능`,
  ]

  for (const row of unloadingPicklist) {
    const boxPart = row.boxNo ? `박스 ${row.boxNo}` : '박스 미확인'
    const locPart = row.location ? ` · 위치 ${row.location}` : ''
    lines.push(
      `- ${boxPart} | ${row.productDisplayName} (${row.sku}) | 분리 ${row.separateQty}개 (입고 ${row.inboundQty}개 중 잔여 ${row.remainingPutawayQty}개 적치)${locPart}`,
    )
  }

  const footers: string[] = []
  if (summary.companionNormalLineCount > 0) {
    footers.push(`합포장 동반정상 ${summary.companionNormalLineCount}건 창고 선반 동반 피킹`)
  }
  if (summary.cancelBlockedMatchingTodayCount > 0) {
    footers.push(`금일입고 SKU 취소 출고금지 주의 ${summary.cancelBlockedMatchingTodayCount}건 별도 제외`)
  }
  if (footers.length > 0) {
    lines.push(`※ ${footers.join(' / ')}`)
  }

  return lines.join('\n')
}

async function loadWarehouseLocationsBySku(
  workspaceUserId: string,
  skus: string[],
): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  const normSkus = Array.from(new Set(skus.map(normalizeSkuKey).filter(Boolean)))
  if (normSkus.length === 0) return result

  try {
    const prodRows = await db
      .select({
        internalSku: products.internalSku,
        warehouseLocation: products.warehouseLocation,
        metadata: products.metadata,
      })
      .from(products)
      .where(
        and(
          eq(products.userId, workspaceUserId),
          inArray(sql`UPPER(TRIM(${products.internalSku}))`, normSkus),
        ),
      )
    for (const p of prodRows) {
      const key = normalizeSkuKey(p.internalSku)
      const meta = p.metadata && typeof p.metadata === 'object' ? (p.metadata as Record<string, unknown>) : {}
      const rawMetaLoc =
        meta.warehouseLocation ?? meta.pickingLocation ?? meta.location ?? meta.sectorCode
      const metaLoc = typeof rawMetaLoc === 'string' && rawMetaLoc.trim() && rawMetaLoc.trim() !== '-'
        ? rawMetaLoc.trim()
        : null
      const loc =
        (p.warehouseLocation && p.warehouseLocation.trim() && p.warehouseLocation.trim() !== '-'
          ? p.warehouseLocation.trim()
          : null) ?? metaLoc
      if (key && loc && !result.has(key)) result.set(key, loc)
    }
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }

  try {
    const invRows = await db
      .select({
        sku: inventory.sku,
        sectorCode: sql<string | null>`MAX(NULLIF(TRIM(${inventory.sectorCode}), ''))`,
      })
      .from(inventory)
      .where(
        and(
          eq(inventory.userId, workspaceUserId),
          inArray(sql`UPPER(TRIM(${inventory.sku}))`, normSkus),
        ),
      )
      .groupBy(inventory.sku)
    for (const row of invRows) {
      const key = normalizeSkuKey(row.sku)
      const loc = row.sectorCode?.trim() || null
      if (key && loc && loc !== '-' && !result.has(key)) result.set(key, loc)
    }
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }

  return result
}

export async function buildInboundUnloadingPicklist(
  workspaceUserId: string,
  options: {
    targetDate?: string | null
    scheduleKey?: string | null
    precomputedView?: InboundReprintQueueView
  } = {},
): Promise<InboundUnloadingPicklistReport> {
  const targetDate = normalizeIsoDate(options.targetDate ?? null) ?? getKstTodayDateString()
  const selectedScheduleKey = options.scheduleKey?.trim() || null

  const view =
    options.precomputedView
    ?? (await buildInboundReprintQueueView(workspaceUserId, {
      targetDate,
      scheduleKey: selectedScheduleKey,
    }))

  const { supplyLines } = await loadUnifiedInboundSupply(workspaceUserId, targetDate)
  const targetSupplyLines: UnifiedInboundSupplyLine[] = selectedScheduleKey
    ? supplyLines.filter((line) => line.scheduleKey === selectedScheduleKey)
    : supplyLines.filter((line) => line.expectedDate === targetDate)
  const futureSupplyLines: UnifiedInboundSupplyLine[] = supplyLines
    .filter((line) => line.expectedDate > targetDate)
    .sort((a, b) => a.expectedDate.localeCompare(b.expectedDate))

  // Aggregate today's supply lines per SKU (preserving multi-box labels & total inbound qty)
  interface SupplySkuAgg {
    sku: string
    normSku: string
    productName: string
    optionName: string | null
    inboundQty: number
    boxSegments: Array<{ boxNo: string | null; qty: number }>
    palletTags: Set<string>
    location: string | null
    scheduleTitles: Set<string>
  }
  const todaySupplyAggByKey = new Map<string, SupplySkuAgg>()
  for (const line of targetSupplyLines) {
    const normSku = line.normalizedSku
    const key = normSku || `NAME::${line.normalizedProductName}`
    const existing = todaySupplyAggByKey.get(key)
    if (existing) {
      existing.inboundQty += line.expectedQty
      if (line.boxNo) existing.boxSegments.push({ boxNo: line.boxNo, qty: line.expectedQty })
      if (line.palletTag) existing.palletTags.add(line.palletTag)
      if (!existing.location && line.location) existing.location = line.location
      existing.scheduleTitles.add(line.title)
    } else {
      todaySupplyAggByKey.set(key, {
        sku: line.sku ?? line.productCode ?? line.productName,
        normSku,
        productName: line.productName,
        optionName: line.optionName,
        inboundQty: line.expectedQty,
        boxSegments: line.boxNo ? [{ boxNo: line.boxNo, qty: line.expectedQty }] : [],
        palletTags: line.palletTag ? new Set([line.palletTag]) : new Set(),
        location: line.location,
        scheduleTitles: new Set([line.title]),
      })
    }
  }

  function findTodaySupplyAgg(sku: string | null, productName: string): SupplySkuAgg | null {
    const normSku = normalizeSkuKey(sku)
    if (normSku && todaySupplyAggByKey.has(normSku)) {
      return todaySupplyAggByKey.get(normSku)!
    }
    const normName = normalizeInboundMatchName(productName)
    if (normName) {
      const exact = todaySupplyAggByKey.get(`NAME::${normName}`)
      if (exact) return exact
      for (const agg of todaySupplyAggByKey.values()) {
        const aggNorm = normalizeInboundMatchName(agg.productName)
        if (
          aggNorm === normName
          || (aggNorm.length >= 4 && aggNorm.includes(normName))
          || (normName.length >= 4 && normName.includes(aggNorm))
        ) {
          return agg
        }
      }
    }
    return null
  }

  // Track already-seen queue orders/waybills so pending_recall entries never double-count
  const seenTrackingNumbers = new Set<string>()
  const seenOrderKeys = new Set<string>()
  for (const row of [
    ...view.todayMatched,
    ...view.futureOrOverflow,
    ...view.unscheduled,
    ...view.cancelledExcluded,
    ...view.reprinted,
  ]) {
    if (row.normalizedDiscardedTrackingNumber) {
      seenTrackingNumbers.add(row.normalizedDiscardedTrackingNumber)
    }
    seenOrderKeys.add(`${row.marketplaceId}::${row.marketplaceOrderId}`)
  }

  // Track remaining pool for pending soldout recalls (after reprint_queue todayMatched deductions)
  const remainingTodayQtyByKey = new Map<string, number>()
  for (const [key, agg] of todaySupplyAggByKey) {
    remainingTodayQtyByKey.set(key, agg.inboundQty)
  }

  // Accumulators for Sheet 1 (unloadingPicklist), Sheet 2 (orderDetails), Sheet 3 (nextVessel & cancelBlocked)
  interface PicklistAccumulator {
    key: string
    sku: string
    productName: string
    optionName: string | null
    location: string | null
    boxNo: string | null
    palletTag: string | null
    inboundQty: number
    separateQty: number
    invoiceKeys: Set<string>
    hasCompanionNormalItems: boolean
    pendingRecallOrderKeys: Set<string>
    scheduleTitles: Set<string>
  }
  const picklistByKey = new Map<string, PicklistAccumulator>()

  interface OrderLineDraft {
    orderKey: string
    bundleKey: string
    marketplaceId: string
    marketplaceName: string
    marketplaceOrderId: string
    role: 'unloading_pick' | 'companion_warehouse_pick'
    sku: string
    productName: string
    optionName: string | null
    requiredQty: number
    boxNo: string | null
    location: string | null
    sourceBucket: 'reprint_queue' | 'pending_recall'
    hasCompanion: boolean
  }
  const orderLineDrafts: OrderLineDraft[] = []
  const shippableOrderKeySet = new Set<string>()

  function recordUnloadingPick(params: {
    supplyAgg: SupplySkuAgg | null
    sku: string
    productName: string
    optionName: string | null
    qty: number
    orderKey: string
    hasCompanion: boolean
    isPendingRecall: boolean
    fallbackBoxNo?: string | null
    fallbackPalletTag?: string | null
    fallbackLocation?: string | null
  }) {
    const key =
      params.supplyAgg
        ? (params.supplyAgg.normSku || `NAME::${normalizeInboundMatchName(params.supplyAgg.productName)}`)
        : (normalizeSkuKey(params.sku) || `NAME::${normalizeInboundMatchName(params.productName)}`)
    const mergedBox = params.supplyAgg
      ? mergeBoxNoSegments(params.supplyAgg.boxSegments)
      : formatBoxNoToken(params.fallbackBoxNo)
    const mergedPallet =
      params.supplyAgg && params.supplyAgg.palletTags.size > 0
        ? Array.from(params.supplyAgg.palletTags).join(', ')
        : params.fallbackPalletTag ?? null
    const resolvedLocation = params.supplyAgg?.location ?? params.fallbackLocation ?? null
    const inboundQty = params.supplyAgg?.inboundQty ?? 0

    let acc = picklistByKey.get(key)
    if (!acc) {
      acc = {
        key,
        sku: params.supplyAgg?.sku ?? params.sku,
        productName: params.supplyAgg?.productName ?? params.productName,
        optionName: params.supplyAgg?.optionName ?? params.optionName,
        location: resolvedLocation,
        boxNo: mergedBox,
        palletTag: mergedPallet,
        inboundQty,
        separateQty: 0,
        invoiceKeys: new Set(),
        hasCompanionNormalItems: false,
        pendingRecallOrderKeys: new Set(),
        scheduleTitles: new Set(params.supplyAgg ? Array.from(params.supplyAgg.scheduleTitles) : []),
      }
      picklistByKey.set(key, acc)
    }

    acc.separateQty += params.qty
    acc.invoiceKeys.add(params.orderKey)
    if (params.hasCompanion) acc.hasCompanionNormalItems = true
    if (params.isPendingRecall) acc.pendingRecallOrderKeys.add(params.orderKey)

    if (remainingTodayQtyByKey.has(key)) {
      remainingTodayQtyByKey.set(key, Math.max(0, (remainingTodayQtyByKey.get(key) ?? 0) - params.qty))
    }
  }

  // 1) Process todayMatched entries from unshipped_reprint_queue
  for (const entry of view.todayMatched) {
    const orderKey = `${entry.marketplaceId}::${entry.marketplaceOrderId}`
    const bundleKey = entry.normalizedDiscardedTrackingNumber || orderKey
    shippableOrderKeySet.add(orderKey)

    const hasCompanion = entry.items.some((it) => it.satisfiedByWarehouseStock === true)

    for (const item of entry.items) {
      const skuText = item.sku?.trim() || item.productName
      if (item.matchedTodayQty > 0) {
        const supplyAgg = findTodaySupplyAgg(item.sku, item.productName)
        const boxNo = supplyAgg
          ? mergeBoxNoSegments(supplyAgg.boxSegments)
          : formatBoxNoToken(item.matchedBoxNo)
        const location = supplyAgg?.location ?? item.matchedLocation ?? null

        recordUnloadingPick({
          supplyAgg,
          sku: skuText,
          productName: item.productName,
          optionName: item.optionName,
          qty: item.matchedTodayQty,
          orderKey,
          hasCompanion,
          isPendingRecall: false,
          fallbackBoxNo: item.matchedBoxNo,
          fallbackPalletTag: item.matchedPalletTag,
          fallbackLocation: item.matchedLocation,
        })

        orderLineDrafts.push({
          orderKey,
          bundleKey,
          marketplaceId: entry.marketplaceId,
          marketplaceName: entry.marketplaceName,
          marketplaceOrderId: entry.marketplaceOrderId,
          role: 'unloading_pick',
          sku: supplyAgg?.sku ?? skuText,
          productName: item.productName,
          optionName: item.optionName,
          requiredQty: item.matchedTodayQty,
          boxNo,
          location,
          sourceBucket: 'reprint_queue',
          hasCompanion,
        })
      }

      if (item.satisfiedByWarehouseStock && item.quantity > item.matchedTodayQty) {
        const compQty = item.quantity - item.matchedTodayQty
        orderLineDrafts.push({
          orderKey,
          bundleKey,
          marketplaceId: entry.marketplaceId,
          marketplaceName: entry.marketplaceName,
          marketplaceOrderId: entry.marketplaceOrderId,
          role: 'companion_warehouse_pick',
          sku: skuText,
          productName: item.productName,
          optionName: item.optionName,
          requiredQty: compQty,
          boxNo: null,
          location: null,
          sourceBucket: 'reprint_queue',
          hasCompanion: true,
        })
      }
    }
  }

  // 2) Also cross-aggregate pending soldout_unshipped recalls + collect cancel recalls for Sheet 3 warnings
  interface NextVesselAcc {
    category: string
    sku: string
    productName: string
    optionName: string | null
    waitingOrderKeys: Set<string>
    requiredQty: number
    expectedDate: string | null
    scheduleTitle: string | null
  }
  const nextVesselByKey = new Map<string, NextVesselAcc>()

  function recordNextVesselWaiting(params: {
    sku: string
    productName: string
    optionName: string | null
    qty: number
    orderKey: string
    expectedDate: string | null
    scheduleTitle: string | null
    isTodayOverflow: boolean
  }) {
    const normSku = normalizeSkuKey(params.sku)
    const key = normSku || `NAME::${normalizeInboundMatchName(params.productName)}`
    const category = params.isTodayOverflow
      ? '당일수량 초과'
      : params.expectedDate
        ? '추후입고 대기'
        : '입고일정 미확인'
    const existing = nextVesselByKey.get(key)
    if (existing) {
      existing.requiredQty += params.qty
      existing.waitingOrderKeys.add(params.orderKey)
      if (params.expectedDate && (!existing.expectedDate || params.expectedDate < existing.expectedDate)) {
        existing.expectedDate = params.expectedDate
        existing.scheduleTitle = params.scheduleTitle
      }
    } else {
      nextVesselByKey.set(key, {
        category,
        sku: params.sku,
        productName: params.productName,
        optionName: params.optionName,
        waitingOrderKeys: new Set([params.orderKey]),
        requiredQty: params.qty,
        expectedDate: params.expectedDate,
        scheduleTitle: params.scheduleTitle,
      })
    }
  }

  for (const entry of [...view.futureOrOverflow, ...view.unscheduled]) {
    const orderKey = `${entry.marketplaceId}::${entry.marketplaceOrderId}`
    for (const item of entry.items) {
      if (item.shortageTodayQty <= 0) continue
      const skuText = item.sku?.trim() || item.productName
      const matchesToday = Boolean(findTodaySupplyAgg(item.sku, item.productName))
      recordNextVesselWaiting({
        sku: skuText,
        productName: item.productName,
        optionName: item.optionName,
        qty: item.shortageTodayQty,
        orderKey,
        expectedDate: item.nextExpectedDate,
        scheduleTitle: item.nextScheduleTitle,
        isTodayOverflow: matchesToday,
      })
    }
  }

  const cancelBlocked: UnloadingPicklistCancelBlockedRow[] = []
  const seenCancelKeys = new Set<string>()

  function addCancelBlocked(params: {
    marketplaceId: string
    marketplaceOrderId: string
    sku: string
    productName: string
    optionName: string | null
    quantity: number
    reason: string
  }) {
    const normSku = normalizeSkuKey(params.sku)
    const dedupKey = `${params.marketplaceId}::${params.marketplaceOrderId}::${normSku || normalizeInboundMatchName(params.productName)}`
    if (seenCancelKeys.has(dedupKey)) return
    seenCancelKeys.add(dedupKey)

    const todayAgg = findTodaySupplyAgg(params.sku, params.productName)
    const matchesTodayInbound = Boolean(todayAgg)
    cancelBlocked.push({
      category: matchesTodayInbound ? '금일입고 SKU 취소주의' : '대기중 취소제외',
      marketplaceId: params.marketplaceId,
      marketplaceName: resolveMarketplaceDisplayName(params.marketplaceId),
      marketplaceOrderId: params.marketplaceOrderId,
      sku: todayAgg?.sku ?? params.sku,
      productName: params.productName,
      optionName: params.optionName,
      productDisplayName: formatProductDisplay(params.productName, params.optionName),
      quantity: Math.max(1, params.quantity),
      matchesTodayInbound,
      boxNo: todayAgg ? mergeBoxNoSegments(todayAgg.boxSegments) : null,
      reason: sanitizeCancelReason(params.reason),
    })
  }

  for (const entry of view.cancelledExcluded) {
    for (const item of entry.items) {
      addCancelBlocked({
        marketplaceId: entry.marketplaceId,
        marketplaceOrderId: entry.marketplaceOrderId,
        sku: item.sku?.trim() || item.productName,
        productName: item.productName,
        optionName: item.optionName,
        quantity: item.quantity,
        reason: entry.cancelExcludeReason ?? '대기 중 취소 자동 제외',
      })
    }
  }

  // Load cancelled_waybill_recalls for:
  //  (a) pending soldout_unshipped recalls not yet in unshipped_reprint_queue
  //  (b) cancel / partial_cancel recalls matching today's inbound SKUs (for Sheet 3 warning!)
  try {
    const recallRows = await db
      .select()
      .from(cancelledWaybillRecalls)
      .where(eq(cancelledWaybillRecalls.userId, workspaceUserId))

    const pendingSoldoutRecalls = recallRows.filter(
      (r) =>
        r.recallCategory === 'soldout_unshipped'
        && r.recallStatus === 'pending'
        && !seenTrackingNumbers.has(r.normalizedTrackingNumber)
        && !(
          r.externalMarketplaceId
          && r.externalMarketplaceOrderId
          && seenOrderKeys.has(`${r.externalMarketplaceId}::${r.externalMarketplaceOrderId}`)
        ),
    )

    const cancelRecalls = recallRows.filter(
      (r) => r.recallCategory === 'cancel' || r.recallCategory === 'partial_cancel',
    )

    // Preload linked order statuses & active cancel claims for pendingSoldoutRecalls
    const pendingOrderIds = Array.from(
      new Set(
        pendingSoldoutRecalls
          .map((r) => r.externalOrderId)
          .filter((id): id is string => Boolean(id)),
      ),
    )
    const pendingMktOrderIds = Array.from(
      new Set(
        pendingSoldoutRecalls
          .map((r) => r.externalMarketplaceOrderId)
          .filter((v): v is string => Boolean(v)),
      ),
    )

    const cancelRecallMktKeys = new Set<string>()
    for (const cr of cancelRecalls) {
      if (cr.externalMarketplaceId && cr.externalMarketplaceOrderId) {
        cancelRecallMktKeys.add(`${cr.externalMarketplaceId}::${cr.externalMarketplaceOrderId}`)
      }
      // Also record cancel recalls matching today's inbound SKUs in Sheet 3 cancelBlocked!
      const snap = (cr.snapshot ?? {}) as Record<string, unknown>
      const blockedOrders = Array.isArray(snap.blockedOrders)
        ? (snap.blockedOrders as Array<{
            marketplaceId?: string
            marketplaceOrderId?: string
            blockReason?: string
            items?: Array<{ sku?: string | null; productName?: string; optionText?: string | null; quantity?: number }>
          }>)
        : []
      if (blockedOrders.length > 0) {
        for (const bo of blockedOrders) {
          const mktId = bo.marketplaceId ?? cr.externalMarketplaceId ?? 'unknown'
          const mktOrdId = bo.marketplaceOrderId ?? cr.externalMarketplaceOrderId ?? cr.trackingNumber
          for (const it of bo.items ?? []) {
            const sku = it.sku?.trim() || cr.externalSku?.trim() || ''
            const pName = it.productName?.trim() || cr.externalProductName?.trim() || sku || '취소 상품'
            if (findTodaySupplyAgg(sku || null, pName)) {
              addCancelBlocked({
                marketplaceId: mktId,
                marketplaceOrderId: mktOrdId,
                sku: sku || pName,
                productName: pName,
                optionName: it.optionText ?? cr.externalOptionName ?? null,
                quantity: it.quantity ?? cr.externalQuantity ?? 1,
                reason: bo.blockReason ?? cr.externalReason ?? '취소 송장 차단 — 출고 금지',
              })
            }
          }
        }
      } else if (cr.externalSku || cr.externalProductName) {
        const sku = cr.externalSku?.trim() || ''
        const pName = cr.externalProductName?.trim() || sku || '취소 상품'
        if (findTodaySupplyAgg(sku || null, pName)) {
          addCancelBlocked({
            marketplaceId: cr.externalMarketplaceId ?? 'unknown',
            marketplaceOrderId: cr.externalMarketplaceOrderId ?? cr.trackingNumber,
            sku: sku || pName,
            productName: pName,
            optionName: cr.externalOptionName ?? null,
            quantity: cr.externalQuantity ?? 1,
            reason: cr.externalReason ?? '취소 송장 차단 — 출고 금지',
          })
        }
      }
    }

    if (pendingSoldoutRecalls.length > 0) {
      const linkedOrders =
        pendingOrderIds.length > 0 || pendingMktOrderIds.length > 0
          ? await db
              .select({
                id: orders.id,
                marketplaceId: orders.marketplaceId,
                marketplaceOrderId: orders.marketplaceOrderId,
                status: orders.status,
                marketplaceStatus: orders.marketplaceStatus,
                marketplaceCollectionStatus: orders.marketplaceCollectionStatus,
              })
              .from(orders)
              .where(
                and(
                  eq(orders.userId, workspaceUserId),
                  pendingOrderIds.length > 0 && pendingMktOrderIds.length > 0
                    ? sql`(${inArray(orders.id, pendingOrderIds)} OR ${inArray(orders.marketplaceOrderId, pendingMktOrderIds)})`
                    : pendingOrderIds.length > 0
                      ? inArray(orders.id, pendingOrderIds)
                      : inArray(orders.marketplaceOrderId, pendingMktOrderIds),
                ),
              )
          : []

      const linkedOrderById = new Map(linkedOrders.map((o) => [o.id, o]))
      const linkedOrderByMktKey = new Map(
        linkedOrders.map((o) => [`${o.marketplaceId}::${o.marketplaceOrderId}`, o]),
      )

      const activeClaims = await db
        .select({
          orderId: claims.orderId,
          marketplaceId: claims.marketplaceId,
          reason: claims.reason,
          claimStatus: claims.claimStatus,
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
      const cancelClaimByOrderId = new Map<string, string>()
      const cancelClaimByMktKey = new Map<string, string>()
      for (const cl of activeClaims) {
        const lbl = cl.reason?.trim() || `취소 클레임(${cl.claimStatus})`
        if (cl.orderId) cancelClaimByOrderId.set(cl.orderId, lbl)
        const rawMkt =
          cl.rawData && typeof cl.rawData === 'object'
            ? String((cl.rawData as Record<string, unknown>).marketplaceOrderId ?? '').trim()
            : ''
        if (rawMkt) cancelClaimByMktKey.set(`${cl.marketplaceId}::${rawMkt}`, lbl)
      }

      const expandedByOrderId = await expandOrderComponentsForReprint(
        workspaceUserId,
        linkedOrders.map((o) => o.id),
      )

      // Collect SKUs to load current inventory for companion normal item checks
      const recallSkus = new Set<string>()
      const recallItemSets: Array<{
        rec: (typeof pendingSoldoutRecalls)[number]
        marketplaceId: string
        marketplaceOrderId: string
        orderKey: string
        items: UnshippedReprintQueueItemPayload[]
        cancelReason: string | null
      }> = []

      for (const rec of pendingSoldoutRecalls) {
        const mktId = rec.externalMarketplaceId ?? 'unknown'
        const mktOrdId = rec.externalMarketplaceOrderId ?? `UNSHIPPED-${rec.normalizedTrackingNumber}`
        const orderKey = `${mktId}::${mktOrdId}`
        const linked =
          (rec.externalOrderId ? linkedOrderById.get(rec.externalOrderId) : undefined)
          ?? linkedOrderByMktKey.get(orderKey)

        let cancelReason: string | null = null
        if (linked) {
          if (linked.status === 'cancelled') cancelReason = '주문 상태 취소완료'
          else if (linked.marketplaceCollectionStatus === 'cancelled') cancelReason = '마켓 수집 상태 취소'
          else if (linked.marketplaceStatus && CANCEL_TEXT_RE.test(linked.marketplaceStatus)) {
            cancelReason = `마켓 상태 취소계열(${linked.marketplaceStatus})`
          } else if (cancelClaimByOrderId.has(linked.id)) {
            cancelReason = cancelClaimByOrderId.get(linked.id)!
          }
        }
        if (!cancelReason && cancelClaimByMktKey.has(orderKey)) {
          cancelReason = cancelClaimByMktKey.get(orderKey)!
        }
        if (!cancelReason && cancelRecallMktKeys.has(orderKey)) {
          cancelReason = '취소 송장 등록됨'
        }

        let items: UnshippedReprintQueueItemPayload[] =
          linked && (expandedByOrderId.get(linked.id)?.length ?? 0) > 0
            ? expandedByOrderId.get(linked.id)!
            : []
        if (items.length === 0) {
          const snap = (rec.snapshot ?? {}) as Record<string, unknown>
          const blockedOrders = Array.isArray(snap.blockedOrders)
            ? (snap.blockedOrders as Array<{
                items?: Array<{ sku?: string | null; productName?: string; optionText?: string | null; quantity?: number }>
              }>)
            : []
          const snapItems = blockedOrders.flatMap((bo) =>
            (bo.items ?? []).map((it) => ({
              sku: it.sku ?? rec.externalSku ?? null,
              productName: it.productName ?? rec.externalProductName ?? rec.externalSku ?? '미발송 상품',
              optionName: it.optionText ?? rec.externalOptionName ?? null,
              quantity: Math.max(1, it.quantity ?? rec.externalQuantity ?? 1),
            })),
          )
          items =
            snapItems.length > 0
              ? snapItems
              : [
                  {
                    sku: rec.externalSku ?? null,
                    productName: rec.externalProductName ?? rec.externalSku ?? '미발송 상품',
                    optionName: rec.externalOptionName ?? null,
                    quantity: Math.max(1, rec.externalQuantity ?? 1),
                  },
                ]
        }

        for (const it of items) {
          if (it.sku?.trim()) recallSkus.add(it.sku.trim())
        }
        recallItemSets.push({
          rec,
          marketplaceId: mktId,
          marketplaceOrderId: mktOrdId,
          orderKey,
          items,
          cancelReason,
        })
      }

      const recallStockBySku = new Map<string, number>()
      if (recallSkus.size > 0) {
        try {
          const invRows = await db
            .select({
              sku: inventory.sku,
              stock: sql<number>`COALESCE(SUM(${inventory.availableStock}), 0)::int`,
            })
            .from(inventory)
            .where(and(eq(inventory.userId, workspaceUserId), inArray(inventory.sku, Array.from(recallSkus))))
            .groupBy(inventory.sku)
          for (const r of invRows) {
            recallStockBySku.set(normalizeSkuKey(r.sku), Number(r.stock))
          }
        } catch (error) {
          if (!isOptionalTableMissingError(error)) throw error
        }
      }

      for (const entry of recallItemSets) {
        if (entry.cancelReason) {
          for (const it of entry.items) {
            addCancelBlocked({
              marketplaceId: entry.marketplaceId,
              marketplaceOrderId: entry.marketplaceOrderId,
              sku: it.sku?.trim() || it.productName,
              productName: it.productName,
              optionName: it.optionName ?? null,
              quantity: it.quantity,
              reason: entry.cancelReason,
            })
          }
          continue
        }

        const simulated = new Map(remainingTodayQtyByKey)
        let allSatisfied = entry.items.length > 0
        let anyTodayMatched = false
        const evaluated: Array<{
          item: UnshippedReprintQueueItemPayload
          supplyAgg: SupplySkuAgg | null
          matchedTodayQty: number
          shortageQty: number
          companionWarehouse: boolean
          nextFuture: UnifiedInboundSupplyLine | null
        }> = []

        for (const item of entry.items) {
          const need = Math.max(1, item.quantity)
          const supplyAgg = findTodaySupplyAgg(item.sku, item.productName)
          const aggKey = supplyAgg
            ? (supplyAgg.normSku || `NAME::${normalizeInboundMatchName(supplyAgg.productName)}`)
            : null
          let matchedTodayQty = 0
          if (aggKey && (simulated.get(aggKey) ?? 0) > 0) {
            const avail = simulated.get(aggKey)!
            matchedTodayQty = Math.min(avail, need)
            simulated.set(aggKey, avail - matchedTodayQty)
          }
          if (matchedTodayQty > 0) anyTodayMatched = true
          const shortage = need - matchedTodayQty
          const stock = item.sku ? (recallStockBySku.get(normalizeSkuKey(item.sku)) ?? 0) : 0
          const companionWarehouse = shortage > 0 && entry.items.length > 1 && stock >= shortage
          const nextFuture = matchSupplyLinesForItem(item, futureSupplyLines)[0] ?? null
          if (shortage > 0 && !companionWarehouse) {
            allSatisfied = false
          }
          evaluated.push({
            item,
            supplyAgg,
            matchedTodayQty,
            shortageQty: companionWarehouse ? 0 : shortage,
            companionWarehouse,
            nextFuture,
          })
        }

        if (allSatisfied && anyTodayMatched) {
          shippableOrderKeySet.add(entry.orderKey)
          const hasCompanion = evaluated.some((e) => e.companionWarehouse)
          const bundleKey = entry.rec.normalizedTrackingNumber || entry.orderKey
          for (const ev of evaluated) {
            const skuText = ev.item.sku?.trim() || ev.item.productName
            if (ev.matchedTodayQty > 0) {
              const boxNo = ev.supplyAgg ? mergeBoxNoSegments(ev.supplyAgg.boxSegments) : null
              recordUnloadingPick({
                supplyAgg: ev.supplyAgg,
                sku: skuText,
                productName: ev.item.productName,
                optionName: ev.item.optionName ?? null,
                qty: ev.matchedTodayQty,
                orderKey: entry.orderKey,
                hasCompanion,
                isPendingRecall: true,
              })
              orderLineDrafts.push({
                orderKey: entry.orderKey,
                bundleKey,
                marketplaceId: entry.marketplaceId,
                marketplaceName: resolveMarketplaceDisplayName(entry.marketplaceId),
                marketplaceOrderId: entry.marketplaceOrderId,
                role: 'unloading_pick',
                sku: ev.supplyAgg?.sku ?? skuText,
                productName: ev.item.productName,
                optionName: ev.item.optionName ?? null,
                requiredQty: ev.matchedTodayQty,
                boxNo,
                location: ev.supplyAgg?.location ?? null,
                sourceBucket: 'pending_recall',
                hasCompanion,
              })
            }
            if (ev.companionWarehouse && ev.item.quantity > ev.matchedTodayQty) {
              orderLineDrafts.push({
                orderKey: entry.orderKey,
                bundleKey,
                marketplaceId: entry.marketplaceId,
                marketplaceName: resolveMarketplaceDisplayName(entry.marketplaceId),
                marketplaceOrderId: entry.marketplaceOrderId,
                role: 'companion_warehouse_pick',
                sku: skuText,
                productName: ev.item.productName,
                optionName: ev.item.optionName ?? null,
                requiredQty: ev.item.quantity - ev.matchedTodayQty,
                boxNo: null,
                location: null,
                sourceBucket: 'pending_recall',
                hasCompanion: true,
              })
            }
          }
        } else {
          for (const ev of evaluated) {
            if (ev.shortageQty <= 0) continue
            const skuText = ev.item.sku?.trim() || ev.item.productName
            recordNextVesselWaiting({
              sku: skuText,
              productName: ev.item.productName,
              optionName: ev.item.optionName ?? null,
              qty: ev.shortageQty,
              orderKey: entry.orderKey,
              expectedDate: ev.nextFuture?.expectedDate ?? null,
              scheduleTitle: ev.nextFuture?.title ?? null,
              isTodayOverflow: Boolean(ev.supplyAgg),
            })
          }
        }
      }
    }
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }

  // Enrich warehouse locations for companion normal items (for warehouse shelf picking guidance)
  const companionSkus = orderLineDrafts
    .filter((d) => d.role === 'companion_warehouse_pick' && !d.location)
    .map((d) => d.sku)
  const companionLocations = await loadWarehouseLocationsBySku(workspaceUserId, companionSkus)

  // Compute combined bundle sizes per bundleKey & orderKey
  const lineCountByBundle = new Map<string, number>()
  for (const draft of orderLineDrafts) {
    lineCountByBundle.set(draft.bundleKey, (lineCountByBundle.get(draft.bundleKey) ?? 0) + 1)
  }

  const orderDetails: UnloadingPicklistOrderDetailRow[] = orderLineDrafts.map((draft, idx) => {
    const combinedItemCount = lineCountByBundle.get(draft.bundleKey) ?? 1
    const isCombined = combinedItemCount > 1
    const resolvedLocation =
      draft.location ?? companionLocations.get(normalizeSkuKey(draft.sku)) ?? null
    const note =
      draft.role === 'companion_warehouse_pick'
        ? resolvedLocation
          ? `창고 선반 동반 피킹 (${resolvedLocation})`
          : '창고 선반 동반 피킹'
        : [
            draft.sourceBucket === 'pending_recall' ? '미발송 회수대기 포함' : '품절해소 하차분리',
            draft.hasCompanion ? '합포장 동반정상 보유' : null,
          ]
            .filter(Boolean)
            .join(' · ')

    return {
      seq: idx + 1,
      marketplaceId: draft.marketplaceId,
      marketplaceName: draft.marketplaceName,
      marketplaceOrderId: draft.marketplaceOrderId,
      isCombined,
      combinedItemCount,
      combinedLabel: isCombined ? `합포장(${combinedItemCount}건)` : '단품',
      role: draft.role,
      roleLabel: draft.role === 'unloading_pick' ? '하차분리 품목' : '동반정상(창고선반 피킹)',
      sku: draft.sku,
      productName: draft.productName,
      optionName: draft.optionName,
      productDisplayName: formatProductDisplay(draft.productName, draft.optionName),
      requiredQty: draft.requiredQty,
      boxNo: draft.role === 'unloading_pick' ? draft.boxNo : null,
      location: resolvedLocation,
      sourceBucket: draft.sourceBucket,
      note,
    }
  })

  // Build sorted Sheet 1 rows (unloadingPicklist)
  const unloadingPicklist: UnloadingPicklistSkuRow[] = Array.from(picklistByKey.values())
    .sort(
      (a, b) =>
        b.separateQty - a.separateQty
        || b.invoiceKeys.size - a.invoiceKeys.size
        || a.sku.localeCompare(b.sku, 'ko-KR'),
    )
    .map((acc, idx) => {
      const shortageQty = Math.max(0, acc.separateQty - acc.inboundQty)
      const remainingPutawayQty = Math.max(0, acc.inboundQty - acc.separateQty)
      const supplyStatus: '충족' | '부족' = shortageQty === 0 ? '충족' : '부족'
      const noteParts: string[] = []
      if (acc.palletTag) noteParts.push(`파레트 ${acc.palletTag}`)
      if (acc.hasCompanionNormalItems) noteParts.push('합포장 동반정상 보유')
      if (acc.pendingRecallOrderKeys.size > 0) {
        noteParts.push(`미발송 회수대기 ${acc.pendingRecallOrderKeys.size}건 포함`)
      }
      if (noteParts.length === 0 && acc.scheduleTitles.size > 0) {
        noteParts.push(Array.from(acc.scheduleTitles)[0])
      }

      return {
        rank: idx + 1,
        category: acc.pendingRecallOrderKeys.size > 0 ? '필수(회수대기 포함)' : '필수(품절해소)',
        sku: acc.sku,
        productName: acc.productName,
        optionName: acc.optionName,
        productDisplayName: formatProductDisplay(acc.productName, acc.optionName),
        location: acc.location,
        boxNo: acc.boxNo,
        palletTag: acc.palletTag,
        inboundQty: acc.inboundQty,
        separateQty: acc.separateQty,
        remainingPutawayQty,
        invoiceCount: acc.invoiceKeys.size,
        supplyStatus,
        shortageQty,
        hasCompanionNormalItems: acc.hasCompanionNormalItems,
        pendingRecallOrderCount: acc.pendingRecallOrderKeys.size,
        scheduleTitles: Array.from(acc.scheduleTitles),
        note: noteParts.join(' · ') || '-',
      }
    })

  // Sort Sheet 3 nextVesselWaiting & cancelBlocked
  const nextVesselWaiting: UnloadingPicklistNextVesselSkuRow[] = Array.from(nextVesselByKey.values())
    .sort((a, b) => b.requiredQty - a.requiredQty || a.sku.localeCompare(b.sku, 'ko-KR'))
    .map((acc) => ({
      category: acc.category,
      sku: acc.sku,
      productName: acc.productName,
      optionName: acc.optionName,
      productDisplayName: formatProductDisplay(acc.productName, acc.optionName),
      waitingOrderCount: acc.waitingOrderKeys.size,
      requiredQty: acc.requiredQty,
      expectedDate: acc.expectedDate,
      scheduleTitle: acc.scheduleTitle,
      note: acc.scheduleTitle
        ? `${acc.scheduleTitle}${acc.expectedDate ? ` (${acc.expectedDate})` : ''}`
        : acc.expectedDate
          ? `${acc.expectedDate} 입고예정`
          : '입고일정 미등록',
    }))

  cancelBlocked.sort(
    (a, b) =>
      Number(b.matchesTodayInbound) - Number(a.matchesTodayInbound)
      || a.marketplaceOrderId.localeCompare(b.marketplaceOrderId),
  )

  const totalInboundQty = unloadingPicklist.reduce((sum, r) => sum + r.inboundQty, 0)
  const totalSeparateQty = unloadingPicklist.reduce((sum, r) => sum + r.separateQty, 0)
  const totalRemainingPutawayQty = unloadingPicklist.reduce((sum, r) => sum + r.remainingPutawayQty, 0)
  const companionNormalLineCount = orderDetails.filter((d) => d.role === 'companion_warehouse_pick').length
  const nextVesselQty = nextVesselWaiting.reduce((sum, r) => sum + r.requiredQty, 0)
  const cancelBlockedMatchingTodayCount = cancelBlocked.filter((c) => c.matchesTodayInbound).length

  const summary: InboundUnloadingPicklistSummary = {
    skuCount: unloadingPicklist.length,
    totalInboundQty,
    totalSeparateQty,
    totalRemainingPutawayQty,
    shippableOrderCount: shippableOrderKeySet.size,
    companionNormalLineCount,
    nextVesselSkuCount: nextVesselWaiting.length,
    nextVesselQty,
    cancelBlockedCount: cancelBlocked.length,
    cancelBlockedMatchingTodayCount,
    allSufficient: unloadingPicklist.every((r) => r.supplyStatus === '충족'),
  }

  const shareText = formatUnloadingPicklistShareText({
    targetDate,
    summary,
    unloadingPicklist,
  })

  const compactDate = targetDate.replace(/-/g, '')
  return {
    targetDate,
    selectedScheduleKey,
    generatedAt: new Date().toISOString(),
    filename: `하차즉시분리_피킹표_${compactDate}.xlsx`,
    summary,
    unloadingPicklist,
    orderDetails,
    nextVesselWaiting,
    cancelBlocked,
    shareText,
  }
}

function applyThinBorder(cell: ExcelJS.Cell) {
  cell.border = {
    top: { style: 'thin', color: { argb: 'FFD1D5DB' } },
    left: { style: 'thin', color: { argb: 'FFD1D5DB' } },
    bottom: { style: 'thin', color: { argb: 'FFD1D5DB' } },
    right: { style: 'thin', color: { argb: 'FFD1D5DB' } },
  }
}

function styleHeaderRow(row: ExcelJS.Row, bgArgb = 'FF0F172A') {
  row.height = 24
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgArgb } }
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
    applyThinBorder(cell)
  })
}

export async function generateInboundUnloadingPicklistWorkbook(
  report: InboundUnloadingPicklistReport,
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Funtastic SaaS'
  wb.created = new Date()

  // ── Sheet 1: 하차즉시분리_피킹수량표 ────────────────────────────────────────
  const sheet1 = wb.addWorksheet('하차즉시분리_피킹수량표', {
    views: [{ state: 'frozen', ySplit: 1 }],
  })
  sheet1.columns = [
    { header: '순위', key: 'rank', width: 7 },
    { header: '구분', key: 'category', width: 18 },
    { header: 'SKU', key: 'sku', width: 16 },
    { header: '상품명 / 옵션', key: 'productDisplayName', width: 38 },
    { header: '창고 피킹위치', key: 'location', width: 18 },
    { header: '입고박스 번호', key: 'boxNo', width: 24 },
    { header: '금일입고 수량', key: 'inboundQty', width: 14 },
    { header: '하차 즉시 분리 수량', key: 'separateQty', width: 18 },
    { header: '적치 잔여수량(입고-분리)', key: 'remainingPutawayQty', width: 21 },
    { header: '즉시출고 송장수', key: 'invoiceCount', width: 15 },
    { header: '수급상태', key: 'supplyStatus', width: 12 },
    { header: '비고', key: 'note', width: 32 },
  ]
  styleHeaderRow(sheet1.getRow(1), 'FF065F46')

  for (const item of report.unloadingPicklist) {
    const r = sheet1.addRow({
      rank: item.rank,
      category: item.category,
      sku: item.sku,
      productDisplayName: item.productDisplayName,
      location: item.location ?? '-',
      boxNo: item.boxNo ?? '미확인',
      inboundQty: item.inboundQty,
      separateQty: item.separateQty,
      remainingPutawayQty: item.remainingPutawayQty,
      invoiceCount: item.invoiceCount,
      supplyStatus: item.shortageQty > 0 ? `부족(${item.shortageQty})` : '충족',
      note: item.note,
    })
    r.eachCell((cell, colNumber) => {
      applyThinBorder(cell)
      cell.alignment = {
        vertical: 'middle',
        horizontal:
          colNumber === 1 || colNumber === 2 || colNumber === 5 || colNumber === 6 || colNumber === 11
            ? 'center'
            : colNumber >= 7 && colNumber <= 10
              ? 'right'
              : 'left',
      }
      if (colNumber >= 7 && colNumber <= 10) {
        cell.numFmt = '#,##0'
      }
      if (colNumber === 6) {
        cell.font = { bold: true, color: { argb: 'FF92400E' } }
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } }
      }
      if (colNumber === 8) {
        cell.font = { bold: true, color: { argb: 'FF065F46' } }
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } }
      }
    })
  }

  // Totals Row on Sheet 1
  const totalRow = sheet1.addRow({
    rank: '합계',
    category: `${report.summary.skuCount}종`,
    sku: '-',
    productDisplayName:
      report.summary.skuCount > 0
        ? `총 ${report.summary.skuCount}개 SKU · 즉시출고 ${report.summary.shippableOrderCount}송장`
        : `${report.targetDate} 기준 하차 즉시 분리 대상 없음`,
    location: '-',
    boxNo: '-',
    inboundQty: report.summary.totalInboundQty,
    separateQty: report.summary.totalSeparateQty,
    remainingPutawayQty: report.summary.totalRemainingPutawayQty,
    invoiceCount: report.summary.shippableOrderCount,
    supplyStatus: report.summary.skuCount === 0 ? '-' : report.summary.allSufficient ? '100% 충족' : '일부 부족',
    note: `${report.targetDate} 기준 (취소건 제외 · 개인정보 PII 미포함)`,
  })
  totalRow.height = 24
  totalRow.eachCell((cell, colNumber) => {
    applyThinBorder(cell)
    cell.font = { bold: true, color: { argb: 'FF0F172A' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } }
    cell.alignment = {
      vertical: 'middle',
      horizontal: colNumber >= 7 && colNumber <= 10 ? 'right' : colNumber === 1 || colNumber === 2 || colNumber === 11 ? 'center' : 'left',
    }
    if (colNumber >= 7 && colNumber <= 10) {
      cell.numFmt = '#,##0'
    }
  })

  // ── Sheet 2: 선출고대상_주문상세 ────────────────────────────────────────────
  const sheet2 = wb.addWorksheet('선출고대상_주문상세', {
    views: [{ state: 'frozen', ySplit: 1 }],
  })
  sheet2.columns = [
    { header: '순번', key: 'seq', width: 7 },
    { header: '쇼핑몰', key: 'marketplaceName', width: 16 },
    { header: '쇼핑몰주문번호', key: 'marketplaceOrderId', width: 24 },
    { header: '합포장 여부', key: 'combinedLabel', width: 14 },
    { header: '구분', key: 'roleLabel', width: 24 },
    { header: 'SKU', key: 'sku', width: 16 },
    { header: '상품명 / 옵션', key: 'productDisplayName', width: 38 },
    { header: '필요수량', key: 'requiredQty', width: 11 },
    { header: '입고박스 번호', key: 'boxNo', width: 24 },
    { header: '비고', key: 'note', width: 34 },
  ]
  styleHeaderRow(sheet2.getRow(1), 'FF1E3A8A')

  for (const detail of report.orderDetails) {
    const r = sheet2.addRow({
      seq: detail.seq,
      marketplaceName: detail.marketplaceName,
      marketplaceOrderId: detail.marketplaceOrderId,
      combinedLabel: detail.combinedLabel,
      roleLabel: detail.roleLabel,
      sku: detail.sku,
      productDisplayName: detail.productDisplayName,
      requiredQty: detail.requiredQty,
      boxNo: detail.role === 'unloading_pick' ? (detail.boxNo ?? '미확인') : '-',
      note: detail.note,
    })
    const isCompanion = detail.role === 'companion_warehouse_pick'
    r.eachCell((cell, colNumber) => {
      applyThinBorder(cell)
      cell.alignment = {
        vertical: 'middle',
        horizontal:
          colNumber === 1 || colNumber === 4 || colNumber === 5 || colNumber === 9
            ? 'center'
            : colNumber === 8
              ? 'right'
              : 'left',
      }
      if (colNumber === 8) cell.numFmt = '#,##0'
      if (isCompanion) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } }
        if (colNumber === 5 || colNumber === 10) {
          cell.font = { bold: true, color: { argb: 'FF1D4ED8' } }
        }
      }
    })
  }

  // ── Sheet 3: 차기항차대기_및_취소출고금지 ────────────────────────────────────
  const sheet3 = wb.addWorksheet('차기항차대기_및_취소출고금지')
  sheet3.columns = [
    { key: 'c1', width: 22 },
    { key: 'c2', width: 18 },
    { key: 'c3', width: 26 },
    { key: 'c4', width: 18 },
    { key: 'c5', width: 38 },
    { key: 'c6', width: 14 },
    { key: 'c7', width: 20 },
    { key: 'c8', width: 34 },
  ]

  // Section 1: Next vessel waiting SKUs
  const sec1Title = sheet3.addRow([
    `[1] 차기 항차 대기 / 금일 미입고 보류 SKU 요약 (총 ${report.summary.nextVesselSkuCount}종 · ${report.summary.nextVesselQty}개)`,
  ])
  sheet3.mergeCells(sec1Title.number, 1, sec1Title.number, 8)
  sec1Title.getCell(1).font = { bold: true, size: 11, color: { argb: 'FF92400E' } }
  sec1Title.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } }
  sec1Title.height = 24

  const sec1Header = sheet3.addRow([
    '구분',
    'SKU',
    '상품명 / 옵션',
    '대기 송장수',
    '필요 수량',
    '예상 입고일',
    '항차명',
    '비고',
  ])
  styleHeaderRow(sec1Header, 'FF78350F')

  if (report.nextVesselWaiting.length === 0) {
    const emptyRow = sheet3.addRow(['해당 없음', '-', '차기 항차 대기 품목 없음', 0, 0, '-', '-', '-'])
    emptyRow.eachCell((cell) => applyThinBorder(cell))
  } else {
    for (const nw of report.nextVesselWaiting) {
      const r = sheet3.addRow([
        nw.category,
        nw.sku,
        nw.productDisplayName,
        nw.waitingOrderCount,
        nw.requiredQty,
        nw.expectedDate ?? '미확인',
        nw.scheduleTitle ?? '-',
        nw.note,
      ])
      r.eachCell((cell, colNumber) => {
        applyThinBorder(cell)
        if (colNumber === 4 || colNumber === 5) cell.numFmt = '#,##0'
      })
    }
  }

  sheet3.addRow([])

  // Section 2: Cancel-blocked warning orders
  const sec2Title = sheet3.addRow([
    `[2] 금일 입고 SKU 취소 차단 출고금지 주의 목록 (총 ${report.summary.cancelBlockedCount}건 · 금일입고 매칭 ${report.summary.cancelBlockedMatchingTodayCount}건 — 오출고 절대 금지!)`,
  ])
  sheet3.mergeCells(sec2Title.number, 1, sec2Title.number, 8)
  sec2Title.getCell(1).font = { bold: true, size: 11, color: { argb: 'FF991B1B' } }
  sec2Title.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } }
  sec2Title.height = 24

  const sec2Header = sheet3.addRow([
    '구분',
    '쇼핑몰',
    '쇼핑몰주문번호',
    'SKU',
    '상품명 / 옵션',
    '수량',
    '입고박스 번호',
    '차단 사유',
  ])
  styleHeaderRow(sec2Header, 'FF991B1B')

  if (report.cancelBlocked.length === 0) {
    const emptyRow = sheet3.addRow(['해당 없음', '-', '-', '-', '취소 차단 출고금지 대상 없음', 0, '-', '-'])
    emptyRow.eachCell((cell) => applyThinBorder(cell))
  } else {
    for (const cb of report.cancelBlocked) {
      const r = sheet3.addRow([
        cb.category,
        cb.marketplaceName,
        cb.marketplaceOrderId,
        cb.sku,
        cb.productDisplayName,
        cb.quantity,
        cb.boxNo ?? '-',
        cb.reason,
      ])
      r.eachCell((cell, colNumber) => {
        applyThinBorder(cell)
        if (colNumber === 6) cell.numFmt = '#,##0'
        if (cb.matchesTodayInbound) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF2F2' } }
          if (colNumber === 1) cell.font = { bold: true, color: { argb: 'FFB91C1C' } }
        }
      })
    }
  }

  return Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer)
}
