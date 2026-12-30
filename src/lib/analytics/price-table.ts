import { CONSOLIDATED_PRICE_SHEET, PRICE_ARCHIVE_KEY } from './price-table-consolidation'
import { commonPriceSql, numericPriceField } from './price-registration-values-sql'
import { COMMON_PRICE_KEY, REGISTRATION_EDIT_PREFIX, registrationPriceKey } from './price-registration-values'
import * as XLSX from 'xlsx'
import { and, asc, count, desc, eq, ilike, or, sql, ne, getTableColumns, type SQLWrapper } from 'drizzle-orm'
import { db } from '@/lib/db'
import { analyticsPriceTableRows, products } from '@/lib/db/schema'
import { CORE_PRODUCT_ID_KEYS, findMarketplaceProductIds, getPriceTableDisplayColumns, getRegistrationTargets, PRICE_TABLE_SOURCE_NUMBER_KEYS, PRODUCT_ID_FIELD_PATTERN } from '@/app/(auth)/analytics/price-table/price-table-columns'
import { formatPriceNumberDate, getPriceNumberDate, isPriceNumberDateKey, PRICE_NUMBER_DATE_PREFIX, priceNumberDateKey } from './price-number-date'

import { listPriceRegistrationExclusions, priceRegistrationProductKey } from './price-registration-exclusions'

const TARGET_SHEETS = ['상품등록']
const PAGE_SIZE = 100

export type PriceTableRow = typeof analyticsPriceTableRows.$inferSelect

export interface PriceTableImportResult {
  imported: number
  sheets: Array<{ name: string; rows: number }>
  sourceFileName: string
}

export interface PriceTableListResult {
  rows: Array<PriceTableRow & { missingMalls?: Array<{ id: string; label: string }> }>
  total: number
  overallTotal: number
  page: number
  pageSize: number
  sheets: string[]
  sheetCounts: Array<{ name: string; count: number }>
  archivedRows?: number
  unmatchedRows?: number
  latestImport: Date | null
  sourceFileName: string | null
}

type ParsedPriceTableRow = {
  sourceSheetName: string
  rowNumber: number
  productCode: string | null
  productName: string | null
  optionName: string | null
  registeredProductName: string | null
  rawData: Record<string, string>
}

let ensurePriceTableSchemaPromise: Promise<void> | null = null

export async function importPriceTableRows(data: {
  userId: string
  fileBuffer: ArrayBuffer
  sourceFileName: string
}): Promise<PriceTableImportResult> {
  await ensurePriceTableSchema()
  const parsed = parsePriceTableWorkbook(data.fileBuffer)
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`product-link:${data.userId}`}))`)
    const importedAt = new Date()
    const enteredDate = formatPriceNumberDate(importedAt)
    const replacedRows = and(
      eq(analyticsPriceTableRows.userId, data.userId),
      eq(analyticsPriceTableRows.sourceSheetName, '상품등록'),
      or(
        sql`${analyticsPriceTableRows.sourceFileName} IS NULL`,
        and(ne(analyticsPriceTableRows.sourceFileName, '직접 등록'), ne(analyticsPriceTableRows.sourceFileName, '상품업무 연계')),
      ),
    )
    const previousRows = await tx.delete(analyticsPriceTableRows).where(replacedRows).returning({
      sourceSheetName: analyticsPriceTableRows.sourceSheetName,
      productCode: analyticsPriceTableRows.productCode,
      productName: analyticsPriceTableRows.productName,
      optionName: analyticsPriceTableRows.optionName,
      rawData: analyticsPriceTableRows.rawData,
    })
    const savedEdits = new Map<string, Record<string, string>>()
    const previousDates = new Map<string, string | null>()
    for (const row of previousRows) {
      const rawData = row.rawData as Record<string, string>
      if (rawData[PRICE_ARCHIVE_KEY]) continue
      const identity = priceRowIdentity(row)
      if (identity) {
        const edits = Object.fromEntries(Object.entries(rawData).filter(([key]) =>
          key === COMMON_PRICE_KEY || key.startsWith(REGISTRATION_EDIT_PREFIX)
            || (isPriceNumberDateKey(key) && key.includes(REGISTRATION_EDIT_PREFIX)),
        ))
        savedEdits.set(identity, { ...savedEdits.get(identity), ...edits })
      }
      for (const identifier of priceNumberEntries({ ...row, rawData })) {
        const date = getPriceNumberDate(rawData, identifier.key)
        const previous = previousDates.get(identifier.identity)
        previousDates.set(identifier.identity, previous && (!date || previous < date) ? previous : date)
      }
    }

    for (const chunk of chunks(parsed.rows, 500)) {
      await tx.insert(analyticsPriceTableRows).values(chunk.map((row) => {
        const rawData = { ...row.rawData }
        for (const identifier of priceNumberEntries(row)) {
          const date = previousDates.get(identifier.identity)
          if (date !== null) rawData[priceNumberDateKey(identifier.key)] = date ?? enteredDate
        }
        return {
          ...row, rawData: { ...rawData, ...savedEdits.get(priceRowIdentity(row) ?? '') }, userId: data.userId, sourceFileName: data.sourceFileName,
          importedAt, updatedAt: importedAt,
        }
      }))
    }
  })

  return {
    imported: parsed.rows.filter((row) => !row.rawData[PRICE_ARCHIVE_KEY]).length,
    sheets: parsed.sheets,
    sourceFileName: data.sourceFileName,
  }
}

export async function listPriceTableRows(data: {
  userId: string
  page?: number
  search?: string
  exactProductCode?: string
  sheetName?: string
  sortKey?: string
  sortOrder?: 'asc' | 'desc'
  registrationReview?: { mallIds: string[]; showExcluded: boolean }
}): Promise<PriceTableListResult> {
  const page = Math.max(1, data.page ?? 1)
  const cleanSheet = data.sheetName?.trim() || undefined
  const cleanSearch = data.search?.trim() || undefined
  const whereClause = buildWhereClause(data.userId, cleanSearch, cleanSheet, data.exactProductCode)
  const needsItemRegistrationDates = data.sortKey === 'createdAt'
  const offset = (page - 1) * PAGE_SIZE

  const rowQuery = (() => {
    if (!needsItemRegistrationDates) {
      const orderBy = buildOrderBy(data.sortKey, data.sortOrder, analyticsPriceTableRows.importedAt)
      return db
        .select(getTableColumns(analyticsPriceTableRows))
        .from(analyticsPriceTableRows)
        .where(whereClause)
        .orderBy(...orderBy, asc(analyticsPriceTableRows.id))
    }

    const itemDates = db
      .select({
        code: sql<string>`regexp_replace(${products.internalSku}, '-[0-9]{4}$', '')`.as('group_code'),
        latest: sql<Date>`max(${products.createdAt})`.as('latest'),
      })
      .from(products)
      .where(eq(products.userId, data.userId))
      .groupBy(sql`regexp_replace(${products.internalSku}, '-[0-9]{4}$', '')`)
      .as('item_registration_dates')
    const orderBy = buildOrderBy(data.sortKey, data.sortOrder, itemDates.latest)
    return db
      .select(getTableColumns(analyticsPriceTableRows))
      .from(analyticsPriceTableRows)
      .leftJoin(itemDates, sql`${itemDates.code} = regexp_replace(btrim(${analyticsPriceTableRows.productCode}), '-[0-9]{4}$', '')`)
      .where(whereClause)
      .orderBy(...orderBy, asc(analyticsPriceTableRows.id))
  })()

  const review = data.registrationReview
  const needsFilteredCount = !review && Boolean(cleanSearch || data.exactProductCode)

  const sheetSummaryQuery = db.execute<{
    name: string
    value: number
    archived: number
    unmatched: number
    latest_import: Date | string | null
  }>(sql`
    WITH stocked_skus AS (
      SELECT stock.sku
      FROM inventory stock
      WHERE stock.user_id = ${data.userId}::uuid
        AND stock.warehouse_zone IN ('1창고', '2창고', '쿠팡', '쿠팡창고')
      GROUP BY stock.sku
      HAVING SUM(stock.available_stock) > 0
    )
    SELECT
      r.source_sheet_name AS name,
      COUNT(*) FILTER (
        WHERE NOT (r.raw_data ? ${PRICE_ARCHIVE_KEY})
          AND (r.source_sheet_name <> ${CONSOLIDATED_PRICE_SHEET} OR s.sku IS NOT NULL)
      )::int AS value,
      COUNT(*) FILTER (WHERE r.raw_data ? ${PRICE_ARCHIVE_KEY})::int AS archived,
      COUNT(*) FILTER (
        WHERE r.raw_data ? ${PRICE_ARCHIVE_KEY}
          AND r.raw_data->>'__priceArchiveReason' LIKE '%미확인%'
      )::int AS unmatched,
      MAX(r.imported_at) FILTER (
        WHERE NOT (r.raw_data ? ${PRICE_ARCHIVE_KEY})
          AND (r.source_sheet_name <> ${CONSOLIDATED_PRICE_SHEET} OR s.sku IS NOT NULL)
      ) AS latest_import
    FROM analytics_price_table_rows r
    LEFT JOIN stocked_skus s
      ON r.source_sheet_name = ${CONSOLIDATED_PRICE_SHEET}
      AND s.sku = r.product_code
    WHERE r.user_id = ${data.userId}::uuid
    GROUP BY r.source_sheet_name
    ORDER BY r.source_sheet_name
  `)

  const [result, rawSheetRows] = await Promise.all([
    review
      ? listRegistrationReviewRows(rowQuery, data.userId, cleanSheet ?? '', review, offset)
      : needsFilteredCount
        ? Promise.all([
            db.select({ value: count() }).from(analyticsPriceTableRows).where(whereClause),
            rowQuery.limit(PAGE_SIZE).offset(offset),
          ]).then(([totalRows, rows]) => ({ total: totalRows[0]?.value ?? 0, rows }))
        : rowQuery.limit(PAGE_SIZE).offset(offset).then((rows) => ({ total: null as number | null, rows })),
    sheetSummaryQuery,
  ])

  const sheetRows = Array.isArray(rawSheetRows)
    ? rawSheetRows
    : (rawSheetRows && typeof rawSheetRows === 'object' && 'rows' in rawSheetRows && Array.isArray((rawSheetRows as { rows: unknown }).rows))
      ? (rawSheetRows as { rows: Array<{ name: string; value: number; archived: number; unmatched: number; latest_import: Date | string | null }> }).rows
      : []

  const sheetCounts = sheetRows
    .map((row) => ({ name: row.name, count: Number(row.value ?? 0) }))
    .filter((row) => row.count > 0)
  const overallTotal = sheetCounts.reduce((sum, sheet) => sum + sheet.count, 0)

  let latestImport: Date | null = null
  for (const row of sheetRows) {
    if (!row.latest_import) continue
    const d = row.latest_import instanceof Date ? row.latest_import : new Date(row.latest_import)
    if (!Number.isNaN(d.getTime()) && (!latestImport || d > latestImport)) {
      latestImport = d
    }
  }

  const resolvedTotal =
    result.total !== null
      ? result.total
      : cleanSheet
        ? (sheetCounts.find((sheet) => sheet.name === cleanSheet)?.count ?? 0)
        : overallTotal

  return {
    rows: result.rows,
    total: resolvedTotal,
    archivedRows: sheetRows.reduce((sum, row) => sum + Number(row.archived ?? 0), 0),
    unmatchedRows: sheetRows.reduce((sum, row) => sum + Number(row.unmatched ?? 0), 0),
    overallTotal,
    page,
    pageSize: PAGE_SIZE,
    sheets: sheetCounts.map((row) => row.name),
    sheetCounts,
    latestImport,
    sourceFileName: null,
  }
}

async function listRegistrationReviewRows(
  query: PromiseLike<PriceTableRow[]>,
  userId: string,
  sheetName: string,
  review: { mallIds: string[]; showExcluded: boolean },
  offset: number,
) {
  const columns = review.mallIds.length ? getRegistrationTargets(sheetName, review.mallIds) : []
  if (!review.showExcluded && !columns.length) return { rows: [], total: 0 }
  const [rows, exclusions] = await Promise.all([query, listPriceRegistrationExclusions(userId)])
  const matching = rows.flatMap((row) => {
    const productKey = priceRegistrationProductKey(row)
    if (!productKey || exclusions.has(productKey) !== review.showExcluded) return []
    const missingMalls = columns.filter((column) =>
      findMarketplaceProductIds(row.rawData as Record<string, string>, column).length === 0,
    ).map(({ id, label }) => ({ id, label }))
    return review.showExcluded || missingMalls.length ? [{ ...row, missingMalls }] : []
  })
  return { rows: matching.slice(offset, offset + PAGE_SIZE), total: matching.length }
}

function priceRowIdentity(row: Pick<ParsedPriceTableRow, 'sourceSheetName' | 'productCode' | 'productName' | 'optionName'>) {
  const code = row.productCode?.trim()
  const name = row.productName?.trim()
  return code || name ? JSON.stringify([row.sourceSheetName, code || name, row.optionName?.trim() ?? '']) : null
}

function priceNumberEntries(row: Pick<ParsedPriceTableRow, 'sourceSheetName' | 'productCode' | 'productName' | 'optionName' | 'rawData'>) {
  const columns = getPriceTableDisplayColumns(row.sourceSheetName)
  const registrationColumns = row.sourceSheetName === '상품등록' ? [] : getPriceTableDisplayColumns('상품등록')
  return [...columns, ...registrationColumns]
    .filter((column) => column.showProductId)
    .flatMap((column) => findMarketplaceProductIds(row.rawData, column))
    .map(({ key, value }) => ({
      key,
      identity: JSON.stringify([row.sourceSheetName, row.productCode ?? row.productName, row.optionName, key, value]),
    }))
}

function parsePriceTableWorkbook(fileBuffer: ArrayBuffer): {
  rows: ParsedPriceTableRow[]
  sheets: Array<{ name: string; rows: number }>
} {
  const workbook = XLSX.read(fileBuffer, { type: 'array', cellDates: false })
  if (!workbook.Sheets['상품등록']) throw new Error('엑셀에 상품등록 시트가 없습니다. 상품등록 시트만 업로드에 반영됩니다.')
  const rows: ParsedPriceTableRow[] = []
  const sheets: Array<{ name: string; rows: number }> = []

  for (const sheetName of TARGET_SHEETS) {
    const sheet = workbook.Sheets[sheetName]
    if (!sheet) continue

    const matrix = XLSX.utils.sheet_to_json<Array<string | number | boolean | null>>(sheet, {
      header: 1,
      defval: '',
      blankrows: false,
    })
    const { headers, dataStartIndex } = sheetLayout(sheetName, matrix)
    let sheetRows = 0

    for (let index = dataStartIndex; index < matrix.length; index += 1) {
      const values = matrix[index] ?? []
      const rawData = rowToObject(headers, values)
      const nonEmptyCount = Object.values(rawData).filter(Boolean).length
      if (nonEmptyCount < 2) continue

      const row = {
        sourceSheetName: sheetName,
        rowNumber: index + 1,
        productCode: pickValue(rawData, ['상품코드', '사방넷상품코드', '제품코드']),
        productName: getPriceTableModelName(rawData) ?? pickValue(rawData, ['상품약어', '상품명']),
        optionName: pickValue(rawData, ['옵션상세명칭', '옵션']),
        registeredProductName: pickValue(rawData, ['등록해야 할 상품명', '등록상품명']),
        rawData,
      }
      const name = row.productName?.trim()
      const registeredName = row.registeredProductName?.trim()
      if ((!name && !registeredName && (!row.productCode || ['확인필요', '0'].includes(row.productCode)))
        || /^(샘플데이터|테스트데이터|예시데이터)$/.test(name ?? '')
        || ((row.productCode === '확인필요' || !row.productCode) && /^■.*\/.*■/.test(name ?? ''))) continue
      rows.push(row)
      sheetRows += 1
    }

    sheets.push({ name: sheetName, rows: sheetRows })
  }

  if (rows.length === 0) {
    throw new Error('상품등록 시트에서 가져올 수 있는 상품 행을 찾지 못했습니다.')
  }

  return { rows, sheets }
}

function sheetLayout(sheetName: string, rows: Array<Array<string | number | boolean | null>>) {
  if (sheetName === '상품등록') {
    return { headers: buildMergedHeaders(rows, 1, 2), dataStartIndex: 3 }
  }
  if (sheetName === '메인' || sheetName === '뉴도매') {
    return { headers: buildMergedHeaders(rows, 0, 1), dataStartIndex: 2 }
  }
  return { headers: buildSingleHeaders(rows[0] ?? []), dataStartIndex: 1 }
}

function buildMergedHeaders(rows: Array<Array<string | number | boolean | null>>, groupIndex: number, fieldIndex: number) {
  const groupRow = rows[groupIndex] ?? []
  const fieldRow = rows[fieldIndex] ?? []
  const length = Math.max(groupRow.length, fieldRow.length)
  const headers: string[] = []
  let currentGroup = ''

  for (let index = 0; index < length; index += 1) {
    const group = cellText(groupRow[index])
    if (group) currentGroup = group
    const field = cellText(fieldRow[index])
    const header = field ? compactLabel(currentGroup, field) : currentGroup
    headers.push(header || `컬럼${index + 1}`)
  }

  return dedupeHeaders(headers)
}

function buildSingleHeaders(row: Array<string | number | boolean | null>) {
  return dedupeHeaders(row.map((cell, index) => cellText(cell) || `컬럼${index + 1}`))
}

function rowToObject(headers: string[], values: Array<string | number | boolean | null>) {
  const rawData: Record<string, string> = {}
  for (let index = 0; index < headers.length; index += 1) {
    const value = cellText(values[index])
    if (value && !isPriceNumberDateKey(headers[index]) && !headers[index].startsWith(REGISTRATION_EDIT_PREFIX)) rawData[headers[index]] = value
  }
  return rawData
}

export function getPriceTableModelName(rawData: Record<string, unknown>): string | null {
  const entry = Object.entries(rawData).find(([key, value]) =>
    /^(?:상품약어(?:\s*\[수정불가\])?\s+)?모델명$/.test(key.trim())
      && typeof value === 'string' && value.trim(),
  )
  return entry ? String(entry[1]).trim() : null
}

function pickValue(rawData: Record<string, string>, candidates: string[]) {
  for (const candidate of candidates) {
    const direct = rawData[candidate]
    if (direct) return direct
    const partial = Object.entries(rawData).find(([key, value]) => value && key.includes(candidate))?.[1]
    if (partial) return partial
  }
  return null
}

function compactLabel(group: string, field: string) {
  const cleanGroup = normalizeHeader(group)
  const cleanField = normalizeHeader(field)
  if (!cleanGroup || cleanGroup === cleanField || cleanField.includes(cleanGroup)) return cleanField
  return `${cleanGroup} ${cleanField}`
}

function normalizeHeader(value: string) {
  return value.replace(/\s+/g, ' ').trim()
}

function dedupeHeaders(headers: string[]) {
  const counts = new Map<string, number>()
  return headers.map((header) => {
    const count = counts.get(header) ?? 0
    counts.set(header, count + 1)
    return count === 0 ? header : `${header} ${count + 1}`
  })
}

function cellText(value: unknown) {
  if (value == null) return ''
  return String(value).replace(/\s+/g, ' ').trim()
}

function notArchivedPriceRowSql() {
  // Literal key matches analytics_price_table_rows_user_sheet_active_idx partial index predicate.
  return sql`NOT (${analyticsPriceTableRows.rawData} ? '__priceTableArchive')`
}

function activePriceRows() {
  return sql`${notArchivedPriceRowSql()}
    AND (${analyticsPriceTableRows.sourceSheetName} <> ${CONSOLIDATED_PRICE_SHEET} OR EXISTS (
      SELECT 1 FROM inventory stock WHERE stock.user_id = ${analyticsPriceTableRows.userId}
        AND stock.sku = ${analyticsPriceTableRows.productCode}
        AND stock.warehouse_zone IN ('1창고', '2창고', '쿠팡', '쿠팡창고')
      GROUP BY stock.sku HAVING SUM(stock.available_stock) > 0
    ))`
}

function buildWhereClause(userId: string, search?: string, sheetName?: string, exactProductCode?: string) {
  const cleanSheet = sheetName?.trim()
  const activeCondition =
    cleanSheet && cleanSheet !== CONSOLIDATED_PRICE_SHEET
      ? notArchivedPriceRowSql()
      : activePriceRows()
  const conditions = [eq(analyticsPriceTableRows.userId, userId), activeCondition]
  if (exactProductCode) conditions.push(eq(analyticsPriceTableRows.productCode, exactProductCode))
  if (cleanSheet) conditions.push(eq(analyticsPriceTableRows.sourceSheetName, cleanSheet))

  const cleanSearch = search?.trim()
  if (cleanSearch) {
    const term = `%${cleanSearch}%`
    conditions.push(or(
      ilike(analyticsPriceTableRows.productCode, term),
      ilike(analyticsPriceTableRows.productName, term),
      ilike(analyticsPriceTableRows.optionName, term),
      ilike(analyticsPriceTableRows.registeredProductName, term),
      sql`${analyticsPriceTableRows.rawData}::text ILIKE ${term}`,
    )!)
  }

  return and(...conditions)!
}

function buildOrderBy(sortKey: string | undefined, sortOrder: 'asc' | 'desc' | undefined, registeredAt: SQLWrapper) {
  const direction = sortOrder === 'desc' ? desc : asc
  if (sortKey === 'createdAt') {
    return [sql`${direction(registeredAt)} NULLS LAST`,
      asc(sql`regexp_replace(btrim(${analyticsPriceTableRows.productCode}), '-[0-9]{4}$', '')`),
      asc(analyticsPriceTableRows.productCode), asc(analyticsPriceTableRows.rowNumber)]
  }
  if (sortKey === 'registrationCount') {
    const registered = sql`(SELECT count(*) FROM jsonb_each_text(${analyticsPriceTableRows.rawData}) AS item(key, value)
      WHERE key ~* ${PRODUCT_ID_FIELD_PATTERN.source}
        AND NOT starts_with(key, ${PRICE_NUMBER_DATE_PREFIX})
        AND regexp_replace(key, '[[:space:]]', '', 'g') NOT IN (${sql.join([...CORE_PRODUCT_ID_KEYS].map((key) => sql`${key}`), sql`, `)})
        AND lower(regexp_replace(value, '[[:space:]]', '', 'g')) NOT IN ('', '0', '-', '미등록', '없음', 'null', 'undefined'))`
    return [direction(registered), asc(analyticsPriceTableRows.rowNumber)]
  }
  const coreColumn = (() => {
    switch (sortKey) {
      case 'importedAt': return analyticsPriceTableRows.importedAt
      case 'productCode': return analyticsPriceTableRows.productCode
      case 'productName': return analyticsPriceTableRows.productName
      case 'optionName': return analyticsPriceTableRows.optionName
      case 'registeredProductName': return analyticsPriceTableRows.registeredProductName
      case 'rowNumber': return analyticsPriceTableRows.rowNumber
      default: return null
    }
  })()

  if (coreColumn) {
    return [
      asc(sql`${coreColumn} IS NULL`),
      direction(coreColumn),
      ...(sortKey === 'productName' ? [sql`${direction(analyticsPriceTableRows.optionName)} NULLS LAST`] : []),
      asc(analyticsPriceTableRows.rowNumber),
    ]
  }

  const rawKey = sortKey?.startsWith('raw:') ? sortKey.slice(4).trim() : ''
  if (sortKey === 'commonPrice' || sortKey?.startsWith('mallPrice:')) {
    const raw = analyticsPriceTableRows.rawData
    const common = commonPriceSql(raw)
    const effective = sortKey.startsWith('mallPrice:')
      ? sql`COALESCE(${numericPriceField(raw, registrationPriceKey(sortKey.slice(10, 90)))}, ${common})`
      : common
    return [sql`${direction(effective)} NULLS LAST`, asc(analyticsPriceTableRows.rowNumber)]
  }

  const rawValue = sortKey === 'sourceNumber'
    ? sql<string>`CASE WHEN ${analyticsPriceTableRows.sourceSheetName} IN ('상품등록', '뉴도매', '재고통합')
        THEN COALESCE(${sql.join(PRICE_TABLE_SOURCE_NUMBER_KEYS.map((key) => sql`NULLIF(btrim(${analyticsPriceTableRows.rawData} ->> ${key}), '')`), sql`, `)})
      END`
    : rawKey && rawKey.length <= 180
      ? sql<string>`NULLIF(btrim(${analyticsPriceTableRows.rawData} ->> ${rawKey}), '')`
      : null
  if (rawValue) {
    const cleaned = sql<string>`replace(${rawValue}, ',', '')`
    const numericValue = sql<number>`CASE
      WHEN ${cleaned} ~ '^-?[0-9]+([.][0-9]+)?$' THEN (${cleaned})::numeric
      ELSE NULL
    END`
    return [
      sql`${direction(numericValue)} NULLS LAST`,
      sql`${direction(sql`lower(${rawValue})`)} NULLS LAST`,
      asc(analyticsPriceTableRows.rowNumber),
    ]
  }

  return [
    asc(analyticsPriceTableRows.sourceSheetName),
    asc(analyticsPriceTableRows.rowNumber),
  ]
}

async function ensurePriceTableSchema() {
  ensurePriceTableSchemaPromise ??= (async () => {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS analytics_price_table_rows (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        source_file_name varchar(255),
        source_sheet_name varchar(100) NOT NULL,
        row_number integer NOT NULL,
        product_code varchar(100),
        product_name text,
        option_name text,
        registered_product_name text,
        raw_data jsonb NOT NULL DEFAULT '{}'::jsonb,
        imported_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `)
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS analytics_price_table_rows_user_imported_idx
      ON analytics_price_table_rows (user_id, imported_at)
    `)
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS analytics_price_table_rows_user_sheet_idx
      ON analytics_price_table_rows (user_id, source_sheet_name)
    `)
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS analytics_price_table_rows_user_product_code_idx
      ON analytics_price_table_rows (user_id, product_code)
    `)
  })()
  return ensurePriceTableSchemaPromise
}

function chunks<T>(values: T[], size: number): T[][] {
  const result: T[][] = []
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size))
  return result
}
