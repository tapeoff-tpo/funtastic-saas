import type { ImportDocumentDetail } from './china-import-document'
import { calculateChinaOutboundBoxCbm } from './china-outbound-dimensions'

export const SHIPMENT_PURCHASE_RATE_KRW = 205
export const SHIPMENT_PURCHASE_FEE_PERCENT = 3

export function calculateShipmentCost(
  detail: ImportDocumentDetail,
  inputs: { charges: number; vat: number; exchangeRate: number; prices: Record<string, number> },
) {
  const { charges, vat, exchangeRate, prices } = inputs
  if (![charges, vat].every((value) => Number.isSafeInteger(value) && value >= 0) || vat > charges
    || !Number.isFinite(exchangeRate) || exchangeRate <= 0) throw new Error('청구액, 공제 부가세, 환율을 확인해주세요.')
  const totals = new Map(detail.items.map((item) => [item.id, { sku: item.sku, name: item.productName, quantity: 0, cbm: 0, goods: 0 }]))
  const allocationsByBox = new Map<string, ImportDocumentDetail['boxItems']>()
  for (const line of detail.boxItems) {
    const lines = allocationsByBox.get(line.boxId) ?? []
    lines.push(line)
    allocationsByBox.set(line.boxId, lines)
  }
  const groups = new Map<string | null, Map<string, { quantity: number; baseCbm: number }>>()
  for (const box of detail.boxes) {
    const allocations = allocationsByBox.get(box.id)
    if (!allocations?.length) continue
    const boxCbm = calculateChinaOutboundBoxCbm(box)
    if (!boxCbm) throw new Error(`${box.boxNo} 박스 규격을 입력해주세요.`)
    const boxQuantity = allocations.reduce((sum, line) => sum + line.quantity, 0)
    if (boxQuantity <= 0) throw new Error(`${box.boxNo} 박스의 수량을 확인해주세요.`)
    const group = groups.get(box.palletId) ?? new Map<string, { quantity: number; baseCbm: number }>()
    for (const line of allocations) {
      const item = totals.get(line.shipmentItemId)
      if (!item) throw new Error('박스와 품목 연결을 확인해주세요.')
      item.quantity += line.quantity
      const allocation = group.get(line.shipmentItemId) ?? { quantity: 0, baseCbm: 0 }
      allocation.quantity += line.quantity
      allocation.baseCbm += boxCbm * line.quantity / boxQuantity
      group.set(line.shipmentItemId, allocation)
    }
    groups.set(box.palletId, group)
  }

  const purchaseFactor = (100 + SHIPMENT_PURCHASE_FEE_PERCENT) / 100 * exchangeRate
  const allocations = [...groups].map(([palletId, group]) => {
    const pallet = detail.pallets.find((entry) => entry.id === palletId)
    const baseCbm = [...group.values()].reduce((sum, line) => sum + line.baseCbm, 0)
    const finalCbm = palletId === null ? baseCbm : pallet && calculateChinaOutboundBoxCbm(pallet)
    if (!finalCbm) throw new Error(`${pallet?.palletNo ?? '팔레트'} 적재 후 실측 규격을 입력해주세요.`)
    const bySku = new Map<string, { sku: string; name: string; quantity: number; baseCbm: number; finalCbm: number; goods: number }>()
    for (const [itemId, line] of group) {
      const item = totals.get(itemId)!
      const price = prices[itemId]
      if (!Number.isFinite(price) || price < 0) throw new Error(`${item.sku}의 상품 매입 단가를 입력해주세요.`)
      const cbm = finalCbm * line.baseCbm / baseCbm
      const grouped = bySku.get(item.sku) ?? { sku: item.sku, name: item.name, quantity: 0, baseCbm: 0, finalCbm: 0, goods: 0 }
      item.cbm += cbm
      grouped.quantity += line.quantity
      grouped.baseCbm += line.baseCbm
      grouped.finalCbm += cbm
      grouped.goods += price * purchaseFactor * line.quantity
      bySku.set(item.sku, grouped)
    }
    return { palletId, palletNo: pallet?.palletNo ?? null, baseCbm, finalCbm, rows: [...bySku.values()] }
  }).sort((a, b) => a.palletNo === null ? (b.palletNo === null ? 0 : 1)
    : b.palletNo === null ? -1 : a.palletNo.localeCompare(b.palletNo, 'ko-KR', { numeric: true }))
  const bySku = new Map<string, { sku: string; name: string; quantity: number; cbm: number; goods: number }>()
  for (const source of detail.items) {
    const line = totals.get(source.id)!
    const price = prices[source.id]
    if (line.quantity !== source.reservedQuantity || line.quantity <= 0) throw new Error(`${line.sku}의 박스분할 수량을 확인해주세요.`)
    if (!Number.isFinite(price) || price < 0) throw new Error(`${line.sku}의 상품 매입 단가를 입력해주세요.`)
    const total = bySku.get(line.sku) ?? { ...line, quantity: 0, cbm: 0, goods: 0 }
    total.quantity += line.quantity
    total.cbm += line.cbm
    total.goods += price * purchaseFactor * line.quantity
    bySku.set(line.sku, total)
  }
  const rows = [...bySku.values()]
  const cbm = rows.reduce((sum, row) => sum + row.cbm, 0)
  if (!cbm || !Number.isFinite(cbm)) throw new Error('배분할 출고 부피가 없습니다.')
  const distributable = charges - vat
  const shares = rows.map((row, index) => {
    const exact = distributable * row.cbm / cbm
    return { index, fraction: exact % 1, won: Math.floor(exact) }
  })
  const remainder = distributable - shares.reduce((sum, share) => sum + share.won, 0)
  for (const share of [...shares].sort((a, b) => b.fraction - a.fraction || a.index - b.index).slice(0, remainder)) share.won++
  return { cbm, distributable, allocations, rows: rows.map((row, index) => ({
    ...row, allocated: shares[index].won, unitCost: (row.goods + shares[index].won) / row.quantity,
  })) }
}
