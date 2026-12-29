import type { PurchaseRequestStatus } from './purchase-request-status'

export const PURCHASE_1688_HISTORY_STATUSES = [
  'purchase_completed', 'inspecting', 'china_arrived', 'outbound_requested', 'completed',
] as const satisfies readonly PurchaseRequestStatus[]

export type Purchase1688HistoryEntry = {
  orderNumber: string
  date: string | null
  optionName: string | null
  quantity: number | null
  unitPriceCny: number | null
}

export type Purchase1688HistoryRow = {
  sku: string
  status: PurchaseRequestStatus
  reference: string | null
  purchaseMethod: string | null
  optionName: string | null
  purchaseDate: unknown
  requestDate: string | null
  outboundDate: string | null
  actualQuantity: number | null
  requestedQuantity: number
  unitPriceCny: string | null
}

const historyStatuses = new Set<PurchaseRequestStatus>(PURCHASE_1688_HISTORY_STATUSES)
const otherMarketplace = /(?:pinduoduo|핀둬둬|拼多多|타오바오|taobao|淘宝|티몰|tmall|天猫)/i
const numericOrder = /^[1-9][0-9]{9,39}$/
const ymd = /^\d{4}-\d{2}-\d{2}$/

export function purchase1688OrderNumbers(reference: string | null, purchaseMethod?: string | null) {
  if (otherMarketplace.test(purchaseMethod ?? '')) return []
  const parts = (reference?.normalize('NFKC').trim() ?? '').split(/[,;/、\s]+/).filter(Boolean)
  return parts.every((part) => numericOrder.test(part)) ? [...new Set(parts)] : []
}

export function groupPurchase1688History(rows: readonly Purchase1688HistoryRow[]) {
  const result = new Map<string, Map<string, Purchase1688HistoryEntry>>()
  const candidates = [...rows]
    .filter((row) => historyStatuses.has(row.status))
    .map((row) => {
      const numbers = purchase1688OrderNumbers(row.reference, row.purchaseMethod)
      if (numbers.length === 0) return null
      const outbound = row.status === 'outbound_requested' || row.status === 'completed'
      const date = typeof row.purchaseDate === 'string' && ymd.test(row.purchaseDate)
        ? row.purchaseDate
        : (outbound ? null : row.outboundDate) ?? row.requestDate
      // A combined reference has one source-row total. A shipment's requested
      // quantity can represent only the dispatched portion of the purchase.
      const sourceQuantity = numbers.length === 1 ? row.actualQuantity ?? (outbound ? null : row.requestedQuantity) : null
      const quantity = sourceQuantity !== null && Number.isSafeInteger(sourceQuantity) && sourceQuantity > 0 && sourceQuantity <= 2_147_483_647 ? sourceQuantity : null
      const unit = row.unitPriceCny === null ? null : Number(row.unitPriceCny)
      return { row, numbers, date, quantity, unit: unit !== null && Number.isFinite(unit) && unit >= 0.01 && unit <= 9_999_999_999.99 ? unit : null }
    })
    .filter((value) => value !== null)
    .sort((left, right) => Number(right.quantity !== null) - Number(left.quantity !== null)
      || Number(Boolean(right.row.purchaseDate)) - Number(Boolean(left.row.purchaseDate))
      || (right.date ?? '').localeCompare(left.date ?? ''))

  for (const { row, numbers, date, quantity, unit } of candidates) {
    const byNumber = result.get(row.sku) ?? new Map<string, Purchase1688HistoryEntry>()
    for (const orderNumber of numbers) {
      if (!byNumber.has(orderNumber)) {
        byNumber.set(orderNumber, { orderNumber, date, optionName: row.optionName, quantity, unitPriceCny: unit })
      }
    }
    result.set(row.sku, byNumber)
  }

  return new Map([...result].map(([sku, byNumber]) => [sku, [...byNumber.values()]
    .sort((left, right) => (right.date ?? '').localeCompare(left.date ?? '') || right.orderNumber.localeCompare(left.orderNumber))]))
}
