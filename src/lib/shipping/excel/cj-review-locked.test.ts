import { describe, expect, it } from 'vitest'
import { expandCjLockedItems } from './cj-review-locked'
const order = { orderId: 'order', marketplaceOrderId: 'market', recipientName: '가상', recipientPhone: '', recipientAddress: '가상주소', senderName: '발신', senderPhone: '', senderAddress: '' }
const components = { version: 1, components: [{ sku: 'A', quantity: 2, productName: '가', optionName: null }, { sku: 'B', quantity: 1, productName: '나', optionName: '옵션' }] }
const item = { lockedAt: '2026-01-01', lockedComponents: components, marketplaceItemId: 'source', productName: '세트' }
describe('immutable CJ components', () => {
  it('expands confirmed set quantities without changing source', () => {
    expect(expandCjLockedItems(order, [item]).map(({ internalSku, quantity }) => [internalSku, quantity])).toEqual([['A', 2], ['B', 1]])
    expect(item.lockedComponents).toEqual(components)
  })
  it('blocks missing, malformed and unlocked records without consulting mutable mappings', () => {
    for (const lockedComponents of [null, {}, { version: 1, components: [] }]) expect(() => expandCjLockedItems(order, [{ ...item, lockedComponents }])).toThrow('확정 구성품')
    expect(() => expandCjLockedItems(order, [{ ...item, lockedAt: null }])).toThrow('확정 구성품')
  })
})
