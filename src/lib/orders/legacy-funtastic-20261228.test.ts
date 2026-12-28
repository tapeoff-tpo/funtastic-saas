import { describe, expect, it } from 'vitest'
import hashes from './legacy-funtastic-20261228-hashes.json'
import { isApprovedLegacyItem } from './legacy-funtastic-20261228'

describe('legacy approved scope', () => {
  it('contains exactly 104 distinct digests and rejects an arbitrary item', () => {
    expect(hashes).toHaveLength(104)
    expect(new Set(hashes).size).toBe(104)
    expect(isApprovedLegacyItem({ orderId: 'other', itemId: 'other', orderNumber: 'other', sourceItemId: 'other', marketplaceProductId: 'other' })).toBe(false)
  })
})
