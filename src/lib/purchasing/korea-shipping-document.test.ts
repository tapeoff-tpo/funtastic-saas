import { expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import { exportKoreaShippingDocument, koreaShippingRows, formatKoreaBoxNumbers } from './korea-shipping-document'
import type { ImportDocumentDetail } from './china-import-document'
const detail: ImportDocumentDetail = {
  shipment: { shipmentNo: 'CN-1', status: 'packing', originWarehouseCode: '중국', destinationName: '인천', plannedOutboundDate: '2026-11-20', createdAt: '2026-11-20' },
  pallets: [{ id: 'p', palletNo: '1' }],
  boxes: [{ id: 'b', boxNo: '1', palletId: 'p', status: 'open' }, { id: 'c', boxNo: '2', palletId: null, status: 'open' }],
  items: [{ id: 'a', sku: '100-0001', productName: '컵', optionName: '흰색', warehouseCode: '쿠팡', reservedQuantity: 3, packedQuantity: 3 }, { id: 'x', sku: '200', productName: '접시', optionName: '', warehouseCode: '중국', reservedQuantity: 2, packedQuantity: 2 }],
  boxItems: [{ id: 'l', boxId: 'b', shipmentItemId: 'a', quantity: 3 }, { id: 'm', boxId: 'b', shipmentItemId: 'x', quantity: 1 }, { id: 'n', boxId: 'c', shipmentItemId: 'x', quantity: 1 }],
}
it('keeps mixed-box SKUs and classifies only warehouse, Coupang and bulk', async () => {
  const rows = koreaShippingRows(detail)
  expect(rows[0]).toMatchObject({ pallet: '1', quantity: 3, coupang: 3, warehouse: 0 })
  expect(rows.at(-1)).toMatchObject({ pallet: 'BOX', warehouse: 1 })
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(await exportKoreaShippingDocument(detail) as unknown as ExcelJS.Buffer)
  expect(workbook.worksheets).toHaveLength(2)
  const sheet = workbook.worksheets[0]
  expect(sheet.getRow(2).values).toContain('쿠팡')
  expect(sheet.getRow(2).values).not.toContain('무게(kg)')
  expect(sheet.getCell('C6').value).toMatchObject({ result: 2 })
  expect(sheet.getCell('G6').value).toMatchObject({ result: 5 })
})

it('merges exact option SKUs within each pallet and merges the pallet heading', async () => {
  const source: ImportDocumentDetail = {
    ...detail,
    items: [...detail.items, { ...detail.items[0], id: 'duplicate', optionName: '흰색', location: 'A-01' }, { ...detail.items[0], id: 'other-option', sku: '100-0002', optionName: '검정', location: 'A-02' }],
    boxItems: [...detail.boxItems, { id: 'extra', boxId: 'b', shipmentItemId: 'duplicate', quantity: 2 }, { id: 'option', boxId: 'b', shipmentItemId: 'other-option', quantity: 4 }],
  }
  const rows = koreaShippingRows(source)
  expect(rows.filter((row) => row.pallet === '1' && row.sku === '100-0001')).toHaveLength(1)
  expect(rows.find((row) => row.sku === '100-0001')).toMatchObject({ quantity: 5, location: 'A-01' })
  expect(rows.find((row) => row.sku === '100-0002')).toMatchObject({ quantity: 4, location: 'A-02' })
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(await exportKoreaShippingDocument(source) as unknown as ExcelJS.Buffer)
  for (const sheet of workbook.worksheets) {
    expect(sheet.getCell('A4').master.address).toBe('A3')
    expect(sheet.getCell('A5').master.address).toBe('A3')
    expect(sheet.getCell('K3').value).toBe('A-01')
  }
})


it('compresses consecutive boxes while keeping gaps and nonnumeric labels', () => {
  expect(formatKoreaBoxNumbers(['5', '2', '1', '4', '3', '8', '10', '9', 'BOX-A'])).toBe('1-5, 8-10, BOX-A')
  expect(formatKoreaBoxNumbers(['001', '002'])).toBe('001, 002')
})

it('combines matching product names and options across different SKUs without mixing options or pallets', async () => {
  const source: ImportDocumentDetail = {
    ...detail,
    boxes: [...detail.boxes, { id: 'd', boxNo: '3', palletId: 'p', status: 'open' }],
    items: [...detail.items, { ...detail.items[0], id: 'same', sku: '999-0001', location: 'A-01' }, { ...detail.items[0], id: 'black', sku: '999-0002', optionName: '검정' }],
    boxItems: [...detail.boxItems, { id: 's', boxId: 'd', shipmentItemId: 'same', quantity: 2 }, { id: 't', boxId: 'd', shipmentItemId: 'black', quantity: 4 }],
  }
  const rows = koreaShippingRows(source)
  expect(rows.filter((row) => row.name === '컵' && row.option === '흰색')).toHaveLength(1)
  expect(rows.find((row) => row.option === '흰색')).toMatchObject({ quantity: 5, sku: '100-0001, 999-0001', boxes: ['1', '3'], location: 'A-01' })
  expect(rows.find((row) => row.option === '검정')?.quantity).toBe(4)
})

it('shows box volume and reconciles mixed-box weights without double counting', async () => {
  const source: ImportDocumentDetail = { ...detail, boxes: [
    { ...detail.boxes[0], lengthCm: 50, widthCm: 40, heightCm: 30, grossWeightKg: 12 },
    { ...detail.boxes[1], lengthCm: 20, widthCm: 15, heightCm: 10, grossWeightKg: 5 },
  ] }
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(await exportKoreaShippingDocument(source) as unknown as ExcelJS.Buffer)
  for (const sheet of workbook.worksheets) {
    expect(sheet.getCell('L3').value).toBeCloseTo(0.27)
    expect(sheet.getCell('L6').result).toBeCloseTo(0.363)
    expect(sheet.getCell('M3').value).toBe(12.75)
    expect(sheet.getCell('M4').value).toBe(4.25)
    expect(sheet.getCell('M6').value).toMatchObject({ result: 22 })
    expect(sheet.pageSetup.printArea).toContain('M6')
  }
})


it('renders CBM and whole-number weights without changing underlying weight precision', async () => {
  const source: ImportDocumentDetail = { ...detail, boxes: [{ ...detail.boxes[0], lengthCm: 46.42, widthCm: 56.7, heightCm: 30.05, grossWeightKg: 12.345 }, detail.boxes[1]] }
  const buffer = await exportKoreaShippingDocument(source)
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer)
  const sheet = workbook.worksheets[0]
  expect(sheet.getCell('L3').value).toBeGreaterThan(0)
  expect(sheet.getCell('M3').value).toBe(13.00875)
  expect((sheet.getCell('M6').value as ExcelJS.CellFormulaValue).result).toBeCloseTo(17.345, 6)
  const { renderChinaImportPreview } = await import('./china-import-preview')
  const html = await renderChinaImportPreview(buffer)
  expect(html).not.toContain('박스</td>')
  expect(html).not.toContain('9.258')
  expect(html).toMatch(/>13<\/td>/)
  expect(html).toMatch(/>17<\/td>/)
})

it('applies saved totals separately to each pallet and leaves loose cartons untouched', () => {
  const source: ImportDocumentDetail = {
    ...detail,
    pallets: [{ ...detail.pallets[0], manualCbm: 0.6, tareWeightKg: 0 }, { id: 'q', palletNo: '2' }],
    boxes: [
      { ...detail.boxes[0], manualCbm: 0.1, grossWeightKg: 12 },
      { ...detail.boxes[1], manualCbm: 0.02, grossWeightKg: 5 },
      { id: 'd', boxNo: '3', palletId: 'q', status: 'open', manualCbm: 0.2, grossWeightKg: 8 },
    ],
    boxItems: [...detail.boxItems, { id: 'new', boxId: 'd', shipmentItemId: 'a', quantity: 1 }],
  }
  const rows = koreaShippingRows(source)
  expect(rows.find((row) => row.pallet === '1' && row.sku === '100-0001')).toMatchObject({ cbm: 0.45, weight: 9 })
  expect(rows.find((row) => row.pallet === '2')).toMatchObject({ cbm: 0.5, weight: 13 })
  expect(rows.find((row) => row.pallet === 'BOX')).toMatchObject({ cbm: 0.02, weight: 5 })
})

it('sorts the box sheet by numeric pallet number before carton number and puts loose cartons last', async () => {
  const source: ImportDocumentDetail = {
    ...detail,
    pallets: [{ id: 'p', palletNo: '10' }, { id: 'q', palletNo: '2' }, { id: 'r', palletNo: '1' }],
    boxes: [
      ...detail.boxes,
      { id: 'd', boxNo: '9', palletId: 'q', status: 'open' },
      { id: 'e', boxNo: '11', palletId: 'r', status: 'open' },
    ],
    boxItems: [...detail.boxItems,
      { id: 'fourth', boxId: 'd', shipmentItemId: 'a', quantity: 1 },
      { id: 'fifth', boxId: 'e', shipmentItemId: 'a', quantity: 1 },
    ],
  }
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(await exportKoreaShippingDocument(source, 'box') as unknown as ExcelJS.Buffer)
  const sheet = workbook.worksheets[0]
  expect([3, 4, 5, 6, 7].map((row) => sheet.getCell(`A${row}`).value)).toEqual(['1', '2', '10', '10', 'BOX'])
})
