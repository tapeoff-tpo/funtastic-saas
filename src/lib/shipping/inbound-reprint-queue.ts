import ExcelJS from 'exceljs'
import { and, asc, desc, eq, inArray, ne, or, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  cancelledWaybillRecalls,
  carrierTemplates,
  chinaOutboundShipmentItems,
  chinaOutboundShipments,
  claims,
  companySettings,
  costImportBatches,
  costImportBatchItems,
  inboundScheduleItems,
  inboundSchedules,
  inventory,
  mappingCodes,
  mappingComponents,
  marketplaceBusinessSettings,
  marketplaceConnections,
  orderItems,
  orderMemos,
  orders,
  products,
  purchaseRequestItems,
  shipments,
  unshippedReprintQueue,
  type UnshippedReprintQueueItemPayload,
} from '@/lib/db/schema'
import { normalizeBotMarketplaceId } from '@/lib/bot-ingest/marketplaces'
import { resolveMarketplaceDisplayName } from '@/lib/marketplace/collect-options'
import { logOrderChange } from '@/lib/orders/change-log'
import { parseLockedComponents } from '@/lib/orders/locked-components'
import { extractPhoneNumbers, primaryPhone, secondaryPhone } from '@/lib/orders/phone-normalize'
import { formatShippingAddress } from '@/lib/orders/shipping-address'
import { generateCjReviewDraft } from '@/lib/shipping/excel/cj-review-draft'
import { expandCjLockedItems, type LegacyCjComponentRule, type LegacyCjSkuMeta } from '@/lib/shipping/excel/cj-review-locked'
import type { CjOrderRow } from '@/lib/shipping/excel/cj-export'
import { normalizeTrackingNumber } from '@/lib/shipping/tracking-number'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const SHIPPED_STATUSES = new Set(['shipped', 'delivering', 'delivered'])
const CANCEL_TEXT_RE = /(취소|cancel|출고중지|발송중지|배송취소)/i
const SOLDOUT_TEXT_RE = /(품절|미발송|입고대기|결품|재고부족|미출고)/i

export type InboundSourceKind = 'daouoffice' | 'manual' | 'trade_board' | 'trade_outbound' | 'trade_purchase'

export interface UnifiedInboundScheduleSummary {
  scheduleKey: string
  title: string
  expectedDate: string
  source: InboundSourceKind
  sourceLabel: string
  status: string
  itemCount: number
  totalQty: number
  notes: string | null
}

export interface UnifiedInboundSupplyLine {
  scheduleKey: string
  title: string
  expectedDate: string
  source: InboundSourceKind
  sourceLabel: string
  status: string
  productId: string | null
  sku: string | null
  normalizedSku: string
  productCode: string | null
  barcode: string | null
  productName: string
  normalizedProductName: string
  optionName: string | null
  expectedQty: number
  boxNo: string | null
  palletTag: string | null
  location: string | null
}

export interface ReprintQueueItemAllocationDetail {
  sku: string | null
  productName: string
  optionName: string | null
  quantity: number
  matchedTodayQty: number
  shortageTodayQty: number
  satisfiedByWarehouseStock?: boolean
  matchedBoxNo?: string | null
  matchedPalletTag?: string | null
  matchedLocation?: string | null
  matchedSourceLabel: string | null
  matchedScheduleTitle: string | null
  nextExpectedDate: string | null
  nextScheduleTitle: string | null
  nextSourceLabel: string | null
  currentInventoryStock: number
}

export interface ReprintQueueEntryView {
  id: string
  status: 'awaiting_inbound_reprint' | 'ready_for_reprint' | 'reprinted' | 'cancelled_excluded'
  originType: 'soldout_unshipped' | 'partial_cancel_remainder' | 'sabangnet_unshipped'
  bucket: 'today_matched' | 'future_or_overflow' | 'unscheduled' | 'cancelled_excluded' | 'reprinted'
  fifoRank: number | null
  orderId: string | null
  internalNo: string | null
  isExternalOnly: boolean
  marketplaceId: string
  marketplaceName: string
  marketplaceOrderId: string
  discardedTrackingNumber: string
  normalizedDiscardedTrackingNumber: string
  newTrackingNumber: string | null
  orderedAt: string | null
  recalledAt: string
  recalledByLabel: string | null
  readyAt: string | null
  reprintedAt: string | null
  cancelledExcludedAt: string | null
  recipientName: string | null
  shippingAddress: string | null
  memo: string | null
  items: ReprintQueueItemAllocationDetail[]
  allocationSummary: string
  matchedSources: string[]
  matchedSchedules: string[]
  nextExpectedDate: string | null
  nextScheduleTitle: string | null
  cancelExcludeReason: string | null
}

export interface CancelApprovalReadyItem {
  trackingNumber: string
  normalizedTrackingNumber: string
  recallCategory: string
  recalledAt: string | null
  recalledByLabel: string | null
  marketplaceNames: string[]
  orderNumbers: string[]
  productSummary: string
  isPartialCancelCombined: boolean
  sabangnetCancelStatus: 'pending' | 'in_progress' | 'completed' | 'failed' | 'not_applicable'
  sabangnetCancelledAt: string | null
  sabangnetCancelError: string | null
  mallCancelStatus: 'pending' | 'in_progress' | 'completed' | 'failed' | 'not_applicable'
  mallCancelApprovedAt: string | null
  mallCancelError: string | null
  cjCancelStatus: 'pending' | 'in_progress' | 'completed' | 'failed' | 'not_applicable'
  cjCancelledAt: string | null
  cancelFollowupError: string | null
  cancelFollowupNote: string | null
}

export interface InboundReprintQueueView {
  targetDate: string
  selectedScheduleKey: string | null
  counts: {
    todayMatched: number
    futureOrOverflow: number
    unscheduled: number
    cancelledExcluded: number
    reprinted: number
    cancelApprovalReady: number
    totalActiveAwaiting: number
  }
  todayMatched: ReprintQueueEntryView[]
  futureOrOverflow: ReprintQueueEntryView[]
  unscheduled: ReprintQueueEntryView[]
  cancelledExcluded: ReprintQueueEntryView[]
  reprinted: ReprintQueueEntryView[]
  cancelApprovalReady: CancelApprovalReadyItem[]
  schedules: UnifiedInboundScheduleSummary[]
  todaySupplyBySku: Array<{
    sku: string
    productName: string
    optionName: string | null
    expectedQty: number
    allocatedQty: number
    remainingQty: number
    boxNo: string | null
    palletTag: string | null
    location: string | null
    sourceLabel: string
    scheduleTitle: string
    expectedDate: string
  }>
}

export function getKstTodayDateString(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026'
  const m = parts.find((p) => p.type === 'month')?.value ?? '01'
  const d = parts.find((p) => p.type === 'day')?.value ?? '01'
  return `${y}-${m}-${d}`
}

export function normalizeSkuKey(raw?: string | null): string {
  if (!raw) return ''
  return raw.trim().toUpperCase()
}

export function normalizeInboundMatchName(raw?: string | null): string {
  if (!raw) return ''
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^0-9a-z가-힣]+/g, '')
    .trim()
}

function sourceToLabel(source: InboundSourceKind): string {
  switch (source) {
    case 'daouoffice':
      return '다우오피스 입고리스트'
    case 'manual':
      return '수동 등록 입고리스트'
    case 'trade_board':
      return '무역탭 입고리스트'
    case 'trade_outbound':
      return '무역탭 출고예정'
    case 'trade_purchase':
      return '무역탭 발주입고예정'
  }
}

function readFirstNonEmptyText(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const val = record[key]
    if (typeof val === 'string') {
      const trimmed = val.trim()
      if (trimmed && trimmed !== '-') return trimmed
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      return String(val)
    }
  }
  return null
}

function readPositiveInt(
  record: Record<string, unknown>,
  keys: readonly string[],
  fallback = 1,
): number {
  for (const key of keys) {
    const val = record[key]
    if (val === undefined || val === null || val === '') continue
    const num = typeof val === 'number' ? Math.trunc(val) : Number.parseInt(String(val).replace(/,/g, '').trim(), 10)
    if (Number.isSafeInteger(num) && num > 0) return num
  }
  return fallback
}

function readNonNegativeIntOrNull(
  record: Record<string, unknown>,
  keys: readonly string[],
): number | null {
  for (const key of keys) {
    const val = record[key]
    if (val === undefined || val === null || val === '') continue
    const num = typeof val === 'number' ? Math.trunc(val) : Number.parseInt(String(val).replace(/,/g, '').trim(), 10)
    if (Number.isSafeInteger(num) && num >= 0) return num
  }
  return null
}

export function normalizeIsoDate(raw: string | null): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (DATE_RE.test(trimmed)) return trimmed
  const compact = trimmed.match(/^(\d{4})[./-]?(\d{2})[./-]?(\d{2})/)
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`
  const parsed = new Date(trimmed)
  if (Number.isNaN(parsed.getTime())) return null
  return getKstTodayDateString(parsed)
}

export function formatBoxNoToken(raw?: string | null): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '-') return null
  if (trimmed.startsWith('#')) return trimmed
  if (/^\d/.test(trimmed)) return `#${trimmed}`
  return trimmed
}

export function mergeBoxNoSegments(
  entries: ReadonlyArray<{ boxNo: string | null | undefined; qty?: number | null }>,
): string | null {
  const ordered: Array<{ label: string; qty: number }> = []
  const byLabel = new Map<string, { label: string; qty: number }>()
  for (const entry of entries) {
    const label = formatBoxNoToken(entry.boxNo)
    if (!label) continue
    const q = typeof entry.qty === 'number' && Number.isFinite(entry.qty) && entry.qty > 0 ? Math.trunc(entry.qty) : 0
    const existing = byLabel.get(label)
    if (existing) {
      existing.qty += q
    } else {
      const rec = { label, qty: q }
      byLabel.set(label, rec)
      ordered.push(rec)
    }
  }
  if (ordered.length === 0) return null
  if (ordered.length === 1) return ordered[0].label
  return ordered
    .map((item) => (item.qty > 0 ? `${item.label}(${item.qty})` : item.label))
    .join(', ')
}

export function isOptionalTableMissingError(error: unknown): boolean {
  let curr: unknown = error
  for (let i = 0; i < 4 && curr && typeof curr === 'object'; i += 1) {
    const rec = curr as { code?: unknown; message?: unknown; cause?: unknown }
    if (rec.code === '42P01' || rec.code === '42703') return true
    if (typeof rec.message === 'string' && rec.message.includes('does not exist')) return true
    curr = rec.cause
  }
  return false
}

async function hasInboundScheduleItemBoxMetaColumns(): Promise<boolean> {
  try {
    const raw = await db.execute<{ columnName: string }>(sql`
      SELECT column_name AS "columnName"
      FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'inbound_schedule_items'
        AND column_name IN ('box_no', 'pallet_tag', 'location')
    `)
    const rows = Array.isArray(raw)
      ? raw
      : (raw && typeof raw === 'object' && 'rows' in raw && Array.isArray((raw as { rows: unknown }).rows))
        ? (raw as { rows: Array<{ columnName: string }> }).rows
        : []
    const names = new Set(rows.map((r) => r.columnName))
    return names.has('box_no') && names.has('pallet_tag') && names.has('location')
  } catch {
    return false
  }
}

// ─── 1. Inbound Schedules (DaouOffice / Manual) Upsert ────────────────────────

export interface ParsedInboundScheduleItemInput {
  sku: string | null
  productCode: string | null
  barcode: string | null
  productName: string
  optionName: string | null
  expectedQty: number
  boxCount: number | null
  boxNo: string | null
  palletTag: string | null
  location: string | null
  memo: string | null
}

export interface ParsedInboundSchedulePayload {
  scheduleKey: string
  title: string
  expectedDate: string
  source: 'daouoffice' | 'manual' | 'trade_board'
  status: 'scheduled' | 'arrived' | 'cancelled'
  notes: string | null
  items: ParsedInboundScheduleItemInput[]
}

export function parseInboundSchedulePayload(
  rawBody: unknown,
  defaultSource: 'daouoffice' | 'manual' = 'daouoffice',
): { ok: true; data: ParsedInboundSchedulePayload } | { ok: false; error: string } {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return { ok: false, error: '요청 본문은 JSON 객체여야 합니다.' }
  }
  const obj = rawBody as Record<string, unknown>

  const expectedDateRaw = readFirstNonEmptyText(obj, [
    'expectedDate',
    'expected_date',
    'arrivalDate',
    'date',
    '입고예정일',
    '입고일',
  ])
  const expectedDate = normalizeIsoDate(expectedDateRaw) ?? getKstTodayDateString()

  const title =
    readFirstNonEmptyText(obj, ['title', 'name', '제목', '항차명'])
    ?? `${expectedDate} 입고리스트`

  const rawKey = readFirstNonEmptyText(obj, ['scheduleKey', 'schedule_key', 'key', 'batchKey'])
  const scheduleKey =
    rawKey
    ?? `${expectedDate.replace(/-/g, '')}-${normalizeInboundMatchName(title).slice(0, 48) || defaultSource}`

  const rawSource = (readFirstNonEmptyText(obj, ['source', '출처']) ?? defaultSource).toLowerCase()
  const source: 'daouoffice' | 'manual' | 'trade_board' =
    rawSource === 'manual'
      ? 'manual'
      : rawSource === 'trade_board'
        ? 'trade_board'
        : 'daouoffice'

  const rawStatus = (readFirstNonEmptyText(obj, ['status', '상태']) ?? 'scheduled').toLowerCase()
  const status: 'scheduled' | 'arrived' | 'cancelled' =
    rawStatus === 'arrived' || rawStatus === '입고완료' || rawStatus === '도착'
      ? 'arrived'
      : rawStatus === 'cancelled' || rawStatus === '취소'
        ? 'cancelled'
        : 'scheduled'

  const notes = readFirstNonEmptyText(obj, ['notes', 'memo', '메모', '비고'])

  const rawItems = Array.isArray(obj.items) ? obj.items : null
  if (!rawItems || rawItems.length === 0) {
    return { ok: false, error: 'items 배열에 최소 1개 이상의 입고 품목이 필요합니다.' }
  }
  if (rawItems.length > 2000) {
    return { ok: false, error: '요청당 최대 2000개 품목까지 등록할 수 있습니다.' }
  }

  const items: ParsedInboundScheduleItemInput[] = []
  for (let i = 0; i < rawItems.length; i += 1) {
    const entry = rawItems[i]
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, error: `items[${i}]는 JSON 객체여야 합니다.` }
    }
    const rec = entry as Record<string, unknown>
    const sku = readFirstNonEmptyText(rec, ['sku', 'internalSku', '품목코드', 'SKU'])
    const productCode = readFirstNonEmptyText(rec, ['productCode', 'product_code', '상품코드'])
    const barcode = readFirstNonEmptyText(rec, ['barcode', 'barcodeNo', '바코드'])
    const productName =
      readFirstNonEmptyText(rec, ['productName', 'product_name', 'name', '상품명', '품목명'])
      ?? sku
      ?? productCode
    if (!productName) {
      return { ok: false, error: `items[${i}]에 productName 또는 sku가 필요합니다.` }
    }
    const expectedQty = readNonNegativeIntOrNull(rec, [
      'expectedQty',
      'expected_qty',
      'quantity',
      'qty',
      '입고수량',
      '수량',
    ])
    if (expectedQty === null || expectedQty <= 0) {
      return { ok: false, error: `items[${i}]의 expectedQty는 1 이상의 정수여야 합니다.` }
    }
    items.push({
      sku: sku ?? productCode ?? null,
      productCode,
      barcode,
      productName,
      optionName: readFirstNonEmptyText(rec, ['optionName', 'option_name', 'option', '옵션', '옵션명']),
      expectedQty,
      boxCount: readNonNegativeIntOrNull(rec, ['boxCount', 'box_count', 'boxes', '박스수']),
      boxNo: formatBoxNoToken(
        readFirstNonEmptyText(rec, ['boxNo', 'box_no', 'boxNumber', 'box_number', '입고박스', '박스번호', '박스']),
      ),
      palletTag: readFirstNonEmptyText(rec, ['palletTag', 'pallet_tag', 'pallet', '파레트', '파레트번호']),
      location: readFirstNonEmptyText(rec, [
        'location',
        'pickingLocation',
        'picking_location',
        'warehouseLocation',
        'warehouse_location',
        'sectorCode',
        '창고위치',
        '피킹위치',
        '적치위치',
        '위치',
      ]),
      memo: readFirstNonEmptyText(rec, ['memo', 'note', '비고']),
    })
  }

  return {
    ok: true,
    data: {
      scheduleKey,
      title,
      expectedDate,
      source,
      status,
      notes,
      items,
    },
  }
}

export async function upsertInboundSchedule(params: {
  workspaceUserId: string
  registeredBy: string
  payload: ParsedInboundSchedulePayload
}): Promise<{
  ok: true
  scheduleId: string
  scheduleKey: string
  title: string
  expectedDate: string
  source: string
  status: string
  itemCount: number
  matchedProductCount: number
  totalQty: number
}> {
  const { workspaceUserId, registeredBy, payload } = params
  const now = new Date()

  // Auto-match SaaS products by internal_sku, metadata barcode, or normalized name
  let productRows: Array<{ id: string; internalSku: string; barcode: string | null; name: string }> = []
  try {
    const rawProds = await db
      .select({
        id: products.id,
        internalSku: products.internalSku,
        name: products.name,
        metadata: products.metadata,
      })
      .from(products)
      .where(eq(products.userId, workspaceUserId))
    productRows = rawProds.map((p) => {
      const meta = p.metadata && typeof p.metadata === 'object' ? p.metadata : null
      const bc =
        meta && typeof meta.barcode === 'string' && meta.barcode.trim()
          ? meta.barcode.trim()
          : null
      return {
        id: p.id,
        internalSku: p.internalSku,
        barcode: bc,
        name: p.name,
      }
    })
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }

  const productBySku = new Map<string, (typeof productRows)[number]>()
  const productByBarcode = new Map<string, (typeof productRows)[number]>()
  const productByNormName = new Map<string, (typeof productRows)[number]>()
  for (const prod of productRows) {
    const skuKey = normalizeSkuKey(prod.internalSku)
    if (skuKey) productBySku.set(skuKey, prod)
    const bcKey = normalizeSkuKey(prod.barcode)
    if (bcKey) productByBarcode.set(bcKey, prod)
    const nameKey = normalizeInboundMatchName(prod.name)
    if (nameKey && !productByNormName.has(nameKey)) productByNormName.set(nameKey, prod)
  }

  let matchedProductCount = 0
  let totalQty = 0
  const hasBoxMetaCols = await hasInboundScheduleItemBoxMetaColumns()

  const scheduleId = await db.transaction(async (tx) => {
    const [savedSchedule] = await tx
      .insert(inboundSchedules)
      .values({
        userId: workspaceUserId,
        scheduleKey: payload.scheduleKey,
        title: payload.title,
        expectedDate: payload.expectedDate,
        source: payload.source,
        status: payload.status,
        notes: payload.notes,
        registeredBy,
        rawData: {
          itemCount: payload.items.length,
          updatedBy: registeredBy,
        },
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [inboundSchedules.userId, inboundSchedules.scheduleKey],
        set: {
          title: payload.title,
          expectedDate: payload.expectedDate,
          source: payload.source,
          status: payload.status,
          notes: payload.notes,
          registeredBy,
          rawData: {
            itemCount: payload.items.length,
            updatedBy: registeredBy,
          },
          updatedAt: now,
        },
      })
      .returning({ id: inboundSchedules.id })

    await tx
      .delete(inboundScheduleItems)
      .where(eq(inboundScheduleItems.scheduleId, savedSchedule.id))

    const rowsToInsert = payload.items.map((item) => {
      const skuKey = normalizeSkuKey(item.sku)
      const codeKey = normalizeSkuKey(item.productCode)
      const bcKey = normalizeSkuKey(item.barcode)
      const normName = normalizeInboundMatchName(
        item.optionName ? `${item.productName} ${item.optionName}` : item.productName,
      )
      const normBaseName = normalizeInboundMatchName(item.productName)

      const matchedProd =
        (skuKey ? productBySku.get(skuKey) : undefined)
        ?? (codeKey ? productBySku.get(codeKey) : undefined)
        ?? (bcKey ? productByBarcode.get(bcKey) : undefined)
        ?? (normName ? productByNormName.get(normName) : undefined)
        ?? (normBaseName ? productByNormName.get(normBaseName) : undefined)

      if (matchedProd) matchedProductCount += 1
      totalQty += item.expectedQty

      const baseRow = {
        scheduleId: savedSchedule.id,
        userId: workspaceUserId,
        productId: matchedProd?.id ?? null,
        sku: matchedProd?.internalSku ?? item.sku ?? item.productCode ?? null,
        productCode: item.productCode ?? item.sku ?? null,
        barcode: item.barcode ?? matchedProd?.barcode ?? null,
        productName: item.productName,
        normalizedProductName: normBaseName,
        optionName: item.optionName,
        expectedQty: item.expectedQty,
        boxCount: item.boxCount,
        memo: item.memo,
        rawData: {
          originalSku: item.sku,
          matchedByProductMaster: Boolean(matchedProd),
          ...(item.boxNo ? { boxNo: item.boxNo } : {}),
          ...(item.palletTag ? { palletTag: item.palletTag } : {}),
          ...(item.location ? { location: item.location } : {}),
        },
        createdAt: now,
        updatedAt: now,
      }

      if (hasBoxMetaCols) {
        return {
          ...baseRow,
          boxNo: item.boxNo,
          palletTag: item.palletTag,
          location: item.location,
        }
      }
      return baseRow
    })

    if (rowsToInsert.length > 0) {
      if (hasBoxMetaCols) {
        await tx.insert(inboundScheduleItems).values(rowsToInsert)
      } else {
        for (const r of rowsToInsert) {
          await tx.execute(sql`
            INSERT INTO inbound_schedule_items (
              schedule_id, user_id, product_id, sku, product_code, barcode,
              product_name, normalized_product_name, option_name, expected_qty,
              box_count, memo, raw_data, created_at, updated_at
            ) VALUES (
              ${r.scheduleId}::uuid,
              ${r.userId}::uuid,
              ${r.productId}::uuid,
              ${r.sku},
              ${r.productCode},
              ${r.barcode},
              ${r.productName},
              ${r.normalizedProductName},
              ${r.optionName},
              ${r.expectedQty},
              ${r.boxCount},
              ${r.memo},
              ${JSON.stringify(r.rawData)}::jsonb,
              ${r.createdAt},
              ${r.updatedAt}
            )
          `)
        }
      }
    }

    return savedSchedule.id
  })

  return {
    ok: true,
    scheduleId,
    scheduleKey: payload.scheduleKey,
    title: payload.title,
    expectedDate: payload.expectedDate,
    source: payload.source,
    status: payload.status,
    itemCount: payload.items.length,
    matchedProductCount,
    totalQty,
  }
}

// ─── 2. Unified Inbound Supply Loader (DaouOffice + Trade Tab Deduplicated) ──

export async function loadUnifiedInboundSupply(
  workspaceUserId: string,
  targetDateKst: string = getKstTodayDateString(),
): Promise<{
  schedules: UnifiedInboundScheduleSummary[]
  supplyLines: UnifiedInboundSupplyLine[]
}> {
  const schedules: UnifiedInboundScheduleSummary[] = []
  const supplyLines: UnifiedInboundSupplyLine[] = []
  // Deduplication key: `${expectedDate}::${normalizedSku}`
  // Priority 1 (daouoffice/manual) supersedes Priority 2/3/4 for the SAME (date, sku) so we never double-count!
  const authoritativeDateSkuKeys = new Set<string>()
  const publishedShipmentIds = new Set<string>()

  // ── Priority 1: DaouOffice / Manual Confirmed Inbound Schedules ──
  try {
    const schedRows = await db
      .select()
      .from(inboundSchedules)
      .where(
        and(
          eq(inboundSchedules.userId, workspaceUserId),
          ne(inboundSchedules.status, 'cancelled'),
        ),
      )
      .orderBy(asc(inboundSchedules.expectedDate), asc(inboundSchedules.createdAt))

    if (schedRows.length > 0) {
      const schedIds = schedRows.map((s) => s.id)
      const hasBoxMetaCols = await hasInboundScheduleItemBoxMetaColumns()
      const itemRows = hasBoxMetaCols
        ? await db
            .select({
              id: inboundScheduleItems.id,
              scheduleId: inboundScheduleItems.scheduleId,
              productId: inboundScheduleItems.productId,
              sku: inboundScheduleItems.sku,
              productCode: inboundScheduleItems.productCode,
              barcode: inboundScheduleItems.barcode,
              productName: inboundScheduleItems.productName,
              normalizedProductName: inboundScheduleItems.normalizedProductName,
              optionName: inboundScheduleItems.optionName,
              expectedQty: inboundScheduleItems.expectedQty,
              boxCount: inboundScheduleItems.boxCount,
              boxNo: inboundScheduleItems.boxNo,
              palletTag: inboundScheduleItems.palletTag,
              location: inboundScheduleItems.location,
              rawData: inboundScheduleItems.rawData,
            })
            .from(inboundScheduleItems)
            .where(inArray(inboundScheduleItems.scheduleId, schedIds))
        : (
            await db
              .select({
                id: inboundScheduleItems.id,
                scheduleId: inboundScheduleItems.scheduleId,
                productId: inboundScheduleItems.productId,
                sku: inboundScheduleItems.sku,
                productCode: inboundScheduleItems.productCode,
                barcode: inboundScheduleItems.barcode,
                productName: inboundScheduleItems.productName,
                normalizedProductName: inboundScheduleItems.normalizedProductName,
                optionName: inboundScheduleItems.optionName,
                expectedQty: inboundScheduleItems.expectedQty,
                boxCount: inboundScheduleItems.boxCount,
                rawData: inboundScheduleItems.rawData,
              })
              .from(inboundScheduleItems)
              .where(inArray(inboundScheduleItems.scheduleId, schedIds))
          ).map((r) => ({
            ...r,
            boxNo: null as string | null,
            palletTag: null as string | null,
            location: null as string | null,
          }))

      const itemsBySched = new Map<string, typeof itemRows>()
      for (const item of itemRows) {
        const list = itemsBySched.get(item.scheduleId) ?? []
        list.push(item)
        itemsBySched.set(item.scheduleId, list)
      }

      for (const sched of schedRows) {
        const source: InboundSourceKind =
          sched.source === 'manual'
            ? 'manual'
            : sched.source === 'trade_board'
              ? 'trade_board'
              : 'daouoffice'
        const sourceLabel = sourceToLabel(source)
        const sItems = itemsBySched.get(sched.id) ?? []
        let totalQty = 0

        for (const item of sItems) {
          if (item.expectedQty <= 0) continue
          totalQty += item.expectedQty
          const normSku = normalizeSkuKey(item.sku ?? item.productCode)
          if (normSku) {
            authoritativeDateSkuKeys.add(`${sched.expectedDate}::${normSku}`)
          }
          const rawMeta =
            item.rawData && typeof item.rawData === 'object'
              ? (item.rawData as Record<string, unknown>)
              : {}
          const rawBoxNo =
            item.boxNo
            ?? readFirstNonEmptyText(rawMeta, ['boxNo', 'box_no', '입고박스', '박스번호'])
          const rawPalletTag =
            item.palletTag
            ?? readFirstNonEmptyText(rawMeta, ['palletTag', 'pallet_tag', '파레트'])
          const rawLocation =
            item.location
            ?? readFirstNonEmptyText(rawMeta, ['location', 'pickingLocation', 'warehouseLocation', '창고위치'])

          supplyLines.push({
            scheduleKey: sched.scheduleKey,
            title: sched.title,
            expectedDate: sched.expectedDate,
            source,
            sourceLabel,
            status: sched.status,
            productId: item.productId,
            sku: item.sku ?? item.productCode ?? null,
            normalizedSku: normSku,
            productCode: item.productCode,
            barcode: item.barcode,
            productName: item.productName,
            normalizedProductName: item.normalizedProductName || normalizeInboundMatchName(item.productName),
            optionName: item.optionName,
            expectedQty: item.expectedQty,
            boxNo: formatBoxNoToken(rawBoxNo),
            palletTag: rawPalletTag,
            location: rawLocation,
          })
        }

        schedules.push({
          scheduleKey: sched.scheduleKey,
          title: sched.title,
          expectedDate: sched.expectedDate,
          source,
          sourceLabel,
          status: sched.status,
          itemCount: sItems.length,
          totalQty,
          notes: sched.notes,
        })
      }
    }
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }

  // ── Priority 2: Trade Tab Published Inbound Board (`purchasing_inbound_posts`) ──
  try {
    const rawBoardRows = await db.execute<{
      id: string
      shipmentId: string
      title: string
      expectedDate: string
      receivedDate: string | null
      note: string
      detail: {
        items?: Array<{ id: string; sku: string; productName: string; optionName?: string | null }>
        boxItems?: Array<{ shipmentItemId: string; quantity: number }>
      } | null
    }>(sql`
      SELECT
        id::text AS id,
        shipment_id::text AS "shipmentId",
        title,
        expected_date::text AS "expectedDate",
        received_date::text AS "receivedDate",
        note,
        detail
      FROM purchasing_inbound_posts
      WHERE user_id = ${workspaceUserId}::uuid
        AND (received_date IS NULL OR expected_date >= ${targetDateKst}::date)
      ORDER BY expected_date ASC, created_at ASC
    `)

    const boardRows = Array.isArray(rawBoardRows)
      ? rawBoardRows
      : (rawBoardRows && typeof rawBoardRows === 'object' && 'rows' in rawBoardRows && Array.isArray((rawBoardRows as { rows: unknown }).rows))
        ? (rawBoardRows as { rows: typeof rawBoardRows }).rows
        : []

    for (const post of boardRows) {
      publishedShipmentIds.add(post.shipmentId)
      const detail = post.detail ?? {}
      const itemById = new Map((detail.items ?? []).map((it) => [it.id, it]))
      const qtyBySku = new Map<
        string,
        { sku: string; productName: string; optionName: string | null; qty: number }
      >()

      for (const boxLine of detail.boxItems ?? []) {
        if (!boxLine || Number(boxLine.quantity) <= 0) continue
        const item = itemById.get(boxLine.shipmentItemId)
        if (!item) continue
        const normSku = normalizeSkuKey(item.sku)
        const mapKey = normSku || normalizeInboundMatchName(item.productName)
        if (!mapKey) continue
        const existing = qtyBySku.get(mapKey)
        if (existing) {
          existing.qty += Number(boxLine.quantity)
        } else {
          qtyBySku.set(mapKey, {
            sku: item.sku,
            productName: item.productName,
            optionName: item.optionName ?? null,
            qty: Number(boxLine.quantity),
          })
        }
      }

      const scheduleKey = `trade-board:${post.id}`
      const sourceLabel = sourceToLabel('trade_board')
      let addedItems = 0
      let addedQty = 0

      for (const entry of qtyBySku.values()) {
        const normSku = normalizeSkuKey(entry.sku)
        const dedupKey = normSku ? `${post.expectedDate}::${normSku}` : ''
        if (dedupKey && authoritativeDateSkuKeys.has(dedupKey)) {
          continue // DaouOffice confirmed list takes precedence for this date+SKU
        }
        if (dedupKey) authoritativeDateSkuKeys.add(dedupKey)

        addedItems += 1
        addedQty += entry.qty
        supplyLines.push({
          scheduleKey,
          title: post.title,
          expectedDate: post.expectedDate,
          source: 'trade_board',
          sourceLabel,
          status: post.receivedDate ? 'arrived' : 'scheduled',
          productId: null,
          sku: entry.sku,
          normalizedSku: normSku,
          productCode: entry.sku,
          barcode: null,
          productName: entry.productName,
          normalizedProductName: normalizeInboundMatchName(entry.productName),
          optionName: entry.optionName,
          expectedQty: entry.qty,
          boxNo: null,
          palletTag: null,
          location: null,
        })
      }

      if (addedItems > 0) {
        schedules.push({
          scheduleKey,
          title: post.title,
          expectedDate: post.expectedDate,
          source: 'trade_board',
          sourceLabel,
          status: post.receivedDate ? 'arrived' : 'scheduled',
          itemCount: addedItems,
          totalQty: addedQty,
          notes: post.note || null,
        })
      }
    }
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }

  // ── Priority 3: Trade Tab China Outbound Shipments (`china_outbound_shipments`) ──
  try {
    const outboundRows = await db
      .select({
        shipmentId: chinaOutboundShipments.id,
        shipmentNo: chinaOutboundShipments.shipmentNo,
        displayName: chinaOutboundShipments.displayName,
        status: chinaOutboundShipments.status,
        plannedOutboundDate: chinaOutboundShipments.plannedOutboundDate,
        dispatchedAt: chinaOutboundShipments.dispatchedAt,
        sku: chinaOutboundShipmentItems.sku,
        productName: chinaOutboundShipmentItems.productName,
        optionName: chinaOutboundShipmentItems.optionName,
        reservedQuantity: chinaOutboundShipmentItems.reservedQuantity,
        packedQuantity: chinaOutboundShipmentItems.packedQuantity,
        dispatchedQuantity: chinaOutboundShipmentItems.dispatchedQuantity,
      })
      .from(chinaOutboundShipments)
      .innerJoin(
        chinaOutboundShipmentItems,
        eq(chinaOutboundShipmentItems.shipmentId, chinaOutboundShipments.id),
      )
      .where(
        and(
          eq(chinaOutboundShipments.userId, workspaceUserId),
          inArray(chinaOutboundShipments.status, ['draft', 'packing', 'ready', 'dispatched']),
        ),
      )

    const groupedByShipment = new Map<
      string,
      {
        title: string
        expectedDate: string
        status: string
        lines: Array<{ sku: string; productName: string; optionName: string | null; qty: number }>
      }
    >()

    for (const row of outboundRows) {
      if (publishedShipmentIds.has(row.shipmentId)) continue
      const expectedDate =
        row.plannedOutboundDate
        ?? (row.dispatchedAt ? getKstTodayDateString(row.dispatchedAt) : null)
      if (!expectedDate || expectedDate < targetDateKst) continue
      const qty = Math.max(row.dispatchedQuantity ?? 0, row.packedQuantity ?? 0, row.reservedQuantity ?? 0)
      if (qty <= 0) continue

      const existing = groupedByShipment.get(row.shipmentId) ?? {
        title: row.displayName?.trim() || `${row.shipmentNo} 중국출고`,
        expectedDate,
        status: row.status === 'dispatched' ? 'scheduled' : row.status,
        lines: [],
      }
      existing.lines.push({
        sku: row.sku,
        productName: row.productName,
        optionName: row.optionName ?? null,
        qty,
      })
      groupedByShipment.set(row.shipmentId, existing)
    }

    for (const [shipmentId, group] of groupedByShipment) {
      const scheduleKey = `trade-outbound:${shipmentId}`
      const sourceLabel = sourceToLabel('trade_outbound')
      let addedItems = 0
      let addedQty = 0

      for (const line of group.lines) {
        const normSku = normalizeSkuKey(line.sku)
        const dedupKey = normSku ? `${group.expectedDate}::${normSku}` : ''
        if (dedupKey && authoritativeDateSkuKeys.has(dedupKey)) continue
        if (dedupKey) authoritativeDateSkuKeys.add(dedupKey)

        addedItems += 1
        addedQty += line.qty
        supplyLines.push({
          scheduleKey,
          title: group.title,
          expectedDate: group.expectedDate,
          source: 'trade_outbound',
          sourceLabel,
          status: group.status,
          productId: null,
          sku: line.sku,
          normalizedSku: normSku,
          productCode: line.sku,
          barcode: null,
          productName: line.productName,
          normalizedProductName: normalizeInboundMatchName(line.productName),
          optionName: line.optionName,
          expectedQty: line.qty,
          boxNo: null,
          palletTag: null,
          location: null,
        })
      }

      if (addedItems > 0) {
        schedules.push({
          scheduleKey,
          title: group.title,
          expectedDate: group.expectedDate,
          source: 'trade_outbound',
          sourceLabel,
          status: group.status,
          itemCount: addedItems,
          totalQty: addedQty,
          notes: null,
        })
      }
    }
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }

  // ── Priority 4: Purchase Request Items with Expected Arrival Date (`purchase_request_items`) ──
  try {
    const prRows = await db
      .select({
        sku: purchaseRequestItems.sku,
        productName: purchaseRequestItems.productName,
        optionName: purchaseRequestItems.optionName,
        expectedArrivalDate: purchaseRequestItems.expectedArrivalDate,
        requestedQuantity: purchaseRequestItems.requestedQuantity,
        actualPurchaseQuantity: purchaseRequestItems.actualPurchaseQuantity,
        chinaReceivedQuantity: purchaseRequestItems.chinaReceivedQuantity,
      })
      .from(purchaseRequestItems)
      .where(
        and(
          eq(purchaseRequestItems.userId, workspaceUserId),
          sql`${purchaseRequestItems.expectedArrivalDate} IS NOT NULL`,
          sql`${purchaseRequestItems.expectedArrivalDate} >= ${targetDateKst}::date`,
          inArray(purchaseRequestItems.status, [
            'requested',
            'purchased',
            'purchase_completed',
            'inspecting',
            'china_arrived',
            'outbound_requested',
          ]),
        ),
      )

    const groupedByDate = new Map<
      string,
      Map<string, { sku: string; productName: string; optionName: string | null; qty: number }>
    >()
    for (const row of prRows) {
      if (!row.expectedArrivalDate) continue
      const qty = Math.max(
        row.chinaReceivedQuantity ?? 0,
        row.actualPurchaseQuantity ?? 0,
        row.requestedQuantity ?? 0,
      )
      if (qty <= 0) continue
      const normSku = normalizeSkuKey(row.sku)
      if (!normSku) continue
      const dedupKey = `${row.expectedArrivalDate}::${normSku}`
      if (authoritativeDateSkuKeys.has(dedupKey)) continue

      const dateMap = groupedByDate.get(row.expectedArrivalDate) ?? new Map()
      const existing = dateMap.get(normSku)
      if (existing) {
        existing.qty += qty
      } else {
        dateMap.set(normSku, {
          sku: row.sku,
          productName: row.productName,
          optionName: row.optionName ?? null,
          qty,
        })
      }
      groupedByDate.set(row.expectedArrivalDate, dateMap)
    }

    for (const [expectedDate, skuMap] of groupedByDate) {
      const scheduleKey = `trade-purchase:${expectedDate}`
      const title = `${expectedDate} 무역탭 발주 입고예정`
      const sourceLabel = sourceToLabel('trade_purchase')
      let addedItems = 0
      let addedQty = 0
      for (const [normSku, item] of skuMap) {
        authoritativeDateSkuKeys.add(`${expectedDate}::${normSku}`)
        addedItems += 1
        addedQty += item.qty
        supplyLines.push({
          scheduleKey,
          title,
          expectedDate,
          source: 'trade_purchase',
          sourceLabel,
          status: 'scheduled',
          productId: null,
          sku: item.sku,
          normalizedSku: normSku,
          productCode: item.sku,
          barcode: null,
          productName: item.productName,
          normalizedProductName: normalizeInboundMatchName(item.productName),
          optionName: item.optionName,
          expectedQty: item.qty,
          boxNo: null,
          palletTag: null,
          location: null,
        })
      }
      if (addedItems > 0) {
        schedules.push({
          scheduleKey,
          title,
          expectedDate,
          source: 'trade_purchase',
          sourceLabel,
          status: 'scheduled',
          itemCount: addedItems,
          totalQty: addedQty,
          notes: null,
        })
      }
    }
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }

  await enrichSupplyLinesWithBoxAndLocation(workspaceUserId, supplyLines)
  schedules.sort((a, b) => a.expectedDate.localeCompare(b.expectedDate) || a.title.localeCompare(b.title, 'ko-KR'))
  return { schedules, supplyLines }
}

/**
 * Smart fallback enrichment for boxNo, palletTag, and warehouse picking location:
 *  1) cost_import_batch_items (0081) matching same arrival_date + sku (supports multi-box SKU rows!)
 *  2) cost_import_batch_items (0081) latest batch for the same sku
 *  3) products.warehouse_location / products.metadata location
 *  4) inventory.sector_code
 */
export async function enrichSupplyLinesWithBoxAndLocation(
  workspaceUserId: string,
  supplyLines: UnifiedInboundSupplyLine[],
): Promise<void> {
  if (supplyLines.length === 0) return

  const normSkus = Array.from(
    new Set(
      supplyLines
        .filter((line) => !line.boxNo || !line.palletTag || !line.location)
        .map((line) => line.normalizedSku)
        .filter(Boolean),
    ),
  )
  if (normSkus.length === 0) return

  interface CostBatchSkuMeta {
    boxNo: string | null
    palletTag: string | null
    location: string | null
  }
  const batchMetaByDateSku = new Map<string, CostBatchSkuMeta>()
  const batchMetaByLatestSku = new Map<string, CostBatchSkuMeta>()

  // 1) Smart fallback from 0081 cost_import_batch_items + cost_import_batches
  try {
    const rawBatchRows = await db
      .select({
        batchId: costImportBatches.id,
        arrivalDate: costImportBatches.arrivalDate,
        batchCreatedAt: costImportBatches.createdAt,
        lineNo: costImportBatchItems.lineNo,
        sku: costImportBatchItems.sku,
        boxNo: costImportBatchItems.boxNo,
        palletTag: costImportBatchItems.palletTag,
        location: costImportBatchItems.location,
        quantity: costImportBatchItems.quantity,
      })
      .from(costImportBatchItems)
      .innerJoin(costImportBatches, eq(costImportBatches.id, costImportBatchItems.batchId))
      .where(
        and(
          eq(costImportBatchItems.userId, workspaceUserId),
          inArray(sql`UPPER(TRIM(${costImportBatchItems.sku}))`, normSkus),
        ),
      )
      .orderBy(
        sql`${costImportBatches.arrivalDate} DESC NULLS LAST`,
        desc(costImportBatches.createdAt),
        asc(costImportBatchItems.lineNo),
      )

    // Group rows per (batchId, normSku) preserving batch recency order
    const groupedOrder: Array<{
      batchId: string
      arrivalDate: string | null
      normSku: string
      rows: Array<{ boxNo: string | null; palletTag: string | null; location: string | null; qty: number }>
    }> = []
    const groupMap = new Map<string, (typeof groupedOrder)[number]>()

    for (const row of rawBatchRows) {
      const normSku = normalizeSkuKey(row.sku)
      if (!normSku) continue
      const gKey = `${row.batchId}::${normSku}`
      let group = groupMap.get(gKey)
      if (!group) {
        group = {
          batchId: row.batchId,
          arrivalDate: row.arrivalDate ?? null,
          normSku,
          rows: [],
        }
        groupMap.set(gKey, group)
        groupedOrder.push(group)
      }
      group.rows.push({
        boxNo: row.boxNo ?? null,
        palletTag: row.palletTag?.trim() || null,
        location: row.location?.trim() || null,
        qty: row.quantity ?? 0,
      })
    }

    for (const group of groupedOrder) {
      const mergedBoxNo = mergeBoxNoSegments(
        group.rows.map((r) => ({ boxNo: r.boxNo, qty: r.qty })),
      )
      const palletTags = Array.from(
        new Set(group.rows.map((r) => r.palletTag).filter((v): v is string => Boolean(v))),
      )
      const mergedPalletTag = palletTags.length > 0 ? palletTags.join(', ') : null
      const firstLocation = group.rows.find((r) => r.location)?.location ?? null

      const meta: CostBatchSkuMeta = {
        boxNo: mergedBoxNo,
        palletTag: mergedPalletTag,
        location: firstLocation,
      }

      if (group.arrivalDate) {
        const dateSkuKey = `${group.arrivalDate}::${group.normSku}`
        if (!batchMetaByDateSku.has(dateSkuKey)) {
          batchMetaByDateSku.set(dateSkuKey, meta)
        }
      }
      if (!batchMetaByLatestSku.has(group.normSku)) {
        batchMetaByLatestSku.set(group.normSku, meta)
      }
    }
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }

  // 2) Fallback location from products table (warehouse_location + metadata)
  const productLocationBySku = new Map<string, string>()
  try {
    const prodRows = await db
      .select({
        internalSku: products.internalSku,
        warehouseLocation: products.warehouseLocation,
        metadata: products.metadata,
      })
      .from(products)
      .where(
        and(
          eq(products.userId, workspaceUserId),
          inArray(sql`UPPER(TRIM(${products.internalSku}))`, normSkus),
        ),
      )
    for (const p of prodRows) {
      const key = normalizeSkuKey(p.internalSku)
      const meta = p.metadata && typeof p.metadata === 'object' ? (p.metadata as Record<string, unknown>) : {}
      const loc =
        (p.warehouseLocation && p.warehouseLocation.trim() && p.warehouseLocation.trim() !== '-'
          ? p.warehouseLocation.trim()
          : null)
        ?? readFirstNonEmptyText(meta, [
          'warehouseLocation',
          'warehouse_location',
          'pickingLocation',
          'picking_location',
          'location',
          'sectorCode',
          '창고위치',
          '피킹위치',
        ])
      if (key && loc && !productLocationBySku.has(key)) {
        productLocationBySku.set(key, loc)
      }
    }
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
    // Minimal test schema without warehouse_location column: fall back to metadata only
    try {
      const prodMetaRows = await db
        .select({
          internalSku: products.internalSku,
          metadata: products.metadata,
        })
        .from(products)
        .where(
          and(
            eq(products.userId, workspaceUserId),
            inArray(sql`UPPER(TRIM(${products.internalSku}))`, normSkus),
          ),
        )
      for (const p of prodMetaRows) {
        const key = normalizeSkuKey(p.internalSku)
        const meta = p.metadata && typeof p.metadata === 'object' ? (p.metadata as Record<string, unknown>) : {}
        const loc = readFirstNonEmptyText(meta, [
          'warehouseLocation',
          'warehouse_location',
          'pickingLocation',
          'picking_location',
          'location',
          'sectorCode',
          '창고위치',
          '피킹위치',
        ])
        if (key && loc && !productLocationBySku.has(key)) {
          productLocationBySku.set(key, loc)
        }
      }
    } catch (innerError) {
      if (!isOptionalTableMissingError(innerError)) throw innerError
    }
  }

  // 3) Fallback location from inventory.sector_code
  const inventoryLocationBySku = new Map<string, string>()
  try {
    const invRows = await db
      .select({
        sku: inventory.sku,
        sectorCode: sql<string | null>`MAX(NULLIF(TRIM(${inventory.sectorCode}), ''))`,
      })
      .from(inventory)
      .where(
        and(
          eq(inventory.userId, workspaceUserId),
          inArray(sql`UPPER(TRIM(${inventory.sku}))`, normSkus),
        ),
      )
      .groupBy(inventory.sku)
    for (const row of invRows) {
      const key = normalizeSkuKey(row.sku)
      const loc = row.sectorCode?.trim() || null
      if (key && loc && loc !== '-' && !inventoryLocationBySku.has(key)) {
        inventoryLocationBySku.set(key, loc)
      }
    }
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }

  // Apply smart fallbacks onto supplyLines
  for (const line of supplyLines) {
    const normSku = line.normalizedSku
    if (!normSku) continue
    const sameDateMeta = batchMetaByDateSku.get(`${line.expectedDate}::${normSku}`)
    const latestMeta = batchMetaByLatestSku.get(normSku)

    if (!line.boxNo) {
      line.boxNo = sameDateMeta?.boxNo ?? latestMeta?.boxNo ?? null
    }
    if (!line.palletTag) {
      line.palletTag = sameDateMeta?.palletTag ?? latestMeta?.palletTag ?? null
    }
    if (!line.location) {
      line.location =
        sameDateMeta?.location
        ?? latestMeta?.location
        ?? productLocationBySku.get(normSku)
        ?? inventoryLocationBySku.get(normSku)
        ?? null
    }
  }
}

// ─── 3. Order Component Expansion & Soldout Detection ─────────────────────────

export async function expandOrderComponentsForReprint(
  workspaceUserId: string,
  orderIds: string[],
): Promise<Map<string, UnshippedReprintQueueItemPayload[]>> {
  const result = new Map<string, UnshippedReprintQueueItemPayload[]>()
  if (orderIds.length === 0) return result

  const itemRows = await db
    .select({
      orderId: orderItems.orderId,
      productName: orderItems.productName,
      optionText: orderItems.optionText,
      quantity: orderItems.quantity,
      sku: orderItems.sku,
      skuMultiplier: orderItems.skuMultiplier,
      lockedProductName: orderItems.lockedProductName,
      lockedOptionName: orderItems.lockedOptionName,
      lockedQuantity: orderItems.lockedQuantity,
      lockedSku: orderItems.lockedSku,
      lockedMappingCodeId: orderItems.lockedMappingCodeId,
      lockedComponents: orderItems.lockedComponents,
    })
    .from(orderItems)
    .where(inArray(orderItems.orderId, orderIds))

  const mappingCodeIds = Array.from(
    new Set(
      itemRows
        .filter((it) => !it.lockedComponents && it.lockedMappingCodeId)
        .map((it) => it.lockedMappingCodeId!),
    ),
  )

  const compByCodeId = new Map<string, Array<{ sku: string; quantity: number }>>()
  if (mappingCodeIds.length > 0) {
    try {
      const compRows = await db
        .select({
          mappingCodeId: mappingComponents.mappingCodeId,
          sku: mappingComponents.sku,
          quantity: mappingComponents.quantity,
        })
        .from(mappingComponents)
        .where(inArray(mappingComponents.mappingCodeId, mappingCodeIds))
      for (const row of compRows) {
        const list = compByCodeId.get(row.mappingCodeId) ?? []
        list.push({ sku: row.sku, quantity: row.quantity })
        compByCodeId.set(row.mappingCodeId, list)
      }
    } catch (error) {
      if (!isOptionalTableMissingError(error)) throw error
    }
  }

  for (const item of itemRows) {
    const list = result.get(item.orderId) ?? []
    const baseQty = Math.max(1, item.lockedQuantity ?? item.quantity ?? 1)
    const snapshot = item.lockedComponents ? parseLockedComponents(item.lockedComponents) : null

    if (snapshot && snapshot.components.length > 0) {
      for (const comp of snapshot.components) {
        list.push({
          sku: comp.sku.trim() || null,
          productName: comp.productName?.trim() || item.lockedProductName || item.productName,
          optionName: comp.optionName?.trim() || item.lockedOptionName || item.optionText || null,
          quantity: Math.max(1, comp.quantity * baseQty),
        })
      }
    } else if (item.lockedMappingCodeId && (compByCodeId.get(item.lockedMappingCodeId)?.length ?? 0) > 0) {
      for (const comp of compByCodeId.get(item.lockedMappingCodeId)!) {
        list.push({
          sku: comp.sku.trim() || null,
          productName: item.lockedProductName ?? item.productName,
          optionName: item.lockedOptionName ?? item.optionText ?? null,
          quantity: Math.max(1, comp.quantity * baseQty),
        })
      }
    } else {
      const mult = Math.max(1, item.skuMultiplier ?? 1)
      list.push({
        sku: (item.lockedSku ?? item.sku)?.trim() || null,
        productName: item.lockedProductName ?? item.productName,
        optionName: item.lockedOptionName ?? item.optionText ?? null,
        quantity: baseQty * mult,
      })
    }
    result.set(item.orderId, list)
  }

  // Enrich product names from products master when component SKU matches
  const allSkus = Array.from(
    new Set(
      Array.from(result.values())
        .flat()
        .map((it) => it.sku?.trim() ?? '')
        .filter(Boolean),
    ),
  )
  if (allSkus.length > 0) {
    try {
      const prodRows = await db
        .select({ internalSku: products.internalSku, name: products.name })
        .from(products)
        .where(and(eq(products.userId, workspaceUserId), inArray(products.internalSku, allSkus)))
      const prodBySku = new Map(prodRows.map((p) => [normalizeSkuKey(p.internalSku), p.name]))
      for (const list of result.values()) {
        for (const entry of list) {
          const masterName = entry.sku ? prodBySku.get(normalizeSkuKey(entry.sku)) : undefined
          if (masterName && (!entry.productName || entry.productName === entry.sku)) {
            entry.productName = masterName
          }
        }
      }
    } catch (error) {
      if (!isOptionalTableMissingError(error)) throw error
    }
  }

  return result
}

export async function detectSoldoutForOrders(params: {
  workspaceUserId: string
  orderRows: Array<{
    orderId: string
    logisticsMessage: string | null
    holdReason: string | null
  }>
}): Promise<{
  isSoldout: boolean
  reasons: string[]
  expandedItemsByOrderId: Map<string, UnshippedReprintQueueItemPayload[]>
  matchedInboundEta: { expectedDate: string; title: string; sourceLabel: string } | null
}> {
  const orderIds = Array.from(new Set(params.orderRows.map((r) => r.orderId).filter((id) => UUID_RE.test(id))))
  const expandedItemsByOrderId = await expandOrderComponentsForReprint(params.workspaceUserId, orderIds)
  const reasons: string[] = []

  // Check explicit soldout/unshipped wording on order hold/logistics message
  for (const row of params.orderRows) {
    if (
      (row.logisticsMessage && SOLDOUT_TEXT_RE.test(row.logisticsMessage))
      || (row.holdReason && SOLDOUT_TEXT_RE.test(row.holdReason))
    ) {
      reasons.push(`주문 메모(${row.logisticsMessage || row.holdReason})`)
    }
  }

  const allSkus = Array.from(
    new Set(
      Array.from(expandedItemsByOrderId.values())
        .flat()
        .map((it) => it.sku?.trim() ?? '')
        .filter(Boolean),
    ),
  )

  const stockBySku = new Map<string, number>()
  if (allSkus.length > 0) {
    try {
      const invRows = await db
        .select({
          sku: inventory.sku,
          stock: sql<number>`COALESCE(SUM(${inventory.availableStock}), 0)::int`,
        })
        .from(inventory)
        .where(and(eq(inventory.userId, params.workspaceUserId), inArray(inventory.sku, allSkus)))
        .groupBy(inventory.sku)
      for (const row of invRows) {
        stockBySku.set(normalizeSkuKey(row.sku), Number(row.stock))
      }
    } catch (error) {
      if (!isOptionalTableMissingError(error)) throw error
    }
  }

  for (const sku of allSkus) {
    const key = normalizeSkuKey(sku)
    if (stockBySku.has(key) && (stockBySku.get(key) ?? 0) <= 0) {
      reasons.push(`품절/재고부족 SKU ${sku} (가용재고 ${stockBySku.get(key)})`)
    }
  }

  // Check if any SKU is on an active inbound schedule (and not in positive inventory)
  let matchedInboundEta: { expectedDate: string; title: string; sourceLabel: string } | null = null
  if (allSkus.length > 0) {
    const todayKst = getKstTodayDateString()
    const { supplyLines } = await loadUnifiedInboundSupply(params.workspaceUserId, todayKst)
    const skuKeySet = new Set(allSkus.map(normalizeSkuKey))
    const matchingLines = supplyLines
      .filter((line) => line.normalizedSku && skuKeySet.has(line.normalizedSku) && line.expectedQty > 0)
      .sort((a, b) => a.expectedDate.localeCompare(b.expectedDate))

    if (matchingLines.length > 0) {
      const earliest = matchingLines[0]
      matchedInboundEta = {
        expectedDate: earliest.expectedDate,
        title: earliest.title,
        sourceLabel: earliest.sourceLabel,
      }
      // If SKU has <= 0 inventory (or no positive inventory) AND is awaiting inbound arrival, mark as soldout/unshipped
      for (const line of matchingLines) {
        const currentStock = stockBySku.get(line.normalizedSku)
        if (currentStock === undefined || currentStock <= 0) {
          reasons.push(`입고예정 대기 SKU ${line.sku ?? line.productName} (${line.expectedDate} ${line.sourceLabel})`)
          break
        }
      }
    }
  }

  return {
    isSoldout: reasons.length > 0,
    reasons,
    expandedItemsByOrderId,
    matchedInboundEta,
  }
}

// ─── 4. Enqueue & Auto-Complete Helpers ───────────────────────────────────────

export async function enqueueUnshippedReprintRows(params: {
  workspaceUserId: string
  actorUserId?: string | null
  actorLabel?: string | null
  entries: Array<{
    originType: 'soldout_unshipped' | 'partial_cancel_remainder' | 'sabangnet_unshipped'
    orderId: string | null
    marketplaceId: string
    marketplaceOrderId: string
    discardedTrackingNumber: string
    orderedAt: Date | null
    recipientName?: string | null
    shippingAddress?: string | null
    items: UnshippedReprintQueueItemPayload[]
    memo?: string | null
    rawData?: Record<string, unknown>
  }>
}): Promise<string[]> {
  const now = new Date()
  const ids: string[] = []

  for (const entry of params.entries) {
    const normalizedTracking = normalizeTrackingNumber(entry.discardedTrackingNumber)
    if (!normalizedTracking) continue

    const [saved] = await db
      .insert(unshippedReprintQueue)
      .values({
        userId: params.workspaceUserId,
        status: 'awaiting_inbound_reprint',
        originType: entry.originType,
        orderId: entry.orderId && UUID_RE.test(entry.orderId) ? entry.orderId : null,
        marketplaceId: entry.marketplaceId,
        marketplaceOrderId: entry.marketplaceOrderId,
        discardedTrackingNumber: entry.discardedTrackingNumber,
        normalizedDiscardedTrackingNumber: normalizedTracking,
        orderedAt: entry.orderedAt,
        recalledAt: now,
        recalledBy: params.actorUserId ?? null,
        recalledByLabel: params.actorLabel ?? null,
        recipientName: entry.recipientName ?? null,
        shippingAddress: entry.shippingAddress ?? null,
        items: entry.items,
        memo: entry.memo ?? null,
        rawData: entry.rawData ?? {},
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          unshippedReprintQueue.userId,
          unshippedReprintQueue.normalizedDiscardedTrackingNumber,
          unshippedReprintQueue.marketplaceId,
          unshippedReprintQueue.marketplaceOrderId,
        ],
        set: {
          orderId:
            entry.orderId && UUID_RE.test(entry.orderId)
              ? entry.orderId
              : sql`${unshippedReprintQueue.orderId}`,
          items: entry.items.length > 0 ? entry.items : sql`${unshippedReprintQueue.items}`,
          recipientName: entry.recipientName ?? sql`${unshippedReprintQueue.recipientName}`,
          shippingAddress: entry.shippingAddress ?? sql`${unshippedReprintQueue.shippingAddress}`,
          memo: entry.memo ?? sql`${unshippedReprintQueue.memo}`,
          updatedAt: now,
        },
      })
      .returning({ id: unshippedReprintQueue.id })

    if (saved?.id) ids.push(saved.id)
  }

  return ids
}

export async function markReprintQueueCompletedForTracking(
  workspaceUserId: string,
  entries: Array<{ orderId: string; trackingNumber: string }>,
): Promise<number> {
  if (entries.length === 0) return 0
  const now = new Date()
  let updatedCount = 0

  try {
    for (const entry of entries) {
      if (!UUID_RE.test(entry.orderId)) continue
      const normNew = normalizeTrackingNumber(entry.trackingNumber)
      if (!normNew) continue

      const updated = await db
        .update(unshippedReprintQueue)
        .set({
          status: 'reprinted',
          newTrackingNumber: entry.trackingNumber,
          reprintedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(unshippedReprintQueue.userId, workspaceUserId),
            eq(unshippedReprintQueue.orderId, entry.orderId),
            inArray(unshippedReprintQueue.status, ['awaiting_inbound_reprint', 'ready_for_reprint']),
            ne(unshippedReprintQueue.normalizedDiscardedTrackingNumber, normNew),
          ),
        )
        .returning({ id: unshippedReprintQueue.id })

      updatedCount += updated.length
    }
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }

  return updatedCount
}

// ─── 5. Sabangnet `미발송장 보유중` Bulk Registration API ──────────────────────

export function parseUnshippedWaybillsPayload(
  rawBody: unknown,
):
  | {
      ok: true
      data: {
        dryRun: boolean
        reopenRecalled: boolean
        defaultAlreadyRecalled: boolean
        rawItems: Array<{ index: number; raw: Record<string, unknown> }>
      }
    }
  | { ok: false; error: string } {
  if (Array.isArray(rawBody)) {
    if (rawBody.length === 0) {
      return { ok: false, error: '등록할 미발송장 목록이 비어 있습니다.' }
    }
    const rawItems: Array<{ index: number; raw: Record<string, unknown> }> = []
    for (let i = 0; i < rawBody.length; i += 1) {
      const entry = rawBody[i]
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { ok: false, error: `items[${i}]는 JSON 객체여야 합니다.` }
      }
      rawItems.push({ index: i, raw: entry as Record<string, unknown> })
    }
    return {
      ok: true,
      data: {
        dryRun: false,
        reopenRecalled: false,
        defaultAlreadyRecalled: false,
        rawItems,
      },
    }
  }

  if (!rawBody || typeof rawBody !== 'object') {
    return { ok: false, error: '요청 본문은 JSON 객체 또는 배열이어야 합니다.' }
  }

  const obj = rawBody as Record<string, unknown>
  const dryRun = obj.dryRun === true
  const reopenRecalled = obj.reopenRecalled === true
  const defaultAlreadyRecalled = obj.alreadyRecalled === true

  const list = Array.isArray(obj.items)
    ? obj.items
    : Array.isArray(obj.waybills)
      ? obj.waybills
      : null

  const rawItems: Array<{ index: number; raw: Record<string, unknown> }> = []
  if (list) {
    if (list.length === 0) {
      return { ok: false, error: 'items 배열은 최소 1건 이상이어야 합니다.' }
    }
    if (list.length > 500) {
      return { ok: false, error: '요청당 최대 500건까지 등록할 수 있습니다.' }
    }
    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i]
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { ok: false, error: `items[${i}]는 JSON 객체여야 합니다.` }
      }
      rawItems.push({ index: i, raw: entry as Record<string, unknown> })
    }
  } else {
    rawItems.push({ index: 0, raw: obj })
  }

  return {
    ok: true,
    data: { dryRun, reopenRecalled, defaultAlreadyRecalled, rawItems },
  }
}

export async function upsertUnshippedWaybills(params: {
  workspaceUserId: string
  actorUserId?: string | null
  registeredBy: string
  allowedMarketplaces?: string[] | null
  dryRun: boolean
  reopenRecalled: boolean
  defaultAlreadyRecalled: boolean
  rawItems: Array<{ index: number; raw: Record<string, unknown> }>
}) {
  const now = new Date()
  const summary = {
    received: params.rawItems.length,
    inserted: 0,
    updated: 0,
    preservedRecalled: 0,
    enqueuedForReprint: 0,
    linkedOrders: 0,
    errors: 0,
  }
  const results: Array<{
    index: number
    trackingNumber: string | null
    normalizedTrackingNumber: string | null
    marketplaceId: string | null
    marketplaceOrderId: string | null
    status: string
    recallStatus: string | null
    reprintQueueId: string | null
    linkedOrderId: string | null
    message: string
  }> = []

  const allowedSet =
    params.allowedMarketplaces && params.allowedMarketplaces.length > 0
      ? new Set(params.allowedMarketplaces.map((m) => m.toLowerCase()))
      : null

  for (const { index, raw } of params.rawItems) {
    const trackingRaw = readFirstNonEmptyText(raw, [
      'trackingNumber',
      'tracking_number',
      'waybillNumber',
      '운송장번호',
    ])
    const normalizedTracking = trackingRaw ? normalizeTrackingNumber(trackingRaw) : ''
    if (!trackingRaw || !normalizedTracking) {
      summary.errors += 1
      results.push({
        index,
        trackingNumber: trackingRaw,
        normalizedTrackingNumber: null,
        marketplaceId: null,
        marketplaceOrderId: null,
        status: 'error',
        recallStatus: null,
        reprintQueueId: null,
        linkedOrderId: null,
        message: 'trackingNumber(운송장번호)가 필요합니다.',
      })
      continue
    }

    const rawMarket = readFirstNonEmptyText(raw, [
      'marketplace',
      'marketplaceId',
      'marketplace_id',
      'mall',
      '판매처',
    ])
    if (!rawMarket) {
      summary.errors += 1
      results.push({
        index,
        trackingNumber: trackingRaw,
        normalizedTrackingNumber: normalizedTracking,
        marketplaceId: null,
        marketplaceOrderId: null,
        status: 'error',
        recallStatus: null,
        reprintQueueId: null,
        linkedOrderId: null,
        message: 'marketplace(판매처)가 필요합니다.',
      })
      continue
    }

    const resolvedMarket = normalizeBotMarketplaceId(rawMarket)
    const marketplaceId = resolvedMarket ?? rawMarket.trim().toLowerCase()
    const marketplaceName = resolveMarketplaceDisplayName(marketplaceId, rawMarket)

    if (allowedSet && !allowedSet.has(marketplaceId.toLowerCase())) {
      summary.errors += 1
      results.push({
        index,
        trackingNumber: trackingRaw,
        normalizedTrackingNumber: normalizedTracking,
        marketplaceId,
        marketplaceOrderId: null,
        status: 'error',
        recallStatus: null,
        reprintQueueId: null,
        linkedOrderId: null,
        message: `토큰에 허용되지 않은 판매처(${marketplaceId})입니다.`,
      })
      continue
    }

    const marketplaceOrderId =
      readFirstNonEmptyText(raw, [
        'marketplaceOrderId',
        'marketplace_order_id',
        'orderNumber',
        'orderId',
        '주문번호',
      ])
      ?? `UNSHIPPED-${normalizedTracking}`
    const sku = readFirstNonEmptyText(raw, ['sku', 'productCode', 'product_code', '품목코드', 'SKU'])
    const productName =
      readFirstNonEmptyText(raw, ['productName', 'productSummary', 'product_name', '상품명'])
      ?? sku
      ?? '미발송 상품'
    const optionName = readFirstNonEmptyText(raw, ['optionName', 'optionText', 'option_name', '옵션'])
    const quantity = readPositiveInt(raw, ['quantity', 'qty', '수량'], 1)
    const recipientName = readFirstNonEmptyText(raw, ['recipientName', 'recipient_name', '수령인', '받는분'])
    const shippingAddress = readFirstNonEmptyText(raw, ['shippingAddress', 'shipping_address', 'address', '주소'])
    const memo =
      readFirstNonEmptyText(raw, ['memo', 'reason', 'note', '메모', '사유'])
      ?? '사방넷 미발송장 보유중 — 품절 미발송 회수·폐기 대상'
    const orderedAtRaw = readFirstNonEmptyText(raw, ['orderedAt', 'ordered_at', 'orderDate', '주문일시'])
    const orderedAtParsed = orderedAtRaw ? new Date(orderedAtRaw) : null
    const orderedAt =
      orderedAtParsed && !Number.isNaN(orderedAtParsed.getTime()) ? orderedAtParsed : null
    const alreadyRecalled =
      typeof raw.alreadyRecalled === 'boolean'
        ? raw.alreadyRecalled
        : params.defaultAlreadyRecalled

    // Auto-link SaaS order if present
    let linkedOrder: {
      id: string
      status: string
      orderedAt: Date | null
      recipientName: string | null
      shippingAddress: typeof orders.$inferSelect.shippingAddress
    } | null = null
    if (!marketplaceOrderId.startsWith('UNSHIPPED-')) {
      const [foundOrder] = await db
        .select({
          id: orders.id,
          status: orders.status,
          orderedAt: orders.orderedAt,
          recipientName: orders.recipientName,
          shippingAddress: orders.shippingAddress,
        })
        .from(orders)
        .where(
          and(
            eq(orders.userId, params.workspaceUserId),
            eq(orders.marketplaceId, marketplaceId),
            eq(orders.marketplaceOrderId, marketplaceOrderId),
          ),
        )
        .limit(1)
      if (foundOrder) {
        linkedOrder = foundOrder
        summary.linkedOrders += 1
      }
    }

    const [existingRecall] = await db
      .select()
      .from(cancelledWaybillRecalls)
      .where(
        and(
          eq(cancelledWaybillRecalls.userId, params.workspaceUserId),
          eq(cancelledWaybillRecalls.normalizedTrackingNumber, normalizedTracking),
        ),
      )
      .limit(1)

    if (params.dryRun) {
      results.push({
        index,
        trackingNumber: trackingRaw,
        normalizedTrackingNumber: normalizedTracking,
        marketplaceId,
        marketplaceOrderId,
        status: existingRecall ? 'would_update' : 'would_insert',
        recallStatus: alreadyRecalled ? 'recalled_and_discarded' : 'pending',
        reprintQueueId: null,
        linkedOrderId: linkedOrder?.id ?? null,
        message: 'dryRun 검증 통과',
      })
      continue
    }

    // Preserve already recalled_and_discarded unless reopenRecalled is explicitly requested
    const keepRecalled =
      !alreadyRecalled
      && existingRecall?.recallStatus === 'recalled_and_discarded'
      && !params.reopenRecalled

    const targetRecallStatus =
      alreadyRecalled || keepRecalled ? 'recalled_and_discarded' : 'pending'
    const targetBlockCode =
      targetRecallStatus === 'recalled_and_discarded'
        ? 'DISCARDED_WAYBILL_BLOCKED'
        : 'UNSHIPPED_HOLD_BLOCKED'

    const snapshot = {
      carrierName: 'CJ대한통운',
      recallType: 'soldout_unshipped',
      recallTypeLabel: '품절·미발송',
      isPartialCancelCombined: false,
      blockedOrders: [
        {
          orderId: linkedOrder?.id ?? `external:${normalizedTracking}`,
          marketplaceId,
          marketplaceName,
          marketplaceOrderId,
          recipientName: recipientName ?? linkedOrder?.recipientName ?? null,
          orderStatus: linkedOrder?.status ?? 'unshipped',
          marketplaceStatus: '미발송장 보유중',
          isHeld: true,
          blockCategory: 'soldout_unshipped',
          blockReason: memo,
          items: [
            {
              orderItemId: `external-item:${normalizedTracking}`,
              marketplaceItemId: null,
              productName,
              optionText: optionName,
              quantity,
              sku,
            },
          ],
        },
      ],
      remainingNormalOrders: [],
    }

    const resolvedRecipientName = recipientName ?? linkedOrder?.recipientName ?? null
    const resolvedShippingAddress =
      shippingAddress
      ?? (linkedOrder ? formatShippingAddress(linkedOrder.shippingAddress) || null : null)
    const resolvedRegisteredBy = params.registeredBy || 'bot'

    await db
      .insert(cancelledWaybillRecalls)
      .values({
        userId: params.workspaceUserId,
        normalizedTrackingNumber: normalizedTracking,
        trackingNumber: trackingRaw,
        recallStatus: targetRecallStatus,
        recallCategory: 'soldout_unshipped',
        cancelApprovalReady: false,
        discardedWaybillKind:
          targetRecallStatus === 'recalled_and_discarded' ? 'discarded_unshipped_waybill' : null,
        blockReasonCode: targetBlockCode,
        sourceType: 'sabangnet_unshipped',
        externalMarketplaceId: marketplaceId,
        externalMarketplaceOrderId: marketplaceOrderId,
        externalOrderId: linkedOrder?.id ?? null,
        externalSku: sku ?? null,
        externalProductName: productName,
        externalOptionName: optionName ?? null,
        externalQuantity: quantity > 0 ? quantity : 1,
        externalRecipientName: resolvedRecipientName,
        externalShippingAddress: resolvedShippingAddress,
        externalCancelStatus: 'soldout_unshipped',
        externalReason: memo ?? null,
        registeredBy: resolvedRegisteredBy,
        registeredAt: now,
        recalledAt: alreadyRecalled ? now : null,
        recalledBy: alreadyRecalled ? (params.actorUserId ?? null) : null,
        recalledByLabel: alreadyRecalled ? resolvedRegisteredBy : null,
        snapshot,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          cancelledWaybillRecalls.userId,
          cancelledWaybillRecalls.normalizedTrackingNumber,
        ],
        set: {
          trackingNumber: trackingRaw,
          recallStatus: keepRecalled ? existingRecall!.recallStatus : targetRecallStatus,
          recallCategory: 'soldout_unshipped',
          discardedWaybillKind:
            targetRecallStatus === 'recalled_and_discarded'
              ? 'discarded_unshipped_waybill'
              : sql`${cancelledWaybillRecalls.discardedWaybillKind}`,
          blockReasonCode: targetBlockCode,
          sourceType: 'sabangnet_unshipped',
          externalMarketplaceId: marketplaceId,
          externalMarketplaceOrderId: marketplaceOrderId,
          externalOrderId: linkedOrder?.id ?? sql`${cancelledWaybillRecalls.externalOrderId}`,
          externalSku: sku ?? sql`${cancelledWaybillRecalls.externalSku}`,
          externalProductName: productName,
          externalOptionName: optionName ?? null,
          externalQuantity: quantity > 0 ? quantity : 1,
          externalRecipientName: resolvedRecipientName,
          externalShippingAddress: resolvedShippingAddress,
          externalReason: memo ?? null,
          registeredBy: resolvedRegisteredBy,
          registeredAt: now,
          recalledAt: alreadyRecalled ? now : sql`${cancelledWaybillRecalls.recalledAt}`,
          recalledBy: alreadyRecalled
            ? (params.actorUserId ?? null)
            : sql`${cancelledWaybillRecalls.recalledBy}`,
          recalledByLabel: alreadyRecalled
            ? resolvedRegisteredBy
            : sql`${cancelledWaybillRecalls.recalledByLabel}`,
          snapshot,
          updatedAt: now,
        },
      })

    if (keepRecalled) summary.preservedRecalled += 1
    else if (existingRecall) summary.updated += 1
    else summary.inserted += 1

    let reprintQueueId: string | null = null
    if (alreadyRecalled) {
      // Detach old unshipped shipment row from SaaS order if linked and unshipped
      if (linkedOrder && !SHIPPED_STATUSES.has(linkedOrder.status)) {
        await db
          .delete(shipments)
          .where(
            and(
              eq(shipments.userId, params.workspaceUserId),
              eq(shipments.orderId, linkedOrder.id),
              eq(shipments.normalizedTrackingNumber, normalizedTracking),
              ne(shipments.uploadStatus, 'uploaded'),
              ne(shipments.uploadStatus, 'confirmed'),
            ),
          )
      }

      const expandedItems = linkedOrder
        ? (await expandOrderComponentsForReprint(params.workspaceUserId, [linkedOrder.id])).get(linkedOrder.id) ?? []
        : []
      const queueItems: UnshippedReprintQueueItemPayload[] =
        expandedItems.length > 0
          ? expandedItems
          : [{ sku, productName, optionName, quantity }]

      const [enqueuedId] = await enqueueUnshippedReprintRows({
        workspaceUserId: params.workspaceUserId,
        actorUserId: params.actorUserId,
        actorLabel: params.registeredBy,
        entries: [
          {
            originType: 'sabangnet_unshipped',
            orderId: linkedOrder?.id ?? null,
            marketplaceId,
            marketplaceOrderId,
            discardedTrackingNumber: trackingRaw,
            orderedAt: orderedAt ?? linkedOrder?.orderedAt ?? now,
            recipientName: resolvedRecipientName,
            shippingAddress: resolvedShippingAddress,
            items: queueItems,
            memo,
          },
        ],
      })
      reprintQueueId = enqueuedId ?? null
      if (reprintQueueId) summary.enqueuedForReprint += 1
    }

    results.push({
      index,
      trackingNumber: trackingRaw,
      normalizedTrackingNumber: normalizedTracking,
      marketplaceId,
      marketplaceOrderId,
      status: keepRecalled ? 'preserved_recalled' : existingRecall ? 'updated' : 'inserted',
      recallStatus: targetRecallStatus,
      reprintQueueId,
      linkedOrderId: linkedOrder?.id ?? null,
      message: alreadyRecalled
        ? '폐기 이력 기록 및 입고대기 재출력 큐 즉시 등록 완료'
        : keepRecalled
          ? '이미 회수·폐기 완료된 송장 상태 보존'
          : '품절·미발송 회수대기 등록 완료 (물류 차단 + 사무실 미회수 목록 반영)',
    })
  }

  return {
    ok: summary.errors === 0,
    dryRun: params.dryRun,
    summary,
    results,
  }
}

// ─── 6. FIFO Allocation & Reprint Queue View Builder ──────────────────────────

export function matchSupplyLinesForItem(
  item: UnshippedReprintQueueItemPayload,
  lines: readonly UnifiedInboundSupplyLine[],
): UnifiedInboundSupplyLine[] {
  const normSku = normalizeSkuKey(item.sku ?? item.productCode)
  if (normSku) {
    const bySku = lines.filter(
      (line) =>
        line.normalizedSku === normSku
        || normalizeSkuKey(line.productCode) === normSku
        || (item.barcode && normalizeSkuKey(line.barcode) === normalizeSkuKey(item.barcode)),
    )
    if (bySku.length > 0) return bySku
  }
  const normName = normalizeInboundMatchName(item.productName)
  if (normName && normName.length >= 2) {
    return lines.filter((line) => {
      // Never cross-match two different explicit SKUs (e.g. option 111723-0001 vs 111723-0002) by base name!
      if (normSku && line.normalizedSku && line.normalizedSku !== normSku) {
        return false
      }
      return (
        line.normalizedProductName === normName
        || (line.normalizedProductName.length >= 4 && line.normalizedProductName.includes(normName))
        || (normName.length >= 4 && normName.includes(line.normalizedProductName))
      )
    })
  }
  return []
}

export async function buildInboundReprintQueueView(
  workspaceUserId: string,
  options: { targetDate?: string | null; scheduleKey?: string | null; followupFilter?: 'pending' | 'all' } = {},
): Promise<InboundReprintQueueView> {
  const targetDate = normalizeIsoDate(options.targetDate ?? null) ?? getKstTodayDateString()
  const selectedScheduleKey = options.scheduleKey?.trim() || null

  const { schedules, supplyLines } = await loadUnifiedInboundSupply(workspaceUserId, targetDate)

  // Target supply lines (either the selected scheduleKey, or all schedules arriving on targetDate)
  const targetSupplyLines = selectedScheduleKey
    ? supplyLines.filter((line) => line.scheduleKey === selectedScheduleKey)
    : supplyLines.filter((line) => line.expectedDate === targetDate)

  // Future supply lines (arriving strictly after targetDate)
  const futureSupplyLines = supplyLines
    .filter((line) => line.expectedDate > targetDate)
    .sort((a, b) => a.expectedDate.localeCompare(b.expectedDate))

  const allQueueRows = await db
    .select()
    .from(unshippedReprintQueue)
    .where(eq(unshippedReprintQueue.userId, workspaceUserId))
    .orderBy(
      sql`${unshippedReprintQueue.orderedAt} ASC NULLS LAST`,
      asc(unshippedReprintQueue.recalledAt),
      asc(unshippedReprintQueue.createdAt),
      asc(unshippedReprintQueue.id),
    )

  const activeRows = allQueueRows.filter(
    (r) => r.status === 'awaiting_inbound_reprint' || r.status === 'ready_for_reprint',
  )
  const alreadyCancelledRows = allQueueRows.filter((r) => r.status === 'cancelled_excluded')
  const reprintedRows = allQueueRows
    .filter((r) => r.status === 'reprinted')
    .sort((a, b) => (b.reprintedAt?.getTime() ?? 0) - (a.reprintedAt?.getTime() ?? 0))
    .slice(0, 50)

  // Load linked SaaS orders (by orderId OR marketplaceId + marketplaceOrderId) to check cancel status & internalNo
  const linkedOrderIds = Array.from(
    new Set(activeRows.map((r) => r.orderId).filter((id): id is string => Boolean(id))),
  )
  const activeOrderNumbers = Array.from(
    new Set(activeRows.map((r) => r.marketplaceOrderId).filter(Boolean)),
  )

  const saasOrderRows =
    linkedOrderIds.length > 0 || activeOrderNumbers.length > 0
      ? await db
          .select({
            id: orders.id,
            internalNo: orders.internalNo,
            marketplaceId: orders.marketplaceId,
            marketplaceOrderId: orders.marketplaceOrderId,
            status: orders.status,
            isHeld: orders.isHeld,
            holdReason: orders.holdReason,
            marketplaceStatus: orders.marketplaceStatus,
            marketplaceCollectionStatus: orders.marketplaceCollectionStatus,
            orderedAt: orders.orderedAt,
            recipientName: orders.recipientName,
            shippingAddress: orders.shippingAddress,
          })
          .from(orders)
          .where(
            and(
              eq(orders.userId, workspaceUserId),
              or(
                linkedOrderIds.length > 0 ? inArray(orders.id, linkedOrderIds) : undefined,
                activeOrderNumbers.length > 0
                  ? inArray(orders.marketplaceOrderId, activeOrderNumbers)
                  : undefined,
              )!,
            ),
          )
      : []

  const orderById = new Map(saasOrderRows.map((o) => [o.id, o]))
  const orderByMktKey = new Map(
    saasOrderRows.map((o) => [`${o.marketplaceId}::${o.marketplaceOrderId}`, o]),
  )

  // Check active cancel claims for linked orders / marketplace orders
  const matchedOrderIds = saasOrderRows.map((o) => o.id)
  const activeCancelClaims =
    matchedOrderIds.length > 0 || activeOrderNumbers.length > 0
      ? await db
          .select({
            orderId: claims.orderId,
            marketplaceId: claims.marketplaceId,
            claimStatus: claims.claimStatus,
            reason: claims.reason,
            rawData: claims.rawData,
          })
          .from(claims)
          .where(
            and(
              eq(claims.userId, workspaceUserId),
              eq(claims.claimType, 'cancel'),
              sql`${claims.claimStatus} NOT IN ('rejected', 'withdrawn')`,
            ),
          )
      : []

  const cancelClaimByOrderId = new Map<string, string>()
  const cancelClaimByMktKey = new Map<string, string>()
  for (const cl of activeCancelClaims) {
    const label = cl.reason?.trim() || `취소 클레임(${cl.claimStatus})`
    if (cl.orderId) cancelClaimByOrderId.set(cl.orderId, label)
    const rawMktOrder =
      cl.rawData && typeof cl.rawData === 'object'
        ? String((cl.rawData as Record<string, unknown>).marketplaceOrderId ?? '').trim()
        : ''
    if (rawMktOrder) {
      cancelClaimByMktKey.set(`${cl.marketplaceId}::${rawMktOrder}`, label)
    }
  }

  // Also check if any external cancel recall record exists for the same marketplace order
  const recallRows = await db
    .select()
    .from(cancelledWaybillRecalls)
    .where(eq(cancelledWaybillRecalls.userId, workspaceUserId))

  const cancelRecallByMktKey = new Map<string, string>()
  const cancelApprovalReady: CancelApprovalReadyItem[] = []
  for (const rec of recallRows) {
    if (rec.recallCategory === 'cancel' || rec.recallCategory === 'partial_cancel') {
      if (rec.externalMarketplaceId && rec.externalMarketplaceOrderId) {
        cancelRecallByMktKey.set(
          `${rec.externalMarketplaceId}::${rec.externalMarketplaceOrderId}`,
          rec.externalReason ?? '취소송장 등록됨',
        )
      }
      if (rec.recallStatus === 'recalled_and_discarded' && rec.cancelApprovalReady) {
        const snap = (rec.snapshot ?? {}) as Record<string, unknown>
        const blockedList = Array.isArray(snap.blockedOrders)
          ? (snap.blockedOrders as Array<{
              marketplaceName?: string
              marketplaceOrderId?: string
              items?: Array<{ productName?: string; quantity?: number }>
            }>)
          : []
        const mktNames = Array.from(
          new Set(
            blockedList
              .map((o) => o.marketplaceName)
              .filter((v): v is string => Boolean(v)),
          ),
        )
        const orderNums = Array.from(
          new Set(
            blockedList
              .map((o) => o.marketplaceOrderId)
              .filter((v): v is string => Boolean(v)),
          ),
        )
        const prodSummary = blockedList
          .flatMap((o) => (o.items ?? []).map((it) => `${it.productName ?? ''} ×${it.quantity ?? 1}`))
          .filter(Boolean)
          .join(', ')
        const sabangnetCancelStatus =
          rec.sabangnetCancelStatus === 'completed'
          || rec.sabangnetCancelStatus === 'failed'
          || rec.sabangnetCancelStatus === 'not_applicable'
            ? rec.sabangnetCancelStatus
            : 'pending'
        const mallCancelStatus =
          rec.mallCancelStatus === 'completed'
          || rec.mallCancelStatus === 'failed'
          || rec.mallCancelStatus === 'not_applicable'
            ? rec.mallCancelStatus
            : 'pending'
        const cjCancelStatus =
          rec.cjCancelStatus === 'completed'
          || rec.cjCancelStatus === 'failed'
          || rec.cjCancelStatus === 'not_applicable'
            ? rec.cjCancelStatus
            : 'pending'

        if (options.followupFilter === 'pending') {
          const sabDone = sabangnetCancelStatus === 'completed' || sabangnetCancelStatus === 'not_applicable'
          const mallDone = mallCancelStatus === 'completed' || mallCancelStatus === 'not_applicable'
          if (sabDone && mallDone) continue
        }

        const sabErr = rec.sabangnetCancelError?.trim() || null
        const mallErr = rec.mallCancelError?.trim() || null
        const combinedFollowupError =
          rec.cancelFollowupError?.trim()
          || [sabErr, mallErr].filter(Boolean).join(' / ')
          || null

        cancelApprovalReady.push({
          trackingNumber: rec.trackingNumber,
          normalizedTrackingNumber: rec.normalizedTrackingNumber,
          recallCategory: rec.recallCategory,
          recalledAt: rec.recalledAt ? rec.recalledAt.toISOString() : null,
          recalledByLabel: rec.recalledByLabel ?? null,
          marketplaceNames:
            mktNames.length > 0
              ? mktNames
              : rec.externalMarketplaceId
                ? [resolveMarketplaceDisplayName(rec.externalMarketplaceId)]
                : [],
          orderNumbers:
            orderNums.length > 0
              ? orderNums
              : rec.externalMarketplaceOrderId
                ? [rec.externalMarketplaceOrderId]
                : [],
          productSummary: prodSummary || rec.externalProductName || '-',
          isPartialCancelCombined: rec.recallCategory === 'partial_cancel',
          sabangnetCancelStatus,
          sabangnetCancelledAt: rec.sabangnetCancelledAt ? rec.sabangnetCancelledAt.toISOString() : null,
          sabangnetCancelError: sabErr,
          mallCancelStatus,
          mallCancelApprovedAt: rec.mallCancelApprovedAt ? rec.mallCancelApprovedAt.toISOString() : null,
          mallCancelError: mallErr,
          cjCancelStatus,
          cjCancelledAt: rec.cjCancelledAt ? rec.cjCancelledAt.toISOString() : null,
          cancelFollowupError: combinedFollowupError,
          cancelFollowupNote: rec.cancelFollowupNote?.trim() || null,
        })
      }
    }
  }
  cancelApprovalReady.sort(
    (a, b) => (b.recalledAt ? new Date(b.recalledAt).getTime() : 0) - (a.recalledAt ? new Date(a.recalledAt).getTime() : 0),
  )

  // Expand components fresh for linked SaaS orders (in case mappings were updated)
  const freshExpandedByOrderId = await expandOrderComponentsForReprint(
    workspaceUserId,
    matchedOrderIds,
  )

  // Load current inventory stock ONLY for informational display (NEVER blocks allocation!)
  const allItemSkus = Array.from(
    new Set(
      [
        ...activeRows.flatMap((r) => (Array.isArray(r.items) ? r.items : [])),
        ...Array.from(freshExpandedByOrderId.values()).flat(),
      ]
        .map((it) => it.sku?.trim() ?? '')
        .filter(Boolean),
    ),
  )
  const currentInvBySku = new Map<string, number>()
  if (allItemSkus.length > 0) {
    try {
      const invRows = await db
        .select({
          sku: inventory.sku,
          stock: sql<number>`COALESCE(SUM(${inventory.availableStock}), 0)::int`,
        })
        .from(inventory)
        .where(and(eq(inventory.userId, workspaceUserId), inArray(inventory.sku, allItemSkus)))
        .groupBy(inventory.sku)
      for (const row of invRows) {
        currentInvBySku.set(normalizeSkuKey(row.sku), Number(row.stock))
      }
    } catch (error) {
      if (!isOptionalTableMissingError(error)) throw error
    }
  }

  // Mutable remaining pool for today's target supply lines (FIFO decremented!)
  const targetPool = targetSupplyLines.map((line) => ({
    line,
    remainingQty: line.expectedQty,
    allocatedQty: 0,
  }))

  const todayMatched: ReprintQueueEntryView[] = []
  const futureOrOverflow: ReprintQueueEntryView[] = []
  const unscheduled: ReprintQueueEntryView[] = []
  const cancelledExcluded: ReprintQueueEntryView[] = []
  const newlyCancelledIds: string[] = []
  const now = new Date()

  let fifoRankCounter = 0

  for (const row of activeRows) {
    const linkedOrder =
      (row.orderId ? orderById.get(row.orderId) : undefined)
      ?? orderByMktKey.get(`${row.marketplaceId}::${row.marketplaceOrderId}`)
    const mktKey = `${row.marketplaceId}::${row.marketplaceOrderId}`

    // Auto-exclude if cancelled while waiting in reprint queue!
    let cancelReason: string | null = null
    if (linkedOrder) {
      if (linkedOrder.status === 'cancelled') {
        cancelReason = '주문 상태 취소완료(cancelled)'
      } else if (linkedOrder.marketplaceCollectionStatus === 'cancelled') {
        cancelReason = '마켓 수집 상태 취소(cancelled)'
      } else if (linkedOrder.marketplaceStatus && CANCEL_TEXT_RE.test(linkedOrder.marketplaceStatus)) {
        cancelReason = `마켓 상태 취소계열(${linkedOrder.marketplaceStatus})`
      } else if (cancelClaimByOrderId.has(linkedOrder.id)) {
        cancelReason = cancelClaimByOrderId.get(linkedOrder.id)!
      }
    }
    if (!cancelReason && cancelClaimByMktKey.has(mktKey)) {
      cancelReason = cancelClaimByMktKey.get(mktKey)!
    }
    if (!cancelReason && cancelRecallByMktKey.has(mktKey)) {
      cancelReason = cancelRecallByMktKey.get(mktKey)!
    }

    const rawItems: UnshippedReprintQueueItemPayload[] =
      (linkedOrder && (freshExpandedByOrderId.get(linkedOrder.id)?.length ?? 0) > 0
        ? freshExpandedByOrderId.get(linkedOrder.id)!
        : Array.isArray(row.items)
          ? row.items
          : [])

    const marketplaceName = resolveMarketplaceDisplayName(row.marketplaceId)
    const baseView = {
      id: row.id,
      originType: row.originType as ReprintQueueEntryView['originType'],
      orderId: linkedOrder?.id ?? row.orderId ?? null,
      internalNo: linkedOrder?.internalNo ?? null,
      isExternalOnly: !(linkedOrder?.id ?? row.orderId),
      marketplaceId: row.marketplaceId,
      marketplaceName,
      marketplaceOrderId: row.marketplaceOrderId,
      discardedTrackingNumber: row.discardedTrackingNumber,
      normalizedDiscardedTrackingNumber: row.normalizedDiscardedTrackingNumber,
      newTrackingNumber: row.newTrackingNumber ?? null,
      orderedAt: (linkedOrder?.orderedAt ?? row.orderedAt)?.toISOString() ?? null,
      recalledAt: row.recalledAt.toISOString(),
      recalledByLabel: row.recalledByLabel ?? null,
      readyAt: row.readyAt ? row.readyAt.toISOString() : null,
      reprintedAt: row.reprintedAt ? row.reprintedAt.toISOString() : null,
      recipientName: row.recipientName ?? linkedOrder?.recipientName ?? null,
      shippingAddress:
        row.shippingAddress
        ?? (linkedOrder ? formatShippingAddress(linkedOrder.shippingAddress) : null),
      memo: row.memo ?? null,
    }

    if (cancelReason) {
      newlyCancelledIds.push(row.id)
      cancelledExcluded.push({
        ...baseView,
        status: 'cancelled_excluded',
        bucket: 'cancelled_excluded',
        fifoRank: null,
        cancelledExcludedAt: now.toISOString(),
        items: rawItems.map((it) => ({
          sku: it.sku,
          productName: it.productName,
          optionName: it.optionName ?? null,
          quantity: it.quantity,
          matchedTodayQty: 0,
          shortageTodayQty: it.quantity,
          matchedSourceLabel: null,
          matchedScheduleTitle: null,
          nextExpectedDate: null,
          nextScheduleTitle: null,
          nextSourceLabel: null,
          currentInventoryStock: it.sku ? (currentInvBySku.get(normalizeSkuKey(it.sku)) ?? 0) : 0,
        })),
        allocationSummary: `대기 중 취소 자동 제외 (${cancelReason})`,
        matchedSources: [],
        matchedSchedules: [],
        nextExpectedDate: null,
        nextScheduleTitle: null,
        cancelExcludeReason: cancelReason,
      })
      continue
    }

    // ── Atomic FIFO availability check across ALL items in this order ──
    fifoRankCounter += 1
    const tentativeDeductions: Array<{ poolIdx: number; qty: number }> = []
    const simulatedRemaining = targetPool.map((p) => p.remainingQty)

    let allItemsSatisfiedToday = rawItems.length > 0
    let anyItemMatchedToday = false
    let anyItemHasTodayOrFutureSchedule = false
    let allMissingItemsHaveSchedule = true

    const itemDetails: ReprintQueueItemAllocationDetail[] = []
    const matchedSourcesSet = new Set<string>()
    const matchedSchedulesSet = new Set<string>()
    let earliestNextDate: string | null = null
    let earliestNextTitle: string | null = null

    for (const item of rawItems) {
      const needQty = Math.max(1, item.quantity)
      let remainingNeed = needQty
      let matchedTodayQty = 0
      let matchedSourceLabel: string | null = null
      let matchedScheduleTitle: string | null = null
      const matchedBoxes: Array<{ boxNo: string | null; qty: number }> = []
      const matchedPallets = new Set<string>()
      let matchedLocation: string | null = null
      const currentInventoryStock = item.sku ? (currentInvBySku.get(normalizeSkuKey(item.sku)) ?? 0) : 0

      const matchingTodayLines = matchSupplyLinesForItem(item, targetSupplyLines)
      const matchingPoolIndices = targetPool
        .map((p, idx) => ({ p, idx }))
        .filter(({ p }) => matchingTodayLines.includes(p.line))

      for (const { p, idx } of matchingPoolIndices) {
        if (remainingNeed <= 0) break
        const avail = simulatedRemaining[idx]
        if (avail <= 0) continue
        const take = Math.min(avail, remainingNeed)
        simulatedRemaining[idx] -= take
        remainingNeed -= take
        matchedTodayQty += take
        tentativeDeductions.push({ poolIdx: idx, qty: take })
        if (!matchedSourceLabel) matchedSourceLabel = p.line.sourceLabel
        if (!matchedScheduleTitle) matchedScheduleTitle = p.line.title
        if (p.line.boxNo) matchedBoxes.push({ boxNo: p.line.boxNo, qty: take })
        if (p.line.palletTag) matchedPallets.add(p.line.palletTag)
        if (!matchedLocation && p.line.location) matchedLocation = p.line.location
        matchedSourcesSet.add(p.line.sourceLabel)
        matchedSchedulesSet.add(p.line.title)
      }

      if (matchedTodayQty > 0) {
        anyItemMatchedToday = true
      }

      // Companion normal item inside a multi-item combined order:
      // If NOT on today's inbound schedule (or still short) but existing warehouse shelf stock covers it,
      // allow the combined order to ship today with "창고 선반 동반 피킹"!
      const satisfiedByWarehouseStock =
        remainingNeed > 0 && rawItems.length > 1 && currentInventoryStock >= remainingNeed

      // Check future schedules for any shortage (or overflow from today)
      const matchingFutureLines = matchSupplyLinesForItem(item, futureSupplyLines)
      const nextFuture = matchingFutureLines[0] ?? null
      const hadTodayScheduleAtAll = matchingTodayLines.length > 0

      if (remainingNeed > 0 && !satisfiedByWarehouseStock) {
        allItemsSatisfiedToday = false
        if (nextFuture || hadTodayScheduleAtAll) {
          anyItemHasTodayOrFutureSchedule = true
          if (nextFuture) {
            if (!earliestNextDate || nextFuture.expectedDate < earliestNextDate) {
              earliestNextDate = nextFuture.expectedDate
              earliestNextTitle = nextFuture.title
            }
          }
        } else {
          allMissingItemsHaveSchedule = false
        }
      }

      itemDetails.push({
        sku: item.sku,
        productName: item.productName,
        optionName: item.optionName ?? null,
        quantity: needQty,
        matchedTodayQty,
        shortageTodayQty: satisfiedByWarehouseStock ? 0 : remainingNeed,
        satisfiedByWarehouseStock,
        matchedBoxNo: mergeBoxNoSegments(matchedBoxes),
        matchedPalletTag: matchedPallets.size > 0 ? Array.from(matchedPallets).join(', ') : null,
        matchedLocation,
        matchedSourceLabel,
        matchedScheduleTitle,
        nextExpectedDate: nextFuture?.expectedDate ?? null,
        nextScheduleTitle: nextFuture?.title ?? null,
        nextSourceLabel: nextFuture?.sourceLabel ?? null,
        currentInventoryStock,
      })
    }

    if (allItemsSatisfiedToday && anyItemMatchedToday) {
      // Commit FIFO deductions to targetPool!
      for (const ded of tentativeDeductions) {
        targetPool[ded.poolIdx].remainingQty -= ded.qty
        targetPool[ded.poolIdx].allocatedQty += ded.qty
      }
      todayMatched.push({
        ...baseView,
        status: row.status as ReprintQueueEntryView['status'],
        bucket: 'today_matched',
        fifoRank: fifoRankCounter,
        cancelledExcludedAt: null,
        items: itemDetails,
        allocationSummary: `당일 입고 배정 가능 (${Array.from(matchedSourcesSet).join(' · ')})`,
        matchedSources: Array.from(matchedSourcesSet),
        matchedSchedules: Array.from(matchedSchedulesSet),
        nextExpectedDate: targetDate,
        nextScheduleTitle: Array.from(matchedSchedulesSet)[0] ?? null,
        cancelExcludeReason: null,
      })
    } else if (anyItemHasTodayOrFutureSchedule && allMissingItemsHaveSchedule) {
      const overflowReason = earliestNextDate
        ? `추후 입고예정 ${earliestNextDate}${earliestNextTitle ? ` (${earliestNextTitle})` : ''}`
        : '당일 입고수량 선입선출 소진 — 다음 항차 대기'
      futureOrOverflow.push({
        ...baseView,
        status: row.status as ReprintQueueEntryView['status'],
        bucket: 'future_or_overflow',
        fifoRank: fifoRankCounter,
        cancelledExcludedAt: null,
        items: itemDetails,
        allocationSummary: overflowReason,
        matchedSources: Array.from(matchedSourcesSet),
        matchedSchedules: Array.from(matchedSchedulesSet),
        nextExpectedDate: earliestNextDate,
        nextScheduleTitle: earliestNextTitle,
        cancelExcludeReason: null,
      })
    } else {
      const missingSkus = itemDetails
        .filter((it) => it.shortageTodayQty > 0 && !it.nextExpectedDate)
        .map((it) => it.sku || it.productName)
      unscheduled.push({
        ...baseView,
        status: row.status as ReprintQueueEntryView['status'],
        bucket: 'unscheduled',
        fifoRank: fifoRankCounter,
        cancelledExcludedAt: null,
        items: itemDetails,
        allocationSummary: `입고일정 미확인 (${missingSkus.join(', ')})`,
        matchedSources: Array.from(matchedSourcesSet),
        matchedSchedules: Array.from(matchedSchedulesSet),
        nextExpectedDate: earliestNextDate,
        nextScheduleTitle: earliestNextTitle,
        cancelExcludeReason: null,
      })
    }
  }

  // Persist newly detected cancelled_excluded rows so future queries & audits see them cleanly
  if (newlyCancelledIds.length > 0) {
    await db
      .update(unshippedReprintQueue)
      .set({
        status: 'cancelled_excluded',
        cancelledExcludedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(unshippedReprintQueue.userId, workspaceUserId),
          inArray(unshippedReprintQueue.id, newlyCancelledIds),
        ),
      )
  }

  // Include previously cancelled_excluded rows (recent 30)
  for (const row of alreadyCancelledRows.slice(0, 30)) {
    const rawItems = Array.isArray(row.items) ? row.items : []
    cancelledExcluded.push({
      id: row.id,
      status: 'cancelled_excluded',
      originType: row.originType as ReprintQueueEntryView['originType'],
      bucket: 'cancelled_excluded',
      fifoRank: null,
      orderId: row.orderId ?? null,
      internalNo: null,
      isExternalOnly: !row.orderId,
      marketplaceId: row.marketplaceId,
      marketplaceName: resolveMarketplaceDisplayName(row.marketplaceId),
      marketplaceOrderId: row.marketplaceOrderId,
      discardedTrackingNumber: row.discardedTrackingNumber,
      normalizedDiscardedTrackingNumber: row.normalizedDiscardedTrackingNumber,
      newTrackingNumber: row.newTrackingNumber ?? null,
      orderedAt: row.orderedAt ? row.orderedAt.toISOString() : null,
      recalledAt: row.recalledAt.toISOString(),
      recalledByLabel: row.recalledByLabel ?? null,
      readyAt: row.readyAt ? row.readyAt.toISOString() : null,
      reprintedAt: null,
      cancelledExcludedAt: row.cancelledExcludedAt ? row.cancelledExcludedAt.toISOString() : null,
      recipientName: row.recipientName ?? null,
      shippingAddress: row.shippingAddress ?? null,
      memo: row.memo ?? null,
      items: rawItems.map((it) => ({
        sku: it.sku,
        productName: it.productName,
        optionName: it.optionName ?? null,
        quantity: it.quantity,
        matchedTodayQty: 0,
        shortageTodayQty: it.quantity,
        matchedSourceLabel: null,
        matchedScheduleTitle: null,
        nextExpectedDate: null,
        nextScheduleTitle: null,
        nextSourceLabel: null,
        currentInventoryStock: 0,
      })),
      allocationSummary: '대기 중 취소 자동 제외',
      matchedSources: [],
      matchedSchedules: [],
      nextExpectedDate: null,
      nextScheduleTitle: null,
      cancelExcludeReason: '대기 중 취소 상태 확인됨',
    })
  }

  const reprintedViews: ReprintQueueEntryView[] = reprintedRows.map((row) => ({
    id: row.id,
    status: 'reprinted',
    originType: row.originType as ReprintQueueEntryView['originType'],
    bucket: 'reprinted',
    fifoRank: null,
    orderId: row.orderId ?? null,
    internalNo: null,
    isExternalOnly: !row.orderId,
    marketplaceId: row.marketplaceId,
    marketplaceName: resolveMarketplaceDisplayName(row.marketplaceId),
    marketplaceOrderId: row.marketplaceOrderId,
    discardedTrackingNumber: row.discardedTrackingNumber,
    normalizedDiscardedTrackingNumber: row.normalizedDiscardedTrackingNumber,
    newTrackingNumber: row.newTrackingNumber ?? null,
    orderedAt: row.orderedAt ? row.orderedAt.toISOString() : null,
    recalledAt: row.recalledAt.toISOString(),
    recalledByLabel: row.recalledByLabel ?? null,
    readyAt: row.readyAt ? row.readyAt.toISOString() : null,
    reprintedAt: row.reprintedAt ? row.reprintedAt.toISOString() : null,
    cancelledExcludedAt: null,
    recipientName: row.recipientName ?? null,
    shippingAddress: row.shippingAddress ?? null,
    memo: row.memo ?? null,
    items: (Array.isArray(row.items) ? row.items : []).map((it) => ({
      sku: it.sku,
      productName: it.productName,
      optionName: it.optionName ?? null,
      quantity: it.quantity,
      matchedTodayQty: it.quantity,
      shortageTodayQty: 0,
      matchedSourceLabel: null,
      matchedScheduleTitle: null,
      nextExpectedDate: null,
      nextScheduleTitle: null,
      nextSourceLabel: null,
      currentInventoryStock: 0,
    })),
    allocationSummary: row.newTrackingNumber
      ? `새 송장 발번 완료 (${row.newTrackingNumber})`
      : '재출력 완료',
    matchedSources: [],
    matchedSchedules: [],
    nextExpectedDate: null,
    nextScheduleTitle: null,
    cancelExcludeReason: null,
  }))

  const todaySupplyBySku = targetPool.map((p) => ({
    sku: p.line.sku ?? p.line.productName,
    productName: p.line.productName,
    optionName: p.line.optionName,
    expectedQty: p.line.expectedQty,
    allocatedQty: p.allocatedQty,
    remainingQty: p.remainingQty,
    boxNo: p.line.boxNo,
    palletTag: p.line.palletTag,
    location: p.line.location,
    sourceLabel: p.line.sourceLabel,
    scheduleTitle: p.line.title,
    expectedDate: p.line.expectedDate,
  }))

  return {
    targetDate,
    selectedScheduleKey,
    counts: {
      todayMatched: todayMatched.length,
      futureOrOverflow: futureOrOverflow.length,
      unscheduled: unscheduled.length,
      cancelledExcluded: cancelledExcluded.length,
      reprinted: reprintedViews.length,
      cancelApprovalReady: cancelApprovalReady.length,
      totalActiveAwaiting: todayMatched.length + futureOrOverflow.length + unscheduled.length,
    },
    todayMatched,
    futureOrOverflow,
    unscheduled,
    cancelledExcluded,
    reprinted: reprintedViews,
    cancelApprovalReady,
    schedules,
    todaySupplyBySku,
  }
}

// ─── 7. Zero-Stock Inbound Reprint CJ Excel Generator ─────────────────────────

function formatCjDeliveryMessage(internalNo?: string | null, deliveryMessage?: string | null): string {
  const code = internalNo?.trim() ?? ''
  const msg = deliveryMessage?.trim() ?? ''
  if (code) return msg ? `[${code}]${msg}` : `[${code}]`
  return msg
}

function resolveRecipientSecondaryPhone(order: {
  recipientPhone?: string | null
  recipientPhone2?: string | null
  buyerPhone?: string | null
  buyerPhone2?: string | null
}): string {
  const recPrimary = primaryPhone(order.recipientPhone2, order.recipientPhone)
  const recSecondary = secondaryPhone(order.recipientPhone2, order.recipientPhone)
  if (recSecondary) return recSecondary
  const buyerDistinct = extractPhoneNumbers(order.buyerPhone2, order.buyerPhone).find(
    (phone) => phone !== recPrimary,
  )
  return buyerDistinct ?? recPrimary
}

export async function generateInboundReprintCjWorkbook(params: {
  workspaceUserId: string
  queueIds?: string[]
  orderIds?: string[]
}): Promise<{
  buffer: Buffer
  includedOrderIds: string[]
  externalRowCount: number
  excluded: Array<{ id: string; reason: string }>
}> {
  const queueIds = Array.from(new Set((params.queueIds ?? []).filter((id) => UUID_RE.test(id))))
  const explicitOrderIds = Array.from(new Set((params.orderIds ?? []).filter((id) => UUID_RE.test(id))))

  const queueRows =
    queueIds.length > 0
      ? await db
          .select()
          .from(unshippedReprintQueue)
          .where(
            and(
              eq(unshippedReprintQueue.userId, params.workspaceUserId),
              inArray(unshippedReprintQueue.id, queueIds),
            ),
          )
      : []

  const allOrderIds = Array.from(
    new Set([
      ...explicitOrderIds,
      ...queueRows.map((r) => r.orderId).filter((id): id is string => Boolean(id && UUID_RE.test(id))),
    ]),
  )
  const externalOnlyQueueRows = queueRows.filter((r) => !r.orderId)

  const excluded: Array<{ id: string; reason: string }> = []
  const cjRows: CjOrderRow[] = []
  const includedOrderIds: string[] = []

  if (allOrderIds.length > 0) {
    const selectedOrders = await db
      .select()
      .from(orders)
      .where(and(eq(orders.userId, params.workspaceUserId), inArray(orders.id, allOrderIds)))

    const activeClaims = await db
      .select({ orderId: claims.orderId, claimStatus: claims.claimStatus })
      .from(claims)
      .where(
        and(
          eq(claims.userId, params.workspaceUserId),
          eq(claims.claimType, 'cancel'),
          inArray(claims.orderId, allOrderIds),
          sql`${claims.claimStatus} NOT IN ('rejected', 'withdrawn')`,
        ),
      )
    const cancelledClaimOrderIds = new Set(
      activeClaims.map((c) => c.orderId).filter((id): id is string => Boolean(id)),
    )

    const orderItemRows = await db
      .select()
      .from(orderItems)
      .where(inArray(orderItems.orderId, allOrderIds))

    const itemsByOrderId = new Map<string, typeof orderItemRows>()
    for (const item of orderItemRows) {
      const list = itemsByOrderId.get(item.orderId) ?? []
      list.push(item)
      itemsByOrderId.set(item.orderId, list)
    }

    // Load optional CJ template/company/business/memo/mapping metadata safely
    let senderPhone = ''
    let senderAddress = ''
    let companyName = ''
    let defaultAdminMemo = ''
    try {
      const [setting] = await db
        .select()
        .from(companySettings)
        .where(eq(companySettings.userId, params.workspaceUserId))
        .limit(1)
      if (setting) {
        senderPhone = setting.phone?.trim() ?? ''
        senderAddress = setting.address?.trim() ?? ''
        companyName = setting.companyName?.trim() ?? ''
      }
    } catch (error) {
      if (!isOptionalTableMissingError(error)) throw error
    }

    try {
      const templates = await db
        .select({
          carrierId: carrierTemplates.carrierId,
          name: carrierTemplates.name,
          columns: carrierTemplates.columns,
        })
        .from(carrierTemplates)
        .where(eq(carrierTemplates.userId, params.workspaceUserId))
      const cjTemplate =
        templates.find((t) => t.carrierId === 'cj')
        ?? templates.find((t) => /cj|대한통운/i.test(t.name))
      if (cjTemplate && Array.isArray(cjTemplate.columns)) {
        for (const col of cjTemplate.columns) {
          if (!col || typeof col !== 'object') continue
          const c = col as { field?: unknown; fixedValue?: unknown }
          const fixed = typeof c.fixedValue === 'string' ? c.fixedValue.trim() : ''
          if (!fixed) continue
          if (c.field === 'senderPhone' && !senderPhone) senderPhone = fixed
          if (c.field === 'senderAddress' && !senderAddress) senderAddress = fixed
          if (c.field === 'adminMemo' && !defaultAdminMemo) defaultAdminMemo = fixed
        }
      }
    } catch (error) {
      if (!isOptionalTableMissingError(error)) throw error
    }

    const businessNameByMarketplace = new Map<string, string>()
    try {
      const bizRows = await db
        .select({
          marketplaceId: marketplaceBusinessSettings.marketplaceId,
          systemMarketplaceName: marketplaceBusinessSettings.systemMarketplaceName,
        })
        .from(marketplaceBusinessSettings)
        .where(eq(marketplaceBusinessSettings.userId, params.workspaceUserId))
      for (const row of bizRows) {
        if (row.systemMarketplaceName?.trim()) {
          businessNameByMarketplace.set(row.marketplaceId, row.systemMarketplaceName.trim())
        }
      }
    } catch (error) {
      if (!isOptionalTableMissingError(error)) throw error
    }

    const connNameById = new Map<string, string>()
    const connIds = Array.from(
      new Set(selectedOrders.map((o) => o.connectionId).filter((id): id is string => Boolean(id))),
    )
    if (connIds.length > 0) {
      try {
        const connRows = await db
          .select({
            id: marketplaceConnections.id,
            displayName: marketplaceConnections.displayName,
            metadata: marketplaceConnections.metadata,
          })
          .from(marketplaceConnections)
          .where(inArray(marketplaceConnections.id, connIds))
        for (const c of connRows) {
          const sys =
            c.metadata && typeof c.metadata === 'object' && typeof c.metadata.systemMarketplaceName === 'string'
              ? c.metadata.systemMarketplaceName.trim()
              : ''
          connNameById.set(c.id, sys || c.displayName)
        }
      } catch (error) {
        if (!isOptionalTableMissingError(error)) throw error
      }
    }

    const adminMemoByOrderId = new Map<string, string>()
    try {
      const memoRows = await db
        .select({ orderId: orderMemos.orderId, content: orderMemos.content })
        .from(orderMemos)
        .where(inArray(orderMemos.orderId, allOrderIds))
      for (const m of memoRows) {
        const text = m.content?.trim()
        if (!text) continue
        const prev = adminMemoByOrderId.get(m.orderId)
        adminMemoByOrderId.set(m.orderId, prev ? `${prev} / ${text}` : text)
      }
    } catch (error) {
      if (!isOptionalTableMissingError(error)) throw error
    }

    // Load legacy mapping_components + inventory/product metadata (picking location / names)
    const mappingCodeIds = Array.from(
      new Set(
        orderItemRows
          .filter((it) => it.lockedMappingCodeId && !it.lockedComponents)
          .map((it) => it.lockedMappingCodeId!),
      ),
    )
    const componentsByMappingCodeId = new Map<string, LegacyCjComponentRule[]>()
    if (mappingCodeIds.length > 0) {
      try {
        const compRows = await db
          .select({
            mappingCodeId: mappingComponents.mappingCodeId,
            sku: mappingComponents.sku,
            quantity: mappingComponents.quantity,
          })
          .from(mappingComponents)
          .innerJoin(mappingCodes, eq(mappingCodes.id, mappingComponents.mappingCodeId))
          .where(inArray(mappingComponents.mappingCodeId, mappingCodeIds))
        for (const r of compRows) {
          const list = componentsByMappingCodeId.get(r.mappingCodeId) ?? []
          list.push({ sku: r.sku, quantity: r.quantity })
          componentsByMappingCodeId.set(r.mappingCodeId, list)
        }
      } catch (error) {
        if (!isOptionalTableMissingError(error)) throw error
      }
    }

    const allSkus = new Set<string>()
    for (const item of orderItemRows) {
      if (item.lockedComponents) {
        const snap = parseLockedComponents(item.lockedComponents)
        for (const c of snap?.components ?? []) {
          if (c.sku.trim()) allSkus.add(c.sku.trim())
        }
      }
      if (item.lockedSku?.trim()) allSkus.add(item.lockedSku.trim())
      if (item.sku?.trim()) allSkus.add(item.sku.trim())
    }
    const skuMeta = new Map<string, LegacyCjSkuMeta>()
    if (allSkus.size > 0) {
      const skuList = Array.from(allSkus)
      try {
        const invRows = await db
          .select({
            sku: inventory.sku,
            sectorCode: sql<string | null>`MAX(NULLIF(TRIM(${inventory.sectorCode}), ''))`,
            productName: sql<string | null>`MAX(NULLIF(TRIM(${inventory.productName}), ''))`,
            optionName: sql<string | null>`MAX(NULLIF(TRIM(${inventory.optionName}), ''))`,
          })
          .from(inventory)
          .where(and(eq(inventory.userId, params.workspaceUserId), inArray(inventory.sku, skuList)))
          .groupBy(inventory.sku)
        for (const inv of invRows) {
          skuMeta.set(inv.sku, {
            productName: inv.productName,
            optionName: inv.optionName,
            pickingLocation: inv.sectorCode,
          })
        }
      } catch (error) {
        if (!isOptionalTableMissingError(error)) throw error
      }
      try {
        const prodRows = await db
          .select({ sku: products.internalSku, name: products.name })
          .from(products)
          .where(and(eq(products.userId, params.workspaceUserId), inArray(products.internalSku, skuList)))
        for (const prod of prodRows) {
          const prev = skuMeta.get(prod.sku)
          skuMeta.set(prod.sku, {
            productName: prev?.productName ?? prod.name,
            optionName: prev?.optionName ?? null,
            pickingLocation: prev?.pickingLocation ?? null,
          })
        }
      } catch (error) {
        if (!isOptionalTableMissingError(error)) throw error
      }
    }

    for (const order of selectedOrders) {
      // Safety guard: NEVER export cancelled or cancel-claimed orders!
      if (
        order.status === 'cancelled'
        || order.marketplaceCollectionStatus === 'cancelled'
        || (order.marketplaceStatus && CANCEL_TEXT_RE.test(order.marketplaceStatus))
        || cancelledClaimOrderIds.has(order.id)
      ) {
        excluded.push({ id: order.id, reason: '취소 또는 취소요청 주문은 재출력에서 자동 제외됩니다.' })
        continue
      }

      const itemsForOrder = itemsByOrderId.get(order.id) ?? []
      if (itemsForOrder.length === 0) {
        excluded.push({ id: order.id, reason: '주문 품목 정보가 없습니다.' })
        continue
      }

      const senderName =
        (order.connectionId ? connNameById.get(order.connectionId) : undefined)
        ?? businessNameByMarketplace.get(order.marketplaceId)
        ?? resolveMarketplaceDisplayName(order.marketplaceId)
        ?? companyName

      const baseRow = {
        orderId: order.id,
        marketplaceOrderId: order.marketplaceOrderId,
        recipientName: order.recipientName ?? '',
        recipientPhone: primaryPhone(order.recipientPhone2, order.recipientPhone),
        recipientPhone2: resolveRecipientSecondaryPhone(order),
        recipientAddress: formatShippingAddress(order.shippingAddress),
        deliveryMessage: formatCjDeliveryMessage(order.internalNo, order.deliveryMessage),
        senderName,
        senderPhone,
        senderAddress,
        adminMemo: adminMemoByOrderId.get(order.id) || defaultAdminMemo || '',
      }

      let expanded: CjOrderRow[] = []
      const hasLockedItems = itemsForOrder.some((it) => Boolean(it.lockedAt))
      if (hasLockedItems) {
        try {
          expanded = expandCjLockedItems(baseRow, itemsForOrder, {
            componentsByMappingCodeId,
            skuMeta,
          })
        } catch {
          expanded = []
        }
      }

      // Fallback when order items have SKU mapped (or lockedSku) even without lockedAt
      if (expanded.length === 0) {
        const fallbackRows: CjOrderRow[] = []
        let missingSku = false
        for (const item of itemsForOrder) {
          const resolvedSku = (item.lockedSku ?? item.sku ?? '').trim()
          if (!resolvedSku) {
            missingSku = true
            break
          }
          const meta = skuMeta.get(resolvedSku)
          fallbackRows.push({
            ...baseRow,
            productName: meta?.productName ?? item.lockedProductName ?? item.productName,
            optionText: meta?.optionName ?? item.lockedOptionName ?? item.optionText ?? undefined,
            quantity: Math.max(1, (item.lockedQuantity ?? item.quantity) * Math.max(1, item.skuMultiplier ?? 1)),
            internalSku: resolvedSku,
            marketplaceItemId: item.marketplaceItemId ?? undefined,
            originalProductName: item.productName,
            pickingLocation: meta?.pickingLocation ?? undefined,
          })
        }
        if (missingSku || fallbackRows.length === 0) {
          excluded.push({ id: order.id, reason: '미매핑 주문입니다. SKU 매핑 후 재출력할 수 있습니다.' })
          continue
        }
        expanded = fallbackRows
      }

      cjRows.push(...expanded)
      includedOrderIds.push(order.id)
    }
  }

  if (cjRows.length === 0 && externalOnlyQueueRows.length === 0) {
    throw new Error(
      excluded[0]?.reason ?? '재출력 엑셀을 생성할 수 있는 대상 주문이 없습니다.',
    )
  }

  let wb: ExcelJS.Workbook
  if (cjRows.length > 0) {
    // CRITICAL: Pass an EMPTY soldOutBySku map so ZERO inbound-allocated reprint orders
    // get excluded or pushed to the `품절` sheet even when /inventory available_stock = 0!
    const rawBuffer = await generateCjReviewDraft(cjRows, new Map())
    wb = new ExcelJS.Workbook()
    await wb.xlsx.load(rawBuffer as unknown as ExcelJS.Buffer)
  } else {
    wb = new ExcelJS.Workbook()
  }

  if (externalOnlyQueueRows.length > 0) {
    const extSheet = wb.addWorksheet('사방넷 외부 재출력')
    extSheet.columns = [
      { header: '판매처', key: 'marketplace', width: 16 },
      { header: '주문번호', key: 'orderId', width: 24 },
      { header: '폐기 구송장번호', key: 'oldTracking', width: 18 },
      { header: 'SKU', key: 'sku', width: 16 },
      { header: '상품명', key: 'productName', width: 32 },
      { header: '옵션', key: 'optionName', width: 18 },
      { header: '수량', key: 'quantity', width: 8 },
      { header: '수령인', key: 'recipientName', width: 14 },
      { header: '배송지', key: 'shippingAddress', width: 36 },
      { header: '메모', key: 'memo', width: 28 },
    ]
    extSheet.getRow(1).font = { bold: true }
    for (const ext of externalOnlyQueueRows) {
      const items = Array.isArray(ext.items) && ext.items.length > 0
        ? ext.items
        : [{ sku: null, productName: '미발송 상품', optionName: null, quantity: 1 }]
      for (const it of items) {
        extSheet.addRow({
          marketplace: resolveMarketplaceDisplayName(ext.marketplaceId),
          orderId: ext.marketplaceOrderId,
          oldTracking: ext.discardedTrackingNumber,
          sku: it.sku ?? '',
          productName: it.productName,
          optionName: it.optionName ?? '',
          quantity: it.quantity,
          recipientName: ext.recipientName ?? '',
          shippingAddress: ext.shippingAddress ?? '',
          memo: ext.memo ?? '외부(사방넷) 주문 — 원주문 수집 또는 사방넷 재출력 대상',
        })
      }
    }
  }

  const finalBuffer = Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer)
  return {
    buffer: finalBuffer,
    includedOrderIds,
    externalRowCount: externalOnlyQueueRows.length,
    excluded,
  }
}

// ─── 8. Transition Queue Rows to Ready-for-Reprint / Reprinted ────────────────

export async function transitionReprintQueueRows(params: {
  workspaceUserId: string
  actorUserId: string
  queueIds: string[]
  action: 'mark_ready_for_reprint' | 'mark_reprinted'
  newTrackingNumber?: string | null
}): Promise<{
  updatedQueueCount: number
  restoredOrderCount: number
  skippedCancelledCount: number
}> {
  const validIds = Array.from(new Set(params.queueIds.filter((id) => UUID_RE.test(id))))
  if (validIds.length === 0) {
    return { updatedQueueCount: 0, restoredOrderCount: 0, skippedCancelledCount: 0 }
  }

  const rows = await db
    .select()
    .from(unshippedReprintQueue)
    .where(
      and(
        eq(unshippedReprintQueue.userId, params.workspaceUserId),
        inArray(unshippedReprintQueue.id, validIds),
      ),
    )

  const now = new Date()
  let updatedQueueCount = 0
  let restoredOrderCount = 0
  let skippedCancelledCount = 0

  for (const row of rows) {
    if (row.status === 'cancelled_excluded') {
      skippedCancelledCount += 1
      continue
    }

    if (params.action === 'mark_ready_for_reprint') {
      if (row.orderId && UUID_RE.test(row.orderId)) {
        const [ord] = await db
          .select({
            id: orders.id,
            status: orders.status,
            isHeld: orders.isHeld,
            marketplaceStatus: orders.marketplaceStatus,
            marketplaceCollectionStatus: orders.marketplaceCollectionStatus,
          })
          .from(orders)
          .where(and(eq(orders.id, row.orderId), eq(orders.userId, params.workspaceUserId)))
          .limit(1)

        if (
          ord
          && (ord.status === 'cancelled'
            || ord.marketplaceCollectionStatus === 'cancelled'
            || (ord.marketplaceStatus && CANCEL_TEXT_RE.test(ord.marketplaceStatus)))
        ) {
          await db
            .update(unshippedReprintQueue)
            .set({ status: 'cancelled_excluded', cancelledExcludedAt: now, updatedAt: now })
            .where(eq(unshippedReprintQueue.id, row.id))
          skippedCancelledCount += 1
          continue
        }

        if (ord && !SHIPPED_STATUSES.has(ord.status)) {
          // Ensure discarded old shipment row is detached and order is ready for new tracking import
          await db
            .delete(shipments)
            .where(
              and(
                eq(shipments.userId, params.workspaceUserId),
                eq(shipments.orderId, ord.id),
                eq(shipments.normalizedTrackingNumber, row.normalizedDiscardedTrackingNumber),
                ne(shipments.uploadStatus, 'uploaded'),
                ne(shipments.uploadStatus, 'confirmed'),
              ),
            )

          await db
            .update(orders)
            .set({
              status: ord.status === 'new' ? 'new' : 'confirmed',
              isHeld: false,
              holdReason: null,
              heldAt: null,
              updatedAt: now,
            })
            .where(eq(orders.id, ord.id))

          try {
            await logOrderChange({
              orderId: ord.id,
              userId: params.workspaceUserId,
              actorId: params.actorUserId,
              action: 'waybill.ready_for_reprint',
              title: '입고 매칭 새 송장 발번 대상 전환',
              description: `폐기 구송장 ${row.discardedTrackingNumber} → 새 송장 발번 대기`,
              after: { reprintStatus: 'ready_for_reprint', status: ord.status === 'new' ? 'new' : 'confirmed' },
            })
          } catch {
            // Optional audit log table
          }
          restoredOrderCount += 1
        }
      }

      await db
        .update(unshippedReprintQueue)
        .set({
          status: 'ready_for_reprint',
          readyAt: now,
          updatedAt: now,
        })
        .where(eq(unshippedReprintQueue.id, row.id))
      updatedQueueCount += 1
    } else if (params.action === 'mark_reprinted') {
      await db
        .update(unshippedReprintQueue)
        .set({
          status: 'reprinted',
          newTrackingNumber: params.newTrackingNumber?.trim() || row.newTrackingNumber || null,
          reprintedAt: now,
          updatedAt: now,
        })
        .where(eq(unshippedReprintQueue.id, row.id))
      updatedQueueCount += 1
    }
  }

  return { updatedQueueCount, restoredOrderCount, skippedCancelledCount }
}
