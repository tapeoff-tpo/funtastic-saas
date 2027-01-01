import { describe, expect, it, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import ExcelJS from 'exceljs'
import {
  buildChannelBreakdown,
  calculateClearanceBundleSimulation,
  classifyDeadStock,
  classifyNewProductReaction,
  DEFAULT_DEAD_STOCK_RESERVE_EXCLUSIONS,
  evaluateChannelExpansion,
  evaluateStockoutAlert,
  formatDeadStockActionPrescription,
  normalizeChannelLabel,
  parseDeadStockWarehouseScope,
  resolveDeadStockReserveExclusion,
  resolveSmartDefaultPeriod,
  resolveUnitCostWithFallback,
  sortDeadStockRows,
} from './product-intelligence-formulas'
import { buildDeadStockExcelBuffer } from './product-intelligence-export'
import type { DeadStockRow, DeadStockSummary, ProductIntelligenceResponse } from './product-intelligence-types'

const mocks = vi.hoisted(() => ({
  authBot: vi.fn(),
  assertMenuAccess: vi.fn(),
  getWorkspaceUserId: vi.fn(),
  getData: vi.fn(),
  getSkuDetail: vi.fn(),
}))

vi.mock('@/lib/bot-ingest/auth', () => ({
  authenticateBotOrderBulkIdentity: mocks.authBot,
}))
vi.mock('@/lib/auth/menu-access', () => ({
  assertMenuAccess: mocks.assertMenuAccess,
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: mocks.getWorkspaceUserId,
}))
vi.mock('@/lib/analytics/product-intelligence-service', () => ({
  getProductIntelligenceData: mocks.getData,
  getSkuIntelligenceDetail: mocks.getSkuDetail,
}))

import { GET as botGet } from '@/app/api/bot/analytics/product-intelligence/route'
import { GET as exportGet } from '@/app/api/analytics/product-intelligence/export/route'

describe('product-intelligence formulas', () => {
  it('smart-defaults to latest confirmed closing month (2026-12) on 2027-01-01 when 2027-01 has no snapshot', () => {
    const res = resolveSmartDefaultPeriod({
      requestedPeriod: 'latest_month',
      currentKstMonth: '2027-01',
      confirmedMonthsDesc: ['2026-12', '2026-11', '2026-10'],
    })
    expect(res.resolvedPeriodKey).toBe('latest_month')
    expect(res.targetMonths).toEqual(['2026-12'])
    expect(res.isLiveAggregate).toBe(false)
    expect(res.label).toContain('2026-12')

    const resCurrentExists = resolveSmartDefaultPeriod({
      requestedPeriod: 'latest_month',
      currentKstMonth: '2027-01',
      confirmedMonthsDesc: ['2027-01', '2026-12'],
    })
    expect(resCurrentExists.targetMonths).toEqual(['2027-01'])
    expect(resCurrentExists.isLiveAggregate).toBe(false)

    const res3m = resolveSmartDefaultPeriod({
      requestedPeriod: 'last_3m',
      currentKstMonth: '2027-01',
      confirmedMonthsDesc: ['2026-12', '2026-11', '2026-10', '2026-09'],
    })
    expect(res3m.targetMonths).toEqual(['2026-10', '2026-11', '2026-12'])

    const resLive = resolveSmartDefaultPeriod({
      requestedPeriod: 'current_month',
      currentKstMonth: '2027-01',
      confirmedMonthsDesc: ['2026-12'],
    })
    expect(resLive.isLiveAggregate).toBe(true)
    expect(resLive.targetMonths).toEqual(['2027-01'])
  })

  it('resolves unit cost via multi-source fallback without 0-KRW illusions', () => {
    expect(
      resolveUnitCostWithFallback({
        masterCostPrice: 0,
        worksCost: 4200,
        importBatchUnitCost: 3900,
        salesReportUnitCost: 4100,
      }),
    ).toEqual({ unitCostKrw: 4200, costSource: 'works_cost' })

    expect(
      resolveUnitCostWithFallback({
        masterCostPrice: null,
        worksCost: 0,
        importBatchUnitCost: 187,
        salesReportUnitCost: 200,
      }),
    ).toEqual({ unitCostKrw: 187, costSource: 'import_batch' })

    expect(
      resolveUnitCostWithFallback({
        masterCostPrice: null,
        worksCost: null,
        importBatchUnitCost: null,
        salesReportUnitCost: 3150,
      }),
    ).toEqual({ unitCostKrw: 3150, costSource: 'sales_report' })

    expect(resolveUnitCostWithFallback({})).toEqual({
      unitCostKrw: null,
      costSource: 'missing',
    })
  })

  it('evaluates best-product channel concentration, expansion recommendations, and stockout alerts', () => {
    expect(normalizeChannelLabel('funtastic-b2b')).toBe('펀타스틱B2B')
    expect(normalizeChannelLabel('로켓배송')).toBe('쿠팡 로켓배송')
    expect(normalizeChannelLabel('쿠팡')).toBe('쿠팡(윙)')

    const channels = buildChannelBreakdown([
      { channelName: '도매꾹', quantity: 80, salesKrw: 800000, orderCount: 20 },
      { channelName: '펀타스틱 B2B', quantity: 20, salesKrw: 200000, orderCount: 5 },
    ])
    expect(channels[0].channelName).toBe('도매꾹')
    expect(channels[0].share).toBeCloseTo(0.8, 3)

    const expansion = evaluateChannelExpansion({
      salesKrw: 1_000_000,
      quantity: 100,
      contributionGrade: 'S',
      channels,
    })
    expect(expansion.recommendExpansion).toBe(true)
    expect(expansion.suggestedChannels).toContain('스마트스토어')
    expect(expansion.suggestedChannels).toContain('오늘의집')

    const stockoutSoon = evaluateStockoutAlert({
      availableStockQty: 50,
      trailing30dQty: 300, // 10/day -> D-5
      periodQty: 300,
      periodDays: 30,
    })
    expect(stockoutSoon.stockoutAlert).toBe(true)
    expect(stockoutSoon.daysOfStockRemaining).toBe(5)
    expect(stockoutSoon.stockoutLabel).toContain('D-5일')

    const stockoutZero = evaluateStockoutAlert({
      availableStockQty: 0,
      trailing30dQty: 30,
      periodQty: 30,
      periodDays: 30,
    })
    expect(stockoutZero.stockoutAlert).toBe(true)
    expect(stockoutZero.stockoutLabel).toContain('품절')
  })

  it('classifies new product initial reaction (hot / steady / stalled)', () => {
    const hot = classifyNewProductReaction({
      cumulativeSoldQty: 35,
      baseStockQty: 60,
      currentStockQty: 25,
      activeChannelCount: 3,
      daysSinceLaunch: 15,
    })
    expect(hot.reactionStatus).toBe('hot')
    expect(hot.reactionLabel).toContain('초동 히트')

    const steady = classifyNewProductReaction({
      cumulativeSoldQty: 6,
      baseStockQty: 30,
      currentStockQty: 24,
      activeChannelCount: 2,
      daysSinceLaunch: 10,
    })
    expect(steady.reactionStatus).toBe('steady')

    const stalled = classifyNewProductReaction({
      cumulativeSoldQty: 0,
      baseStockQty: 50,
      currentStockQty: 50,
      activeChannelCount: 0,
      daysSinceLaunch: 20,
    })
    expect(stalled.reactionStatus).toBe('stalled')
    expect(stalled.reactionHint).toContain('도매꾹 쇼케이스')
  })

  it('classifies dead/overstock inventory with tied-up capital and channel-tailored prescriptions', () => {
    const critB2B = classifyDeadStock({
      currentStockQty: 500,
      unitCostKrw: 2500,
      sold30dQty: 0,
      sold60dQty: 0,
      sold90dQty: 0,
      lastSoldChannel: '펀타스틱 B2B',
    })
    expect(critB2B.grade).toBe('critical_90d')
    expect(critB2B.tiedUpCapitalKrw).toBe(1_250_000)
    expect(critB2B.prescriptionCode).toBe('b2b_bulk')

    const lowUnitGift = classifyDeadStock({
      currentStockQty: 200,
      unitCostKrw: 800,
      sold30dQty: 0,
      sold60dQty: 0,
      sold90dQty: 0,
      lastSoldChannel: null,
    })
    expect(lowUnitGift.prescriptionCode).toBe('gift_conversion')
    expect(lowUnitGift.prescriptionLabel).toContain('사은품')

    const b2cBundle = classifyDeadStock({
      currentStockQty: 40,
      unitCostKrw: 5000,
      sold30dQty: 0,
      sold60dQty: 0,
      sold90dQty: 5,
      lastSoldChannel: '에이블리',
    })
    expect(b2cBundle.grade).toBe('warning_60d')
    expect(b2cBundle.prescriptionCode).toBe('b2c_bundle')
    expect(b2cBundle.prescriptionLabel).toContain('지그재그/에이블리')

    const overstock = classifyDeadStock({
      currentStockQty: 1000,
      unitCostKrw: 3000,
      sold30dQty: 10,
      sold60dQty: 20,
      sold90dQty: 30, // 0.33/day -> 3000 days > 180d
      lastSoldChannel: '도매꾹',
    })
    expect(overstock.grade).toBe('overstock_180d')
    expect(overstock.estimatedClearanceDays).toBeGreaterThanOrEqual(180)
  })

  it('generates a clean PII-free Excel (.xlsx) workbook for dead/overstock clearance', async () => {
    const rows: DeadStockRow[] = [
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
    ]
    const summary: DeadStockSummary = {
      deadStockDaysThreshold: 90,
      excludeRecentArrivals: true,
      protectedRecentArrivalCount: 13,
      inStockSkuCount: 2637,
      totalInventoryValueKrw: 302_221_123,
      costMissingSkuCount: 28,
      critical90Count: 853,
      critical90Qty: 32495,
      critical90ValueKrw: 63_849_568,
      warning60Count: 96,
      warning60Qty: 4011,
      warning60ValueKrw: 6_870_920,
      overstock180Count: 647,
      overstock180Qty: 55363,
      overstock180ValueKrw: 124_438_883,
      highVolumeCount: 72,
      highVolumeValueKrw: 124_712_649,
      totalRiskSkuCount: 1596,
      totalRiskQty: 91869,
      totalRiskValueKrw: 195_159_371,
    }

    const buf = await buildDeadStockExcelBuffer({
      rows,
      summary,
      generatedDate: '2027-01-01',
    })
    expect(buf.byteLength).toBeGreaterThan(2000)

    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(buf as unknown as ArrayBuffer)
    const ws = wb.getWorksheet('악성·과잉재고 처방 리스트')
    expect(ws).toBeDefined()
    expect(ws?.getRow(5).getCell(2).value).toBe('101070-0005')
    expect(ws?.getRow(5).getCell(10).value).toBe(9_490_500)

    // Multi-grade export adds per-grade tabs cleanly
    const multiBuf = await buildDeadStockExcelBuffer({
      rows: [
        ...rows,
        {
          ...rows[0],
          sku: '200001-0001',
          grade: 'warning_60d',
          gradeLabel: '⚠️ 중기 무판매 (60일 무판매)',
          tiedUpCapitalKrw: 350_000,
        },
        {
          ...rows[0],
          sku: '300001-0001',
          grade: 'overstock_180d',
          gradeLabel: '🐢 과잉 저회전 (소진예상 180일+)',
          tiedUpCapitalKrw: 800_000,
        },
      ],
      summary,
      generatedDate: '2027-01-01',
    })
    const multiWb = new ExcelJS.Workbook()
    await multiWb.xlsx.load(multiBuf as unknown as ArrayBuffer)
    expect(multiWb.getWorksheet('악성·과잉재고 처방 리스트')).toBeDefined()
    expect(multiWb.getWorksheet('3개월 무회전(90일+)')).toBeDefined()
    expect(multiWb.getWorksheet('2개월 무회전(60~89일)')).toBeDefined()
    expect(multiWb.getWorksheet('저회전 과잉(180일+)')).toBeDefined()
  })

  it('computes break-even & recommended clearance bundle pricing and deterministic sorting', () => {
    const tiers = calculateClearanceBundleSimulation({
      unitCostKrw: 1900,
      currentStockQty: 300,
      shippingAndBoxKrw: 2000,
      feeRate: 0.04,
    })
    expect(tiers).toHaveLength(3)
    // 1 unit: (1900+2000)/0.96 = 4062.5 -> 4100 KRW
    expect(tiers[0].breakEvenPriceKrw).toBe(4100)
    expect(tiers[0].estimatedOrdersToClear).toBe(300)
    // 2 units (1+1): (3800+2000)/0.96 = 6041.6 -> 6100 KRW (3050/unit)
    expect(tiers[1].breakEvenPriceKrw).toBe(6100)
    expect(tiers[1].breakEvenPerUnitKrw).toBe(3050)
    expect(tiers[1].perUnitSavingsRateVsSingle).toBeGreaterThan(0.2)
    expect(tiers[1].recommendedNetProfitKrw).toBeGreaterThan(0)
    // 3 units: (5700+2000)/0.96 = 8020.8 -> 8100 KRW (2700/unit)
    expect(tiers[2].breakEvenPriceKrw).toBe(8100)
    expect(tiers[2].estimatedOrdersToClear).toBe(100)

    // Missing cost returns empty simulation (no 0-KRW illusion)
    expect(calculateClearanceBundleSimulation({ unitCostKrw: null, currentStockQty: 50 })).toEqual([])

    expect(
      formatDeadStockActionPrescription({
        prescriptionCode: 'b2c_bundle',
        unitCostKrw: 3000,
        currentStockQty: 40,
      }).badgeLabel,
    ).toContain('올웨이즈')

    const sortedByUnsold = sortDeadStockRows(
      [
        { sku: 'A', tiedUpCapitalKrw: 100, currentStockQty: 10, daysSinceLastSale: 70, estimatedClearanceDays: 300 },
        { sku: 'B', tiedUpCapitalKrw: 50, currentStockQty: 5, daysSinceLastSale: null, estimatedClearanceDays: null },
        { sku: 'C', tiedUpCapitalKrw: 200, currentStockQty: 20, daysSinceLastSale: 120, estimatedClearanceDays: 500 },
      ],
      'unsold_days',
    )
    expect(sortedByUnsold.map((r) => r.sku)).toEqual(['B', 'C', 'A'])
  })

  it('auto-excludes default 8 Coupang/brand protected SKUs, supports explicit DB restore/override, and parses warehouseScope', () => {
    expect(Object.keys(DEFAULT_DEAD_STOCK_RESERVE_EXCLUSIONS)).toEqual([
      '103341-0001',
      '102436-0001',
      '102436-0002',
      '110376-0001',
      '110376-0002',
      '109564-0001',
      '109564-0002',
      '108300-0001',
    ])

    // Default pre-seeded 8 SKUs are automatically excluded when DB has no override
    for (const sku of Object.keys(DEFAULT_DEAD_STOCK_RESERVE_EXCLUSIONS)) {
      const state = resolveDeadStockReserveExclusion({ sku, dbExcludedRaw: null })
      expect(state.isReserveExcluded).toBe(true)
      expect(state.reserveExclusionSource).toBe('default_coupang')
      expect(state.reserveExclusionReason).toBeTruthy()
    }

    // Explicit DB restore (excluded=false) overrides pre-seeded default
    const restored = resolveDeadStockReserveExclusion({
      sku: '103341-0001',
      dbExcludedRaw: 'false',
    })
    expect(restored.isReserveExcluded).toBe(false)
    expect(restored.reserveExclusionSource).toBe('none')

    // Manual exclusion on any arbitrary SKU persists as manual
    const manual = resolveDeadStockReserveExclusion({
      sku: '999999-0001',
      dbExcludedRaw: 'true',
      dbReason: '대량 특판 비축',
    })
    expect(manual.isReserveExcluded).toBe(true)
    expect(manual.reserveExclusionSource).toBe('manual')
    expect(manual.reserveExclusionReason).toBe('대량 특판 비축')

    // Ordinary SKU defaults to not excluded
    expect(resolveDeadStockReserveExclusion({ sku: '101070-0005', dbExcludedRaw: null }).isReserveExcluded).toBe(false)

    // Warehouse scope parser defaults to general_only (1창고 순수 재고 기준)
    expect(parseDeadStockWarehouseScope(null)).toBe('general_only')
    expect(parseDeadStockWarehouseScope('general_only')).toBe('general_only')
    expect(parseDeadStockWarehouseScope('all')).toBe('all')
    expect(parseDeadStockWarehouseScope('include_coupang')).toBe('all')
  })
})

describe('GET /api/bot/analytics/product-intelligence', () => {
  const samplePayload: ProductIntelligenceResponse = {
    ok: true,
    generatedAt: '2027-01-01T00:00:00.000Z',
    queryDurationMs: 420,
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
      totalRankedSkus: 1,
      expansionCandidateCount: 1,
      stockoutAlertCount: 0,
      channelBreakdownMatchedCount: 1,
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
    deadStock: [],
    marketingHighlights: {
      topExpansionTargets: [],
      topStockoutAlerts: [],
      hotNewProducts: [],
      stalledNewProducts: [],
      topDeadStockTargets: [],
    },
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getData.mockResolvedValue(samplePayload)
    mocks.getWorkspaceUserId.mockResolvedValue('ws-canonical')
  })

  it('returns 401 JSON for unauthenticated callers (never 307 redirect)', async () => {
    mocks.authBot.mockResolvedValue({ ok: false, status: 401, error: '인증이 필요합니다.' })
    const res = await botGet(
      new NextRequest('https://app.example/api/bot/analytics/product-intelligence', { method: 'GET' }),
    )
    expect(res.status).toBe(401)
    expect(res.headers.get('location')).toBeNull()
    const body = await res.json()
    expect(body.error).toBe('인증이 필요합니다.')
  })

  it('serves summary, section slices, and sku_detail for valid bot token', async () => {
    mocks.authBot.mockResolvedValue({
      ok: true,
      authType: 'bot',
      workspaceUserId: 'ws-canonical',
    })

    const summaryRes = await botGet(
      new NextRequest('https://app.example/api/bot/analytics/product-intelligence?section=summary&period=latest_month', {
        headers: { authorization: 'Bearer bot-token' },
      }),
    )
    expect(summaryRes.status).toBe(200)
    const summaryJson = await summaryRes.json()
    expect(summaryJson.section).toBe('summary')
    expect(summaryJson.kpi.confirmedSalesKrw).toBe(206_917_508)
    expect(summaryJson.bestProducts).toBeUndefined()

    const badDetailRes = await botGet(
      new NextRequest('https://app.example/api/bot/analytics/product-intelligence?section=sku_detail', {
        headers: { 'x-bot-token': 'bot-token' },
      }),
    )
    expect(badDetailRes.status).toBe(400)

    mocks.getSkuDetail.mockResolvedValue({ sku: '101542-0001', productName: 'CABOSS 미니스텝퍼' })
    const detailRes = await botGet(
      new NextRequest('https://app.example/api/bot/analytics/product-intelligence?section=sku_detail&sku=101542-0001', {
        headers: { 'x-bot-token': 'bot-token' },
      }),
    )
    expect(detailRes.status).toBe(200)
    const detailJson = await detailRes.json()
    expect(detailJson.found).toBe(true)
    expect(detailJson.detail.sku).toBe('101542-0001')

    // section=dead_stock supports limit=2000, default general_only & includeReserveExcluded=false
    const deadStockRes = await botGet(
      new NextRequest('https://app.example/api/bot/analytics/product-intelligence?section=dead_stock&limit=2000', {
        headers: { authorization: 'Bearer bot-token' },
      }),
    )
    expect(deadStockRes.status).toBe(200)
    expect(mocks.getData).toHaveBeenLastCalledWith(
      expect.objectContaining({
        section: 'dead_stock',
        deadStockLimit: 2000,
        warehouseScope: 'general_only',
        includeReserveExcluded: false,
      }),
    )

    // Opt-in includeReserveExcluded=1 & warehouseScope=all forwarded cleanly
    const allRes = await botGet(
      new NextRequest(
        'https://app.example/api/bot/analytics/product-intelligence?section=dead_stock&warehouseScope=all&includeReserveExcluded=1',
        { headers: { authorization: 'Bearer bot-token' } },
      ),
    )
    expect(allRes.status).toBe(200)
    expect(mocks.getData).toHaveBeenLastCalledWith(
      expect.objectContaining({
        warehouseScope: 'all',
        includeReserveExcluded: true,
      }),
    )
  })

  it('enforces /analytics menu access for session callers', async () => {
    mocks.authBot.mockResolvedValue({
      ok: true,
      authType: 'session',
      sessionUserId: 'staff-1',
    })
    mocks.assertMenuAccess.mockRejectedValue(new Error('권한 없음'))

    const res = await botGet(
      new NextRequest('https://app.example/api/bot/analytics/product-intelligence'),
    )
    expect(res.status).toBe(403)
  })

  it('serves Excel (.xlsx) download from /api/analytics/product-intelligence/export with /inventory/dead-stock permission and filters', async () => {
    mocks.authBot.mockResolvedValue({
      ok: true,
      authType: 'session',
      sessionUserId: 'staff-dead-stock',
    })
    mocks.assertMenuAccess.mockImplementation(async (menu: string) => {
      if (menu !== '/inventory/dead-stock') throw new Error('권한 없음')
    })
    mocks.getData.mockResolvedValue({
      ...samplePayload,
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
    })

    const res = await exportGet(
      new NextRequest(
        'https://app.example/api/analytics/product-intelligence/export?deadStockFilter=all_risk&zone=1%EC%B0%BD%EA%B3%A0&sort=capital',
      ),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('spreadsheetml.sheet')
    expect(res.headers.get('content-disposition')).toContain('.xlsx')
    expect(mocks.getData).toHaveBeenLastCalledWith(
      expect.objectContaining({
        section: 'dead_stock',
        deadStockLimit: 5000,
      }),
    )
  })
})
