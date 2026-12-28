import { createHash } from 'node:crypto'
import hashes from './legacy-funtastic-20261228-hashes.json'

const approved = new Set(hashes)

export function isApprovedLegacyItem(input: { orderId: string; itemId: string; orderNumber: string; sourceItemId: string; marketplaceProductId: string }): boolean {
  const key = createHash('sha256').update(JSON.stringify([input.orderId, input.itemId, input.orderNumber, input.sourceItemId, input.marketplaceProductId])).digest('hex')
  return approved.has(key)
}
