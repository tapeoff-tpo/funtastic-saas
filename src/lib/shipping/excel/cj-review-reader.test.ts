import { describe, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ tables: [] as unknown[][], options: null as unknown }))
vi.mock('@/lib/db', () => ({ db: { transaction: async (fn: (tx: unknown) => unknown, options: unknown) => {
  state.options = options
  let index = 0
  return fn({ select: () => ({ from: () => ({ where: () => {
    const rows = state.tables[index++]
    return Object.assign(Promise.resolve(rows), { limit: async () => rows })
  } }) }) })
} } }))
import { readCjReviewSnapshot } from './cj-review-reader'
const order = { id: 'o', status: 'new', isHeld: false, rawData: {}, marketplaceId: 'mall', marketplaceOrderId: 'm', recipientName: '가상', recipientPhone: null, recipientPhone2: null, shippingAddress: null }
const item = { orderId: 'o', marketplaceItemId: 'p', productName: '가상', quantity: 1, unitPrice: '10', fulfillmentCode: 'normal', lockedAt: new Date(), lockedComponents: { version: 1, components: [{ sku: 'S', quantity: 1, productName: '상품', optionName: null }] } }
const rule = { id: 'r', marketplaceId: null, conditionType: 'sku', minAmount: null, triggerSku: 'S', conditions: [], giftSku: 'G', giftQuantity: 1 }
describe('review snapshot reader', () => {
  it('requests a read-only repeatable snapshot and returns frozen items', async () => {
    state.tables = [[order], [item], [], []]
    const result = await readCjReviewSnapshot('workspace', ['o'])
    expect(result.orders[0].components[0]).toMatchObject({ internalSku: 'S', quantity: 1 })
    expect(state.options).toEqual({ isolationLevel: 'repeatable read', accessMode: 'read only' })
  })
  it('fails closed for missing orders, splits, and gifts not applied to the order', async () => {
    state.tables = [[]]
    await expect(readCjReviewSnapshot('workspace', ['other'])).rejects.toThrow('찾을 수 없습니다')
    state.tables = [[{ ...order, rawData: { setSplit: {} } }]]
    await expect(readCjReviewSnapshot('workspace', ['o'])).rejects.toThrow('세트 분리')
    state.tables = [[order], [item], [rule], []]
    await expect(readCjReviewSnapshot('workspace', ['o'])).rejects.toThrow('사은품을 먼저 적용')
  })
})
