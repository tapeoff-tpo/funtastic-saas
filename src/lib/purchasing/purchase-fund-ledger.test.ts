import { describe, expect, it, vi } from 'vitest'
import {
  buildPurchaseDebitSnapshots,
  reconcilePurchaseFundDebitsInTransaction,
  type PurchaseFundDebitSourceRow,
} from './purchase-fund-ledger'

function row(overrides: Partial<PurchaseFundDebitSourceRow> = {}): PurchaseFundDebitSourceRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    status: 'purchase_completed',
    requestDate: '2026-11-01',
    outboundExpectedDate: null,
    createdAt: new Date('2026-11-01T00:00:00Z'),
    sku: '100000-0001',
    productName: '테스트 상품',
    optionName: '기본',
    requestedQuantity: 100,
    actualPurchaseQuantity: 100,
    purchaseManagementCode: 'BUY-001',
    supplierOrderNumber: '3316362603001063953',
    costExchangeRateKrw: null,
    specialPriceCny: '10',
    newCostCny: '12',
    rawData: {},
    ...overrides,
  }
}

describe('purchase fund debit snapshots', () => {
  it('collapses lifecycle copies and uses the full purchased quantity for partial outbound rows', () => {
    const snapshots = buildPurchaseDebitSnapshots([
      row(),
      row({
        id: '22222222-2222-4222-8222-222222222222',
        status: 'outbound_requested',
        requestedQuantity: 40,
        actualPurchaseQuantity: 40,
        requestDate: '2026-11-05',
        rawData: { purchasedQuantity: 100 },
      }),
    ], 200)

    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]).toMatchObject({
      supplierOrderNumber: '3316362603001063953',
      occurredOn: '2026-11-01',
      amountCny: 1_000,
      amountKrw: 210_000,
      missingCostCount: 0,
    })
    expect(snapshots[0]?.details).toMatchObject({ lineCount: 1 })
  })

  it('adds distinct management-code lines inside one supplier order', () => {
    const snapshots = buildPurchaseDebitSnapshots([
      row(),
      row({
        id: '33333333-3333-4333-8333-333333333333',
        sku: '100000-0002',
        productName: '두 번째 상품',
        purchaseManagementCode: 'BUY-002',
        requestedQuantity: 50,
        actualPurchaseQuantity: 50,
        specialPriceCny: '4',
      }),
    ], 200)

    expect(snapshots[0]).toMatchObject({
      amountCny: 1_200,
      amountKrw: 252_000,
      missingCostCount: 0,
    })
    expect(snapshots[0]?.details).toMatchObject({ lineCount: 2 })
  })

  it('keeps known totals while flagging lines whose cost is missing', () => {
    const snapshots = buildPurchaseDebitSnapshots([
      row(),
      row({
        id: '44444444-4444-4444-8444-444444444444',
        sku: '100000-0003',
        purchaseManagementCode: 'BUY-003',
        specialPriceCny: null,
        newCostCny: null,
      }),
    ], 200)

    expect(snapshots[0]).toMatchObject({
      amountCny: 1_000,
      amountKrw: 210_000,
      missingCostCount: 1,
    })
  })

  it('ignores rows without a supplier order number and separates different orders', () => {
    const snapshots = buildPurchaseDebitSnapshots([
      row({ supplierOrderNumber: null }),
      row(),
      row({
        id: '55555555-5555-4555-8555-555555555555',
        supplierOrderNumber: '3316362603001063954',
      }),
    ], 200)

    expect(snapshots.map((snapshot) => snapshot.supplierOrderNumber)).toEqual([
      '3316362603001063953',
      '3316362603001063954',
    ])
  })

  it('separates reused text references by purchase management code', () => {
    const snapshots = buildPurchaseDebitSnapshots([
      row({ supplierOrderNumber: '웨이신' }),
      row({
        id: '66666666-6666-4666-8666-666666666666',
        supplierOrderNumber: '웨이신',
        purchaseManagementCode: 'BUY-002',
      }),
    ], 200)

    expect(snapshots).toHaveLength(2)
    expect(new Set(snapshots.map((snapshot) => snapshot.sourceKey)).size).toBe(2)
    expect(snapshots.every((snapshot) => snapshot.supplierOrderNumber === '웨이신')).toBe(true)
  })

  it('collapses lifecycle copies carrying the same text reference and management code', () => {
    const snapshots = buildPurchaseDebitSnapshots([
      row({ supplierOrderNumber: 'wechat' }),
      row({
        id: '77777777-7777-4777-8777-777777777777',
        status: 'china_arrived',
        supplierOrderNumber: 'wechat',
      }),
    ], 200)

    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]).toMatchObject({
      supplierOrderNumber: 'wechat',
      amountCny: 1_000,
      amountKrw: 210_000,
    })
  })

  it('does not debit an unidentified text-reference outbound copy twice', () => {
    const snapshots = buildPurchaseDebitSnapshots([
      row({ supplierOrderNumber: '웨이신' }),
      row({
        id: '88888888-8888-4888-8888-888888888888',
        status: 'completed',
        supplierOrderNumber: '웨이신',
        purchaseManagementCode: null,
        requestDate: '2026-11-05',
        rawData: { sourceDateNo: '20261105-1' },
      }),
    ], 200)

    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]).toMatchObject({
      supplierOrderNumber: '웨이신',
      amountCny: 1_000,
      amountKrw: 210_000,
    })
  })
})

describe('purchase fund debit persistence', () => {
  function transactionWith(
    sourceRows: PurchaseFundDebitSourceRow[],
    existing?: unknown[],
    productCosts: Array<Pick<PurchaseFundDebitSourceRow, 'sku' | 'specialPriceCny' | 'newCostCny' | 'optionName'>> = sourceRows,
  ) {
    const onConflictDoNothing = vi.fn().mockResolvedValue(undefined)
    const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined)
    const where = vi.fn().mockResolvedValue(undefined)
    const set = vi.fn(() => ({ where }))
    const tx = {
      execute: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(existing ?? [{ item_id: sourceRows[0]?.id, source_key: 'supplier-order:3316362603001063953', supplier_order_number: '3316362603001063953', details: { lines: [{ sourcePurchaseItemId: sourceRows[0]?.id, sku: sourceRows[0]?.sku, purchaseManagementCode: sourceRows[0]?.purchaseManagementCode }] } }]),
      update: vi.fn(() => ({ set })),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn().mockResolvedValue(productCosts),
          leftJoin: vi.fn(() => ({
            where: vi.fn().mockResolvedValue(sourceRows),
          })),
        })),
      })),
      insert: vi.fn(() => ({
        values: vi.fn(() => ({
          onConflictDoNothing,
          onConflictDoUpdate,
        })),
      })),
    }
    return { tx, set, where, onConflictDoNothing, onConflictDoUpdate }
  }

  it('preserves an existing historical debit by default', async () => {
    const { tx, onConflictDoNothing, onConflictDoUpdate } = transactionWith([row()])

    await reconcilePurchaseFundDebitsInTransaction(tx as never, {
      userId: '00000000-0000-4000-8000-000000000001',
      fallbackExchangeRateKrw: 200,
    })

    expect(onConflictDoNothing).toHaveBeenCalledOnce()
    expect(onConflictDoUpdate).not.toHaveBeenCalled()
  })

  it('keeps recalculation available only when it is deliberately requested', async () => {
    const { tx, onConflictDoNothing, onConflictDoUpdate } = transactionWith([row()])

    await reconcilePurchaseFundDebitsInTransaction(tx as never, {
      userId: '00000000-0000-4000-8000-000000000001',
      fallbackExchangeRateKrw: 200,
      existingEntryMode: 'recalculate',
    })

    expect(onConflictDoUpdate).toHaveBeenCalledOnce()
    expect(onConflictDoNothing).not.toHaveBeenCalled()
  })

  it('fills only wholly missing CNY debits by recorded SKU, even after the original purchase link changes', async () => {
    const source = row({ actualPurchaseQuantity: 180, costExchangeRateKrw: '200' })
    const line = {
      sourcePurchaseItemId: source.id, sku: source.sku, purchaseManagementCode: source.purchaseManagementCode,
      quantity: 25, totalCostYuan: null, totalCostKrw: null,
    }
    const record = {
      id: '44444444-4444-4444-8444-444444444444', item_id: source.id, source_key: `completion:${source.id}`,
      supplier_order_number: source.supplierOrderNumber, amount_cny: null, amount_krw: '0', missing_cost_count: 1,
      details: { lines: [line] },
    }
    const { tx, set, where, onConflictDoUpdate } = transactionWith([source], [
      record,
      { ...record, amount_cny: '500' },
      { ...record, details: { lines: [{ ...line, sku: 'WRONG' }] } },
      { ...record, details: { lines: [{ ...line, sourcePurchaseItemId: 'removed-source', sku: '100000-0003', optionName: '태그홀더 레드' }] } },
      { ...record, details: { lines: [{ ...line, sku: '100000-0003', optionName: '태그홀더 화이트' }] } },
      { ...record, details: { lines: [{ ...line, totalCostYuan: 200 }] } },
    ], [
      source,
      { sku: '100000-0002', optionName: '태그홀더 레드', specialPriceCny: null, newCostCny: '0.14' },
      { sku: '100000-0003', optionName: '태그홀더 블랙', specialPriceCny: '99', newCostCny: null },
    ])

    await reconcilePurchaseFundDebitsInTransaction(tx as never, {
      userId: '00000000-0000-4000-8000-000000000001',
      fallbackExchangeRateKrw: 300,
      existingEntryMode: 'preserve',
    })

    expect(set).toHaveBeenCalledTimes(2)
    expect(set).toHaveBeenNthCalledWith(1, expect.objectContaining({
      amountCny: '250', amountKrw: '52500', missingCostCount: 0,
      details: { lines: [{ ...line, unitCostYuan: 10, unitCostKrw: 2100, totalCostYuan: 250, totalCostKrw: 52500 }] },
    }))
    expect(set).toHaveBeenNthCalledWith(2, expect.objectContaining({ amountCny: '3.5', missingCostCount: 0 }))
    expect(where).toHaveBeenCalledTimes(2)
    expect(onConflictDoUpdate).not.toHaveBeenCalled()
  })
})
