export const PRE_MAPPING_SET_COMP_PREFIX = 'SETCOMP_'
export const PRE_MAPPING_SET_FULFILLMENT_CODE = 'pre-set-split'

const SET_SUSPECT_PATTERN = /(세트|set\b|\d+\s*\+\s*\d+|묶음|패키지|콤보|기획|풀구성|구성품|\+)/i

export type PreMappingSetDefinitionSource = 'manual' | 'existing-mapping-code' | 'previous-split'

export interface PreMappingSetSplitParentMeta {
  version: number
  role: 'source-parent'
  splitAt: string
  splitByUserId: string
  sourceOrderId: string
  sourceOrderItemId: string
  setQuantity: number
  totalComponents: number
  childOrderIds: string[]
  definitionSource: PreMappingSetDefinitionSource
  sourceMappingCodeId: string | null
  sourceMappingCode: string | null
  components: Array<{
    index: number
    componentName: string
    optionText: string | null
    unitQuantity: number
    expandedQuantity: number
    skuHint: string | null
    childOrderId: string
    childOrderItemId: string
    componentProductKey: string
  }>
}

export interface PreMappingSetSplitComponentMeta {
  version: number
  role: 'component'
  splitAt: string
  splitByUserId: string
  sourceOrderId: string
  sourceOrderItemId: string
  sourceMarketplaceOrderId: string
  sourceProductName: string
  sourceOptionText: string | null
  sourceSetQuantity: number
  partIndex: number
  totalComponents: number
  componentName: string
  componentOptionText: string | null
  unitQuantity: number
  expandedQuantity: number
  skuHint: string | null
  componentProductKey: string
  definitionSource: PreMappingSetDefinitionSource
  sourceMappingCodeId: string | null
  sourceMappingCode: string | null
}

export interface PreMappingSetHoldMeta {
  status: 'held' | 'released' | 'split'
  reason: string | null
  heldAt: string
  heldByUserId: string
  releasedAt?: string | null
  releasedByUserId?: string | null
  splitAt?: string | null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

export function isSetComponentProductKey(productId: string | null | undefined): boolean {
  return Boolean(productId && productId.trim().startsWith(PRE_MAPPING_SET_COMP_PREFIX))
}

export function hasAnySetSplit(rawData: unknown): boolean {
  const raw = asRecord(rawData)
  if (!raw) return false
  return asRecord(raw.setSplit) !== null || asRecord(raw.preMappingSetSplit) !== null
}

export function getPreMappingSetSplitParentMeta(rawData: unknown): PreMappingSetSplitParentMeta | null {
  const raw = asRecord(rawData)
  const meta = asRecord(raw?.preMappingSetSplit)
  if (!meta || meta.role !== 'source-parent') return null
  return meta as unknown as PreMappingSetSplitParentMeta
}

export function getPreMappingSetSplitComponentMeta(rawData: unknown): PreMappingSetSplitComponentMeta | null {
  const raw = asRecord(rawData)
  const meta = asRecord(raw?.preMappingSetSplit)
  if (!meta || meta.role !== 'component') return null
  return meta as unknown as PreMappingSetSplitComponentMeta
}

export function isPreMappingSetSourceParent(rawData: unknown): boolean {
  return getPreMappingSetSplitParentMeta(rawData) !== null
}

export function isPreMappingSetComponent(rawData: unknown): boolean {
  return getPreMappingSetSplitComponentMeta(rawData) !== null
}

export function hasPreMappingSetSplit(rawData: unknown): boolean {
  return isPreMappingSetSourceParent(rawData) || isPreMappingSetComponent(rawData)
}

export function getPreMappingSetHoldMeta(rawData: unknown): PreMappingSetHoldMeta | null {
  const raw = asRecord(rawData)
  const meta = asRecord(raw?.preMappingSetHold)
  if (!meta || typeof meta.status !== 'string') return null
  return meta as unknown as PreMappingSetHoldMeta
}

export function isPreMappingSetHeld(rawData: unknown): boolean {
  if (isPreMappingSetSourceParent(rawData)) return false
  const meta = getPreMappingSetHoldMeta(rawData)
  return meta?.status === 'held'
}

export function looksLikeSetProduct(productName: string, optionText?: string | null): boolean {
  return SET_SUSPECT_PATTERN.test(productName) || (Boolean(optionText) && SET_SUSPECT_PATTERN.test(optionText!))
}
