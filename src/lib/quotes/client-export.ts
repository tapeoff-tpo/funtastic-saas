import ExcelJS from 'exceljs'
import type { QuoteWorkspaceClient } from './store'

const CLIENT_EXPORT_COLUMNS = [
  { header: '거래처명', key: 'clientName', width: 30 },
  { header: '사업자번호', key: 'businessRegistrationNumber', width: 18 },
  { header: '거래처그룹', key: 'clientGroup', width: 22 },
  { header: '펀타스틱ID', key: 'funtasticId', width: 24 },
  { header: '대표자', key: 'representativeName', width: 18 },
  { header: '담당자', key: 'contactName', width: 18 },
  { header: '연락처', key: 'contactPhone', width: 22 },
  { header: '세금계산서 이메일', key: 'taxInvoiceEmail', width: 34 },
  { header: '주소', key: 'address', width: 50 },
  { header: '기본 수령인', key: 'recipientName', width: 18 },
  { header: '기본 수령인 전화', key: 'recipientPhone', width: 22 },
  { header: '견적서 수신 표기', key: 'recipientTitle', width: 26 },
  { header: '배송 메모', key: 'deliveryMessage', width: 42 },
  { header: '관리 메모', key: 'memo', width: 60 },
] as const satisfies ReadonlyArray<{ header: string; key: keyof QuoteWorkspaceClient; width: number }>

export function clientExportFilename(now = new Date()): string {
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now)
  const part = (name: Intl.DateTimeFormatPartTypes) => date.find(entry => entry.type === name)?.value ?? ''
  return `거래처정보_${part('year')}${part('month')}${part('day')}.xlsx`
}

/** Export every supplied matching client; pagination is applied only to the screen. */
export async function exportClientsToExcel(clients: QuoteWorkspaceClient[]): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Funtastic'
  const sheet = workbook.addWorksheet('거래처 정보')
  sheet.columns = CLIENT_EXPORT_COLUMNS.map(column => ({ ...column, style: { numFmt: '@' } }))
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: CLIENT_EXPORT_COLUMNS.length } }
  const header = sheet.getRow(1)
  header.height = 26
  header.eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FF334155' }, size: 11 }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center' }
  })
  for (const client of clients) {
    // Explicit strings preserve leading zeros and keep formula-looking input as text.
    const row = sheet.addRow(CLIENT_EXPORT_COLUMNS.map(column => String(client[column.key] ?? '')))
    row.eachCell({ includeEmpty: true }, cell => {
      cell.numFmt = '@'
      cell.alignment = { vertical: 'top', wrapText: true }
      cell.font = { size: 10 }
    })
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer())
}
