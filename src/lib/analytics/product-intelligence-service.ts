/**
 * High-performance Product & Inventory Intelligence query service (`/analytics`).
 *
 * Design guarantees:
 * - Strictly workspace-scoped (`workspaceUserId`)
 * - ZERO customer PII (never selects buyer/recipient names, phone numbers, addresses, tracking numbers)
 * - Fast (~0.3~1.0s): parallel CTE / GROUP BY SQL queries, zero N+1 loops
 * - Multi-source unit cost fallback (products.cost_price -> esa009m Works cost -> latest import batch -> sales_report_sku_rows)
 * - Smart period default: latest confirmed closing month when current KST month has no confirmed snapshot
 */

import { asc, inArray, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  salesReportChannelRows,
  salesReportSkuRows,
} from '@/lib/db/schema'
import {
  classifyContributionGrade,
  computeEntityBreakdown,
  computeGroupSubtotalsAndTotal,
  filterChannelsByEntity,
  formatOwnerEntityLabel,
  getMonthDays,
  normalizeOwnerEntity,
  parseOwnerEntityParam,
  roundNum,
  safeDiv,
} from './sales-report-formulas'
import {
  listSalesReportMonthlyHistory,
  listSalesReportSnapshots,
} from './sales-report-service'
import { aggregateLiveSaasSalesReport } from './sales-report-live'
import type {
  ContributionGrade,
  SalesChannelGroup,
  SalesOwnerEntityKey,
  SalesReportChannelRowInput,
  SalesReportSnapshotSummary,
  SalesReportSnapshotType,
} from './sales-report-types'
import {
  buildChannelBreakdown,
  classifyDeadStock,
  classifyNewProductReaction,
  evaluateChannelExpansion,
  evaluateStockoutAlert,
  getCurrentKstDateString,
  normalizeChannelLabel,
  parseDeadStockWarehouseScope,
  resolveDeadStockReserveExclusion,
  resolveSmartDefaultPeriod,
  resolveUnitCostWithFallback,
} from './product-intelligence-formulas'
import type {
  BestProductRow,
  BestProductSort,
  DeadStockFilter,
  DeadStockRow,
  DeadStockWarehouseScope,
  MarketingGrowthHighlights,
  NewProductRow,
  ProductIntelligencePeriodKey,
  ProductIntelligenceResponse,
  ProductIntelligenceSection,
  SkuIntelligenceDetail,
  SkuMonthlyTrendPoint,
  UnitCostSource,
} from './product-intelligence-types'

const SNAPSHOT_TYPE_PRIORITY: Record<SalesReportSnapshotType, number> = {
  final_combined: 4,
  excel_report: 3,
  historical_summary: 2,
  live_aggregate: 1,
}

function toNum(v: string | number | null | undefined): number {
  if (v === null || v === undefined) return 0
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : 0
}

function toOptNum(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

function toDateStr(v: Date | string | null | undefined): string | null {
  if (!v) return null
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null
    return v.toISOString().slice(0, 10)
  }
  const s = String(v).trim()
  if (!s) return null
  return s.slice(0, 10)
}

function daysBetween(fromDateStr: string | null, toDateStrVal: string): number | null {
  if (!fromDateStr) return null
  const a = Date.parse(`${fromDateStr.slice(0, 10)}T00:00:00Z`)
  const b = Date.parse(`${toDateStrVal.slice(0, 10)}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null
  return Math.max(0, Math.floor((b - a) / 86_400_000))
}

function extractRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[]
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray((result as { rows: unknown[] }).rows)) {
    return (result as { rows: T[] }).rows
  }
  return []
}

/**
 * Picks strictly ONE representative snapshot per month (preventing double-counting).
 */
function selectRepresentativeByMonth(
  allSnapshots: SalesReportSnapshotSummary[],
): Map<string, SalesReportSnapshotSummary> {
  const grouped = new Map<string, SalesReportSnapshotSummary[]>()
  for (const snap of allSnapshots) {
    const list = grouped.get(snap.reportMonth) ?? []
    list.push(snap)
    grouped.set(snap.reportMonth, list)
  }
  const picked = new Map<string, SalesReportSnapshotSummary>()
  for (const [month, candidates] of grouped.entries()) {
    candidates.sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1
      const pDiff =
        (SNAPSHOT_TYPE_PRIORITY[b.snapshotType] ?? 0) -
        (SNAPSHOT_TYPE_PRIORITY[a.snapshotType] ?? 0)
      if (pDiff !== 0) return pDiff
      if (a.asOfDate !== b.asOfDate) return b.asOfDate.localeCompare(a.asOfDate)
      return b.updatedAt.localeCompare(a.updatedAt)
    })
    if (candidates[0]) picked.set(month, candidates[0])
  }
  return picked
}

type InventoryMasterRow = {
  sku: string
  productName: string | null
  optionName: string | null
  productStatus: string | null
  productCreatedAt: string | null
  totalStock: number
  availableStock: number
  generalTotalStock: number
  generalAvailableStock: number
  coupangStock: number
  warehouseZones: string | null
  generalWarehouseZones: string | null
  warehouseLocation: string | null
  masterCostPrice: number | null
  worksCost: number | null
  reserveExcludedRaw: string | null
  reserveReason: string | null
  importCost: number | null
  latestImportBatchCode: string | null
  latestImportDate: string | null
  firstImportDate: string | null
  totalImportedQty: number
  hasNewImportFlag: boolean
  srCost: number | null
  nextInboundDate: string | null
  nextInboundQty: number | null
  nextInboundTitle: string | null
}

type UnifiedChannelLineRow = {
  sku: string
  channelName: string
  periodQty: number
  periodSalesKrw: number
  periodOrderCount: number
  qty30d: number
  qty60d: number
  qty90d: number
  qty180d: number
  qty365d: number
  sales180d: number
  sales365d: number
  lastSoldDate: string | null
}

type UnifiedSrSkuRow = {
  sku: string
  productName: string | null
  optionName: string | null
  periodQty: number
  periodOrderCount: number
  periodSalesKrw: number
  periodProfitKrw: number
  periodUnitCostKrw: number | null
  latestPeriodEnd: string | null
  qty30d: number
  qty60d: number
  qty90d: number
  qty365d: number
  sales365d: number
  profit365d: number
  isNewFlagged: boolean
}

type PeriodChannelLineRow = {
  sku: string
  channelName: string
  quantity: number
  salesKrw: number
  orderCount: number
}

type TrailingSkuSalesRow = {
  sku: string
  ob30d: number
  ob60d: number
  ob90d: number
  ob365d: number
  obSales365d: number
  lastLineDate: string | null
  lastLineChannel: string | null
}

export interface ProductIntelligenceQueryOptions {
  workspaceUserId: string
  section?: ProductIntelligenceSection
  period?: ProductIntelligencePeriodKey | null
  entity?: string | null
  bestSort?: BestProductSort
  newWindowDays?: 30 | 60 | 90
  skuPrefixMode?: 'window' | 'prefix_112'
  deadStockDays?: 60 | 90
  excludeRecentArrivals?: boolean
  warehouseScope?: DeadStockWarehouseScope
  includeReserveExcluded?: boolean
  deadStockFilter?: DeadStockFilter
  bestLimit?: number
  newLimit?: number
  deadStockLimit?: number
  now?: Date
}

function parseNewWindowDays(v: number | undefined): 30 | 60 | 90 {
  if (v === 30 || v === 60 || v === 90) return v
  return 60
}

function parseDeadStockDays(v: number | undefined): 60 | 90 {
  return v === 60 ? 60 : 90
}

/**
 * Fetches complete Product & Inventory Intelligence payload in ~0.3~1.0s
 * using batched parallel CTE SQL queries (zero N+1, zero PII).
 */
export async function getProductIntelligenceData(
  options: ProductIntelligenceQueryOptions,
): Promise<ProductIntelligenceResponse> {
  const startedAt = Date.now()
  const now = options.now ?? new Date()
  const todayKst = getCurrentKstDateString(now)
  const currentKstMonth = todayKst.slice(0, 7)
  const entityFilter: SalesOwnerEntityKey = parseOwnerEntityParam(options.entity)
  const newWindowDays = parseNewWindowDays(options.newWindowDays)
  const skuPrefixMode: 'window' | 'prefix_112' =
    options.skuPrefixMode === 'prefix_112' ? 'prefix_112' : 'window'
  const deadStockDays = parseDeadStockDays(options.deadStockDays)
  const excludeRecentArrivals = options.excludeRecentArrivals !== false
  const warehouseScope: DeadStockWarehouseScope = parseDeadStockWarehouseScope(
    options.warehouseScope,
    'general_only',
  )
  const includeReserveExcluded = options.includeReserveExcluded === true
  const bestSort: BestProductSort = options.bestSort ?? 'sales'
  const bestLimit = Math.max(1, Math.min(500, options.bestLimit ?? 100))
  const newLimit = Math.max(1, Math.min(500, options.newLimit ?? 150))
  const deadStockLimit = Math.max(1, Math.min(5000, options.deadStockLimit ?? 300))
  const isDeadStockOnly = options.section === 'dead_stock'

  // Step 1: Load snapshots (and monthly history only when annual comparison needs it)
  const needsMonthlyHistory = !isDeadStockOnly && (options.period ?? '').toLowerCase().startsWith('annual_')
  const [allSnapshots, monthlyHistory] = await Promise.all([
    listSalesReportSnapshots(options.workspaceUserId),
    needsMonthlyHistory ? listSalesReportMonthlyHistory(options.workspaceUserId) : Promise.resolve([]),
  ])

  const repByMonth = selectRepresentativeByMonth(allSnapshots)
  const confirmedMonthsDesc = Array.from(repByMonth.values())
    .filter((s) => s.snapshotType !== 'live_aggregate')
    .map((s) => s.reportMonth)
    .sort((a, b) => b.localeCompare(a))

  const allAvailableMonthsDesc = Array.from(repByMonth.keys()).sort((a, b) => b.localeCompare(a))

  const resolvedPeriod = resolveSmartDefaultPeriod({
    requestedPeriod: options.period,
    currentKstMonth,
    confirmedMonthsDesc,
  })

  const selectedRepSnapshots = resolvedPeriod.targetMonths
    .map((m) => repByMonth.get(m))
    .filter((s): s is SalesReportSnapshotSummary => Boolean(s))
    .sort((a, b) => a.reportMonth.localeCompare(b.reportMonth))

  const isLiveAggregate = resolvedPeriod.isLiveAggregate || selectedRepSnapshots.length === 0
  const periodStart = isLiveAggregate
    ? `${resolvedPeriod.targetMonths[0] ?? currentKstMonth}-01`
    : selectedRepSnapshots[0].periodStart
  const periodEnd = isLiveAggregate
    ? resolvedPeriod.targetMonths[0] === currentKstMonth
      ? todayKst
      : `${resolvedPeriod.targetMonths[0] ?? currentKstMonth}-${String(getMonthDays(resolvedPeriod.targetMonths[0] ?? currentKstMonth)).padStart(2, '0')}`
    : selectedRepSnapshots[selectedRepSnapshots.length - 1].periodEnd
  const periodDays = Math.max(1, (daysBetween(periodStart, periodEnd) ?? 29) + 1)

  const selectedSnapshotIds = selectedRepSnapshots.map((s) => s.id)
  const allRepSnapshotIds = Array.from(repByMonth.values()).map((s) => s.id)

  // Determine previous comparison period for KPI delta
  let prevPeriodSalesKrw: number | null = null
  let prevPeriodLabel: string | null = null
  if (!isLiveAggregate && selectedRepSnapshots.length === 1) {
    const curMonth = selectedRepSnapshots[0].reportMonth
    const idx = confirmedMonthsDesc.indexOf(curMonth)
    const prevMonth = idx >= 0 ? confirmedMonthsDesc[idx + 1] : null
    if (prevMonth) {
      const prevSnap = repByMonth.get(prevMonth)
      if (prevSnap) {
        prevPeriodSalesKrw = prevSnap.confirmedSalesKrw
        prevPeriodLabel = `${prevMonth} 대비`
      }
    } else if (selectedRepSnapshots[0].prevMonthTotalSalesKrw) {
      prevPeriodSalesKrw = selectedRepSnapshots[0].prevMonthTotalSalesKrw
      prevPeriodLabel = '전월 대비'
    }
  } else if (!isLiveAggregate && resolvedPeriod.resolvedPeriodKey === 'last_3m') {
    const prev3Months = confirmedMonthsDesc.slice(3, 6)
    if (prev3Months.length > 0) {
      prevPeriodSalesKrw = prev3Months.reduce(
        (sum, m) => sum + (repByMonth.get(m)?.confirmedSalesKrw ?? 0),
        0,
      )
      prevPeriodLabel = `직전 ${prev3Months.length}개월 대비`
    }
  } else if (!isLiveAggregate && resolvedPeriod.resolvedPeriodKey === 'annual_2026') {
    const prevYearRows = monthlyHistory.filter((h) => h.reportMonth.startsWith('2025-'))
    if (prevYearRows.length > 0) {
      prevPeriodSalesKrw = prevYearRows.reduce((sum, h) => sum + h.totalSalesKrw, 0)
      prevPeriodLabel = '2025 연간 대비'
    }
  } else if (isLiveAggregate && confirmedMonthsDesc[0]) {
    const latestSnap = repByMonth.get(confirmedMonthsDesc[0])
    if (latestSnap) {
      prevPeriodSalesKrw = latestSnap.confirmedSalesKrw
      prevPeriodLabel = `${confirmedMonthsDesc[0]} 확정 대비`
    }
  }

  // Months for SR-backed 30/60/90/365d fallback windows (using latest confirmed months)
  const latest1MonthIds = confirmedMonthsDesc.slice(0, 1).map((m) => repByMonth.get(m)!.id)
  const latest2MonthIds = confirmedMonthsDesc.slice(0, 2).map((m) => repByMonth.get(m)!.id)
  const latest3MonthIds = confirmedMonthsDesc.slice(0, 3).map((m) => repByMonth.get(m)!.id)

  // Step 2: Execute consolidated single-scan SQL queries (4 lean queries total — zero redundant scans, zero N+1, zero PII!)
  const wsId = options.workspaceUserId

  const [
    periodChannelRowsDb,
    unifiedSrRaw,
    liveAggregateResult,
    masterInventoryRaw,
    unifiedChannelLinesRaw,
  ] = await Promise.all([
    // 2a. Selected period sales_report_channel_rows
    !isDeadStockOnly && selectedSnapshotIds.length > 0 && !isLiveAggregate
      ? db
          .select()
          .from(salesReportChannelRows)
          .where(inArray(salesReportChannelRows.snapshotId, selectedSnapshotIds))
          .orderBy(asc(salesReportChannelRows.rowOrder))
      : Promise.resolve([]),

    // 2b. Single scan of sales_report_sku_rows (covers BOTH selected period metrics AND trailing 30/60/90/365d!)
    allRepSnapshotIds.length > 0
      ? db.execute<UnifiedSrSkuRow>(sql`
          SELECT
            r.sku,
            MAX(r.product_name) AS "productName",
            MAX(r.option_name) AS "optionName",
            COALESCE(SUM(r.quantity) FILTER (
              WHERE ${selectedSnapshotIds.length > 0 && !isLiveAggregate ? sql`r.snapshot_id IN (${sql.join(selectedSnapshotIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql`false`}
            ), 0)::int AS "periodQty",
            COALESCE(SUM(r.order_count) FILTER (
              WHERE ${selectedSnapshotIds.length > 0 && !isLiveAggregate ? sql`r.snapshot_id IN (${sql.join(selectedSnapshotIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql`false`}
            ), 0)::int AS "periodOrderCount",
            COALESCE(SUM(r.sales_krw) FILTER (
              WHERE ${selectedSnapshotIds.length > 0 && !isLiveAggregate ? sql`r.snapshot_id IN (${sql.join(selectedSnapshotIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql`false`}
            ), 0)::numeric(16,2) AS "periodSalesKrw",
            COALESCE(SUM(r.net_profit_krw) FILTER (
              WHERE ${selectedSnapshotIds.length > 0 && !isLiveAggregate ? sql`r.snapshot_id IN (${sql.join(selectedSnapshotIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql`false`}
            ), 0)::numeric(16,2) AS "periodProfitKrw",
            MAX(NULLIF(r.unit_cost_krw, 0))::numeric(14,2) AS "periodUnitCostKrw",
            to_char(MAX(s.period_end) FILTER (WHERE r.quantity > 0), 'YYYY-MM-DD') AS "latestPeriodEnd",
            COALESCE(SUM(r.quantity) FILTER (
              WHERE ${latest1MonthIds.length > 0 ? sql`r.snapshot_id IN (${sql.join(latest1MonthIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql`false`}
            ), 0)::int AS "qty30d",
            COALESCE(SUM(r.quantity) FILTER (
              WHERE ${latest2MonthIds.length > 0 ? sql`r.snapshot_id IN (${sql.join(latest2MonthIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql`false`}
            ), 0)::int AS "qty60d",
            COALESCE(SUM(r.quantity) FILTER (
              WHERE ${latest3MonthIds.length > 0 ? sql`r.snapshot_id IN (${sql.join(latest3MonthIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql`false`}
            ), 0)::int AS "qty90d",
            COALESCE(SUM(r.quantity), 0)::int AS "qty365d",
            COALESCE(SUM(r.sales_krw), 0)::numeric(16,2) AS "sales365d",
            COALESCE(SUM(r.net_profit_krw), 0)::numeric(16,2) AS "profit365d",
            BOOL_OR(r.is_new_product) AS "isNewFlagged"
          FROM sales_report_sku_rows r
          JOIN sales_report_snapshots s ON s.id = r.snapshot_id
          WHERE r.snapshot_id IN (${sql.join(allRepSnapshotIds.map((id) => sql`${id}::uuid`), sql`, `)})
          GROUP BY r.sku
        `)
      : Promise.resolve([]),

    // 2c. Live aggregate ONLY when live mode requested
    !isDeadStockOnly && isLiveAggregate
      ? aggregateLiveSaasSalesReport({
          workspaceUserId: wsId,
          reportMonth: resolvedPeriod.targetMonths[0] ?? currentKstMonth,
          periodStart,
          periodEnd,
        }).catch(() => null)
      : Promise.resolve(null),

    // 2d. Unified Inventory + Products + Multi-source Cost + Import Batches + Upcoming Inbound (1 CTE!)
    db.execute<InventoryMasterRow>(sql`
      WITH inv_agg AS (
        SELECT
          i.sku,
          MAX(NULLIF(BTRIM(i.product_name), '')) AS inv_product_name,
          MAX(NULLIF(BTRIM(i.option_name), '')) AS inv_option_name,
          COALESCE(SUM(GREATEST(i.total_stock, 0)), 0)::int AS total_stock,
          COALESCE(SUM(GREATEST(i.available_stock, 0)), 0)::int AS available_stock,
          COALESCE(SUM(GREATEST(i.total_stock, 0)) FILTER (WHERE COALESCE(BTRIM(i.warehouse_zone), '') <> '쿠팡'), 0)::int AS general_total_stock,
          COALESCE(SUM(GREATEST(i.available_stock, 0)) FILTER (WHERE COALESCE(BTRIM(i.warehouse_zone), '') <> '쿠팡'), 0)::int AS general_available_stock,
          COALESCE(SUM(GREATEST(i.total_stock, 0)) FILTER (WHERE BTRIM(i.warehouse_zone) = '쿠팡'), 0)::int AS coupang_stock,
          STRING_AGG(DISTINCT NULLIF(BTRIM(i.warehouse_zone), ''), ', ')
            FILTER (WHERE i.total_stock > 0 OR i.available_stock > 0) AS warehouse_zones,
          STRING_AGG(DISTINCT NULLIF(BTRIM(i.warehouse_zone), ''), ', ')
            FILTER (WHERE (i.total_stock > 0 OR i.available_stock > 0) AND COALESCE(BTRIM(i.warehouse_zone), '') <> '쿠팡') AS general_warehouse_zones,
          MAX(NULLIF(NULLIF(BTRIM(i.sector_code), ''), '0')) AS sector_code
        FROM inventory i
        WHERE i.user_id = ${wsId}
        GROUP BY i.sku
      ),
      prod_dedup AS (
        SELECT DISTINCT ON (p.internal_sku)
          p.internal_sku AS sku,
          NULLIF(BTRIM(p.name), '') AS prod_name,
          p.status::text AS product_status,
          p.created_at AS product_created_at,
          NULLIF(p.cost_price::numeric, 0) AS master_cost_price,
          NULLIF(
            regexp_replace(
              COALESCE(
                NULLIF(p.metadata->'esa009m'->>'works 신규 원가', ''),
                NULLIF(p.metadata->'esa009m'->>'works 기존 원가', ''),
                ''
              ),
              '[^0-9.-]',
              '',
              'g'
            ),
            ''
          )::numeric AS works_cost,
          p.metadata->'deadStockReserve'->>'excluded' AS reserve_excluded_raw,
          NULLIF(BTRIM(p.metadata->'deadStockReserve'->>'reason'), '') AS reserve_reason,
          NULLIF(NULLIF(BTRIM(p.metadata->'esa009m'->>'한국창고기준 위치'), ''), '0') AS esa_location,
          NULLIF(NULLIF(BTRIM(p.warehouse_location), ''), '0') AS prod_warehouse_location
        FROM products p
        WHERE p.user_id = ${wsId}
        ORDER BY p.internal_sku, (p.status::text <> 'deleted') DESC, p.updated_at DESC
      ),
      import_latest AS (
        SELECT DISTINCT ON (cbi.sku)
          cbi.sku,
          NULLIF(cbi.calculated_unit_cost_krw::numeric, 0) AS import_cost,
          cb.batch_code AS latest_batch_code,
          COALESCE(cb.arrival_date, cbi.created_at::date) AS latest_import_date,
          NULLIF(NULLIF(BTRIM(cbi.location), ''), '0') AS import_location,
          NULLIF(BTRIM(cbi.product_name), '') AS import_product_name,
          NULLIF(BTRIM(cbi.option_name), '') AS import_option_name
        FROM cost_import_batch_items cbi
        JOIN cost_import_batches cb ON cb.id = cbi.batch_id
        WHERE cbi.user_id = ${wsId}
        ORDER BY cbi.sku, cb.arrival_date DESC NULLS LAST, cbi.created_at DESC
      ),
      import_summary AS (
        SELECT
          cbi.sku,
          MIN(COALESCE(cb.arrival_date, cbi.created_at::date)) AS first_import_date,
          COALESCE(SUM(GREATEST(cbi.quantity, 0)), 0)::int AS total_imported_qty,
          BOOL_OR(cbi.anomaly_flags::text LIKE '%new_product_no_prev_cost%') AS has_new_import_flag
        FROM cost_import_batch_items cbi
        JOIN cost_import_batches cb ON cb.id = cbi.batch_id
        WHERE cbi.user_id = ${wsId}
        GROUP BY cbi.sku
      ),
      upcoming_inbound AS (
        SELECT
          isi.sku,
          MIN(s.expected_date) AS next_inbound_date,
          COALESCE(SUM(GREATEST(isi.expected_qty, 0)), 0)::int AS next_inbound_qty,
          MAX(s.title) AS next_inbound_title
        FROM inbound_schedule_items isi
        JOIN inbound_schedules s ON s.id = isi.schedule_id
        WHERE s.user_id = ${wsId}
          AND s.status = 'scheduled'
          AND isi.sku IS NOT NULL
          AND BTRIM(isi.sku) <> ''
        GROUP BY isi.sku
      ),
      all_skus AS (
        SELECT sku FROM inv_agg
        UNION
        SELECT sku FROM prod_dedup
        UNION
        SELECT sku FROM import_summary
      )
      SELECT
        a.sku,
        COALESCE(inv.inv_product_name, p.prod_name, il.import_product_name, a.sku) AS "productName",
        COALESCE(inv.inv_option_name, il.import_option_name) AS "optionName",
        p.product_status AS "productStatus",
        to_char(p.product_created_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS "productCreatedAt",
        COALESCE(inv.total_stock, 0)::int AS "totalStock",
        COALESCE(inv.available_stock, 0)::int AS "availableStock",
        COALESCE(inv.general_total_stock, 0)::int AS "generalTotalStock",
        COALESCE(inv.general_available_stock, 0)::int AS "generalAvailableStock",
        COALESCE(inv.coupang_stock, 0)::int AS "coupangStock",
        inv.warehouse_zones AS "warehouseZones",
        inv.general_warehouse_zones AS "generalWarehouseZones",
        COALESCE(inv.sector_code, p.esa_location, il.import_location, p.prod_warehouse_location, inv.warehouse_zones, '미지정') AS "warehouseLocation",
        p.master_cost_price::numeric(14,2) AS "masterCostPrice",
        p.works_cost::numeric(14,2) AS "worksCost",
        p.reserve_excluded_raw AS "reserveExcludedRaw",
        p.reserve_reason AS "reserveReason",
        il.import_cost::numeric(14,2) AS "importCost",
        il.latest_batch_code AS "latestImportBatchCode",
        to_char(il.latest_import_date, 'YYYY-MM-DD') AS "latestImportDate",
        to_char(isum.first_import_date, 'YYYY-MM-DD') AS "firstImportDate",
        COALESCE(isum.total_imported_qty, 0)::int AS "totalImportedQty",
        COALESCE(isum.has_new_import_flag, false) AS "hasNewImportFlag",
        NULL::numeric(14,2) AS "srCost",
        to_char(ui.next_inbound_date, 'YYYY-MM-DD') AS "nextInboundDate",
        ui.next_inbound_qty AS "nextInboundQty",
        ui.next_inbound_title AS "nextInboundTitle"
      FROM all_skus a
      LEFT JOIN inv_agg inv ON inv.sku = a.sku
      LEFT JOIN prod_dedup p ON p.sku = a.sku
      LEFT JOIN import_latest il ON il.sku = a.sku
      LEFT JOIN import_summary isum ON isum.sku = a.sku
      LEFT JOIN upcoming_inbound ui ON ui.sku = a.sku
    `),

    // 2e. SINGLE unified scan of outbound_reflection_lines + channel_sales_lines + non-overlapping orders!
    db.execute<UnifiedChannelLineRow>(sql`
      WITH ob_max AS (
        SELECT MAX(shipment_date) AS max_date
        FROM outbound_reflection_lines
        WHERE user_id = ${wsId}
          AND reflection_status = 'applied'
          AND shipment_date <= ${todayKst}::date + 1
      ),
      raw_events AS (
        SELECT
          sku,
          marketplace_name AS channel_name,
          shipment_date AS sold_date,
          GREATEST(quantity, 0)::int AS qty,
          GREATEST(COALESCE(sales_amount::numeric, 0), 0) AS sales_krw
        FROM outbound_reflection_lines
        WHERE user_id = ${wsId}
          AND reflection_status = 'applied'
          AND COALESCE(claim_type, '') <> 'return'
          AND sku IS NOT NULL
          AND BTRIM(sku) <> ''
          AND shipment_date >= LEAST(${periodStart}::date, (${todayKst}::date - interval '365 days')::date)
          AND shipment_date <= ${todayKst}::date + 1

        UNION ALL

        SELECT
          csl.source_sku AS sku,
          '대량 특판'::text AS channel_name,
          csl.occurred_on AS sold_date,
          GREATEST(csl.quantity, 0)::int AS qty,
          GREATEST(COALESCE(csl.sales_amount::numeric, 0), 0) AS sales_krw
        FROM channel_sales_lines csl
        WHERE csl.user_id = ${wsId}
          AND csl.source_sku IS NOT NULL
          AND BTRIM(csl.source_sku) <> ''
          AND csl.channel = 'bulk'
          AND csl.occurred_on >= LEAST(${periodStart}::date, (${todayKst}::date - interval '365 days')::date)
          AND csl.occurred_on <= ${todayKst}::date + 1

        UNION ALL

        SELECT
          COALESCE(NULLIF(BTRIM(oi.locked_sku), ''), NULLIF(BTRIM(oi.sku), '')) AS sku,
          o.marketplace_id AS channel_name,
          (o.ordered_at AT TIME ZONE 'Asia/Seoul')::date AS sold_date,
          GREATEST(COALESCE(oi.locked_quantity, oi.quantity * COALESCE(oi.sku_multiplier, 1)), 0)::int AS qty,
          GREATEST(COALESCE(oi.unit_price::numeric, 0) * GREATEST(COALESCE(oi.locked_quantity, oi.quantity), 1), 0) AS sales_krw
        FROM orders o
        JOIN order_items oi ON oi.order_id = o.id
        CROSS JOIN ob_max
        WHERE o.user_id = ${wsId}
          AND o.is_copy = false
          AND o.status::text NOT IN ('cancelled', 'cancel_requested', 'returned', 'return_requested')
          AND COALESCE(NULLIF(BTRIM(oi.locked_sku), ''), NULLIF(BTRIM(oi.sku), '')) IS NOT NULL
          AND (o.ordered_at AT TIME ZONE 'Asia/Seoul')::date >= LEAST(${periodStart}::date, (${todayKst}::date - interval '365 days')::date)
          AND (o.ordered_at AT TIME ZONE 'Asia/Seoul')::date <= ${todayKst}::date + 1
          AND (
            ob_max.max_date IS NULL
            OR (o.ordered_at AT TIME ZONE 'Asia/Seoul')::date > ob_max.max_date
            OR ${isLiveAggregate}
          )
      )
      SELECT
        sku,
        channel_name AS "channelName",
        COALESCE(SUM(qty) FILTER (WHERE sold_date >= ${periodStart}::date AND sold_date <= ${periodEnd}::date), 0)::int AS "periodQty",
        COALESCE(SUM(sales_krw) FILTER (WHERE sold_date >= ${periodStart}::date AND sold_date <= ${periodEnd}::date), 0)::numeric(16,2) AS "periodSalesKrw",
        COUNT(*) FILTER (WHERE sold_date >= ${periodStart}::date AND sold_date <= ${periodEnd}::date)::int AS "periodOrderCount",
        COALESCE(SUM(qty) FILTER (WHERE sold_date >= (${todayKst}::date - interval '30 days')), 0)::int AS "qty30d",
        COALESCE(SUM(qty) FILTER (WHERE sold_date >= (${todayKst}::date - interval '60 days')), 0)::int AS "qty60d",
        COALESCE(SUM(qty) FILTER (WHERE sold_date >= (${todayKst}::date - interval '90 days')), 0)::int AS "qty90d",
        COALESCE(SUM(qty) FILTER (WHERE sold_date >= (${todayKst}::date - interval '180 days')), 0)::int AS "qty180d",
        COALESCE(SUM(qty), 0)::int AS "qty365d",
        COALESCE(SUM(sales_krw) FILTER (WHERE sold_date >= (${todayKst}::date - interval '180 days')), 0)::numeric(16,2) AS "sales180d",
        COALESCE(SUM(sales_krw), 0)::numeric(16,2) AS "sales365d",
        to_char(MAX(sold_date) FILTER (WHERE qty > 0), 'YYYY-MM-DD') AS "lastSoldDate"
      FROM raw_events
      GROUP BY sku, channel_name
    `),
  ])

  // Step 3: Build Top KPI Band (100% real confirmed sales or live SaaS aggregate, entity-filtered)
  const allChannelsForPeriod: SalesReportChannelRowInput[] = isLiveAggregate
    ? (liveAggregateResult?.snapshot.channels ?? [])
    : periodChannelRowsDb.map((r) => ({
        rowOrder: r.rowOrder,
        channelGroup: r.channelGroup as SalesChannelGroup,
        salesTypeLabel: r.salesTypeLabel,
        siteName: r.siteName,
        mallName: r.mallName,
        mallAccountId: r.mallAccountId,
        ownerEntity: r.ownerEntity ?? formatOwnerEntityLabel(normalizeOwnerEntity(r)),
        excludedFromSubtotal: r.excludedFromSubtotal,
        generalSalesKrw: toNum(r.generalSalesKrw),
        alwaysEventSalesKrw: toNum(r.alwaysEventSalesKrw),
        eventSalesKrw: toNum(r.eventSalesKrw),
        paidShippingKrw: toNum(r.paidShippingKrw),
        confirmedSalesKrw: toNum(r.confirmedSalesKrw),
        expectedRemainingSalesKrw: toNum(r.expectedRemainingSalesKrw),
        projectedMonthSalesKrw: toNum(r.projectedMonthSalesKrw),
        feeRate: toOptNum(r.feeRate),
        platformFeeKrw: toNum(r.platformFeeKrw),
        expectedSettlementKrw: toNum(r.expectedSettlementKrw),
        productCostKrw: toNum(r.productCostKrw),
        vatNetKrw: toNum(r.vatNetKrw),
        parcelCount: r.parcelCount,
        actualShippingCostKrw: toNum(r.actualShippingCostKrw),
        boxCostKrw: toNum(r.boxCostKrw),
        grossProfitKrw: toNum(r.grossProfitKrw),
        grossProfitRate: toNum(r.grossProfitRate),
        netSalesExclShippingKrw: toNum(r.netSalesExclShippingKrw),
        profitExclShippingKrw: toNum(r.profitExclShippingKrw),
        profitRateExclShipping: toNum(r.profitRateExclShipping),
        otherInputVatKrw: toNum(r.otherInputVatKrw),
        purchaseCostVatKrw: toNum(r.purchaseCostVatKrw),
        salesVatKrw: toNum(r.salesVatKrw),
        orderCount: r.orderCount,
      }))

  const entitySummary =
    allChannelsForPeriod.length > 0 ? computeEntityBreakdown(allChannelsForPeriod) : null
  const filteredChannels = filterChannelsByEntity(allChannelsForPeriod, entityFilter)
  const { grandTotal } = computeGroupSubtotalsAndTotal(filteredChannels)

  // Match exact snapshot headline numbers when entity === 'all' and channel rows exist
  const confirmedSalesKrw =
    entityFilter === 'all' && !isLiveAggregate && selectedRepSnapshots.length > 0
      ? roundNum(
          selectedRepSnapshots.reduce((sum, s) => sum + s.confirmedSalesKrw, 0),
          0,
        )
      : roundNum(grandTotal.confirmedSalesKrw, 0)
  const grossProfitKrw =
    entityFilter === 'all' && !isLiveAggregate && selectedRepSnapshots.length > 0
      ? roundNum(
          selectedRepSnapshots.reduce((sum, s) => sum + s.grossProfitKrw, 0),
          0,
        )
      : roundNum(grandTotal.grossProfitKrw, 0)
  const grossProfitRate = roundNum(safeDiv(grossProfitKrw, confirmedSalesKrw), 4)
  const paidShippingKrw =
    entityFilter === 'all' && !isLiveAggregate && selectedRepSnapshots.length > 0
      ? roundNum(
          selectedRepSnapshots.reduce((sum, s) => sum + s.paidShippingKrw, 0),
          0,
        )
      : roundNum(grandTotal.paidShippingKrw, 0)
  const pureProductSalesKrw =
    entityFilter === 'all' && !isLiveAggregate && selectedRepSnapshots.length > 0
      ? roundNum(
          selectedRepSnapshots.reduce((sum, s) => sum + s.salesExclShippingKrw, 0),
          0,
        )
      : roundNum(
          grandTotal.generalSalesKrw + grandTotal.alwaysEventSalesKrw + grandTotal.eventSalesKrw,
          0,
        )
  const expectedSettlementKrw =
    entityFilter === 'all' && !isLiveAggregate && selectedRepSnapshots.length > 0
      ? roundNum(
          selectedRepSnapshots.reduce((sum, s) => sum + s.expectedSettlementKrw, 0),
          0,
        )
      : roundNum(grandTotal.expectedSettlementKrw, 0)

  const salesChangeRate =
    entityFilter === 'all' && prevPeriodSalesKrw !== null && prevPeriodSalesKrw > 0
      ? roundNum((confirmedSalesKrw - prevPeriodSalesKrw) / prevPeriodSalesKrw, 4)
      : null

  // Step 4: Index master inventory, trailing sales, SR trailing, and channel maps
  const masterRows = extractRows<InventoryMasterRow>(masterInventoryRaw)
  const masterBySku = new Map<string, InventoryMasterRow>()
  for (const r of masterRows) {
    masterBySku.set(r.sku, {
      ...r,
      totalStock: toNum(r.totalStock),
      availableStock: toNum(r.availableStock),
      generalTotalStock: toNum(r.generalTotalStock),
      generalAvailableStock: toNum(r.generalAvailableStock),
      coupangStock: toNum(r.coupangStock),
      masterCostPrice: toOptNum(r.masterCostPrice),
      worksCost: toOptNum(r.worksCost),
      importCost: toOptNum(r.importCost),
      srCost: toOptNum(r.srCost),
      totalImportedQty: toNum(r.totalImportedQty),
      hasNewImportFlag: Boolean(r.hasNewImportFlag),
      nextInboundQty: toOptNum(r.nextInboundQty),
    })
  }

  const periodChannelsBySku = new Map<
    string,
    Array<{ channelName: string; quantity: number; salesKrw: number; orderCount: number }>
  >()
  const newChannelsBySku = new Map<
    string,
    Array<{ channelName: string; quantity: number; salesKrw: number; orderCount: number }>
  >()
  const trailingBySku = new Map<
    string,
    {
      ob30d: number
      ob60d: number
      ob90d: number
      ob365d: number
      obSales365d: number
      lastLineDate: string | null
      lastLineChannel: string | null
      lastLineQty: number
    }
  >()

  for (const r of extractRows<UnifiedChannelLineRow>(unifiedChannelLinesRaw)) {
    const periodQty = toNum(r.periodQty)
    const periodSales = toNum(r.periodSalesKrw)
    const periodOrders = toNum(r.periodOrderCount)
    if (periodQty > 0 || periodSales > 0) {
      const list = periodChannelsBySku.get(r.sku) ?? []
      list.push({
        channelName: r.channelName,
        quantity: periodQty,
        salesKrw: periodSales,
        orderCount: periodOrders,
      })
      periodChannelsBySku.set(r.sku, list)
    }

    const qty180 = toNum(r.qty180d)
    const sales180 = toNum(r.sales180d)
    if (qty180 > 0 || sales180 > 0) {
      const list = newChannelsBySku.get(r.sku) ?? []
      list.push({
        channelName: r.channelName,
        quantity: qty180,
        salesKrw: sales180,
        orderCount: Math.max(1, periodOrders),
      })
      newChannelsBySku.set(r.sku, list)
    }

    const acc = trailingBySku.get(r.sku) ?? {
      ob30d: 0,
      ob60d: 0,
      ob90d: 0,
      ob365d: 0,
      obSales365d: 0,
      lastLineDate: null,
      lastLineChannel: null,
      lastLineQty: 0,
    }
    const q30 = toNum(r.qty30d)
    const q60 = toNum(r.qty60d)
    const q90 = toNum(r.qty90d)
    const q365 = toNum(r.qty365d)
    acc.ob30d += q30
    acc.ob60d += q60
    acc.ob90d += q90
    acc.ob365d += q365
    acc.obSales365d += toNum(r.sales365d)
    const d = toDateStr(r.lastSoldDate)
    if (
      d &&
      (!acc.lastLineDate || d > acc.lastLineDate || (d === acc.lastLineDate && q365 > acc.lastLineQty))
    ) {
      acc.lastLineDate = d
      acc.lastLineChannel = r.channelName
      acc.lastLineQty = q365
    }
    trailingBySku.set(r.sku, acc)
  }

  const srTrailingBySku = new Map<string, UnifiedSrSkuRow>()
  for (const r of extractRows<UnifiedSrSkuRow>(unifiedSrRaw)) {
    srTrailingBySku.set(r.sku, {
      ...r,
      periodQty: toNum(r.periodQty),
      periodOrderCount: toNum(r.periodOrderCount),
      periodSalesKrw: toNum(r.periodSalesKrw),
      periodProfitKrw: toNum(r.periodProfitKrw),
      periodUnitCostKrw: toOptNum(r.periodUnitCostKrw),
      qty30d: toNum(r.qty30d),
      qty60d: toNum(r.qty60d),
      qty90d: toNum(r.qty90d),
      qty365d: toNum(r.qty365d),
      sales365d: toNum(r.sales365d),
      profit365d: toNum(r.profit365d),
      isNewFlagged: Boolean(r.isNewFlagged),
    })
  }

  function resolveCostForSku(
    sku: string,
    overrideSrCost?: number | null,
  ): { unitCostKrw: number | null; costSource: UnitCostSource } {
    const m = masterBySku.get(sku)
    const sr = srTrailingBySku.get(sku)
    return resolveUnitCostWithFallback({
      masterCostPrice: m?.masterCostPrice,
      worksCost: m?.worksCost,
      importBatchUnitCost: m?.importCost,
      salesReportUnitCost: overrideSrCost ?? m?.srCost ?? sr?.periodUnitCostKrw,
    })
  }

  function getTrailingMetrics(sku: string) {
    const line = trailingBySku.get(sku)
    const sr = srTrailingBySku.get(sku)
    const sold30dQty = Math.max(line?.ob30d ?? 0, sr?.qty30d ?? 0)
    const sold60dQty = Math.max(line?.ob60d ?? 0, sr?.qty60d ?? 0)
    const sold90dQty = Math.max(line?.ob90d ?? 0, sr?.qty90d ?? 0)
    const sold365dQty = Math.max(line?.ob365d ?? 0, sr?.qty365d ?? 0)
    const lineDate = toDateStr(line?.lastLineDate)
    const srDate = toDateStr(sr?.latestPeriodEnd)
    let lastSoldDate: string | null = null
    let lastSoldChannel: string | null = null
    if (lineDate && (!srDate || lineDate >= srDate)) {
      lastSoldDate = lineDate
      lastSoldChannel = line?.lastLineChannel ? normalizeChannelLabel(line.lastLineChannel) : null
    } else if (srDate) {
      lastSoldDate = srDate
      lastSoldChannel = line?.lastLineChannel
        ? normalizeChannelLabel(line.lastLineChannel)
        : '월별보고 집계'
    }
    return { sold30dQty, sold60dQty, sold90dQty, sold365dQty, lastSoldDate, lastSoldChannel }
  }

  // Step 5: Build Tab 1 — Best Products × Sales Channel Cross-Analysis
  interface RawBestSku {
    sku: string
    productName: string
    optionName: string | null
    quantity: number
    orderCount: number
    salesKrw: number
    netProfitKrw: number
    unitCostKrw: number | null
    isNewProduct: boolean
  }

  const rawPeriodSkus: RawBestSku[] = isDeadStockOnly
    ? []
    : isLiveAggregate
      ? (liveAggregateResult?.snapshot.skus ?? []).map((s) => ({
          sku: s.sku,
          productName: s.productName,
          optionName: s.optionName ?? null,
          quantity: s.quantity,
          orderCount: s.orderCount,
          salesKrw: s.salesKrw,
          netProfitKrw: s.netProfitKrw,
          unitCostKrw: s.unitCostKrw,
          isNewProduct: Boolean(s.isNewProduct),
        }))
      : Array.from(srTrailingBySku.values())
          .filter((r) => r.periodQty > 0 || r.periodSalesKrw > 0)
          .map((r) => ({
            sku: r.sku,
            productName: r.productName ?? r.sku,
            optionName: r.optionName,
            quantity: r.periodQty,
            orderCount: r.periodOrderCount,
            salesKrw: r.periodSalesKrw,
            netProfitKrw: r.periodProfitKrw,
            unitCostKrw: r.periodUnitCostKrw,
            isNewProduct: r.isNewFlagged,
          }))

  const totalPeriodSkuSales = rawPeriodSkus.reduce((sum, s) => sum + Math.max(0, s.salesKrw), 0)
  const totalSoldQty = rawPeriodSkus.reduce((sum, s) => sum + Math.max(0, s.quantity), 0)
  const activeSoldSkuCount = rawPeriodSkus.filter((s) => s.quantity > 0 || s.salesKrw > 0).length

  const bestAllBuilt: BestProductRow[] = rawPeriodSkus
    .filter((s) => s.quantity > 0 || s.salesKrw > 0)
    .map((s) => {
      const m = masterBySku.get(s.sku)
      const costInfo = resolveCostForSku(s.sku, s.unitCostKrw)
      const profitRate = roundNum(safeDiv(s.netProfitKrw, s.salesKrw), 4)
      const { contributionGrade } = classifyContributionGrade(
        s.salesKrw,
        totalPeriodSkuSales,
        s.isNewProduct,
      )
      const rawChannels = periodChannelsBySku.get(s.sku) ?? []
      const allChannels = buildChannelBreakdown(rawChannels)
      const channelDataSource = allChannels.length > 0 ? 'channel_lines' : 'monthly_report_only'
      const expansion = evaluateChannelExpansion({
        salesKrw: s.salesKrw,
        quantity: s.quantity,
        contributionGrade,
        channels: allChannels,
      })

      const trailing = getTrailingMetrics(s.sku)
      const currentStockQty = m?.totalStock ?? 0
      const availableStockQty = m?.availableStock ?? 0
      const stockout = evaluateStockoutAlert({
        availableStockQty,
        trailing30dQty: trailing.sold30dQty,
        periodQty: s.quantity,
        periodDays,
      })

      const zones = m?.warehouseZones
        ? m.warehouseZones.split(',').map((z) => z.trim()).filter(Boolean)
        : []

      return {
        rank: 0,
        sku: s.sku,
        productName: s.productName || m?.productName || s.sku,
        optionName: s.optionName ?? m?.optionName ?? null,
        contributionGrade: contributionGrade as ContributionGrade,
        quantity: s.quantity,
        orderCount: s.orderCount,
        salesKrw: roundNum(s.salesKrw, 0),
        netProfitKrw: roundNum(s.netProfitKrw, 0),
        profitRate,
        unitCostKrw: costInfo.unitCostKrw,
        costSource: costInfo.costSource,
        channelDataSource,
        activeChannelCount: allChannels.length,
        topChannels: allChannels.slice(0, 3),
        allChannels,
        top2ChannelShare: expansion.top2ChannelShare,
        recommendExpansion: expansion.recommendExpansion,
        expansionHint: expansion.expansionHint,
        suggestedChannels: expansion.suggestedChannels,
        currentStockQty,
        availableStockQty,
        warehouseLocation: m?.warehouseLocation ?? '미지정',
        warehouseZones: zones,
        dailyVelocity: stockout.dailyVelocity,
        daysOfStockRemaining: stockout.daysOfStockRemaining,
        stockoutAlert: stockout.stockoutAlert,
        stockoutLabel: stockout.stockoutLabel,
        nextInboundDate: toDateStr(m?.nextInboundDate),
        nextInboundQty: m?.nextInboundQty ?? null,
        nextInboundTitle: m?.nextInboundTitle ?? null,
      }
    })

  // Sort best products
  bestAllBuilt.sort((a, b) => {
    if (bestSort === 'profit') return b.netProfitKrw - a.netProfitKrw || b.salesKrw - a.salesKrw
    if (bestSort === 'quantity') return b.quantity - a.quantity || b.salesKrw - a.salesKrw
    return b.salesKrw - a.salesKrw || b.quantity - a.quantity
  })
  bestAllBuilt.forEach((row, i) => {
    row.rank = i + 1
  })

  const bestProductsSummary = {
    totalRankedSkus: bestAllBuilt.length,
    expansionCandidateCount: bestAllBuilt.filter((r) => r.recommendExpansion).length,
    stockoutAlertCount: bestAllBuilt.filter((r) => r.stockoutAlert).length,
    channelBreakdownMatchedCount: bestAllBuilt.filter((r) => r.channelDataSource === 'channel_lines').length,
  }

  // Step 6: Build Tab 2 — New Product Launch & Initial Reaction Tracker
  const newProductRowsAll: NewProductRow[] = []
  if (!isDeadStockOnly) for (const m of masterBySku.values()) {
    const firstImportDate = toDateStr(m.firstImportDate)
    const createdDate = toDateStr(m.productCreatedAt)
    const daysSinceImport = daysBetween(firstImportDate, todayKst)
    const daysSinceCreated = daysBetween(createdDate, todayKst)
    const sr = srTrailingBySku.get(m.sku)
    const isPrefix112 = /^112\d{3}/.test(m.sku)
    const isRecentImportNew =
      m.hasNewImportFlag && (daysSinceImport === null || daysSinceImport <= newWindowDays)
    const isRecentMasterCreated =
      m.productStatus !== 'deleted' &&
      daysSinceCreated !== null &&
      daysSinceCreated <= newWindowDays
    const isReportFlagged = Boolean(sr?.isNewFlagged)

    const matched =
      skuPrefixMode === 'prefix_112'
        ? isPrefix112 && (m.totalStock > 0 || m.totalImportedQty > 0 || (sr?.qty365d ?? 0) > 0)
        : isRecentImportNew || isRecentMasterCreated || isReportFlagged

    if (!matched) continue
    // Skip ghost rows with zero stock, zero import, zero sales
    const trailing = getTrailingMetrics(m.sku)
    const lineChannelsRaw = newChannelsBySku.get(m.sku) ?? []
    const soldChannels = buildChannelBreakdown(lineChannelsRaw)
    const channelSumQty = soldChannels.reduce((sum, c) => sum + c.quantity, 0)
    const channelSumSales = soldChannels.reduce((sum, c) => sum + c.salesKrw, 0)

    const cumulativeSoldQty = Math.max(channelSumQty, trailing.sold90dQty, sr?.qty90d ?? 0)
    const cumulativeSalesKrw = roundNum(
      Math.max(channelSumSales, sr?.sales365d ?? 0, trailingBySku.get(m.sku)?.obSales365d ?? 0),
      0,
    )

    if (m.totalStock <= 0 && m.totalImportedQty <= 0 && cumulativeSoldQty <= 0) continue

    let newSourceTag: NewProductRow['newSourceTag'] = 'master_created'
    let newSourceLabel = '신규 품목 등록'
    let launchDate = createdDate
    if (isRecentImportNew) {
      newSourceTag = 'import_new'
      newSourceLabel = '수입 신규입고'
      launchDate = firstImportDate ?? createdDate
    } else if (isReportFlagged) {
      newSourceTag = 'report_flagged'
      newSourceLabel = '매출보고 신상품'
      launchDate = firstImportDate ?? createdDate
    } else if (skuPrefixMode === 'prefix_112' && !isRecentMasterCreated) {
      newSourceTag = 'prefix_112'
      newSourceLabel = '신규 품번(112xxx)'
      launchDate = firstImportDate ?? createdDate
    }

    const daysSinceLaunch = daysBetween(launchDate, todayKst)
    const baseStockQty = Math.max(m.totalImportedQty, m.totalStock + cumulativeSoldQty)
    const costInfo = resolveCostForSku(m.sku)
    const estimatedProfitKrw =
      sr && sr.sales365d > 0
        ? roundNum(sr.profit365d, 0)
        : costInfo.unitCostKrw && cumulativeSalesKrw > 0
          ? roundNum(cumulativeSalesKrw - cumulativeSoldQty * costInfo.unitCostKrw, 0)
          : 0
    const profitRate = roundNum(safeDiv(estimatedProfitKrw, cumulativeSalesKrw), 4)

    const reaction = classifyNewProductReaction({
      cumulativeSoldQty,
      baseStockQty,
      currentStockQty: m.totalStock,
      activeChannelCount: soldChannels.length,
      daysSinceLaunch,
    })

    newProductRowsAll.push({
      sku: m.sku,
      productName: m.productName ?? sr?.productName ?? m.sku,
      optionName: m.optionName ?? sr?.optionName ?? null,
      launchDate,
      daysSinceLaunch,
      importBatchCode: m.latestImportBatchCode ?? null,
      newSourceTag,
      newSourceLabel,
      baseStockQty,
      importedQty: m.totalImportedQty,
      currentStockQty: m.totalStock,
      availableStockQty: m.availableStock,
      cumulativeSoldQty,
      sellThroughRate: reaction.sellThroughRate,
      cumulativeSalesKrw,
      cumulativeProfitKrw: estimatedProfitKrw,
      profitRate,
      unitCostKrw: costInfo.unitCostKrw,
      costSource: costInfo.costSource,
      warehouseLocation: m.warehouseLocation ?? '미지정',
      soldChannels: soldChannels.slice(0, 6),
      reactionStatus: reaction.reactionStatus,
      reactionLabel: reaction.reactionLabel,
      reactionHint: reaction.reactionHint,
    })
  }

  // Sort new products: hot/sales desc, then launchDate desc, then currentStock desc
  newProductRowsAll.sort(
    (a, b) =>
      b.cumulativeSalesKrw - a.cumulativeSalesKrw ||
      b.cumulativeSoldQty - a.cumulativeSoldQty ||
      (b.launchDate ?? '').localeCompare(a.launchDate ?? '') ||
      b.currentStockQty - a.currentStockQty,
  )

  const launchedSkuCount = newProductRowsAll.filter((r) => r.cumulativeSoldQty > 0).length
  const unlaunchedSkuCount = newProductRowsAll.length - launchedSkuCount
  const newProductsSummary = {
    windowDays: newWindowDays,
    skuPrefixMode,
    totalNewSkus: newProductRowsAll.length,
    launchedSkuCount,
    unlaunchedSkuCount,
    hotCount: newProductRowsAll.filter((r) => r.reactionStatus === 'hot').length,
    steadyCount: newProductRowsAll.filter((r) => r.reactionStatus === 'steady').length,
    stalledCount: newProductRowsAll.filter((r) => r.reactionStatus === 'stalled').length,
    totalNewSalesKrw: roundNum(
      newProductRowsAll.reduce((sum, r) => sum + r.cumulativeSalesKrw, 0),
      0,
    ),
    totalNewProfitKrw: roundNum(
      newProductRowsAll.reduce((sum, r) => sum + r.cumulativeProfitKrw, 0),
      0,
    ),
    avgSellThroughRate:
      newProductRowsAll.length > 0
        ? roundNum(
            newProductRowsAll.reduce((sum, r) => sum + r.sellThroughRate, 0) /
              newProductRowsAll.length,
            4,
          )
        : 0,
  }

  // Step 7: Build Tab 3 — Dead Stock & Overstock Clearance Radar
  let inStockSkuCount = 0
  let totalStockQty = 0
  let totalAvailableStockQty = 0
  let totalInventoryValueKrw = 0
  let costResolvedSkuCount = 0
  let costMissingSkuCount = 0
  let protectedRecentArrivalCount = 0
  let coupangZoneOnlySkuCount = 0
  let coupangZoneStockQty = 0
  let coupangZoneValueKrw = 0

  const allDeadStockCandidates: DeadStockRow[] = []

  for (const m of masterBySku.values()) {
    if (m.totalStock <= 0 && m.availableStock <= 0) continue
    const allZonesStockQty = Math.max(m.totalStock, m.availableStock)
    const generalStockQty = Math.max(m.generalTotalStock, m.generalAvailableStock)
    const coupangStockQty = Math.max(0, m.coupangStock)

    inStockSkuCount++
    totalStockQty += allZonesStockQty
    totalAvailableStockQty += Math.max(0, m.availableStock)

    const costInfo = resolveCostForSku(m.sku)
    if (costInfo.unitCostKrw !== null) {
      costResolvedSkuCount++
      totalInventoryValueKrw += allZonesStockQty * costInfo.unitCostKrw
      if (coupangStockQty > 0) {
        coupangZoneValueKrw += coupangStockQty * costInfo.unitCostKrw
      }
    } else {
      costMissingSkuCount++
    }

    if (coupangStockQty > 0) {
      coupangZoneStockQty += coupangStockQty
      if (generalStockQty <= 0) {
        coupangZoneOnlySkuCount++
      }
    }

    // Apply warehouse scope: in 'general_only' mode, evaluate only non-Coupang general warehouse stock
    const stockQty = warehouseScope === 'general_only' ? generalStockQty : allZonesStockQty
    const effectiveAvailableQty =
      warehouseScope === 'general_only' ? m.generalAvailableStock : m.availableStock
    if (stockQty <= 0) continue

    const firstImportDate = toDateStr(m.firstImportDate)
    const createdDate = toDateStr(m.productCreatedAt)
    const daysSinceImport = daysBetween(firstImportDate, todayKst)
    const daysSinceCreated = daysBetween(createdDate, todayKst)
    const isRecentArrival30d =
      (m.hasNewImportFlag && daysSinceImport !== null && daysSinceImport <= 30) ||
      (m.productStatus !== 'deleted' && daysSinceCreated !== null && daysSinceCreated <= 30)

    const reserveState = resolveDeadStockReserveExclusion({
      sku: m.sku,
      dbExcludedRaw: m.reserveExcludedRaw,
      dbReason: m.reserveReason,
    })

    if (isRecentArrival30d && !reserveState.isReserveExcluded) {
      protectedRecentArrivalCount++
    }

    const trailing = getTrailingMetrics(m.sku)
    const evalDead = classifyDeadStock({
      currentStockQty: stockQty,
      unitCostKrw: costInfo.unitCostKrw,
      sold30dQty: trailing.sold30dQty,
      sold60dQty: trailing.sold60dQty,
      sold90dQty: trailing.sold90dQty,
      lastSoldChannel: trailing.lastSoldChannel,
      deadStockDaysThreshold: deadStockDays,
    })

    const rawZonesStr =
      warehouseScope === 'general_only' ? m.generalWarehouseZones : m.warehouseZones
    const zones = rawZonesStr
      ? rawZonesStr.split(',').map((z) => z.trim()).filter(Boolean)
      : []

    allDeadStockCandidates.push({
      sku: m.sku,
      productName: m.productName ?? m.sku,
      optionName: m.optionName ?? null,
      grade: evalDead.grade,
      gradeLabel: evalDead.gradeLabel,
      warehouseZones: zones,
      warehouseLocation: m.warehouseLocation ?? '미지정',
      currentStockQty: stockQty,
      availableStockQty: effectiveAvailableQty,
      unitCostKrw: costInfo.unitCostKrw,
      costSource: costInfo.costSource,
      tiedUpCapitalKrw: evalDead.tiedUpCapitalKrw,
      sold30dQty: trailing.sold30dQty,
      sold60dQty: trailing.sold60dQty,
      sold90dQty: trailing.sold90dQty,
      sold365dQty: trailing.sold365dQty,
      lastSoldDate: trailing.lastSoldDate,
      lastSoldChannel: trailing.lastSoldChannel,
      daysSinceLastSale: daysBetween(trailing.lastSoldDate, todayKst),
      estimatedClearanceDays: evalDead.estimatedClearanceDays,
      estimatedClearanceMonths: evalDead.estimatedClearanceMonths,
      isRecentArrival30d,
      firstImportDate,
      prescriptionCode: evalDead.prescriptionCode,
      prescriptionLabel: evalDead.prescriptionLabel,
      isReserveExcluded: reserveState.isReserveExcluded,
      reserveExclusionReason: reserveState.reserveExclusionReason,
      reserveExclusionSource: reserveState.reserveExclusionSource,
      coupangStockQty,
      generalStockQty,
    })
  }

  const reserveExcludedRows = allDeadStockCandidates
    .filter((r) => r.isReserveExcluded)
    .sort((a, b) => b.tiedUpCapitalKrw - a.tiedUpCapitalKrw || b.currentStockQty - a.currentStockQty)

  const evaluatedPool = allDeadStockCandidates.filter((r) => {
    if (excludeRecentArrivals && r.isRecentArrival30d) return false
    if (!includeReserveExcluded && r.isReserveExcluded) return false
    return true
  })

  const critical90Rows = evaluatedPool.filter((r) => r.grade === 'critical_90d')
  const warning60Rows = evaluatedPool.filter((r) => r.grade === 'warning_60d')
  const overstock180Rows = evaluatedPool.filter((r) => r.grade === 'overstock_180d')
  const highVolumeRows = evaluatedPool.filter(
    (r) => r.grade === 'high_volume' || r.currentStockQty >= 300 || r.tiedUpCapitalKrw >= 1_000_000,
  )

  const sumQty = (rows: DeadStockRow[]) => rows.reduce((s, r) => s + r.currentStockQty, 0)
  const sumVal = (rows: DeadStockRow[]) => roundNum(rows.reduce((s, r) => s + r.tiedUpCapitalKrw, 0), 0)

  const critical90ValueKrw = sumVal(critical90Rows)
  const warning60ValueKrw = sumVal(warning60Rows)
  const overstock180ValueKrw = sumVal(overstock180Rows)
  const riskRows = evaluatedPool.filter(
    (r) => r.grade === 'critical_90d' || r.grade === 'warning_60d' || r.grade === 'overstock_180d',
  )

  const activeDeadFilter = options.deadStockFilter ?? 'all_risk'
  let filteredDeadRows =
    activeDeadFilter === 'critical_90d'
      ? critical90Rows
      : activeDeadFilter === 'warning_60d'
        ? warning60Rows
        : activeDeadFilter === 'overstock_180d'
          ? overstock180Rows
          : activeDeadFilter === 'high_volume'
            ? highVolumeRows
            : riskRows

  // Default sort: Tied-up capital DESC (묶인 재고금액 큰 순!)
  filteredDeadRows = [...filteredDeadRows].sort(
    (a, b) => b.tiedUpCapitalKrw - a.tiedUpCapitalKrw || b.currentStockQty - a.currentStockQty,
  )

  const deadStockSummary = {
    deadStockDaysThreshold: deadStockDays,
    excludeRecentArrivals,
    protectedRecentArrivalCount,
    warehouseScope,
    includeReserveExcluded,
    reserveExcludedSkuCount: reserveExcludedRows.length,
    reserveExcludedQty: sumQty(reserveExcludedRows),
    reserveExcludedValueKrw: sumVal(reserveExcludedRows),
    coupangZoneOnlySkuCount,
    coupangZoneStockQty,
    coupangZoneValueKrw: roundNum(coupangZoneValueKrw, 0),
    inStockSkuCount,
    totalInventoryValueKrw: roundNum(totalInventoryValueKrw, 0),
    costMissingSkuCount,
    critical90Count: critical90Rows.length,
    critical90Qty: sumQty(critical90Rows),
    critical90ValueKrw,
    warning60Count: warning60Rows.length,
    warning60Qty: sumQty(warning60Rows),
    warning60ValueKrw,
    overstock180Count: overstock180Rows.length,
    overstock180Qty: sumQty(overstock180Rows),
    overstock180ValueKrw,
    highVolumeCount: highVolumeRows.length,
    highVolumeValueKrw: sumVal(highVolumeRows),
    totalRiskSkuCount: riskRows.length,
    totalRiskQty: sumQty(riskRows),
    totalRiskValueKrw: sumVal(riskRows),
  }

  // Step 8: Structured highlights for Marketing & Growth Bot
  const marketingHighlights: MarketingGrowthHighlights = {
    topExpansionTargets: bestAllBuilt
      .filter((r) => r.recommendExpansion)
      .slice(0, 10)
      .map((r) => ({
        sku: r.sku,
        productName: r.productName,
        salesKrw: r.salesKrw,
        topChannel: r.topChannels[0]?.channelName ?? '집계',
        topChannelShare: r.topChannels[0]?.share ?? 0,
        suggestedChannels: r.suggestedChannels,
      })),
    topStockoutAlerts: bestAllBuilt
      .filter((r) => r.stockoutAlert)
      .slice(0, 10)
      .map((r) => ({
        sku: r.sku,
        productName: r.productName,
        availableStockQty: r.availableStockQty,
        daysOfStockRemaining: r.daysOfStockRemaining,
        nextInboundDate: r.nextInboundDate,
      })),
    hotNewProducts: newProductRowsAll
      .filter((r) => r.reactionStatus === 'hot')
      .slice(0, 10)
      .map((r) => ({
        sku: r.sku,
        productName: r.productName,
        sellThroughRate: r.sellThroughRate,
        cumulativeSoldQty: r.cumulativeSoldQty,
        topChannels: r.soldChannels.slice(0, 3).map((c) => `${c.channelName} ${c.quantity}개`),
      })),
    stalledNewProducts: newProductRowsAll
      .filter((r) => r.reactionStatus === 'stalled')
      .slice(0, 10)
      .map((r) => ({
        sku: r.sku,
        productName: r.productName,
        currentStockQty: r.currentStockQty,
        daysSinceLaunch: r.daysSinceLaunch,
        reactionHint: r.reactionHint,
      })),
    topDeadStockTargets: [...riskRows]
      .sort((a, b) => b.tiedUpCapitalKrw - a.tiedUpCapitalKrw)
      .slice(0, 15)
      .map((r) => ({
        sku: r.sku,
        productName: r.productName,
        grade: r.grade,
        warehouseLocation: r.warehouseLocation,
        currentStockQty: r.currentStockQty,
        tiedUpCapitalKrw: r.tiedUpCapitalKrw,
        prescriptionLabel: r.prescriptionLabel,
      })),
  }

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    queryDurationMs: Date.now() - startedAt,
    period: {
      requestedPeriod: options.period ?? 'latest_month',
      resolvedPeriodKey: resolvedPeriod.resolvedPeriodKey,
      label: resolvedPeriod.label,
      latestConfirmedMonth: confirmedMonthsDesc[0] ?? null,
      currentKstMonth,
      includedMonths: resolvedPeriod.targetMonths,
      periodStart,
      periodEnd,
      periodDays,
      isLiveAggregate,
      availableMonths: allAvailableMonthsDesc,
    },
    kpi: {
      confirmedSalesKrw,
      prevPeriodSalesKrw: entityFilter === 'all' ? prevPeriodSalesKrw : null,
      salesChangeRate,
      prevPeriodLabel: entityFilter === 'all' ? prevPeriodLabel : null,
      pureProductSalesKrw,
      paidShippingKrw,
      expectedSettlementKrw,
      grossProfitKrw,
      grossProfitRate,
      totalSoldQty,
      activeSoldSkuCount,
      entityFilter,
      entitySummary,
      inStockSkuCount,
      totalStockQty,
      totalAvailableStockQty,
      totalInventoryValueKrw: roundNum(totalInventoryValueKrw, 0),
      costResolvedSkuCount,
      costMissingSkuCount,
      deadStock90SkuCount: critical90Rows.length,
      deadStock90Qty: sumQty(critical90Rows),
      deadStock90ValueKrw: critical90ValueKrw,
      deadStock60SkuCount: critical90Rows.length + warning60Rows.length,
      deadStock60Qty: sumQty(critical90Rows) + sumQty(warning60Rows),
      deadStock60ValueKrw: critical90ValueKrw + warning60ValueKrw,
      overstock180SkuCount: overstock180Rows.length,
      overstock180Qty: sumQty(overstock180Rows),
      overstock180ValueKrw: overstock180ValueKrw,
      totalRiskStockValueKrw: deadStockSummary.totalRiskValueKrw,
      recentArrivalProtectedCount: protectedRecentArrivalCount,
    },
    bestProductsSummary,
    bestProducts: bestAllBuilt.slice(0, bestLimit),
    newProductsSummary,
    newProducts: newProductRowsAll.slice(0, newLimit),
    deadStockSummary,
    deadStock: filteredDeadRows.slice(0, deadStockLimit),
    reserveExcludedDeadStock: reserveExcludedRows,
    marketingHighlights,
  }
}

/**
 * Targeted single-SKU drill-down for the right-side Detail Drawer & `section=sku_detail` bot API.
 * Strictly ZERO PII.
 */
export async function getSkuIntelligenceDetail(params: {
  workspaceUserId: string
  sku: string
  period?: ProductIntelligencePeriodKey | null
  now?: Date
}): Promise<SkuIntelligenceDetail | null> {
  const sku = params.sku.trim()
  if (!sku) return null

  const now = params.now ?? new Date()
  const todayKst = getCurrentKstDateString(now)
  const currentKstMonth = todayKst.slice(0, 7)
  const wsId = params.workspaceUserId

  const allSnapshots = await listSalesReportSnapshots(wsId)
  const repByMonth = selectRepresentativeByMonth(allSnapshots)
  const confirmedMonthsDesc = Array.from(repByMonth.values())
    .filter((s) => s.snapshotType !== 'live_aggregate')
    .map((s) => s.reportMonth)
    .sort((a, b) => b.localeCompare(a))

  const resolvedPeriod = resolveSmartDefaultPeriod({
    requestedPeriod: params.period,
    currentKstMonth,
    confirmedMonthsDesc,
  })
  const selectedRepSnapshots = resolvedPeriod.targetMonths
    .map((m) => repByMonth.get(m))
    .filter((s): s is SalesReportSnapshotSummary => Boolean(s))
    .sort((a, b) => a.reportMonth.localeCompare(b.reportMonth))

  const isLive = resolvedPeriod.isLiveAggregate || selectedRepSnapshots.length === 0
  const periodStart = isLive
    ? `${resolvedPeriod.targetMonths[0] ?? currentKstMonth}-01`
    : selectedRepSnapshots[0].periodStart
  const periodEnd = isLive
    ? todayKst
    : selectedRepSnapshots[selectedRepSnapshots.length - 1].periodEnd
  const periodDays = Math.max(1, (daysBetween(periodStart, periodEnd) ?? 29) + 1)

  const allRepIds = Array.from(repByMonth.values()).map((s) => s.id)
  const selectedIds = selectedRepSnapshots.map((s) => s.id)

  const [masterRaw, channelRaw, monthlyRaw, trailingRaw] = await Promise.all([
    db.execute<InventoryMasterRow>(sql`
      WITH inv_agg AS (
        SELECT
          sku,
          MAX(NULLIF(BTRIM(product_name), '')) AS inv_product_name,
          MAX(NULLIF(BTRIM(option_name), '')) AS inv_option_name,
          COALESCE(SUM(GREATEST(total_stock, 0)), 0)::int AS total_stock,
          COALESCE(SUM(GREATEST(available_stock, 0)), 0)::int AS available_stock,
          STRING_AGG(DISTINCT NULLIF(BTRIM(warehouse_zone), ''), ', ')
            FILTER (WHERE total_stock > 0 OR available_stock > 0) AS warehouse_zones,
          MAX(NULLIF(NULLIF(BTRIM(sector_code), ''), '0')) AS sector_code
        FROM inventory
        WHERE user_id = ${wsId} AND sku = ${sku}
        GROUP BY sku
      ),
      prod AS (
        SELECT
          internal_sku AS sku,
          NULLIF(BTRIM(name), '') AS prod_name,
          status::text AS product_status,
          created_at AS product_created_at,
          NULLIF(cost_price::numeric, 0) AS master_cost_price,
          NULLIF(
            regexp_replace(
              COALESCE(
                NULLIF(metadata->'esa009m'->>'works 신규 원가', ''),
                NULLIF(metadata->'esa009m'->>'works 기존 원가', ''),
                ''
              ),
              '[^0-9.-]', '', 'g'
            ),
            ''
          )::numeric AS works_cost,
          NULLIF(NULLIF(BTRIM(metadata->'esa009m'->>'한국창고기준 위치'), ''), '0') AS esa_location,
          NULLIF(NULLIF(BTRIM(warehouse_location), ''), '0') AS prod_warehouse_location
        FROM products
        WHERE user_id = ${wsId} AND internal_sku = ${sku}
        ORDER BY (status::text <> 'deleted') DESC, updated_at DESC
        LIMIT 1
      ),
      imp AS (
        SELECT
          NULLIF(cbi.calculated_unit_cost_krw::numeric, 0) AS import_cost,
          cb.batch_code AS latest_batch_code,
          COALESCE(cb.arrival_date, cbi.created_at::date) AS latest_import_date,
          NULLIF(NULLIF(BTRIM(cbi.location), ''), '0') AS import_location,
          NULLIF(BTRIM(cbi.product_name), '') AS import_product_name,
          NULLIF(BTRIM(cbi.option_name), '') AS import_option_name
        FROM cost_import_batch_items cbi
        JOIN cost_import_batches cb ON cb.id = cbi.batch_id
        WHERE cbi.user_id = ${wsId} AND cbi.sku = ${sku}
        ORDER BY cb.arrival_date DESC NULLS LAST, cbi.created_at DESC
        LIMIT 1
      ),
      sr_cost AS (
        SELECT NULLIF(srs.unit_cost_krw::numeric, 0) AS sr_cost
        FROM sales_report_sku_rows srs
        JOIN sales_report_snapshots s ON s.id = srs.snapshot_id
        WHERE srs.user_id = ${wsId} AND srs.sku = ${sku} AND srs.unit_cost_krw > 0
        ORDER BY s.report_month DESC, s.is_default DESC, s.as_of_date DESC
        LIMIT 1
      ),
      ui AS (
        SELECT
          MIN(s.expected_date) AS next_inbound_date,
          COALESCE(SUM(GREATEST(isi.expected_qty, 0)), 0)::int AS next_inbound_qty,
          MAX(s.title) AS next_inbound_title
        FROM inbound_schedule_items isi
        JOIN inbound_schedules s ON s.id = isi.schedule_id
        WHERE s.user_id = ${wsId} AND s.status = 'scheduled' AND isi.sku = ${sku}
      )
      SELECT
        ${sku}::text AS sku,
        COALESCE((SELECT inv_product_name FROM inv_agg), (SELECT prod_name FROM prod), (SELECT import_product_name FROM imp), ${sku}::text) AS "productName",
        COALESCE((SELECT inv_option_name FROM inv_agg), (SELECT import_option_name FROM imp)) AS "optionName",
        (SELECT product_status FROM prod) AS "productStatus",
        to_char((SELECT product_created_at FROM prod) AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS "productCreatedAt",
        COALESCE((SELECT total_stock FROM inv_agg), 0)::int AS "totalStock",
        COALESCE((SELECT available_stock FROM inv_agg), 0)::int AS "availableStock",
        (SELECT warehouse_zones FROM inv_agg) AS "warehouseZones",
        COALESCE((SELECT sector_code FROM inv_agg), (SELECT esa_location FROM prod), (SELECT import_location FROM imp), (SELECT prod_warehouse_location FROM prod), (SELECT warehouse_zones FROM inv_agg), '미지정') AS "warehouseLocation",
        (SELECT master_cost_price FROM prod)::numeric(14,2) AS "masterCostPrice",
        (SELECT works_cost FROM prod)::numeric(14,2) AS "worksCost",
        (SELECT import_cost FROM imp)::numeric(14,2) AS "importCost",
        (SELECT latest_batch_code FROM imp) AS "latestImportBatchCode",
        to_char((SELECT latest_import_date FROM imp), 'YYYY-MM-DD') AS "latestImportDate",
        NULL::text AS "firstImportDate",
        0::int AS "totalImportedQty",
        false AS "hasNewImportFlag",
        (SELECT sr_cost FROM sr_cost)::numeric(14,2) AS "srCost",
        to_char((SELECT next_inbound_date FROM ui), 'YYYY-MM-DD') AS "nextInboundDate",
        (SELECT next_inbound_qty FROM ui) AS "nextInboundQty",
        (SELECT next_inbound_title FROM ui) AS "nextInboundTitle"
    `),

    db.execute<PeriodChannelLineRow>(sql`
      WITH ob_max AS (
        SELECT MAX(shipment_date) AS max_date
        FROM outbound_reflection_lines
        WHERE user_id = ${wsId} AND reflection_status = 'applied' AND shipment_date <= ${todayKst}::date + 1
      )
      SELECT sku, channel_name AS "channelName", quantity, sales_krw AS "salesKrw", order_count AS "orderCount"
      FROM (
        SELECT
          sku,
          marketplace_name AS channel_name,
          SUM(GREATEST(quantity, 0))::int AS quantity,
          SUM(GREATEST(COALESCE(sales_amount::numeric, 0), 0))::numeric(16,2) AS sales_krw,
          COUNT(*)::int AS order_count
        FROM outbound_reflection_lines
        WHERE user_id = ${wsId}
          AND sku = ${sku}
          AND reflection_status = 'applied'
          AND COALESCE(claim_type, '') <> 'return'
          AND shipment_date >= ${periodStart}::date
          AND shipment_date <= ${periodEnd}::date
        GROUP BY sku, marketplace_name

        UNION ALL

        SELECT
          COALESCE(NULLIF(BTRIM(oi.locked_sku), ''), NULLIF(BTRIM(oi.sku), '')) AS sku,
          o.marketplace_id AS channel_name,
          SUM(GREATEST(COALESCE(oi.locked_quantity, oi.quantity * COALESCE(oi.sku_multiplier, 1)), 0))::int AS quantity,
          SUM(GREATEST(COALESCE(oi.unit_price::numeric, 0) * GREATEST(COALESCE(oi.locked_quantity, oi.quantity), 1), 0))::numeric(16,2) AS sales_krw,
          COUNT(DISTINCT o.id)::int AS order_count
        FROM orders o
        JOIN order_items oi ON oi.order_id = o.id
        CROSS JOIN ob_max
        WHERE o.user_id = ${wsId}
          AND o.is_copy = false
          AND o.status::text NOT IN ('cancelled', 'cancel_requested', 'returned', 'return_requested')
          AND COALESCE(NULLIF(BTRIM(oi.locked_sku), ''), NULLIF(BTRIM(oi.sku), '')) = ${sku}
          AND (o.ordered_at AT TIME ZONE 'Asia/Seoul')::date >= ${periodStart}::date
          AND (o.ordered_at AT TIME ZONE 'Asia/Seoul')::date <= ${periodEnd}::date
          AND (o.ordered_at AT TIME ZONE 'Asia/Seoul')::date <= ${todayKst}::date + 1
          AND (ob_max.max_date IS NULL OR (o.ordered_at AT TIME ZONE 'Asia/Seoul')::date > ob_max.max_date OR ${isLive})
        GROUP BY 1, 2
      ) t
    `),

    allRepIds.length > 0
      ? db.execute<{
          reportMonth: string
          snapshotId: string
          productName: string
          optionName: string | null
          quantity: number
          salesKrw: string | number
          netProfitKrw: string | number
          profitRate: string | number
        }>(sql`
          SELECT
            s.report_month AS "reportMonth",
            s.id::text AS "snapshotId",
            r.product_name AS "productName",
            r.option_name AS "optionName",
            r.quantity,
            r.sales_krw AS "salesKrw",
            r.net_profit_krw AS "netProfitKrw",
            r.profit_rate AS "profitRate"
          FROM sales_report_sku_rows r
          JOIN sales_report_snapshots s ON s.id = r.snapshot_id
          WHERE r.sku = ${sku}
            AND r.snapshot_id IN (${sql.join(allRepIds.map((id) => sql`${id}::uuid`), sql`, `)})
          ORDER BY s.report_month ASC
        `)
      : Promise.resolve([]),

    db.execute<TrailingSkuSalesRow>(sql`
      SELECT
        sku,
        COALESCE(SUM(GREATEST(quantity, 0)) FILTER (WHERE shipment_date >= (${todayKst}::date - interval '30 days')), 0)::int AS "ob30d",
        COALESCE(SUM(GREATEST(quantity, 0)) FILTER (WHERE shipment_date >= (${todayKst}::date - interval '60 days')), 0)::int AS "ob60d",
        COALESCE(SUM(GREATEST(quantity, 0)) FILTER (WHERE shipment_date >= (${todayKst}::date - interval '90 days')), 0)::int AS "ob90d",
        COALESCE(SUM(GREATEST(quantity, 0)), 0)::int AS "ob365d",
        COALESCE(SUM(GREATEST(COALESCE(sales_amount::numeric, 0), 0)), 0)::numeric(16,2) AS "obSales365d",
        to_char(MAX(shipment_date), 'YYYY-MM-DD') AS "lastLineDate",
        (SELECT marketplace_name FROM outbound_reflection_lines o2
          WHERE o2.user_id = ${wsId} AND o2.sku = ${sku} AND o2.reflection_status = 'applied'
            AND COALESCE(o2.claim_type, '') <> 'return' AND o2.shipment_date <= ${todayKst}::date + 1
          ORDER BY o2.shipment_date DESC, o2.quantity DESC LIMIT 1) AS "lastLineChannel"
      FROM outbound_reflection_lines
      WHERE user_id = ${wsId}
        AND sku = ${sku}
        AND reflection_status = 'applied'
        AND COALESCE(claim_type, '') <> 'return'
        AND shipment_date >= (${todayKst}::date - interval '365 days')
        AND shipment_date <= ${todayKst}::date + 1
      GROUP BY sku
    `),
  ])

  const master = extractRows<InventoryMasterRow>(masterRaw)[0]
  const monthlyRows = extractRows<{
    reportMonth: string
    snapshotId: string
    productName: string
    optionName: string | null
    quantity: number
    salesKrw: string | number
    netProfitKrw: string | number
    profitRate: string | number
  }>(monthlyRaw)
  const trailing = extractRows<TrailingSkuSalesRow>(trailingRaw)[0]
  const channels = buildChannelBreakdown(
    extractRows<PeriodChannelLineRow>(channelRaw).map((r) => ({
      channelName: r.channelName,
      quantity: toNum(r.quantity),
      salesKrw: toNum(r.salesKrw),
      orderCount: toNum(r.orderCount),
    })),
  )

  const selectedIdSet = new Set(selectedIds)
  const periodMonthlyRows = monthlyRows.filter((m) => selectedIdSet.has(m.snapshotId))
  const periodQuantity =
    periodMonthlyRows.length > 0
      ? periodMonthlyRows.reduce((s, r) => s + toNum(r.quantity), 0)
      : channels.reduce((s, c) => s + c.quantity, 0)
  const periodSalesKrw =
    periodMonthlyRows.length > 0
      ? roundNum(periodMonthlyRows.reduce((s, r) => s + toNum(r.salesKrw), 0), 0)
      : roundNum(channels.reduce((s, c) => s + c.salesKrw, 0), 0)
  const periodProfitKrw = roundNum(
    periodMonthlyRows.reduce((s, r) => s + toNum(r.netProfitKrw), 0),
    0,
  )

  const costInfo = resolveUnitCostWithFallback({
    masterCostPrice: toOptNum(master?.masterCostPrice),
    worksCost: toOptNum(master?.worksCost),
    importBatchUnitCost: toOptNum(master?.importCost),
    salesReportUnitCost: toOptNum(master?.srCost),
  })

  const currentStockQty = Math.max(toNum(master?.totalStock), toNum(master?.availableStock))
  const availableStockQty = toNum(master?.availableStock)
  const sold30dQty = toNum(trailing?.ob30d)
  const sold60dQty = toNum(trailing?.ob60d)
  const sold90dQty = toNum(trailing?.ob90d)

  const stockout = evaluateStockoutAlert({
    availableStockQty,
    trailing30dQty: sold30dQty,
    periodQty: periodQuantity,
    periodDays,
  })
  const expansion = evaluateChannelExpansion({
    salesKrw: periodSalesKrw,
    quantity: periodQuantity,
    contributionGrade: 'B',
    channels,
  })

  const monthlyTrend: SkuMonthlyTrendPoint[] = monthlyRows.slice(-12).map((r) => ({
    reportMonth: r.reportMonth,
    quantity: toNum(r.quantity),
    salesKrw: roundNum(toNum(r.salesKrw), 0),
    netProfitKrw: roundNum(toNum(r.netProfitKrw), 0),
    profitRate: roundNum(toNum(r.profitRate), 4),
  }))

  const zones = master?.warehouseZones
    ? master.warehouseZones.split(',').map((z) => z.trim()).filter(Boolean)
    : []

  return {
    sku,
    productName: master?.productName || monthlyRows[monthlyRows.length - 1]?.productName || sku,
    optionName: master?.optionName || monthlyRows[monthlyRows.length - 1]?.optionName || null,
    unitCostKrw: costInfo.unitCostKrw,
    costSource: costInfo.costSource,
    latestImportUnitCostKrw: toOptNum(master?.importCost),
    latestImportBatchCode: master?.latestImportBatchCode ?? null,
    warehouseZones: zones,
    warehouseLocation: master?.warehouseLocation ?? '미지정',
    currentStockQty,
    availableStockQty,
    inventoryValueKrw: roundNum(currentStockQty * (costInfo.unitCostKrw ?? 0), 0),
    dailyVelocity: stockout.dailyVelocity,
    daysOfStockRemaining: stockout.daysOfStockRemaining,
    nextInboundDate: toDateStr(master?.nextInboundDate),
    nextInboundQty: toOptNum(master?.nextInboundQty),
    nextInboundTitle: master?.nextInboundTitle ?? null,
    periodQuantity,
    periodSalesKrw,
    periodProfitKrw,
    periodProfitRate: roundNum(safeDiv(periodProfitKrw, periodSalesKrw), 4),
    sold30dQty,
    sold60dQty,
    sold90dQty,
    lastSoldDate: toDateStr(trailing?.lastLineDate) ?? monthlyRows[monthlyRows.length - 1]?.reportMonth ?? null,
    lastSoldChannel: trailing?.lastLineChannel ? normalizeChannelLabel(trailing.lastLineChannel) : null,
    channels,
    monthlyTrend,
    recommendExpansion: expansion.recommendExpansion,
    suggestedChannels: expansion.suggestedChannels,
    stockoutAlert: stockout.stockoutAlert,
  }
}

// Re-export unused schema reference cleanly if needed in tests
export { salesReportSkuRows }
