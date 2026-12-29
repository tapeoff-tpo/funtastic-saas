import { createHash } from 'node:crypto'
import { z } from 'zod'

const value = (max: number) => z.string().trim().min(1).max(max)
export const verifiedSourceRequest = z.object({
  orderId: z.string().uuid(), itemId: z.string().uuid(), orderNumber: value(200),
  marketplaceId: z.literal('funtastic-b2b'), productName: value(1000),
  optionText: value(500), quantity: z.number().int().positive(),
  marketplaceProductId: value(100), sourceItemId: value(200), sourceAccount: value(200),
  ownerConfirmedSingleAccount: z.boolean().default(false),
  sourceItems: z.array(z.object({ sourceItemId: value(200), productName: value(1000), optionText: value(500), quantity: z.number().int().positive(), marketplaceProductId: value(100) }).strict()).min(1).max(500),
  apply: z.boolean().default(false), previewToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict().refine(input => !input.apply || !!input.previewToken)
export type VerifiedSourceRequest = z.infer<typeof verifiedSourceRequest>

export function sourceEvidenceHash(input: VerifiedSourceRequest): string | null {
  const matches = input.sourceItems.filter(item => item.productName === input.productName && item.optionText === input.optionText)
  if (matches.length !== 1) return null
  const item = matches[0]
  if (item.sourceItemId !== input.sourceItemId || item.quantity !== input.quantity || item.marketplaceProductId !== input.marketplaceProductId) return null
  return createHash('sha256').update(JSON.stringify({ orderNumber: input.orderNumber, sourceAccount: input.sourceAccount, sourceItems: input.sourceItems })).digest('hex')
}

export function sourceIdentifierEligible(input: VerifiedSourceRequest, order: {
  id: string; userId: string; marketplaceId: string; marketplaceOrderId: string;
  status: string; previousStatus: string | null; mappedAt: Date | null; preparingAt: Date | null;
}, item: { id: string; orderId: string; productName: string; optionText: string | null;
  quantity: number; marketplaceItemId: string | null; sku: string | null; lockedAt: Date | null;
  lockedSku: string | null; lockedMappingCodeId: string | null }, workspaceId: string): boolean {
  return order.id === input.orderId && order.userId === workspaceId
    && order.marketplaceId === input.marketplaceId && order.marketplaceOrderId === input.orderNumber
    && order.status === 'new' && !order.previousStatus && !order.mappedAt && !order.preparingAt
    && item.id === input.itemId && item.orderId === order.id
    && item.productName === input.productName && item.optionText === input.optionText
    && item.quantity === input.quantity && !item.marketplaceItemId && !item.sku
    && !item.lockedAt && !item.lockedSku && !item.lockedMappingCodeId
}

export function normalizeCatalogMatchKey(value: string | null | undefined): string {
  if (!value) return ''
  return value
    .trim()
    .replace(/_(?:18제곱미터|재고관리용|집정리)\s*$/, '')
    .replace(/[^0-9a-zA-Z가-힣]+/g, '')
    .toLowerCase()
}

export function sourceIdentifierToken(workspaceId: string, input: VerifiedSourceRequest, state: unknown): string {
  const proposal = { ...input, apply: false, previewToken: undefined }
  return createHash('sha256').update(JSON.stringify({ workspaceId, proposal, state })).digest('hex')
}
