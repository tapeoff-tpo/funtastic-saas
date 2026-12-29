import { describe, expect, it } from 'vitest'
import { expandCjLockedItems } from './cj-review-locked'

const order = {
  orderId: 'order',
  marketplaceOrderId: 'market',
  recipientName: '가상',
  recipientPhone: '',
  recipientAddress: '가상주소',
  senderName: '발신',
  senderPhone: '',
  senderAddress: '',
}
const components = {
  version: 1,
  components: [
    { sku: 'A', quantity: 2, productName: '가', optionName: null },
    { sku: 'B', quantity: 1, productName: '나', optionName: '옵션' },
  ],
}
const item = {
  lockedAt: '2026-01-01',
  lockedComponents: components,
  marketplaceItemId: 'source',
  productName: '세트',
}

describe('immutable CJ components', () => {
  it('expands confirmed set quantities without changing source and attaches stock/location metadata', () => {
    const skuMeta = new Map([
      ['A', { productName: '가', optionName: null, currentStock: 0, pickingLocation: '(F1-A-1-1)' }],
      ['B', { productName: '나', optionName: '옵션', currentStock: 12, pickingLocation: '(F1-B-2-2)' }],
    ])
    const rows = expandCjLockedItems(order, [item], { skuMeta })
    expect(rows.map(({ internalSku, quantity, currentStock, pickingLocation }) => [internalSku, quantity, currentStock, pickingLocation])).toEqual([
      ['A', 2, 0, '(F1-A-1-1)'],
      ['B', 1, 12, '(F1-B-2-2)'],
    ])
    expect(item.lockedComponents).toEqual(components)
  })

  it('blocks missing, malformed and unlocked records without consulting mutable mappings', () => {
    for (const lockedComponents of [null, {}, { version: 1, components: [] }]) {
      expect(() => expandCjLockedItems(order, [{ ...item, lockedComponents }])).toThrow('확정 구성품')
    }
    expect(() => expandCjLockedItems(order, [{ ...item, lockedAt: null }])).toThrow('확정 구성품')
    expect(() => expandCjLockedItems(order, [{
      ...item,
      lockedComponents: null,
      lockedSku: 'SKU-1',
      fulfillmentCode: 'pre-set-split',
    }])).toThrow('확정 구성품')
  })

  it('supports legacy pre-snapshot locked orders via lockedMappingCodeId and lockedSku', () => {
    const context = {
      componentsByMappingCodeId: new Map([
        ['mc-single', [{ sku: 'SKU-1', quantity: 1 }]],
        ['mc-set', [{ sku: 'SET-A', quantity: 2 }, { sku: 'SET-B', quantity: 1 }]],
      ]),
      skuMeta: new Map([
        ['SKU-1', { productName: '단품', optionName: '블랙', currentStock: 15, pickingLocation: '(F1-B-2-3)' }],
        ['SET-A', { productName: '세트A', optionName: '화이트', currentStock: 40, pickingLocation: '(F1-E-2-2)' }],
        ['SET-B', { productName: '세트B', optionName: '그레이', currentStock: 7, pickingLocation: '(F1-E-4-1)' }],
        ['DIRECT-1', { productName: '직접SKU', optionName: '민트', currentStock: 25, pickingLocation: '(F1-C-1-1)' }],
      ]),
    }

    const legacySingle = expandCjLockedItems(order, [{
      lockedAt: '2026-01-01',
      lockedComponents: null,
      lockedMappingCodeId: 'mc-single',
      lockedSku: 'SKU-1',
      lockedProductName: '수동확정상품',
      lockedOptionName: '수동옵션',
      lockedQuantity: 3,
      quantity: 1,
      skuMultiplier: 1,
      marketplaceItemId: 'm1',
      productName: '수집상품',
    }], context)
    expect(legacySingle).toHaveLength(1)
    expect(legacySingle[0]).toMatchObject({
      internalSku: 'SKU-1',
      productName: '수동확정상품',
      optionText: '수동옵션',
      quantity: 3,
      currentStock: 15,
      pickingLocation: '(F1-B-2-3)',
    })

    const legacySet = expandCjLockedItems(order, [{
      lockedAt: '2026-01-01',
      lockedComponents: null,
      lockedMappingCodeId: 'mc-set',
      lockedSku: null,
      quantity: 2,
      skuMultiplier: 1,
      marketplaceItemId: 'm2',
      productName: '수집세트',
    }], context)
    expect(legacySet.map((row) => [row.internalSku, row.quantity, row.productName, row.currentStock, row.pickingLocation])).toEqual([
      ['SET-A', 4, '세트A', 40, '(F1-E-2-2)'],
      ['SET-B', 2, '세트B', 7, '(F1-E-4-1)'],
    ])

    const legacyDirect = expandCjLockedItems(order, [{
      lockedAt: '2026-01-01',
      lockedComponents: null,
      lockedMappingCodeId: null,
      lockedSku: 'DIRECT-1',
      quantity: 2,
      skuMultiplier: 1,
      marketplaceItemId: 'm3',
      productName: '수집단품',
    }], context)
    expect(legacyDirect).toHaveLength(1)
    expect(legacyDirect[0]).toMatchObject({
      internalSku: 'DIRECT-1',
      productName: '직접SKU',
      optionText: '민트',
      quantity: 2,
      currentStock: 25,
      pickingLocation: '(F1-C-1-1)',
    })
  })
})
