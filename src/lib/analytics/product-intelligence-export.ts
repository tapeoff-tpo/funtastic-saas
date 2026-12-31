/**
 * Excel (.xlsx) workbook generator for Dead/Overstock Clearance Action List.
 * Strictly zero customer PII.
 */

import ExcelJS from 'exceljs'
import { formatUnitCostSourceLabel } from './product-intelligence-formulas'
import type { DeadStockRow, DeadStockSummary } from './product-intelligence-types'

export async function buildDeadStockExcelBuffer(params: {
  rows: DeadStockRow[]
  summary: DeadStockSummary
  generatedDate: string
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Funtastic SaaS'
  wb.created = new Date()

  const ws = wb.addWorksheet('악성·과잉재고 처방 리스트', {
    views: [{ state: 'frozen', ySplit: 4 }],
  })

  // Title & summary header
  ws.mergeCells('A1:P1')
  const titleCell = ws.getCell('A1')
  titleCell.value = `악성·과잉재고 소진 처방 리스트 (기준일: ${params.generatedDate})`
  titleCell.font = { bold: true, size: 13 }
  titleCell.alignment = { vertical: 'middle' }
  ws.getRow(1).height = 24

  ws.mergeCells('A2:P2')
  const summaryCell = ws.getCell('A2')
  summaryCell.value =
    `전체 유재고 ${params.summary.inStockSkuCount.toLocaleString('ko-KR')}종 (${params.summary.totalInventoryValueKrw.toLocaleString('ko-KR')}원)` +
    ` | 90일+ 무판매 악성 ${params.summary.critical90Count.toLocaleString('ko-KR')}종 (${params.summary.critical90ValueKrw.toLocaleString('ko-KR')}원)` +
    ` | 60일 무판매 ${params.summary.warning60Count.toLocaleString('ko-KR')}종 (${params.summary.warning60ValueKrw.toLocaleString('ko-KR')}원)` +
    ` | 과잉저회전(180일+) ${params.summary.overstock180Count.toLocaleString('ko-KR')}종 (${params.summary.overstock180ValueKrw.toLocaleString('ko-KR')}원)` +
    (params.summary.costMissingSkuCount > 0
      ? ` | 원가 미등록 ${params.summary.costMissingSkuCount.toLocaleString('ko-KR')}종 별도`
      : '')
  summaryCell.font = { size: 10, color: { argb: 'FF475569' } }
  ws.getRow(2).height = 20

  const headers = [
    '등급',
    'SKU',
    '상품명',
    '옵션',
    '창고구분',
    '창고 로케이션',
    '현재고',
    '적용 단가원가(원)',
    '원가 출처',
    '묶인 재고금액(원)',
    '최근 30일 판매',
    '최근 90일 판매',
    '마지막 판매일',
    '마지막 판매채널',
    '예상 소진개월',
    '추천 소진 처방',
  ]

  const headerRow = ws.getRow(4)
  headerRow.values = headers
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 }
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1E293B' },
  }
  headerRow.alignment = { vertical: 'middle', horizontal: 'center' }
  headerRow.height = 22

  for (const row of params.rows) {
    const added = ws.addRow([
      row.gradeLabel,
      row.sku,
      row.productName,
      row.optionName ?? '',
      row.warehouseZones.join(', ') || '-',
      row.warehouseLocation,
      row.currentStockQty,
      row.unitCostKrw ?? 0,
      formatUnitCostSourceLabel(row.costSource),
      row.tiedUpCapitalKrw,
      row.sold30dQty,
      row.sold90dQty,
      row.lastSoldDate ?? '판매이력 없음',
      row.lastSoldChannel ?? '-',
      row.estimatedClearanceMonths !== null ? `${row.estimatedClearanceMonths}개월` : '무판매(무한)',
      row.prescriptionLabel,
    ])
    added.getCell(7).numFmt = '#,##0'
    added.getCell(8).numFmt = '#,##0'
    added.getCell(10).numFmt = '#,##0'
    added.getCell(11).numFmt = '#,##0'
    added.getCell(12).numFmt = '#,##0'
    if (row.grade === 'critical_90d') {
      added.getCell(1).font = { bold: true, color: { argb: 'FFDC2626' } }
      added.getCell(10).font = { bold: true, color: { argb: 'FFDC2626' } }
    } else if (row.grade === 'warning_60d') {
      added.getCell(1).font = { bold: true, color: { argb: 'FFD97706' } }
    }
  }

  const widths = [24, 15, 34, 20, 14, 18, 10, 14, 14, 16, 12, 12, 14, 16, 14, 38]
  widths.forEach((w, idx) => {
    ws.getColumn(idx + 1).width = w
  })

  const arrayBuffer = await wb.xlsx.writeBuffer()
  return Buffer.from(arrayBuffer)
}
