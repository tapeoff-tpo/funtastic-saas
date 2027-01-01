/**
 * Excel (.xlsx) workbook generator for Dead/Overstock Clearance Action List.
 * Strictly zero customer PII.
 */

import ExcelJS from 'exceljs'
import { formatUnitCostSourceLabel } from './product-intelligence-formulas'
import type { DeadStockRow, DeadStockSummary } from './product-intelligence-types'

const DEAD_STOCK_HEADERS = [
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

const DEAD_STOCK_COLUMN_WIDTHS = [24, 15, 34, 20, 14, 18, 10, 14, 14, 16, 12, 12, 14, 16, 14, 38]

function populateDeadStockSheet(params: {
  wb: ExcelJS.Workbook
  sheetName: string
  titleText: string
  summaryText: string
  rows: DeadStockRow[]
}) {
  const ws = params.wb.addWorksheet(params.sheetName, {
    views: [{ state: 'frozen', ySplit: 4 }],
  })

  ws.mergeCells('A1:P1')
  const titleCell = ws.getCell('A1')
  titleCell.value = params.titleText
  titleCell.font = { bold: true, size: 13 }
  titleCell.alignment = { vertical: 'middle' }
  ws.getRow(1).height = 24

  ws.mergeCells('A2:P2')
  const summaryCell = ws.getCell('A2')
  summaryCell.value = params.summaryText
  summaryCell.font = { size: 10, color: { argb: 'FF475569' } }
  ws.getRow(2).height = 20

  const headerRow = ws.getRow(4)
  headerRow.values = DEAD_STOCK_HEADERS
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

  DEAD_STOCK_COLUMN_WIDTHS.forEach((w, idx) => {
    ws.getColumn(idx + 1).width = w
  })
}

export async function buildDeadStockExcelBuffer(params: {
  rows: DeadStockRow[]
  summary: DeadStockSummary
  generatedDate: string
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Funtastic SaaS'
  wb.created = new Date()

  const summaryText =
    `전체 유재고 ${params.summary.inStockSkuCount.toLocaleString('ko-KR')}종 (${params.summary.totalInventoryValueKrw.toLocaleString('ko-KR')}원)` +
    ` | 90일+ 무판매 악성 ${params.summary.critical90Count.toLocaleString('ko-KR')}종 (${params.summary.critical90ValueKrw.toLocaleString('ko-KR')}원)` +
    ` | 60일 무판매 ${params.summary.warning60Count.toLocaleString('ko-KR')}종 (${params.summary.warning60ValueKrw.toLocaleString('ko-KR')}원)` +
    ` | 과잉저회전(180일+) ${params.summary.overstock180Count.toLocaleString('ko-KR')}종 (${params.summary.overstock180ValueKrw.toLocaleString('ko-KR')}원)` +
    (params.summary.costMissingSkuCount > 0
      ? ` | 원가 미등록 ${params.summary.costMissingSkuCount.toLocaleString('ko-KR')}종 별도`
      : '')

  populateDeadStockSheet({
    wb,
    sheetName: '악성·과잉재고 처방 리스트',
    titleText: `악성·과잉재고 소진 처방 리스트 (기준일: ${params.generatedDate})`,
    summaryText,
    rows: params.rows,
  })

  // Also add dedicated grade breakdown tabs when multiple grades exist in the export
  const distinctGrades = new Set(params.rows.map((r) => r.grade))
  if (distinctGrades.size > 1) {
    const gradeSheets: Array<{
      grade: DeadStockRow['grade']
      sheetName: string
      title: string
    }> = [
      {
        grade: 'critical_90d',
        sheetName: '3개월 무회전(90일+)',
        title: `3개월(90일+) 무회전 악성재고 (기준일: ${params.generatedDate})`,
      },
      {
        grade: 'warning_60d',
        sheetName: '2개월 무회전(60~89일)',
        title: `2개월(60~89일) 무회전 경고재고 (기준일: ${params.generatedDate})`,
      },
      {
        grade: 'overstock_180d',
        sheetName: '저회전 과잉(180일+)',
        title: `저회전 과잉재고(소진 180일+) (기준일: ${params.generatedDate})`,
      },
    ]

    for (const def of gradeSheets) {
      const gradeRows = params.rows.filter((r) => r.grade === def.grade)
      if (gradeRows.length === 0) continue
      const gradeQty = gradeRows.reduce((s, r) => s + r.currentStockQty, 0)
      const gradeVal = Math.round(gradeRows.reduce((s, r) => s + r.tiedUpCapitalKrw, 0))
      populateDeadStockSheet({
        wb,
        sheetName: def.sheetName,
        titleText: def.title,
        summaryText: `대상 ${gradeRows.length.toLocaleString('ko-KR')}종 · 총 재고 ${gradeQty.toLocaleString('ko-KR')}개 · 묶인 원가 총액 ${gradeVal.toLocaleString('ko-KR')}원`,
        rows: gradeRows,
      })
    }
  }

  const arrayBuffer = await wb.xlsx.writeBuffer()
  return Buffer.from(arrayBuffer)
}
