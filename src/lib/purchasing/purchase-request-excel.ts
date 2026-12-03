import { createHash } from 'node:crypto'
import ExcelJS from 'exceljs'
import { and, asc, desc, eq, getTableColumns, gt, ilike, inArray, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { db } from '@/lib/db'
import { products, purchaseRequestItems } from '@/lib/db/schema'
import { getLatestCnyKrwReferenceRate } from '@/lib/new-products/cny-cost'
import { calculatePurchaseCosts } from './purchase-costs'
import { getDomesticStockoutLabel, getRecommendationBasis } from './recommendation-basis'
import { purchaseRequestWriteLockKey } from './purchase-request-create'
import {
  getPurchaseReviewList,
  getPurchaseReviewOperationalMetricsBySku,
  purchaseTrackingSearchCondition,
  type PurchaseReviewListItem,
  type PurchaseReviewListStatus,
} from './purchase-requests'
import {
  PURCHASE_DELAY_REASON_LABELS,
  PURCHASE_DELAY_TRACKING_START_DATE,
  PURCHASING_ITEM_STATUS_LABELS,
} from './purchase-delay'
import {
  PURCHASE_REQUEST_STATUS_LABELS,
  PURCHASE_REQUEST_STATUSES,
  type PurchaseRequestStatus,
} from './purchase-request-status'
import { ensurePurchasePaymentTrackingSchema } from './purchase-payment-tracking'
import { createPurchaseInspection, splitTrackingNumbers } from './purchase-inspection'
import {
  getPurchaseStockCoverageMonths,
  getPurchaseUrgencyStatus,
  PURCHASE_URGENCY_STATUS_LABELS,
} from './purchase-urgency'

const PURCHASE_BUYERS: Record<string, string> = {
  '1': '한상철',
  '2': '김기환',
  '3': '최종석',
  '4': '오지은',
  '5': '김소희',
}

export const PURCHASE_REQUEST_EXCEL_HEADERS = [
  'ID',
  '상태',
  '구매 우선상태',
  '품목코드',
  '상품명',
  '옵션명',
  '발주수량',
  '최근 발주수량',
  '진행 구매수량',
  '중국출고 예정수량',
  '국내재고',
  '중국재고',
  '총 현재고',
  '당월 출고수량',
  '3개월 평균 출고수량',
  '목표수량',
  '재고 보유개월',
  '실제구매수량',
  '중국입고수량',
  '개당 원가(元)',
  '개당 원가(₩)',
  '총 원가(元)',
  '총 원가(₩)',
  '구입관리코드',
  '주문서번호',
  '송장번호',
  '발주요청 날짜',
  '구매날짜',
  '담당자코드',
  '담당자',
  '지연사유',
  '지연 상세',
  '품목 발주상태',
  '메모',
] as const

// Keep legacy columns readable for round-trip uploads without showing them in new downloads.
const PURCHASE_REQUEST_EXCEL_IMPORT_HEADERS = [
  ...PURCHASE_REQUEST_EXCEL_HEADERS,
  '추천근거',
  '국내 재고 소진 예상',
  '중국출고요청수량',
  '구매방법',
] as const

type PurchaseRequestExcelHeader = (typeof PURCHASE_REQUEST_EXCEL_IMPORT_HEADERS)[number]
type PurchaseRequestExcelRow = Record<PurchaseRequestExcelHeader, string>

const PURCHASE_REQUEST_EXCEL_HEADER_ALIASES: Partial<Record<PurchaseRequestExcelHeader, readonly string[]>> = {
  품목코드: ['상품코드', '제품코드', '품번코드', '품번', '단품코드', 'SKU'],
  상품명: ['품명', '품목명', '제품명'],
  옵션명: ['옵션', '옵션정보', '규격'],
  발주수량: ['요청수량', '수량', '구매수량', '발주요청수량', '주문수량'],
}

export async function exportPurchaseRequestsExcel(input: {
  userId: string
  status?: PurchaseRequestStatus
  overdueOnly?: boolean
  search?: string
  reviewStatuses?: readonly PurchaseReviewListStatus[]
  stockoutOnly?: boolean
  sort?: string
  order?: 'asc' | 'desc'
}) {
  await ensurePurchasePaymentTrackingSchema()
  const exchangeRateReference = await getLatestCnyKrwReferenceRate()
  const reviewList = input.status === 'requested' && !input.overdueOnly
    ? await getPurchaseReviewList({
      userId: input.userId,
      search: input.search,
      statuses: input.reviewStatuses,
      stockoutOnly: input.stockoutOnly,
      sort: input.sort,
      order: input.order,
      page: 1,
      pageSize: Number.MAX_SAFE_INTEGER,
    })
    : null
  const rows = reviewList?.items ?? await getPurchaseRequestRowsForExcel(input)
  const purchaseReviewMetricsBySku = reviewList
    ? new Map(reviewList.items.map((item) => [item.sku, item.purchaseReviewMetrics]))
    : await getPurchaseReviewOperationalMetricsBySku({
      userId: input.userId,
      skus: rows.map((row) => row.sku),
    })
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('발주')

  const exportHeaders = reviewList
    ? [PURCHASE_REQUEST_EXCEL_HEADERS[0], '추천근거', '국내 재고 소진 예상', '발주여부', ...PURCHASE_REQUEST_EXCEL_HEADERS.slice(1)]
    : [...PURCHASE_REQUEST_EXCEL_HEADERS]
  sheet.columns = exportHeaders.map((header) => ({
    header,
    key: header,
    width: header === 'ID' ? 38 : header === '추천근거' || header === '국내 재고 소진 예상' ? 72 : Math.max(14, Math.min(28, header.length + 8)),
  }))
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  sheet.autoFilter = { from: 'A1', to: { row: 1, column: exportHeaders.length } }

  const headerRow = sheet.getRow(1)
  headerRow.height = 24
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF334155' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center' }
  })

  for (const row of rows) {
    const reviewRow = reviewList ? row as PurchaseReviewListItem : null
    const reviewMetrics = purchaseReviewMetricsBySku.get(row.sku)
    const recordedTargetStockQuantity = recommendationBasisExcelValue(row.rawData, 'targetStockQuantity')
    const purchaseUrgencyStatus = reviewRow
      ? reviewRow.purchaseUrgencyStatus
      : isPurchaseUrgencyActionNeeded(row.status)
        ? getPurchaseUrgencyStatus(row.rawData)
        : null
    const stockCoverageMonths = getPurchaseStockCoverageMonths(row.rawData)
    const costs = calculatePurchaseCosts({
      requestedQuantity: row.actualPurchaseQuantity ?? row.requestedQuantity,
      specialPriceCny: row.specialPriceCny,
      newCostCny: row.newCostCny,
      exchangeRateKrw: row.costExchangeRateKrw ?? exchangeRateReference.rate,
    })
    const basis = reviewRow ? getRecommendationBasis(row.rawData, reviewMetrics) : null
    const stockout = reviewRow ? getDomesticStockoutLabel(row.rawData) : null
    const basisLines = basis?.notes
      .filter(({ label }) => !label.startsWith('진행 중 발주 '))
      .map(({ label }) => label) ?? []
    const excelRow = sheet.addRow({
      ID: row.id ?? '',
      '추천근거': basisLines.join('\n'),
      '국내 재고 소진 예상': stockout ?? '',
      ...(reviewRow ? { '발주여부': reviewRow.orderProgressLabel } : {}),
      상태: reviewRow
        ? reviewRow.reviewStatus === 'review' ? '발주검토' : '발주불필요'
        : PURCHASE_REQUEST_STATUS_LABELS[row.status],
      '구매 우선상태': purchaseUrgencyStatus
        ? PURCHASE_URGENCY_STATUS_LABELS[purchaseUrgencyStatus]
        : '',
      품목코드: row.sku,
      상품명: row.productName,
      옵션명: row.optionName ?? '',
      발주수량: row.requestedQuantity,
      '최근 발주수량': reviewMetrics?.lastPurchaseQuantity ?? '',
      '진행 구매수량': reviewMetrics?.purchaseInProgressQuantity ?? 0,
      '중국출고 예정수량': reviewMetrics?.chinaOutboundScheduledQuantity ?? 0,
      국내재고: reviewMetrics?.domesticCurrentStock ?? recommendationBasisExcelValue(row.rawData, 'domesticAvailableStock'),
      중국재고: reviewMetrics?.chinaCurrentStock ?? recommendationBasisExcelValue(row.rawData, 'chinaAvailableStock'),
      '총 현재고': reviewMetrics?.currentStock ?? recommendationBasisExcelValue(row.rawData, 'availableStock'),
      '당월 출고수량': reviewMetrics?.currentMonthOutgoing ?? 0,
      '3개월 평균 출고수량': reviewMetrics?.threeMonthAverageOutgoing ?? 0,
      목표수량: recordedTargetStockQuantity === ''
        ? reviewMetrics?.targetStockQuantity ?? ''
        : recordedTargetStockQuantity,
      '재고 보유개월': stockCoverageMonths ?? '',
      실제구매수량: row.actualPurchaseQuantity ?? '',
      중국입고수량: row.chinaReceivedQuantity ?? '',
      '개당 원가(元)': costs.unitCostYuan ?? '',
      '개당 원가(₩)': costs.unitCostKrw ?? '',
      '총 원가(元)': costs.totalCostYuan ?? '',
      '총 원가(₩)': costs.totalCostKrw ?? '',
      구입관리코드: row.purchaseManagementCode ?? '',
      주문서번호: row.supplierOrderNumber ?? '',
      송장번호: ('purchaseInspection' in row ? row.purchaseInspection?.parcels.map((parcel) => parcel.trackingNumber).join('\n') : null) ?? row.trackingNumber ?? '',
      '발주요청 날짜': dateText(row.requestDate),
      구매날짜: dateText(row.outboundExpectedDate),
      담당자코드: row.buyerCode ?? '',
      담당자: row.buyerName ?? '',
      지연사유: purchaseDelayReasonLabel(row.delayReason),
      '지연 상세': row.delayNote ?? '',
      '품목 발주상태': purchasingItemStatusLabel(row.purchasingStatus),
      메모: row.memo ?? '',
    })
    if (stockout) {
      excelRow.getCell('국내 재고 소진 예상').alignment = { vertical: 'middle', wrapText: true }
      excelRow.height = 32
    }
    if (reviewRow && basisLines.length > 0) {
      excelRow.getCell('추천근거').alignment = { vertical: 'middle', wrapText: true }
      const estimatedLines = basisLines.reduce((total, line) => {
        const width = Array.from(line).reduce((sum, char) => sum + (char.charCodeAt(0) > 255 ? 2 : 1), 0)
        return total + Math.max(1, Math.ceil(width / 70))
      }, 0)
      excelRow.height = Math.max(excelRow.height ?? 20, estimatedLines * 16)
    }
  }

  sheet.getColumn('발주수량').numFmt = '#,##0'
  sheet.getColumn('개당 원가(元)').numFmt = '#,##0.00'
  sheet.getColumn('최근 발주수량').numFmt = '#,##0'
  sheet.getColumn('진행 구매수량').numFmt = '#,##0'
  sheet.getColumn('중국출고 예정수량').numFmt = '#,##0'
  sheet.getColumn('국내재고').numFmt = '#,##0'
  sheet.getColumn('중국재고').numFmt = '#,##0'
  sheet.getColumn('총 현재고').numFmt = '#,##0'
  sheet.getColumn('당월 출고수량').numFmt = '#,##0.0'
  sheet.getColumn('3개월 평균 출고수량').numFmt = '#,##0.0'
  sheet.getColumn('목표수량').numFmt = '#,##0'
  sheet.getColumn('재고 보유개월').numFmt = '#,##0.0'
  sheet.getColumn('개당 원가(₩)').numFmt = '#,##0'
  sheet.getColumn('총 원가(元)').numFmt = '#,##0.00'
  sheet.getColumn('총 원가(₩)').numFmt = '#,##0'

  const buffer = await workbook.xlsx.writeBuffer()
  return new Uint8Array(buffer)
}

export async function importPurchaseRequestsExcel(input: {
  userId: string
  fileBuffer: ArrayBuffer
  defaultStatus?: PurchaseRequestStatus
  sourceFileName?: string
}) {
  await ensurePurchasePaymentTrackingSchema()
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(input.fileBuffer)
  const sheet = workbook.worksheets[0]
  if (!sheet) throw new Error('엑셀 시트를 찾을 수 없습니다.')

  const headerRow = findHeaderRow(sheet)
  if (!headerRow) throw new Error('발주 엑셀 헤더를 찾을 수 없습니다.')
  const columnByHeader = purchaseRequestColumnMap(sheet.getRow(headerRow))

  const missing = ['품목코드', '상품명', '발주수량'].filter((header) => !columnByHeader.has(header))
  if (missing.length > 0) throw new Error(`필수 열이 없습니다: ${missing.join(', ')}`)
  const fileFingerprint = createHash('sha256')
    .update(input.defaultStatus ?? 'requested')
    .update('\0')
    .update(Buffer.from(input.fileBuffer))
    .digest('hex')

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${purchaseRequestWriteLockKey(input.userId)})::bigint)`)

    const [duplicateImport] = await tx
      .select({ id: purchaseRequestItems.id })
      .from(purchaseRequestItems)
      .where(and(
        eq(purchaseRequestItems.userId, input.userId),
        sql`${purchaseRequestItems.rawData}->>'importFileFingerprint' = ${fileFingerprint}`,
      ))
      .limit(1)

    if (duplicateImport) {
      return { total: 0, created: 0, updated: 0, skipped: 0, errors: [], duplicate: true }
    }

    const [{ maxRowNumber }] = await tx.select({
      maxRowNumber: sql<number>`COALESCE(MAX(${purchaseRequestItems.rowNumber}), 0)::int`,
    }).from(purchaseRequestItems).where(eq(purchaseRequestItems.userId, input.userId))

    let nextRowNumber = maxRowNumber
    let total = 0
    let created = 0
    let updated = 0
    let skipped = 0
    const errors: Array<{ row: number; message: string }> = []
    const rowsToInsert: Array<typeof purchaseRequestItems.$inferInsert> = []

    for (let rowNumber = headerRow + 1; rowNumber <= sheet.rowCount; rowNumber += 1) {
      const row = sheet.getRow(rowNumber)
      const data = readExcelRow(row, columnByHeader)
      if (!Object.values(data).some(Boolean)) continue
      total += 1

      const id = data.ID.trim()
      const sku = data.품목코드.trim()
      const productName = data.상품명.trim()
      const requestedQuantity = optionalInteger(data.발주수량)
      if (!sku || !productName || requestedQuantity == null || requestedQuantity < 1) {
        skipped += 1
        // The full review export includes virtual "not required" rows at zero.
        // They are informational only and should not make a round-trip upload fail.
        if (sku && productName && requestedQuantity === 0 && !id) continue
        errors.push({ row: rowNumber, message: '품목코드, 상품명, 발주수량을 확인해주세요.' })
        continue
      }

      const status = parsePurchaseStatus(data.상태) ?? input.defaultStatus ?? 'requested'
      const outboundQuantity = optionalInteger(data.중국출고요청수량)
      const buyerCode = normalizeBuyerCode(data.담당자코드)
      const hasDelayReasonColumn = columnByHeader.has('지연사유')
      const hasDelayNoteColumn = columnByHeader.has('지연 상세')
      const hasTrackingNumberColumn = columnByHeader.has('송장번호')
      const values: Partial<typeof purchaseRequestItems.$inferInsert> = {
        status,
        sku,
        productName,
        optionName: emptyToNull(data.옵션명),
        requestedQuantity,
        actualPurchaseQuantity: optionalInteger(data.실제구매수량),
        chinaReceivedQuantity: optionalInteger(data.중국입고수량),
        purchaseManagementCode: emptyToNull(data.구입관리코드),
        supplierOrderNumber: emptyToNull(data.주문서번호),
        requestDate: optionalDate(data['발주요청 날짜']),
        outboundExpectedDate: optionalDate(data.구매날짜),
        buyerCode,
        buyerName: buyerCode ? PURCHASE_BUYERS[buyerCode] : emptyToNull(data.담당자),
        memo: emptyToNull(data.메모),
        updatedAt: new Date(),
      }
      if (hasTrackingNumberColumn) values.trackingNumber = splitTrackingNumbers(data.송장번호)[0] ?? null
      if (columnByHeader.has('구매방법')) values.purchaseMethod = emptyToNull(data.구매방법)
      if (status === 'purchase_completed' && data.송장번호?.trim()) {
        values.status = 'inspecting'
        values.purchaseInspection = createPurchaseInspection(values.actualPurchaseQuantity ?? requestedQuantity, data.송장번호)
        values.chinaReceivedQuantity = null
      }
      if (hasDelayReasonColumn) values.delayReason = parsePurchaseDelayReason(data.지연사유)
      if (hasDelayNoteColumn) values.delayNote = emptyToNull(data['지연 상세'])

      if (id) {
        const [current] = await tx.select({
          id: purchaseRequestItems.id,
          rawData: purchaseRequestItems.rawData,
          status: purchaseRequestItems.status,
          actualPurchaseQuantity: purchaseRequestItems.actualPurchaseQuantity,
          requestedQuantity: purchaseRequestItems.requestedQuantity,
          chinaReceivedQuantity: purchaseRequestItems.chinaReceivedQuantity,
          purchaseInspection: purchaseRequestItems.purchaseInspection,
        }).from(purchaseRequestItems).where(and(
          eq(purchaseRequestItems.userId, input.userId),
          eq(purchaseRequestItems.id, id),
        )).limit(1)

        if (!current) {
          skipped += 1
          errors.push({ row: rowNumber, message: 'ID에 해당하는 발주 항목을 찾을 수 없습니다.' })
          continue
        }

        if (current.purchaseInspection) {
          if (values.status !== current.status || values.requestedQuantity !== current.requestedQuantity || values.actualPurchaseQuantity !== current.actualPurchaseQuantity
            || values.chinaReceivedQuantity !== current.chinaReceivedQuantity) {
            skipped += 1; errors.push({ row: rowNumber, message: '검수 기록이 있는 항목의 상태·구매수량·입고수량은 검수 화면에서 관리해주세요.' }); continue
          }
          if (hasTrackingNumberColumn && splitTrackingNumbers(data.송장번호).join('\n') !== current.purchaseInspection.parcels.map((parcel) => parcel.trackingNumber).join('\n')) {
            skipped += 1; errors.push({ row: rowNumber, message: '송장번호는 송장·검수 화면에서 수정해주세요.' }); continue
          }
          delete values.purchaseInspection
          delete values.trackingNumber
        }

        values.rawData = mergeOutboundQuantity(current.rawData, outboundQuantity)
        await tx.update(purchaseRequestItems)
          .set(values)
          .where(and(eq(purchaseRequestItems.userId, input.userId), eq(purchaseRequestItems.id, id)))
        updated += 1
        continue
      }

      nextRowNumber += 1
      rowsToInsert.push({
        ...values,
        userId: input.userId,
        rowNumber: nextRowNumber,
        rawData: mergeOutboundQuantity({
          source: 'purchase_request_excel',
          sourceFileName: input.sourceFileName ?? null,
          importFileFingerprint: fileFingerprint,
        }, outboundQuantity),
      } as typeof purchaseRequestItems.$inferInsert)
    }

    for (let index = 0; index < rowsToInsert.length; index += 500) {
      const chunk = rowsToInsert.slice(index, index + 500)
      await tx.insert(purchaseRequestItems).values(chunk)
      created += chunk.length
    }

    return { total, created, updated, skipped, errors, duplicate: false }
  })
}

async function getPurchaseRequestRowsForExcel(input: {
  userId: string
  status?: PurchaseRequestStatus
  overdueOnly?: boolean
  search?: string
}) {
  const conditions: SQL[] = [eq(purchaseRequestItems.userId, input.userId)]
  if (input.overdueOnly) {
    const purchaseRequestOverdue = and(
      eq(purchaseRequestItems.status, 'purchased'),
      sql`${purchaseRequestItems.requestDate} IS NOT NULL`,
      sql`${purchaseRequestItems.requestDate} >= ${PURCHASE_DELAY_TRACKING_START_DATE}::date`,
      sql`${purchaseRequestItems.requestDate} <= CURRENT_DATE - INTERVAL '7 days'`,
    )!
    const purchaseCompletedOverdue = and(
      inArray(purchaseRequestItems.status, ['purchase_completed', 'inspecting']),
      sql`${purchaseRequestItems.outboundExpectedDate} IS NOT NULL`,
      sql`${purchaseRequestItems.outboundExpectedDate} <= CURRENT_DATE - INTERVAL '7 days'`,
    )!
    if (input.status === 'purchased') {
      conditions.push(purchaseRequestOverdue)
    } else if (input.status === 'purchase_completed') {
      conditions.push(purchaseCompletedOverdue)
    } else {
      conditions.push(or(
        purchaseRequestOverdue,
        purchaseCompletedOverdue,
      )!)
    }
  } else if (input.status) {
    conditions.push(eq(purchaseRequestItems.status, input.status))
    if (input.status === 'requested') {
      conditions.push(gt(purchaseRequestItems.requestedQuantity, 0))
    }
  }
  if (input.search) {
    const pattern = `%${input.search}%`
    conditions.push(or(
      ilike(purchaseRequestItems.sku, pattern),
      ilike(purchaseRequestItems.productName, pattern),
      ilike(purchaseRequestItems.optionName, pattern),
      ilike(purchaseRequestItems.purchaseManagementCode, pattern),
      ilike(purchaseRequestItems.supplierOrderNumber, pattern),
      ilike(purchaseRequestItems.trackingNumber, pattern),
      purchaseTrackingSearchCondition(pattern),
    )!)
  }

  return db.select({
    ...getTableColumns(purchaseRequestItems),
    specialPriceCny: sql<string | null>`NULLIF(${products.metadata}->'esa009m'->>'특가(元)', '')`,
    newCostCny: sql<string | null>`NULLIF(${products.metadata}->'esa009m'->>'신규원가(元)', '')`,
    purchasingStatus: products.purchasingStatus,
  }).from(purchaseRequestItems)
    .leftJoin(products, and(
      eq(products.userId, purchaseRequestItems.userId),
      eq(products.internalSku, purchaseRequestItems.sku),
    ))
    .where(and(...conditions))
    .orderBy(desc(purchaseRequestItems.requestDate), asc(purchaseRequestItems.productName), asc(purchaseRequestItems.sku))
}

function findHeaderRow(sheet: ExcelJS.Worksheet) {
  for (let rowNumber = 1; rowNumber <= Math.min(sheet.rowCount, 20); rowNumber += 1) {
    const columns = purchaseRequestColumnMap(sheet.getRow(rowNumber))
    if (columns.has('품목코드') && columns.has('상품명') && columns.has('발주수량')) return rowNumber
  }
  return null
}

function purchaseRequestColumnMap(row: ExcelJS.Row) {
  const columns = new Map<string, number>()
  row.eachCell((cell, column) => {
    const header = canonicalPurchaseRequestExcelHeader(cellText(cell.value))
    if (header && !columns.has(header)) columns.set(header, column)
  })
  return columns
}

export function canonicalPurchaseRequestExcelHeader(value: string): PurchaseRequestExcelHeader | null {
  const normalizedValue = normalizeExcelHeader(value)
  if (!normalizedValue) return null

  for (const header of PURCHASE_REQUEST_EXCEL_IMPORT_HEADERS) {
    const candidates = [header, ...(PURCHASE_REQUEST_EXCEL_HEADER_ALIASES[header] ?? [])]
    if (candidates.some((candidate) => normalizeExcelHeader(candidate) === normalizedValue)) return header
  }

  return null
}

function normalizeExcelHeader(value: string) {
  return value.trim().replace(/[\s_-]+/g, '').toLocaleLowerCase('ko-KR')
}

function purchaseDelayReasonLabel(value: string | null) {
  if (!value || !(value in PURCHASE_DELAY_REASON_LABELS)) return value ?? ''
  return PURCHASE_DELAY_REASON_LABELS[value as keyof typeof PURCHASE_DELAY_REASON_LABELS]
}

function purchasingItemStatusLabel(value: string | null) {
  if (!value || !(value in PURCHASING_ITEM_STATUS_LABELS)) return value ?? ''
  return PURCHASING_ITEM_STATUS_LABELS[value as keyof typeof PURCHASING_ITEM_STATUS_LABELS]
}

function parsePurchaseDelayReason(value: string) {
  const normalized = value.trim()
  if (!normalized) return null
  const match = Object.entries(PURCHASE_DELAY_REASON_LABELS).find(([, label]) => label === normalized)
  return match?.[0] ?? null
}

function readExcelRow(row: ExcelJS.Row, columnByHeader: Map<string, number>) {
  return Object.fromEntries(PURCHASE_REQUEST_EXCEL_IMPORT_HEADERS.map((header) => {
    const column = columnByHeader.get(header)
    return [header, column ? cellText(row.getCell(column).value) : '']
  })) as PurchaseRequestExcelRow
}

function cellText(value: ExcelJS.CellValue) {
  if (value == null) return ''
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') return value.text.trim()
    if ('result' in value) return cellText(value.result as ExcelJS.CellValue)
    if ('richText' in value && Array.isArray(value.richText)) return value.richText.map((part) => part.text).join('').trim()
  }
  return String(value).trim()
}

function parsePurchaseStatus(value: string): PurchaseRequestStatus | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  if ((PURCHASE_REQUEST_STATUSES as readonly string[]).includes(trimmed)) return trimmed as PurchaseRequestStatus
  if (trimmed === '구매중') return 'purchase_completed'
  const found = PURCHASE_REQUEST_STATUSES.find((status) => PURCHASE_REQUEST_STATUS_LABELS[status] === trimmed)
  return found ?? null
}

function optionalInteger(value: string) {
  if (!value.trim()) return undefined
  const number = Number(value.replace(/,/g, ''))
  return Number.isInteger(number) && number >= 0 ? number : null
}

function optionalDate(value: string) {
  const trimmed = value.trim()
  if (!trimmed) return null
  const match = trimmed.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/)
  if (!match) return null
  const [, year, month, day] = match
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
}

function emptyToNull(value: string) {
  return value.trim() || null
}

function normalizeBuyerCode(value: string) {
  const trimmed = value.trim()
  return trimmed && PURCHASE_BUYERS[trimmed] ? trimmed : null
}

function recommendationBasisExcelValue(rawData: Record<string, unknown>, key: string) {
  if (rawData.source !== 'auto_purchase_recommendation') return ''
  const value = rawData[key]
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return ''
  const number = Number(value)
  return Number.isFinite(number) ? number : ''
}

function isPurchaseUrgencyActionNeeded(status: PurchaseRequestStatus) {
  return status === 'requested' || status === 'purchased'
}

function mergeOutboundQuantity(rawData: Record<string, unknown>, quantity: number | null | undefined) {
  if (quantity === undefined) return rawData
  return { ...rawData, outboundRequestedQuantity: quantity }
}

function dateText(value: string | Date | null) {
  if (!value) return ''
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}
