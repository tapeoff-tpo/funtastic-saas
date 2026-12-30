import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect, QueryBuilder } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { purchaseRequestItems } from '@/lib/db/schema'

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  outgoing: vi.fn(async () => new Map()),
  received: vi.fn(async () => new Map<string, number>()),
  warehouses: vi.fn(async () => new Map<string, string>()),
}))
vi.mock('@/lib/db', () => ({ db: mocks }))
vi.mock('./purchase-source-warehouse', () => ({ resolvePurchaseSourceWarehouses: mocks.warehouses }))
vi.mock('./purchase-payment-tracking', () => ({ ensurePurchasePaymentTrackingSchema: async () => {} }))
vi.mock('./purchase-inspection-issues', () => ({ ensurePurchaseInspectionIssueSchema: async () => {} }))
vi.mock('./saas-china-outbound', async (importOriginal) => ({
  ...await importOriginal<typeof import('./saas-china-outbound')>(),
  ensureSaasChinaOutboundSchema: async () => {},
}))
vi.mock('./inbound-board-store', () => ({
  getDomesticReceivedDatesByPurchaseId: async () => new Map(),
  getDomesticReceivedQuantitiesByPurchaseId: mocks.received,
}))
vi.mock('./items', async (importOriginal) => ({
  ...await importOriginal<typeof import('./items')>(),
  getSkuOutgoingMetrics: mocks.outgoing,
}))
import { getPurchaseRequests, getPurchaseReviewList } from './purchase-requests'
import { getDomesticInboundScheduleLabel, getDomesticStockoutLabel, getPurchaseReviewReason, getRecommendationBasis } from './recommendation-basis'

beforeEach(() => vi.clearAllMocks())
afterEach(() => vi.useRealTimers())

describe('purchase list summary reads', () => {
  it.each([
    [null, {}, null, '없음'],
    ['completed', { domesticInboundDate: '2026-12-04' }, null, '없음'],
    ['purchase_completed', { domesticStockoutCalculatedOn: '2026-12-01' }, '2026-11-26', '2026-12-10 추정 · 발주 후 약 2주'],
    ['purchase_completed', { domesticStockoutCalculatedOn: '2026-12-01' }, '2026-11-28', '2026-12-12 추정 · 발주 후 약 2주'],
    ['inspecting', {}, '2026-11-26', '2026-12-10 추정 · 발주 후 약 2주'],
    ['china_arrived', {}, '2026-11-26', '2026-12-06 추정 · 발주 후 약 10일'],
    ['outbound_requested', {}, '2026-11-26', '2026-12-01 추정 · 발주 후 약 5일'],
    ['completed', {}, '2026-11-26', '2026-12-01 추정 · 발주 후 약 5일'],
    ['purchased', {}, '2026-11-26', '2026-12-10 추정 · 발주 후 약 2주'],
    ['completed', { domesticInboundDate: '2026-12-04' }, '2026-11-26', '2026-12-04 예정'],
  ])('shows the domestic inbound schedule for stage %s', (stage, rawData, recentOrderDate, expected) => {
    expect(getDomesticInboundScheduleLabel(rawData, stage, recentOrderDate)).toBe(expected)
  })

  it('keeps a historical bulk correction visible in both reasons after a review becomes zero', async () => {
    const sku = '111439-0001'
    const productName = '압스 휴대용 금욕케이스'
    const historicalBulkAdjustment = {
      date: '2026-09-10', kind: 'order', excludedQuantity: 300,
      originalAverage: 250, adjustedAverage: 150, applied: true,
    }
    mocks.select.mockImplementation((fields: Record<string, SQL>) => {
      if ('rawHoldReason' in fields) {
        expect(new PgDialect().sqlToQuery(fields.rawHoldReason).sql).toContain("'historicalBulkAdjustment'")
      }
      const result = 'rawHoldReason' in fields
        ? [{
          id: 'saved-review', sku, productName, requestedQuantity: 0, rawData: {},
          rawDataSource: 'auto_purchase_recommendation',
          rawHoldReason: { historicalBulkAdjustment, targetStockQuantity: 195, availableStockWithPipeline: 200 },
        }]
        : 'purchasingStatusNote' in fields ? [{ sku, productName }] : []
      const builder = {
        from: () => builder, where: () => builder, orderBy: () => builder,
        groupBy: () => builder,
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
      }
      return builder
    })

    const { items } = await getPurchaseReviewList({ userId: 'owner' })
    const [item] = items
    expect(item).toMatchObject({ sku, id: null, requestedQuantity: 0, reviewStatus: 'not_required' })
    const label = '2026-09-10 일회성 대량 주문 300개 제외 · 3개월 평균 250개 → 150개'
    expect(getPurchaseReviewReason(item.rawData, item.requestedQuantity)).toEqual({
      main: '목표 재고 확보', detail: `목표 195개 · 확보 200개 · ${label}`,
    })
    expect(getRecommendationBasis(item.rawData, item.purchaseReviewMetrics)?.notes).toContainEqual({ label, className: 'text-amber-700' })
  })

  it('distinguishes a bulk candidate from a correction and preserves the purchase decision', () => {
    const rawData = {
      source: 'auto_purchase_recommendation',
      historicalBulkAdjustment: {
        date: '2026-09-10', kind: 'bulk_day', excludedQuantity: 300,
        originalAverage: 250, adjustedAverage: 150, applied: false,
      },
      baseRecommendedQuantity: 20, purchaseMinimumAdjustedQuantity: 20, allocatedQuantity: 20,
    }
    const label = '2026-09-10 대량 출고 300개 · 저장 평균과 출고 근거 확인 필요 · 보정 보류'
    expect(getPurchaseReviewReason(rawData, 20)).toEqual({ main: '목표 재고까지 20개 부족', detail: label })
    expect(getRecommendationBasis(rawData, null)?.notes).toContainEqual({ label, className: 'text-amber-700' })
  })

  it.each([
    { stage: 'purchase_completed', received: 0, inProgress: true },
    { stage: 'inspecting', received: 0, inProgress: true },
    { stage: 'china_arrived', received: 0, inProgress: true },
    { stage: 'outbound_requested', received: 0, inProgress: true },
    { stage: 'completed', received: 8, inProgress: true },
    { stage: 'completed', received: 10, inProgress: false },
    { stage: 'purchased', received: 0, inProgress: false },
    { stage: 'purchased', received: 0, inProgress: false, orderDate: '2026-11-03' },
    { stage: 'purchase_completed', received: 0, inProgress: true, orderDate: '2026-11-02', hideDate: true },
  ])('prioritizes new purchases before sooner stockouts with active residual units (%j)', async ({ stage, received, inProgress, orderDate = '2026-11-26', hideDate = false }) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T03:00:00Z'))
    const sku = '101542-0001'
    const productName = 'CABOSS 미니스텝퍼'
    mocks.received.mockResolvedValueOnce(new Map([['in-flight', received]]))
    const stockReview = {
      reorderStockPercent: 60,
      availableStockPercent: (353 / 358) * 100,
      deferred: true,
      domesticOutOfStock: true,
      pipelineQuantity: 400,
    }
    mocks.select.mockImplementation((fields: Record<string, SQL>) => {
      const isOngoingStageQuery = 'id' in fields && 'status' in fields && 'chinaReceivedQuantity' in fields
      const result = 'rawMoqStockReview' in fields
        ? [{
          id: 'saved-review', sku, productName, requestedQuantity: 0, rawData: {},
          rawDataSource: 'auto_purchase_recommendation', rawStockCoverageMonths: '1.3',
          rawMoqStockReview: stockReview,
          rawDomesticStockoutDays: 0, rawDomesticStockoutCalculatedOn: '2026-11-26',
        }, {
          id: 'long-stockout', sku: '100001-0001', productName: '다른 상품', requestedQuantity: 20, rawData: {},
          rawDataSource: 'auto_purchase_recommendation',
          rawDomesticStockoutDays: 3, rawDomesticStockoutGapDays: 5,
        }, {
          id: 'priority-review', sku: '109999-0001', productName: '우선 발주 상품', requestedQuantity: 10, rawData: {},
          rawDataSource: 'auto_purchase_recommendation',
          rawDomesticStockoutDays: 2, rawDomesticStockoutGapDays: 1, rawDomesticStockoutCalculatedOn: '2026-11-26',
        }]
        : 'purchasingStatusNote' in fields ? [
          { sku, productName },
          { sku: '100001-0001', productName: '다른 상품' },
          { sku: '109999-0001', productName: '우선 발주 상품' },
        ] : isOngoingStageQuery
          ? [{
            id: 'in-flight', sku: '109999-0001', status: stage, requestedQuantity: 10,
            actualPurchaseQuantity: 10, chinaReceivedQuantity: 10, rawData: { saasChinaMode: true },
            requestDate: orderDate, purchaseManagementCode: `${orderDate.replaceAll('-', '')}-5-3`,
          }]
          : []
      const builder = {
        from: () => builder,
        where: (condition: SQL) => {
          if (isOngoingStageQuery) {
            expect(new PgDialect().sqlToQuery(condition).params.slice(1)).toEqual([
              'purchased', 'purchase_completed', 'inspecting', 'china_arrived', 'outbound_requested', 'completed',
            ])
          }
          return builder
        },
        orderBy: () => builder,
        groupBy: () => builder,
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
      }
      return builder
    })

    const normal = await getPurchaseReviewList({ userId: 'owner' })
    expect(normal.items.find((item) => item.sku === '109999-0001')?.orderProgressLabel)
      .toBe(received === 10 || hideDate ? '진행 발주 없음' : `발주 진행 · 발주일 ${orderDate}`)
    const ranked = inProgress ? ['100001-0001', '109999-0001'] : ['109999-0001', '100001-0001']
    expect(normal.items.map((item) => [item.sku, item.purchasePriorityRank])).toEqual([
      [ranked[0], 1], [ranked[1], 2], [sku, null],
    ])
    mocks.received.mockResolvedValueOnce(new Map([['in-flight', received]]))
    const { items } = await getPurchaseReviewList({ userId: 'owner', stockoutOnly: true })
    expect(items.map((item) => [item.sku, item.purchasePriorityRank])).toEqual([
      [ranked[0], 1], [ranked[1], 2], [sku, null],
    ])
    mocks.received.mockResolvedValueOnce(new Map([['in-flight', received]]))
    const descending = await getPurchaseReviewList({ userId: 'owner', stockoutOnly: true, sort: 'priority', order: 'desc' })
    expect(descending.items.map((item) => [item.sku, item.purchasePriorityRank])).toEqual([
      [ranked[1], 2], [ranked[0], 1], [sku, null],
    ])
    const byStockoutDays = await getPurchaseReviewList({ userId: 'owner', stockoutOnly: true, sort: 'domesticStockout', order: 'asc' })
    expect(byStockoutDays.items.map((item) => item.sku)).toEqual([sku, '109999-0001', '100001-0001'])
    const monitoring = items[2]
    expect(monitoring).toMatchObject({ sku, id: null, requestedQuantity: 0, reviewStatus: 'not_required' })
    expect(getDomesticStockoutLabel(monitoring.rawData)).toBe('국내 재고 당일 소진 예상 · 국내 입고일 확인 필요 (2026-11-26 계산)')
    expect(getRecommendationBasis(monitoring.rawData, monitoring.purchaseReviewMetrics)?.notes.map(({ label }) => label)).toEqual([
      'MOQ 발주 보류 · 목표재고의 98.6% 확보 · 60% 이하에서 발주검토',
      '국내재고 부족 · 진행 중 400개 국내 입고 예정일 확인',
    ])
  })

  it.each([
    {
      reason: 'a missing component',
      fixedSetPurchase: { unitsPerSet: 6, incomplete: true },
      notes: ['세트 발주 보류 · 구성품 확인 필요'],
    },
    {
      reason: 'insufficient budget',
      fixedSetPurchase: { unitsPerSet: 6, availableSets: 3, targetSets: 28, recommendedSets: 30, averageMonthlyOutgoingSets: 10.7 },
      notes: [
        '세트 발주 · 3개월 실출고 평균 10.7세트 · 확보 3세트 / 목표 28세트 · 추천 30세트 × 6개',
        '예산 조정 180 → 0',
      ],
    },
  ])('keeps the fixed set note visible in the default review list after $reason results in no orderable row', async ({ fixedSetPurchase, notes }) => {
    const sku = '112226-0007'
    const productName = '챔버트 씰링스티커 종이봉투 세트'
    mocks.select.mockImplementation((fields: Record<string, SQL>) => {
      const result = 'rawFixedSetPurchase' in fields
        ? [{
          id: 'saved-review', sku, productName, requestedQuantity: 0, rawData: {},
          rawDataSource: 'auto_purchase_recommendation', rawFixedSetPurchase: fixedSetPurchase, rawAllocatedQuantity: 0,
        }]
        : 'purchasingStatusNote' in fields ? [{ sku, productName }] : []
      const builder = {
        from: () => builder, where: () => builder, orderBy: () => builder,
        groupBy: () => builder,
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
      }
      return builder
    })

    const { items } = await getPurchaseReviewList({ userId: 'owner' })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ id: null, requestedQuantity: 0, reviewStatus: 'not_required' })
    expect(getRecommendationBasis(items[0].rawData, items[0].purchaseReviewMetrics)?.notes.map(({ label }) => label)).toEqual(notes)
    expect(mocks.outgoing).toHaveBeenCalledExactlyOnceWith('owner', [sku], undefined, 'full', new Set([
      '112226-0001', '112226-0002', '112226-0003', '112226-0004',
      '112226-0005', '112226-0006', '112226-0007',
    ]))
  })

  it('shows the fixed-set basis instead of an ordinary sibling option recommendation', () => {
    const notes = getRecommendationBasis({
      source: 'auto_purchase_recommendation',
      fixedSetPurchase: {
        unitsPerSet: 6, availableSets: 3, targetSets: 28,
        recommendedSets: 30, averageMonthlyOutgoingSets: 10.7,
      },
      baseRecommendedQuantity: 149,
      allocatedQuantity: 180,
      siblingOptionBundleGroupName: '챔버트 씰링스티커 종이봉투 세트',
      siblingOptionBundleQuantity: 10,
    }, undefined)?.notes.map(({ label }) => label)
    expect(notes).toEqual([
      '세트 발주 · 3개월 실출고 평균 10.7세트 · 확보 3세트 / 목표 28세트 · 추천 30세트 × 6개',
    ])
  })

  it('combines status and delay counts while keeping search out of global status badges', async () => {
    const selectedFields: Array<Record<string, SQL>> = []
    const clauses: SQL[] = []
    const results = [[], [{ total: 0 }], [
      { status: 'purchased', total: 20, overduePurchaseRequestCount: 3, overduePurchaseCompletedCount: 0 },
      { status: 'purchase_completed', total: 12, overduePurchaseRequestCount: 0, overduePurchaseCompletedCount: 4 },
      { status: 'inspecting', total: 6, overduePurchaseRequestCount: 0, overduePurchaseCompletedCount: 2 },
    ], []]
    mocks.select.mockImplementation((fields) => {
      const index = selectedFields.length
      selectedFields.push(fields)
      const builder = {
        from: () => builder,
        leftJoin: () => builder,
        where: (condition: SQL) => { clauses[index] = condition; return builder },
        orderBy: () => builder,
        limit: () => builder,
        offset: () => Promise.resolve(results[index]),
        groupBy: () => Promise.resolve(results[index]),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(results[index]).then(resolve),
      }
      return builder
    })

    const result = await getPurchaseRequests({ userId: 'owner', status: 'purchased', search: '켈디', page: 1, pageSize: 50 })
    expect(mocks.select).toHaveBeenCalledTimes(4)
    expect(result).toMatchObject({
      statusCounts: { purchased: 20, purchase_completed: 12, inspecting: 6 },
      overduePurchaseRequestCount: 3,
      overduePurchaseCompletedCount: 6,
      overduePurchasedCount: 6,
      overdueTotalCount: 9,
    })
    const dialect = new PgDialect()
    const statusScope = dialect.sqlToQuery(clauses[2])
    expect(statusScope.params).toContain('owner')
    expect(statusScope.params).not.toContain('%켈디%')
    const requested = dialect.sqlToQuery(selectedFields[2].overduePurchaseRequestCount)
    const completed = dialect.sqlToQuery(selectedFields[2].overduePurchaseCompletedCount)
    for (const query of [requested, completed]) {
      expect(query.sql).toContain('FILTER (WHERE')
      expect(query.sql).toContain("CURRENT_DATE - INTERVAL '7 days'")
      expect(query.params).toContain('owner')
      expect(query.params).toContain('%켈디%')
    }
    expect(requested.params).toContain('purchased')
    expect(requested.sql).toContain('"request_date"')
    expect(completed.params).toContain('purchase_completed')
    expect(completed.params).toContain('inspecting')
    expect(completed.sql).toContain('"outbound_expected_date"')
  })

  it('applies warehouse matches to both the paginated list and its total', async () => {
    const candidates = [
      { id: 'manual', inboundWarehouseCode: '중국창고', rawData: { arrivalWarehouseCode: '대량창고' } },
      { id: 'source', inboundWarehouseCode: null, rawData: {} },
      { id: 'china', inboundWarehouseCode: '중국창고', rawData: {} },
      { id: 'unknown', inboundWarehouseCode: null, rawData: {} },
    ]
    mocks.warehouses.mockResolvedValueOnce(new Map([['source', '대량창고']]))
    const results = [candidates, [], [{ total: 2 }], [], [{ id: 'manual' }, { id: 'source' }]]
    const clauses: SQL[] = []
    const offsets: number[] = []
    let queryIndex = 0
    mocks.select.mockImplementation(() => {
      const index = queryIndex++
      const result = results[index]
      const builder = {
        from: () => builder, leftJoin: () => builder,
        where: (condition: SQL) => { clauses[index] = condition; return builder },
        orderBy: () => builder, limit: () => builder,
        offset: (offset: number) => { offsets.push(offset); return Promise.resolve(result) },
        groupBy: () => Promise.resolve(result),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
      }
      return builder
    })

    const result = await getPurchaseRequests({
      userId: 'owner', status: 'purchased', arrivalWarehouse: '대량창고', page: 2, pageSize: 1, includeMatchingIds: true,
    })
    expect(result.total).toBe(2)
    expect(result.matchingIds).toEqual(['manual', 'source'])
    expect(offsets).toEqual([1])
    expect(mocks.warehouses).toHaveBeenCalledWith('owner', candidates)
    const dialect = new PgDialect()
    for (const condition of [clauses[1], clauses[2], clauses[4]]) {
      const query = dialect.sqlToQuery(condition)
      expect(query.params).toContain(JSON.stringify(['manual', 'source']))
      expect(query.sql).toContain('jsonb_array_elements_text')
    }
  })

  it('keeps the linked inventory query qualified when filtering China arrivals by warehouse', async () => {
    mocks.select.mockImplementationOnce((fields: { arrivalInventoryWarehouse: SQL }) => ({
      from: () => ({
        where: (condition: SQL) => {
          const query = new QueryBuilder()
            .select({ arrivalInventoryWarehouse: fields.arrivalInventoryWarehouse })
            .from(purchaseRequestItems)
            .where(condition)
            .toSQL()

          expect(query.sql).toContain('"saas_china_inventory"."id" = "saas_china_purchase_links"."inventory_id"')
          expect(query.sql).toContain('"saas_china_inventory"."user_id" = "saas_china_purchase_links"."user_id"')
          expect(query.sql).toContain('"saas_china_purchase_links"."user_id" = "purchase_request_items"."user_id"')
          expect(query.sql).toContain('"saas_china_purchase_links"."purchase_request_item_id" = "purchase_request_items"."id"')
          return Promise.reject(new Error('candidate query checked'))
        },
      }),
    }))

    await expect(getPurchaseRequests({
      userId: 'owner',
      status: 'china_arrived',
      arrivalWarehouse: '대량창고',
      includeSaasArrival: true,
    })).rejects.toThrow('candidate query checked')
  })

  it('returns zero delay counts for an empty workspace', async () => {
    let queryIndex = 0
    mocks.select.mockImplementation(() => {
      const result = queryIndex++ === 1 ? [{ total: 0 }] : []
      const builder = {
        from: () => builder, leftJoin: () => builder, where: () => builder,
        orderBy: () => builder, limit: () => builder,
        offset: () => Promise.resolve(result), groupBy: () => Promise.resolve(result),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
      }
      return builder
    })
    expect(await getPurchaseRequests({ userId: 'empty', status: 'purchased' })).toMatchObject({
      total: 0, statusCounts: {}, overduePurchaseRequestCount: 0,
      overduePurchaseCompletedCount: 0, overdueTotalCount: 0,
    })
  })
})
