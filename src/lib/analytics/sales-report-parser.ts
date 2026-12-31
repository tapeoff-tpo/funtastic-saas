/**
 * 19-sheet NAS `(보고) YYYY.MM.DD_YYYY.MM.DD.xlsx` Excel workbook parser.
 *
 * Strictly zero-PII: NEVER reads customer names, recipient names, phone numbers,
 * addresses, or tracking numbers. Only reads channel/site/date/SKU/quantity/monetary
 * analytics cells.
 */

import * as XLSX from 'xlsx'
import {
  EXCLUDED_SUBTOTAL_SITES,
  calculateSkuNetProfit,
  classifyContributionGrade,
  computeGroupSubtotalsAndTotal,
  getMonthDays,
  lookupLearnedBoxCost,
  resolveChannelGroup,
  roundNum,
  safeDiv,
} from './sales-report-formulas'
import type {
  SalesChannelGroup,
  SalesReportChannelRowInput,
  SalesReportMonthlyHistoryInput,
  SalesReportSkuRowInput,
  SalesReportSnapshotInput,
} from './sales-report-types'

function nfc(value: unknown): string {
  return String(value ?? '').normalize('NFC').trim()
}

function numVal(ws: XLSX.WorkSheet, r: number, c: number): number {
  const cell = ws[XLSX.utils.encode_cell({ r, c })]
  if (!cell || cell.v === undefined || cell.v === null || cell.v === '') return 0
  if (typeof cell.v === 'number') return Number.isFinite(cell.v) ? cell.v : 0
  const parsed = Number(String(cell.v).replace(/[,%\s]/g, ''))
  return Number.isFinite(parsed) ? parsed : 0
}

function optNumVal(ws: XLSX.WorkSheet, r: number, c: number): number | null {
  const cell = ws[XLSX.utils.encode_cell({ r, c })]
  if (!cell || cell.v === undefined || cell.v === null || cell.v === '') return null
  if (typeof cell.v === 'number') return Number.isFinite(cell.v) ? cell.v : null
  const parsed = Number(String(cell.v).replace(/[,%\s]/g, ''))
  return Number.isFinite(parsed) ? parsed : null
}

function strVal(ws: XLSX.WorkSheet, r: number, c: number): string {
  const cell = ws[XLSX.utils.encode_cell({ r, c })]
  if (!cell || cell.v === undefined || cell.v === null) return ''
  return nfc(cell.v)
}

function excelSerialToIsoDate(serial: unknown): string | null {
  if (typeof serial === 'number' && serial > 30000 && serial < 70000) {
    const parsed = XLSX.SSF.parse_date_code(serial)
    if (parsed && parsed.y >= 2000 && parsed.y <= 2100) {
      return `${parsed.y}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`
    }
  }
  if (typeof serial === 'string') {
    const m = serial.match(/(\d{4})[-./](\d{1,2})[-./](\d{1,2})/)
    if (m) {
      return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`
    }
  }
  return null
}

function parseFilenameDateRange(filename?: string | null): {
  periodStart: string | null
  periodEnd: string | null
} {
  if (!filename) return { periodStart: null, periodEnd: null }
  const normalized = nfc(filename)
  const m = normalized.match(/(\d{4})\.(\d{2})\.(\d{2})_(\d{4})\.(\d{2})\.(\d{2})/)
  if (!m) return { periodStart: null, periodEnd: null }
  return {
    periodStart: `${m[1]}-${m[2]}-${m[3]}`,
    periodEnd: `${m[4]}-${m[5]}-${m[6]}`,
  }
}

function findSheet(wb: XLSX.WorkBook, targetNfc: string): XLSX.WorkSheet | null {
  const found = wb.SheetNames.find((name) => name.normalize('NFC') === targetNfc)
  return found ? wb.Sheets[found] : null
}

export interface ParsedSalesReportWorkbook {
  snapshot: SalesReportSnapshotInput
  monthlyHistory: SalesReportMonthlyHistoryInput[]
  sheetNames: string[]
}

export function parseSalesReportWorkbook(
  buffer: Buffer | Uint8Array,
  options?: {
    sourceFilename?: string | null
    snapshotKey?: string
    isDefault?: boolean
    titleOverride?: string
    minHistoryMonth?: string
  },
): ParsedSalesReportWorkbook {
  const wb = XLSX.read(buffer, { type: 'buffer', cellFormula: false, cellDates: false })
  const sheetNames = wb.SheetNames.map((s) => s.normalize('NFC'))

  const wsReport = findSheet(wb, '매출보고')
  if (!wsReport) {
    throw new Error('업로드된 엑셀에 "매출보고" 시트가 없습니다. (보고) 양식 파일을 확인해주세요.')
  }

  // 1. Determine dates from S2 (asOfDate), R2 (monthEndDate), or filename fallback
  const fnDates = parseFilenameDateRange(options?.sourceFilename)
  const s2Date = excelSerialToIsoDate(wsReport['S2']?.v)
  const r2Date = excelSerialToIsoDate(wsReport['R2']?.v)
  const asOfDate = fnDates.periodEnd ?? s2Date ?? r2Date ?? new Date().toISOString().slice(0, 10)
  const reportMonth = asOfDate.slice(0, 7)
  const monthTotalDays = getMonthDays(reportMonth)
  const periodStart = fnDates.periodStart ?? `${reportMonth}-01`
  const periodEnd = asOfDate
  const progressDays = Math.min(monthTotalDays, Math.max(1, Number(asOfDate.slice(8, 10)) || monthTotalDays))

  const coupangRoundsTotal = Math.max(0, Math.round(numVal(wsReport, 2, 17))) || 9 // R3
  const coupangRoundsDone = Math.max(0, Math.round(numVal(wsReport, 2, 18))) // S3
  const generalProgressRate = roundNum(numVal(wsReport, 1, 19) || safeDiv(progressDays, monthTotalDays), 6) // T2
  const coupangProgressRate = roundNum(
    numVal(wsReport, 2, 19) || safeDiv(coupangRoundsDone, coupangRoundsTotal),
    6,
  ) // T3

  // 2. Parse channel rows from `매출보고` (rows 9..85 dynamically until grand total)
  const range = XLSX.utils.decode_range(wsReport['!ref'] || 'A1:AO90')
  const maxScanRow = Math.min(range.e.r, 110)

  const channels: SalesReportChannelRowInput[] = []
  let currentGroup: SalesChannelGroup = 'B2B'
  let subTotalCount = 0
  let rowOrder = 0
  let grandTotalRowIdx = -1

  for (let r = 8; r <= maxScanRow; r++) {
    const colA = strVal(wsReport, r, 0)
    const colB = strVal(wsReport, r, 1)
    if (!colA && !colB) continue

    const isSubTotal =
      colB === 'Sub Total' || colB === 'Total' || colB === '합계' || colA === 'Sub Total'

    if (isSubTotal) {
      subTotalCount++
      if (subTotalCount === 1) {
        currentGroup = 'SPECIAL'
      } else if (subTotalCount === 2) {
        currentGroup = 'B2C'
      } else if (subTotalCount >= 4) {
        grandTotalRowIdx = r
        break
      }
      continue
    }

    const group: SalesChannelGroup = colA ? resolveChannelGroup(colA, colB) : currentGroup
    currentGroup = group
    const siteName = colB || colA
    if (!siteName) continue

    const mallName = strVal(wsReport, r, 37) || null // AL
    const mallAccountId = strVal(wsReport, r, 38) || null // AM
    const ownerEntity = strVal(wsReport, r, 40) || null // AO

    const generalSalesKrw = roundNum(numVal(wsReport, r, 2), 4) // C
    const alwaysEventSalesKrw = roundNum(numVal(wsReport, r, 3), 4) // D
    const eventSalesKrw = roundNum(numVal(wsReport, r, 4), 4) // E
    const paidShippingKrw = roundNum(numVal(wsReport, r, 5), 4) // F
    const confirmedSalesKrw = roundNum(numVal(wsReport, r, 6), 4) // G
    const expectedRemainingSalesKrw = roundNum(numVal(wsReport, r, 7), 4) // H
    const projectedMonthSalesKrw = roundNum(numVal(wsReport, r, 8), 4) // I
    const feeRate = optNumVal(wsReport, r, 9) // J
    const platformFeeKrw = roundNum(numVal(wsReport, r, 10), 4) // K
    const expectedSettlementKrw = roundNum(numVal(wsReport, r, 11), 4) // L
    const productCostKrw = roundNum(numVal(wsReport, r, 12), 4) // M
    const vatNetKrw = roundNum(numVal(wsReport, r, 13), 4) // N
    const parcelCount = Math.max(0, Math.round(numVal(wsReport, r, 14))) // O
    const actualShippingCostKrw = roundNum(numVal(wsReport, r, 15), 4) // P
    const boxCostKrw = roundNum(numVal(wsReport, r, 16), 4) // Q
    const grossProfitKrw = roundNum(numVal(wsReport, r, 17), 4) // R
    const grossProfitRate = roundNum(numVal(wsReport, r, 18), 6) // S
    const netSalesExclShippingKrw = roundNum(numVal(wsReport, r, 19), 4) // T
    const profitExclShippingKrw = roundNum(numVal(wsReport, r, 20), 4) // U
    const profitRateExclShipping = roundNum(numVal(wsReport, r, 21), 6) // V

    const recent3mAvgKrw = optNumVal(wsReport, r, 23) // X
    const vsRecent3mRatio = optNumVal(wsReport, r, 24) // Y
    const prevMonthSalesKrw = optNumVal(wsReport, r, 27) // AB
    const vsPrevMonthRatio = optNumVal(wsReport, r, 28) // AC
    const prevMonthSamePeriodKrw = optNumVal(wsReport, r, 31) // AF
    const vsPrevSamePeriodRatio = optNumVal(wsReport, r, 32) // AG

    const otherInputVatKrw = roundNum(numVal(wsReport, r, 34), 4) // AI
    const purchaseCostVatKrw = roundNum(numVal(wsReport, r, 35), 4) // AJ
    const salesVatKrw = roundNum(numVal(wsReport, r, 36), 4) // AK

    channels.push({
      rowOrder: rowOrder++,
      channelGroup: group,
      salesTypeLabel: colA || (group === 'B2B' ? 'B2B' : group === 'SPECIAL' ? '특수몰' : '입점몰'),
      siteName,
      mallName,
      mallAccountId,
      ownerEntity,
      excludedFromSubtotal: EXCLUDED_SUBTOTAL_SITES.has(siteName),
      generalSalesKrw,
      alwaysEventSalesKrw,
      eventSalesKrw,
      paidShippingKrw,
      confirmedSalesKrw,
      expectedRemainingSalesKrw,
      projectedMonthSalesKrw,
      feeRate: feeRate !== null ? roundNum(feeRate, 6) : null,
      platformFeeKrw,
      expectedSettlementKrw,
      productCostKrw,
      vatNetKrw,
      parcelCount,
      actualShippingCostKrw,
      boxCostKrw,
      grossProfitKrw,
      grossProfitRate,
      netSalesExclShippingKrw,
      profitExclShippingKrw,
      profitRateExclShipping,
      otherInputVatKrw,
      purchaseCostVatKrw,
      salesVatKrw,
      recent3mAvgKrw: recent3mAvgKrw !== null ? roundNum(recent3mAvgKrw, 2) : null,
      vsRecent3mRatio: vsRecent3mRatio !== null ? roundNum(vsRecent3mRatio, 6) : null,
      prevMonthSalesKrw: prevMonthSalesKrw !== null ? roundNum(prevMonthSalesKrw, 2) : null,
      vsPrevMonthRatio: vsPrevMonthRatio !== null ? roundNum(vsPrevMonthRatio, 6) : null,
      prevMonthSamePeriodKrw:
        prevMonthSamePeriodKrw !== null ? roundNum(prevMonthSamePeriodKrw, 2) : null,
      vsPrevSamePeriodRatio:
        vsPrevSamePeriodRatio !== null ? roundNum(vsPrevSamePeriodRatio, 6) : null,
      orderCount: parcelCount,
    })
  }

  // Compute subtotals & grand totals via our formula engine and cross-check with Excel grand total row
  const { grandTotal, groupSubtotals } = computeGroupSubtotalsAndTotal(channels)
  const gtRow = grandTotalRowIdx >= 0 ? grandTotalRowIdx : 80

  const confirmedSalesKrw = roundNum(numVal(wsReport, gtRow, 6) || grandTotal.confirmedSalesKrw, 4)
  const expectedRemainingSalesKrw = roundNum(
    numVal(wsReport, gtRow, 7) || grandTotal.expectedRemainingSalesKrw,
    4,
  )
  const projectedMonthSalesKrw = roundNum(
    numVal(wsReport, gtRow, 8) || grandTotal.projectedMonthSalesKrw,
    4,
  )
  const platformFeeKrw = roundNum(numVal(wsReport, gtRow, 10) || grandTotal.platformFeeKrw, 4)
  const expectedSettlementKrw = roundNum(
    numVal(wsReport, gtRow, 11) || grandTotal.expectedSettlementKrw,
    4,
  )
  const projectedSettlementKrw = roundNum(
    numVal(wsReport, 4, 7) ||
      projectedMonthSalesKrw * safeDiv(expectedSettlementKrw, confirmedSalesKrw),
    4,
  ) // H5
  const productCostKrw = roundNum(numVal(wsReport, gtRow, 12) || grandTotal.productCostKrw, 4)
  const vatNetKrw = roundNum(numVal(wsReport, gtRow, 13) || grandTotal.vatNetKrw, 4)
  const parcelCount = Math.max(0, Math.round(numVal(wsReport, gtRow, 14) || grandTotal.parcelCount))
  const paidShippingKrw = roundNum(numVal(wsReport, gtRow, 5) || grandTotal.paidShippingKrw, 4)
  const actualShippingCostKrw = roundNum(
    numVal(wsReport, gtRow, 15) || grandTotal.actualShippingCostKrw,
    4,
  )
  const boxCostKrw = roundNum(numVal(wsReport, gtRow, 16) || grandTotal.boxCostKrw, 4)
  const grossProfitKrw = roundNum(numVal(wsReport, gtRow, 17) || grandTotal.grossProfitKrw, 4)
  const grossProfitRate = roundNum(
    numVal(wsReport, gtRow, 18) || safeDiv(grossProfitKrw, confirmedSalesKrw),
    6,
  )
  const projectedGrossProfitKrw = roundNum(
    numVal(wsReport, 4, 8) || projectedMonthSalesKrw * grossProfitRate,
    4,
  ) // I5

  const salesExclShippingKrw = roundNum(
    grandTotal.generalSalesKrw + grandTotal.alwaysEventSalesKrw + grandTotal.eventSalesKrw,
    4,
  )
  const netSalesExclShippingKrw = roundNum(
    numVal(wsReport, gtRow, 19) || grandTotal.netSalesExclShippingKrw,
    4,
  )
  const profitExclShippingKrw = roundNum(
    numVal(wsReport, gtRow, 20) || grandTotal.profitExclShippingKrw,
    4,
  )
  const profitRateExclShipping = roundNum(
    numVal(wsReport, gtRow, 21) || grandTotal.profitRateExclShipping,
    6,
  )
  const otherInputVatKrw = roundNum(numVal(wsReport, gtRow, 34), 4)
  const purchaseCostVatKrw = roundNum(numVal(wsReport, gtRow, 35), 4)
  const salesVatKrw = roundNum(numVal(wsReport, gtRow, 36), 4)

  const prev2MonthTotalSalesKrw = optNumVal(wsReport, 2, 2) // C3
  const prev2MonthSamePeriodKrw = optNumVal(wsReport, 2, 3) // D3
  const prevMonthTotalSalesKrw = optNumVal(wsReport, 2, 4) // E3
  const prevMonthSamePeriodKrw = optNumVal(wsReport, 2, 5) // F3
  const prevMonthNonSpecialSalesKrw = optNumVal(wsReport, 4, 12) // M5
  const projectedNonSpecialSalesKrw =
    optNumVal(wsReport, 4, 13) ??
    roundNum(projectedMonthSalesKrw - groupSubtotals.SPECIAL.projectedMonthSalesKrw, 4) // N5

  // K5/L5 sometimes hold #REF! error code (23) in old Excel sheets; treat <= 100 as 0
  const rawNewProd = numVal(wsReport, 4, 10)
  const newProductSalesKrw = rawNewProd > 100 ? roundNum(rawNewProd, 2) : 0
  const rawNewProdProj = numVal(wsReport, 4, 11)
  const newProductProjectedSalesKrw = rawNewProdProj > 100 ? roundNum(rawNewProdProj, 2) : 0

  // 3. Parse SKU-level metrics from `★출고완료DB` + `★원가` + `택배박스 비용 정보` (ZERO PII!)
  const skus = parseSkuMetricsFromWorkbook(wb, actualShippingCostKrw, boxCostKrw)

  // 4. Parse historical monthly series from `(참고)월별 매출`
  const monthlyHistory = parseMonthlyHistorySheet(wb, options?.minHistoryMonth ?? '2025-01')

  const defaultTitle =
    options?.titleOverride ??
    `${Number(reportMonth.slice(0, 4))}년 ${Number(reportMonth.slice(5, 7))}월 매출보고 (${periodStart.slice(5).replace('-', '/')}~${periodEnd.slice(5).replace('-', '/')} 엑셀 확정본)`

  const snapshot: SalesReportSnapshotInput = {
    reportMonth,
    snapshotKey: options?.snapshotKey ?? `${asOfDate}_excel`,
    snapshotType: 'excel_report',
    title: defaultTitle,
    periodStart,
    periodEnd,
    asOfDate,
    monthTotalDays,
    progressDays,
    generalProgressRate,
    coupangRocketRoundsTotal: coupangRoundsTotal,
    coupangRocketRoundsDone: coupangRoundsDone,
    coupangProgressRate,
    isDefault: options?.isDefault ?? true,
    sourceFilename: options?.sourceFilename ? nfc(options.sourceFilename) : null,
    confirmedSalesKrw,
    expectedRemainingSalesKrw,
    projectedMonthSalesKrw,
    platformFeeKrw,
    expectedSettlementKrw,
    projectedSettlementKrw,
    productCostKrw,
    vatNetKrw,
    salesVatKrw,
    purchaseCostVatKrw,
    otherInputVatKrw,
    parcelCount,
    paidShippingKrw,
    actualShippingCostKrw,
    boxCostKrw,
    grossProfitKrw,
    grossProfitRate,
    projectedGrossProfitKrw,
    salesExclShippingKrw,
    netSalesExclShippingKrw,
    profitExclShippingKrw,
    profitRateExclShipping,
    prevMonthTotalSalesKrw:
      prevMonthTotalSalesKrw !== null ? roundNum(prevMonthTotalSalesKrw, 2) : null,
    prevMonthSamePeriodKrw:
      prevMonthSamePeriodKrw !== null ? roundNum(prevMonthSamePeriodKrw, 2) : null,
    prev2MonthTotalSalesKrw:
      prev2MonthTotalSalesKrw !== null ? roundNum(prev2MonthTotalSalesKrw, 2) : null,
    prev2MonthSamePeriodKrw:
      prev2MonthSamePeriodKrw !== null ? roundNum(prev2MonthSamePeriodKrw, 2) : null,
    prevMonthNonSpecialSalesKrw:
      prevMonthNonSpecialSalesKrw !== null ? roundNum(prevMonthNonSpecialSalesKrw, 2) : null,
    projectedNonSpecialSalesKrw:
      projectedNonSpecialSalesKrw !== null ? roundNum(projectedNonSpecialSalesKrw, 2) : null,
    newProductSalesKrw,
    newProductProjectedSalesKrw,
    metadata: {
      sheetCount: sheetNames.length,
      parsedFromExcel: true,
      reportHeaderLabel: strVal(wsReport, 0, 0),
    },
    channels,
    skus,
  }

  return { snapshot, monthlyHistory, sheetNames }
}

/**
 * Extracts SKU contribution & margin rows from `★출고완료DB` + `★원가` + `택배박스 비용 정보`.
 * NEVER reads column F (주문자명) or column S (송장번호) or any PII.
 */
function parseSkuMetricsFromWorkbook(
  wb: XLSX.WorkBook,
  totalActualShippingKrw: number,
  totalBoxCostKrw: number,
): SalesReportSkuRowInput[] {
  const wsOut = findSheet(wb, '★출고완료DB')
  if (!wsOut || !wsOut['!ref']) return []

  // Build box cost map from `택배박스 비용 정보`
  const boxMap = new Map<string, number>()
  const wsBox = findSheet(wb, '택배박스 비용 정보')
  if (wsBox && wsBox['!ref']) {
    const rBox = XLSX.utils.decode_range(wsBox['!ref'])
    for (let r = 1; r <= Math.min(rBox.e.r, 120); r++) {
      const sizeName = strVal(wsBox, r, 1) // B: 박스크기
      const cost = numVal(wsBox, r, 7) // H: 개당 박스 원가
      if (sizeName && cost > 0) boxMap.set(sizeName, cost)
    }
  }

  // Build unit cost fallback map from `★원가`
  const costMap = new Map<string, { name: string; spec: string; unitCost: number }>()
  const wsCost = findSheet(wb, '★원가')
  if (wsCost && wsCost['!ref']) {
    const rCost = XLSX.utils.decode_range(wsCost['!ref'])
    for (let r = 2; r <= rCost.e.r; r++) {
      const sku = strVal(wsCost, r, 0)
      if (!sku) continue
      const name = strVal(wsCost, r, 1)
      const spec = strVal(wsCost, r, 2)
      const unitCost = numVal(wsCost, r, 13) // N: works 신규 원가
      if (unitCost > 0) costMap.set(sku, { name, spec, unitCost })
    }
  }

  interface SkuAcc {
    sku: string
    productName: string
    optionName: string
    quantity: number
    orderCount: number
    salesKrw: number
    platformFeeKrw: number
    productCostKrw: number
    unitCostSum: number
    unitCostWeight: number
    boxCostEstKrw: number
    nonEventSalesKrw: number
  }

  const accMap = new Map<string, SkuAcc>()
  const rOut = XLSX.utils.decode_range(wsOut['!ref'])
  let totalLineCount = 0

  for (let r = 1; r <= rOut.e.r; r++) {
    const status = strVal(wsOut, r, 0) // A: 주문상태
    if (!status) continue
    if (status.includes('취소') || status.includes('반품')) continue

    const sku = strVal(wsOut, r, 22) // W: 사방넷 상품코드
    if (!sku) continue

    const productName = strVal(wsOut, r, 23) || strVal(wsOut, r, 6) || sku // X or G
    const optionName = strVal(wsOut, r, 24) || strVal(wsOut, r, 7) // Y or H
    const qty = Math.max(0, Math.round(numVal(wsOut, r, 25) || numVal(wsOut, r, 8))) // Z or I
    const boxSize = strVal(wsOut, r, 26) // AA: 택배박스 사이즈
    const sales = numVal(wsOut, r, 27) // AB: 총 판매금액
    const fee = numVal(wsOut, r, 30) // AE: 수수료값
    const unitCostCell = numVal(wsOut, r, 31) // AF: 원가
    const totalCostCell = numVal(wsOut, r, 32) // AG: 원가x수량
    const isEvent = strVal(wsOut, r, 36) === '행사매출' // AK

    const fallbackCost = costMap.get(sku)?.unitCost ?? 0
    const unitCost = unitCostCell > 0 ? unitCostCell : fallbackCost
    const lineCost = totalCostCell > 0 ? totalCostCell : unitCost * qty
    const cleanBox = boxSize.replace(/[()]/g, '').trim()
    const lineBoxCost = boxMap.get(cleanBox) ?? lookupLearnedBoxCost(cleanBox)

    totalLineCount++
    let acc = accMap.get(sku)
    if (!acc) {
      acc = {
        sku,
        productName,
        optionName,
        quantity: 0,
        orderCount: 0,
        salesKrw: 0,
        platformFeeKrw: 0,
        productCostKrw: 0,
        unitCostSum: 0,
        unitCostWeight: 0,
        boxCostEstKrw: 0,
        nonEventSalesKrw: 0,
      }
      accMap.set(sku, acc)
    }

    acc.quantity += qty
    acc.orderCount += 1
    acc.salesKrw += sales
    acc.platformFeeKrw += fee
    acc.productCostKrw += lineCost
    if (unitCost > 0 && qty > 0) {
      acc.unitCostSum += unitCost * qty
      acc.unitCostWeight += qty
    }
    acc.boxCostEstKrw += lineBoxCost
    if (!isEvent) acc.nonEventSalesKrw += sales
  }

  // Allocate shipping+box overhead proportionally across active SKUs by order line count
  const avgShippingPerLine =
    totalLineCount > 0 ? (totalActualShippingKrw + totalBoxCostKrw) / totalLineCount : 0
  const totalSalesAll = Array.from(accMap.values()).reduce((sum, item) => sum + item.salesKrw, 0)

  const rows: SalesReportSkuRowInput[] = []
  for (const acc of accMap.values()) {
    const unitCostKrw =
      acc.unitCostWeight > 0
        ? roundNum(acc.unitCostSum / acc.unitCostWeight, 2)
        : (costMap.get(acc.sku)?.unitCost ?? null)
    const shippingAndBoxCostKrw = roundNum(
      avgShippingPerLine > 0 ? acc.orderCount * avgShippingPerLine : acc.boxCostEstKrw,
      2,
    )
    const { netProfitKrw, profitRate, marginAlert } = calculateSkuNetProfit({
      salesKrw: acc.salesKrw,
      platformFeeKrw: acc.platformFeeKrw,
      productCostKrw: acc.productCostKrw,
      shippingAndBoxCostKrw,
    })
    const { contributionShare, contributionGrade } = classifyContributionGrade(
      acc.salesKrw,
      totalSalesAll,
    )

    rows.push({
      sku: acc.sku,
      productName: acc.productName,
      optionName: acc.optionName || null,
      quantity: acc.quantity,
      orderCount: acc.orderCount,
      salesKrw: roundNum(acc.salesKrw, 2),
      platformFeeKrw: roundNum(acc.platformFeeKrw, 2),
      unitCostKrw,
      productCostKrw: roundNum(acc.productCostKrw, 2),
      shippingAndBoxCostKrw,
      netProfitKrw,
      profitRate,
      contributionShare,
      contributionGrade,
      marginAlert,
      isNewProduct: false,
    })
  }

  rows.sort((a, b) => b.salesKrw - a.salesKrw)
  return rows
}

/**
 * Parses `(참고)월별 매출` sheet into monthly history records (default from `2025-01` onward).
 */
export function parseMonthlyHistorySheet(
  wb: XLSX.WorkBook,
  minMonth = '2025-01',
): SalesReportMonthlyHistoryInput[] {
  const ws = findSheet(wb, '(참고)월별 매출')
  if (!ws || !ws['!ref']) return []

  const range = XLSX.utils.decode_range(ws['!ref'])
  // Locate summary rows by label in column A
  let b2bRow = -1
  let specialRow = -1
  let b2cRow = -1
  let shipRow = -1
  let totalRow = -1

  for (let r = 1; r <= Math.min(range.e.r, 95); r++) {
    const label = strVal(ws, r, 0)
    if (label === '도매 합계') b2bRow = r
    else if (label === '특수몰 합계') specialRow = r
    else if (label === '소매 합계') b2cRow = r
    else if (label === '배송비') shipRow = r
    else if (label === '매출 총계') totalRow = r
  }

  if (totalRow < 0) return []

  const history: SalesReportMonthlyHistoryInput[] = []
  for (let c = 7; c <= range.e.c; c++) {
    const iso = excelSerialToIsoDate(ws[XLSX.utils.encode_cell({ r: 0, c })]?.v)
    if (!iso) continue
    const reportMonth = iso.slice(0, 7)
    if (reportMonth < minMonth) continue

    const b2bSalesKrw = b2bRow >= 0 ? roundNum(numVal(ws, b2bRow, c), 2) : 0
    const specialSalesKrw = specialRow >= 0 ? roundNum(numVal(ws, specialRow, c), 2) : 0
    const b2cSalesKrw = b2cRow >= 0 ? roundNum(numVal(ws, b2cRow, c), 2) : 0
    const shippingSalesKrw = shipRow >= 0 ? roundNum(numVal(ws, shipRow, c), 2) : 0
    const totalSalesKrw = roundNum(numVal(ws, totalRow, c), 2)

    if (totalSalesKrw <= 0 && b2bSalesKrw <= 0 && b2cSalesKrw <= 0) continue

    history.push({
      reportMonth,
      b2bSalesKrw,
      specialSalesKrw,
      b2cSalesKrw,
      shippingSalesKrw,
      totalSalesKrw,
      source: 'excel_history',
      channelBreakdown: {},
    })
  }

  history.sort((a, b) => a.reportMonth.localeCompare(b.reportMonth))
  return history
}
