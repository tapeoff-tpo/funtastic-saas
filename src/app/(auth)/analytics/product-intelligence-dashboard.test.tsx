import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ProductIntelligenceDashboard } from './product-intelligence-dashboard'
import type { ProductIntelligenceResponse } from '@/lib/analytics/product-intelligence-types'

const MOCK_DATA: ProductIntelligenceResponse = {
  ok: true,
  generatedAt: '2027-01-01T00:00:00.000Z',
  queryDurationMs: 650,
  period: {
    requestedPeriod: 'latest_month',
    resolvedPeriodKey: 'latest_month',
    label: '최신 확정월 (2026-12)',
    latestConfirmedMonth: '2026-12',
    currentKstMonth: '2027-01',
    includedMonths: ['2026-12'],
    periodStart: '2026-12-01',
    periodEnd: '2026-12-31',
    periodDays: 31,
    isLiveAggregate: false,
    availableMonths: ['2026-12', '2026-11'],
  },
  kpi: {
    confirmedSalesKrw: 206_917_508,
    prevPeriodSalesKrw: 204_429_031,
    salesChangeRate: 0.0122,
    prevPeriodLabel: '2026-11 대비',
    pureProductSalesKrw: 183_279_558,
    paidShippingKrw: 23_637_950,
    expectedSettlementKrw: 191_901_234,
    grossProfitKrw: 65_818_305,
    grossProfitRate: 0.3181,
    totalSoldQty: 23_348,
    activeSoldSkuCount: 1514,
    entityFilter: 'all',
    entitySummary: null,
    inStockSkuCount: 2637,
    totalStockQty: 123_767,
    totalAvailableStockQty: 123_766,
    totalInventoryValueKrw: 302_221_123,
    costResolvedSkuCount: 2609,
    costMissingSkuCount: 28,
    deadStock90SkuCount: 853,
    deadStock90Qty: 32_495,
    deadStock90ValueKrw: 63_849_568,
    deadStock60SkuCount: 949,
    deadStock60Qty: 36_506,
    deadStock60ValueKrw: 70_720_488,
    overstock180SkuCount: 647,
    overstock180Qty: 55_363,
    overstock180ValueKrw: 124_438_883,
    totalRiskStockValueKrw: 195_159_371,
    recentArrivalProtectedCount: 13,
  },
  bestProductsSummary: {
    totalRankedSkus: 2,
    expansionCandidateCount: 1,
    stockoutAlertCount: 1,
    channelBreakdownMatchedCount: 2,
  },
  bestProducts: [
    {
      rank: 1,
      sku: '101542-0001',
      productName: 'CABOSS 미니스텝퍼',
      optionName: '화이트',
      contributionGrade: 'S',
      quantity: 475,
      orderCount: 120,
      salesKrw: 13_477_530,
      netProfitKrw: 4_120_000,
      profitRate: 0.3057,
      unitCostKrw: 18_500,
      costSource: 'works_cost',
      channelDataSource: 'channel_lines',
      activeChannelCount: 3,
      topChannels: [
        { channelName: '도매꾹', channelGroup: 'B2B', quantity: 380, salesKrw: 10_000_000, orderCount: 80, share: 0.8, color: '#2563eb' },
        { channelName: '펀타스틱B2B', channelGroup: 'B2B', quantity: 45, salesKrw: 1_500_000, orderCount: 20, share: 0.09, color: '#4f46e5' },
      ],
      allChannels: [],
      top2ChannelShare: 0.89,
      recommendExpansion: true,
      expansionHint: '도매꾹 80% 집중 — 스마트스토어, 오늘의집, 에이블리 미진출 확장 추천',
      suggestedChannels: ['스마트스토어', '오늘의집', '에이블리'],
      currentStockQty: 265,
      availableStockQty: 265,
      warehouseLocation: '(바)(F1-천)',
      warehouseZones: ['1창고'],
      dailyVelocity: 15.8,
      daysOfStockRemaining: 16,
      stockoutAlert: false,
      stockoutLabel: null,
      nextInboundDate: null,
      nextInboundQty: null,
      nextInboundTitle: null,
    },
    {
      rank: 2,
      sku: '111509-0001',
      productName: '뮬리 크리스마스 잔',
      optionName: null,
      contributionGrade: 'A',
      quantity: 501,
      orderCount: 90,
      salesKrw: 2_902_450,
      netProfitKrw: 910_000,
      profitRate: 0.3135,
      unitCostKrw: 2_400,
      costSource: 'works_cost',
      channelDataSource: 'channel_lines',
      activeChannelCount: 2,
      topChannels: [
        { channelName: '펀타스틱B2B', channelGroup: 'B2B', quantity: 335, salesKrw: 2_000_000, orderCount: 60, share: 0.67, color: '#4f46e5' },
      ],
      allChannels: [],
      top2ChannelShare: 0.91,
      recommendExpansion: false,
      expansionHint: null,
      suggestedChannels: [],
      currentStockQty: 109,
      availableStockQty: 109,
      warehouseLocation: '(F1-벌1)',
      warehouseZones: ['1창고'],
      dailyVelocity: 16.7,
      daysOfStockRemaining: 6,
      stockoutAlert: true,
      stockoutLabel: '품절 주의 (잔여 D-6일)',
      nextInboundDate: '2027-01-05',
      nextInboundQty: 300,
      nextInboundTitle: '위해 입고',
    },
  ],
  newProductsSummary: {
    windowDays: 60,
    skuPrefixMode: 'window',
    totalNewSkus: 2,
    launchedSkuCount: 1,
    unlaunchedSkuCount: 1,
    hotCount: 1,
    steadyCount: 0,
    stalledCount: 1,
    totalNewSalesKrw: 520_000,
    totalNewProfitKrw: 180_000,
    avgSellThroughRate: 0.304,
  },
  newProducts: [
    {
      sku: '112521-0002',
      productName: '수니 윈터 니트 모자 머플러 장갑 세트',
      optionName: '베이지',
      launchDate: '2026-11-12',
      daysSinceLaunch: 50,
      importBatchCode: '261221-위해',
      newSourceTag: 'import_new',
      newSourceLabel: '수입 신규입고',
      baseStockQty: 51,
      importedQty: 51,
      currentStockQty: 20,
      availableStockQty: 20,
      cumulativeSoldQty: 31,
      sellThroughRate: 0.6078,
      cumulativeSalesKrw: 520_000,
      cumulativeProfitKrw: 180_000,
      profitRate: 0.346,
      unitCostKrw: 6_500,
      costSource: 'import_batch',
      warehouseLocation: '(F1-천)',
      soldChannels: [
        { channelName: '펀타스틱B2B', channelGroup: 'B2B', quantity: 10, salesKrw: 200_000, orderCount: 5, share: 0.5, color: '#4f46e5' },
        { channelName: '온채널', channelGroup: 'B2B', quantity: 6, salesKrw: 120_000, orderCount: 3, share: 0.3, color: '#0ea5e9' },
      ],
      reactionStatus: 'hot',
      reactionLabel: '🔥 초동 히트',
      reactionHint: '재발주 점검 & 미진출 몰 즉시 확산 권장',
    },
    {
      sku: '112538-0001',
      productName: '루플로 실리콘 컵코스터',
      optionName: '크림',
      launchDate: '2026-12-31',
      daysSinceLaunch: 1,
      importBatchCode: '261228-위해',
      newSourceTag: 'import_new',
      newSourceLabel: '수입 신규입고',
      baseStockQty: 30,
      importedQty: 30,
      currentStockQty: 30,
      availableStockQty: 30,
      cumulativeSoldQty: 0,
      sellThroughRate: 0,
      cumulativeSalesKrw: 0,
      cumulativeProfitKrw: 0,
      profitRate: 0,
      unitCostKrw: 187,
      costSource: 'import_batch',
      warehouseLocation: '(F1-T-2-3)',
      soldChannels: [],
      reactionStatus: 'stalled',
      reactionLabel: '⚠️ 미개시 · 노출 보강 필요',
      reactionHint: '도매꾹 쇼케이스 · 스마트스토어/지그재그 기획전 노출 점검 권장',
    },
  ],
  deadStockSummary: {
    deadStockDaysThreshold: 90,
    excludeRecentArrivals: true,
    protectedRecentArrivalCount: 13,
    inStockSkuCount: 2637,
    totalInventoryValueKrw: 302_221_123,
    costMissingSkuCount: 28,
    critical90Count: 853,
    critical90Qty: 32_495,
    critical90ValueKrw: 63_849_568,
    warning60Count: 96,
    warning60Qty: 4011,
    warning60ValueKrw: 6_870_920,
    overstock180Count: 647,
    overstock180Qty: 55_363,
    overstock180ValueKrw: 124_438_883,
    highVolumeCount: 72,
    highVolumeValueKrw: 124_712_649,
    totalRiskSkuCount: 1596,
    totalRiskQty: 91_869,
    totalRiskValueKrw: 195_159_371,
  },
  deadStock: [
    {
      sku: '101070-0005',
      productName: '이안st 가짜 얼음',
      optionName: '짜글이 대 1개',
      grade: 'critical_90d',
      gradeLabel: '🚨 심각 악성 (90일+ 무판매)',
      warehouseZones: ['1창고'],
      warehouseLocation: '(F3)',
      currentStockQty: 4995,
      availableStockQty: 4995,
      unitCostKrw: 1900,
      costSource: 'works_cost',
      tiedUpCapitalKrw: 9_490_500,
      sold30dQty: 0,
      sold60dQty: 0,
      sold90dQty: 0,
      sold365dQty: 0,
      lastSoldDate: null,
      lastSoldChannel: null,
      daysSinceLastSale: null,
      estimatedClearanceDays: null,
      estimatedClearanceMonths: null,
      isRecentArrival30d: false,
      firstImportDate: null,
      prescriptionCode: 'b2b_bulk',
      prescriptionLabel: '도매꾹/펀타스틱B2B 대량 묶음·쇼케이스 특가 추천',
    },
  ],
  marketingHighlights: {
    topExpansionTargets: [],
    topStockoutAlerts: [],
    hotNewProducts: [],
    stalledNewProducts: [],
    topDeadStockTargets: [],
  },
}

describe('ProductIntelligenceDashboard UI', () => {
  it('renders real confirmed KPIs with zero legacy placeholder text and unified switcher nav', () => {
    render(<ProductIntelligenceDashboard initialData={MOCK_DATA} />)

    expect(screen.queryByText(/집계 연결 중입니다/)).not.toBeInTheDocument()
    expect(screen.queryByText(/사업자 구분 필터/)).not.toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '매출 · 상품 분석 전환' })).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '종합' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: '테이포프' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '벨로드' })).toBeInTheDocument()

    expect(screen.getByText('206,917,508원')).toBeInTheDocument()
    expect(screen.getByText('65,818,305원')).toBeInTheDocument()
    expect(screen.getByText('31.81%')).toBeInTheDocument()
    expect(screen.getByText('302,221,123원')).toBeInTheDocument()
    expect(screen.getByText(/원가 미등록 28종 별도/)).toBeInTheDocument()

    // Best product action badges
    expect(screen.getByText('CABOSS 미니스텝퍼')).toBeInTheDocument()
    expect(screen.getByText('🚀 타 채널 확장 추천')).toBeInTheDocument()
    expect(screen.getByText('🚨 품절 주의 (잔여 D-6일)')).toBeInTheDocument()
  })

  it('switches cleanly to New Products and Dead Stock tabs with Excel download link', () => {
    render(<ProductIntelligenceDashboard initialData={MOCK_DATA} />)

    // Switch to Tab 2: New Products
    fireEvent.click(screen.getByRole('tab', { name: /신상품 판매현황/ }))
    expect(screen.getByText('수니 윈터 니트 모자 머플러 장갑 세트')).toBeInTheDocument()
    expect(screen.getAllByText('🔥 초동 히트').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('⚠️ 미개시 · 노출 보강 필요')).toBeInTheDocument()
    expect(screen.getByText('아직 판매 발생 채널 없음')).toBeInTheDocument()

    // Switch to Tab 3: Dead Stock
    fireEvent.click(screen.getByRole('tab', { name: /악성재고 · 체화재고 소진 레이더/ }))
    expect(screen.getByText('이안st 가짜 얼음')).toBeInTheDocument()
    expect(screen.getByText('9,490,500원')).toBeInTheDocument()
    expect(screen.getByText('도매꾹/펀타스틱B2B 대량 묶음·쇼케이스 특가 추천')).toBeInTheDocument()
    const exportLink = screen.getByRole('link', { name: /악성·과잉재고 처방 리스트 엑셀/ })
    expect(exportLink).toHaveAttribute('href', expect.stringContaining('/api/analytics/product-intelligence/export'))
  })
})
