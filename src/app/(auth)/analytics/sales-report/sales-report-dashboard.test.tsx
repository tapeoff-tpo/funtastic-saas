// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SalesReportDashboard } from './sales-report-dashboard'
import type { SalesReportDetailResponse } from '@/lib/analytics/sales-report-types'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function makeFixture(): SalesReportDetailResponse {
  return {
    snapshot: {
      id: 'snap-1',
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
      coupangRocketRoundsTotal: 9,
      coupangRocketRoundsDone: 7,
      coupangProgressRate: 7 / 9,
      isDefault: true,
      sourceFilename: '(보고) 2026.12.01_2026.12.25.xlsx',
      confirmedSalesKrw: 196_500_000,
      expectedRemainingSalesKrw: 0,
      projectedMonthSalesKrw: 196_500_000,
      platformFeeKrw: 14_200_000,
      expectedSettlementKrw: 182_300_000,
      projectedSettlementKrw: 182_300_000,
      productCostKrw: 94_000_000,
      vatNetKrw: 9_100_000,
      salesVatKrw: 17_863_636,
      purchaseCostVatKrw: 8_545_454,
      otherInputVatKrw: 2_800_000,
      parcelCount: 8400,
      paidShippingKrw: 23_100_000,
      actualShippingCostKrw: 17_800_000,
      boxCostKrw: 680_000,
      grossProfitKrw: 62_800_000,
      grossProfitRate: 0.3196,
      projectedGrossProfitKrw: 62_800_000,
      salesExclShippingKrw: 173_400_000,
      netSalesExclShippingKrw: 159_200_000,
      profitExclShippingKrw: 50_727_273,
      profitRateExclShipping: 0.2925,
      prevMonthTotalSalesKrw: 204_365_471,
      prevMonthSamePeriodKrw: 204_365_471,
      prev2MonthTotalSalesKrw: 194_931_202,
      prev2MonthSamePeriodKrw: 194_931_202,
      prevMonthNonSpecialSalesKrw: 166_418_436,
      projectedNonSpecialSalesKrw: 165_316_544,
      newProductSalesKrw: 0,
      newProductProjectedSalesKrw: 0,
      metadata: {
        combinedDelta: {
          baseConfirmedSalesKrw: 172_125_244,
          addedConfirmedSalesKrw: 24_374_756,
          addedGrossProfitKrw: 7_748_877,
          saasOrdersCount: 1323,
          nasOnlyOrdersCount: 410,
          dedupedCount: 1211,
          cancelledExcludedCount: 77,
        },
      },
      updatedAt: '2026-12-31T04:00:00.000Z',
    },
    availableSnapshotsForMonth: [
      {
        id: 'snap-1',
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
        coupangRocketRoundsTotal: 9,
        coupangRocketRoundsDone: 7,
        coupangProgressRate: 7 / 9,
        isDefault: true,
        sourceFilename: null,
        confirmedSalesKrw: 196_500_000,
        expectedRemainingSalesKrw: 0,
        projectedMonthSalesKrw: 196_500_000,
        platformFeeKrw: 14_200_000,
        expectedSettlementKrw: 182_300_000,
        projectedSettlementKrw: 182_300_000,
        productCostKrw: 94_000_000,
        vatNetKrw: 9_100_000,
        salesVatKrw: 17_863_636,
        purchaseCostVatKrw: 8_545_454,
        otherInputVatKrw: 2_800_000,
        parcelCount: 8400,
        paidShippingKrw: 23_100_000,
        actualShippingCostKrw: 17_800_000,
        boxCostKrw: 680_000,
        grossProfitKrw: 62_800_000,
        grossProfitRate: 0.3196,
        projectedGrossProfitKrw: 62_800_000,
        salesExclShippingKrw: 173_400_000,
        netSalesExclShippingKrw: 159_200_000,
        profitExclShippingKrw: 50_727_273,
        profitRateExclShipping: 0.2925,
        prevMonthTotalSalesKrw: 204_365_471,
        prevMonthSamePeriodKrw: 204_365_471,
        prev2MonthTotalSalesKrw: 194_931_202,
        prev2MonthSamePeriodKrw: 194_931_202,
        prevMonthNonSpecialSalesKrw: 166_418_436,
        projectedNonSpecialSalesKrw: 165_316_544,
        newProductSalesKrw: 0,
        newProductProjectedSalesKrw: 0,
        metadata: {},
        updatedAt: '2026-12-31T04:00:00.000Z',
      },
      {
        id: 'snap-2',
        reportMonth: '2026-12',
        snapshotKey: '2026-12-25_excel',
        snapshotType: 'excel_report',
        title: '2026년 12월 확정 보고본 (12/01~12/25 엑셀)',
        periodStart: '2026-12-01',
        periodEnd: '2026-12-25',
        asOfDate: '2026-12-25',
        monthTotalDays: 31,
        progressDays: 25,
        generalProgressRate: 25 / 31,
        coupangRocketRoundsTotal: 9,
        coupangRocketRoundsDone: 7,
        coupangProgressRate: 7 / 9,
        isDefault: false,
        sourceFilename: '(보고) 2026.12.01_2026.12.25.xlsx',
        confirmedSalesKrw: 172_125_244,
        expectedRemainingSalesKrw: 33_826_029,
        projectedMonthSalesKrw: 205_951_273,
        platformFeeKrw: 12_655_953,
        expectedSettlementKrw: 159_469_291,
        projectedSettlementKrw: 190_808_173,
        productCostKrw: 82_479_157,
        vatNetKrw: 8_182_095,
        salesVatKrw: 15_404_738,
        purchaseCostVatKrw: 7_492_877,
        otherInputVatKrw: 2_447_621,
        parcelCount: 7345,
        paidShippingKrw: 20_483_046,
        actualShippingCostKrw: 15_609_600,
        boxCostKrw: 592_309,
        grossProfitKrw: 55_051_123,
        grossProfitRate: 0.3198,
        projectedGrossProfitKrw: 65_869_762,
        salesExclShippingKrw: 151_642_198,
        netSalesExclShippingKrw: 138_986_245,
        profitExclShippingKrw: 43_871_974,
        profitRateExclShipping: 0.2893,
        prevMonthTotalSalesKrw: 204_365_471,
        prevMonthSamePeriodKrw: 164_810_864,
        prev2MonthTotalSalesKrw: 194_931_202,
        prev2MonthSamePeriodKrw: 157_202_582,
        prevMonthNonSpecialSalesKrw: 166_418_436,
        projectedNonSpecialSalesKrw: 174_767_817,
        newProductSalesKrw: 0,
        newProductProjectedSalesKrw: 0,
        metadata: {},
        updatedAt: '2026-12-31T04:00:00.000Z',
      },
    ],
    availableMonths: ['2026-12', '2026-11'],
    groupSubtotals: {
      B2B: {
        group: 'B2B',
        label: 'B2B 도매',
        generalSalesKrw: 98_000_000,
        alwaysEventSalesKrw: 0,
        eventSalesKrw: 0,
        paidShippingKrw: 17_000_000,
        confirmedSalesKrw: 115_000_000,
        expectedRemainingSalesKrw: 0,
        projectedMonthSalesKrw: 115_000_000,
        platformFeeKrw: 6_000_000,
        expectedSettlementKrw: 109_000_000,
        productCostKrw: 56_000_000,
        vatNetKrw: 5_000_000,
        parcelCount: 5900,
        actualShippingCostKrw: 11_800_000,
        boxCostKrw: 450_000,
        grossProfitKrw: 36_000_000,
        grossProfitRate: 0.313,
        netSalesExclShippingKrw: 92_000_000,
        profitExclShippingKrw: 27_600_000,
        profitRateExclShipping: 0.2816,
        salesShare: 0.585,
        profitShare: 0.573,
        orderCount: 5900,
      },
      SPECIAL: {
        group: 'SPECIAL',
        label: '특수몰',
        generalSalesKrw: 31_183_456,
        alwaysEventSalesKrw: 0,
        eventSalesKrw: 0,
        paidShippingKrw: 0,
        confirmedSalesKrw: 31_183_456,
        expectedRemainingSalesKrw: 0,
        projectedMonthSalesKrw: 31_183_456,
        platformFeeKrw: 0,
        expectedSettlementKrw: 31_183_456,
        productCostKrw: 17_144_520,
        vatNetKrw: 1_276_267,
        parcelCount: 0,
        actualShippingCostKrw: 916_650,
        boxCostKrw: 0,
        grossProfitKrw: 11_929_351,
        grossProfitRate: 0.3826,
        netSalesExclShippingKrw: 31_183_456,
        profitExclShippingKrw: 11_204_076,
        profitRateExclShipping: 0.3593,
        salesShare: 0.159,
        profitShare: 0.19,
        orderCount: 0,
      },
      B2C: {
        group: 'B2C',
        label: 'B2C 오픈마켓·종합몰',
        generalSalesKrw: 44_216_544,
        alwaysEventSalesKrw: 0,
        eventSalesKrw: 0,
        paidShippingKrw: 6_100_000,
        confirmedSalesKrw: 50_316_544,
        expectedRemainingSalesKrw: 0,
        projectedMonthSalesKrw: 50_316_544,
        platformFeeKrw: 8_200_000,
        expectedSettlementKrw: 42_116_544,
        productCostKrw: 20_855_480,
        vatNetKrw: 2_823_733,
        parcelCount: 2500,
        actualShippingCostKrw: 5_083_350,
        boxCostKrw: 230_000,
        grossProfitKrw: 14_870_649,
        grossProfitRate: 0.2955,
        netSalesExclShippingKrw: 36_016_544,
        profitExclShippingKrw: 11_923_197,
        profitRateExclShipping: 0.2697,
        salesShare: 0.256,
        profitShare: 0.237,
        orderCount: 2500,
      },
    },
    grandTotal: {
      group: 'TOTAL',
      label: '전체 합계',
      generalSalesKrw: 173_400_000,
      alwaysEventSalesKrw: 0,
      eventSalesKrw: 0,
      paidShippingKrw: 23_100_000,
      confirmedSalesKrw: 196_500_000,
      expectedRemainingSalesKrw: 0,
      projectedMonthSalesKrw: 196_500_000,
      platformFeeKrw: 14_200_000,
      expectedSettlementKrw: 182_300_000,
      productCostKrw: 94_000_000,
      vatNetKrw: 9_100_000,
      parcelCount: 8400,
      actualShippingCostKrw: 17_800_000,
      boxCostKrw: 680_000,
      grossProfitKrw: 62_800_000,
      grossProfitRate: 0.3196,
      netSalesExclShippingKrw: 159_200_000,
      profitExclShippingKrw: 50_727_273,
      profitRateExclShipping: 0.2925,
      salesShare: 1,
      profitShare: 1,
      orderCount: 8400,
    },
    channels: [
      {
        rowOrder: 0,
        channelGroup: 'B2B',
        salesTypeLabel: 'B2B',
        siteName: '펀타스틱 B2B',
        mallName: '펀타스틱 B2B',
        mallAccountId: 'admin',
        ownerEntity: '테이포프',
        generalSalesKrw: 50_000_000,
        alwaysEventSalesKrw: 0,
        eventSalesKrw: 0,
        paidShippingKrw: 9_500_000,
        confirmedSalesKrw: 59_500_000,
        expectedRemainingSalesKrw: 0,
        projectedMonthSalesKrw: 59_500_000,
        feeRate: 0.04,
        platformFeeKrw: 2_380_000,
        expectedSettlementKrw: 57_120_000,
        productCostKrw: 29_000_000,
        vatNetKrw: 2_770_000,
        parcelCount: 3300,
        actualShippingCostKrw: 6_500_000,
        boxCostKrw: 260_000,
        grossProfitKrw: 19_418_182,
        grossProfitRate: 0.3264,
        netSalesExclShippingKrw: 47_620_000,
        profitExclShippingKrw: 14_290_909,
        profitRateExclShipping: 0.2858,
        otherInputVatKrw: 830_909,
        purchaseCostVatKrw: 2_636_364,
        salesVatKrw: 5_409_091,
        vsPrevMonthRatio: 1.05,
        orderCount: 3300,
      },
      {
        rowOrder: 1,
        channelGroup: 'SPECIAL',
        salesTypeLabel: '특수몰',
        siteName: '쿠팡 로켓배송(신)',
        mallName: '쿠팡 로켓배송(신)',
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
        productCostKrw: 19_000_000,
        vatNetKrw: 1_125_493,
        parcelCount: 0,
        actualShippingCostKrw: 1_094_514,
        boxCostKrw: 0,
        grossProfitKrw: 9_360_000,
        grossProfitRate: 0.2983,
        netSalesExclShippingKrw: 31_380_420,
        profitExclShippingKrw: 8_538_000,
        profitRateExclShipping: 0.2721,
        otherInputVatKrw: 99_501,
        purchaseCostVatKrw: 1_727_273,
        salesVatKrw: 2_852_765,
        orderCount: 0,
      },
      {
        rowOrder: 2,
        channelGroup: 'B2C',
        salesTypeLabel: '입점몰',
        siteName: '에이블리',
        mallName: '에이블리',
        ownerEntity: '테이포프',
        generalSalesKrw: 2_668_948,
        alwaysEventSalesKrw: 0,
        eventSalesKrw: 0,
        paidShippingKrw: 0,
        confirmedSalesKrw: 2_668_948,
        expectedRemainingSalesKrw: 0,
        projectedMonthSalesKrw: 2_668_948,
        feeRate: 0.165,
        platformFeeKrw: 440_376,
        expectedSettlementKrw: 2_228_572,
        productCostKrw: 700_000,
        vatNetKrw: 179_000,
        parcelCount: 300,
        actualShippingCostKrw: 570_000,
        boxCostKrw: 29_387,
        grossProfitKrw: 857_000,
        grossProfitRate: 0.3211,
        netSalesExclShippingKrw: 2_228_572,
        profitExclShippingKrw: 1_339_545,
        profitRateExclShipping: 0.5019,
        otherInputVatKrw: 94_524,
        purchaseCostVatKrw: 63_636,
        salesVatKrw: 242_632,
        orderCount: 300,
      },
      {
        rowOrder: 3,
        channelGroup: 'B2C',
        salesTypeLabel: '입점몰',
        siteName: '스마트스토어_생활살림',
        mallName: '스마트스토어',
        ownerEntity: '벨로드',
        generalSalesKrw: 5_000_000,
        alwaysEventSalesKrw: 0,
        eventSalesKrw: 0,
        paidShippingKrw: 750_000,
        confirmedSalesKrw: 5_750_000,
        expectedRemainingSalesKrw: 0,
        projectedMonthSalesKrw: 5_750_000,
        feeRate: 0.06,
        platformFeeKrw: 345_000,
        expectedSettlementKrw: 5_405_000,
        productCostKrw: 2_200_000,
        vatNetKrw: 322_727,
        parcelCount: 250,
        actualShippingCostKrw: 487_500,
        boxCostKrw: 20_000,
        grossProfitKrw: 2_380_000,
        grossProfitRate: 0.4139,
        netSalesExclShippingKrw: 4_655_000,
        profitExclShippingKrw: 2_031_818,
        profitRateExclShipping: 0.4064,
        otherInputVatKrw: 77_500,
        purchaseCostVatKrw: 200_000,
        salesVatKrw: 522_727,
        orderCount: 250,
      },
    ],
    skus: [
      {
        sku: '102257-0001',
        productName: '푸어드 손잡이형 쌀통2kg',
        optionName: '2kg',
        quantity: 320,
        orderCount: 160,
        salesKrw: 3_800_000,
        platformFeeKrw: 200_000,
        unitCostKrw: 1819,
        latestImportUnitCostKrw: 1950,
        latestImportBatchCode: '261228-위해',
        productCostKrw: 582_080,
        shippingAndBoxCostKrw: 320_000,
        netProfitKrw: 2_452_655,
        profitRate: 0.6454,
        contributionShare: 0.0193,
        contributionGrade: 'S',
        marginAlert: 'high',
      },
      {
        sku: '109999-0001',
        productName: '저마진 점검 테스트 상품',
        optionName: '단품',
        quantity: 40,
        orderCount: 35,
        salesKrw: 350_000,
        platformFeeKrw: 87_500,
        unitCostKrw: 7000,
        productCostKrw: 280_000,
        shippingAndBoxCostKrw: 70_000,
        netProfitKrw: -79_545,
        profitRate: -0.2273,
        contributionShare: 0.0018,
        contributionGrade: 'B',
        marginAlert: 'negative',
      },
    ],
    skuSummary: {
      totalSkus: 2,
      activeSkus: 2,
      gradeCounts: { S: 1, A: 0, B: 1, C: 0, D: 0, F: 0, N: 0 },
      negativeMarginCount: 1,
      lowMarginCount: 0,
      highMarginCount: 1,
      withLatestImportCostCount: 1,
    },
    monthlyHistory: [
      {
        reportMonth: '2026-11',
        b2bSalesKrw: 97_605_271,
        specialSalesKrw: 37_947_035,
        b2cSalesKrw: 44_550_431,
        shippingSalesKrw: 24_326_294,
        totalSalesKrw: 204_429_031,
        grossProfitKrw: 62_872_694,
        grossProfitRate: 0.3076,
        source: 'excel_report',
      },
      {
        reportMonth: '2026-12',
        b2bSalesKrw: 98_000_000,
        specialSalesKrw: 31_183_456,
        b2cSalesKrw: 44_216_544,
        shippingSalesKrw: 23_100_000,
        totalSalesKrw: 196_500_000,
        grossProfitKrw: 62_800_000,
        grossProfitRate: 0.3196,
        source: 'final_combined',
      },
    ],
  }
}

describe('SalesReportDashboard UI', () => {
  it('renders executive KPIs (4 balanced cards), title outside control box, no progress card or snapshot switcher, and SKU margin tab', () => {
    render(<SalesReportDashboard initialData={makeFixture()} />)

    const heading = screen.getByRole('heading', { name: '월별 매출보고 · 손익 분석 대시보드' })
    expect(heading).toBeInTheDocument()
    // Title & compact 1-line subtitle live outside the slim control <header> box
    expect(heading.closest('header')).toBeNull()
    const subtitle = screen.getByTestId('sales-report-subtitle')
    expect(subtitle).toHaveTextContent('최종 마감 통합 분석')
    expect(subtitle).toHaveTextContent('2026-12-01 ~ 2026-12-31')
    expect(subtitle.closest('header')).toBeNull()

    // Removed clutter UI must not appear
    expect(screen.queryByText(/당월 진행률/)).not.toBeInTheDocument()
    expect(screen.queryByText(/스냅샷 전환 비교/)).not.toBeInTheDocument()
    expect(screen.queryByText(/사업자 구분 필터/)).not.toBeInTheDocument()
    expect(screen.queryByText(/2026년 12월 확정 보고본/)).not.toBeInTheDocument()
    expect(screen.queryByText(/12\/25 엑셀 확정분/)).not.toBeInTheDocument()
    expect(screen.queryByText(/연말 6일 매출 증가폭/)).not.toBeInTheDocument()
    expect(screen.queryByText(/무료배송 · 센터입고 물류비 적자 Top 경보/)).not.toBeInTheDocument()
    expect(screen.queryByText(/배송비 적자·무배 잠식 채널만 보기/)).not.toBeInTheDocument()
    expect(screen.queryByText(/무배잠식/)).not.toBeInTheDocument()
    expect(screen.queryByText(/센터물류/)).not.toBeInTheDocument()

    // Balanced 4-card KPI grid (2-up mobile, 4-up desktop)
    const kpiSection = screen.getByLabelText('핵심 경영 KPI')
    expect(kpiSection.className).toContain('lg:grid-cols-4')
    expect(kpiSection.children).toHaveLength(4)

    expect(screen.getAllByText('1.97억').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('31.96%').length).toBeGreaterThanOrEqual(2)

    // Switch to SKU contribution & margin grade tab
    fireEvent.click(screen.getByRole('tab', { name: /품목별 기여도·마진 등급/ }))
    expect(screen.getByText('푸어드 손잡이형 쌀통2kg')).toBeInTheDocument()
    expect(screen.getByText(/최신 1,950원/)).toBeInTheDocument()

    // Filter to negative/low margin alert items
    fireEvent.click(screen.getByRole('button', { name: /역마진·저마진 점검 필요/ }))
    expect(screen.getByText('저마진 점검 테스트 상품')).toBeInTheDocument()
    expect(screen.queryByText('푸어드 손잡이형 쌀통2kg')).not.toBeInTheDocument()

    // No redundant top hub nav bar
    expect(screen.queryByRole('navigation', { name: '매출 · 상품 분석 전환' })).not.toBeInTheDocument()

    // Open unified manual data & bulk sales upload modal
    fireEvent.click(screen.getByRole('button', { name: /자료 · 대량매출 업로드/ }))
    expect(screen.getByRole('dialog', { name: '자료 · 매출 업로드' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: /로켓·대량매출 · 수기 자료 업로드/ }))
    expect(screen.getByRole('link', { name: /사방넷·배송비·수수료 수기 자료 업로드/ })).toHaveAttribute(
      'href',
      '/analytics/data-uploads',
    )
    expect(screen.getByRole('link', { name: /로켓·대량 매출 등록 이력 보기/ })).toHaveAttribute(
      'href',
      '/analytics/rocket-outbound',
    )
  })

  it('switches compact business entity tabs (종합 / 테이포프 / 벨로드) and renders clean shipping P&L without deficit alert clutter', () => {
    render(<SalesReportDashboard initialData={makeFixture()} />)

    // Compact 3-segment entity toggle inside single control bar
    expect(screen.getByRole('tab', { name: '종합' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: '테이포프' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '벨로드' })).toBeInTheDocument()

    // Shipping P&L Bridge renders cleanly without deficit alert clutter
    expect(screen.getByText('배송비 손익 브릿지 (Shipping P&L Bridge)')).toBeInTheDocument()
    expect(screen.queryByText(/무료배송 · 센터입고 물류비 적자 Top 경보/)).not.toBeInTheDocument()
    expect(screen.queryByText(/센터입고 물류비 부담/)).not.toBeInTheDocument()
    expect(screen.queryByText(/무배 택배비 잠식 주의/)).not.toBeInTheDocument()

    // Switch to 벨로드 tab -> KPIs and channel table immediately update to Belload only
    fireEvent.click(screen.getByRole('tab', { name: '벨로드' }))
    expect(screen.getByTestId('kpi-total-sales')).toHaveTextContent('575만')
    expect(screen.getAllByText('스마트스토어_생활살림').length).toBeGreaterThanOrEqual(1)
    expect(screen.queryByText('펀타스틱 B2B')).not.toBeInTheDocument()
    expect(screen.queryByText('에이블리')).not.toBeInTheDocument()

    // Switch to 테이포프 tab -> Tapeoff channels visible, Belload hidden
    fireEvent.click(screen.getByRole('tab', { name: '테이포프' }))
    expect(screen.getAllByText('에이블리').length).toBeGreaterThanOrEqual(1)
    expect(screen.queryByText('스마트스토어_생활살림')).not.toBeInTheDocument()
    expect(screen.getAllByText('쿠팡 로켓배송(신)').length).toBeGreaterThanOrEqual(1)
  })

  it('switches to 2026 annual cumulative mode via API and displays annual entity share & active months', async () => {
    const annualDetail: SalesReportDetailResponse = {
      ...makeFixture(),
      periodMode: 'annual',
      reportYear: '2026',
      includedMonths: [
        '2026-01',
        '2026-02',
        '2026-03',
        '2026-04',
        '2026-05',
        '2026-06',
        '2026-07',
        '2026-08',
        '2026-09',
        '2026-10',
        '2026-11',
        '2026-12',
      ],
      channels: makeFixture().channels.map((c) => ({ ...c, activeMonths: 12 })),
      annualMonthlyEntitySeries: [
        {
          reportMonth: '2026-11',
          snapshotKey: '2026-11-30_excel',
          totalSalesKrw: 204_000_000,
          totalProfitKrw: 62_800_000,
          totalProfitRate: 0.3078,
          tapeoffSalesKrw: 193_000_000,
          tapeoffProfitKrw: 59_500_000,
          tapeoffProfitRate: 0.3083,
          belloadSalesKrw: 11_000_000,
          belloadProfitKrw: 3_300_000,
          belloadProfitRate: 0.3,
        },
        {
          reportMonth: '2026-12',
          snapshotKey: '2026-12-31_final',
          totalSalesKrw: 206_917_508,
          totalProfitKrw: 65_818_305,
          totalProfitRate: 0.3181,
          tapeoffSalesKrw: 196_000_000,
          tapeoffProfitKrw: 62_000_000,
          tapeoffProfitRate: 0.3163,
          belloadSalesKrw: 10_917_508,
          belloadProfitKrw: 3_818_305,
          belloadProfitRate: 0.3497,
        },
      ],
    }
    annualDetail.grandTotal = {
      ...annualDetail.grandTotal,
      confirmedSalesKrw: 2_766_008_209,
      grossProfitKrw: 939_359_603,
      grossProfitRate: 0.3396,
    }
    annualDetail.snapshot = {
      ...annualDetail.snapshot,
      snapshotKey: '2026_annual',
      title: '2026년 연간 누계 실적 (1~12월 · 12개월 마감 합산)',
      confirmedSalesKrw: 2_766_008_209,
      grossProfitKrw: 939_359_603,
      grossProfitRate: 0.3396,
    }

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, mode: 'annual', year: '2026', detail: annualDetail }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )

    render(<SalesReportDashboard initialData={makeFixture()} />)

    fireEvent.click(screen.getByRole('button', { name: /2026 연간\(1~12월\) 누계 보기/ }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/analytics/sales-report?mode=annual&year=2026',
        expect.objectContaining({ cache: 'no-store' }),
      )
      expect(screen.getByText(/2026년 연간\(1~12월\) 사업자별 실적 구성/)).toBeInTheDocument()
      expect(screen.getByText('활동 개월수')).toBeInTheDocument()
      expect(screen.getByTestId('kpi-total-sales')).toHaveTextContent('27.66억')
      expect(screen.getByLabelText('핵심 경영 KPI').children).toHaveLength(4)
      expect(screen.queryByText(/연간 집계 커버리지/)).not.toBeInTheDocument()
    })
  })

  it('maintains exact 1:1 colSpan and right-aligned tabular numeric columns across monthly, annual, entity, and SKU tables', async () => {
    const assertTableColumnsMatch = (container: HTMLElement, expectedCols: number) => {
      const tables = container.querySelectorAll('table')
      expect(tables.length).toBeGreaterThan(0)
      for (const table of Array.from(tables)) {
        const headerRow = table.querySelector('thead tr')
        expect(headerRow).not.toBeNull()
        const headerCells = Array.from(headerRow!.querySelectorAll('th'))
        const headerColCount = headerCells.reduce((sum, th) => sum + (th.colSpan || 1), 0)
        expect(headerColCount).toBe(expectedCols)

        // All header cells prevent jagged wrapping
        for (const th of headerCells) {
          expect(th.className).toContain('whitespace-nowrap')
        }

        // Every body/footer row's sum(colSpan) strictly equals thead column count
        const bodyRows = table.querySelectorAll('tbody tr, tfoot tr')
        expect(bodyRows.length).toBeGreaterThan(0)
        for (const tr of Array.from(bodyRows)) {
          const cells = Array.from(tr.querySelectorAll('td, th'))
          const rowColCount = cells.reduce(
            (sum, cell) => sum + ((cell as HTMLTableCellElement).colSpan || 1),
            0,
          )
          expect(rowColCount).toBe(headerColCount)
        }
      }
    }

    // 1) Single-month channel table (12 cols)
    const { container } = render(<SalesReportDashboard initialData={makeFixture()} />)
    assertTableColumnsMatch(container, 12)

    // 2) Belload entity filter (still 12 cols)
    fireEvent.click(screen.getByRole('tab', { name: '벨로드' }))
    assertTableColumnsMatch(container, 12)

    // 3) SKU contribution tab (9 cols)
    fireEvent.click(screen.getByRole('tab', { name: /품목별 기여도·마진 등급/ }))
    assertTableColumnsMatch(container, 9)

    // 4) Switch back to all channels & 2026 annual mode (still 12 cols)
    fireEvent.click(screen.getByRole('tab', { name: /전체 채널/ }))
    const annualDetail = makeFixture()
    annualDetail.periodMode = 'annual'
    annualDetail.reportYear = '2026'
    annualDetail.includedMonths = ['2026-01', '2026-12']
    annualDetail.channels = annualDetail.channels.map((c) => ({ ...c, activeMonths: 12 }))
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, mode: 'annual', year: '2026', detail: annualDetail }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: /2026 연간\(1~12월\) 누계 보기/ }))
    await waitFor(() => {
      expect(screen.getByText('활동 개월수')).toBeInTheDocument()
    })
    assertTableColumnsMatch(container, 12)
  })
})
