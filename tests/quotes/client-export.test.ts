import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'
import { clientExportFilename, exportClientsToExcel } from '@/lib/quotes/client-export'
import type { QuoteWorkspaceClient } from '@/lib/quotes/store'

type WorkbookInput = Parameters<ExcelJS.Workbook['xlsx']['load']>[0]

function client(index: number): QuoteWorkspaceClient {
  return {
    id: `client-${index}`, clientName: `거래처 ${index}`, businessRegistrationNumber: '0000012345',
    clientGroup: '펀타스틱 회원', funtasticId: '000member', representativeName: '대표', contactName: '담당',
    contactPhone: '010-0000-0001', taxInvoiceEmail: 'member@example.com', address: '주소', recipientName: '수령인',
    recipientPhone: '010-0000-0002', recipientTitle: '대표이사 귀하', deliveryMessage: '배송 메모', memo: '=1+1',
  }
}

describe('client Excel export', () => {
  it('exports all supplied records and preserves source metadata and text identifiers', async () => {
    const input = Array.from({ length: 73 }, (_, index) => client(index + 1))
    const bytes = await exportClientsToExcel(input)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(bytes as unknown as WorkbookInput)
    const sheet = workbook.worksheets[0]
    expect(sheet.rowCount).toBe(74)
    expect(sheet.getRow(1).values).toEqual([undefined, '거래처명', '사업자번호', '거래처그룹', '펀타스틱ID', '대표자', '담당자', '연락처', '세금계산서 이메일', '주소', '기본 수령인', '기본 수령인 전화', '견적서 수신 표기', '배송 메모', '관리 메모'])
    expect(sheet.getCell('A74').value).toBe('거래처 73')
    expect(sheet.getCell('B2').value).toBe('0000012345')
    expect(sheet.getCell('B2').type).toBe(ExcelJS.ValueType.String)
    expect(sheet.getCell('B2').numFmt).toBe('@')
    expect(sheet.getCell('C2').value).toBe('펀타스틱 회원')
    expect(sheet.getCell('D2').value).toBe('000member')
    expect(sheet.getCell('N2').value).toBe('=1+1')
    expect(sheet.getCell('N2').type).toBe(ExcelJS.ValueType.String)
    expect(sheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 })
    expect(sheet.autoFilter).toBe('A1:N1')
  })

  it('can download an empty result with column headers intact', async () => {
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await exportClientsToExcel([]) as unknown as WorkbookInput)
    expect(workbook.worksheets[0].rowCount).toBe(1)
    expect(workbook.worksheets[0].columnCount).toBe(14)
  })

  it('uses the Korean calendar date in filenames', () => {
    expect(clientExportFilename(new Date('2026-12-03T16:00:00Z'))).toBe('거래처정보_20261204.xlsx')
  })
})
