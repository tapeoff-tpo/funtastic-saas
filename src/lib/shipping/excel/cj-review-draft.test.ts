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
