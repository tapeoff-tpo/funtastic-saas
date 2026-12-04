import { beforeEach, describe, expect, it, vi } from 'vitest'

const { dbMock } = vi.hoisted(() => ({ dbMock: { execute: vi.fn(), select: vi.fn() } }))
vi.mock('@/lib/db', () => ({ db: dbMock }))
vi.mock('./purchase-payment-tracking', () => ({ ensurePurchasePaymentTrackingSchema: vi.fn(async () => {}) }))

import { getPurchaseFundLedgerData, type PurchaseFundDebitSourceRow } from './purchase-fund-ledger'

const candidate = (partial: Partial<PurchaseFundDebitSourceRow>): PurchaseFundDebitSourceRow => ({
  id: 'request', status: 'purchase_completed', requestDate: '2026-11-04', outboundExpectedDate: null, createdAt: new Date('2026-11-04T00:00:00Z'), sku: 'B', productName: '상품 B', optionName: null, requestedQuantity: 20, actualPurchaseQuantity: null, purchaseManagementCode: 'BUY-B', supplierOrderNumber: null, costExchangeRateKrw: null, specialPriceCny: '10', newCostCny: null, rawData: {}, ...partial,
})

function mockRows(rows: unknown[], sources: PurchaseFundDebitSourceRow[]) {
  dbMock.select.mockReturnValueOnce({ from: () => ({ where: () => ({ orderBy: async () => rows }) }) })
  dbMock.select.mockReturnValueOnce({ from: () => ({ leftJoin: () => ({ where: async () => sources }) }) })
}

describe('purchase fund overview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    dbMock.execute.mockResolvedValue([{ hasTable: true, hasSourceKeyIndex: true, hasOccurredOnIndex: true, hasRls: true }])
  })

  it('keeps agency remittances outside the legacy balance', async () => {
    mockRows([
      { id: 'legacy', entryType: 'deposit', occurredOn: '2026-12-01', amountKrw: '200000', amountCny: '1000',
        memo: null, missingCostCount: 0, details: {}, voidedAt: null, createdAt: new Date('2026-12-01') },
      { id: 'agency', entryType: 'deposit', occurredOn: '2026-12-02', amountKrw: '10000000', amountCny: '46500',
        memo: null, missingCostCount: 0, details: { remittance: { receivedCny: 50000, feePercent: 3, feeCny: 1500, personalCny: 2000 } },
        voidedAt: null, createdAt: new Date('2026-12-02') },
    ], [])

    const result = await getPurchaseFundLedgerData('workspace', 100, 200)
    expect(result.summary).toMatchObject({ totalDepositedKrw: 200000, balanceCny: 1000 })
    expect(result.entries.map(({ id }) => id)).toEqual(['legacy'])
    expect(result.agencyRemittances).toMatchObject([{ id: 'agency', creditedCny: 46500, feeCny: 1500, personalCny: 2000 }])
  })

  it('does not deduct a purchase request before it moves to purchase-completed', async () => {
    mockRows([{ id: 'deposit', entryType: 'deposit', occurredOn: '2026-11-01', amountKrw: '0', amountCny: '1000', memo: null, supplierOrderNumber: null, missingCostCount: 0, details: {}, voidedAt: null, createdAt: new Date('2026-11-01T00:00:00Z') }], [candidate({ status: 'purchased' })])
    const result = await getPurchaseFundLedgerData('workspace', 100, 200)
    expect(result.summary).toMatchObject({ totalDepositedCny: 1000, totalDebitedCny: 0, balanceCny: 1000, missingCostOrderCount: 0 })
    expect(result.requestReviewItems).toEqual([])
  })

  it('adds a request without counting its already-recorded completed order twice', async () => {
    mockRows([
      { id: 'deposit', entryType: 'deposit', occurredOn: '2026-11-01', amountKrw: '0', amountCny: '1000', memo: null, supplierOrderNumber: null, missingCostCount: 0, details: {}, voidedAt: null, createdAt: new Date('2026-11-01T00:00:00Z') },
      { id: 'debit', entryType: 'purchase_debit', occurredOn: '2026-11-03', amountKrw: '21000', amountCny: '100', memo: null, supplierOrderNumber: '3316362603001063953', missingCostCount: 0, details: { lines: [{ sourcePurchaseItemId: 'old-a', purchaseManagementCode: 'BUY-A', sku: 'A', productName: '상품 A', totalCostYuan: 100 }] }, voidedAt: null, createdAt: new Date('2026-11-03T00:00:00Z') },
    ], [candidate({ id: 'a', sku: 'A', purchaseManagementCode: 'BUY-A' }), candidate({})])
    const result = await getPurchaseFundLedgerData('workspace', 100, 200)
    expect(result.summary).toMatchObject({ totalDepositedCny: 1000, totalDebitedCny: 300, balanceCny: 700 })
    expect(result.monthly[0]).toMatchObject({ depositedCny: 1000, debitedCny: 300 })
  })

  it('does not present a definite balance when an old request and opening have an ambiguous same-day order', async () => {
    mockRows([{ id: 'opening', entryType: 'opening_balance', occurredOn: '2026-11-04', amountKrw: '0', amountCny: '1000', memo: null, supplierOrderNumber: null, missingCostCount: 0, details: {}, voidedAt: null, createdAt: new Date('2026-11-04T03:00:00Z') }], [candidate({ createdAt: new Date('2026-11-01T00:00:00Z'), requestDate: '2026-11-04' })])
    const result = await getPurchaseFundLedgerData('workspace', 100, 200)
    expect(result.summary).toMatchObject({ totalDebitedCny: null, balanceCny: null, missingCostOrderCount: 1 })
    expect(result.summary).toMatchObject({ knownDepositedCny: 1000, knownDebitedCny: 0, knownBalanceCny: 1000 })
    expect(result.missingDebitItems).toMatchObject([{ products: [{ productName: '상품 B', sku: 'B' }], reason: expect.stringContaining('기초잔액') }])
  })

  it('identifies the missing product in an older grouped debit even beyond the recent history limit', async () => {
    mockRows([
      { id: 'old-debit', entryType: 'purchase_debit', occurredOn: '2026-11-04', amountKrw: '2000', amountCny: '10', memo: null, supplierOrderNumber: 'order-1', missingCostCount: 1, details: { lines: [
        { productName: '정상 상품', sku: 'A', totalCostYuan: 10, totalCostKrw: 2000 },
        { productName: '확인할 상품', sku: 'B', optionName: '파랑', totalCostYuan: null, totalCostKrw: null },
      ] }, voidedAt: null, createdAt: new Date('2026-11-04T00:00:00Z') },
      { id: 'deposit', entryType: 'deposit', occurredOn: '2026-11-05', amountKrw: '0', amountCny: '100', memo: null, supplierOrderNumber: null, missingCostCount: 0, details: {}, voidedAt: null, createdAt: new Date('2026-11-05T00:00:00Z') },
    ], [])
    const result = await getPurchaseFundLedgerData('workspace', 1, 200)
    expect(result.entries).toHaveLength(1)
    expect(result.summary.missingCostOrderCount).toBe(1)
    expect(result.missingDebitItems).toEqual([{ id: 'old-debit', occurredOn: '2026-11-04', supplierOrderNumber: 'order-1', reason: expect.stringContaining('원가 미확인'), products: [{ productName: '확인할 상품', sku: 'B', optionName: '파랑' }] }])
  })

  it('uses the source product if the saved debit has no product details', async () => {
    mockRows([{ id: 'debit', entryType: 'purchase_debit', occurredOn: '2026-11-04', amountKrw: '0', amountCny: null, memo: null, supplierOrderNumber: null, sourcePurchaseItemId: 'request', missingCostCount: 1, details: {}, voidedAt: null, createdAt: new Date('2026-11-04T00:00:00Z') }], [candidate({ status: 'purchased' })])
    const result = await getPurchaseFundLedgerData('workspace', 100, 200)
    expect(result.missingDebitItems).toMatchObject([{ reason: expect.stringContaining('위안화 구매금액'), products: [{ productName: '상품 B', sku: 'B' }] }])
  })

  it('keeps an existing debit but does not add an outbound-completed copy', async () => {
    mockRows([
      { id: 'deposit', entryType: 'deposit', occurredOn: '2026-11-01', amountKrw: '0', amountCny: '1000', memo: null, supplierOrderNumber: null, missingCostCount: 0, details: {}, voidedAt: null, createdAt: new Date('2026-11-01T00:00:00Z') },
      { id: 'debit', entryType: 'purchase_debit', occurredOn: '2026-11-03', amountKrw: '21000', amountCny: '100', memo: null, supplierOrderNumber: '3316362603001063953', missingCostCount: 0, details: { lines: [{ sourcePurchaseItemId: 'original', purchaseManagementCode: 'BUY-B', sku: 'B', productName: '상품 B', totalCostYuan: 100 }] }, voidedAt: null, createdAt: new Date('2026-11-03T00:00:00Z') },
    ], [candidate({ id: 'outbound-copy', status: 'completed', purchaseManagementCode: 'BUY-B', supplierOrderNumber: null })])
    const result = await getPurchaseFundLedgerData('workspace', 100, 200)
    expect(result.summary).toMatchObject({ totalDepositedCny: 1000, totalDebitedCny: 100, balanceCny: 900 })
  })

  it('keeps a recorded debit after the same item reaches outbound completion without an order number', async () => {
    mockRows([
      { id: 'deposit', entryType: 'deposit', occurredOn: '2026-11-01', amountKrw: '0', amountCny: '10000', memo: null, supplierOrderNumber: null, missingCostCount: 0, details: {}, voidedAt: null, createdAt: new Date('2026-11-01T00:00:00Z') },
      { id: 'debit', entryType: 'purchase_debit', occurredOn: '2026-11-17', amountKrw: '420000', amountCny: '2000', memo: null, supplierOrderNumber: null, missingCostCount: 0, details: { lines: [{ sourcePurchaseItemId: 'same-item', sku: 'B', purchaseManagementCode: 'BUY-B', productName: '상품 B', totalCostYuan: 2000 }] }, voidedAt: null, createdAt: new Date('2026-11-17T00:00:00Z') },
    ], [candidate({ id: 'same-item', status: 'completed', supplierOrderNumber: null })])
    const result = await getPurchaseFundLedgerData('workspace', 100, 200)
    expect(result.summary).toMatchObject({ totalDepositedCny: 10000, totalDebitedCny: 2000, balanceCny: 8000 })
    expect(result.requestReviewItems).toEqual([])
  })
  it('does not add an estimated shipment copy when a same-date completion snapshot already represents it', async () => {
    mockRows([
      { id: 'deposit', entryType: 'deposit', occurredOn: '2026-11-01', amountKrw: '0', amountCny: '10000', memo: null, supplierOrderNumber: null, missingCostCount: 0, details: {}, voidedAt: null, createdAt: new Date('2026-11-01T00:00:00Z') },
      { id: 'debit', entryType: 'purchase_debit', occurredOn: '2026-11-17', amountKrw: '420000', amountCny: '2000', memo: null, supplierOrderNumber: null, missingCostCount: 0, details: { lines: [{ sourcePurchaseItemId: 'original', sku: 'B', requestDate: '2026-11-04', purchaseManagementCode: 'BUY-B', productName: '상품 B', totalCostYuan: 2000 }] }, voidedAt: null, createdAt: new Date('2026-11-17T00:00:00Z') },
    ], [candidate({ id: 'shipment-copy', status: 'completed', purchaseManagementCode: null, supplierOrderNumber: null })])
    const result = await getPurchaseFundLedgerData('workspace', 100, 200)
    expect(result.summary).toMatchObject({ totalDepositedCny: 10000, totalDebitedCny: 2000, balanceCny: 8000 })
  })

  it('estimates an older outbound-completed row when the original charge is unavailable', async () => {
    mockRows([{ id: 'deposit', entryType: 'deposit', occurredOn: '2026-11-01', amountKrw: '0', amountCny: '1000', memo: null, supplierOrderNumber: null, missingCostCount: 0, details: {}, voidedAt: null, createdAt: new Date('2026-11-01T00:00:00Z') }], [candidate({ id: 'outbound-copy', status: 'completed', purchaseManagementCode: null, supplierOrderNumber: null })])
    const result = await getPurchaseFundLedgerData('workspace', 100, 200)
    expect(result.summary).toMatchObject({ totalDebitedCny: 200, balanceCny: 800 })
    expect(result.requestReviewItems).toEqual([])
  })

  it('keeps known totals separate from unresolved possible duplicates', async () => {
    mockRows([
      { id: 'deposit', entryType: 'deposit', occurredOn: '2026-11-01', amountKrw: '0', amountCny: '1000', memo: null, supplierOrderNumber: null, missingCostCount: 0, details: {}, voidedAt: null, createdAt: new Date('2026-11-01T00:00:00Z') },
      { id: 'debit', entryType: 'purchase_debit', occurredOn: '2026-11-03', amountKrw: '21000', amountCny: '100', memo: null, supplierOrderNumber: null, missingCostCount: 0, details: { lines: [{ sku: 'A', productName: '상품 A', totalCostYuan: 100 }] }, voidedAt: null, createdAt: new Date('2026-11-03T00:00:00Z') },
    ], [candidate({ id: 'possible-duplicate', sku: 'A', purchaseManagementCode: null }), candidate({ id: 'known', sku: 'B' })])
    const result = await getPurchaseFundLedgerData('workspace', 100, 200)
    expect(result.summary).toMatchObject({ totalDebitedCny: null, balanceCny: null, missingCostOrderCount: 1, knownDepositedCny: 1000, knownDebitedCny: 300, knownBalanceCny: 700 })
    expect(result.requestReviewItems).toMatchObject([{ id: 'possible-duplicate', reason: '기존 발주와 중복 여부 확인' }])
  })
})

