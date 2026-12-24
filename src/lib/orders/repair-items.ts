import { createHash } from 'node:crypto'
import { z } from 'zod'

const value = (max: number) => z.string().trim().min(1).max(max)
export const repairRequest = z.object({
  orderId: z.string().uuid(), orderNumber: value(200), marketplaceId: value(50), itemId: z.string().uuid(),
  productName: value(1000), optionText: value(1000).optional(), marketplaceItemId: value(200).optional(), sku: value(100).optional(),
  apply: z.boolean().optional().default(false), previewToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict().refine(v => !v.apply || !!v.previewToken)
export type RepairRequest = z.infer<typeof repairRequest>
const placeholders = new Set(['펀타스틱B2B상품', 'SSG상품', '상품명미확인'])
export type RepairItem = { id: string; productName: string; optionText: string | null; marketplaceItemId: string | null; sku: string | null; lockedAt: Date | null; lockedSku: string | null; lockedProductName: string | null; lockedOptionName: string | null; lockedQuantity: number | null; lockedMappingCodeId: string | null; lockedMappingCode: string | null; lockedByUserId: string | null }
export function planRepair(input: RepairRequest, item: RepairItem) {
  if (item.id !== input.itemId || !placeholders.has(item.productName.trim()) || placeholders.has(input.productName)) throw new Error('ineligible')
  if (item.sku || item.lockedAt || item.lockedSku || item.lockedProductName || item.lockedOptionName || item.lockedQuantity !== null || item.lockedMappingCodeId || item.lockedMappingCode || item.lockedByUserId) throw new Error('ineligible')
  const update: { productName: string; optionText?: string; marketplaceItemId?: string; sku?: string } = { productName: input.productName }
  for (const key of ['optionText', 'marketplaceItemId', 'sku'] as const) {
    const proposed = input[key], existing = item[key]
    if (proposed && existing && proposed !== existing) throw new Error('ineligible')
    if (proposed && !existing) update[key] = proposed
  }
  return update
}
export function repairToken(workspaceId: string, input: RepairRequest, order: unknown, item: unknown) {
  const { orderId, orderNumber, marketplaceId, itemId, productName, optionText, marketplaceItemId, sku } = input
  const proposal = { orderId, orderNumber, marketplaceId, itemId, productName, optionText, marketplaceItemId, sku }
  return createHash('sha256').update(JSON.stringify({ workspaceId, proposal, order, item })).digest('hex')
}
