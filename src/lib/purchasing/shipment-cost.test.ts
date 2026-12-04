import { describe, expect, it } from 'vitest'
import { calculateShipmentCost } from './shipment-cost'
import type { ImportDocumentDetail } from './china-import-document'

const packing: ImportDocumentDetail = {
  shipment: { shipmentNo: 'TEST', status: 'dispatched', originWarehouseCode: 'CN', destinationName: null, plannedOutboundDate: null, createdAt: '2026-11-17' },
  items: [
    { id: 'a', sku: 'A', productName: '상품 A', warehouseCode: 'CN', optionName: null, reservedQuantity: 10, packedQuantity: 10 },
    { id: 'b', sku: 'B', productName: '상품 B', warehouseCode: 'CN', optionName: null, reservedQuantity: 4, packedQuantity: 4 },
  ],
  pallets: [{ id: 'p', palletNo: 'P1', lengthCm: 100, widthCm: 100, heightCm: 150 }],
  boxes: [
    { id: 'mix', boxNo: '1', palletId: 'p', status: 'packed', lengthCm: 100, widthCm: 100, heightCm: 100 },
    { id: 'loose', boxNo: '2', palletId: null, status: 'packed', lengthCm: 100, widthCm: 100, heightCm: 50 },
  ],
  boxItems: [
    { id: 'a1', boxId: 'mix', shipmentItemId: 'a', quantity: 10 },
    { id: 'b1', boxId: 'mix', shipmentItemId: 'b', quantity: 2 },
    { id: 'b2', boxId: 'loose', shipmentItemId: 'b', quantity: 2 },
  ],
}
const input = { charges: 2538506, vat: 1136460, exchangeRate: 200, prices: { a: 10, b: 20 } }

describe('shipment landed costs', () => {
  it('counts outer pallets and loose boxes once and reconciles every won after VAT', () => {
    const result = calculateShipmentCost(packing, input)
    expect(result.cbm).toBe(2)
    expect(result.distributable).toBe(1402046)
    expect(result.rows[0].cbm).toBeCloseTo(1.25)
    expect(result.rows[1].cbm).toBeCloseTo(0.75)
    expect(result.rows.reduce((sum, row) => sum + row.allocated, 0)).toBe(1402046)
    expect(result.rows[0].goods).toBe(20600)
    expect(result.rows[0].unitCost).toBe((20600 + result.rows[0].allocated) / 10)
  })

  it('displays the saved pallet size difference once and leaves loose boxes unchanged', () => {
    const result = calculateShipmentCost({
      ...packing, pallets: [{ ...packing.pallets[0], manualCbm: 1.3 }],
    }, input)
    const [pallet, looseBoxes] = result.allocations
    expect(pallet.finalCbm - pallet.baseCbm).toBeCloseTo(0.3)
    expect(pallet.rows[0].finalCbm - pallet.rows[0].baseCbm).toBeCloseTo(0.25)
    expect(pallet.rows[1].finalCbm - pallet.rows[1].baseCbm).toBeCloseTo(0.05)
    expect(looseBoxes.finalCbm - looseBoxes.baseCbm).toBe(0)
    expect(pallet.rows[0].goods).toBe(20600)
  })

  it('keeps the same volume per SKU when one SKU appears on multiple lines in a box', () => {
    const [first, ...remaining] = packing.boxItems
    const boxItems = [
      { ...first, quantity: 3 },
      { ...first, id: 'a2', quantity: 7 },
      ...remaining,
    ]
    const result = calculateShipmentCost({ ...packing, boxItems }, input)
    expect(result.rows[0].cbm).toBeCloseTo(1.25)
    expect(result.rows[1].cbm).toBeCloseTo(0.75)
  })

  it('requires the loaded pallet measurements', () => {
    expect(() => calculateShipmentCost({ ...packing, pallets: [] }, input)).toThrow('실측 규격')
  })
})
