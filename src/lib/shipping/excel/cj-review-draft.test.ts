import { describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import { generateCjReviewDraft } from './cj-review-draft'
import type { CjOrderRow } from './cj-export'

const row = (sku: string, address: string, name: string): CjOrderRow => ({
  orderId: sku, marketplaceOrderId: sku, recipientName: '수신자', recipientPhone: '', recipientAddress: address,
  productName: name, quantity: 1, internalSku: sku, senderName: '발신자', senderPhone: '', senderAddress: '',
})

describe('CJ 검토용 초안', () => {
  it('sorts stockout bundles last and copies duplicate addresses and stockout companion rows to review sheets', async () => {
    const bytes = await generateCjReviewDraft([row('B', '주소1', '나'), row('A', '주소1', '가'), row('C', '주소2', '다')], new Map([['A', '입고 미정']]))
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(bytes as unknown as ExcelJS.Buffer)
    const main = wb.getWorksheet('발주서')!
    // C (normal) first, then A (direct stockout at 주소1) and B (in-stock companion at 주소1) grouped last
    expect(main.getCell('P2').value).toBe('C')
    expect(main.getCell('P3').value).toBe('A')
    expect(main.getCell('L3').value).toBe('가 [품절: 입고 미정]')
    expect(main.getCell('P4').value).toBe('B')
    expect(main.getCell('L4').value).toBe('나')
    expect(main.getCell('Z3').value).toMatchObject({ formula: expect.stringContaining('COUNTIF'), result: 2 })
    expect(main.getCell('A3').fill).toMatchObject({ fgColor: { argb: 'FFD9EAF7' } })
    expect(wb.getWorksheet('중복 주소지')!.rowCount).toBe(3)
    const out = wb.getWorksheet('품절')!
    expect(out.rowCount).toBe(3)
    expect([out.getCell('P2').value, out.getCell('P3').value]).toEqual(['A', 'B'])
    expect(out.getCell('L2').value).toBe('가 [품절: 입고 미정]')
    expect(out.getCell('L3').value).toBe('나')
  })

  it('bundles split-order rows and cross-order same-address combined shipments into 품절 sheet while tagging only direct stockouts', async () => {
    const stock = new Map([
      ['111723-0002', '12월 14일 (12월 31일 입고예정)'],
      ['111973-0003', '12월 28일 (1월 8일 입고예정)'],
      ['112425-0003', '12월 23일 (12월 31일 입고예정)'],
    ])
    const inputRows: CjOrderRow[] = [
      // Single normal order (must NOT enter 품절)
      { ...row('100001-0001', '[06000] 서울 강남구 정상길 1', '정상상품'), orderId: 'o-norm', marketplaceOrderId: 'M-NORM', senderName: '도매꾹' },
      // Unrelated orders with placeholder '-' address (must NOT group together by '-')
      { ...row('112425-0003', '-', '단독품절상품'), orderId: 'o-single-out', marketplaceOrderId: 'M-SINGLE-OUT', senderName: '펀타스틱 B2B' },
      { ...row('100002-0001', '-', '주소없음정상'), orderId: 'o-dash-ok', marketplaceOrderId: 'M-DASH-OK', senderName: '펀타스틱 B2B' },
      // Split-copy order (different orderId, same marketplaceOrderId & address): 1 sold-out + 1 in-stock companion
      { ...row('111723-0002', '[12345] 경기 광주시 테스트로 10 101호', '폴루아 심플 파일꽂이'), orderId: 'o-split-1', marketplaceOrderId: '353278261', senderName: '오늘의집', quantity: 6 },
      { ...row('111723-0001', '[12345] 경기 광주시 테스트로 10 101호', '폴루아 심플 파일꽂이'), orderId: 'o-split-2', marketplaceOrderId: '353278261', senderName: '오늘의집', quantity: 1 },
      // Cross-order same recipient address (different marketplaceOrderId, slight spacing variance in address)
      { ...row('111973-0003', '[54321] 부산 해운대구 바다로 5 202호', '모듈러 내열유리 찜기'), orderId: 'o-comb-a', marketplaceOrderId: 'ORD-A', senderName: '펀타스틱 B2B' },
      { ...row('111973-0001', '[54321] 부산 해운대구 바다로 5  202호', '모듈러 내열유리 찜기'), orderId: 'o-comb-b', marketplaceOrderId: 'ORD-B', senderName: '펀타스틱 B2B' },
    ]

    const bytes = await generateCjReviewDraft(inputRows, stock)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(bytes as unknown as ExcelJS.Buffer)
    const out = wb.getWorksheet('품절')!

    const outRows = []
    for (let r = 2; r <= out.rowCount; r += 1) {
      outRows.push({
        orderId: out.getCell(r, 10).value,
        mktOrderId: out.getCell(r, 18).value,
        sku: out.getCell(r, 16).value,
        innerName: out.getCell(r, 12).value,
      })
    }

    // Total 5 rows in 품절: 1 single stockout + 2 split-order rows + 2 cross-order combined-address rows.
    // Normal order M-NORM and unrelated '-' address order M-DASH-OK must NOT be in 품절.
    expect(outRows).toHaveLength(5)
    expect(outRows.map((r) => r.mktOrderId)).not.toContain('M-NORM')
    expect(outRows.map((r) => r.mktOrderId)).not.toContain('M-DASH-OK')

    const bySku = new Map(outRows.map((r) => [String(r.sku), r]))
    expect(bySku.get('112425-0003')?.innerName).toBe('단독품절상품 [품절: 12월 23일 (12월 31일 입고예정)]')
    expect(bySku.get('111723-0002')?.innerName).toBe('폴루아 심플 파일꽂이 [품절: 12월 14일 (12월 31일 입고예정)]')
    expect(bySku.get('111723-0001')?.innerName).toBe('폴루아 심플 파일꽂이')
    expect(bySku.get('111973-0003')?.innerName).toBe('모듈러 내열유리 찜기 [품절: 12월 28일 (1월 8일 입고예정)]')
    expect(bySku.get('111973-0001')?.innerName).toBe('모듈러 내열유리 찜기')
  })
  it('rejects unmapped items', async () => {
    await expect(generateCjReviewDraft([{ ...row('A', '주소', '가'), internalSku: undefined }], new Map())).rejects.toThrow('매핑 SKU')
  })
  it('populates C, I, M/N/O, T, X, Y columns and avoids double-parenthesizing sector codes', async () => {
    const fullRow: CjOrderRow = {
      orderId: 'ord-1',
      marketplaceOrderId: 'MKT-1',
      recipientName: '홍길동',
      recipientPhone: '010-1111-2222',
      recipientPhone2: '031-333-4444',
      recipientAddress: '경기 광주시 테스트로 1',
      productName: '델토 리드줄',
      optionText: '민트',
      quantity: 2,
      internalSku: '112001-0001',
      marketplaceItemId: '63598943',
      deliveryMessage: '[abcd1234]문 앞에 놓아주세요',
      senderName: '도매꾹',
      senderPhone: '070-7525-7771',
      senderAddress: '경기 광주시 직동로 8(직동) 물류창고',
      originalProductName: '강아지 리드줄',
      currentStock: 0,
      pickingLocation: '(F1-B-2-3)',
      adminMemo: 'S',
    }
    const bytes = await generateCjReviewDraft([fullRow], new Map())
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(bytes as unknown as ExcelJS.Buffer)
    const main = wb.getWorksheet('발주서')!
    expect(main.getCell('C2').value).toBe('031-333-4444')
    expect(main.getCell('E2').value).toBe('(F1-B-2-3) 델토 리드줄')
    expect(main.getCell('I2').value).toBe('[abcd1234]문 앞에 놓아주세요')
    expect(main.getCell('M2').value).toBe('도매꾹')
    expect(main.getCell('N2').value).toBe('070-7525-7771')
    expect(main.getCell('O2').value).toBe('경기 광주시 직동로 8(직동) 물류창고')
    expect(main.getCell('T2').value).toBe(0)
    expect(main.getCell('X2').value).toBe('(F1-B-2-3)')
    expect(main.getCell('Y2').value).toBe('S')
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
  const out = workbook.getWorksheet('품절')!
  expect(out.rowCount).toBe(4)
  expect(out.getCell('L2').value).toBe('사은품')
  expect(out.getCell('L3').value).toBe('구성품1')
  expect(out.getCell('L4').value).toBe('구성품2 [품절: 2026-01-01 미정]')
  expect(workbook.getWorksheet('중복 주소지')!.rowCount).toBe(4)
})
