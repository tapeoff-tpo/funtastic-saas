// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  componentSignature,
  derivePrimaryMarketplaceProductId,
  isLegacyMarketplaceId,
  isLegacyRelatedMarketplace,
  normalizeComponentInputs,
  normalizeManualMappingCode,
  resolveManualMappingSource,
} from './manual-mapping'

describe('manual-mapping pure helpers', () => {
  it('derives reusable primary product id and ignores order-number candidates', () => {
    expect(derivePrimaryMarketplaceProductId({
      marketplaceId: 'onchannel',
      marketplaceItemId: 'MO_123456',
      sku: 'OC-PROD-77',
    })).toBe('OC-PROD-77')

    expect(derivePrimaryMarketplaceProductId({
      marketplaceId: 'cjonestyle',
      marketplaceItemId: '001-001-001',
      sku: null,
      rawData: { vendorItemCode: 'CJ-9988' },
    })).toBe('CJ-9988')

    expect(derivePrimaryMarketplaceProductId({
      marketplaceId: 'naver',
      marketplaceItemId: '100200300',
      sku: null,
    })).toBe('100200300')
  })

  it('resolves option and product mapping keys cleanly', () => {
    expect(resolveManualMappingSource({
      marketplaceId: 'naver',
      marketplaceProductId: 'P-100',
      matchMode: 'option',
      productNameSnapshot: '테스트 상품',
      optionNameSnapshot: '블랙 / L',
    })).toEqual({
      marketplaceId: 'naver',
      marketplaceProductId: 'P-100',
      marketplaceOptionId: '블랙 / L',
      productNameSnapshot: '테스트 상품',
      optionNameSnapshot: '블랙 / L',
    })

    expect(resolveManualMappingSource({
      marketplaceId: 'naver',
      marketplaceProductId: 'P-101',
      matchMode: 'option',
      productNameSnapshot: '단품 상품',
      optionNameSnapshot: null,
    }).marketplaceOptionId).toBe('__exact__')

    expect(resolveManualMappingSource({
      marketplaceId: 'naver',
      marketplaceProductId: 'P-102',
      matchMode: 'product',
      productNameSnapshot: '품번 상품',
      optionNameSnapshot: null,
    }).marketplaceOptionId).toBe('')
  })

  it('normalizes and merges duplicate component SKUs and rejects invalid quantities', () => {
    const merged = normalizeComponentInputs([
      { sku: 'SKU-B', quantity: 2 },
      { sku: 'SKU-A', quantity: 1 },
      { sku: 'SKU-B', quantity: 3 },
    ])
    expect(merged.errors).toEqual([])
    expect(merged.normalized).toEqual([
      { sku: 'SKU-A', quantity: 1 },
      { sku: 'SKU-B', quantity: 5 },
    ])
    expect(componentSignature(merged.normalized)).toBe('SKU-A:1|SKU-B:5')

    const invalid = normalizeComponentInputs([
      { sku: 'SKU-A', quantity: 0 },
      { sku: '', quantity: 1 },
    ])
    expect(invalid.errors.length).toBe(2)
  })

  it('identifies legacy marketplace IDs and alias relations', () => {
    expect(isLegacyMarketplaceId('sabangnet-163b75410e')).toBe(true)
    expect(isLegacyMarketplaceId('manual-LM7Qj9')).toBe(true)
    expect(isLegacyMarketplaceId('esm')).toBe(true)
    expect(isLegacyMarketplaceId('naver')).toBe(false)

    expect(isLegacyRelatedMarketplace('onchannel', 'manual-LM7Qj9')).toEqual({
      related: true,
      directAlias: true,
    })
    expect(isLegacyRelatedMarketplace('gmarket', 'esm')).toEqual({
      related: true,
      directAlias: true,
    })
    expect(isLegacyRelatedMarketplace('naver', 'sabangnet-163b75410e')).toEqual({
      related: true,
      directAlias: false,
    })
    expect(isLegacyRelatedMarketplace('naver', 'coupang')).toEqual({
      related: false,
      directAlias: false,
    })
  })

  it('normalizes long mapping codes to <= 40 chars deterministically', () => {
    const longCode = normalizeManualMappingCode('MAN-VERY-LONG-PRODUCT-CODE-WITH-EXTRA-SEGMENT-1234567890')
    expect(longCode.length).toBeLessThanOrEqual(40)
    expect(longCode).toMatch(/^[a-zA-Z0-9_-]+$/)
  })
})
