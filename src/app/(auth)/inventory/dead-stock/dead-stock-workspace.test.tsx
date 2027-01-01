import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeadStockWorkspace } from './dead-stock-workspace'
import type { DeadStockRow, ProductIntelligenceResponse } from '@/lib/analytics/product-intelligence-types'

const SAMPLE_ROWS: DeadStockRow[] = [
  {
    sku: '101070-0005',
    productName: '이안st 가짜 얼음',
    optionName: '짜글이 대 1개',
    grade: 'critical_90d',
    gradeLabel: '🚨 심각 악성 (90일+ 무판매)',
    warehouseZones: ['1창고'],
    warehouseLocation: 'F3-A-1',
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
  {
    sku: '110200-0002',
    productName: '모던 미니 트레이',
    optionName: '화이트',
    grade: 'warning_60d',
    gradeLabel: '⚠️ 중기 무판매 (60일 무판매)',
    warehouseZones: ['2창고'],
    warehouseLocation: 'F2-S-2-3',
    currentStockQty: 120,
    availableStockQty: 118,
    unitCostKrw: 3500,
    costSource: 'master_cost_price',
    tiedUpCapitalKrw: 420_000,
    sold30dQty: 0,
    sold60dQty: 0,
    sold90dQty: 8,
    sold365dQty: 45,
    lastSoldDate: '2026-10-25',
    lastSoldChannel: '스마트스토어',
    daysSinceLastSale: 68,
    estimatedClearanceDays: 1350,
    estimatedClearanceMonths: 45,
    isRecentArrival30d: false,
    firstImportDate: null,
    prescriptionCode: 'b2c_bundle',
    prescriptionLabel: '지그재그/에이블리 주말특가 · 1+1 번들 기획전 추천',
  },
  {
    sku: '111999-0001',
    productName: '실리콘 코스터 세트',
    optionName: '크림 2P',
    grade: 'overstock_180d',
    gradeLabel: '🐢 과잉 저회전 (소진예상 180일+)',
    warehouseZones: ['쿠팡'],
    warehouseLocation: 'CP-01',
    currentStockQty: 850,
    availableStockQty: 850,
    unitCostKrw: 900,
    costSource: 'import_batch',
    tiedUpCapitalKrw: 765_000,
    sold30dQty: 10,
    sold60dQty: 20,
    sold90dQty: 30,
    sold365dQty: 140,
    lastSoldDate: '2026-12-28',
    lastSoldChannel: '쿠팡(윙)',
    daysSinceLastSale: 4,
    estimatedClearanceDays: 2550,
    estimatedClearanceMonths: 85,
    isRecentArrival30d: false,
    firstImportDate: '2026-06-01',
    prescriptionCode: 'gift_conversion',
    prescriptionLabel: '저단가 사은품 전환 검토',
  },
]

const MOCK_RESPONSE: ProductIntelligenceResponse = {
  ok: true,
  generatedAt: '2027-01-01T01:00:00.000Z',
  queryDurationMs: 280,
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
    availableMonths: ['2026-12'],
  },
  kpi: {
    confirmedSalesKrw: 0,
    prevPeriodSalesKrw: null,
    salesChangeRate: null,
    prevPeriodLabel: null,
    pureProductSalesKrw: 0,
    paidShippingKrw: 0,
    expectedSettlementKrw: 0,
    grossProfitKrw: 0,
    grossProfitRate: 0,
    totalSoldQty: 0,
    activeSoldSkuCount: 0,
    entityFilter: 'all',
    entitySummary: null,
    inStockSkuCount: 2637,
    totalStockQty: 123_767,
    totalAvailableStockQty: 123_766,
    totalInventoryValueKrw: 302_221_123,
    costResolvedSkuCount: 2609,
    costMissingSkuCount: 28,
    deadStock90SkuCount: 1,
    deadStock90Qty: 4995,
    deadStock90ValueKrw: 9_490_500,
    deadStock60SkuCount: 2,
    deadStock60Qty: 5115,
    deadStock60ValueKrw: 9_910_500,
    overstock180SkuCount: 1,
    overstock180Qty: 850,
    overstock180ValueKrw: 765_000,
    totalRiskStockValueKrw: 10_675_500,
    recentArrivalProtectedCount: 13,
  },
  bestProductsSummary: {
    totalRankedSkus: 0,
    expansionCandidateCount: 0,
    stockoutAlertCount: 0,
    channelBreakdownMatchedCount: 0,
  },
  bestProducts: [],
  newProductsSummary: {
    windowDays: 60,
    skuPrefixMode: 'window',
    totalNewSkus: 0,
    launchedSkuCount: 0,
    unlaunchedSkuCount: 0,
    hotCount: 0,
    steadyCount: 0,
    stalledCount: 0,
    totalNewSalesKrw: 0,
    totalNewProfitKrw: 0,
    avgSellThroughRate: 0,
  },
  newProducts: [],
  deadStockSummary: {
    deadStockDaysThreshold: 90,
    excludeRecentArrivals: true,
    protectedRecentArrivalCount: 13,
    inStockSkuCount: 2637,
    totalInventoryValueKrw: 302_221_123,
    costMissingSkuCount: 28,
    critical90Count: 1,
    critical90Qty: 4995,
    critical90ValueKrw: 9_490_500,
    warning60Count: 1,
    warning60Qty: 120,
    warning60ValueKrw: 420_000,
    overstock180Count: 1,
    overstock180Qty: 850,
    overstock180ValueKrw: 765_000,
    highVolumeCount: 2,
    highVolumeValueKrw: 10_255_500,
    totalRiskSkuCount: 3,
    totalRiskQty: 5965,
    totalRiskValueKrw: 10_675_500,
  },
  deadStock: SAMPLE_ROWS,
  marketingHighlights: {
    topExpansionTargets: [],
    topStockoutAlerts: [],
    hotNewProducts: [],
    stalledNewProducts: [],
    topDeadStockTargets: [],
  },
}

describe('DeadStockWorkspace dedicated /inventory/dead-stock UI', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          ok: true,
          detail: {
            sku: '101070-0005',
            productName: '이안st 가짜 얼음',
            optionName: '짜글이 대 1개',
            unitCostKrw: 1900,
            costSource: 'works_cost',
            latestImportUnitCostKrw: 1850,
            latestImportBatchCode: '260801-위해',
            warehouseZones: ['1창고'],
            warehouseLocation: 'F3-A-1',
            currentStockQty: 4995,
            availableStockQty: 4995,
            inventoryValueKrw: 9_490_500,
            dailyVelocity: 0,
            daysOfStockRemaining: null,
            nextInboundDate: null,
            nextInboundQty: null,
            nextInboundTitle: null,
            periodQuantity: 0,
            periodSalesKrw: 0,
            periodProfitKrw: 0,
            periodProfitRate: 0,
            sold30dQty: 0,
            sold60dQty: 0,
            sold90dQty: 0,
            lastSoldDate: null,
            lastSoldChannel: null,
            channels: [],
            monthlyTrend: [],
            recommendExpansion: false,
            suggestedChannels: [],
            stockoutAlert: false,
          },
        }),
      })),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders 4 clickable KPI cards, filters 1:1 with tabs, supports zone/search/sort, and has zero cross-menu links', () => {
    render(<DeadStockWorkspace initialData={MOCK_RESPONSE} />)

    // Zero in-page cross-menu jump links (only Excel export link allowed)
    const links = screen.getAllByRole('link')
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveAttribute('href', expect.stringContaining('/api/analytics/product-intelligence/export'))

    // 4 KPI cards visible
    const kpiRegion = screen.getByRole('region', { name: '악성재고 회전율 분류 요약 KPI' })
    expect(within(kpiRegion).getByRole('button', { name: /전체 악성·저회전 재고/ })).toHaveAttribute('aria-pressed', 'true')
    const card90 = within(kpiRegion).getByRole('button', { name: /3개월\(90일\+\) 무회전/ })
    const card60 = within(kpiRegion).getByRole('button', { name: /2개월\(60~89일\) 무회전/ })
    const card180 = within(kpiRegion).getByRole('button', { name: /저회전 과잉재고/ })

    // Click 2개월 무회전 KPI card -> filters immediately & syncs with quick tab
    fireEvent.click(card60)
    expect(card60).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('tab', { name: /2개월 무회전/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByText('모던 미니 트레이').length).toBeGreaterThanOrEqual(1)
    expect(screen.queryByText('이안st 가짜 얼음')).not.toBeInTheDocument()

    // Click 저회전 과잉재고 KPI card
    fireEvent.click(card180)
    expect(screen.getAllByText('실리콘 코스터 세트').length).toBeGreaterThanOrEqual(1)
    expect(screen.queryByText('모던 미니 트레이')).not.toBeInTheDocument()

    // Click back to 전체
    fireEvent.click(within(kpiRegion).getByRole('button', { name: /전체 악성·저회전 재고/ }))
    expect(screen.getAllByText('이안st 가짜 얼음').length).toBeGreaterThanOrEqual(1)

    // Warehouse zone filter
    fireEvent.change(screen.getByLabelText('창고 구역 필터'), { target: { value: '2창고' } })
    expect(screen.getAllByText('모던 미니 트레이').length).toBeGreaterThanOrEqual(1)
    expect(screen.queryByText('이안st 가짜 얼음')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('창고 구역 필터'), { target: { value: 'all' } })

    // Search by warehouse location
    fireEvent.change(screen.getByLabelText('악성재고 검색'), { target: { value: 'F3-A-1' } })
    expect(screen.getAllByText('이안st 가짜 얼음').length).toBeGreaterThanOrEqual(1)
    expect(screen.queryByText('모던 미니 트레이')).not.toBeInTheDocument()

    // Export link dynamically reflects active filter & search
    expect(screen.getByRole('link', { name: /엑셀\(\.xlsx\) 다운로드/ })).toHaveAttribute(
      'href',
      expect.stringContaining('search=F3-A-1'),
    )
    expect(card90).toBeInTheDocument()
  })

  it('opens detail drawer/sheet on row click with [← 목록으로] and bundle break-even simulator', async () => {
    render(<DeadStockWorkspace initialData={MOCK_RESPONSE} />)

    fireEvent.click(screen.getAllByText('이안st 가짜 얼음')[0])

    const dialog = await screen.findByRole('dialog', { name: '101070-0005 악성재고 상세' })
    expect(within(dialog).getByRole('button', { name: '목록으로' })).toBeInTheDocument()

    // Simulator computes 올웨이즈 4% + 2,000원 shipping+box for 1,900원 cost
    const sim = within(dialog).getByRole('region', { name: '박리다매 묶음 손익 빠른 시뮬레이터' })
    expect(within(sim).getByText('단품 (1개)')).toBeInTheDocument()
    expect(within(sim).getByText('2개 (1+1) 묶음')).toBeInTheDocument()
    expect(within(sim).getByText('3개 묶음')).toBeInTheDocument()
    expect(within(sim).getByText('4,100원')).toBeInTheDocument() // 1개 break-even
    expect(within(sim).getByText('6,100원')).toBeInTheDocument() // 2개 break-even
    expect(within(sim).getByText('8,100원')).toBeInTheDocument() // 3개 break-even

    // Switch channel fee preset to 일반 B2C몰 12%
    fireEvent.click(within(sim).getByRole('button', { name: '일반 B2C몰 12%' }))
    // (1900 + 2000) / 0.88 = 4431.8 -> 4,500원
    expect(within(sim).getByText('4,500원')).toBeInTheDocument()

    // Close via [← 목록으로]
    fireEvent.click(within(dialog).getByRole('button', { name: '목록으로' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '101070-0005 악성재고 상세' })).not.toBeInTheDocument()
    })
  })
})
