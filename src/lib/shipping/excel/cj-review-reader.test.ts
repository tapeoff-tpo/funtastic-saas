import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  carrierTemplates,
  companySettings,
  giftRules,
  inventory,
  mappingComponents,
  marketplaceBusinessSettings,
  marketplaceConnections,
  orderItems,
  orderMemos,
  orders,
  products,
} from '@/lib/db/schema'

type TableMockData = {
  orders: unknown[]
  orderItems: unknown[]
  giftRules: unknown[]
  companySettings: unknown[]
  carrierTemplates: unknown[]
  marketplaceBusinessSettings: unknown[]
  marketplaceConnections: unknown[]
  orderMemos: unknown[]
  mappingComponents: unknown[]
  inventory: unknown[]
  products: unknown[]
}

const state = vi.hoisted(() => ({
  data: {} as TableMockData,
  options: null as unknown,
  orderQueryCalls: 0,
}))

vi.mock('@/lib/db', () => ({
  db: {
    transaction: async (fn: (tx: unknown) => unknown, options: unknown) => {
      state.options = options
      const rowsFor = (table: unknown): unknown[] => {
        if (table === orders) {
          state.orderQueryCalls += 1
          return state.data.orders
        }
        if (table === orderItems) return state.data.orderItems
        if (table === giftRules) return state.data.giftRules
        if (table === companySettings) return state.data.companySettings
        if (table === carrierTemplates) return state.data.carrierTemplates
        if (table === marketplaceBusinessSettings) return state.data.marketplaceBusinessSettings
        if (table === marketplaceConnections) return state.data.marketplaceConnections
        if (table === orderMemos) return state.data.orderMemos
        if (table === mappingComponents) return state.data.mappingComponents
        if (table === inventory) return state.data.inventory
        if (table === products) return state.data.products
        return []
      }
      const makeChain = (table: unknown) => {
        const result = () => {
          const rows = rowsFor(table)
          return Object.assign(Promise.resolve(rows), {
            limit: async () => rows.slice(0, 1),
            groupBy: async () => rows,
          })
        }
        const chain = {
          innerJoin: () => chain,
          where: () => result(),
        }
        return chain
      }
      return fn({
        select: () => ({
          from: (table: unknown) => makeChain(table),
        }),
      })
    },
  },
}))

import {
  CJ_REVIEW_QUERY_CHUNK_SIZE,
  classifyCjReviewOrders,
  MAX_CJ_REVIEW_ORDERS,
  readCjReviewSnapshot,
} from './cj-review-reader'

const baseOrder = {
  id: 'o',
  internalNo: 'abcd1234',
  status: 'new',
  isHeld: false,
  rawData: { mallName: '도매꾹' },
  marketplaceId: 'domeggook',
  marketplaceOrderId: 'm',
  connectionId: null,
  recipientName: '가상',
  recipientPhone: '031-123-4567',
  recipientPhone2: '010-1234-5678',
  buyerPhone: null,
  buyerPhone2: null,
  shippingAddress: { address1: '경기 광주시', address2: '101호' },
  deliveryMessage: '문 앞',
}
const baseItem = {
  id: 'i1',
  orderId: 'o',
  marketplaceItemId: 'p',
  productName: '가상',
  optionText: '민트',
  quantity: 1,
  skuMultiplier: 1,
  unitPrice: '10',
  fulfillmentCode: 'normal',
  lockedAt: new Date(),
  lockedComponents: {
    version: 1,
    components: [{ sku: 'S', quantity: 1, productName: '상품', optionName: null }],
  },
  lockedSku: null,
  lockedProductName: null,
  lockedOptionName: null,
  lockedQuantity: null,
  lockedMappingCodeId: null,
}
const baseRule = {
  id: 'r',
  marketplaceId: null,
  conditionType: 'sku',
  minAmount: null,
  triggerSku: 'S',
  conditions: [],
  giftSku: 'G',
  giftQuantity: 1,
}

beforeEach(() => {
  state.options = null
  state.orderQueryCalls = 0
  state.data = {
    orders: [baseOrder],
    orderItems: [baseItem],
    giftRules: [],
    companySettings: [],
    carrierTemplates: [{
      carrierId: 'cj',
      name: 'CJ대한통운 발주서 양식',
      columns: [
        { field: 'senderPhone', fixedValue: '070-7525-7771' },
        { field: 'senderAddress', fixedValue: '경기 광주시 직동로 8(직동) 물류창고' },
        { field: 'adminMemo', fixedValue: 'S' },
      ],
    }],
    marketplaceBusinessSettings: [],
    marketplaceConnections: [],
    orderMemos: [],
    mappingComponents: [],
    inventory: [{ sku: 'S', stock: 25, sectorCode: '(F1-B-2-3)', productName: '상품', optionName: '민트' }],
    products: [],
  }
})

describe('review snapshot reader', () => {
  it('uses repeatable read without accessMode read only and enriches C/I/M/N/O/T/X/Y fields', async () => {
    const result = await readCjReviewSnapshot('workspace', ['o'])
    expect(state.options).toEqual({ isolationLevel: 'repeatable read' })
    expect(result.orders[0].components[0]).toMatchObject({
      internalSku: 'S',
      quantity: 1,
      recipientPhone: '010-1234-5678',
      recipientPhone2: '031-123-4567',
      deliveryMessage: '[abcd1234]문 앞',
      senderName: '도매꾹',
      senderPhone: '070-7525-7771',
      senderAddress: '경기 광주시 직동로 8(직동) 물류창고',
      currentStock: 25,
      pickingLocation: '(F1-B-2-3)',
      adminMemo: 'S',
    })
  })

  it('fails closed for missing orders, splits, gifts not applied, and exceeding max order limit', async () => {
    state.data.orders = []
    await expect(readCjReviewSnapshot('workspace', ['other'])).rejects.toThrow('찾을 수 없습니다')

    state.data.orders = [{ ...baseOrder, rawData: { setSplit: {} } }]
    await expect(readCjReviewSnapshot('workspace', ['o'])).rejects.toThrow('세트 분리')

    state.data.orders = [baseOrder]
    state.data.giftRules = [baseRule]
    await expect(readCjReviewSnapshot('workspace', ['o'])).rejects.toThrow('사은품을 먼저 적용')

    const tooMany = Array.from({ length: MAX_CJ_REVIEW_ORDERS + 1 }, (_, i) => `id-${i}`)
    await expect(classifyCjReviewOrders('workspace', tooMany)).rejects.toThrow('이하로 선택하세요')
  })

  it('chunks large selections (> 500 orders) cleanly without hitting parameter limits', async () => {
    const total = 1350
    const allIds = Array.from({ length: total }, (_, i) => `ord-${i}`)
    let orderSliceIndex = 0
    state.data.orders = []
    state.data.orderItems = []

    const allOrders = allIds.map((id, i) => ({ ...baseOrder, id, internalNo: String(i).padStart(8, '0') }))
    const allItems = allIds.map((id, i) => ({ ...baseItem, id: `item-${i}`, orderId: id }))

    // Feed chunks matching queryInChunks slices
    const expectedChunks = Math.ceil(total / CJ_REVIEW_QUERY_CHUNK_SIZE)
    const origOrders = allOrders
    let itemSliceIndex = 0
    Object.defineProperty(state.data, 'orders', {
      get() {
        const start = orderSliceIndex * CJ_REVIEW_QUERY_CHUNK_SIZE
        orderSliceIndex += 1
        return origOrders.slice(start, start + CJ_REVIEW_QUERY_CHUNK_SIZE)
      },
    })
    Object.defineProperty(state.data, 'orderItems', {
      get() {
        const start = itemSliceIndex * CJ_REVIEW_QUERY_CHUNK_SIZE
        itemSliceIndex += 1
        return allItems.slice(start, start + CJ_REVIEW_QUERY_CHUNK_SIZE)
      },
    })

    const selection = await classifyCjReviewOrders('workspace', allIds)
    expect(state.orderQueryCalls).toBe(expectedChunks)
    expect(selection.snapshot.orders).toHaveLength(total)
    expect(selection.excluded).toHaveLength(0)
  })
})
