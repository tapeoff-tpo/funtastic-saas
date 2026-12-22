// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  deriveSetComponentProductKey,
  getPreMappingSetHoldMeta,
  getPreMappingSetSplitComponentMeta,
  getPreMappingSetSplitParentMeta,
  hasAnySetSplit,
  isPreMappingSetComponent,
  isPreMappingSetHeld,
  isPreMappingSetSourceParent,
  isSetComponentProductKey,
  looksLikeSetProduct,
  normalizeSetSplitComponents,
  sanitizeChildRawDataForComponent,
} from './pre-mapping-set-split'
import { getRawMappingCandidateIdsForItem, isBlockedMappingSourcePair } from './mapping-match'

describe('pre-mapping-set-split pure helpers', () => {
  it('generates deterministic, separator-free component keys that are never blocked', () => {
    const keyTeapot1 = deriveSetComponentProductKey('coupang', 'SET-TEAPOT-001', '티포트')
    const keyTeapot2 = deriveSetComponentProductKey('coupang', 'SET-TEAPOT-001', '  티포트  ')
    const keyTeacup = deriveSetComponentProductKey('coupang', 'SET-TEAPOT-001', '티컵')

    expect(keyTeapot1).toBe(keyTeapot2)
    expect(keyTeapot1).not.toBe(keyTeacup)
    expect(isSetComponentProductKey(keyTeapot1)).toBe(true)
    expect(keyTeapot1.includes('-')).toBe(false)
    expect(keyTeacup.includes('-')).toBe(false)
    expect(isBlockedMappingSourcePair('coupang', keyTeapot1, '화이트')).toBe(false)
    expect(isBlockedMappingSourcePair('naver', keyTeapot1, '__exact__')).toBe(false)
  })

  it('validates set component inputs and rejects duplicates, non-integers, or trivial 1x1 splits', () => {
    const valid = normalizeSetSplitComponents([
      { componentName: '티포트', optionText: '화이트', unitQuantity: 1, skuHint: 'SKU-TP' },
      { componentName: '티컵', optionText: '화이트', unitQuantity: 2 },
    ])
    expect(valid.errors).toEqual([])
    expect(valid.normalized).toEqual([
      { componentName: '티포트', optionText: '화이트', unitQuantity: 1, skuHint: 'SKU-TP' },
      { componentName: '티컵', optionText: '화이트', unitQuantity: 2, skuHint: null },
    ])

    const singleBundle = normalizeSetSplitComponents([
      { componentName: '티컵', optionText: null, unitQuantity: 2 },
    ])
    expect(singleBundle.errors).toEqual([])

    const trivial = normalizeSetSplitComponents([
      { componentName: '티포트', optionText: null, unitQuantity: 1 },
    ])
    expect(trivial.errors.length).toBeGreaterThan(0)

    const duplicate = normalizeSetSplitComponents([
      { componentName: '티컵', optionText: '화이트', unitQuantity: 1 },
      { componentName: '티컵', optionText: '화이트', unitQuantity: 2 },
    ])
    expect(duplicate.errors.length).toBeGreaterThan(0)
  })

  it('strips parent raw mapping keys from split child rawData so parent set rules never double-expand', () => {
    const parentRaw = {
      source: 'sabangnet-order-confirmation',
      collectionSource: 'order-excel',
      mallName: '쿠팡',
      productCode: 'PARENT-SET-CODE',
      vendorItemCode: 'PARENT-VENDOR-CODE',
      sabangnetProductCode: 'SB-PARENT-999',
      productOrders: [{ productCode: 'NESTED-PARENT' }],
    }

    const childRaw = sanitizeChildRawDataForComponent(parentRaw, {
      version: 1,
      role: 'component',
      splitAt: '2026-12-21T09:00:00.000Z',
      splitByUserId: '00000000-0000-0000-0000-000000000001',
      sourceOrderId: '00000000-0000-0000-0000-000000000010',
      sourceOrderItemId: '00000000-0000-0000-0000-000000000020',
      sourceMarketplaceOrderId: 'ORD-SET-1',
      sourceProductName: '티포트 세트',
      sourceOptionText: '화이트',
      sourceSetQuantity: 3,
      partIndex: 1,
      totalComponents: 2,
      componentName: '티포트',
      componentOptionText: '화이트',
      unitQuantity: 1,
      expandedQuantity: 3,
      skuHint: null,
      componentProductKey: 'SETCOMP_ABC123',
      definitionSource: 'manual',
      sourceMappingCodeId: null,
      sourceMappingCode: null,
    })

    expect(childRaw.source).toBe('sabangnet-order-confirmation')
    expect(childRaw.mallName).toBe('쿠팡')
    expect(getRawMappingCandidateIdsForItem(childRaw, 'SETCOMP_ABC123')).toEqual([])
    expect(hasAnySetSplit(childRaw)).toBe(true)
    expect(isPreMappingSetComponent(childRaw)).toBe(true)
    expect(isPreMappingSetSourceParent(childRaw)).toBe(false)
    expect(getPreMappingSetSplitComponentMeta(childRaw)?.expandedQuantity).toBe(3)
    expect(getPreMappingSetSplitParentMeta(childRaw)).toBeNull()
  })

  it('tracks unconfirmed set hold state and set-suspect detection cleanly', () => {
    const heldRaw = {
      preMappingSetHold: {
        status: 'held',
        reason: '구성 미확정',
        heldAt: '2026-12-21T09:00:00.000Z',
        heldByUserId: 'u1',
      },
    }
    expect(isPreMappingSetHeld(heldRaw)).toBe(true)
    expect(getPreMappingSetHoldMeta(heldRaw)?.reason).toBe('구성 미확정')

    const splitParentRaw = {
      ...heldRaw,
      preMappingSetSplit: { role: 'source-parent' },
    }
    expect(isPreMappingSetSourceParent(splitParentRaw)).toBe(true)
    expect(isPreMappingSetHeld(splitParentRaw)).toBe(false)

    expect(looksLikeSetProduct('티포트 세트', null)).toBe(true)
    expect(looksLikeSetProduct('감성 컵', '1+2 구성')).toBe(true)
    expect(looksLikeSetProduct('단품 유리컵', '화이트')).toBe(false)
  })
})
