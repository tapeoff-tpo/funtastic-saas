// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getTableName, type Table } from 'drizzle-orm'
import type { HistoricalBulkCandidate } from './historical-bulk-outbound'

vi.mock('./inbound-board-store', () => ({ listScheduledDomesticInbound: async () => [] }))

const state = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
  sku: '100001-0001',
  productName: '테스트 상품',
  domesticStock: 50,
  pipelineQuantity: 0,
  outboundDate: null as string | null,
  monthlyOutgoing: 100,
  currentMonthOutgoing: null as number | null,
  historicalBulk: null as HistoricalBulkCandidate | null,
  snapshot: null as Record<string, unknown> | null,
  transactionReads: 0,
  ensure: vi.fn(),
  cleanup: vi.fn(async () => ({})),
  write: vi.fn(),
}))

vi.mock('@/lib/db', () => {
  function query(data: unknown, limitedData?: unknown) {
    const result = {
      where: () => result,
      groupBy: () => result,
      orderBy: () => result,
      limit: async () => limitedData ?? data,
      then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => Promise.resolve(data).then(resolve, reject),
    }
    return result
  }
  const tx = {
    execute: async () => undefined,
    select: () => ({
      from: () => ({
        where: async () => {
          state.transactionReads += 1
          return [
            { ...state.current, rawData: { ...(state.current.rawData as Record<string, unknown>) } },
            ...(state.pipelineQuantity > 0 ? [{
              id: 'inbound', sku: state.sku,
              status: state.outboundDate ? 'completed' : 'purchase_completed',
              outboundDate: state.outboundDate,
              actualPurchaseQuantity: state.pipelineQuantity, rawData: {},
            }] : []),
          ]
        },
      }),
    }),
    update: () => { state.write('update'); return {
      set: (values: Record<string, unknown>) => ({
        where: async () => { state.current = { ...state.current, ...values } },
      }),
    } },
    insert: () => { state.write('insert'); return {
      values: async (value: { snapshot: Record<string, unknown> }) => { state.snapshot = value.snapshot },
    } },
  }
  return {
    db: {
      select: (selection: Record<string, unknown>) => ({
        from: (table: Table) => {
          if (getTableName(table) === 'china_warehouse_inventory') return query([])
          if ('specialPriceCny' in selection) return query([{ sku: state.sku, specialPriceCny: '10', newCostCny: null }])
          if ('metadata' in selection) return query([{
            sku: state.sku, productName: state.productName,
            metadata: { esa009m: { '특가(元)': '10' } }, purchasingStatus: null,
          }])
          if (!('availableStock' in selection)) return query([], [])
          if (!('optionName' in selection)) return query([])
          return query([{ sku: state.sku, productName: state.productName, optionName: '단품', availableStock: state.domesticStock }])
        },
      }),
      transaction: async (callback: (transaction: typeof tx) => unknown) => callback(tx),
    },
  }
})
vi.mock('./purchase-budget-comparison-store', () => ({ ensurePurchaseBudgetComparisonSchema: state.ensure }))
vi.mock('./purchase-order-retention', () => ({
  cleanupExpiredEcountPurchaseOrderRows: state.cleanup,
  getPurchaseOrderRetentionCutoffDate: () => '2026-08-21',
}))
vi.mock('@/lib/new-products/cny-cost', () => ({ getLatestCnyKrwReferenceRate: async () => ({ rate: 200 }) }))
vi.mock('./items', () => ({
  getSkuOutgoingMetrics: async () => new Map([[state.sku, {
    currentMonthOutgoing: state.currentMonthOutgoing ?? state.monthlyOutgoing,
    threeMonthAverageOutgoing: state.monthlyOutgoing,
  }]]),
}))
vi.mock('./historical-bulk-outbound', () => ({
  getHistoricalBulkCandidates: async () => state.historicalBulk
    ? new Map([[state.sku, state.historicalBulk]]) : new Map(),
}))

import { generatePurchaseRecommendations, previewShortMeetingPurchaseRecommendations } from './purchase-recommendations'
import { getPurchaseReviewReason, getRecommendationBasis } from './recommendation-basis'

beforeEach(() => {
  state.sku = '100001-0001'
  state.productName = '테스트 상품'
  state.domesticStock = 50
  state.pipelineQuantity = 0
  state.outboundDate = null
  state.monthlyOutgoing = 100
  state.currentMonthOutgoing = null
  state.historicalBulk = null
  state.current = {
    id: 'existing', sku: state.sku, productName: state.productName, optionName: '단품',
    status: 'requested', batchId: 'batch', requestedQuantity: 100,
    actualPurchaseQuantity: null, chinaReceivedQuantity: null, costExchangeRateKrw: null,
    rawData: { source: 'auto_purchase_recommendation' },
  }
  state.snapshot = null
  state.transactionReads = 0
  state.ensure.mockClear()
  state.cleanup.mockClear()
  state.write.mockClear()
})

describe('adjusted historical outbound in automatic recommendations', () => {
  beforeEach(() => {
    state.sku = '111439-0001'
    state.productName = '압스 휴대용 금욕케이스'
    state.current = { ...state.current, sku: state.sku, productName: state.productName, requestedQuantity: 170 }
    state.domesticStock = 105
    state.pipelineQuantity = 130
    state.currentMonthOutgoing = 287
    state.historicalBulk = {
      date: '2026-09-14', kind: 'bulk_day', excludedQuantity: 900,
      originalAverage: 312, adjustedAverage: 12, adjustedRecentCompletedMonths: [12, 5],
    }
  })

  it('uses the verified ordinary baseline and keeps actual November outbound visible', async () => {
    state.monthlyOutgoing = 312
    await generatePurchaseRecommendations({
      userId: 'workspace', requestedByUserId: 'actor', targetStockMonths: 1.3,
    })
    expect(state.current).toMatchObject({
      requestedQuantity: 0,
      rawData: {
        averageMonthlyOutgoing: 12, currentMonthOutgoing: 287,
        effectiveMonthlyOutgoing: 24, targetStockQuantity: 32,
        availableStockWithPipeline: 235, historicalBulkAdjustment: { applied: true, excludedQuantity: 900 },
      },
    })
  })

  it('flags the evidence but does not subtract it from a different stored average', async () => {
    state.monthlyOutgoing = 310
    await generatePurchaseRecommendations({
      userId: 'workspace', requestedByUserId: 'actor', targetStockMonths: 1.3,
    })
    expect(state.current).toMatchObject({
      requestedQuantity: 170,
      rawData: { averageMonthlyOutgoing: 310, historicalBulkAdjustment: { applied: false } },
    })
  })
})

describe('budget recommendation comparison capture', () => {
  it('captures actual review quantities before and after the normal budget allocation in the same transaction', async () => {
    const result = await generatePurchaseRecommendations({
      userId: 'workspace', requestedByUserId: 'actor', targetStockMonths: 1.5,
      budgetKrw: 126_000, now: new Date('2026-10-21T02:00:00.000Z'),
    })
    expect(result.created).toBe(0)
    expect(state.current.requestedQuantity).toBe(60)
    expect(state.ensure).toHaveBeenCalledOnce()
    expect(state.transactionReads).toBe(2)
    expect(state.snapshot).toMatchObject({
      targetStockMonths: 1.5, budgetKrw: 126_000, spentBudgetKrw: 126_000,
      rows: [{ sku: '100001-0001', beforeQuantity: 100, baselineQuantity: 100, allocatedQuantity: 60, afterQuantity: 60, change: '수량 감소' }],
    })
  })

  it('keeps a fully excluded prior SKU in the comparison even when it disappears from the review list', async () => {
    await generatePurchaseRecommendations({
      userId: 'workspace', requestedByUserId: 'actor', targetStockMonths: 1.5,
      budgetKrw: 1, now: new Date('2026-10-21T02:00:00.000Z'),
    })
    expect(state.current.requestedQuantity).toBe(0)
    expect(state.snapshot).toMatchObject({
      rows: [{ sku: '100001-0001', beforeQuantity: 100, baselineQuantity: 100, afterQuantity: 0, change: '제외', reason: '예산 제한' }],
    })
  })

  it('does not create a comparison when no budget was requested', async () => {
    await generatePurchaseRecommendations({
      userId: 'workspace', requestedByUserId: 'actor', targetStockMonths: 1.5,
      now: new Date('2026-10-21T02:00:00.000Z'),
    })
    expect(state.current.requestedQuantity).toBe(100)
    expect(state.ensure).not.toHaveBeenCalled()
    expect(state.transactionReads).toBe(1)
    expect(state.snapshot).toBeNull()
  })
})

it('uses China outbound plus five calendar days to forecast the domestic stockout gap', async () => {
  state.domesticStock = 0
  state.monthlyOutgoing = 14
  state.pipelineQuantity = 20
  state.outboundDate = '2026-11-26'

  await generatePurchaseRecommendations({
    userId: 'workspace', requestedByUserId: 'actor', targetStockMonths: 1.3,
    now: new Date('2026-11-30T03:00:00Z'),
  })

  expect(state.current).toMatchObject({
    requestedQuantity: 0,
    rawData: {
      pipelineQuantity: 20,
      domesticStockoutDays: 0,
      domesticStockoutGapDays: 1,
      domesticInboundCoversTarget: true,
      domesticInboundDate: '2026-12-01',
    },
  })
  expect(getPurchaseReviewReason(state.current.rawData as Record<string, unknown>, 0)).toEqual({
    main: '입고 예정으로 발주 불필요',
    detail: '입고 예정 20개 · 목표 19개 · 첫 입고 예정 2026-12-01',
  })

  await generatePurchaseRecommendations({
    userId: 'workspace', requestedByUserId: 'actor', targetStockMonths: 1.3,
    now: new Date('2026-12-01T03:00:00Z'),
  })

  expect(state.current).toMatchObject({
    requestedQuantity: 0,
    rawData: { domesticInboundCoversTarget: true, domesticInboundDate: '2026-12-01' },
  })
  expect(state.current.rawData).not.toHaveProperty('domesticStockoutDays')
})

describe('Mini Stepper 60 percent MOQ gate', () => {
  it('preserves the shortage, holds a small top-up, and explains the domestic stock warning', async () => {
    state.sku = '101542-0001'
    state.productName = 'CABOSS 미니스텝퍼'
    state.current = { ...state.current, sku: state.sku, productName: state.productName, requestedQuantity: 300 }
    state.monthlyOutgoing = 275
    state.domesticStock = -47
    state.pipelineQuantity = 400

    await generatePurchaseRecommendations({
      userId: 'workspace', requestedByUserId: 'actor', targetStockMonths: 1.3, budgetKrw: 1_000_000,
    })

    expect(state.current).toMatchObject({
      requestedQuantity: 0,
      rawData: {
        targetStockQuantity: 358, availableStockWithPipeline: 353, baseRecommendedQuantity: 5,
        moqAdjustedQuantity: 0, allocatedQuantity: 0,
        moqStockReview: { reorderStockPercent: 60, deferred: true, domesticOutOfStock: true, pipelineQuantity: 400 },
      },
    })
    expect(getRecommendationBasis(state.current.rawData as Record<string, unknown>, null)?.notes
      .map((note) => note.label)).toEqual([
      '판매 유지',
      'MOQ 발주 보류 · 목표재고의 98.6% 확보 · 60% 이하에서 발주검토',
      '국내재고 부족 · 진행 중 400개 국내 입고 예정일 확인',
      '진행 중 발주 400',
    ])
  })

  it.each([
    { sku: '101542-0001', name: 'CABOSS 미니스텝퍼', stock: 181, quantity: 0 },
    { sku: '101542-0001', name: 'CABOSS 미니스텝퍼', stock: 180, quantity: 300 },
    { sku: '101542-0001', name: 'CABOSS 미니스텝퍼', stock: 179, quantity: 300 },
    { sku: '123456-0001', name: '테피 USB 캔들라이터', stock: 290, quantity: 200 },
  ])('recommends $quantity for $name with $stock of 300 units available', async ({ sku, name, stock, quantity }) => {
    state.sku = sku
    state.productName = name
    state.current = { ...state.current, sku, productName: name }
    state.monthlyOutgoing = 250
    state.domesticStock = stock

    await generatePurchaseRecommendations({
      userId: 'workspace', requestedByUserId: 'actor', targetStockMonths: 1.2,
    })

    expect(state.current.requestedQuantity).toBe(quantity)
  })
})


describe('short-meeting purchase forecast', () => {
  it('forecasts first-round and later combined outbound without changing stock or saved purchase records', async () => {
    state.pipelineQuantity = 40
    const originalRow = structuredClone(state.current)
    const forecast = (quantity: number) => previewShortMeetingPurchaseRecommendations({
      userId: 'workspace', targetStockMonths: 1.5,
      outgoingBySku: new Map([[state.sku, quantity]]), now: new Date('2026-10-21T02:00:00.000Z'),
    })

    const first = await forecast(10)
    const combined = await forecast(17)
    expect(first[0]).toMatchObject({ sku: state.sku, domesticAvailableStock: 40, pipelineQuantity: 40, availableStockWithPipeline: 80 })
    expect(combined[0]).toMatchObject({ sku: state.sku, domesticAvailableStock: 33, pipelineQuantity: 40, availableStockWithPipeline: 73 })
    expect(state.domesticStock).toBe(50)
    expect(state.current).toEqual(originalRow)
    expect(state.write).not.toHaveBeenCalled()
    expect(state.cleanup).not.toHaveBeenCalled()
    expect(state.ensure).not.toHaveBeenCalled()
  })

  it('uses the same recommendation as review after both rounds leave stock, without changing stored records', async () => {
    state.pipelineQuantity = 40
    const originalRow = structuredClone(state.current)
    const now = new Date('2026-10-21T02:00:00.000Z')
    const preview = await previewShortMeetingPurchaseRecommendations({
      userId: 'workspace', targetStockMonths: 1.5,
      outgoingBySku: new Map([[state.sku, 10 + 7]]), now,
    })

    expect(preview).toHaveLength(1)
    expect(preview[0]).toMatchObject({
      sku: state.sku, domesticAvailableStock: 33, chinaAvailableStock: 0,
      pipelineQuantity: 40, availableStockWithPipeline: 73, relatedOption: false,
    })
    expect(state.current).toEqual(originalRow)
    expect(state.domesticStock).toBe(50)
    expect(state.write).not.toHaveBeenCalled()
    expect(state.cleanup).not.toHaveBeenCalled()
    expect(state.ensure).not.toHaveBeenCalled()

    // Compare against the existing review generator with that same stock decrease
    // represented in its input, then verify both paths recommend the same quantity.
    state.domesticStock -= 17
    await generatePurchaseRecommendations({ userId: 'workspace', requestedByUserId: 'actor', targetStockMonths: 1.5, now })
    expect(preview[0]?.recommendedQuantity).toBe(state.current.requestedQuantity)
    expect(state.write).toHaveBeenCalledWith('update')
    expect(state.cleanup).toHaveBeenCalledOnce()
  })

  it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN])('rejects invalid outgoing quantity %s before accessing purchasing data', async (quantity) => {
    await expect(previewShortMeetingPurchaseRecommendations({
      userId: 'workspace', targetStockMonths: 1.5, outgoingBySku: new Map([[state.sku, quantity]]),
    })).rejects.toThrow('당일 출고수량이 올바르지 않습니다.')
    expect(state.transactionReads).toBe(0)
    expect(state.write).not.toHaveBeenCalled()
    expect(state.cleanup).not.toHaveBeenCalled()
  })
})
