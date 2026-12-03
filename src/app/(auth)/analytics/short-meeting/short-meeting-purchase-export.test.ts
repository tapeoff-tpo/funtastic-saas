import * as XLSX from 'xlsx'
import { describe, expect, it } from 'vitest'
import type { ShortMeetingPurchaseRow } from './short-meeting-purchase'
import { buildShortMeetingPurchaseWorkbook } from './short-meeting-purchase-export'

const rows: ShortMeetingPurchaseRow[] = [
  {
    sku: '0000123', productName: '=SUM(1,2)', optionName: '+옵션', outgoing: 4,
    domestic: -2.6, china: 2.4, pipeline: 3, target: 20.5, recommended: 10,
    reason: '재고 보충', relatedOption: false,
  },
  {
    sku: 'B', productName: '확인 상품', optionName: null, outgoing: 2,
    domestic: null, china: null, pipeline: null, target: null, recommended: null,
    reason: '국내 재고 확인 필요', relatedOption: false,
  },
]

function roundTrip(input: ShortMeetingPurchaseRow[]) {
  const original = buildShortMeetingPurchaseWorkbook(input)
  const data = XLSX.write(original, { type: 'buffer', bookType: 'xlsx' }) as Buffer
  return XLSX.read(data, { type: 'buffer' })
}

describe('short meeting purchase workbook', () => {
  it('writes the requested columns with editable blank quantities and typed values', () => {
    const workbook = roundTrip(rows)
    expect(workbook.SheetNames).toEqual(['숏미팅 발주'])
    const sheet = workbook.Sheets['숏미팅 발주']!
    expect(XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null })).toEqual([
      ['품목코드', '상품명', '옵션', '구매수량', '당일 출고수량', '예상 국내재고', '중국재고', '진행발주', '목표재고', '추천 발주수량', '추천 근거'],
      ['0000123', '=SUM(1,2)', '+옵션', null, 4, -3, 2, 3, 21, 10, '재고 보충'],
      ['B', '확인 상품', '', null, 2, '확인 필요', '확인 필요', '확인 필요', '확인 필요', '확인 필요', '국내 재고 확인 필요'],
    ])
    expect(sheet.A2).toMatchObject({ t: 's', v: '0000123' })
    expect(sheet.B2).toMatchObject({ t: 's', v: '=SUM(1,2)' })
    expect(sheet.B2.f).toBeUndefined()
    expect(sheet.C2.f).toBeUndefined()
    expect(sheet.E2).toMatchObject({ t: 'n', v: 4 })
    expect(sheet.J2).toMatchObject({ t: 'n', v: 10 })
    expect(sheet.D2).toBeUndefined()
    expect(sheet.D3).toBeUndefined()
  })

  it('keeps the template headers when no products are displayed', () => {
    const sheet = roundTrip([]).Sheets['숏미팅 발주']!
    const result = XLSX.utils.sheet_to_json(sheet, { header: 1 })
    expect(result).toHaveLength(1)
    expect((result[0] as string[])).toHaveLength(11)
  })
})
