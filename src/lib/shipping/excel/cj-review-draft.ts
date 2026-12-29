/** Isolated workbook transformation. Inputs must already have mapping, set expansion and gifts applied. */
import ExcelJS from 'exceljs'
import { formatPickingLocationPrefix, generateCjExcel, type CjOrderRow } from './cj-export'

export async function generateCjReviewDraft(rows: CjOrderRow[], soldOutBySku: ReadonlyMap<string, string>): Promise<Buffer> {
  if (rows.some((row) => !row.internalSku)) throw new Error('모든 품목의 매핑 SKU가 필요합니다.')
  const countByAddress = new Map<string, number>()
  for (const row of rows) {
    if (row.recipientAddress) countByAddress.set(row.recipientAddress.toLowerCase(), (countByAddress.get(row.recipientAddress.toLowerCase()) ?? 0) + 1)
  }
  const count = (row: CjOrderRow) => countByAddress.get(row.recipientAddress.toLowerCase()) ?? 0
  const soldOut = (row: CjOrderRow) => soldOutBySku.has(row.internalSku!)
  const compare = (a: string, b: string) => a.localeCompare(b, 'ko')
  const displayName = (row: CjOrderRow) => {
    const prefix = formatPickingLocationPrefix(row.pickingLocation)
    return prefix ? `${prefix} ${row.productName}` : row.productName
  }
  const sorted = [...rows].sort((a, b) => Number(soldOut(a)) - Number(soldOut(b)) ||
    compare(a.senderName, b.senderName) || a.quantity - b.quantity ||
    compare(a.productName, b.productName) || compare(displayName(a), displayName(b)) || count(a) - count(b))
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(await generateCjExcel(sorted) as unknown as ExcelJS.Buffer)
  const main = wb.getWorksheet('발주서')!
  main.getCell('Z1').value = '동일 주소지 건수'
  const duplicate = wb.addWorksheet('중복 주소지')
  const out = wb.addWorksheet('품절')
  for (const ws of [duplicate, out]) {
    ws.columns = main.columns.map((column) => ({ width: column.width }))
    ws.addRow(main.getRow(1).values)
    ws.getRow(1).font = { bold: true }
  }
  for (let i = 0; i < sorted.length; i++) {
    const row = sorted[i]
    const excelRow = main.getRow(i + 2)
    if (soldOut(row)) excelRow.getCell(12).value = `${row.productName} [품절: ${soldOutBySku.get(row.internalSku!) || '품절'}]`
    excelRow.getCell(26).value = { formula: `IF(D${i + 2}="",0,COUNTIF($D$2:$D$${sorted.length + 1},SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(D${i + 2},"~","~~"),"*","~*"),"?","~?")))`, result: count(row) }
    if (count(row) > 1) {
      for (let col = 1; col <= 26; col++) excelRow.getCell(col).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9EAF7' } }
    }
    for (const ws of [count(row) > 1 ? duplicate : null, soldOut(row) ? out : null]) {
      if (!ws) continue
      const copy = ws.addRow(excelRow.values)
      copy.getCell(26).value = { formula: `IF(D${copy.number}="",0,COUNTIF('발주서'!$D$2:$D$${sorted.length + 1},SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(D${copy.number},"~","~~"),"*","~*"),"?","~?")))`, result: count(row) }
      if (count(row) > 1) for (let col = 1; col <= 26; col++) copy.getCell(col).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9EAF7' } }
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer() as ArrayBuffer)
}
