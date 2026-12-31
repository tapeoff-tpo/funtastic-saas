import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import {
  calculateChannelRowMetrics,
  calculateTopKpiProjections,
  classifyChannelShippingAlert,
  classifyContributionGrade,
  computeEntityBreakdown,
  computeGroupSubtotalsAndTotal,
  computeShippingPnlMetrics,
  getChannelShippingAlerts,
  normalizeOrderIdForDedupe,
  normalizeOwnerEntity,
} from './sales-report-formulas'
import { parseSalesReportWorkbook } from './sales-report-parser'
import { buildLiveSalesReportFromOrders } from './sales-report-live'
import type { SalesReportChannelRowInput } from './sales-report-types'

describe('sales-report 19-sheet Excel formula parity', () => {
  it('reproduces 12/25 Excel R10 (펀타스틱 B2B) to the won', () => {
    const res = calculateChannelRowMetrics({
      siteName: '펀타스틱 B2B',
      mallName: '펀타스틱 B2B',
      generalSalesKrw: 41_643_506,
      alwaysEventSalesKrw: 0,
      eventSalesKrw: 0,
      paidShippingKrw: 8_715_000,
      feeRate: 0.04,
      platformFeeKrw: 2_014_340.24,
      productCostKrw: 24_934_425,
      parcelCount: 2876,
      actualShippingCostKrw: 5_696_700,
      boxCostKrw: 231_424.9021,
      progressDays: 25,
      monthTotalDays: 31,
    })

    expect(res.confirmedSalesKrw).toBe(50_358_506)
    expect(res.expectedRemainingSalesKrw).toBeCloseTo(12_086_041.44, 2)
    expect(res.projectedMonthSalesKrw).toBeCloseTo(62_444_547.44, 2)
    expect(res.expectedSettlementKrw).toBeCloseTo(48_344_165.76, 2)
    expect(res.otherInputVatKrw).toBeCloseTo(722_042.2856, 2)
    expect(res.purchaseCostVatKrw).toBeCloseTo(2_266_765.9091, 2)
    expect(res.salesVatKrw).toBeCloseTo(4_578_046, 2)
    expect(res.vatNetKrw).toBeCloseTo(2_311_280.0909, 2)
    expect(res.grossProfitKrw).toBeCloseTo(15_892_378.0526, 1)
    expect(res.grossProfitRate).toBeCloseTo(0.3156, 4)
    expect(res.netSalesExclShippingKrw).toBeCloseTo(39_629_165.76, 2)
    expect(res.profitExclShippingKrw).toBeCloseTo(11_092_089.3273, 2)
    expect(res.profitRateExclShipping).toBeCloseTo(0.2664, 4)
  })

  it('reproduces 12/25 Excel R21 (쿠팡 로켓배송(신)) special projection exemption & VAT profit', () => {
    const res = calculateChannelRowMetrics({
      siteName: '쿠팡 로켓배송(신)',
      mallName: '쿠팡 로켓배송(신)',
      generalSalesKrw: 26_280_956,
      alwaysEventSalesKrw: 0,
      eventSalesKrw: 0,
      paidShippingKrw: 0,
      feeRate: 0,
      platformFeeKrw: 0,
      productCostKrw: 16_806_160,
      parcelCount: 0,
      actualShippingCostKrw: 916_650,
      boxCostKrw: 0,
      progressDays: 25,
      monthTotalDays: 31,
    })

    // Special mall must NOT linearly extrapolate remaining days
    expect(res.expectedRemainingSalesKrw).toBe(0)
    expect(res.projectedMonthSalesKrw).toBe(26_280_956)
    expect(res.grossProfitKrw).toBeCloseTo(7_780_132.7273, 1)
    expect(res.grossProfitRate).toBeCloseTo(0.296, 4)
    expect(res.profitExclShippingKrw).toBeCloseTo(7_085_618.1818, 1)
    expect(res.profitRateExclShipping).toBeCloseTo(0.2696, 4)
  })

  it('reproduces 12/25 Excel R65 (토스쇼핑) special VAT formula', () => {
    const res = calculateChannelRowMetrics({
      siteName: '토스쇼핑',
      mallName: '토스쇼핑',
      generalSalesKrw: 3_298_155,
      alwaysEventSalesKrw: 0,
      eventSalesKrw: 0,
      paidShippingKrw: 1_103_000,
      feeRate: 0.08,
      platformFeeKrw: 1_239_745.4,
      productCostKrw: 1_513_684,
      parcelCount: 370,
      actualShippingCostKrw: 708_200,
      boxCostKrw: 14_979.437,
      progressDays: 25,
      monthTotalDays: 31,
    })

    expect(res.confirmedSalesKrw).toBe(4_401_155)
    expect(res.purchaseCostVatKrw).toBeCloseTo(137_607.6364, 2)
    expect(res.salesVatKrw).toBeCloseTo(149_793.2364, 2)
    expect(res.vatNetKrw).toBeCloseTo(287_400.8727, 2)
    expect(res.grossProfitKrw).toBeCloseTo(637_145.2903, 1)
    expect(res.grossProfitRate).toBeCloseTo(0.1448, 4)
    expect(res.profitExclShippingKrw).toBeCloseTo(357_597.4545, 1)
    expect(res.profitRateExclShipping).toBeCloseTo(0.1084, 4)
  })

  it('excludes 떠리몰 from B2C Sub Total & matches 11/30 full-month KPI projections', () => {
    const makeRow = (
      overrides: Partial<SalesReportChannelRowInput>,
    ): SalesReportChannelRowInput => ({
      rowOrder: 0,
      channelGroup: 'B2B',
      salesTypeLabel: 'B2B',
      siteName: '펀타스틱 B2B',
      generalSalesKrw: 0,
      alwaysEventSalesKrw: 0,
      eventSalesKrw: 0,
      paidShippingKrw: 0,
      confirmedSalesKrw: 0,
      expectedRemainingSalesKrw: 0,
      projectedMonthSalesKrw: 0,
      feeRate: 0,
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
      otherInputVatKrw: 0,
      purchaseCostVatKrw: 0,
      salesVatKrw: 0,
      ...overrides,
    })

    // 11/30 exact group totals + excluded 떠리몰 row
    const rows: SalesReportChannelRowInput[] = [
      makeRow({
        rowOrder: 0,
        channelGroup: 'B2B',
        siteName: 'B2B합계',
        generalSalesKrw: 97_605_271,
        paidShippingKrw: 19_189_848,
        confirmedSalesKrw: 116_795_119,
        projectedMonthSalesKrw: 116_795_119,
        platformFeeKrw: 6_192_959.15,
        expectedSettlementKrw: 110_602_159.85,
        productCostKrw: 56_937_647,
        grossProfitKrw: 37_390_519.6699,
        profitExclShippingKrw: 26_164_454.6818,
      }),
      makeRow({
        rowOrder: 1,
        channelGroup: 'SPECIAL',
        salesTypeLabel: '특수몰',
        siteName: '특수몰합계',
        generalSalesKrw: 37_947_035,
        confirmedSalesKrw: 37_947_035,
        projectedMonthSalesKrw: 37_947_035,
        expectedSettlementKrw: 37_947_035,
        productCostKrw: 24_578_928,
        grossProfitKrw: 11_378_751.8182,
        profitExclShippingKrw: 9_918_376.5455,
      }),
      makeRow({
        rowOrder: 2,
        channelGroup: 'B2C',
        salesTypeLabel: '입점몰',
        siteName: 'B2C합계',
        generalSalesKrw: 44_550_431,
        paidShippingKrw: 5_136_446,
        confirmedSalesKrw: 49_686_877,
        projectedMonthSalesKrw: 49_686_877,
        platformFeeKrw: 8_966_375.84,
        expectedSettlementKrw: 40_720_501.16,
        productCostKrw: 19_545_641,
        grossProfitKrw: 14_103_422.2514,
        profitExclShippingKrw: 12_803_500.0545,
      }),
      makeRow({
        rowOrder: 3,
        channelGroup: 'B2C',
        salesTypeLabel: '입점몰',
        siteName: '떠리몰',
        excludedFromSubtotal: true,
        generalSalesKrw: 80_300,
        confirmedSalesKrw: 80_300,
        projectedMonthSalesKrw: 80_300,
        grossProfitKrw: 23_548.97,
      }),
    ]

    const { groupSubtotals, grandTotal } = computeGroupSubtotalsAndTotal(rows)
    expect(groupSubtotals.B2C.confirmedSalesKrw).toBe(49_686_877) // 떠리몰 excluded!
    expect(grandTotal.confirmedSalesKrw).toBe(204_429_031)
    expect(grandTotal.expectedSettlementKrw).toBeCloseTo(189_269_696.01, 2)
    expect(grandTotal.grossProfitKrw).toBeCloseTo(62_872_693.7395, 2)
    expect(grandTotal.grossProfitRate).toBeCloseTo(0.3076, 4)
    expect(grandTotal.profitExclShippingKrw).toBeCloseTo(48_886_331.2818, 2)
    expect(grandTotal.profitRateExclShipping).toBeCloseTo(0.2714, 4)

    const kpi = calculateTopKpiProjections({
      progressDays: 30,
      monthTotalDays: 30,
      coupangRocketRoundsDone: 9,
      coupangRocketRoundsTotal: 9,
      confirmedSalesKrw: grandTotal.confirmedSalesKrw,
      projectedMonthSalesKrw: grandTotal.projectedMonthSalesKrw,
      expectedSettlementKrw: grandTotal.expectedSettlementKrw,
      grossProfitKrw: grandTotal.grossProfitKrw,
      specialProjectedMonthSalesKrw: groupSubtotals.SPECIAL.projectedMonthSalesKrw,
      prevMonthTotalSalesKrw: 194_931_202,
      prev2MonthTotalSalesKrw: 244_721_160,
    })

    expect(kpi.generalProgressRate).toBe(1)
    expect(kpi.coupangProgressRate).toBe(1)
    expect(kpi.projectedNonSpecialSalesKrw).toBe(166_481_996)
  })

  it('classifies 매출기여도 계산기 S/A/B/C/D/F grades accurately', () => {
    const total = 100_000_000
    expect(classifyContributionGrade(400_000, total).contributionGrade).toBe('S') // 0.004 >= 0.0038
    expect(classifyContributionGrade(250_000, total).contributionGrade).toBe('A') // 0.0025 >= 0.00191
    expect(classifyContributionGrade(150_000, total).contributionGrade).toBe('B') // 0.0015 >= 0.00121
    expect(classifyContributionGrade(80_000, total).contributionGrade).toBe('C') // 0.0008 >= 0.00066
    expect(classifyContributionGrade(10_000, total).contributionGrade).toBe('D') // 0.0001 > 0
    expect(classifyContributionGrade(0, total).contributionGrade).toBe('F')
  })

  it('normalizes Domeggook OR-prefixed order IDs and deduplicates/excludes cancellations in live aggregation', () => {
    expect(normalizeOrderIdForDedupe('OR77983175')).toBe('77983175')
    expect(normalizeOrderIdForDedupe('ORD-20261227-0052')).toBe('ORD-20261227-0052')

    const costMap = new Map([
      ['102257-0001', { unitCostKrw: 1800, basePriceKrw: 4500 }],
    ])

    const { snapshot, stats } = buildLiveSalesReportFromOrders({
      reportMonth: '2026-12',
      periodStart: '2026-12-26',
      periodEnd: '2026-12-31',
      asOfDate: '2026-12-31',
      costBySku: costMap,
      orders: [
        {
          id: 'o1',
          marketplaceId: 'domeggook',
          marketplaceOrderId: '77983175',
          status: 'shipped',
          orderedAt: '2026-12-28T05:00:00Z',
          totalAmount: 9000,
          shippingFee: 2500,
          shipmentCount: 1,
          items: [{ sku: '102257-0001', productName: '쌀통 2kg', optionName: '2kg', quantity: 2, unitPrice: 4500 }],
        },
        // Duplicate with OR prefix must be deduped!
        {
          id: 'o2',
          marketplaceId: 'domeggook',
          marketplaceOrderId: 'OR77983175',
          status: 'shipped',
          orderedAt: '2026-12-28T05:00:00Z',
          totalAmount: 9000,
          shippingFee: 2500,
          shipmentCount: 1,
          items: [{ sku: '102257-0001', productName: '쌀통 2kg', optionName: '2kg', quantity: 2, unitPrice: 4500 }],
        },
        // Cancelled order must be excluded!
        {
          id: 'o3',
          marketplaceId: 'domeggook',
          marketplaceOrderId: '77983999',
          status: 'cancelled',
          orderedAt: '2026-12-29T05:00:00Z',
          totalAmount: 50000,
          shippingFee: 2500,
          shipmentCount: 1,
          items: [{ sku: '102257-0001', productName: '쌀통 2kg', optionName: '2kg', quantity: 10, unitPrice: 5000 }],
        },
        // Zero-amount Coupang order recovered from basePrice
        {
          id: 'o4',
          marketplaceId: 'coupang',
          marketplaceOrderId: '9105269046064',
          status: 'shipped',
          orderedAt: '2026-12-29T06:00:00Z',
          totalAmount: 0,
          shippingFee: 3000,
          shipmentCount: 1,
          items: [{ sku: '102257-0001', productName: '쌀통 2kg', optionName: '2kg', quantity: 2, unitPrice: 0 }],
        },
      ],
    })

    expect(stats.excludedCancelled).toBe(1)
    expect(stats.dedupedDuplicates).toBe(1)
    expect(stats.includedOrders).toBe(2)
    expect(stats.zeroAmountRecoveredOrders).toBe(1)
    // 9000+2500 (domeggook) + 9000+3000 (coupang recovered) = 23500
    expect(snapshot.confirmedSalesKrw).toBe(23_500)
    expect(snapshot.skus).toHaveLength(1)
    expect(snapshot.skus[0].quantity).toBe(4)
  })

  it('parses a synthetic (보고) Excel workbook without ever touching customer PII columns', () => {
    const wb = XLSX.utils.book_new()

    // Minimal `매출보고` sheet
    const reportRows: unknown[][] = Array.from({ length: 16 }, () => Array(41).fill(''))
    reportRows[0][0] = '12월 25일 기준 매출자료'
    reportRows[1][17] = 46387 // 2026-12-31
    reportRows[1][18] = 46381 // 2026-12-25
    reportRows[1][19] = 25 / 31
    reportRows[2][17] = 9
    reportRows[2][18] = 7
    reportRows[2][19] = 7 / 9
    reportRows[2][4] = 204_365_471 // prev month
    // Row 9 (idx 8): B2B row
    reportRows[8][0] = 'B2B'
    reportRows[8][1] = '펀타스틱 B2B'
    reportRows[8][2] = 10_000_000
    reportRows[8][5] = 1_000_000
    reportRows[8][6] = 11_000_000
    reportRows[8][8] = 13_640_000
    reportRows[8][9] = 0.04
    reportRows[8][10] = 440_000
    reportRows[8][11] = 10_560_000
    reportRows[8][12] = 5_000_000
    reportRows[8][14] = 500
    reportRows[8][15] = 1_000_000
    reportRows[8][16] = 50_000
    reportRows[8][17] = 4_100_000
    reportRows[8][18] = 4_100_000 / 11_000_000
    reportRows[8][37] = '펀타스틱 B2B'
    reportRows[8][38] = 'admin'
    // Sub Total 1 (B2B)
    reportRows[9][1] = 'Sub Total'
    // Sub Total 2 (SPECIAL)
    reportRows[10][1] = 'Sub Total'
    // Sub Total 3 (B2C)
    reportRows[11][1] = 'Sub Total'
    // Sub Total 4 (Grand Total)
    reportRows[12][1] = 'Sub Total'
    reportRows[12][5] = 1_000_000
    reportRows[12][6] = 11_000_000
    reportRows[12][10] = 440_000
    reportRows[12][11] = 10_560_000
    reportRows[12][12] = 5_000_000
    reportRows[12][14] = 500
    reportRows[12][15] = 1_000_000
    reportRows[12][16] = 50_000
    reportRows[12][17] = 4_100_000
    reportRows[12][18] = 4_100_000 / 11_000_000

    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(reportRows), '매출보고')

    // Minimal `★출고완료DB` with PII in col F (idx 5) & col S (idx 18) that must NOT appear in output
    const outHeader = Array(38).fill('')
    outHeader[0] = '주문상태'
    outHeader[5] = '주문자명'
    outHeader[18] = '송장번호'
    outHeader[22] = '사방넷 상품코드'
    outHeader[23] = '사방넷 상품명'
    const outRow = Array(38).fill('')
    outRow[0] = '출고완료'
    outRow[1] = '펀타스틱 B2B'
    outRow[5] = '홍길동_SECRET_PII'
    outRow[18] = '601999999999'
    outRow[22] = '112226-0001'
    outRow[23] = '테스트 상품'
    outRow[24] = '화이트'
    outRow[25] = 10
    outRow[26] = '5호'
    outRow[27] = 100_000
    outRow[30] = 4_000
    outRow[31] = 4_000
    outRow[32] = 40_000
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([outHeader, outRow]), '★출고완료DB')

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    const parsed = parseSalesReportWorkbook(buf, {
      sourceFilename: '(보고) 2026.12.01_2026.12.25.xlsx',
    })

    expect(parsed.snapshot.reportMonth).toBe('2026-12')
    expect(parsed.snapshot.confirmedSalesKrw).toBe(11_000_000)
    expect(parsed.snapshot.skus).toHaveLength(1)
    expect(parsed.snapshot.skus[0].sku).toBe('112226-0001')
    expect(JSON.stringify(parsed)).not.toContain('홍길동_SECRET_PII')
    expect(JSON.stringify(parsed)).not.toContain('601999999999')
  })

  it('splits Tapeoff vs Belload with 0-won discrepancy across all additive metrics', () => {
    const baseRow = (
      overrides: Partial<SalesReportChannelRowInput>,
    ): SalesReportChannelRowInput => ({
      rowOrder: 0,
      channelGroup: 'B2C',
      salesTypeLabel: '입점몰',
      siteName: '테스트',
      generalSalesKrw: 0,
      alwaysEventSalesKrw: 0,
      eventSalesKrw: 0,
      paidShippingKrw: 0,
      confirmedSalesKrw: 0,
      expectedRemainingSalesKrw: 0,
      projectedMonthSalesKrw: 0,
      feeRate: 0,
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
      otherInputVatKrw: 0,
      purchaseCostVatKrw: 0,
      salesVatKrw: 0,
      ...overrides,
    })

    const channels: SalesReportChannelRowInput[] = [
      baseRow({
        rowOrder: 0,
        channelGroup: 'B2B',
        salesTypeLabel: 'B2B',
        siteName: '펀타스틱 B2B',
        ownerEntity: '테이포프',
        generalSalesKrw: 50_000_000,
        paidShippingKrw: 9_000_000,
        confirmedSalesKrw: 59_000_000,
        platformFeeKrw: 2_360_000,
        expectedSettlementKrw: 56_640_000,
        productCostKrw: 28_000_000,
        parcelCount: 3000,
        actualShippingCostKrw: 5_850_000,
        boxCostKrw: 240_000,
        vatNetKrw: 2_818_182,
        grossProfitKrw: 19_500_000,
        grossProfitRate: 19_500_000 / 59_000_000,
        profitExclShippingKrw: 15_000_000,
        profitRateExclShipping: 15_000_000 / 50_000_000,
      }),
      baseRow({
        rowOrder: 1,
        channelGroup: 'B2C',
        salesTypeLabel: '입점몰',
        siteName: '쿠팡',
        ownerEntity: '벨로드',
        generalSalesKrw: 4_000_000,
        paidShippingKrw: 300_000,
        confirmedSalesKrw: 4_300_000,
        platformFeeKrw: 473_000,
        expectedSettlementKrw: 3_827_000,
        productCostKrw: 1_800_000,
        parcelCount: 220,
        actualShippingCostKrw: 429_000,
        boxCostKrw: 17_600,
        vatNetKrw: 227_273,
        grossProfitKrw: 1_410_000,
        grossProfitRate: 1_410_000 / 4_300_000,
        profitExclShippingKrw: 1_200_000,
        profitRateExclShipping: 1_200_000 / 4_000_000,
      }),
      baseRow({
        rowOrder: 2,
        channelGroup: 'B2C',
        salesTypeLabel: '입점몰',
        siteName: '스마트스토어_생활살림',
        ownerEntity: '벨로드',
        generalSalesKrw: 6_000_000,
        paidShippingKrw: 700_000,
        confirmedSalesKrw: 6_700_000,
        platformFeeKrw: 402_000,
        expectedSettlementKrw: 6_298_000,
        productCostKrw: 2_600_000,
        parcelCount: 310,
        actualShippingCostKrw: 604_500,
        boxCostKrw: 24_800,
        vatNetKrw: 372_727,
        grossProfitKrw: 2_780_000,
        grossProfitRate: 2_780_000 / 6_700_000,
        profitExclShippingKrw: 2_200_000,
        profitRateExclShipping: 2_200_000 / 6_000_000,
      }),
    ]

    // `쿠팡` with ownerEntity='벨로드' must classify as belload even though siteName does not say 벨로드
    expect(normalizeOwnerEntity(channels[1])).toBe('belload')
    expect(normalizeOwnerEntity({ siteName: '벨로드 스마트스토어' })).toBe('belload')
    expect(normalizeOwnerEntity(channels[0])).toBe('tapeoff')

    const breakdown = computeEntityBreakdown(channels)
    expect(breakdown.tapeoff.confirmedSalesKrw + breakdown.belload.confirmedSalesKrw).toBe(
      breakdown.all.confirmedSalesKrw,
    )
    expect(breakdown.tapeoff.expectedSettlementKrw + breakdown.belload.expectedSettlementKrw).toBe(
      breakdown.all.expectedSettlementKrw,
    )
    expect(breakdown.tapeoff.productCostKrw + breakdown.belload.productCostKrw).toBe(
      breakdown.all.productCostKrw,
    )
    expect(breakdown.tapeoff.actualShippingCostKrw + breakdown.belload.actualShippingCostKrw).toBe(
      breakdown.all.actualShippingCostKrw,
    )
    expect(breakdown.tapeoff.boxCostKrw + breakdown.belload.boxCostKrw).toBe(
      breakdown.all.boxCostKrw,
    )
    expect(breakdown.tapeoff.vatNetKrw + breakdown.belload.vatNetKrw).toBe(
      breakdown.all.vatNetKrw,
    )
    expect(breakdown.tapeoff.netShippingPnlKrw + breakdown.belload.netShippingPnlKrw).toBe(
      breakdown.all.netShippingPnlKrw,
    )
    expect(breakdown.tapeoff.grossProfitKrw + breakdown.belload.grossProfitKrw).toBe(
      breakdown.all.grossProfitKrw,
    )
    expect(breakdown.tapeoff.profitExclShippingKrw + breakdown.belload.profitExclShippingKrw).toBe(
      breakdown.all.profitExclShippingKrw,
    )
    expect(breakdown.belload.activeChannelCount).toBe(2)
    expect(breakdown.tapeoff.activeChannelCount).toBe(1)
  })

  it('computes Shipping P&L Bridge and classifies center-inbound vs free-shipping erosion (>=10%) alerts', () => {
    const metrics = computeShippingPnlMetrics({
      generalSalesKrw: 100_000_000,
      alwaysEventSalesKrw: 0,
      eventSalesKrw: 0,
      paidShippingKrw: 15_000_000,
      confirmedSalesKrw: 115_000_000,
      parcelCount: 5000,
      actualShippingCostKrw: 10_000_000,
      boxCostKrw: 500_000,
      grossProfitRate: 0.34,
      profitRateExclShipping: 0.31,
    })

    // 15,000,000 - 10,000,000 - 500,000 = +4,500,000
    expect(metrics.netShippingPnlKrw).toBe(4_500_000)
    expect(metrics.totalLogisticsCostKrw).toBe(10_500_000)
    expect(metrics.avgShippingCostPerParcelKrw).toBe(2000)
    expect(metrics.avgNetShippingPerParcelKrw).toBe(900)
    expect(metrics.shippingErosionRate).toBe(0)
    expect(metrics.marginDiffPctPoints).toBe(3)

    const rocketRow: SalesReportChannelRowInput = {
      rowOrder: 0,
      channelGroup: 'SPECIAL',
      salesTypeLabel: '특수몰',
      siteName: '쿠팡 로켓배송(신)',
      ownerEntity: '테이포프',
      generalSalesKrw: 31_380_420,
      alwaysEventSalesKrw: 0,
      eventSalesKrw: 0,
      paidShippingKrw: 0,
      confirmedSalesKrw: 31_380_420,
      expectedRemainingSalesKrw: 0,
      projectedMonthSalesKrw: 31_380_420,
      feeRate: 0,
      platformFeeKrw: 0,
      expectedSettlementKrw: 31_380_420,
      productCostKrw: 20_000_000,
      vatNetKrw: 1_000_000,
      parcelCount: 0,
      actualShippingCostKrw: 1_094_514,
      boxCostKrw: 0,
      grossProfitKrw: 9_360_000,
      grossProfitRate: 0.2983,
      netSalesExclShippingKrw: 31_380_420,
      profitExclShippingKrw: 8_538_000,
      profitRateExclShipping: 0.2721,
      otherInputVatKrw: 0,
      purchaseCostVatKrw: 0,
      salesVatKrw: 0,
    }

    const ablyRow: SalesReportChannelRowInput = {
      ...rocketRow,
      rowOrder: 1,
      channelGroup: 'B2C',
      salesTypeLabel: '입점몰',
      siteName: '에이블리',
      generalSalesKrw: 2_668_948,
      confirmedSalesKrw: 2_668_948,
      actualShippingCostKrw: 570_000,
      boxCostKrw: 29_387,
      grossProfitRate: 0.3211,
      profitRateExclShipping: 0.5019,
    }

    const surplusRow: SalesReportChannelRowInput = {
      ...rocketRow,
      rowOrder: 2,
      channelGroup: 'B2B',
      salesTypeLabel: 'B2B',
      siteName: '펀타스틱 B2B',
      generalSalesKrw: 50_000_000,
      paidShippingKrw: 9_000_000,
      confirmedSalesKrw: 59_000_000,
      actualShippingCostKrw: 6_000_000,
      boxCostKrw: 250_000,
    }

    expect(classifyChannelShippingAlert(rocketRow).alertType).toBe('center_inbound')
    const ablyAlert = classifyChannelShippingAlert(ablyRow)
    expect(ablyAlert.alertType).toBe('free_shipping_erosion')
    expect(ablyAlert.erosionRate).toBeCloseTo(0.2246, 3)
    expect(ablyAlert.actionHint).toContain('객단가 상향')
    expect(classifyChannelShippingAlert(surplusRow).alertType).toBe('none')

    const alerts = getChannelShippingAlerts([surplusRow, ablyRow, rocketRow])
    expect(alerts).toHaveLength(2)
    expect(alerts[0].siteName).toBe('쿠팡 로켓배송(신)') // worst deficit first
    expect(alerts[1].siteName).toBe('에이블리')
  })
})
