import { describe, expect, it } from 'vitest'
import { planRepair, repairRequest, repairToken, type RepairItem } from './repair-items'

const input = repairRequest.parse({ orderId: '00000000-0000-4000-8000-000000000001', orderNumber: 'fake-1', marketplaceId: 'fixture', itemId: '00000000-0000-4000-8000-000000000002', productName: 'fixture product', optionText: 'fixture option' })
const item: RepairItem = { id: input.itemId, productName: '상품명미확인', optionText: null, marketplaceItemId: null, sku: null, lockedAt: null, lockedSku: null, lockedProductName: null, lockedOptionName: null, lockedQuantity: null, lockedMappingCodeId: null, lockedMappingCode: null, lockedByUserId: null }

describe('source item repair safeguards', () => {
  it('allows only explicit source fields and preserves existing matching values', () => {
    expect(planRepair(input, { ...item, optionText: 'fixture option' })).toEqual({ productName: 'fixture product' })
    expect(() => planRepair(input, { ...item, optionText: 'existing value' })).toThrow()
    expect(repairRequest.safeParse({ ...input, quantity: 7 }).success).toBe(false)
  })
  it('rejects real names, mapped or locked items, mismatched ids and placeholders', () => {
    for (const changed of [{ productName: 'real name' }, { sku: 'mapped' }, { lockedQuantity: 1 }, { lockedAt: new Date() }, { id: 'other' }]) {
      expect(() => planRepair(input, { ...item, ...changed })).toThrow()
    }
    expect(() => planRepair({ ...input, productName: 'SSG상품' }, item)).toThrow()
  })
  it('binds preview to proposal, workspace and current state, not apply flag', () => {
    const token = repairToken('workspace', input, { status: 'new' }, item)
    expect(repairToken('workspace', { ...input, apply: true, previewToken: token }, { status: 'new' }, item)).toBe(token)
    expect(repairToken('workspace', input, { status: 'confirmed' }, item)).not.toBe(token)
    expect(repairToken('other', input, { status: 'new' }, item)).not.toBe(token)
  })
})
