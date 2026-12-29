import { describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import { generateCjReviewDraft } from './cj-review-draft'
import type { CjOrderRow } from './cj-export'

const row = (sku: string, address: string, name: string): CjOrderRow => ({
  orderId: sku, marketplaceOrderId: sku, recipientName: '수신자', recipientPhone: '', recipientAddress: address,
  productName: name, quantity: 1, internalSku: sku, senderName: '발신자', senderPhone: '', senderAddress: '',
})

describe('CJ 검토용 초안', () => {
  it('sorts stockouts last and copies duplicate addresses and stockouts to review sheets', async () => {
    const bytes = await generateCjReviewDraft([row('B', '주소1', '나'), row('A', '주소1', '가'), row('C', '주소2', '다')], new Map([['A', '입고 미정']]))
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(bytes as unknown as ExcelJS.Buffer)
    const main = wb.getWorksheet('발주서')!
    expect(main.getCell('P4').value).toBe('A')
    expect(main.getCell('L4').value).toBe('가 [품절: 입고 미정]')
    expect(main.getCell('Z2').value).toMatchObject({ formula: expect.stringContaining('COUNTIF'), result: 2 })
    expect(main.getCell('A2').fill).toMatchObject({ fgColor: { argb: 'FFD9EAF7' } })
    expect(wb.getWorksheet('중복 주소지')!.rowCount).toBe(3)
    expect(wb.getWorksheet('품절')!.rowCount).toBe(2)
  })
  it('rejects unmapped items', async () => {
    await expect(generateCjReviewDraft([{ ...row('A', '주소', '가'), internalSku: undefined }], new Map())).rejects.toThrow('매핑 SKU')
  })
})

it('combines synthetic expanded components, gift matching and stock-list parsing into a workbook', async () => {
  const { previewGiftRules } = await import('./cj-review-gifts')
  const { parseShortMeetingStockList } = await import('@/lib/analytics/short-meeting-stock-list')
  // These rows represent the output of mapping and set expansion; the actual mapper is not exercised here.
  const components = [row('SET-1', '가상주소', '구성품1'), row('SET-2', '가상주소', '구성품2')]
  const rules = [{ id: 'r1', marketplaceId: null, conditionType: 'sku', minAmount: null, triggerSku: 'SET', conditions: [], giftSku: 'GIFT-1', giftQuantity: 1 }]
  const gifts = previewGiftRules('mall', [{ marketplaceItemId: 'source', unitPrice: '100', quantity: 1, fulfillmentCode: 'normal' }], components.map((r) => r.internalSku!), rules)
  const stock = parseShortMeetingStockList('품절날짜,상품,옵션,코드,상품코드2,입고일정\n2026-01-01,,,,SET-2,미정')
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(await generateCjReviewDraft([...components, ...gifts.map((gift) => row(gift.giftSku, '가상주소', '사은품'))], stock) as unknown as ExcelJS.Buffer)
  expect(workbook.getWorksheet('발주서')!.rowCount).toBe(4)
  expect(workbook.getWorksheet('발주서')!.getCell('P4').value).toBe('SET-2')
  expect(workbook.getWorksheet('품절')!.rowCount).toBe(2)
  expect(workbook.getWorksheet('중복 주소지')!.rowCount).toBe(4)
})
