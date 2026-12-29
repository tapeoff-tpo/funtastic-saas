import { describe, expect, it } from 'vitest'
import { previewGiftRules, type ReviewGiftRule } from './cj-review-gifts'

const rule = (overrides: Partial<ReviewGiftRule> = {}): ReviewGiftRule => ({ id: 'gift-rule', marketplaceId: null, conditionType: 'sku', minAmount: null, triggerSku: 'SET', conditions: [], giftSku: 'GIFT', giftQuantity: 1, ...overrides })
const item = { marketplaceItemId: 'MARKET-1', unitPrice: '1000', quantity: 2, fulfillmentCode: 'normal' }

describe('read-only gift preview', () => {
  it('uses mapped component SKUs and all configured conditions', () => {
    const rules = [rule({ conditions: [{ type: 'sku', value: 'SET' }, { type: 'amount', value: '2000' }, { type: 'marketplaceProductCode', value: 'MARKET' }] })]
    expect(previewGiftRules('mall', [item], ['SET-1'], rules)).toEqual(rules)
    expect(previewGiftRules('mall', [item], ['OTHER'], rules)).toEqual([])
  })
  it('skips existing gifts and other marketplaces without mutating the input', () => {
    const items = [item, { ...item, marketplaceItemId: 'gift:gift-rule', fulfillmentCode: 'gift' }]
    const snapshot = JSON.stringify(items)
    expect(previewGiftRules('mall', items, ['SET-1'], [rule()])).toEqual([])
    expect(previewGiftRules('mall', [item], ['SET-1'], [rule({ marketplaceId: 'other' })])).toEqual([])
    expect(JSON.stringify(items)).toBe(snapshot)
  })
})
