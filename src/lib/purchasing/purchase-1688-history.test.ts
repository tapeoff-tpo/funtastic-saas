import { describe, expect, it } from 'vitest'
import { groupPurchase1688History, type Purchase1688HistoryRow } from './purchase-1688-history'

const original: Purchase1688HistoryRow = {
  sku: 'ITEM-BLACK', status: 'purchase_completed', reference: '4110000000000000001', purchaseMethod: '1688',
  optionName: '블랙', purchaseDate: '2026-12-10', requestDate: '2026-12-09', outboundDate: null,
  actualQuantity: 20, requestedQuantity: 40, unitPriceCny: '14.21',
}
const row = (patch: Partial<Purchase1688HistoryRow>) => ({ ...original, ...patch })

describe('1688 purchase history', () => {
  it('lists distinct orders in purchase-date order for the exact SKU', () => {
    const history = groupPurchase1688History([
      original,
      row({ reference: '4110000000000000002', purchaseDate: '2026-12-15' }),
      row({ reference: '4110000000000000003', sku: 'ITEM-SILVER', optionName: '실버' }),
      row({ status: 'completed', purchaseDate: null, requestDate: '2026-12-20', actualQuantity: null }),
    ])
    expect(history.get('ITEM-BLACK')).toEqual([
      { orderNumber: '4110000000000000002', date: '2026-12-15', optionName: '블랙', quantity: 20, unitPriceCny: 14.21 },
      { orderNumber: '4110000000000000001', date: '2026-12-10', optionName: '블랙', quantity: 20, unitPriceCny: 14.21 },
    ])
    expect(history.get('ITEM-SILVER')?.[0].orderNumber).toBe('4110000000000000003')
  })

  it('keeps separate numbers without attributing the shared quantity to each number', () => {
    const history = groupPurchase1688History([
      row({ reference: '4110000000000000001 / 4110000000000000002' }),
    ])
    expect(history.get('ITEM-BLACK')?.map(({ orderNumber, quantity }) => [orderNumber, quantity])).toEqual([
      ['4110000000000000002', null], ['4110000000000000001', null],
    ])
  })

  it('excludes unpurchased requests, unverified notes and other marketplace orders', () => {
    const ignored = [
      row({ status: 'purchased' }),
      row({ reference: 'WeChat 4110000000000000003' }),
      row({ reference: '4.1100000000001E18' }),
      row({ purchaseMethod: '타오바오' }),
    ]
    expect(groupPurchase1688History(ignored).size).toBe(0)
  })
})
