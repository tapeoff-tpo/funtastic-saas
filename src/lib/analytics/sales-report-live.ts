/**
 * Real-time SaaS order/shipment aggregator for Sales Report Dashboard (0082).
 *
 * - Strictly excludes cancelled / returned orders (`cancelled`, `cancel_requested`, `returned`, `return_requested`)
 * - Strictly deduplicates by `(marketplaceId, normalizedOrderId)` (never double counts split copies or duplicate rows)
 * - Strictly zero-PII: never selects buyer/recipient names, phone numbers, addresses, or tracking numbers
 * - Applies exact 19-sheet NAS formulas (platform fee rates, VAT adjustment, shipping & box costs, SKU contribution grades)
 * - Integrates latest `cost_import_batch_items` landed costs for side-by-side comparison
 */

import { and, eq, gte, lt, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  marketplaceBusinessSettings,
  orderItems,
  orders,
  products,
  shipments,
} from '@/lib/db/schema'
import {
  DEFAULT_AVG_BOX_COST_KRW,
  DEFAULT_CJ_SHIPPING_COST_KRW,
  SAAS_MARKETPLACE_CHANNEL_MAP,
  calculateChannelRowMetrics,
  calculateSkuNetProfit,
  calculateTopKpiProjections,
  classifyContributionGrade,
  computeGroupSubtotalsAndTotal,
  getMonthDays,
  normalizeOrderIdForDedupe,
  roundNum,
} from './sales-report-formulas'
import { getLatestImportCostMapBySku } from './sales-report-service'
import type {
  SalesReportChannelRowInput,
  SalesReportSkuRowInput,
  SalesReportSnapshotInput,
} from './sales-report-types'

const EXCLUDED_STATUSES = [
  'cancelled',
  'cancel_requested',
  'returned',
  'return_requested',
] as const

export interface LiveAggregationInputOrder {
  id: string
  marketplaceId: string
  marketplaceOrderId: string
  status: string
  orderedAt: Date | string
  totalAmount: number
  shippingFee: number
  shipmentCount: number
  items: Array<{
    sku: string | null
    productName: string
    optionName: string | null
    quantity: number
    unitPrice: number
  }>
}

export interface LiveAggregationCostLookup {
  unitCostKrw: number | null
  basePriceKrw: number | null
  latestImportUnitCostKrw?: number | null
  latestImportBatchCode?: string | null
}

/**
 * Pure computation core (directly unit-testable without DB).
 * Deduplicates by `(marketplaceId, normalizeOrderIdForDedupe(marketplaceOrderId))`,
 * excludes cancelled/returned orders, and computes 19-sheet channel & SKU P&L.
 */
export function buildLiveSalesReportFromOrders(params: {
  reportMonth: string
  periodStart: string
  periodEnd: string
  asOfDate: string
  orders: LiveAggregationInputOrder[]
  costBySku: Map<string, LiveAggregationCostLookup>
  feeRateOverrideByMarketplace?: Map<string, number>
  excludeOrderKeys?: Set<string>
  snapshotKey?: string
  title?: string
}): {
  snapshot: SalesReportSnapshotInput
  stats: {
    inputOrders: number
    excludedCancelled: number
    dedupedDuplicates: number
    excludedByBaseSet: number
    includedOrders: number
    zeroAmountRecoveredOrders: number
  }
} {
  const monthTotalDays = getMonthDays(params.reportMonth)
  const progressDays = Math.min(
    monthTotalDays,
    Math.max(1, Number(params.asOfDate.slice(8, 10)) || monthTotalDays),
  )

  const seenKeys = new Set<string>()
  let excludedCancelled = 0
  let dedupedDuplicates = 0
  let excludedByBaseSet = 0
  let includedOrders = 0
  let zeroAmountRecoveredOrders = 0

  interface ChannelAcc {
    marketplaceId: string
    generalSalesKrw: number
    paidShippingKrw: number
    productCostKrw: number
    parcelCount: number
    orderCount: number
  }
  interface SkuAcc {
    sku: string
    productName: string
    optionName: string | null
    quantity: number
    orderCount: number
    salesKrw: number
    platformFeeKrw: number
    productCostKrw: number
    unitCostKrw: number | null
    latestImportUnitCostKrw: number | null
    latestImportBatchCode: string | null
  }

  const channelMap = new Map<string, ChannelAcc>()
  const skuMap = new Map<string, SkuAcc>()

  for (const ord of params.orders) {
    if ((EXCLUDED_STATUSES as readonly string[]).includes(ord.status)) {
      excludedCancelled++
      continue
    }

    const normId = normalizeOrderIdForDedupe(ord.marketplaceOrderId)
    const dedupeKey = `${ord.marketplaceId}:${normId || ord.id}`
    if (seenKeys.has(dedupeKey)) {
      dedupedDuplicates++
      continue
    }
    if (params.excludeOrderKeys?.has(normId) || params.excludeOrderKeys?.has(dedupeKey)) {
      excludedByBaseSet++
      continue
    }
    seenKeys.add(dedupeKey)
    includedOrders++

    const mapping = SAAS_MARKETPLACE_CHANNEL_MAP[ord.marketplaceId] ?? {
      channelGroup: 'B2C' as const,
      salesTypeLabel: '입점몰',
      siteName: ord.marketplaceId,
      mallName: ord.marketplaceId,
      feeRate: 0.1,
    }
    const feeRate = params.feeRateOverrideByMarketplace?.get(ord.marketplaceId) ?? mapping.feeRate

    // Compute order sales: prefer orders.totalAmount, fallback to sum(items.unitPrice * qty), then product basePrice * qty
    const itemsSum = ord.items.reduce((s, it) => s + Math.max(0, it.unitPrice) * Math.max(0, it.quantity), 0)
    let orderSales = ord.totalAmount > 0 ? ord.totalAmount : itemsSum
    if (orderSales <= 0 && ord.items.length > 0) {
      const recovered = ord.items.reduce((s, it) => {
        const lookup = it.sku ? params.costBySku.get(it.sku) : undefined
        const bp = lookup?.basePriceKrw ?? 0
        return s + bp * Math.max(1, it.quantity)
      }, 0)
      if (recovered > 0) {
        orderSales = recovered
        zeroAmountRecoveredOrders++
      }
    }

    const shippingFee = Math.max(0, ord.shippingFee || 0)
    const parcels = Math.max(1, ord.shipmentCount || 1)

    let orderCost = 0
    const totalItemQty = ord.items.reduce((s, it) => s + Math.max(1, it.quantity), 0) || 1

    for (const item of ord.items) {
      const qty = Math.max(1, item.quantity)
      const skuKey = item.sku?.trim() || `UNMAPPED:${item.productName.slice(0, 40)}`
      const lookup = item.sku ? params.costBySku.get(item.sku.trim()) : undefined
      const unitCost = lookup?.unitCostKrw ?? null
      const itemCost = (unitCost ?? 0) * qty
      orderCost += itemCost

      const itemLineRaw = item.unitPrice > 0 ? item.unitPrice * qty : 0
      const itemSales =
        itemsSum > 0 && itemLineRaw > 0
          ? (orderSales * itemLineRaw) / itemsSum
          : (orderSales * qty) / totalItemQty

      let sAcc = skuMap.get(skuKey)
      if (!sAcc) {
        sAcc = {
          sku: skuKey,
          productName: item.productName || skuKey,
          optionName: item.optionName,
          quantity: 0,
          orderCount: 0,
          salesKrw: 0,
          platformFeeKrw: 0,
          productCostKrw: 0,
          unitCostKrw: unitCost,
          latestImportUnitCostKrw: lookup?.latestImportUnitCostKrw ?? null,
          latestImportBatchCode: lookup?.latestImportBatchCode ?? null,
        }
        skuMap.set(skuKey, sAcc)
      }
      sAcc.quantity += qty
      sAcc.orderCount += 1
      sAcc.salesKrw += itemSales
      sAcc.platformFeeKrw += itemSales * feeRate
      sAcc.productCostKrw += itemCost
    }

    let cAcc = channelMap.get(ord.marketplaceId)
    if (!cAcc) {
      cAcc = {
        marketplaceId: ord.marketplaceId,
        generalSalesKrw: 0,
        paidShippingKrw: 0,
        productCostKrw: 0,
        parcelCount: 0,
        orderCount: 0,
      }
      channelMap.set(ord.marketplaceId, cAcc)
    }
    cAcc.generalSalesKrw += orderSales
    cAcc.paidShippingKrw += shippingFee
    cAcc.productCostKrw += orderCost
    cAcc.parcelCount += parcels
    cAcc.orderCount += 1
  }

  const channels: SalesReportChannelRowInput[] = []
  let rowOrder = 0

  const sortedChannels = Array.from(channelMap.values()).sort(
    (a, b) => b.generalSalesKrw + b.paidShippingKrw - (a.generalSalesKrw + a.paidShippingKrw),
  )

  for (const ch of sortedChannels) {
    const mapping = SAAS_MARKETPLACE_CHANNEL_MAP[ch.marketplaceId] ?? {
      channelGroup: 'B2C' as const,
      salesTypeLabel: '입점몰',
      siteName: ch.marketplaceId,
      mallName: ch.marketplaceId,
      feeRate: 0.1,
    }
    const feeRate = params.feeRateOverrideByMarketplace?.get(ch.marketplaceId) ?? mapping.feeRate
    const actualShippingCostKrw = ch.parcelCount * DEFAULT_CJ_SHIPPING_COST_KRW
    const boxCostKrw = ch.parcelCount * DEFAULT_AVG_BOX_COST_KRW

    const calc = calculateChannelRowMetrics({
      siteName: mapping.siteName,
      mallName: mapping.mallName,
      generalSalesKrw: ch.generalSalesKrw,
      alwaysEventSalesKrw: 0,
      eventSalesKrw: 0,
      paidShippingKrw: ch.paidShippingKrw,
      feeRate,
      productCostKrw: ch.productCostKrw,
      parcelCount: ch.parcelCount,
      actualShippingCostKrw,
      boxCostKrw,
      progressDays,
      monthTotalDays,
    })

    channels.push({
      rowOrder: rowOrder++,
      channelGroup: mapping.channelGroup,
      salesTypeLabel: mapping.salesTypeLabel,
      siteName: mapping.siteName,
      mallName: mapping.mallName,
      mallAccountId: ch.marketplaceId,
      ownerEntity: '테이포프',
      excludedFromSubtotal: Boolean(mapping.excludedFromSubtotal),
      generalSalesKrw: roundNum(ch.generalSalesKrw, 2),
      alwaysEventSalesKrw: 0,
      eventSalesKrw: 0,
      paidShippingKrw: roundNum(ch.paidShippingKrw, 2),
      confirmedSalesKrw: calc.confirmedSalesKrw,
      expectedRemainingSalesKrw: calc.expectedRemainingSalesKrw,
      projectedMonthSalesKrw: calc.projectedMonthSalesKrw,
      feeRate,
      platformFeeKrw: calc.platformFeeKrw,
      expectedSettlementKrw: calc.expectedSettlementKrw,
      productCostKrw: roundNum(ch.productCostKrw, 2),
      vatNetKrw: calc.vatNetKrw,
      parcelCount: ch.parcelCount,
      actualShippingCostKrw,
      boxCostKrw,
      grossProfitKrw: calc.grossProfitKrw,
      grossProfitRate: calc.grossProfitRate,
      netSalesExclShippingKrw: calc.netSalesExclShippingKrw,
      profitExclShippingKrw: calc.profitExclShippingKrw,
      profitRateExclShipping: calc.profitRateExclShipping,
      otherInputVatKrw: calc.otherInputVatKrw,
      purchaseCostVatKrw: calc.purchaseCostVatKrw,
      salesVatKrw: calc.salesVatKrw,
      orderCount: ch.orderCount,
    })
  }

  const { groupSubtotals, grandTotal } = computeGroupSubtotalsAndTotal(channels)
  const kpi = calculateTopKpiProjections({
    progressDays,
    monthTotalDays,
    coupangRocketRoundsDone: 0,
    coupangRocketRoundsTotal: 9,
    confirmedSalesKrw: grandTotal.confirmedSalesKrw,
    projectedMonthSalesKrw: grandTotal.projectedMonthSalesKrw,
    expectedSettlementKrw: grandTotal.expectedSettlementKrw,
    grossProfitKrw: grandTotal.grossProfitKrw,
    specialProjectedMonthSalesKrw: groupSubtotals.SPECIAL.projectedMonthSalesKrw,
  })

  const totalSkuSales = Array.from(skuMap.values()).reduce((s, x) => s + x.salesKrw, 0)
  const totalSkuLines = Array.from(skuMap.values()).reduce((s, x) => s + x.orderCount, 0)
  const overheadPerLine =
    totalSkuLines > 0
      ? (grandTotal.actualShippingCostKrw + grandTotal.boxCostKrw) / totalSkuLines
      : 0

  const skus: SalesReportSkuRowInput[] = Array.from(skuMap.values())
    .map((acc) => {
      const shippingAndBoxCostKrw = roundNum(acc.orderCount * overheadPerLine, 2)
      const { netProfitKrw, profitRate, marginAlert } = calculateSkuNetProfit({
        salesKrw: acc.salesKrw,
        platformFeeKrw: acc.platformFeeKrw,
        productCostKrw: acc.productCostKrw,
        shippingAndBoxCostKrw,
      })
      const { contributionShare, contributionGrade } = classifyContributionGrade(
        acc.salesKrw,
        totalSkuSales,
      )
      return {
        sku: acc.sku,
        productName: acc.productName,
        optionName: acc.optionName,
        quantity: acc.quantity,
        orderCount: acc.orderCount,
        salesKrw: roundNum(acc.salesKrw, 2),
        platformFeeKrw: roundNum(acc.platformFeeKrw, 2),
        unitCostKrw: acc.unitCostKrw,
        latestImportUnitCostKrw: acc.latestImportUnitCostKrw,
        latestImportBatchCode: acc.latestImportBatchCode,
        productCostKrw: roundNum(acc.productCostKrw, 2),
        shippingAndBoxCostKrw,
        netProfitKrw,
        profitRate,
        contributionShare,
        contributionGrade,
        marginAlert,
        isNewProduct: false,
      }
    })
    .sort((a, b) => b.salesKrw - a.salesKrw)

  const snapshot: SalesReportSnapshotInput = {
    reportMonth: params.reportMonth,
    snapshotKey: params.snapshotKey ?? `${params.asOfDate}_live`,
    snapshotType: 'live_aggregate',
    title:
      params.title ??
      `${Number(params.reportMonth.slice(0, 4))}년 ${Number(params.reportMonth.slice(5, 7))}월 SaaS 실시간 집계 (${params.periodStart.slice(5).replace('-', '/')}~${params.periodEnd.slice(5).replace('-', '/')})`,
    periodStart: params.periodStart,
    periodEnd: params.periodEnd,
    asOfDate: params.asOfDate,
    monthTotalDays,
    progressDays,
    generalProgressRate: kpi.generalProgressRate,
    coupangRocketRoundsTotal: 9,
    coupangRocketRoundsDone: 0,
    coupangProgressRate: 0,
    isDefault: false,
    sourceFilename: null,
    confirmedSalesKrw: grandTotal.confirmedSalesKrw,
    expectedRemainingSalesKrw: grandTotal.expectedRemainingSalesKrw,
    projectedMonthSalesKrw: grandTotal.projectedMonthSalesKrw,
    platformFeeKrw: grandTotal.platformFeeKrw,
    expectedSettlementKrw: grandTotal.expectedSettlementKrw,
    projectedSettlementKrw: kpi.projectedSettlementKrw,
    productCostKrw: grandTotal.productCostKrw,
    vatNetKrw: grandTotal.vatNetKrw,
    salesVatKrw: roundNum(channels.reduce((s, c) => s + (c.excludedFromSubtotal ? 0 : c.salesVatKrw), 0), 4),
    purchaseCostVatKrw: roundNum(
      channels.reduce((s, c) => s + (c.excludedFromSubtotal ? 0 : c.purchaseCostVatKrw), 0),
      4,
    ),
    otherInputVatKrw: roundNum(
      channels.reduce((s, c) => s + (c.excludedFromSubtotal ? 0 : c.otherInputVatKrw), 0),
      4,
    ),
    parcelCount: grandTotal.parcelCount,
    paidShippingKrw: grandTotal.paidShippingKrw,
    actualShippingCostKrw: grandTotal.actualShippingCostKrw,
    boxCostKrw: grandTotal.boxCostKrw,
    grossProfitKrw: grandTotal.grossProfitKrw,
    grossProfitRate: grandTotal.grossProfitRate,
    projectedGrossProfitKrw: kpi.projectedGrossProfitKrw,
    salesExclShippingKrw: roundNum(
      grandTotal.generalSalesKrw + grandTotal.alwaysEventSalesKrw + grandTotal.eventSalesKrw,
      4,
    ),
    netSalesExclShippingKrw: grandTotal.netSalesExclShippingKrw,
    profitExclShippingKrw: grandTotal.profitExclShippingKrw,
    profitRateExclShipping: grandTotal.profitRateExclShipping,
    projectedNonSpecialSalesKrw: kpi.projectedNonSpecialSalesKrw,
    metadata: {
      liveAggregationStats: {
        inputOrders: params.orders.length,
        excludedCancelled,
        dedupedDuplicates,
        excludedByBaseSet,
        includedOrders,
        zeroAmountRecoveredOrders,
      },
    },
    channels,
    skus,
  }

  return {
    snapshot,
    stats: {
      inputOrders: params.orders.length,
      excludedCancelled,
      dedupedDuplicates,
      excludedByBaseSet,
      includedOrders,
      zeroAmountRecoveredOrders,
    },
  }
}

/**
 * Loads live SaaS orders/items/shipments/products/costs (ZERO PII!) from DB
 * and aggregates them using exact 19-sheet formulas.
 */
export async function aggregateLiveSaasSalesReport(params: {
  workspaceUserId: string
  reportMonth: string
  periodStart?: string
  periodEnd?: string
}): Promise<{
  snapshot: SalesReportSnapshotInput
  stats: {
    inputOrders: number
    excludedCancelled: number
    dedupedDuplicates: number
    excludedByBaseSet: number
    includedOrders: number
    zeroAmountRecoveredOrders: number
  }
}> {
  const days = getMonthDays(params.reportMonth)
  const periodStart = params.periodStart ?? `${params.reportMonth}-01`
  const periodEnd = params.periodEnd ?? `${params.reportMonth}-${String(days).padStart(2, '0')}`

  const startBound = new Date(`${periodStart}T00:00:00+09:00`)
  const endNextDay = new Date(`${periodEnd}T00:00:00+09:00`)
  endNextDay.setUTCDate(endNextDay.getUTCDate() + 1)

  // Strictly select ONLY non-PII columns from orders!
  const orderRows = await db
    .select({
      id: orders.id,
      marketplaceId: orders.marketplaceId,
      marketplaceOrderId: orders.marketplaceOrderId,
      status: orders.status,
      orderedAt: orders.orderedAt,
      totalAmount: orders.totalAmount,
      shippingFee: orders.shippingFee,
    })
    .from(orders)
    .where(
      and(
        eq(orders.userId, params.workspaceUserId),
        eq(orders.isCopy, false),
        gte(orders.orderedAt, startBound),
        lt(orders.orderedAt, endNextDay),
        sql`${orders.status}::text NOT IN ('cancelled', 'cancel_requested', 'returned', 'return_requested')`,
      ),
    )

  const orderIds = orderRows.map((o) => o.id)
  const itemRows =
    orderIds.length > 0
      ? await db
          .select({
            orderId: orderItems.orderId,
            sku: orderItems.sku,
            lockedSku: orderItems.lockedSku,
            productName: orderItems.productName,
            lockedProductName: orderItems.lockedProductName,
            optionText: orderItems.optionText,
            lockedOptionName: orderItems.lockedOptionName,
            quantity: orderItems.quantity,
            lockedQuantity: orderItems.lockedQuantity,
            unitPrice: orderItems.unitPrice,
          })
          .from(orderItems)
          .where(sql`${orderItems.orderId} = ANY(ARRAY[${sql.join(orderIds.map((id) => sql`${id}::uuid`), sql`, `)}])`)
      : []

  const shipCounts =
    orderIds.length > 0
      ? await db
          .select({
            orderId: shipments.orderId,
            cnt: sql<number>`count(*)::int`,
          })
          .from(shipments)
          .where(sql`${shipments.orderId} = ANY(ARRAY[${sql.join(orderIds.map((id) => sql`${id}::uuid`), sql`, `)}])`)
          .groupBy(shipments.orderId)
      : []

  const shipCountMap = new Map<string, number>()
  for (const s of shipCounts) shipCountMap.set(s.orderId, s.cnt)

  const itemsByOrder = new Map<string, LiveAggregationInputOrder['items']>()
  const skuSet = new Set<string>()
  for (const it of itemRows) {
    const sku = (it.lockedSku ?? it.sku ?? '').trim() || null
    if (sku) skuSet.add(sku)
    const list = itemsByOrder.get(it.orderId) ?? []
    list.push({
      sku,
      productName: it.lockedProductName ?? it.productName,
      optionName: it.lockedOptionName ?? it.optionText,
      quantity: it.lockedQuantity ?? it.quantity,
      unitPrice: Number(it.unitPrice ?? 0) || 0,
    })
    itemsByOrder.set(it.orderId, list)
  }

  const productRows = await db
    .select({
      internalSku: products.internalSku,
      costPrice: products.costPrice,
      basePrice: products.basePrice,
    })
    .from(products)
    .where(eq(products.userId, params.workspaceUserId))

  const latestImportMap = await getLatestImportCostMapBySku(
    params.workspaceUserId,
    Array.from(skuSet),
  )

  const costBySku = new Map<string, LiveAggregationCostLookup>()
  for (const p of productRows) {
    const latest = latestImportMap.get(p.internalSku)
    costBySku.set(p.internalSku, {
      unitCostKrw: p.costPrice != null ? Number(p.costPrice) : null,
      basePriceKrw: p.basePrice != null ? Number(p.basePrice) : null,
      latestImportUnitCostKrw: latest?.unitCostKrw ?? null,
      latestImportBatchCode: latest?.batchCode ?? null,
    })
  }

  const feeRows = await db
    .select({
      marketplaceId: marketplaceBusinessSettings.marketplaceId,
      salesFeePercent: marketplaceBusinessSettings.salesFeePercent,
    })
    .from(marketplaceBusinessSettings)
    .where(eq(marketplaceBusinessSettings.userId, params.workspaceUserId))

  const feeOverrideMap = new Map<string, number>()
  for (const f of feeRows) {
    if (f.salesFeePercent != null) {
      const pct = Number(f.salesFeePercent)
      if (Number.isFinite(pct) && pct >= 0) {
        feeOverrideMap.set(f.marketplaceId, pct > 1 ? pct / 100 : pct)
      }
    }
  }

  const inputOrders: LiveAggregationInputOrder[] = orderRows.map((o) => ({
    id: o.id,
    marketplaceId: o.marketplaceId,
    marketplaceOrderId: o.marketplaceOrderId,
    status: o.status,
    orderedAt: o.orderedAt,
    totalAmount: Number(o.totalAmount ?? 0) || 0,
    shippingFee: Number(o.shippingFee ?? 0) || 0,
    shipmentCount: shipCountMap.get(o.id) ?? 1,
    items: itemsByOrder.get(o.id) ?? [],
  }))

  return buildLiveSalesReportFromOrders({
    reportMonth: params.reportMonth,
    periodStart,
    periodEnd,
    asOfDate: periodEnd,
    orders: inputOrders,
    costBySku,
    feeRateOverrideByMarketplace: feeOverrideMap,
  })
}
