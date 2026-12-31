import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  costImportBatchItems,
  costImportBatches,
  productChangeLogs,
  products,
} from '@/lib/db/schema'
import {
  metadataWithPurchasingItemData,
  purchasingItemData,
} from '@/lib/purchasing/items'

import {
  COST_IMPORT_BATCH_STATUSES,
  COST_IMPORT_BATCH_STATUS_LABELS,
  COST_IMPORT_CONFIRM_STATUSES,
  COST_IMPORT_CONFIRM_STATUS_LABELS,
  COST_IMPORT_LOADING_TYPES,
  COST_IMPORT_LOADING_TYPE_LABELS,
  type CostImportBatchItemView,
  type CostImportBatchStatus,
  type CostImportBatchSummaryRow,
  type CostImportConfirmStatus,
  type CostImportGlobalSummary,
  type CostImportLoadingType,
  type CostImportSkuTimelineEntry,
} from './cost-import-types'

export {
  COST_IMPORT_BATCH_STATUSES,
  COST_IMPORT_BATCH_STATUS_LABELS,
  COST_IMPORT_CONFIRM_STATUSES,
  COST_IMPORT_CONFIRM_STATUS_LABELS,
  COST_IMPORT_LOADING_TYPES,
  COST_IMPORT_LOADING_TYPE_LABELS,
  type CostImportBatchItemView,
  type CostImportBatchStatus,
  type CostImportBatchSummaryRow,
  type CostImportConfirmStatus,
  type CostImportGlobalSummary,
  type CostImportLoadingType,
  type CostImportSkuTimelineEntry,
}

export interface IncomingCostBatchItemInput {
  lineNo?: number
  boxNo?: string | null
  boxCount?: number | null
  palletTag?: string | null
  sku: string
  productName: string
  optionName?: string | null
  quantity: number
  warehouseType?: string | null
  location?: string | null
  weightKg?: number | null
  rawCbm?: number | null
  allocatedCbm?: number | null
  exchangeRate?: number | null
  unitPriceCny?: number | null
  unitPriceKrw?: number | null
  cnShippingUnitCny?: number | null
  cnShippingUnitKrw?: number | null
  krLogisticsTotalKrw?: number | null
  krLogisticsUnitKrw?: number | null
  calculatedUnitCostKrw: number
  previousUnitCostKrw?: number | null
  diffKrw?: number | null
  diffPct?: number | null
  anomalyFlags?: string[]
  anomalyNote?: string | null
  priceSource?: string | null
}

export interface IncomingCostBatchInput {
  batchCode: string
  title: string
  arrivalDate?: string | null
  loadingType: CostImportLoadingType
  totalBlCbm?: number | null
  namhwaTotalKrw?: number | null
  importVatKrw?: number | null
  inlandTransportKrw?: number | null
  allocatedLogisticsAd1Krw?: number | null
  isProvisional?: boolean
  itemCount?: number
  notes?: string | null
  items: IncomingCostBatchItemInput[]
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = typeof value === 'number' ? value : Number(String(value).replaceAll(',', '').trim())
  return Number.isFinite(num) ? num : null
}

function toNullableInt(value: unknown): number | null {
  const num = toFiniteNumber(value)
  return num === null ? null : Math.round(num)
}

function toNullableNumericString(value: unknown): string | null {
  const num = toFiniteNumber(value)
  return num === null ? null : String(num)
}

function toTrimmedOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeLoadingType(value: unknown): CostImportLoadingType | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().toLowerCase()
  if ((COST_IMPORT_LOADING_TYPES as readonly string[]).includes(trimmed)) {
    return trimmed as CostImportLoadingType
  }
  return null
}

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/**
 * Resolves `YYYY-MM-DD` arrival date from explicit `arrivalDate`, or falls back to
 * `MM/DD` in `title` (e.g. `"12/08 입고리스트 - 261202-위해 (파레트)"`) combined with
 * the 2-digit year prefix of `batchCode` (`"26"` -> `2026-12-08`).
 */
export function deriveCostBatchArrivalDate(
  arrivalDate: string | null | undefined,
  title: string,
  batchCode: string,
): string | null {
  const explicit = arrivalDate?.trim() ?? ''
  if (explicit && isValidIsoDate(explicit)) return explicit

  const yearMatch = batchCode.trim().match(/^(\d{2})(\d{2})(\d{2})/)
  const year = yearMatch ? 2000 + Number(yearMatch[1]) : new Date().getUTCFullYear()

  const titleDateMatch = title.match(/(?:^|\D)(\d{1,2})\s*\/\s*(\d{1,2})(?:\D|$)/)
  if (titleDateMatch) {
    const month = Number(titleDateMatch[1])
    const day = Number(titleDateMatch[2])
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const candidate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
      if (isValidIsoDate(candidate)) return candidate
    }
  }

  if (yearMatch) {
    const month = Number(yearMatch[2])
    const day = Number(yearMatch[3])
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const candidate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
      if (isValidIsoDate(candidate)) return candidate
    }
  }

  return null
}

function formatKrw(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '-'
  return `₩${Math.round(value).toLocaleString('ko-KR')}`
}

export function buildAutoAnomalyNote(input: {
  loadingType: CostImportLoadingType
  quantity: number
  allocatedCbm: number | null
  unitPriceKrw: number | null
  cnShippingUnitKrw: number | null
  krLogisticsUnitKrw: number | null
  calculatedUnitCostKrw: number
  previousUnitCostKrw: number | null
  diffPct: number | null
  anomalyFlags: readonly string[]
}): string | null {
  const flags = new Set(input.anomalyFlags)
  const calc = input.calculatedUnitCostKrw
  const krLog = input.krLogisticsUnitKrw ?? 0
  const cnShip = input.cnShippingUnitKrw ?? 0
  const buyKrw = input.unitPriceKrw ?? 0
  const logisticsShare = calc > 0 && krLog > 0 ? Math.round((krLog / calc) * 1000) / 10 : 0
  const cbmText =
    input.allocatedCbm != null && input.allocatedCbm > 0
      ? ` · 할당CBM ${input.allocatedCbm.toFixed(4)}/${input.quantity.toLocaleString('ko-KR')}개`
      : ''

  if (flags.has('new_product_no_prev_cost') || input.previousUnitCostKrw === null) {
    const cnPart = cnShip > 0 ? ` + 중운 ${formatKrw(cnShip)}` : ''
    return `신상(기존 마스터 원가 없음) · 매입 ${formatKrw(buyKrw)}${cnPart} + 국내물류 ${formatKrw(krLog)} = ${formatKrw(calc)}`
  }

  const pctStr =
    input.diffPct !== null && Number.isFinite(input.diffPct)
      ? `${input.diffPct > 0 ? '+' : ''}${input.diffPct.toFixed(1)}%`
      : ''

  if (flags.has('cost_spike_10pct') || (input.diffPct !== null && input.diffPct >= 10)) {
    const cnPart = cnShip > 0 ? ` · 중운 ${formatKrw(cnShip)}` : ''
    return `국내 통관·물류배부 개당 ${formatKrw(krLog)} 반영(물류비중 ${logisticsShare}%) · 매입 ${formatKrw(buyKrw)}${cnPart}${cbmText} / 기존 ${formatKrw(input.previousUnitCostKrw)} → ${formatKrw(calc)} (${pctStr})`
  }

  if (flags.has('cost_drop_10pct') || (input.diffPct !== null && input.diffPct <= -10)) {
    const prefix =
      flags.has('no_pallet_savings') || input.loadingType === 'bulk_manual'
        ? '무파레트 적재·단가 절감'
        : '매입·물류 단가 절감'
    return `${prefix} · 국내물류 개당 ${formatKrw(krLog)}(물류비중 ${logisticsShare}%) / 기존 ${formatKrw(input.previousUnitCostKrw)} → ${formatKrw(calc)} (${pctStr})`
  }

  if (flags.has('no_pallet_savings')) {
    return `무파레트(벌크) 적재 적용 · 국내물류 개당 ${formatKrw(krLog)} / 기존 ${formatKrw(input.previousUnitCostKrw)} → ${formatKrw(calc)}${pctStr ? ` (${pctStr})` : ''}`
  }

  return null
}

export function normalizeCostItemAnomalies(input: {
  loadingType: CostImportLoadingType
  quantity: number
  allocatedCbm: number | null
  unitPriceKrw: number | null
  cnShippingUnitKrw: number | null
  krLogisticsUnitKrw: number | null
  calculatedUnitCostKrw: number
  previousUnitCostKrw: number | null
  diffKrw: number | null
  diffPct: number | null
  anomalyFlags?: unknown
  anomalyNote?: string | null
}): {
  diffKrw: number | null
  diffPct: number | null
  anomalyFlags: string[]
  anomalyNote: string | null
} {
  const diffKrw =
    input.diffKrw !== null
      ? input.diffKrw
      : input.previousUnitCostKrw !== null
        ? Math.round((input.calculatedUnitCostKrw - input.previousUnitCostKrw) * 100) / 100
        : null
  const diffPct =
    input.diffPct !== null
      ? input.diffPct
      : input.previousUnitCostKrw !== null && input.previousUnitCostKrw > 0 && diffKrw !== null
        ? Math.round((diffKrw / input.previousUnitCostKrw) * 10000) / 100
        : null

  const seen = new Set<string>()
  const flags: string[] = []
  const rawList = Array.isArray(input.anomalyFlags) ? input.anomalyFlags : []
  for (const entry of rawList) {
    if (typeof entry === 'string') {
      const cleaned = entry.trim()
      if (cleaned && !seen.has(cleaned)) {
        seen.add(cleaned)
        flags.push(cleaned)
      }
    }
  }

  const pushFlag = (flag: string) => {
    if (!seen.has(flag)) {
      seen.add(flag)
      flags.push(flag)
    }
  }

  if (input.previousUnitCostKrw === null) {
    pushFlag('new_product_no_prev_cost')
  } else if (diffPct !== null && diffPct >= 10) {
    pushFlag('cost_spike_10pct')
  } else if (diffPct !== null && diffPct <= -10) {
    pushFlag('cost_drop_10pct')
  }

  if (rawList.length === 0 && input.loadingType === 'bulk_manual' && diffPct !== null && diffPct < 0) {
    pushFlag('no_pallet_savings')
  }

  const explicitNote = toTrimmedOrNull(input.anomalyNote)
  const anomalyNote =
    explicitNote
    ?? buildAutoAnomalyNote({
      loadingType: input.loadingType,
      quantity: input.quantity,
      allocatedCbm: input.allocatedCbm,
      unitPriceKrw: input.unitPriceKrw,
      cnShippingUnitKrw: input.cnShippingUnitKrw,
      krLogisticsUnitKrw: input.krLogisticsUnitKrw,
      calculatedUnitCostKrw: input.calculatedUnitCostKrw,
      previousUnitCostKrw: input.previousUnitCostKrw,
      diffPct,
      anomalyFlags: flags,
    })

  return { diffKrw, diffPct, anomalyFlags: flags, anomalyNote }
}

export function parseCostImportBatchesPayload(
  rawBody: unknown,
  defaultDryRun = false,
):
  | { ok: true; dryRun: boolean; batches: IncomingCostBatchInput[] }
  | { ok: false; error: string } {
  if (!isRecord(rawBody) && !Array.isArray(rawBody)) {
    return { ok: false, error: '요청 본문은 JSON 객체 또는 배열이어야 합니다.' }
  }

  let dryRun = defaultDryRun
  let rawBatches: unknown[]

  if (Array.isArray(rawBody)) {
    rawBatches = rawBody
  } else {
    if (typeof rawBody.dryRun === 'boolean') dryRun = rawBody.dryRun
    if (Array.isArray(rawBody.batches)) {
      rawBatches = rawBody.batches
    } else if (isRecord(rawBody.batch)) {
      rawBatches = [rawBody.batch]
    } else if (typeof rawBody.batchCode === 'string' || typeof rawBody.batch_code === 'string') {
      rawBatches = [rawBody]
    } else {
      return {
        ok: false,
        error: 'batches 배열 또는 batchCode/items 필드가 포함된 회차 객체가 필요합니다.',
      }
    }
  }

  if (rawBatches.length === 0) {
    return { ok: false, error: '등록할 회차(batches)가 최소 1건 이상 필요합니다.' }
  }

  const batches: IncomingCostBatchInput[] = []
  for (let bIdx = 0; bIdx < rawBatches.length; bIdx += 1) {
    const rawBatch = rawBatches[bIdx]
    if (!isRecord(rawBatch)) {
      return { ok: false, error: `batches[${bIdx}] 항목이 객체가 아닙니다.` }
    }
    const batchCode = toTrimmedOrNull(rawBatch.batchCode ?? rawBatch.batch_code)
    const title = toTrimmedOrNull(rawBatch.title)
    const loadingType = normalizeLoadingType(rawBatch.loadingType ?? rawBatch.loading_type ?? 'pallet')
    if (!batchCode) {
      return { ok: false, error: `batches[${bIdx}].batchCode가 필요합니다.` }
    }
    if (!title) {
      return { ok: false, error: `batches[${bIdx}].title이 필요합니다.` }
    }
    if (!loadingType) {
      return {
        ok: false,
        error: `batches[${bIdx}].loadingType은 pallet, bulk_manual, ssj_separate 중 하나여야 합니다.`,
      }
    }

    const rawItems = Array.isArray(rawBatch.items) ? rawBatch.items : null
    if (!rawItems) {
      return { ok: false, error: `batches[${bIdx}].items 배열이 필요합니다.` }
    }

    const items: IncomingCostBatchItemInput[] = []
    for (let iIdx = 0; iIdx < rawItems.length; iIdx += 1) {
      const rawItem = rawItems[iIdx]
      if (!isRecord(rawItem)) {
        return { ok: false, error: `batches[${bIdx}].items[${iIdx}] 항목이 객체가 아닙니다.` }
      }
      const sku = toTrimmedOrNull(rawItem.sku)
      const productName = toTrimmedOrNull(rawItem.productName ?? rawItem.product_name)
      const quantity = toNullableInt(rawItem.quantity)
      const calculatedUnitCostKrw = toFiniteNumber(
        rawItem.calculatedUnitCostKrw ?? rawItem.calculated_unit_cost_krw,
      )
      if (!sku) {
        return { ok: false, error: `batches[${bIdx}].items[${iIdx}].sku가 필요합니다.` }
      }
      if (!productName) {
        return { ok: false, error: `batches[${bIdx}].items[${iIdx}].productName이 필요합니다.` }
      }
      if (quantity === null || quantity < 0) {
        return { ok: false, error: `batches[${bIdx}].items[${iIdx}].quantity는 0 이상의 정수여야 합니다.` }
      }
      if (calculatedUnitCostKrw === null) {
        return {
          ok: false,
          error: `batches[${bIdx}].items[${iIdx}].calculatedUnitCostKrw 숫자가 필요합니다.`,
        }
      }

      const rawLineNo = toNullableInt(rawItem.lineNo ?? rawItem.line_no)
      const lineNo = rawLineNo && rawLineNo >= 1 ? rawLineNo : iIdx + 1

      items.push({
        lineNo,
        boxNo: toTrimmedOrNull(rawItem.boxNo ?? rawItem.box_no),
        boxCount: toNullableInt(rawItem.boxCount ?? rawItem.box_count),
        palletTag: toTrimmedOrNull(rawItem.palletTag ?? rawItem.pallet_tag),
        sku,
        productName,
        optionName: toTrimmedOrNull(rawItem.optionName ?? rawItem.option_name),
        quantity,
        warehouseType: toTrimmedOrNull(rawItem.warehouseType ?? rawItem.warehouse_type),
        location: toTrimmedOrNull(rawItem.location),
        weightKg: toFiniteNumber(rawItem.weightKg ?? rawItem.weight_kg),
        rawCbm: toFiniteNumber(rawItem.rawCbm ?? rawItem.raw_cbm),
        allocatedCbm: toFiniteNumber(rawItem.allocatedCbm ?? rawItem.allocated_cbm),
        exchangeRate: toFiniteNumber(rawItem.exchangeRate ?? rawItem.exchange_rate),
        unitPriceCny: toFiniteNumber(rawItem.unitPriceCny ?? rawItem.unit_price_cny),
        unitPriceKrw: toFiniteNumber(rawItem.unitPriceKrw ?? rawItem.unit_price_krw),
        cnShippingUnitCny: toFiniteNumber(rawItem.cnShippingUnitCny ?? rawItem.cn_shipping_unit_cny),
        cnShippingUnitKrw: toFiniteNumber(rawItem.cnShippingUnitKrw ?? rawItem.cn_shipping_unit_krw),
        krLogisticsTotalKrw: toFiniteNumber(rawItem.krLogisticsTotalKrw ?? rawItem.kr_logistics_total_krw),
        krLogisticsUnitKrw: toFiniteNumber(rawItem.krLogisticsUnitKrw ?? rawItem.kr_logistics_unit_krw),
        calculatedUnitCostKrw,
        previousUnitCostKrw: toFiniteNumber(
          rawItem.previousUnitCostKrw ?? rawItem.previous_unit_cost_krw,
        ),
        diffKrw: toFiniteNumber(rawItem.diffKrw ?? rawItem.diff_krw),
        diffPct: toFiniteNumber(rawItem.diffPct ?? rawItem.diff_pct),
        anomalyFlags: Array.isArray(rawItem.anomalyFlags ?? rawItem.anomaly_flags)
          ? ((rawItem.anomalyFlags ?? rawItem.anomaly_flags) as unknown[]).filter(
              (v): v is string => typeof v === 'string' && v.trim().length > 0,
            )
          : [],
        anomalyNote: toTrimmedOrNull(rawItem.anomalyNote ?? rawItem.anomaly_note),
        priceSource: toTrimmedOrNull(rawItem.priceSource ?? rawItem.price_source),
      })
    }

    const arrivalDate = deriveCostBatchArrivalDate(
      toTrimmedOrNull(rawBatch.arrivalDate ?? rawBatch.arrival_date),
      title,
      batchCode,
    )

    batches.push({
      batchCode,
      title,
      arrivalDate,
      loadingType,
      totalBlCbm: toFiniteNumber(rawBatch.totalBlCbm ?? rawBatch.total_bl_cbm),
      namhwaTotalKrw: toNullableInt(rawBatch.namhwaTotalKrw ?? rawBatch.namhwa_total_krw),
      importVatKrw: toNullableInt(rawBatch.importVatKrw ?? rawBatch.import_vat_krw),
      inlandTransportKrw: toNullableInt(rawBatch.inlandTransportKrw ?? rawBatch.inland_transport_krw),
      allocatedLogisticsAd1Krw: toNullableInt(
        rawBatch.allocatedLogisticsAd1Krw ?? rawBatch.allocated_logistics_ad1_krw,
      ),
      isProvisional: Boolean(rawBatch.isProvisional ?? rawBatch.is_provisional),
      itemCount: items.length,
      notes: toTrimmedOrNull(rawBatch.notes),
      items,
    })
  }

  return { ok: true, dryRun, batches }
}

function chunks<T>(values: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < values.length; i += size) out.push(values.slice(i, i + size))
  return out
}

function deriveBatchStatus(statuses: readonly string[]): CostImportBatchStatus {
  if (statuses.length === 0) return 'pending_review'
  const confirmed = statuses.filter((s) => s === 'confirmed').length
  if (confirmed === 0) return 'pending_review'
  if (confirmed === statuses.length) return 'confirmed'
  return 'partially_confirmed'
}

export interface UpsertCostImportBatchesResult {
  ok: true
  dryRun: boolean
  batchCount: number
  totalItems: number
  insertedBatches: number
  updatedBatches: number
  insertedItems: number
  updatedItems: number
  preservedConfirmedOrHeldItems: number
  masterProductsModified: 0
  batches: Array<{
    batchCode: string
    batchId: string | null
    arrivalDate: string | null
    action: 'inserted' | 'updated' | 'would_insert' | 'would_update'
    itemCount: number
    insertedItems: number
    updatedItems: number
    preservedConfirmedOrHeldItems: number
  }>
}

/**
 * Upserts cost import batches & line items under the shared workspace owner.
 * SAFETY INVARIANT: Never mutates `products` master cost. New rows are always inserted as `pending`,
 * and re-ingesting an existing batch preserves already-`confirmed` or `held` rows without downgrading.
 */
export async function upsertCostImportBatches(params: {
  workspaceUserId: string
  dryRun: boolean
  batches: IncomingCostBatchInput[]
}): Promise<UpsertCostImportBatchesResult> {
  const { workspaceUserId, dryRun, batches } = params

  const allSkus = Array.from(
    new Set(batches.flatMap((b) => b.items.map((it) => it.sku.trim())).filter(Boolean)),
  )

  const productIdBySku = new Map<string, string>()
  for (const skuChunk of chunks(allSkus, 500)) {
    const matchedProducts = await db
      .select({ id: products.id, internalSku: products.internalSku })
      .from(products)
      .where(and(eq(products.userId, workspaceUserId), inArray(products.internalSku, skuChunk)))
    for (const p of matchedProducts) {
      productIdBySku.set(p.internalSku, p.id)
    }
  }

  if (dryRun) {
    const batchCodes = batches.map((b) => b.batchCode)
    const existingBatches = batchCodes.length
      ? await db
          .select({ id: costImportBatches.id, batchCode: costImportBatches.batchCode })
          .from(costImportBatches)
          .where(
            and(
              eq(costImportBatches.userId, workspaceUserId),
              inArray(costImportBatches.batchCode, batchCodes),
            ),
          )
      : []
    const existingByCode = new Map(existingBatches.map((b) => [b.batchCode, b.id]))

    let insertedBatches = 0
    let updatedBatches = 0
    let insertedItems = 0
    let updatedItems = 0
    let preservedConfirmedOrHeldItems = 0
    const batchSummaries: UpsertCostImportBatchesResult['batches'] = []

    for (const batch of batches) {
      const existingBatchId = existingByCode.get(batch.batchCode) ?? null
      let bInserted = 0
      let bUpdated = 0
      let bPreserved = 0

      if (!existingBatchId) {
        insertedBatches += 1
        bInserted = batch.items.length
      } else {
        updatedBatches += 1
        const existingItems = await db
          .select({
            lineNo: costImportBatchItems.lineNo,
            confirmStatus: costImportBatchItems.confirmStatus,
          })
          .from(costImportBatchItems)
          .where(eq(costImportBatchItems.batchId, existingBatchId))
        const existingByLine = new Map(existingItems.map((it) => [it.lineNo, it.confirmStatus]))

        for (let idx = 0; idx < batch.items.length; idx += 1) {
          const lineNo = batch.items[idx].lineNo ?? idx + 1
          const existingStatus = existingByLine.get(lineNo)
          if (!existingStatus) {
            bInserted += 1
          } else {
            bUpdated += 1
            if (existingStatus === 'confirmed' || existingStatus === 'held') {
              bPreserved += 1
            }
          }
        }
      }

      insertedItems += bInserted
      updatedItems += bUpdated
      preservedConfirmedOrHeldItems += bPreserved
      batchSummaries.push({
        batchCode: batch.batchCode,
        batchId: existingBatchId,
        arrivalDate: batch.arrivalDate ?? null,
        action: existingBatchId ? 'would_update' : 'would_insert',
        itemCount: batch.items.length,
        insertedItems: bInserted,
        updatedItems: bUpdated,
        preservedConfirmedOrHeldItems: bPreserved,
      })
    }

    return {
      ok: true,
      dryRun: true,
      batchCount: batches.length,
      totalItems: batches.reduce((acc, b) => acc + b.items.length, 0),
      insertedBatches,
      updatedBatches,
      insertedItems,
      updatedItems,
      preservedConfirmedOrHeldItems,
      masterProductsModified: 0,
      batches: batchSummaries,
    }
  }

  return db.transaction(async (tx) => {
    const now = new Date()
    let insertedBatches = 0
    let updatedBatches = 0
    let insertedItems = 0
    let updatedItems = 0
    let preservedConfirmedOrHeldItems = 0
    const batchSummaries: UpsertCostImportBatchesResult['batches'] = []

    for (const batch of batches) {
      const [existingBatch] = await tx
        .select({
          id: costImportBatches.id,
          status: costImportBatches.status,
        })
        .from(costImportBatches)
        .where(
          and(
            eq(costImportBatches.userId, workspaceUserId),
            eq(costImportBatches.batchCode, batch.batchCode),
          ),
        )
        .limit(1)

      let batchId: string
      let batchAction: 'inserted' | 'updated'

      if (!existingBatch) {
        const [created] = await tx
          .insert(costImportBatches)
          .values({
            userId: workspaceUserId,
            batchCode: batch.batchCode,
            title: batch.title,
            arrivalDate: batch.arrivalDate ?? null,
            loadingType: batch.loadingType,
            totalBlCbm: toNullableNumericString(batch.totalBlCbm),
            namhwaTotalKrw: batch.namhwaTotalKrw ?? null,
            importVatKrw: batch.importVatKrw ?? null,
            inlandTransportKrw: batch.inlandTransportKrw ?? null,
            allocatedLogisticsAd1Krw: batch.allocatedLogisticsAd1Krw ?? null,
            isProvisional: Boolean(batch.isProvisional),
            itemCount: batch.items.length,
            status: 'pending_review',
            notes: batch.notes ?? null,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: costImportBatches.id })
        batchId = created.id
        batchAction = 'inserted'
        insertedBatches += 1
      } else {
        batchId = existingBatch.id
        batchAction = 'updated'
        updatedBatches += 1
        await tx
          .update(costImportBatches)
          .set({
            title: batch.title,
            arrivalDate: batch.arrivalDate ?? null,
            loadingType: batch.loadingType,
            totalBlCbm: toNullableNumericString(batch.totalBlCbm),
            namhwaTotalKrw: batch.namhwaTotalKrw ?? null,
            importVatKrw: batch.importVatKrw ?? null,
            inlandTransportKrw: batch.inlandTransportKrw ?? null,
            allocatedLogisticsAd1Krw: batch.allocatedLogisticsAd1Krw ?? null,
            isProvisional: Boolean(batch.isProvisional),
            itemCount: batch.items.length,
            notes: batch.notes ?? null,
            updatedAt: now,
          })
          .where(eq(costImportBatches.id, batchId))
      }

      const existingItems = await tx
        .select({
          id: costImportBatchItems.id,
          lineNo: costImportBatchItems.lineNo,
          confirmStatus: costImportBatchItems.confirmStatus,
        })
        .from(costImportBatchItems)
        .where(eq(costImportBatchItems.batchId, batchId))
      const existingByLine = new Map(existingItems.map((it) => [it.lineNo, it]))

      let bInserted = 0
      let bUpdated = 0
      let bPreserved = 0

      const rowsToInsert: Array<typeof costImportBatchItems.$inferInsert> = []
      const incomingLineNos = new Set<number>()

      for (let idx = 0; idx < batch.items.length; idx += 1) {
        const item = batch.items[idx]
        const lineNo = item.lineNo ?? idx + 1
        incomingLineNos.add(lineNo)
        const normalizedAnomalies = normalizeCostItemAnomalies({
          loadingType: batch.loadingType,
          quantity: item.quantity,
          allocatedCbm: item.allocatedCbm ?? null,
          unitPriceKrw: item.unitPriceKrw ?? null,
          cnShippingUnitKrw: item.cnShippingUnitKrw ?? null,
          krLogisticsUnitKrw: item.krLogisticsUnitKrw ?? null,
          calculatedUnitCostKrw: item.calculatedUnitCostKrw,
          previousUnitCostKrw: item.previousUnitCostKrw ?? null,
          diffKrw: item.diffKrw ?? null,
          diffPct: item.diffPct ?? null,
          anomalyFlags: item.anomalyFlags,
          anomalyNote: item.anomalyNote ?? null,
        })

        const matchedProductId = productIdBySku.get(item.sku.trim()) ?? null
        const existingItem = existingByLine.get(lineNo)

        if (!existingItem) {
          rowsToInsert.push({
            userId: workspaceUserId,
            batchId,
            lineNo,
            productId: matchedProductId,
            boxNo: item.boxNo ?? null,
            boxCount: item.boxCount ?? null,
            palletTag: item.palletTag ?? null,
            sku: item.sku.trim(),
            productName: item.productName.trim(),
            optionName: item.optionName ?? null,
            quantity: item.quantity,
            warehouseType: item.warehouseType ?? null,
            location: item.location ?? null,
            weightKg: toNullableNumericString(item.weightKg),
            rawCbm: toNullableNumericString(item.rawCbm),
            allocatedCbm: toNullableNumericString(item.allocatedCbm),
            exchangeRate: toNullableNumericString(item.exchangeRate),
            unitPriceCny: toNullableNumericString(item.unitPriceCny),
            unitPriceKrw: toNullableNumericString(item.unitPriceKrw),
            cnShippingUnitCny: toNullableNumericString(item.cnShippingUnitCny),
            cnShippingUnitKrw: toNullableNumericString(item.cnShippingUnitKrw),
            krLogisticsTotalKrw: toNullableNumericString(item.krLogisticsTotalKrw),
            krLogisticsUnitKrw: toNullableNumericString(item.krLogisticsUnitKrw),
            calculatedUnitCostKrw: String(item.calculatedUnitCostKrw),
            previousUnitCostKrw: toNullableNumericString(item.previousUnitCostKrw),
            diffKrw: toNullableNumericString(normalizedAnomalies.diffKrw),
            diffPct: toNullableNumericString(normalizedAnomalies.diffPct),
            anomalyFlags: normalizedAnomalies.anomalyFlags,
            anomalyNote: normalizedAnomalies.anomalyNote,
            priceSource: item.priceSource ?? null,
            confirmStatus: 'pending',
            confirmedAt: null,
            confirmedBy: null,
            appliedMasterCostBeforeKrw: null,
            createdAt: now,
            updatedAt: now,
          })
          bInserted += 1
        } else {
          if (existingItem.confirmStatus === 'confirmed' || existingItem.confirmStatus === 'held') {
            bPreserved += 1
          }
          // Preserve confirmStatus, confirmedAt, confirmedBy, appliedMasterCostBeforeKrw!
          await tx
            .update(costImportBatchItems)
            .set({
              productId: matchedProductId,
              boxNo: item.boxNo ?? null,
              boxCount: item.boxCount ?? null,
              palletTag: item.palletTag ?? null,
              sku: item.sku.trim(),
              productName: item.productName.trim(),
              optionName: item.optionName ?? null,
              quantity: item.quantity,
              warehouseType: item.warehouseType ?? null,
              location: item.location ?? null,
              weightKg: toNullableNumericString(item.weightKg),
              rawCbm: toNullableNumericString(item.rawCbm),
              allocatedCbm: toNullableNumericString(item.allocatedCbm),
              exchangeRate: toNullableNumericString(item.exchangeRate),
              unitPriceCny: toNullableNumericString(item.unitPriceCny),
              unitPriceKrw: toNullableNumericString(item.unitPriceKrw),
              cnShippingUnitCny: toNullableNumericString(item.cnShippingUnitCny),
              cnShippingUnitKrw: toNullableNumericString(item.cnShippingUnitKrw),
              krLogisticsTotalKrw: toNullableNumericString(item.krLogisticsTotalKrw),
              krLogisticsUnitKrw: toNullableNumericString(item.krLogisticsUnitKrw),
              calculatedUnitCostKrw: String(item.calculatedUnitCostKrw),
              previousUnitCostKrw: toNullableNumericString(item.previousUnitCostKrw),
              diffKrw: toNullableNumericString(normalizedAnomalies.diffKrw),
              diffPct: toNullableNumericString(normalizedAnomalies.diffPct),
              anomalyFlags: normalizedAnomalies.anomalyFlags,
              anomalyNote: normalizedAnomalies.anomalyNote,
              priceSource: item.priceSource ?? null,
              updatedAt: now,
            })
            .where(eq(costImportBatchItems.id, existingItem.id))
          bUpdated += 1
        }
      }

      if (rowsToInsert.length > 0) {
        for (const chunk of chunks(rowsToInsert, 200)) {
          await tx.insert(costImportBatchItems).values(chunk)
        }
      }

      // Remove stale pending-only lines if the batch shrank on re-ingest (never delete confirmed/held)
      const stalePendingIds = existingItems
        .filter((it) => !incomingLineNos.has(it.lineNo) && it.confirmStatus === 'pending')
        .map((it) => it.id)
      if (stalePendingIds.length > 0) {
        await tx
          .delete(costImportBatchItems)
          .where(inArray(costImportBatchItems.id, stalePendingIds))
      }

      // Recompute batch item_count & status
      const finalItems = await tx
        .select({ confirmStatus: costImportBatchItems.confirmStatus })
        .from(costImportBatchItems)
        .where(eq(costImportBatchItems.batchId, batchId))

      const nextStatus = deriveBatchStatus(finalItems.map((it) => it.confirmStatus))
      await tx
        .update(costImportBatches)
        .set({
          itemCount: finalItems.length,
          status: nextStatus,
          updatedAt: now,
        })
        .where(eq(costImportBatches.id, batchId))

      insertedItems += bInserted
      updatedItems += bUpdated
      preservedConfirmedOrHeldItems += bPreserved

      batchSummaries.push({
        batchCode: batch.batchCode,
        batchId,
        arrivalDate: batch.arrivalDate ?? null,
        action: batchAction,
        itemCount: finalItems.length,
        insertedItems: bInserted,
        updatedItems: bUpdated,
        preservedConfirmedOrHeldItems: bPreserved,
      })
    }

    return {
      ok: true,
      dryRun: false,
      batchCount: batches.length,
      totalItems: batches.reduce((acc, b) => acc + b.items.length, 0),
      insertedBatches,
      updatedBatches,
      insertedItems,
      updatedItems,
      preservedConfirmedOrHeldItems,
      masterProductsModified: 0,
      batches: batchSummaries,
    }
  })
}

export interface ConfirmCostImportItemsResult {
  ok: true
  action: 'confirm' | 'hold' | 'pending'
  affectedItemCount: number
  masterUpdatedCount: number
  unregisteredMasterSkus: string[]
  weightedDuplicateSkus: Array<{
    sku: string
    lineCount: number
    totalQuantity: number
    appliedUnitCostKrw: number
  }>
  updatedBatches: Array<{ batchId: string; status: CostImportBatchStatus }>
  message: string
}

function readExistingMasterCost(product: {
  costPrice: string | null
  metadata: Record<string, unknown> | null
}): number | null {
  const esa = purchasingItemData(product.metadata)
  const worksCost = toFiniteNumber(esa['works 신규 원가'] || esa['works 기존 원가'])
  if (worksCost !== null && worksCost > 0) return worksCost
  const colCost = toFiniteNumber(product.costPrice)
  return colCost !== null && colCost > 0 ? colCost : null
}

/**
 * Approves (`confirm`), holds (`hold`), or reverts (`pending`) selected or batch-wide cost items.
 * Only `confirm` updates `products.cost_price` and `products.metadata.esa009m['works 신규 원가']`
 * (and logs to `product_change_logs`), preserving the pre-confirmation master cost in
 * `applied_master_cost_before_krw`.
 */
export async function confirmCostImportBatchItems(params: {
  workspaceUserId: string
  actorLabel: string
  actorUserId?: string | null
  action: 'confirm' | 'hold' | 'pending'
  itemIds?: string[]
  batchId?: string
}): Promise<ConfirmCostImportItemsResult | { ok: false; status: 400 | 404; error: string }> {
  const { workspaceUserId, actorLabel, actorUserId, action } = params
  const itemIds = (params.itemIds ?? []).map((id) => id.trim()).filter(Boolean)
  const batchId = params.batchId?.trim() || null

  if (itemIds.length === 0 && !batchId) {
    return {
      ok: false,
      status: 400,
      error: '확정 또는 보류할 대상 품목(itemIds) 또는 회차(batchId)를 지정해 주세요.',
    }
  }

  return db.transaction(async (tx) => {
    const conditions = [eq(costImportBatchItems.userId, workspaceUserId)]
    if (itemIds.length > 0) {
      conditions.push(inArray(costImportBatchItems.id, itemIds))
    } else if (batchId) {
      conditions.push(eq(costImportBatchItems.batchId, batchId))
      if (action === 'confirm') {
        conditions.push(sql`${costImportBatchItems.confirmStatus} <> 'confirmed'`)
      }
    }

    const targetRows = await tx
      .select()
      .from(costImportBatchItems)
      .where(and(...conditions))
      .for('update')

    if (targetRows.length === 0) {
      if (batchId && action === 'confirm') {
        const [batchExists] = await tx
          .select({ id: costImportBatches.id, status: costImportBatches.status })
          .from(costImportBatches)
          .where(
            and(
              eq(costImportBatches.id, batchId),
              eq(costImportBatches.userId, workspaceUserId),
            ),
          )
          .limit(1)
        if (batchExists) {
          return {
            ok: true as const,
            action,
            affectedItemCount: 0,
            masterUpdatedCount: 0,
            unregisteredMasterSkus: [],
            weightedDuplicateSkus: [],
            updatedBatches: [
              { batchId: batchExists.id, status: batchExists.status as CostImportBatchStatus },
            ],
            message: '이미 모든 품목이 확정 완료된 회차입니다.',
          }
        }
      }
      return {
        ok: false as const,
        status: 404 as const,
        error: '처리할 수입원가 검토 품목을 찾을 수 없습니다.',
      }
    }

    const now = new Date()
    const affectedBatchIds = Array.from(new Set(targetRows.map((row) => row.batchId)))
    let masterUpdatedCount = 0
    const unregisteredMasterSkus: string[] = []
    const weightedDuplicateSkus: ConfirmCostImportItemsResult['weightedDuplicateSkus'] = []

    if (action === 'confirm') {
      // Group target rows by SKU to handle duplicate SKUs (multi-box in the same batch) with quantity-weighted average
      const rowsBySku = new Map<string, Array<typeof costImportBatchItems.$inferSelect>>()
      for (const row of targetRows) {
        const sku = row.sku.trim()
        const list = rowsBySku.get(sku) ?? []
        list.push(row)
        rowsBySku.set(sku, list)
      }

      const skus = Array.from(rowsBySku.keys())
      const matchedProductsBySku = new Map<
        string,
        {
          id: string
          internalSku: string
          name: string
          costPrice: string | null
          metadata: Record<string, unknown> | null
        }
      >()

      for (const skuChunk of chunks(skus, 500)) {
        const foundProducts = await tx
          .select({
            id: products.id,
            internalSku: products.internalSku,
            name: products.name,
            costPrice: products.costPrice,
            metadata: products.metadata,
          })
          .from(products)
          .where(and(eq(products.userId, workspaceUserId), inArray(products.internalSku, skuChunk)))
          .for('update')
        for (const p of foundProducts) {
          matchedProductsBySku.set(p.internalSku, p)
        }
      }

      const changeLogsToInsert: Array<{
        productId: string
        userId: string
        fieldName: string
        oldValue: string | null
        newValue: string | null
      }> = []

      for (const [sku, skuRows] of rowsBySku.entries()) {
        const totalQty = skuRows.reduce((sum, r) => sum + Math.max(0, r.quantity), 0)
        let appliedUnitCostKrw: number
        if (skuRows.length > 1) {
          if (totalQty > 0) {
            const weightedSum = skuRows.reduce(
              (sum, r) => sum + (toFiniteNumber(r.calculatedUnitCostKrw) ?? 0) * Math.max(0, r.quantity),
              0,
            )
            appliedUnitCostKrw = Math.round(weightedSum / totalQty)
          } else {
            const avg =
              skuRows.reduce((sum, r) => sum + (toFiniteNumber(r.calculatedUnitCostKrw) ?? 0), 0)
              / skuRows.length
            appliedUnitCostKrw = Math.round(avg)
          }
          weightedDuplicateSkus.push({
            sku,
            lineCount: skuRows.length,
            totalQuantity: totalQty,
            appliedUnitCostKrw,
          })
        } else {
          appliedUnitCostKrw = Math.round(toFiniteNumber(skuRows[0].calculatedUnitCostKrw) ?? 0)
        }

        const matchedProduct = matchedProductsBySku.get(sku) ?? null
        let masterBeforeCost: number | null = null

        if (matchedProduct) {
          masterBeforeCost = readExistingMasterCost(matchedProduct)
          const currentEsa = purchasingItemData(matchedProduct.metadata)
          const nextEsa = {
            ...currentEsa,
            '품목코드': matchedProduct.internalSku,
            '품목명': currentEsa['품목명']?.trim() || matchedProduct.name,
            'works 신규 원가': String(appliedUnitCostKrw),
          }
          const nextMetadata = metadataWithPurchasingItemData(matchedProduct.metadata, nextEsa)

          await tx
            .update(products)
            .set({
              costPrice: String(appliedUnitCostKrw),
              metadata: nextMetadata,
              updatedAt: now,
            })
            .where(and(eq(products.id, matchedProduct.id), eq(products.userId, workspaceUserId)))

          masterUpdatedCount += 1
          changeLogsToInsert.push({
            productId: matchedProduct.id,
            userId: actorUserId ?? workspaceUserId,
            fieldName: 'cost_price',
            oldValue: masterBeforeCost !== null ? String(masterBeforeCost) : null,
            newValue: String(appliedUnitCostKrw),
          })
        } else {
          unregisteredMasterSkus.push(sku)
        }

        await tx
          .update(costImportBatchItems)
          .set({
            productId: matchedProduct ? matchedProduct.id : null,
            confirmStatus: 'confirmed',
            confirmedAt: now,
            confirmedBy: actorLabel,
            appliedMasterCostBeforeKrw:
              masterBeforeCost !== null ? String(masterBeforeCost) : null,
            updatedAt: now,
          })
          .where(
            inArray(
              costImportBatchItems.id,
              skuRows.map((r) => r.id),
            ),
          )
      }

      if (changeLogsToInsert.length > 0) {
        await tx.execute(sql`SAVEPOINT sp_cost_confirm_change_logs`)
        try {
          for (const chunk of chunks(changeLogsToInsert, 200)) {
            await tx.insert(productChangeLogs).values(chunk)
          }
          await tx.execute(sql`RELEASE SAVEPOINT sp_cost_confirm_change_logs`)
        } catch {
          await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_cost_confirm_change_logs`)
          await tx.execute(sql`RELEASE SAVEPOINT sp_cost_confirm_change_logs`)
        }
      }
    } else if (action === 'hold') {
      await tx
        .update(costImportBatchItems)
        .set({
          confirmStatus: 'held',
          updatedAt: now,
        })
        .where(
          inArray(
            costImportBatchItems.id,
            targetRows.map((r) => r.id),
          ),
        )
    } else {
      await tx
        .update(costImportBatchItems)
        .set({
          confirmStatus: 'pending',
          confirmedAt: null,
          confirmedBy: null,
          updatedAt: now,
        })
        .where(
          inArray(
            costImportBatchItems.id,
            targetRows.map((r) => r.id),
          ),
        )
    }

    const updatedBatches: Array<{ batchId: string; status: CostImportBatchStatus }> = []
    for (const affectedBatchId of affectedBatchIds) {
      const remaining = await tx
        .select({ confirmStatus: costImportBatchItems.confirmStatus })
        .from(costImportBatchItems)
        .where(eq(costImportBatchItems.batchId, affectedBatchId))
      const nextStatus = deriveBatchStatus(remaining.map((r) => r.confirmStatus))
      await tx
        .update(costImportBatches)
        .set({ status: nextStatus, updatedAt: now })
        .where(eq(costImportBatches.id, affectedBatchId))
      updatedBatches.push({ batchId: affectedBatchId, status: nextStatus })
    }

    let message: string
    if (action === 'confirm') {
      const parts = [
        `원가 확정 완료 (${targetRows.length}건 · 마스터 원가 반영 ${masterUpdatedCount}개 SKU)`,
      ]
      if (unregisteredMasterSkus.length > 0) {
        parts.push(
          `마스터 미등록 신상 SKU ${unregisteredMasterSkus.length}건 — 품목 등록 시 반영 필요`,
        )
      }
      if (weightedDuplicateSkus.length > 0) {
        parts.push(`동일 SKU 복수 박스 ${weightedDuplicateSkus.length}건 수량 가중평균 적용`)
      }
      message = parts.join(' / ')
    } else if (action === 'hold') {
      message = `${targetRows.length}건을 보류 상태로 변경했습니다. 마스터 원가는 변경되지 않았습니다.`
    } else {
      message = `${targetRows.length}건을 검토대기 상태로 되돌렸습니다.`
    }

    return {
      ok: true as const,
      action,
      affectedItemCount: targetRows.length,
      masterUpdatedCount,
      unregisteredMasterSkus,
      weightedDuplicateSkus,
      updatedBatches,
      message,
    }
  })
}

export async function listCostImportBatchesWithSummary(workspaceUserId: string): Promise<{
  batches: CostImportBatchSummaryRow[]
  summary: CostImportGlobalSummary
}> {
  const batchRows = await db
    .select()
    .from(costImportBatches)
    .where(eq(costImportBatches.userId, workspaceUserId))
    .orderBy(desc(costImportBatches.arrivalDate), desc(costImportBatches.batchCode))

  if (batchRows.length === 0) {
    return {
      batches: [],
      summary: {
        batchCount: 0,
        totalItems: 0,
        pendingCount: 0,
        confirmedCount: 0,
        heldCount: 0,
        spikeCount: 0,
        dropCount: 0,
        newProductCount: 0,
        noPalletSavingsCount: 0,
        normalCount: 0,
        multiBatchSkuCount: 0,
      },
    }
  }

  const allItems = await db
    .select({
      batchId: costImportBatchItems.batchId,
      sku: costImportBatchItems.sku,
      confirmStatus: costImportBatchItems.confirmStatus,
      anomalyFlags: costImportBatchItems.anomalyFlags,
    })
    .from(costImportBatchItems)
    .where(eq(costImportBatchItems.userId, workspaceUserId))

  const statsByBatch = new Map<
    string,
    {
      total: number
      pending: number
      confirmed: number
      held: number
      spike: number
      drop: number
      newProduct: number
      noPalletSavings: number
      normal: number
    }
  >()
  const batchesBySku = new Map<string, Set<string>>()

  for (const item of allItems) {
    let bucket = statsByBatch.get(item.batchId)
    if (!bucket) {
      bucket = {
        total: 0,
        pending: 0,
        confirmed: 0,
        held: 0,
        spike: 0,
        drop: 0,
        newProduct: 0,
        noPalletSavings: 0,
        normal: 0,
      }
      statsByBatch.set(item.batchId, bucket)
    }
    bucket.total += 1
    if (item.confirmStatus === 'confirmed') bucket.confirmed += 1
    else if (item.confirmStatus === 'held') bucket.held += 1
    else bucket.pending += 1

    const flags = new Set(Array.isArray(item.anomalyFlags) ? item.anomalyFlags : [])
    const isSpike = flags.has('cost_spike_10pct')
    const isDrop = flags.has('cost_drop_10pct')
    const isNew = flags.has('new_product_no_prev_cost')
    if (isSpike) bucket.spike += 1
    if (isDrop) bucket.drop += 1
    if (isNew) bucket.newProduct += 1
    if (flags.has('no_pallet_savings')) bucket.noPalletSavings += 1
    if (!isSpike && !isDrop && !isNew) bucket.normal += 1

    const skuSet = batchesBySku.get(item.sku) ?? new Set<string>()
    skuSet.add(item.batchId)
    batchesBySku.set(item.sku, skuSet)
  }

  let multiBatchSkuCount = 0
  for (const batchSet of batchesBySku.values()) {
    if (batchSet.size > 1) multiBatchSkuCount += 1
  }

  const summary: CostImportGlobalSummary = {
    batchCount: batchRows.length,
    totalItems: 0,
    pendingCount: 0,
    confirmedCount: 0,
    heldCount: 0,
    spikeCount: 0,
    dropCount: 0,
    newProductCount: 0,
    noPalletSavingsCount: 0,
    normalCount: 0,
    multiBatchSkuCount,
  }

  const batches: CostImportBatchSummaryRow[] = batchRows.map((row) => {
    const st = statsByBatch.get(row.id) ?? {
      total: 0,
      pending: 0,
      confirmed: 0,
      held: 0,
      spike: 0,
      drop: 0,
      newProduct: 0,
      noPalletSavings: 0,
      normal: 0,
    }
    summary.totalItems += st.total
    summary.pendingCount += st.pending
    summary.confirmedCount += st.confirmed
    summary.heldCount += st.held
    summary.spikeCount += st.spike
    summary.dropCount += st.drop
    summary.newProductCount += st.newProduct
    summary.noPalletSavingsCount += st.noPalletSavings
    summary.normalCount += st.normal

    return {
      id: row.id,
      batchCode: row.batchCode,
      title: row.title,
      arrivalDate: row.arrivalDate ?? null,
      loadingType: (row.loadingType as CostImportLoadingType) ?? 'pallet',
      totalBlCbm: toFiniteNumber(row.totalBlCbm),
      namhwaTotalKrw: row.namhwaTotalKrw ?? null,
      importVatKrw: row.importVatKrw ?? null,
      inlandTransportKrw: row.inlandTransportKrw ?? null,
      allocatedLogisticsAd1Krw: row.allocatedLogisticsAd1Krw ?? null,
      isProvisional: Boolean(row.isProvisional),
      itemCount: st.total || row.itemCount,
      status: (row.status as CostImportBatchStatus) ?? 'pending_review',
      notes: row.notes ?? null,
      pendingCount: st.pending,
      confirmedCount: st.confirmed,
      heldCount: st.held,
      spikeCount: st.spike,
      dropCount: st.drop,
      newProductCount: st.newProduct,
      noPalletSavingsCount: st.noPalletSavings,
      normalCount: st.normal,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }
  })

  return { batches, summary }
}

export async function listCostImportBatchItems(
  workspaceUserId: string,
  filters: {
    batchId?: string | null
    batchCode?: string | null
    sku?: string | null
    confirmStatus?: string | null
    anomaly?: string | null
    q?: string | null
    limit?: number
  } = {},
): Promise<CostImportBatchItemView[]> {
  const rows = await db
    .select({
      item: costImportBatchItems,
      batchCode: costImportBatches.batchCode,
      batchTitle: costImportBatches.title,
      arrivalDate: costImportBatches.arrivalDate,
      loadingType: costImportBatches.loadingType,
      isProvisional: costImportBatches.isProvisional,
    })
    .from(costImportBatchItems)
    .innerJoin(costImportBatches, eq(costImportBatchItems.batchId, costImportBatches.id))
    .where(eq(costImportBatchItems.userId, workspaceUserId))
    .orderBy(
      desc(costImportBatches.arrivalDate),
      desc(costImportBatches.batchCode),
      asc(costImportBatchItems.lineNo),
    )

  // Compute global SKU occurrence counts across all batches in workspace
  const skuBatchesMap = new Map<string, Set<string>>()
  const skuRowCountMap = new Map<string, number>()
  for (const r of rows) {
    const sku = r.item.sku
    const set = skuBatchesMap.get(sku) ?? new Set<string>()
    set.add(r.item.batchId)
    skuBatchesMap.set(sku, set)
    skuRowCountMap.set(sku, (skuRowCountMap.get(sku) ?? 0) + 1)
  }

  const batchIdFilter = filters.batchId?.trim() || null
  const batchCodeFilter = filters.batchCode?.trim() || null
  const skuFilter = filters.sku?.trim().toLowerCase() || null
  const confirmStatusFilter = filters.confirmStatus?.trim() || null
  const anomalyFilter = filters.anomaly?.trim() || null
  const qLower = filters.q?.trim().toLowerCase() || null

  const filtered: CostImportBatchItemView[] = []
  for (const r of rows) {
    const it = r.item
    const flags = Array.isArray(it.anomalyFlags) ? it.anomalyFlags : []
    const skuBatchCount = skuBatchesMap.get(it.sku)?.size ?? 1
    const skuOccurrenceCount = skuRowCountMap.get(it.sku) ?? 1

    if (batchIdFilter && it.batchId !== batchIdFilter) continue
    if (batchCodeFilter && r.batchCode !== batchCodeFilter) continue
    if (skuFilter && it.sku.toLowerCase() !== skuFilter) continue
    if (
      confirmStatusFilter
      && confirmStatusFilter !== 'all'
      && it.confirmStatus !== confirmStatusFilter
    ) {
      continue
    }

    if (anomalyFilter && anomalyFilter !== 'all') {
      const flagSet = new Set(flags)
      if (anomalyFilter === 'anomalies') {
        if (
          !flagSet.has('cost_spike_10pct')
          && !flagSet.has('cost_drop_10pct')
          && !flagSet.has('new_product_no_prev_cost')
        ) {
          continue
        }
      } else if (anomalyFilter === 'spike') {
        if (!flagSet.has('cost_spike_10pct')) continue
      } else if (anomalyFilter === 'drop') {
        if (!flagSet.has('cost_drop_10pct')) continue
      } else if (anomalyFilter === 'new_product') {
        if (!flagSet.has('new_product_no_prev_cost')) continue
      } else if (anomalyFilter === 'multi_batch') {
        if (skuBatchCount < 2) continue
      }
    }

    if (qLower) {
      const haystack = [
        it.sku,
        it.productName,
        it.optionName ?? '',
        it.boxNo ?? '',
        it.palletTag ?? '',
        r.batchCode,
      ]
        .join(' ')
        .toLowerCase()
      if (!haystack.includes(qLower)) continue
    }

    const calculatedUnitCostKrw = toFiniteNumber(it.calculatedUnitCostKrw) ?? 0
    const previousUnitCostKrw = toFiniteNumber(it.previousUnitCostKrw)
    const diffKrw = toFiniteNumber(it.diffKrw)
    const diffPct = toFiniteNumber(it.diffPct)
    const unitPriceKrw = toFiniteNumber(it.unitPriceKrw)
    const cnShippingUnitKrw = toFiniteNumber(it.cnShippingUnitKrw)
    const krLogisticsUnitKrw = toFiniteNumber(it.krLogisticsUnitKrw)
    const allocatedCbm = toFiniteNumber(it.allocatedCbm)
    const loadingType = (r.loadingType as CostImportLoadingType) ?? 'pallet'

    const anomalyNote =
      it.anomalyNote
      ?? buildAutoAnomalyNote({
        loadingType,
        quantity: it.quantity,
        allocatedCbm,
        unitPriceKrw,
        cnShippingUnitKrw,
        krLogisticsUnitKrw,
        calculatedUnitCostKrw,
        previousUnitCostKrw,
        diffPct,
        anomalyFlags: flags,
      })

    filtered.push({
      id: it.id,
      batchId: it.batchId,
      batchCode: r.batchCode,
      batchTitle: r.batchTitle,
      arrivalDate: r.arrivalDate ?? null,
      loadingType,
      isProvisional: Boolean(r.isProvisional),
      lineNo: it.lineNo,
      productId: it.productId ?? null,
      boxNo: it.boxNo ?? null,
      boxCount: it.boxCount ?? null,
      palletTag: it.palletTag ?? null,
      sku: it.sku,
      productName: it.productName,
      optionName: it.optionName ?? null,
      quantity: it.quantity,
      warehouseType: it.warehouseType ?? null,
      location: it.location ?? null,
      weightKg: toFiniteNumber(it.weightKg),
      rawCbm: toFiniteNumber(it.rawCbm),
      allocatedCbm,
      exchangeRate: toFiniteNumber(it.exchangeRate),
      unitPriceCny: toFiniteNumber(it.unitPriceCny),
      unitPriceKrw,
      cnShippingUnitCny: toFiniteNumber(it.cnShippingUnitCny),
      cnShippingUnitKrw,
      krLogisticsTotalKrw: toFiniteNumber(it.krLogisticsTotalKrw),
      krLogisticsUnitKrw,
      calculatedUnitCostKrw,
      previousUnitCostKrw,
      diffKrw,
      diffPct,
      anomalyFlags: flags,
      anomalyNote,
      priceSource: it.priceSource ?? null,
      confirmStatus: (it.confirmStatus as CostImportConfirmStatus) ?? 'pending',
      confirmedAt: it.confirmedAt ? it.confirmedAt.toISOString() : null,
      confirmedBy: it.confirmedBy ?? null,
      appliedMasterCostBeforeKrw: toFiniteNumber(it.appliedMasterCostBeforeKrw),
      skuBatchCount,
      skuOccurrenceCount,
      createdAt: it.createdAt.toISOString(),
      updatedAt: it.updatedAt.toISOString(),
    })

    if (filters.limit && filtered.length >= filters.limit) break
  }

  return filtered
}

export async function getSkuCostBatchTimeline(
  workspaceUserId: string,
  sku: string,
): Promise<CostImportSkuTimelineEntry[]> {
  const trimmedSku = sku.trim()
  if (!trimmedSku) return []

  const rows = await db
    .select({
      item: costImportBatchItems,
      batchCode: costImportBatches.batchCode,
      batchTitle: costImportBatches.title,
      arrivalDate: costImportBatches.arrivalDate,
      loadingType: costImportBatches.loadingType,
      isProvisional: costImportBatches.isProvisional,
    })
    .from(costImportBatchItems)
    .innerJoin(costImportBatches, eq(costImportBatchItems.batchId, costImportBatches.id))
    .where(
      and(
        eq(costImportBatchItems.userId, workspaceUserId),
        eq(costImportBatchItems.sku, trimmedSku),
      ),
    )
    .orderBy(
      asc(costImportBatches.arrivalDate),
      asc(costImportBatches.batchCode),
      asc(costImportBatchItems.lineNo),
    )

  return rows.map((r) => ({
    itemId: r.item.id,
    batchId: r.item.batchId,
    batchCode: r.batchCode,
    batchTitle: r.batchTitle,
    arrivalDate: r.arrivalDate ?? null,
    loadingType: (r.loadingType as CostImportLoadingType) ?? 'pallet',
    isProvisional: Boolean(r.isProvisional),
    lineNo: r.item.lineNo,
    boxNo: r.item.boxNo ?? null,
    palletTag: r.item.palletTag ?? null,
    sku: r.item.sku,
    productName: r.item.productName,
    optionName: r.item.optionName ?? null,
    quantity: r.item.quantity,
    allocatedCbm: toFiniteNumber(r.item.allocatedCbm),
    exchangeRate: toFiniteNumber(r.item.exchangeRate),
    unitPriceCny: toFiniteNumber(r.item.unitPriceCny),
    unitPriceKrw: toFiniteNumber(r.item.unitPriceKrw),
    cnShippingUnitKrw: toFiniteNumber(r.item.cnShippingUnitKrw),
    krLogisticsUnitKrw: toFiniteNumber(r.item.krLogisticsUnitKrw),
    calculatedUnitCostKrw: toFiniteNumber(r.item.calculatedUnitCostKrw) ?? 0,
    previousUnitCostKrw: toFiniteNumber(r.item.previousUnitCostKrw),
    diffKrw: toFiniteNumber(r.item.diffKrw),
    diffPct: toFiniteNumber(r.item.diffPct),
    anomalyFlags: Array.isArray(r.item.anomalyFlags) ? r.item.anomalyFlags : [],
    anomalyNote: r.item.anomalyNote ?? null,
    confirmStatus: (r.item.confirmStatus as CostImportConfirmStatus) ?? 'pending',
    confirmedAt: r.item.confirmedAt ? r.item.confirmedAt.toISOString() : null,
    confirmedBy: r.item.confirmedBy ?? null,
  }))
}

export async function listCostImportHistoryBySkus(
  workspaceUserId: string,
  skus: string[],
): Promise<Map<string, CostImportSkuTimelineEntry[]>> {
  const uniqueSkus = Array.from(new Set(skus.map((s) => s.trim()).filter(Boolean)))
  const map = new Map<string, CostImportSkuTimelineEntry[]>()
  if (uniqueSkus.length === 0) return map

  try {
    for (const skuChunk of chunks(uniqueSkus, 500)) {
      const rows = await db
        .select({
          item: costImportBatchItems,
          batchCode: costImportBatches.batchCode,
          batchTitle: costImportBatches.title,
          arrivalDate: costImportBatches.arrivalDate,
          loadingType: costImportBatches.loadingType,
          isProvisional: costImportBatches.isProvisional,
        })
        .from(costImportBatchItems)
        .innerJoin(costImportBatches, eq(costImportBatchItems.batchId, costImportBatches.id))
        .where(
          and(
            eq(costImportBatchItems.userId, workspaceUserId),
            inArray(costImportBatchItems.sku, skuChunk),
          ),
        )
        .orderBy(
          asc(costImportBatches.arrivalDate),
          asc(costImportBatches.batchCode),
          asc(costImportBatchItems.lineNo),
        )

      for (const r of rows) {
        const entry: CostImportSkuTimelineEntry = {
          itemId: r.item.id,
          batchId: r.item.batchId,
          batchCode: r.batchCode,
          batchTitle: r.batchTitle,
          arrivalDate: r.arrivalDate ?? null,
          loadingType: (r.loadingType as CostImportLoadingType) ?? 'pallet',
          isProvisional: Boolean(r.isProvisional),
          lineNo: r.item.lineNo,
          boxNo: r.item.boxNo ?? null,
          palletTag: r.item.palletTag ?? null,
          sku: r.item.sku,
          productName: r.item.productName,
          optionName: r.item.optionName ?? null,
          quantity: r.item.quantity,
          allocatedCbm: toFiniteNumber(r.item.allocatedCbm),
          exchangeRate: toFiniteNumber(r.item.exchangeRate),
          unitPriceCny: toFiniteNumber(r.item.unitPriceCny),
          unitPriceKrw: toFiniteNumber(r.item.unitPriceKrw),
          cnShippingUnitKrw: toFiniteNumber(r.item.cnShippingUnitKrw),
          krLogisticsUnitKrw: toFiniteNumber(r.item.krLogisticsUnitKrw),
          calculatedUnitCostKrw: toFiniteNumber(r.item.calculatedUnitCostKrw) ?? 0,
          previousUnitCostKrw: toFiniteNumber(r.item.previousUnitCostKrw),
          diffKrw: toFiniteNumber(r.item.diffKrw),
          diffPct: toFiniteNumber(r.item.diffPct),
          anomalyFlags: Array.isArray(r.item.anomalyFlags) ? r.item.anomalyFlags : [],
          anomalyNote: r.item.anomalyNote ?? null,
          confirmStatus: (r.item.confirmStatus as CostImportConfirmStatus) ?? 'pending',
          confirmedAt: r.item.confirmedAt ? r.item.confirmedAt.toISOString() : null,
          confirmedBy: r.item.confirmedBy ?? null,
        }
        const list = map.get(entry.sku) ?? []
        list.push(entry)
        map.set(entry.sku, list)
      }
    }
  } catch (error) {
    // Gracefully fall back if 0081 migration hasn't been applied in an isolated test schema
    const msg = error instanceof Error ? error.message : String(error)
    if (msg.includes('cost_import_batch')) return map
    throw error
  }

  return map
}

export async function countPendingCostImportItems(workspaceUserId: string): Promise<number> {
  try {
    const [row] = await db
      .select({ value: sql<number>`COUNT(*)::int` })
      .from(costImportBatchItems)
      .where(
        and(
          eq(costImportBatchItems.userId, workspaceUserId),
          eq(costImportBatchItems.confirmStatus, 'pending'),
        ),
      )
    return Number(row?.value ?? 0)
  } catch {
    return 0
  }
}
