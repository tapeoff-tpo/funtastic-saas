import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { parseEcountPurchase1688Archive } from './ecount-purchasing-sync'
import { mergePurchase1688Archive } from './purchase-1688-archive'

it('keeps old Ecount purchases before operational retention and skips rounded Excel identifiers', async () => {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('구매현황')
  sheet.addRow(['일자', '품목코드', '규격', '발주서-no', '발주계획일자', '구입관리코드',
    '진행상태', '구매수량(EA)', '주문서번호(C)', '변경 단가(C)'])
  const row = (date: string, number: string | number, status = '확인') => [
    date, '110863-0002', '블랙', date, date, date, status, 40, number, 14.4,
  ]
  sheet.addRow(row('20240308', '9900000000000000001'))
  sheet.addRow(row('20240308', '9900000000000000001'))
  sheet.addRow(row('20240309', 9900000000000000000))
  sheet.addRow(row('20240310', '9900000000000000003', '미확인'))
  const fileBuffer = Uint8Array.from(new Uint8Array(await book.xlsx.writeBuffer())).buffer
  const archive = await parseEcountPurchase1688Archive({ fileName: 'history.xlsx', fileBuffer })
  expect(archive).toEqual({
    entries: [{
      sku: '110863-0002', orderNumber: '9900000000000000001', date: '2024-03-08', optionName: '블랙',
      quantity: 40, unitPriceCny: 14.4,
    }],
    skipped: 2, duplicates: 1,
  })
})

it('merges active and archived rows without duplicating a SKU and order number', () => {
  const active = { orderNumber: '9900000000000000001', date: '2024-03-08', optionName: '블랙', quantity: 40, unitPriceCny: 14.4 }
  const archived = { ...active, sku: '110863-0002', quantity: 45, unitPriceCny: null }
  const history = mergePurchase1688Archive(new Map([['110863-0002', [active]]]), [archived])
  expect(history.get('110863-0002')).toEqual([{ ...active, quantity: 45 }])
})
