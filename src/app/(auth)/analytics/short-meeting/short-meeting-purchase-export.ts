import * as XLSX from 'xlsx'
import type { ShortMeetingPurchaseRow } from './short-meeting-purchase'

const headers = [
  '품목코드', '상품명', '옵션', '구매수량', '당일 출고수량', '예상 국내재고',
  '중국재고', '진행발주', '목표재고', '추천 발주수량', '추천 근거',
]

function quantity(value: number | null): number | string {
  if (value == null || !Number.isFinite(value)) return '확인 필요'
  const rounded = value < 0 ? -Math.round(-value) : Math.round(value)
  return rounded === 0 ? 0 : rounded
}

/** String cells are written as text, including values that begin with '='. */
export function buildShortMeetingPurchaseWorkbook(rows: ShortMeetingPurchaseRow[]): XLSX.WorkBook {
  const worksheet = XLSX.utils.aoa_to_sheet([
    headers,
    ...rows.map((row) => [
      row.sku, row.productName, row.optionName ?? '', null,
      quantity(row.outgoing), quantity(row.domestic), quantity(row.china), quantity(row.pipeline),
      quantity(row.target), quantity(row.recommended), row.reason,
    ]),
  ])
  worksheet['!cols'] = [16, 30, 22, 13, 16, 16, 13, 13, 13, 17, 36].map((wch) => ({ wch }))
  worksheet['!autofilter'] = { ref: `A1:K${Math.max(1, rows.length + 1)}` }
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, worksheet, '숏미팅 발주')
  return workbook
}

export function downloadShortMeetingPurchaseWorkbook(rows: ShortMeetingPurchaseRow[], meetingDate: string, firstRoundOnly = false): void {
  XLSX.writeFile(buildShortMeetingPurchaseWorkbook(rows), `숏미팅_발주_${meetingDate}${firstRoundOnly ? '_1차기준' : ''}.xlsx`)
}
