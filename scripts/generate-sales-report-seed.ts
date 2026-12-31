/**
 * Generates `/tmp/sales_reports_2025_2026_seed.json` (ZERO PII!) from:
 * 1. NAS `/Volumes/home/9. SCM/3.매출정리/2026년/1월~12월` `(보고)` workbooks (read-only)
 * 2. `(참고)월별 매출` 2025.01~2026.11 historical series
 * 3. Production SaaS DB (read-only) for 12/26~12/31 orders, products, and 12월 7항차 cost_import_batch_items
 * 4. NAS `/Volumes/home/9. SCM/6. 주문수집/1228~1231` dispatch workbooks (read-only, deduped against 12/25 & SaaS)
 *
 * Strictly zero-PII: NEVER reads, logs, or writes buyer/recipient names, phone numbers, addresses, or tracking numbers.
 */

import fs from 'node:fs'
import path from 'node:path'
import * as XLSX from 'xlsx'
import postgres from 'postgres'
import {
  DEFAULT_AVG_BOX_COST_KRW,
  DEFAULT_CJ_SHIPPING_COST_KRW,
  SAAS_MARKETPLACE_CHANNEL_MAP,
  calculateChannelRowMetrics,
  calculateSkuNetProfit,
  calculateTopKpiProjections,
  classifyContributionGrade,
  computeGroupSubtotalsAndTotal,
  normalizeOrderIdForDedupe,
  roundNum,
  safeDiv,
} from '../src/lib/analytics/sales-report-formulas'
import { parseSalesReportWorkbook } from '../src/lib/analytics/sales-report-parser'
import type {
  SalesReportChannelRowInput,
  SalesReportMonthlyHistoryInput,
  SalesReportSkuRowInput,
  SalesReportSnapshotInput,
} from '../src/lib/analytics/sales-report-types'

function findEntry(base: string, targetNfc: string): string | null {
  if (!fs.existsSync(base)) return null
  const found = fs.readdirSync(base).find((x) => x.normalize('NFC') === targetNfc)
  return found ? path.join(base, found) : null
}

function nfc(v: unknown): string {
  return String(v ?? '').normalize('NFC').trim()
}

function inferMarketplaceFromNasOrder(mallOrdId: string, mallItemCode: string): string {
  const oid = mallOrdId.trim()
  const code = mallItemCode.trim()
  if (/^ORD-\d{8}-/i.test(oid)) return 'funtastic-b2b'
  if (/^OR\d{6,}$/i.test(oid)) return 'domeggook'
  if (/^(GO|MO)_/i.test(oid) || /^CH\d+/i.test(code)) return 'onchannel'
  if (/^2026\d{12,}[A-Z]$/i.test(oid) || /^W[0-9A-Z]{5,}$/i.test(code)) return 'ownerclan'
  if (/^2026\d{10}-\d{3}-\d{3}-\d{3}$/.test(oid)) return 'cjonestyle'
  if (/^2026\d{4}[0-9A-F]{6}$/i.test(oid)) return 'ssgmall'
  if (/^2026\d{4}-\d{8}$/.test(oid)) return 'banana-b2b'
  if (/^2612\d{7}$/.test(oid)) return '10x10'
  if (/^1798\d{9}$/.test(oid)) return 'ably'
  if (/^357\d{7}$/.test(oid)) return 'kakao-gift'
  if (/^35[23]\d{6}$/.test(oid)) return 'ohouse'
  if (/^3489\d{6}$/.test(oid)) return 'gs-shop'
  if (/^34\d{7}$/.test(oid)) return 'toss-shopping'
  if (/^495\d{7}$/.test(oid)) return 'gmarket'
  if (/^202612\d{10}$/.test(oid)) return 'naver'
  if (/^202612\d{8}$/.test(oid)) return 'hyundai-hmall'
  if (/^\d{13,14}$/.test(oid)) return 'coupang'
  if (/^202612\d{11,}$/.test(oid)) return 'domesin'
  return 'ownerclan'
}

interface Dec1225ReferenceMaps {
  mallOrderIds: Set<string>
  sabangOrderIds: Set<string>
  priceByMallSku: Map<string, number>
  priceBySku: Map<string, number>
  costBySku: Map<string, number>
  nameBySku: Map<string, { name: string; option: string | null }>
  avgPaidShipPerParcelByMall: Map<string, number>
  avgBoxCostPerParcelByMall: Map<string, number>
  avgActualShipPerParcelByMall: Map<string, number>
}

function extract1225References(
  dec1225Buf: Buffer,
  baseSnapshot: SalesReportSnapshotInput,
): Dec1225ReferenceMaps {
  const wb = XLSX.read(dec1225Buf, { type: 'buffer', cellFormula: false, cellDates: false })
  const wsOut = wb.Sheets[wb.SheetNames.find((n) => n.normalize('NFC') === '★출고완료DB')!]
  const rOut = XLSX.utils.decode_range(wsOut['!ref']!)

  const mallOrderIds = new Set<string>()
  const sabangOrderIds = new Set<string>()
  const mallSkuSum = new Map<string, { sales: number; qty: number }>()
  const skuSum = new Map<string, { sales: number; qty: number }>()
  const costBySku = new Map<string, number>()
  const nameBySku = new Map<string, { name: string; option: string | null }>()

  for (let r = 1; r <= rOut.e.r; r++) {
    const status = nfc(wsOut[XLSX.utils.encode_cell({ r, c: 0 })]?.v)
    if (!status) continue
    const mall = nfc(wsOut[XLSX.utils.encode_cell({ r, c: 1 })]?.v)
    const mid = nfc(wsOut[XLSX.utils.encode_cell({ r, c: 4 })]?.v)
    const sid = nfc(wsOut[XLSX.utils.encode_cell({ r, c: 21 })]?.v)
    const sku = nfc(wsOut[XLSX.utils.encode_cell({ r, c: 22 })]?.v)
    const pname = nfc(wsOut[XLSX.utils.encode_cell({ r, c: 23 })]?.v)
    const opt = nfc(wsOut[XLSX.utils.encode_cell({ r, c: 24 })]?.v)
    const qty = Number(wsOut[XLSX.utils.encode_cell({ r, c: 25 })]?.v ?? 0) || 0
    const sales = Number(wsOut[XLSX.utils.encode_cell({ r, c: 27 })]?.v ?? 0) || 0
    const ucost = Number(wsOut[XLSX.utils.encode_cell({ r, c: 31 })]?.v ?? 0) || 0

    if (mid) {
      mallOrderIds.add(mid)
      const norm = normalizeOrderIdForDedupe(mid)
      if (norm) mallOrderIds.add(norm)
    }
    if (sid) sabangOrderIds.add(sid)

    if (sku && qty > 0 && sales > 0) {
      const mk = `${mall}|${sku}`
      const mAcc = mallSkuSum.get(mk) ?? { sales: 0, qty: 0 }
      mAcc.sales += sales
      mAcc.qty += qty
      mallSkuSum.set(mk, mAcc)

      const sAcc = skuSum.get(sku) ?? { sales: 0, qty: 0 }
      sAcc.sales += sales
      sAcc.qty += qty
      skuSum.set(sku, sAcc)
    }
    if (sku && ucost > 0 && !costBySku.has(sku)) costBySku.set(sku, ucost)
    if (sku && pname && !nameBySku.has(sku)) nameBySku.set(sku, { name: pname, option: opt || null })
  }

  // Also load `★원가`
  const wsCost = wb.Sheets[wb.SheetNames.find((n) => n.normalize('NFC') === '★원가')!]
  if (wsCost && wsCost['!ref']) {
    const rCost = XLSX.utils.decode_range(wsCost['!ref'])
    for (let r = 2; r <= rCost.e.r; r++) {
      const sku = nfc(wsCost[XLSX.utils.encode_cell({ r, c: 0 })]?.v)
      const name = nfc(wsCost[XLSX.utils.encode_cell({ r, c: 1 })]?.v)
      const spec = nfc(wsCost[XLSX.utils.encode_cell({ r, c: 2 })]?.v)
      const ucost = Number(wsCost[XLSX.utils.encode_cell({ r, c: 13 })]?.v ?? 0) || 0
      if (sku && ucost > 0 && !costBySku.has(sku)) costBySku.set(sku, ucost)
      if (sku && name && !nameBySku.has(sku)) nameBySku.set(sku, { name, option: spec || null })
    }
  }

  const priceByMallSku = new Map<string, number>()
  for (const [k, v] of mallSkuSum) {
    if (v.qty > 0) priceByMallSku.set(k, v.sales / v.qty)
  }
  const priceBySku = new Map<string, number>()
  for (const [k, v] of skuSum) {
    if (v.qty > 0) priceBySku.set(k, v.sales / v.qty)
  }

  // Channel per-parcel shipping & box averages from 12/25 base snapshot
  const avgPaidShipPerParcelByMall = new Map<string, number>()
  const avgBoxCostPerParcelByMall = new Map<string, number>()
  const avgActualShipPerParcelByMall = new Map<string, number>()

  for (const ch of baseSnapshot.channels) {
    if (ch.parcelCount > 0) {
      const key = ch.mallName || ch.siteName
      avgPaidShipPerParcelByMall.set(key, ch.paidShippingKrw / ch.parcelCount)
      avgBoxCostPerParcelByMall.set(key, ch.boxCostKrw / ch.parcelCount)
      avgActualShipPerParcelByMall.set(key, ch.actualShippingCostKrw / ch.parcelCount)
    }
  }

  return {
    mallOrderIds,
    sabangOrderIds,
    priceByMallSku,
    priceBySku,
    costBySku,
    nameBySku,
    avgPaidShipPerParcelByMall,
    avgBoxCostPerParcelByMall,
    avgActualShipPerParcelByMall,
  }
}

async function main() {
  const outputPath = process.argv[2] || '/tmp/sales_reports_2025_2026_seed.json'

  const scm = findEntry('/Volumes/home', '9. SCM')
  if (!scm) throw new Error('NAS /Volumes/home/9. SCM 마운트를 찾을 수 없습니다.')
  const salesRoot = findEntry(scm, '3.매출정리')!
  const y2026 = findEntry(salesRoot, '2026년')!
  const ordRoot = findEntry(scm, '6. 주문수집')!

  // 1. Parse all 2026-01 ~ 2026-11 month-end (보고) workbooks
  const snapshots: SalesReportSnapshotInput[] = []
  const monthProfitMap = new Map<
    string,
    { grossProfitKrw: number; grossProfitRate: number; expectedSettlementKrw: number; totalSalesKrw: number }
  >()

  for (let m = 1; m <= 11; m++) {
    const mDir = findEntry(y2026, `${m}월`)
    if (!mDir) continue
    const dirs = fs
      .readdirSync(mDir)
      .filter((x) => !x.startsWith('.') && fs.statSync(path.join(mDir, x)).isDirectory())
      .sort()
    const lastDir = path.join(mDir, dirs[dirs.length - 1])
    const reportFiles = fs
      .readdirSync(lastDir)
      .filter((x) => !x.startsWith('~$') && x.normalize('NFC').includes('(보고)') && x.endsWith('.xlsx'))
      .sort()

    // Prefer 원가변경 후 (Sep) / 환율변경 후 원가 (Oct) when available, matching official report baselines
    const preferred =
      reportFiles.find((f) => {
        const n = f.normalize('NFC')
        return n.includes('원가변경 후') || n.includes('환율변경 후')
      }) ?? reportFiles[0]
    if (!preferred) continue

    const buf = fs.readFileSync(path.join(lastDir, preferred))
    const parsed = parseSalesReportWorkbook(buf, {
      sourceFilename: preferred.normalize('NFC'),
      isDefault: true,
    })
    snapshots.push(parsed.snapshot)
    monthProfitMap.set(parsed.snapshot.reportMonth, {
      grossProfitKrw: parsed.snapshot.grossProfitKrw,
      grossProfitRate: parsed.snapshot.grossProfitRate,
      expectedSettlementKrw: parsed.snapshot.expectedSettlementKrw,
      totalSalesKrw: parsed.snapshot.confirmedSalesKrw,
    })
    console.log(
      `[Parsed 2026-${String(m).padStart(2, '0')}] ${preferred.normalize('NFC')} -> 매출 ${Math.round(parsed.snapshot.confirmedSalesKrw).toLocaleString()}원, 이익 ${Math.round(parsed.snapshot.grossProfitKrw).toLocaleString()}원 (${(parsed.snapshot.grossProfitRate * 100).toFixed(2)}%)`,
    )
  }

  // 2. Parse 2026-12 12/25 confirmed workbook
  const dec1225Dir = findEntry(findEntry(y2026, '12월')!, '1225')!
  const dec1225File = fs
    .readdirSync(dec1225Dir)
    .find((x) => !x.startsWith('~$') && x.normalize('NFC').includes('(보고)') && x.endsWith('.xlsx'))!
  const dec1225Buf = fs.readFileSync(path.join(dec1225Dir, dec1225File))
  const parsedDec1225 = parseSalesReportWorkbook(dec1225Buf, {
    sourceFilename: dec1225File.normalize('NFC'),
    snapshotKey: '2026-12-25_excel',
    isDefault: false,
    titleOverride: '2026년 12월 확정 보고본 (12/01~12/25 엑셀)',
    minHistoryMonth: '2025-01',
  })

  const dec1225Base = parsedDec1225.snapshot
  const refMaps = extract1225References(dec1225Buf, dec1225Base)
  console.log(
    `\n[Parsed 2026-12 (12/25 확정)] 매출 ${Math.round(dec1225Base.confirmedSalesKrw).toLocaleString()}원, 정산 ${Math.round(dec1225Base.expectedSettlementKrw).toLocaleString()}원, 이익 ${Math.round(dec1225Base.grossProfitKrw).toLocaleString()}원 (${(dec1225Base.grossProfitRate * 100).toFixed(2)}%)`,
  )

  // 3. Query production SaaS DB (read-only) for Dec 25~31 orders, products, and Dec 7-batch landed costs
  const dbUrl = process.env.DATABASE_URL?.trim()
  if (!dbUrl) {
    throw new Error('DATABASE_URL 환경 변수가 필요합니다 (읽기 전용 조회용).')
  }
  const sql = postgres(dbUrl, { ssl: dbUrl.includes('localhost') ? undefined : 'require', max: 2 })

  const [ws] = await sql`
    SELECT COALESCE(
      (SELECT id FROM user_profiles WHERE deactivated_at IS NULL AND (email ILIKE 'admin123%' OR display_name ILIKE 'admin123%') ORDER BY created_at ASC LIMIT 1),
      (SELECT user_id FROM marketplace_connections ORDER BY created_at ASC LIMIT 1),
      (SELECT user_id FROM orders ORDER BY created_at ASC LIMIT 1)
    ) AS id
  `
  const uid = ws.id as string

  const dbProducts = await sql`
    SELECT internal_sku, name, cost_price::numeric AS cost_price, base_price::numeric AS base_price
    FROM products
    WHERE user_id = ${uid}
  `
  const productCostMap = new Map<string, { name: string; cost: number | null; basePrice: number | null }>()
  for (const p of dbProducts) {
    productCostMap.set(String(p.internal_sku).trim(), {
      name: String(p.name ?? ''),
      cost: p.cost_price != null ? Number(p.cost_price) : null,
      basePrice: p.base_price != null ? Number(p.base_price) : null,
    })
  }

  // Latest Dec 7-batch landed costs from cost_import_batch_items (0081)
  const batchCostRows = await sql`
    SELECT
      i.sku,
      i.calculated_unit_cost_krw::numeric AS unit_cost,
      b.batch_code
    FROM cost_import_batch_items i
    JOIN cost_import_batches b ON b.id = i.batch_id
    WHERE i.user_id = ${uid}
    ORDER BY b.arrival_date DESC NULLS LAST, i.created_at DESC
  `
  const latestImportCostMap = new Map<string, { unitCostKrw: number; batchCode: string }>()
  for (const r of batchCostRows) {
    const sku = String(r.sku).trim()
    if (!latestImportCostMap.has(sku) && Number(r.unit_cost) > 0) {
      latestImportCostMap.set(sku, {
        unitCostKrw: roundNum(Number(r.unit_cost), 2),
        batchCode: String(r.batch_code),
      })
    }
  }
  console.log(`[DB Read] products=${productCostMap.size}, latestImportCostSKUs=${latestImportCostMap.size}`)

  // Enrich 12/25 SKUs with latest Dec 7-batch landed cost
  for (const skuRow of dec1225Base.skus) {
    const imp = latestImportCostMap.get(skuRow.sku)
    if (imp) {
      skuRow.latestImportUnitCostKrw = imp.unitCostKrw
      skuRow.latestImportBatchCode = imp.batchCode
    }
  }

  // Cancelled waybill recalls (to make sure recalled cancelled orders are excluded too!)
  const recalledRows = await sql`
    SELECT marketplace_order_id
    FROM cancelled_waybill_recalls
    WHERE user_id = ${uid}
      AND marketplace_order_id IS NOT NULL
  `.catch(() => [] as Array<{ marketplace_order_id: string }>)
  const recalledOrderIds = new Set<string>()
  for (const r of recalledRows) {
    const id = String(r.marketplace_order_id).trim()
    if (id) {
      recalledOrderIds.add(id)
      const norm = normalizeOrderIdForDedupe(id)
      if (norm) recalledOrderIds.add(norm)
    }
  }

  // Load ALL Dec 2026 SaaS orders (non-copy, ZERO PII columns!)
  const saasOrders = await sql`
    SELECT
      o.id,
      o.marketplace_id,
      o.marketplace_order_id,
      o.status,
      to_char(o.ordered_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS ord_day,
      o.total_amount::numeric AS total_amount,
      coalesce(o.shipping_fee, 0)::numeric AS shipping_fee,
      (SELECT min(to_char(coalesce(s.shipped_at, s.created_at) AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD')) FROM shipments s WHERE s.order_id = o.id) AS ship_day,
      (SELECT count(*)::int FROM shipments s WHERE s.order_id = o.id) AS ship_cnt
    FROM orders o
    WHERE o.user_id = ${uid}
      AND o.is_copy = false
      AND o.ordered_at >= '2026-12-01 00:00:00+09'
      AND o.ordered_at < '2027-01-01 00:00:00+09'
  `
  const saasOrderIds = saasOrders.map((o) => String(o.id))
  const saasItems =
    saasOrderIds.length > 0
      ? await sql`
          SELECT
            order_id,
            coalesce(locked_sku, sku) AS sku,
            coalesce(locked_product_name, product_name) AS product_name,
            coalesce(locked_option_name, option_text) AS option_name,
            coalesce(locked_quantity, quantity)::int AS quantity,
            unit_price::numeric AS unit_price
          FROM order_items
          WHERE order_id = ANY(${saasOrderIds}::uuid[])
        `
      : []

  await sql.end()

  const itemsByOrderId = new Map<
    string,
    Array<{ sku: string; productName: string; optionName: string | null; quantity: number; unitPrice: number }>
  >()
  for (const it of saasItems) {
    const oid = String(it.order_id)
    const list = itemsByOrderId.get(oid) ?? []
    list.push({
      sku: String(it.sku ?? '').trim(),
      productName: String(it.product_name ?? '').trim(),
      optionName: it.option_name ? String(it.option_name).trim() : null,
      quantity: Math.max(1, Number(it.quantity) || 1),
      unitPrice: Number(it.unit_price ?? 0) || 0,
    })
    itemsByOrderId.set(oid, list)
  }

  // Track ALL normalized SaaS order IDs (including cancelled!) so NAS never re-adds a cancelled or already-counted order
  const allSaasNormalizedIds = new Set<string>()
  for (const o of saasOrders) {
    const raw = String(o.marketplace_order_id).trim()
    if (raw) {
      allSaasNormalizedIds.add(raw)
      const norm = normalizeOrderIdForDedupe(raw)
      if (norm) allSaasNormalizedIds.add(norm)
    }
  }

  interface IncrementalOrder {
    source: 'saas' | 'nas'
    marketplaceId: string
    orderId: string
    salesKrw: number
    paidShippingKrw: number
    parcelCount: number
    actualShippingCostKrw: number
    boxCostKrw: number
    priceRecovered: boolean
    items: Array<{
      sku: string
      productName: string
      optionName: string | null
      quantity: number
      lineSalesKrw: number
      unitCostKrw: number
    }>
  }

  const incrementalOrders: IncrementalOrder[] = []
  const seenAddedKeys = new Set<string>()
  let dedupedAgainst1225 = 0
  let dedupedIntraOrSaasNas = 0
  let cancelledExcluded = 0
  let saasOrdersAdded = 0
  let saasPriceRecoveredCount = 0
  let nasOnlyOrdersAdded = 0

  function lookupUnitPrice(mallName: string, sku: string): number {
    const byMall = refMaps.priceByMallSku.get(`${mallName}|${sku}`)
    if (byMall && byMall > 0) return byMall
    const bySku = refMaps.priceBySku.get(sku)
    if (bySku && bySku > 0) return bySku
    const bp = productCostMap.get(sku)?.basePrice
    if (bp && bp > 0) return bp
    const cost = refMaps.costBySku.get(sku) ?? productCostMap.get(sku)?.cost ?? 0
    return cost > 0 ? Math.round(cost * 1.9) : 0
  }

  function lookupUnitCost(sku: string): number {
    const excelCost = refMaps.costBySku.get(sku)
    if (excelCost && excelCost > 0) return excelCost
    const dbCost = productCostMap.get(sku)?.cost
    if (dbCost && dbCost > 0) return dbCost
    const latest = latestImportCostMap.get(sku)?.unitCostKrw
    if (latest && latest > 0) return latest
    return 0
  }

  // 4A. Process SaaS Dec 25~31 (or shipped >= 12/25) non-duplicate, non-cancelled orders
  for (const o of saasOrders) {
    const rawId = String(o.marketplace_order_id).trim()
    const normId = normalizeOrderIdForDedupe(rawId)
    const ordDay = String(o.ord_day)
    const shipDay = o.ship_day ? String(o.ship_day) : null

    const in1225 = refMaps.mallOrderIds.has(rawId) || (normId ? refMaps.mallOrderIds.has(normId) : false)
    if (in1225) {
      dedupedAgainst1225++
      continue
    }

    const isAfter25 = ordDay >= '2026-12-25' || (shipDay !== null && shipDay >= '2026-12-25')
    if (!isAfter25) continue

    const isCancelled =
      ['cancelled', 'cancel_requested', 'returned', 'return_requested'].includes(String(o.status)) ||
      recalledOrderIds.has(rawId) ||
      (normId ? recalledOrderIds.has(normId) : false)

    if (isCancelled) {
      cancelledExcluded++
      continue
    }

    const mktId = String(o.marketplace_id)
    const dedupeKey = `${mktId}:${normId || rawId}`
    if (seenAddedKeys.has(dedupeKey)) {
      dedupedIntraOrSaasNas++
      continue
    }
    seenAddedKeys.add(dedupeKey)

    const mapping = SAAS_MARKETPLACE_CHANNEL_MAP[mktId] ?? {
      channelGroup: 'B2C' as const,
      salesTypeLabel: '입점몰',
      siteName: mktId,
      mallName: mktId,
      feeRate: 0.1,
    }

    const rawItems = itemsByOrderId.get(String(o.id)) ?? []
    const itemsSum = rawItems.reduce((s, it) => s + Math.max(0, it.unitPrice) * it.quantity, 0)
    let orderSales = Number(o.total_amount) > 0 ? Number(o.total_amount) : itemsSum
    let priceRecovered = false

    const resolvedItems: IncrementalOrder['items'] = []
    if (orderSales <= 0 && rawItems.length > 0) {
      let recoveredTotal = 0
      for (const it of rawItems) {
        const up = lookupUnitPrice(mapping.mallName, it.sku)
        const lineSales = roundNum(up * it.quantity, 2)
        recoveredTotal += lineSales
        resolvedItems.push({
          sku: it.sku || `UNMAPPED:${it.productName.slice(0, 30)}`,
          productName: it.productName || refMaps.nameBySku.get(it.sku)?.name || it.sku,
          optionName: it.optionName ?? refMaps.nameBySku.get(it.sku)?.option ?? null,
          quantity: it.quantity,
          lineSalesKrw: lineSales,
          unitCostKrw: lookupUnitCost(it.sku),
        })
      }
      orderSales = recoveredTotal
      if (orderSales > 0) {
        priceRecovered = true
        saasPriceRecoveredCount++
      }
    } else {
      const totalQty = rawItems.reduce((s, it) => s + it.quantity, 0) || 1
      for (const it of rawItems) {
        const lineRaw = it.unitPrice > 0 ? it.unitPrice * it.quantity : 0
        const lineSales =
          itemsSum > 0 && lineRaw > 0
            ? roundNum((orderSales * lineRaw) / itemsSum, 2)
            : roundNum((orderSales * it.quantity) / totalQty, 2)
        resolvedItems.push({
          sku: it.sku || `UNMAPPED:${it.productName.slice(0, 30)}`,
          productName: it.productName || refMaps.nameBySku.get(it.sku)?.name || it.sku,
          optionName: it.optionName ?? refMaps.nameBySku.get(it.sku)?.option ?? null,
          quantity: it.quantity,
          lineSalesKrw: lineSales,
          unitCostKrw: lookupUnitCost(it.sku),
        })
      }
    }

    const parcels = Math.max(1, Number(o.ship_cnt) || 1)
    const avgShipCost =
      refMaps.avgActualShipPerParcelByMall.get(mapping.mallName) ?? DEFAULT_CJ_SHIPPING_COST_KRW
    const avgBoxCost =
      refMaps.avgBoxCostPerParcelByMall.get(mapping.mallName) ?? DEFAULT_AVG_BOX_COST_KRW

    saasOrdersAdded++
    incrementalOrders.push({
      source: 'saas',
      marketplaceId: mktId,
      orderId: normId || rawId,
      salesKrw: roundNum(orderSales, 2),
      paidShippingKrw: roundNum(Math.max(0, Number(o.shipping_fee) || 0), 2),
      parcelCount: parcels,
      actualShippingCostKrw: roundNum(parcels * avgShipCost, 2),
      boxCostKrw: roundNum(parcels * avgBoxCost, 2),
      priceRecovered,
      items: resolvedItems,
    })
  }

  // 4B. Process NAS 6. 주문수집 1228~1231 (strictly deduped against 1225 Excel AND ALL SaaS orders!)
  interface NasOrderBucket {
    marketplaceId: string
    orderId: string
    parcels: number
    actualShippingCostKrw: number
    items: Array<{ sku: string; productName: string; optionName: string | null; quantity: number }>
  }
  const nasOrderBuckets = new Map<string, NasOrderBucket>()
  const seenNasRowKeys = new Set<string>()
  const skippedPasswordFiles: string[] = []

  for (const sub of ['1228', '1229', '1230', '1231']) {
    const p = findEntry(ordRoot, sub)
    if (!p) continue
    for (const fn of fs
      .readdirSync(p)
      .filter((x) => x.endsWith('.xlsx') && !x.startsWith('~$'))
      .sort()) {
      try {
        const wb = XLSX.readFile(path.join(p, fn), { cellDates: false })
        const ws = wb.Sheets[wb.SheetNames[0]]
        const r = XLSX.utils.decode_range(ws['!ref'] || 'A1:A1')
        for (let i = 1; i <= r.e.r; i++) {
          // NEVER read PII cols (A..D, M..O)! Only read F(5), H(7), J(9), K(10), P(15), Q(16), R(17), U(20), V(21)
          const boxQty = Math.max(1, Number(ws[XLSX.utils.encode_cell({ r: i, c: 5 })]?.v ?? 1) || 1)
          const baseShip = Number(ws[XLSX.utils.encode_cell({ r: i, c: 7 })]?.v ?? 0) || DEFAULT_CJ_SHIPPING_COST_KRW
          const sabId = nfc(ws[XLSX.utils.encode_cell({ r: i, c: 9 })]?.v)
          const qty = Math.max(1, Number(ws[XLSX.utils.encode_cell({ r: i, c: 10 })]?.v ?? 1) || 1)
          const sku = nfc(ws[XLSX.utils.encode_cell({ r: i, c: 15 })]?.v)
          const mallItemCode = nfc(ws[XLSX.utils.encode_cell({ r: i, c: 16 })]?.v)
          const mallOrdId = nfc(ws[XLSX.utils.encode_cell({ r: i, c: 17 })]?.v)
          const colProdName = nfc(ws[XLSX.utils.encode_cell({ r: i, c: 20 })]?.v)
          const colOptName = nfc(ws[XLSX.utils.encode_cell({ r: i, c: 21 })]?.v)

          if (!sabId && !mallOrdId) continue
          const normId = normalizeOrderIdForDedupe(mallOrdId)

          const rowKey = `${sabId}|${normId || mallOrdId}|${sku}`
          if (seenNasRowKeys.has(rowKey)) {
            dedupedIntraOrSaasNas++
            continue
          }
          seenNasRowKeys.add(rowKey)

          // Check duplicate against 1225 Excel
          if (
            (sabId && refMaps.sabangOrderIds.has(sabId)) ||
            (mallOrdId && refMaps.mallOrderIds.has(mallOrdId)) ||
            (normId && refMaps.mallOrderIds.has(normId))
          ) {
            dedupedAgainst1225++
            continue
          }

          // Check duplicate against ALL SaaS Dec orders (including cancelled!)
          if (
            (mallOrdId && allSaasNormalizedIds.has(mallOrdId)) ||
            (normId && allSaasNormalizedIds.has(normId)) ||
            (mallOrdId && recalledOrderIds.has(mallOrdId)) ||
            (normId && recalledOrderIds.has(normId))
          ) {
            dedupedIntraOrSaasNas++
            continue
          }

          const mktId = inferMarketplaceFromNasOrder(mallOrdId, mallItemCode)
          const orderKey = `${mktId}:${normId || sabId}`
          let bucket = nasOrderBuckets.get(orderKey)
          if (!bucket) {
            bucket = {
              marketplaceId: mktId,
              orderId: normId || sabId,
              parcels: boxQty,
              actualShippingCostKrw: baseShip * boxQty,
              items: [],
            }
            nasOrderBuckets.set(orderKey, bucket)
          }
          bucket.items.push({
            sku: sku || `UNMAPPED:${colProdName.slice(0, 30)}`,
            productName: refMaps.nameBySku.get(sku)?.name || colProdName || sku,
            optionName: refMaps.nameBySku.get(sku)?.option ?? (colOptName || null),
            quantity: qty,
          })
        }
      } catch (err) {
        skippedPasswordFiles.push(`${sub}/${fn.normalize('NFC')} (${err instanceof Error ? err.message : 'error'})`)
      }
    }
  }

  for (const bucket of nasOrderBuckets.values()) {
    const mapping = SAAS_MARKETPLACE_CHANNEL_MAP[bucket.marketplaceId] ?? {
      channelGroup: 'B2C' as const,
      salesTypeLabel: '입점몰',
      siteName: bucket.marketplaceId,
      mallName: bucket.marketplaceId,
      feeRate: 0.1,
    }
    let orderSales = 0
    const resolvedItems: IncrementalOrder['items'] = []
    for (const it of bucket.items) {
      const up = lookupUnitPrice(mapping.mallName, it.sku)
      const lineSales = roundNum(up * it.quantity, 2)
      orderSales += lineSales
      resolvedItems.push({
        sku: it.sku,
        productName: it.productName,
        optionName: it.optionName,
        quantity: it.quantity,
        lineSalesKrw: lineSales,
        unitCostKrw: lookupUnitCost(it.sku),
      })
    }
    const avgPaidShip = refMaps.avgPaidShipPerParcelByMall.get(mapping.mallName) ?? 2000
    const avgBoxCost =
      refMaps.avgBoxCostPerParcelByMall.get(mapping.mallName) ?? DEFAULT_AVG_BOX_COST_KRW

    nasOnlyOrdersAdded++
    incrementalOrders.push({
      source: 'nas',
      marketplaceId: bucket.marketplaceId,
      orderId: bucket.orderId,
      salesKrw: roundNum(orderSales, 2),
      paidShippingKrw: roundNum(bucket.parcels * avgPaidShip, 2),
      parcelCount: bucket.parcels,
      actualShippingCostKrw: roundNum(bucket.actualShippingCostKrw, 2),
      boxCostKrw: roundNum(bucket.parcels * avgBoxCost, 2),
      priceRecovered: true,
      items: resolvedItems,
    })
  }

  // 5. Merge 12/25 confirmed channels + 12/26~12/31 incremental orders into `2026-12-31_final`!
  const finalChannels: SalesReportChannelRowInput[] = dec1225Base.channels.map((c) => ({ ...c }))

  // Find target channel row in 12/25 template for each SaaS marketplaceId
  function findChannelIndex(marketplaceId: string): number {
    const mapping = SAAS_MARKETPLACE_CHANNEL_MAP[marketplaceId]
    if (!mapping) return -1
    // First try exact siteName match
    const idx = finalChannels.findIndex((c) => c.siteName === mapping.siteName)
    if (idx >= 0) return idx
    // For multi-account malls (e.g. 스마트스토어_생활살림, 에이블리, 카카오톡스토어), pick the highest-revenue primary row for that mallName
    const matchingIndices = finalChannels
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => c.mallName === mapping.mallName)
      .sort((a, b) => b.c.confirmedSalesKrw - a.c.confirmedSalesKrw)
    if (matchingIndices.length > 0) return matchingIndices[0].i
    return -1
  }

  // Accumulate incremental deltas per channel row index
  const deltaByChannelIdx = new Map<
    number,
    {
      generalSales: number
      paidShipping: number
      productCost: number
      parcelCount: number
      actualShipping: number
      boxCost: number
      orderCount: number
    }
  >()

  // Also merge SKU rows!
  const finalSkuMap = new Map<string, SalesReportSkuRowInput>()
  for (const s of dec1225Base.skus) {
    finalSkuMap.set(s.sku, { ...s })
  }

  for (const inc of incrementalOrders) {
    const idx = findChannelIndex(inc.marketplaceId)
    if (idx < 0) continue
    const ch = finalChannels[idx]
    const acc = deltaByChannelIdx.get(idx) ?? {
      generalSales: 0,
      paidShipping: 0,
      productCost: 0,
      parcelCount: 0,
      actualShipping: 0,
      boxCost: 0,
      orderCount: 0,
    }
    const orderCost = inc.items.reduce((s, it) => s + it.unitCostKrw * it.quantity, 0)
    acc.generalSales += inc.salesKrw
    acc.paidShipping += inc.paidShippingKrw
    acc.productCost += orderCost
    acc.parcelCount += inc.parcelCount
    acc.actualShipping += inc.actualShippingCostKrw
    acc.boxCost += inc.boxCostKrw
    acc.orderCount += 1
    deltaByChannelIdx.set(idx, acc)

    const feeRate = ch.feeRate ?? 0.1
    const itemCount = inc.items.length || 1
    for (const it of inc.items) {
      if (!it.sku || it.sku.startsWith('UNMAPPED:')) continue
      const existing = finalSkuMap.get(it.sku)
      const latest = latestImportCostMap.get(it.sku)
      const lineCost = roundNum(it.unitCostKrw * it.quantity, 2)
      const lineFee = roundNum(it.lineSalesKrw * feeRate, 2)
      const lineShipBox = roundNum((inc.actualShippingCostKrw + inc.boxCostKrw) / itemCount, 2)

      if (existing) {
        existing.quantity += it.quantity
        existing.orderCount += 1
        existing.salesKrw = roundNum(existing.salesKrw + it.lineSalesKrw, 2)
        existing.platformFeeKrw = roundNum(existing.platformFeeKrw + lineFee, 2)
        existing.productCostKrw = roundNum(existing.productCostKrw + lineCost, 2)
        existing.shippingAndBoxCostKrw = roundNum(existing.shippingAndBoxCostKrw + lineShipBox, 2)
        if (latest) {
          existing.latestImportUnitCostKrw = latest.unitCostKrw
          existing.latestImportBatchCode = latest.batchCode
        }
      } else {
        finalSkuMap.set(it.sku, {
          sku: it.sku,
          productName: it.productName || it.sku,
          optionName: it.optionName,
          quantity: it.quantity,
          orderCount: 1,
          salesKrw: it.lineSalesKrw,
          platformFeeKrw: lineFee,
          unitCostKrw: it.unitCostKrw > 0 ? it.unitCostKrw : null,
          latestImportUnitCostKrw: latest?.unitCostKrw ?? null,
          latestImportBatchCode: latest?.batchCode ?? null,
          productCostKrw: lineCost,
          shippingAndBoxCostKrw: lineShipBox,
          netProfitKrw: 0,
          profitRate: 0,
          contributionShare: 0,
          contributionGrade: 'D',
          marginAlert: 'normal',
          isNewProduct: false,
        })
      }
    }
  }

  // Recompute EVERY channel row for `2026-12-31_final` (progressDays = 31 / 31, expectedRemaining = 0)
  for (let i = 0; i < finalChannels.length; i++) {
    const ch = finalChannels[i]
    const d = deltaByChannelIdx.get(i)

    const nextGeneral = roundNum(ch.generalSalesKrw + (d?.generalSales ?? 0), 2)
    const nextPaidShip = roundNum(ch.paidShippingKrw + (d?.paidShipping ?? 0), 2)
    const nextCost = roundNum(ch.productCostKrw + (d?.productCost ?? 0), 2)
    const nextParcels = ch.parcelCount + (d?.parcelCount ?? 0)
    const nextActualShip = roundNum(ch.actualShippingCostKrw + (d?.actualShipping ?? 0), 2)
    const nextBox = roundNum(ch.boxCostKrw + (d?.boxCost ?? 0), 2)

    // Preserve exact 12/25 fee (including Toss special fee) + add incremental fee using learned rate
    const incConfirmed = (d?.generalSales ?? 0) + (d?.paidShipping ?? 0)
    const nextFee = roundNum(ch.platformFeeKrw + incConfirmed * (ch.feeRate ?? 0), 2)

    // Preserve exact 12/25 purchaseCostVat + add incremental cost/11
    const nextPurchaseCostVat = roundNum(ch.purchaseCostVatKrw + (d?.productCost ?? 0) / 11, 4)

    const calc = calculateChannelRowMetrics({
      siteName: ch.siteName,
      mallName: ch.mallName,
      generalSalesKrw: nextGeneral,
      alwaysEventSalesKrw: ch.alwaysEventSalesKrw,
      eventSalesKrw: ch.eventSalesKrw,
      paidShippingKrw: nextPaidShip,
      feeRate: ch.feeRate,
      platformFeeKrw: nextFee,
      productCostKrw: nextCost,
      parcelCount: nextParcels,
      actualShippingCostKrw: nextActualShip,
      boxCostKrw: nextBox,
      progressDays: 31,
      monthTotalDays: 31,
      explicitPurchaseCostVatKrw: nextPurchaseCostVat,
    })

    const salesExclShip = nextGeneral + ch.alwaysEventSalesKrw + ch.eventSalesKrw
    finalChannels[i] = {
      ...ch,
      generalSalesKrw: nextGeneral,
      paidShippingKrw: nextPaidShip,
      confirmedSalesKrw: calc.confirmedSalesKrw,
      expectedRemainingSalesKrw: 0,
      projectedMonthSalesKrw: calc.confirmedSalesKrw,
      platformFeeKrw: calc.platformFeeKrw,
      expectedSettlementKrw: calc.expectedSettlementKrw,
      productCostKrw: nextCost,
      vatNetKrw: calc.vatNetKrw,
      parcelCount: nextParcels,
      actualShippingCostKrw: nextActualShip,
      boxCostKrw: nextBox,
      grossProfitKrw: calc.grossProfitKrw,
      grossProfitRate: calc.grossProfitRate,
      netSalesExclShippingKrw: calc.netSalesExclShippingKrw,
      profitExclShippingKrw: calc.profitExclShippingKrw,
      profitRateExclShipping: calc.profitRateExclShipping,
      otherInputVatKrw: calc.otherInputVatKrw,
      purchaseCostVatKrw: calc.purchaseCostVatKrw,
      salesVatKrw: calc.salesVatKrw,
      prevMonthSamePeriodKrw: ch.prevMonthSalesKrw ?? null,
      vsPrevMonthRatio:
        ch.prevMonthSalesKrw && ch.prevMonthSalesKrw > 0
          ? roundNum(salesExclShip / ch.prevMonthSalesKrw, 6)
          : ch.vsPrevMonthRatio,
      vsPrevSamePeriodRatio:
        ch.prevMonthSalesKrw && ch.prevMonthSalesKrw > 0
          ? roundNum(salesExclShip / ch.prevMonthSalesKrw, 6)
          : ch.vsPrevSamePeriodRatio,
      orderCount: (ch.orderCount ?? 0) + (d?.orderCount ?? 0),
    }
  }

  // Recompute SKU netProfit, profitRate, contributionShare, contributionGrade for `2026-12-31_final`
  const totalFinalSkuSales = Array.from(finalSkuMap.values()).reduce((s, x) => s + x.salesKrw, 0)
  const finalSkus: SalesReportSkuRowInput[] = Array.from(finalSkuMap.values())
    .map((item) => {
      const { netProfitKrw, profitRate, marginAlert } = calculateSkuNetProfit({
        salesKrw: item.salesKrw,
        platformFeeKrw: item.platformFeeKrw,
        productCostKrw: item.productCostKrw,
        shippingAndBoxCostKrw: item.shippingAndBoxCostKrw,
      })
      const { contributionShare, contributionGrade } = classifyContributionGrade(
        item.salesKrw,
        totalFinalSkuSales,
      )
      return {
        ...item,
        netProfitKrw,
        profitRate,
        contributionShare,
        contributionGrade,
        marginAlert,
      }
    })
    .sort((a, b) => b.salesKrw - a.salesKrw)

  const { groupSubtotals: finalGroups, grandTotal: finalGrand } =
    computeGroupSubtotalsAndTotal(finalChannels)

  const finalKpi = calculateTopKpiProjections({
    progressDays: 31,
    monthTotalDays: 31,
    coupangRocketRoundsDone: dec1225Base.coupangRocketRoundsDone,
    coupangRocketRoundsTotal: dec1225Base.coupangRocketRoundsTotal,
    confirmedSalesKrw: finalGrand.confirmedSalesKrw,
    projectedMonthSalesKrw: finalGrand.confirmedSalesKrw,
    expectedSettlementKrw: finalGrand.expectedSettlementKrw,
    grossProfitKrw: finalGrand.grossProfitKrw,
    specialProjectedMonthSalesKrw: finalGroups.SPECIAL.confirmedSalesKrw,
    prevMonthTotalSalesKrw: dec1225Base.prevMonthTotalSalesKrw,
    prev2MonthTotalSalesKrw: dec1225Base.prev2MonthTotalSalesKrw,
  })

  const addedConfirmedSalesKrw = roundNum(
    finalGrand.confirmedSalesKrw - dec1225Base.confirmedSalesKrw,
    2,
  )
  const addedGrossProfitKrw = roundNum(
    finalGrand.grossProfitKrw - dec1225Base.grossProfitKrw,
    2,
  )

  const dec1231Final: SalesReportSnapshotInput = {
    reportMonth: '2026-12',
    snapshotKey: '2026-12-31_final',
    snapshotType: 'final_combined',
    title: '2026년 12월 최종 마감 분석 (12/01~12/31 통합)',
    periodStart: '2026-12-01',
    periodEnd: '2026-12-31',
    asOfDate: '2026-12-31',
    monthTotalDays: 31,
    progressDays: 31,
    generalProgressRate: 1,
    coupangRocketRoundsTotal: dec1225Base.coupangRocketRoundsTotal,
    coupangRocketRoundsDone: dec1225Base.coupangRocketRoundsDone,
    coupangProgressRate: dec1225Base.coupangProgressRate,
    isDefault: true,
    sourceFilename: '(보고) 2026.12.01_2026.12.25.xlsx + SaaS(12/26~12/31) + NAS주문수집(12/28~12/31)',
    confirmedSalesKrw: finalGrand.confirmedSalesKrw,
    expectedRemainingSalesKrw: 0,
    projectedMonthSalesKrw: finalGrand.confirmedSalesKrw,
    platformFeeKrw: finalGrand.platformFeeKrw,
    expectedSettlementKrw: finalGrand.expectedSettlementKrw,
    projectedSettlementKrw: finalGrand.expectedSettlementKrw,
    productCostKrw: finalGrand.productCostKrw,
    vatNetKrw: finalGrand.vatNetKrw,
    salesVatKrw: roundNum(
      finalChannels.reduce((s, c) => s + (c.excludedFromSubtotal ? 0 : c.salesVatKrw), 0),
      4,
    ),
    purchaseCostVatKrw: roundNum(
      finalChannels.reduce((s, c) => s + (c.excludedFromSubtotal ? 0 : c.purchaseCostVatKrw), 0),
      4,
    ),
    otherInputVatKrw: roundNum(
      finalChannels.reduce((s, c) => s + (c.excludedFromSubtotal ? 0 : c.otherInputVatKrw), 0),
      4,
    ),
    parcelCount: finalGrand.parcelCount,
    paidShippingKrw: finalGrand.paidShippingKrw,
    actualShippingCostKrw: finalGrand.actualShippingCostKrw,
    boxCostKrw: finalGrand.boxCostKrw,
    grossProfitKrw: finalGrand.grossProfitKrw,
    grossProfitRate: finalGrand.grossProfitRate,
    projectedGrossProfitKrw: finalGrand.grossProfitKrw,
    salesExclShippingKrw: roundNum(
      finalGrand.generalSalesKrw + finalGrand.alwaysEventSalesKrw + finalGrand.eventSalesKrw,
      4,
    ),
    netSalesExclShippingKrw: finalGrand.netSalesExclShippingKrw,
    profitExclShippingKrw: finalGrand.profitExclShippingKrw,
    profitRateExclShipping: finalGrand.profitRateExclShipping,
    prevMonthTotalSalesKrw: dec1225Base.prevMonthTotalSalesKrw,
    prevMonthSamePeriodKrw: finalKpi.prevMonthSamePeriodKrw,
    prev2MonthTotalSalesKrw: dec1225Base.prev2MonthTotalSalesKrw,
    prev2MonthSamePeriodKrw: finalKpi.prev2MonthSamePeriodKrw,
    prevMonthNonSpecialSalesKrw: dec1225Base.prevMonthNonSpecialSalesKrw,
    projectedNonSpecialSalesKrw: finalKpi.projectedNonSpecialSalesKrw,
    newProductSalesKrw: dec1225Base.newProductSalesKrw ?? 0,
    newProductProjectedSalesKrw: dec1225Base.newProductProjectedSalesKrw ?? 0,
    metadata: {
      combinedDelta: {
        baseSnapshotKey: '2026-12-25_excel',
        basePeriodEnd: '2026-12-25',
        baseConfirmedSalesKrw: dec1225Base.confirmedSalesKrw,
        baseGrossProfitKrw: dec1225Base.grossProfitKrw,
        addedConfirmedSalesKrw,
        addedGrossProfitKrw,
        addedOrdersCount: incrementalOrders.length,
        saasOrdersCount: saasOrdersAdded,
        saasPriceRecoveredCount,
        nasOnlyOrdersCount: nasOnlyOrdersAdded,
        dedupedAgainst1225Count: dedupedAgainst1225,
        dedupedCount: dedupedAgainst1225 + dedupedIntraOrSaasNas,
        cancelledExcludedCount: cancelledExcluded,
        skippedPasswordFiles,
        coupangRocketNote:
          '쿠팡 로켓배송(신) 및 대량구매는 12/25 기준 7/9회차 확정분 유지 (12/26~31 미확정 로켓 정산 제외)',
      },
    },
    channels: finalChannels,
    skus: finalSkus,
  }

  snapshots.push(dec1225Base, dec1231Final)

  // 6. Build complete 2025-01 ~ 2026-12 monthlyHistory
  const historyMap = new Map<string, SalesReportMonthlyHistoryInput>()
  for (const h of parsedDec1225.monthlyHistory) {
    const prof = monthProfitMap.get(h.reportMonth)
    historyMap.set(h.reportMonth, {
      ...h,
      totalSalesKrw: prof?.totalSalesKrw ?? h.totalSalesKrw,
      grossProfitKrw: prof?.grossProfitKrw ?? null,
      grossProfitRate: prof?.grossProfitRate ?? null,
      expectedSettlementKrw: prof?.expectedSettlementKrw ?? null,
      source: prof ? 'excel_report' : 'excel_history',
    })
  }
  historyMap.set('2026-12', {
    reportMonth: '2026-12',
    b2bSalesKrw: roundNum(
      finalGroups.B2B.generalSalesKrw +
        finalGroups.B2B.alwaysEventSalesKrw +
        finalGroups.B2B.eventSalesKrw,
      2,
    ),
    specialSalesKrw: roundNum(
      finalGroups.SPECIAL.generalSalesKrw +
        finalGroups.SPECIAL.alwaysEventSalesKrw +
        finalGroups.SPECIAL.eventSalesKrw,
      2,
    ),
    b2cSalesKrw: roundNum(
      finalGroups.B2C.generalSalesKrw +
        finalGroups.B2C.alwaysEventSalesKrw +
        finalGroups.B2C.eventSalesKrw,
      2,
    ),
    shippingSalesKrw: finalGrand.paidShippingKrw,
    totalSalesKrw: finalGrand.confirmedSalesKrw,
    grossProfitKrw: finalGrand.grossProfitKrw,
    grossProfitRate: finalGrand.grossProfitRate,
    expectedSettlementKrw: finalGrand.expectedSettlementKrw,
    source: 'final_combined',
    channelBreakdown: {
      b2bConfirmedKrw: finalGroups.B2B.confirmedSalesKrw,
      specialConfirmedKrw: finalGroups.SPECIAL.confirmedSalesKrw,
      b2cConfirmedKrw: finalGroups.B2C.confirmedSalesKrw,
    },
  })

  const monthlyHistory = Array.from(historyMap.values()).sort((a, b) =>
    a.reportMonth.localeCompare(b.reportMonth),
  )

  const seedPayload = {
    generatedAt: new Date().toISOString(),
    piiAudit: 'ZERO_PII_VERIFIED',
    monthlyHistory,
    snapshots,
  }

  // Zero-PII sanity check before writing
  const serialized = JSON.stringify(seedPayload)
  if (/010-\d{4}-\d{4}/.test(serialized) || /buyerName|recipientName|buyerPhone|shippingAddress/.test(serialized)) {
    throw new Error('PII AUDIT FAILED: potential personal information detected in seed output!')
  }

  fs.writeFileSync(outputPath, serialized, 'utf8')
  console.log(`\n✅ Seed JSON written: ${outputPath} (${(serialized.length / 1024 / 1024).toFixed(2)} MB)`)
  console.log(`   snapshots=${snapshots.length}, monthlyHistory=${monthlyHistory.length}, PII=0`)

  // Print Executive Summary for 2026-12 Final
  console.log('\n================ 2026년 12월 최종 매출 정밀 분석 요약 ================')
  console.log('12/01~12/25 엑셀 확정 매출:', Math.round(dec1225Base.confirmedSalesKrw).toLocaleString(), '원')
  console.log('12/26~12/31 연말 추가 매출:', Math.round(addedConfirmedSalesKrw).toLocaleString(), '원', {
    saasOrdersAdded,
    saasPriceRecoveredCount,
    nasOnlyOrdersAdded,
    dedupedAgainst1225,
    dedupedIntraOrSaasNas,
    cancelledExcluded,
    skippedPasswordFiles,
  })
  console.log('12월 최종 총매출 (12/01~12/31):', Math.round(finalGrand.confirmedSalesKrw).toLocaleString(), '원')
  console.log('12월 최종 예상정산금:', Math.round(finalGrand.expectedSettlementKrw).toLocaleString(), '원')
  console.log('12월 최종 플랫폼수수료:', Math.round(finalGrand.platformFeeKrw).toLocaleString(), '원')
  console.log('12월 최종 제품원가:', Math.round(finalGrand.productCostKrw).toLocaleString(), '원')
  console.log('12월 최종 지출배송비+박스비:', Math.round(finalGrand.actualShippingCostKrw).toLocaleString(), '+', Math.round(finalGrand.boxCostKrw).toLocaleString(), '=', Math.round(finalGrand.actualShippingCostKrw + finalGrand.boxCostKrw).toLocaleString(), '원 (택배', finalGrand.parcelCount, '건)')
  console.log('12월 최종 순부가세:', Math.round(finalGrand.vatNetKrw).toLocaleString(), '원')
  console.log('12월 최종 매출총이익금:', Math.round(finalGrand.grossProfitKrw).toLocaleString(), '원')
  console.log('12월 최종 매출총이익률:', (finalGrand.grossProfitRate * 100).toFixed(2) + '%')
  console.log('12월 최종 배송비 제외 이익금/률:', Math.round(finalGrand.profitExclShippingKrw).toLocaleString(), '원 /', (finalGrand.profitRateExclShipping * 100).toFixed(2) + '%')

  const novTotal = dec1225Base.prevMonthTotalSalesKrw ?? 204365471
  const octTotal = dec1225Base.prev2MonthTotalSalesKrw ?? 194931202
  const novNonSpecial = dec1225Base.prevMonthNonSpecialSalesKrw ?? 166418436
  const decNonSpecial = finalGroups.B2B.confirmedSalesKrw + finalGroups.B2C.confirmedSalesKrw
  console.log('전월(11월) 대비:', ((safeDiv(finalGrand.confirmedSalesKrw - novTotal, novTotal)) * 100).toFixed(2) + '%')
  console.log('전전월(10월) 대비:', ((safeDiv(finalGrand.confirmedSalesKrw - octTotal, octTotal)) * 100).toFixed(2) + '%')
  console.log('특수몰 제외 일반채널(B2B+B2C) 전월 대비:', Math.round(decNonSpecial).toLocaleString(), 'vs', Math.round(novNonSpecial).toLocaleString(), '(' + ((safeDiv(decNonSpecial - novNonSpecial, novNonSpecial)) * 100).toFixed(2) + '%)')

  console.log('\n--- 3대 채널 그룹별 요약 ---')
  for (const g of ['B2B', 'SPECIAL', 'B2C'] as const) {
    const sub = finalGroups[g]
    console.log(`  ${g}: 매출 ${Math.round(sub.confirmedSalesKrw).toLocaleString()}원 (${(sub.salesShare * 100).toFixed(1)}%) | 이익 ${Math.round(sub.grossProfitKrw).toLocaleString()}원 (${(sub.grossProfitRate * 100).toFixed(2)}%)`)
  }

  console.log('\n--- Top 5 플랫폼 ---')
  const topPlatforms = [...finalChannels]
    .filter((c) => !c.excludedFromSubtotal && c.confirmedSalesKrw > 0)
    .sort((a, b) => b.confirmedSalesKrw - a.confirmedSalesKrw)
    .slice(0, 5)
  for (const p of topPlatforms) {
    console.log(`  ${p.siteName} (${p.channelGroup}): 매출 ${Math.round(p.confirmedSalesKrw).toLocaleString()}원 | 정산 ${Math.round(p.expectedSettlementKrw).toLocaleString()}원 | 이익 ${Math.round(p.grossProfitKrw).toLocaleString()}원 (${(p.grossProfitRate * 100).toFixed(2)}%)`)
  }

  console.log('\n--- Top 5 효자 품목 (순이익 기준) ---')
  const topSkus = [...finalSkus].sort((a, b) => b.netProfitKrw - a.netProfitKrw).slice(0, 5)
  for (const s of topSkus) {
    console.log(`  [${s.contributionGrade}] ${s.sku} ${s.productName}: 수량 ${s.quantity} | 매출 ${Math.round(s.salesKrw).toLocaleString()}원 | 순이익 ${Math.round(s.netProfitKrw).toLocaleString()}원 (${(s.profitRate * 100).toFixed(1)}%) | 원가 ${s.unitCostKrw ?? '-'}원${s.latestImportUnitCostKrw ? ` (12월최신 ${s.latestImportUnitCostKrw}원)` : ''}`)
  }

  console.log('\n--- 역마진·저마진 주의 품목 (매출 20만원 이상 중 이익률 하위 5) ---')
  const alertSkus = finalSkus
    .filter((s) => s.salesKrw >= 200000 && (s.marginAlert === 'negative' || s.marginAlert === 'low' || s.profitRate < 0.12))
    .sort((a, b) => a.profitRate - b.profitRate)
    .slice(0, 5)
  for (const s of alertSkus) {
    console.log(`  [${s.contributionGrade}/${s.marginAlert}] ${s.sku} ${s.productName}: 수량 ${s.quantity} | 매출 ${Math.round(s.salesKrw).toLocaleString()}원 | 순이익 ${Math.round(s.netProfitKrw).toLocaleString()}원 (${(s.profitRate * 100).toFixed(1)}%)`)
  }
}

main().catch((err) => {
  console.error('[generate-sales-report-seed] ERROR:', err)
  process.exit(1)
})
