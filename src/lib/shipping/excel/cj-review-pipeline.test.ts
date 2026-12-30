import { describe, expect, it, vi } from 'vitest'
import ExcelJS from 'exceljs'
import { parseShortMeetingStockList } from '@/lib/analytics/short-meeting-stock-list'
import { generateCjReviewFromSnapshot, type CjReviewSnapshot } from './cj-review-pipeline'
import type { CjOrderRow } from './cj-export'

const row = (sku: string, name: string, quantity = 1): CjOrderRow => ({ orderId: 'synthetic-order', marketplaceOrderId: 'synthetic-market', recipientName: '가상', recipientPhone: '', recipientAddress: '가상주소', productName: name, quantity, internalSku: sku, senderName: '발신', senderPhone: '', senderAddress: '' })
const snapshot = (): CjReviewSnapshot => ({
  orders: [{ status: 'new', marketplaceId: 'mall', items: [{ marketplaceItemId: 'product', unitPrice: '5000', quantity: 1, fulfillmentCode: 'normal' }], components: [row('SET-1', '가', 2), row('SET-2', '나')] }],
  activeGiftRules: [{ id: 'rule', marketplaceId: null, conditionType: 'sku', minAmount: null, triggerSku: 'SET', conditions: [], giftSku: 'GIFT', giftQuantity: 1 }],
  giftProducts: new Map([['GIFT', { productName: '사은품' }]]),
})

describe('CJ review pipeline', () => {
  it('generates a review workbook with expanded set, gift, stock list and duplicate addresses without mutations', async () => {
    const input = snapshot()
    const original = JSON.stringify(input.orders)
    const stock = parseShortMeetingStockList('품절날짜,상품,옵션,코드,상품코드2,입고일정\n2026-01-01,,,,GIFT,미정')
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await generateCjReviewFromSnapshot(input, async () => stock) as unknown as ExcelJS.Buffer)
    const main = workbook.getWorksheet('발주서')!
    expect(main.rowCount).toBe(4)
    expect(main.getCell('P4').value).toBe('GIFT')
    expect(main.getCell('L4').value).toContain('품절')
    expect(main.getCell('Z2').value).toMatchObject({ formula: expect.stringContaining('COUNTIF'), result: 3 })
    expect(main.getCell('A2').fill).toMatchObject({ fgColor: { argb: 'FFD9EAF7' } })
    const out = workbook.getWorksheet('품절')!
    expect(out.rowCount).toBe(4)
    expect(String(out.getCell('L2').value)).not.toContain('품절')
    expect(String(out.getCell('L3').value)).not.toContain('품절')
    expect(String(out.getCell('L4').value)).toContain('품절')
    expect(workbook.getWorksheet('중복 주소지')!.rowCount).toBe(4)
    expect(JSON.stringify(input.orders)).toBe(original)
  })
  it('fails closed on stock lookup failure, missing gift product, and invalid components', async () => {
    const input = snapshot()
    await expect(generateCjReviewFromSnapshot(input, async () => { throw new Error('품절 조회 실패') })).rejects.toThrow('품절 조회 실패')
    await expect(generateCjReviewFromSnapshot({ ...input, giftProducts: new Map() }, async () => new Map())).rejects.toThrow('사은품 정보')
    const invalid = snapshot()
    const load = vi.fn(async () => new Map<string, string>())
    await expect(generateCjReviewFromSnapshot({ ...invalid, orders: [{ ...invalid.orders[0], components: [row('', '불명')] }] }, load)).rejects.toThrow('스냅샷')
    expect(load).not.toHaveBeenCalled()
  })
  it('does not duplicate a previously applied gift', async () => {
    const input = snapshot()
    const existing = { marketplaceItemId: 'gift:rule', unitPrice: '0', quantity: 1, fulfillmentCode: 'gift' }
    const alreadyGifted = { ...input, orders: [{ ...input.orders[0], items: [...input.orders[0].items, existing], components: [...input.orders[0].components, row('GIFT', '사은품')] }] }
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await generateCjReviewFromSnapshot(alreadyGifted, async () => new Map()) as unknown as ExcelJS.Buffer)
    expect(workbook.getWorksheet('발주서')!.rowCount).toBe(4)
  })
})

it('uses the existing live stock-list reader and aborts on an invalid response', async () => {
  const originalFetch = globalThis.fetch
  const fetchMock = vi.fn().mockResolvedValueOnce(new Response('품절날짜,상품,옵션,코드,상품코드2,입고일정\n2026-01-01,,,,SET-2,미정', { status: 200 })).mockResolvedValueOnce(new Response('invalid', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
  try {
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await generateCjReviewFromSnapshot(snapshot()) as unknown as ExcelJS.Buffer)
    expect(workbook.getWorksheet('발주서')!.getCell('P3').value).toBe('SET-2')
    expect(String(workbook.getWorksheet('발주서')!.getCell('L3').value)).toContain('품절')
    await expect(generateCjReviewFromSnapshot(snapshot())).rejects.toThrow('품절리스트의 열 구성')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  } finally {
    vi.stubGlobal('fetch', originalFetch)
  }
})
