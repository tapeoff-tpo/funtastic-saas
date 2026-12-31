/**
 * Trade shipment 4-stage pipeline domain model & DB service:
 *   Stage 1: Cargo specs & loading type (B/L, ETD/ETA, cartons, CBM, weight, bulk_manual vs pallet)
 *   Stage 2: UNI-PASS customs clearance (status, clearedAt, cargoMtNo, progress summary)
 *   Stage 3: Freight24 (15887924.com) competitive dispatch (5t vs 2.5t x 2 orders, adopted/cancelled, fares, driver)
 *   Stage 4: Pickle.app driver call & pickup/arrival ETA (bulkManualConfirmed, Incheon Hang-dong 7-ga -> Gwangju Jik-dong warehouse)
 *
 * Non-destructive guarantees:
 * - Preserves all existing `china_outbound_shipments` rows and merges unlinked voyages seamlessly.
 * - Partial upserts & dispatch-result updates NEVER overwrite omitted fields with null/defaults.
 * - Phone numbers in `driverPhone` and `callSummary`/`memo` are ALWAYS masked (`010-****-1234`).
 */

import { and, desc, eq, ne, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  chinaOutboundBoxes,
  chinaOutboundPallets,
  chinaOutboundShipments,
  tradeShipments,
  type TradeFreight24OrderEntry,
} from '@/lib/db/schema'
import { calculateChinaOutboundBoxCbm, dimensionNumber } from '@/lib/purchasing/china-outbound-dimensions'
import { maskPhoneNumber, maskPhoneNumbersInJson, maskPhoneNumbersInText } from './phone-mask'

export const TRADE_LOADING_TYPES = ['bulk_manual', 'pallet'] as const
export type TradeLoadingType = (typeof TRADE_LOADING_TYPES)[number]

export const TRADE_CUSTOMS_STATUSES = ['pending', 'in_clearance', 'cleared', 'hold'] as const
export type TradeCustomsStatus = (typeof TRADE_CUSTOMS_STATUSES)[number]

export const TRADE_DISPATCH_STATUSES = [
  'none',
  'quoted',
  'registered',
  'assigned',
  'driver_confirmed',
  'cancelled',
  'completed',
] as const
export type TradeDispatchStatus = (typeof TRADE_DISPATCH_STATUSES)[number]

export const TRADE_PICKLE_CALL_STATUSES = [
  'none',
  'pending',
  'calling',
  'completed',
  'no_answer',
  'declined',
  'failed',
] as const
export type TradePickleCallStatus = (typeof TRADE_PICKLE_CALL_STATUSES)[number]

export const TRADE_SOURCES = ['manual', 'bot', 'china_outbound', 'unipass'] as const
export type TradeSource = (typeof TRADE_SOURCES)[number]

export const FREIGHT24_ORDER_STATUSES = [
  'registered',
  'adopted',
  'assigned',
  'cancelled',
  'cancelled_competing',
  'completed',
] as const
export type Freight24OrderStatus = (typeof FREIGHT24_ORDER_STATUSES)[number]

export const DEFAULT_PICKUP_LOCATION = '인천 항동7가'
export const DEFAULT_ARRIVAL_LOCATION = '광주 직동창고'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/
const KST_DATETIME_RE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/

export interface TradeShipmentView {
  id: string
  chinaOutboundShipmentId: string | null
  chinaOutboundStatus: string | null
  shipmentCode: string | null
  title: string
  blNumber: string | null
  normalizedBlNumber: string | null
  departureDate: string | null
  expectedArrivalDate: string | null
  cartonCount: number | null
  cbm: number | null
  grossWeightKg: number | null
  loadingType: TradeLoadingType
  forwarderName: string | null
  originPort: string | null
  destinationPort: string | null
  customsStatus: TradeCustomsStatus
  customsClearedAt: string | null
  cargoMtNo: string | null
  customsProgressSummary: string | null
  customsSyncedAt: string | null
  dispatchStatus: TradeDispatchStatus
  freight24OrderIds: TradeFreight24OrderEntry[]
  confirmedVehicleType: string | null
  confirmedTonnage: string | null
  initialFareKrw: number | null
  agreedFareKrw: number | null
  fareDeltaKrw: number | null
  driverName: string | null
  vehicleNumber: string | null
  driverPhoneMasked: string | null
  pickleCallStatus: TradePickleCallStatus
  bulkManualConfirmed: boolean | null
  pickupLocation: string
  pickupEta: string | null
  arrivalLocation: string
  arrivalEta: string | null
  callSummary: string | null
  pickleCalledAt: string | null
  memo: string | null
  source: TradeSource
  updatedBy: string | null
  createdAt: string
  updatedAt: string
  isVirtualChinaOutbound?: boolean
}

export interface TradeShipmentsSummary {
  total: number
  customsInProgressOrCleared: number
  customsCleared: number
  customsHold: number
  dispatchActiveOrConfirmed: number
  dispatchConfirmed: number
  pickleConfirmed: number
  bulkManualCount: number
  upcomingEtaCount: number
}

export function normalizeBlNumber(raw?: string | null): string | null {
  if (!raw) return null
  const normalized = raw
    .normalize('NFKC')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '')
  return normalized || null
}

function isOptionalTableMissingError(error: unknown): boolean {
  const code = (error as { code?: string; cause?: { code?: string } } | null)?.code
    ?? (error as { cause?: { code?: string } } | null)?.cause?.code
  if (code === '42P01') return true
  const message = error instanceof Error ? error.message : String(error)
  return /relation\s+"[^"]+"\s+does not exist/i.test(message)
}

function hasAnyKey(obj: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.some((k) => Object.prototype.hasOwnProperty.call(obj, k) && obj[k] !== undefined)
}

function pickValue(obj: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined) {
      return obj[key]
    }
  }
  return undefined
}

function parseOptionalString(val: unknown, maxLen: number): string | null | undefined {
  if (val === undefined) return undefined
  if (val === null) return null
  const str = String(val).trim()
  if (!str) return null
  return str.slice(0, maxLen)
}

function parseOptionalDateOnly(val: unknown): { ok: true; value: string | null | undefined } | { ok: false; error: string } {
  if (val === undefined) return { ok: true, value: undefined }
  if (val === null || val === '') return { ok: true, value: null }
  const str = String(val).trim()
  if (!str) return { ok: true, value: null }
  if (DATE_ONLY_RE.test(str)) return { ok: true, value: str }
  // Accept YYYYMMDD or ISO datetime -> extract KST date
  const compact = str.replace(/[./]/g, '-')
  if (DATE_ONLY_RE.test(compact)) return { ok: true, value: compact }
  if (/^\d{8}$/.test(str)) {
    return { ok: true, value: `${str.slice(0, 4)}-${str.slice(4, 6)}-${str.slice(6, 8)}` }
  }
  const dt = new Date(str)
  if (!Number.isNaN(dt.getTime())) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(dt)
    const y = parts.find((p) => p.type === 'year')?.value
    const m = parts.find((p) => p.type === 'month')?.value
    const d = parts.find((p) => p.type === 'day')?.value
    if (y && m && d) return { ok: true, value: `${y}-${m}-${d}` }
  }
  return { ok: false, error: `날짜 형식이 올바르지 않습니다: ${str}` }
}

export function parseOptionalTimestamp(
  val: unknown,
): { ok: true; value: Date | null | undefined } | { ok: false; error: string } {
  if (val === undefined) return { ok: true, value: undefined }
  if (val === null || val === '') return { ok: true, value: null }
  if (val instanceof Date) {
    return Number.isNaN(val.getTime())
      ? { ok: false, error: '유효하지 않은 시각입니다.' }
      : { ok: true, value: val }
  }
  const str = String(val).trim()
  if (!str) return { ok: true, value: null }

  // Local KST datetime string without timezone (e.g., "2026-12-31 14:30" or "2026-12-31T14:30")
  const kstMatch = str.match(KST_DATETIME_RE)
  if (kstMatch) {
    const iso = `${kstMatch[1]}T${kstMatch[2]}:${kstMatch[3] ?? '00'}+09:00`
    const parsed = new Date(iso)
    if (!Number.isNaN(parsed.getTime())) return { ok: true, value: parsed }
  }

  // Date-only string -> midnight KST
  if (DATE_ONLY_RE.test(str)) {
    const parsed = new Date(`${str}T00:00:00+09:00`)
    if (!Number.isNaN(parsed.getTime())) return { ok: true, value: parsed }
  }

  const parsed = new Date(str)
  if (Number.isNaN(parsed.getTime())) {
    return { ok: false, error: `시각 형식이 올바르지 않습니다: ${str}` }
  }
  return { ok: true, value: parsed }
}

function parseOptionalNonNegInt(
  val: unknown,
  fieldLabel: string,
): { ok: true; value: number | null | undefined } | { ok: false; error: string } {
  if (val === undefined) return { ok: true, value: undefined }
  if (val === null || val === '') return { ok: true, value: null }
  const cleaned = typeof val === 'string' ? val.replace(/[,원\s]/g, '').trim() : val
  if (cleaned === '') return { ok: true, value: null }
  const num = Number(cleaned)
  if (!Number.isFinite(num) || num < 0 || !Number.isInteger(Math.round(num))) {
    return { ok: false, error: `${fieldLabel} 값은 0 이상의 정수여야 합니다.` }
  }
  return { ok: true, value: Math.round(num) }
}

function parseOptionalNonNegDecimal(
  val: unknown,
  fieldLabel: string,
): { ok: true; value: string | null | undefined } | { ok: false; error: string } {
  if (val === undefined) return { ok: true, value: undefined }
  if (val === null || val === '') return { ok: true, value: null }
  const cleaned = typeof val === 'string' ? val.replace(/[,\s]/g, '').trim() : val
  if (cleaned === '') return { ok: true, value: null }
  const num = Number(cleaned)
  if (!Number.isFinite(num) || num < 0) {
    return { ok: false, error: `${fieldLabel} 값은 0 이상의 숫자여야 합니다.` }
  }
  return { ok: true, value: String(Number(num.toFixed(3))) }
}

function parseEnum<T extends string>(
  val: unknown,
  allowed: readonly T[],
  fieldLabel: string,
  aliases?: Record<string, T>,
): { ok: true; value: T | undefined } | { ok: false; error: string } {
  if (val === undefined || val === null || val === '') {
    return { ok: true, value: undefined }
  }
  const raw = String(val).trim()
  const lower = raw.toLowerCase()
  if ((allowed as readonly string[]).includes(lower)) {
    return { ok: true, value: lower as T }
  }
  if (aliases && aliases[lower]) {
    return { ok: true, value: aliases[lower] }
  }
  if (aliases && aliases[raw]) {
    return { ok: true, value: aliases[raw] }
  }
  return {
    ok: false,
    error: `${fieldLabel} 값이 허용되지 않습니다(${raw}). 허용값: ${allowed.join(', ')}`,
  }
}

function parseOptionalBoolean(
  val: unknown,
  fieldLabel: string,
): { ok: true; value: boolean | null | undefined } | { ok: false; error: string } {
  if (val === undefined) return { ok: true, value: undefined }
  if (val === null || val === '') return { ok: true, value: null }
  if (typeof val === 'boolean') return { ok: true, value: val }
  const s = String(val).trim().toLowerCase()
  if (['true', '1', 'yes', 'y', '수락', '확인', '가능'].includes(s)) return { ok: true, value: true }
  if (['false', '0', 'no', 'n', '거절', '불가'].includes(s)) return { ok: true, value: false }
  return { ok: false, error: `${fieldLabel} 값은 boolean(true/false/null)이어야 합니다.` }
}

function normalizeFreight24OrderStatus(raw: unknown): Freight24OrderStatus {
  const s = String(raw ?? '').trim().toLowerCase()
  if (s === 'adopted' || s === '채택' || s === '선배차채택') return 'adopted'
  if (s === 'assigned' || s === '배차확정' || s === '배차완료') return 'assigned'
  if (s === 'cancelled_competing' || s === '경합취소' || s === 'competing_cancelled') return 'cancelled_competing'
  if (s === 'cancelled' || s === 'canceled' || s === '취소') return 'cancelled'
  if (s === 'completed' || s === '완료' || s === '운송완료') return 'completed'
  return 'registered'
}

export function normalizeFreight24OrderList(raw: unknown): TradeFreight24OrderEntry[] {
  if (!Array.isArray(raw)) return []
  const byId = new Map<string, TradeFreight24OrderEntry>()

  for (const item of raw) {
    if (typeof item === 'string' || typeof item === 'number') {
      const orderId = String(item).trim()
      if (!orderId) continue
      if (!byId.has(orderId)) {
        byId.set(orderId, {
          orderId,
          status: 'registered',
        })
      }
      continue
    }

    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>
      const orderIdRaw = pickValue(rec, ['orderId', 'order_id', 'id', 'orderNo', 'order_no'])
      const orderId = orderIdRaw != null ? String(orderIdRaw).trim() : ''
      if (!orderId) continue

      const fareRaw = pickValue(rec, ['fareKrw', 'fare_krw', 'fare', 'amount'])
      const fareParsed = fareRaw != null && fareRaw !== '' ? Number(String(fareRaw).replace(/[,원\s]/g, '')) : null
      const fareKrw = fareParsed != null && Number.isFinite(fareParsed) && fareParsed >= 0 ? Math.round(fareParsed) : null

      const cancelReasonRaw = parseOptionalString(
        pickValue(rec, ['cancelReason', 'cancel_reason', 'reason']),
        300,
      )

      const entry: TradeFreight24OrderEntry = {
        orderId,
        strategy: parseOptionalString(pickValue(rec, ['strategy', 'dispatchStrategy']), 80) ?? null,
        tonnage: parseOptionalString(pickValue(rec, ['tonnage', 'ton']), 60) ?? null,
        vehicleType: parseOptionalString(pickValue(rec, ['vehicleType', 'vehicle_type', 'carType']), 80) ?? null,
        status: normalizeFreight24OrderStatus(pickValue(rec, ['status', 'orderStatus'])),
        fareKrw,
        cancelReason: cancelReasonRaw ? maskPhoneNumbersInText(cancelReasonRaw) : null,
        updatedAt: parseOptionalString(pickValue(rec, ['updatedAt', 'updated_at']), 60) ?? new Date().toISOString(),
      }

      const prev = byId.get(orderId)
      if (prev) {
        byId.set(orderId, {
          orderId,
          strategy: entry.strategy ?? prev.strategy ?? null,
          tonnage: entry.tonnage ?? prev.tonnage ?? null,
          vehicleType: entry.vehicleType ?? prev.vehicleType ?? null,
          status: entry.status,
          fareKrw: entry.fareKrw ?? prev.fareKrw ?? null,
          cancelReason: entry.cancelReason ?? prev.cancelReason ?? null,
          updatedAt: entry.updatedAt ?? prev.updatedAt ?? null,
        })
      } else {
        byId.set(orderId, entry)
      }
    }
  }

  return [...byId.values()]
}

export function mergeFreight24Orders(
  existing: TradeFreight24OrderEntry[],
  incoming: TradeFreight24OrderEntry[] | undefined,
  options: {
    replace?: boolean
    adoptedOrderId?: string | null
    cancelledOrderIds?: Array<{ orderId: string; cancelReason?: string | null }>
    nowIso?: string
  } = {},
): TradeFreight24OrderEntry[] {
  const nowIso = options.nowIso ?? new Date().toISOString()
  const baseList = options.replace ? [] : existing.map((item) => ({ ...item }))
  const byId = new Map<string, TradeFreight24OrderEntry>(baseList.map((e) => [e.orderId, e]))

  if (incoming) {
    for (const item of incoming) {
      const prev = byId.get(item.orderId)
      if (prev) {
        byId.set(item.orderId, {
          orderId: item.orderId,
          strategy: item.strategy ?? prev.strategy ?? null,
          tonnage: item.tonnage ?? prev.tonnage ?? null,
          vehicleType: item.vehicleType ?? prev.vehicleType ?? null,
          status: item.status || prev.status,
          fareKrw: item.fareKrw ?? prev.fareKrw ?? null,
          cancelReason: item.cancelReason !== undefined && item.cancelReason !== null
            ? maskPhoneNumbersInText(item.cancelReason)
            : prev.cancelReason ?? null,
          updatedAt: item.updatedAt ?? nowIso,
        })
      } else {
        byId.set(item.orderId, {
          ...item,
          cancelReason: item.cancelReason ? maskPhoneNumbersInText(item.cancelReason) : null,
          updatedAt: item.updatedAt ?? nowIso,
        })
      }
    }
  }

  if (options.adoptedOrderId) {
    const id = options.adoptedOrderId.trim()
    if (id) {
      const prev = byId.get(id)
      byId.set(id, {
        orderId: id,
        strategy: prev?.strategy ?? null,
        tonnage: prev?.tonnage ?? null,
        vehicleType: prev?.vehicleType ?? null,
        status: 'adopted',
        fareKrw: prev?.fareKrw ?? null,
        cancelReason: null,
        updatedAt: nowIso,
      })
    }
  }

  if (options.cancelledOrderIds && options.cancelledOrderIds.length > 0) {
    for (const cancelItem of options.cancelledOrderIds) {
      const id = cancelItem.orderId.trim()
      if (!id) continue
      const prev = byId.get(id)
      const isCompeting = Boolean(options.adoptedOrderId && options.adoptedOrderId !== id)
      const reason = cancelItem.cancelReason
        ? maskPhoneNumbersInText(cancelItem.cancelReason)
        : prev?.cancelReason ?? (isCompeting ? `${options.adoptedOrderId} 선배차 채택으로 경합 취소` : null)
      byId.set(id, {
        orderId: id,
        strategy: prev?.strategy ?? null,
        tonnage: prev?.tonnage ?? null,
        vehicleType: prev?.vehicleType ?? null,
        status: isCompeting ? 'cancelled_competing' : 'cancelled',
        fareKrw: prev?.fareKrw ?? null,
        cancelReason: reason,
        updatedAt: nowIso,
      })
    }
  }

  return [...byId.values()]
}

export interface ParsedTradeShipmentPatch {
  id?: string
  chinaOutboundShipmentId?: string | null
  shipmentCode?: string | null
  title?: string | null
  blNumber?: string | null
  departureDate?: string | null
  expectedArrivalDate?: string | null
  cartonCount?: number | null
  cbm?: string | null
  grossWeightKg?: string | null
  loadingType?: TradeLoadingType
  forwarderName?: string | null
  originPort?: string | null
  destinationPort?: string | null
  customsStatus?: TradeCustomsStatus
  customsClearedAt?: Date | null
  cargoMtNo?: string | null
  customsProgressSummary?: string | null
  customsSyncedAt?: Date | null
  customsRawPayload?: Record<string, unknown> | null
  dispatchStatus?: TradeDispatchStatus
  freight24OrderIds?: TradeFreight24OrderEntry[]
  replaceFreight24Orders?: boolean
  adoptedOrderId?: string | null
  cancelledOrderIds?: Array<{ orderId: string; cancelReason?: string | null }>
  confirmedVehicleType?: string | null
  confirmedTonnage?: string | null
  initialFareKrw?: number | null
  agreedFareKrw?: number | null
  driverName?: string | null
  vehicleNumber?: string | null
  driverPhoneMasked?: string | null
  pickleCallStatus?: TradePickleCallStatus
  bulkManualConfirmed?: boolean | null
  pickupLocation?: string | null
  pickupEta?: Date | null
  arrivalLocation?: string | null
  arrivalEta?: Date | null
  callSummary?: string | null
  pickleCalledAt?: Date | null
  memo?: string | null
  source?: TradeSource
}

const LOADING_TYPE_ALIASES: Record<string, TradeLoadingType> = {
  bulk: 'bulk_manual',
  manual: 'bulk_manual',
  '무파레트': 'bulk_manual',
  '까대기': 'bulk_manual',
  '무파레트 까대기': 'bulk_manual',
  '파레트': 'pallet',
  '파렛트': 'pallet',
}

const CUSTOMS_STATUS_ALIASES: Record<string, TradeCustomsStatus> = {
  '통관대기': 'pending',
  '대기': 'pending',
  '통관진행중': 'in_clearance',
  '진행중': 'in_clearance',
  '수입신고수리': 'cleared',
  '수입신고 수리': 'cleared',
  '수리': 'cleared',
  '통관완료': 'cleared',
  '검사': 'hold',
  '보류': 'hold',
  '검사/보류': 'hold',
}

const DISPATCH_STATUS_ALIASES: Record<string, TradeDispatchStatus> = {
  '미배차': 'none',
  '견적': 'quoted',
  '배차등록': 'registered',
  '배차중': 'registered',
  '배차확정': 'assigned',
  '기사확정': 'driver_confirmed',
  '취소': 'cancelled',
  '운송완료': 'completed',
  '입고완료': 'completed',
}

const PICKLE_STATUS_ALIASES: Record<string, TradePickleCallStatus> = {
  '미통화': 'none',
  '대기': 'pending',
  '통화중': 'calling',
  '통화완료': 'completed',
  '부재중': 'no_answer',
  '거절': 'declined',
  '실패': 'failed',
}

function parseCancelledOrderIds(
  raw: unknown,
): Array<{ orderId: string; cancelReason?: string | null }> | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) return []
  const result: Array<{ orderId: string; cancelReason?: string | null }> = []
  for (const item of raw) {
    if (typeof item === 'string' || typeof item === 'number') {
      const id = String(item).trim()
      if (id) result.push({ orderId: id })
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>
      const idRaw = pickValue(rec, ['orderId', 'order_id', 'id'])
      const id = idRaw != null ? String(idRaw).trim() : ''
      if (id) {
        const reason = parseOptionalString(pickValue(rec, ['cancelReason', 'cancel_reason', 'reason']), 300)
        result.push({ orderId: id, cancelReason: reason ? maskPhoneNumbersInText(reason) : null })
      }
    }
  }
  return result
}

export function parseTradeShipmentPatch(
  raw: unknown,
): { ok: true; data: ParsedTradeShipmentPatch } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '항차 데이터는 JSON 객체여야 합니다.' }
  }
  const obj = raw as Record<string, unknown>
  const patch: ParsedTradeShipmentPatch = {}

  if (hasAnyKey(obj, ['id'])) {
    const idVal = parseOptionalString(obj.id, 120)
    if (idVal) patch.id = idVal
  }
  if (hasAnyKey(obj, ['chinaOutboundShipmentId', 'china_outbound_shipment_id'])) {
    const v = parseOptionalString(pickValue(obj, ['chinaOutboundShipmentId', 'china_outbound_shipment_id']), 120)
    if (v && !UUID_RE.test(v)) {
      return { ok: false, error: 'chinaOutboundShipmentId는 유효한 UUID여야 합니다.' }
    }
    patch.chinaOutboundShipmentId = v
  }
  if (hasAnyKey(obj, ['shipmentCode', 'shipment_code', 'shipmentNo', 'shipment_no'])) {
    patch.shipmentCode = parseOptionalString(
      pickValue(obj, ['shipmentCode', 'shipment_code', 'shipmentNo', 'shipment_no']),
      120,
    )
  }
  if (hasAnyKey(obj, ['title', 'displayName', 'display_name', 'name'])) {
    patch.title = parseOptionalString(pickValue(obj, ['title', 'displayName', 'display_name', 'name']), 300)
  }
  if (hasAnyKey(obj, ['blNumber', 'bl_number', 'hblNo', 'mblNo', 'blNo'])) {
    patch.blNumber = parseOptionalString(
      pickValue(obj, ['blNumber', 'bl_number', 'hblNo', 'mblNo', 'blNo']),
      120,
    )
  }

  if (hasAnyKey(obj, ['departureDate', 'departure_date', 'etd'])) {
    const parsed = parseOptionalDateOnly(pickValue(obj, ['departureDate', 'departure_date', 'etd']))
    if (!parsed.ok) return parsed
    patch.departureDate = parsed.value
  }
  if (hasAnyKey(obj, ['expectedArrivalDate', 'expected_arrival_date', 'eta'])) {
    const parsed = parseOptionalDateOnly(pickValue(obj, ['expectedArrivalDate', 'expected_arrival_date', 'eta']))
    if (!parsed.ok) return parsed
    patch.expectedArrivalDate = parsed.value
  }

  if (hasAnyKey(obj, ['cartonCount', 'carton_count', 'boxCount', 'box_count'])) {
    const parsed = parseOptionalNonNegInt(
      pickValue(obj, ['cartonCount', 'carton_count', 'boxCount', 'box_count']),
      '박스수(cartonCount)',
    )
    if (!parsed.ok) return parsed
    patch.cartonCount = parsed.value
  }
  if (hasAnyKey(obj, ['cbm', 'totalCbm', 'total_cbm'])) {
    const parsed = parseOptionalNonNegDecimal(pickValue(obj, ['cbm', 'totalCbm', 'total_cbm']), '부피(cbm)')
    if (!parsed.ok) return parsed
    patch.cbm = parsed.value
  }
  if (hasAnyKey(obj, ['grossWeightKg', 'gross_weight_kg', 'weightKg', 'weight_kg'])) {
    const parsed = parseOptionalNonNegDecimal(
      pickValue(obj, ['grossWeightKg', 'gross_weight_kg', 'weightKg', 'weight_kg']),
      '총중량(grossWeightKg)',
    )
    if (!parsed.ok) return parsed
    patch.grossWeightKg = parsed.value
  }

  if (hasAnyKey(obj, ['loadingType', 'loading_type'])) {
    const parsed = parseEnum(
      pickValue(obj, ['loadingType', 'loading_type']),
      TRADE_LOADING_TYPES,
      '적재방식(loadingType)',
      LOADING_TYPE_ALIASES,
    )
    if (!parsed.ok) return parsed
    if (parsed.value !== undefined) patch.loadingType = parsed.value
  }

  if (hasAnyKey(obj, ['forwarderName', 'forwarder_name', 'forwarder'])) {
    patch.forwarderName = parseOptionalString(
      pickValue(obj, ['forwarderName', 'forwarder_name', 'forwarder']),
      200,
    )
  }
  if (hasAnyKey(obj, ['originPort', 'origin_port', 'loadingPort'])) {
    patch.originPort = parseOptionalString(pickValue(obj, ['originPort', 'origin_port', 'loadingPort']), 120)
  }
  if (hasAnyKey(obj, ['destinationPort', 'destination_port', 'arrivalPort'])) {
    patch.destinationPort = parseOptionalString(
      pickValue(obj, ['destinationPort', 'destination_port', 'arrivalPort']),
      120,
    )
  }

  // Stage 2: Customs
  if (hasAnyKey(obj, ['customsStatus', 'customs_status'])) {
    const parsed = parseEnum(
      pickValue(obj, ['customsStatus', 'customs_status']),
      TRADE_CUSTOMS_STATUSES,
      '통관 상태(customsStatus)',
      CUSTOMS_STATUS_ALIASES,
    )
    if (!parsed.ok) return parsed
    if (parsed.value !== undefined) patch.customsStatus = parsed.value
  }
  if (hasAnyKey(obj, ['customsClearedAt', 'customs_cleared_at'])) {
    const parsed = parseOptionalTimestamp(pickValue(obj, ['customsClearedAt', 'customs_cleared_at']))
    if (!parsed.ok) return parsed
    patch.customsClearedAt = parsed.value
  }
  if (hasAnyKey(obj, ['cargoMtNo', 'cargo_mt_no', 'cargMtNo'])) {
    patch.cargoMtNo = parseOptionalString(pickValue(obj, ['cargoMtNo', 'cargo_mt_no', 'cargMtNo']), 120)
  }
  if (hasAnyKey(obj, ['customsProgressSummary', 'customs_progress_summary', 'customsSummary'])) {
    const rawText = parseOptionalString(
      pickValue(obj, ['customsProgressSummary', 'customs_progress_summary', 'customsSummary']),
      1000,
    )
    patch.customsProgressSummary = rawText ? maskPhoneNumbersInText(rawText) : rawText
  }
  if (hasAnyKey(obj, ['customsSyncedAt', 'customs_synced_at'])) {
    const parsed = parseOptionalTimestamp(pickValue(obj, ['customsSyncedAt', 'customs_synced_at']))
    if (!parsed.ok) return parsed
    patch.customsSyncedAt = parsed.value
  }
  if (hasAnyKey(obj, ['customsRawPayload', 'customs_raw_payload'])) {
    const rawVal = pickValue(obj, ['customsRawPayload', 'customs_raw_payload'])
    if (rawVal === null) {
      patch.customsRawPayload = null
    } else if (rawVal && typeof rawVal === 'object' && !Array.isArray(rawVal)) {
      patch.customsRawPayload = maskPhoneNumbersInJson(rawVal as Record<string, unknown>)
    }
  }

  // Stage 3: Freight24 dispatch
  if (hasAnyKey(obj, ['dispatchStatus', 'dispatch_status'])) {
    const parsed = parseEnum(
      pickValue(obj, ['dispatchStatus', 'dispatch_status']),
      TRADE_DISPATCH_STATUSES,
      '배차 상태(dispatchStatus)',
      DISPATCH_STATUS_ALIASES,
    )
    if (!parsed.ok) return parsed
    if (parsed.value !== undefined) patch.dispatchStatus = parsed.value
  }
  if (hasAnyKey(obj, ['freight24OrderIds', 'freight24_order_ids', 'freight24Orders', 'freight24_orders'])) {
    const rawOrders = pickValue(obj, [
      'freight24OrderIds',
      'freight24_order_ids',
      'freight24Orders',
      'freight24_orders',
    ])
    if (!Array.isArray(rawOrders)) {
      return { ok: false, error: 'freight24OrderIds는 배열이어야 합니다.' }
    }
    patch.freight24OrderIds = normalizeFreight24OrderList(rawOrders)
  }
  if (hasAnyKey(obj, ['replaceFreight24Orders', 'replace_freight24_orders'])) {
    patch.replaceFreight24Orders = Boolean(pickValue(obj, ['replaceFreight24Orders', 'replace_freight24_orders']))
  }
  if (hasAnyKey(obj, ['adoptedOrderId', 'adopted_order_id'])) {
    patch.adoptedOrderId = parseOptionalString(pickValue(obj, ['adoptedOrderId', 'adopted_order_id']), 120)
  }
  if (hasAnyKey(obj, ['cancelledOrderIds', 'cancelled_order_ids'])) {
    patch.cancelledOrderIds = parseCancelledOrderIds(pickValue(obj, ['cancelledOrderIds', 'cancelled_order_ids']))
  }
  if (hasAnyKey(obj, ['confirmedVehicleType', 'confirmed_vehicle_type', 'vehicleType'])) {
    patch.confirmedVehicleType = parseOptionalString(
      pickValue(obj, ['confirmedVehicleType', 'confirmed_vehicle_type', 'vehicleType']),
      120,
    )
  }
  if (hasAnyKey(obj, ['confirmedTonnage', 'confirmed_tonnage', 'tonnage'])) {
    patch.confirmedTonnage = parseOptionalString(
      pickValue(obj, ['confirmedTonnage', 'confirmed_tonnage', 'tonnage']),
      80,
    )
  }
  if (hasAnyKey(obj, ['initialFareKrw', 'initial_fare_krw'])) {
    const parsed = parseOptionalNonNegInt(
      pickValue(obj, ['initialFareKrw', 'initial_fare_krw']),
      '시작 운임(initialFareKrw)',
    )
    if (!parsed.ok) return parsed
    patch.initialFareKrw = parsed.value
  }
  if (hasAnyKey(obj, ['agreedFareKrw', 'agreed_fare_krw', 'finalFareKrw', 'final_fare_krw'])) {
    const parsed = parseOptionalNonNegInt(
      pickValue(obj, ['agreedFareKrw', 'agreed_fare_krw', 'finalFareKrw', 'final_fare_krw']),
      '최종 합의 운임(agreedFareKrw)',
    )
    if (!parsed.ok) return parsed
    patch.agreedFareKrw = parsed.value
  }
  if (hasAnyKey(obj, ['driverName', 'driver_name'])) {
    patch.driverName = parseOptionalString(pickValue(obj, ['driverName', 'driver_name']), 120)
  }
  if (hasAnyKey(obj, ['vehicleNumber', 'vehicle_number', 'truckNumber'])) {
    patch.vehicleNumber = parseOptionalString(
      pickValue(obj, ['vehicleNumber', 'vehicle_number', 'truckNumber']),
      80,
    )
  }
  if (hasAnyKey(obj, ['driverPhone', 'driver_phone', 'driverPhoneMasked', 'driver_phone_masked'])) {
    const rawPhone = parseOptionalString(
      pickValue(obj, ['driverPhone', 'driver_phone', 'driverPhoneMasked', 'driver_phone_masked']),
      60,
    )
    patch.driverPhoneMasked = rawPhone ? maskPhoneNumber(rawPhone) : null
  }

  // Stage 4: Pickle driver call & ETA
  if (hasAnyKey(obj, ['pickleCallStatus', 'pickle_call_status'])) {
    const parsed = parseEnum(
      pickValue(obj, ['pickleCallStatus', 'pickle_call_status']),
      TRADE_PICKLE_CALL_STATUSES,
      '피클 통화 상태(pickleCallStatus)',
      PICKLE_STATUS_ALIASES,
    )
    if (!parsed.ok) return parsed
    if (parsed.value !== undefined) patch.pickleCallStatus = parsed.value
  }
  if (hasAnyKey(obj, ['bulkManualConfirmed', 'bulk_manual_confirmed'])) {
    const parsed = parseOptionalBoolean(
      pickValue(obj, ['bulkManualConfirmed', 'bulk_manual_confirmed']),
      '까대기 수락 여부(bulkManualConfirmed)',
    )
    if (!parsed.ok) return parsed
    patch.bulkManualConfirmed = parsed.value
  }
  if (hasAnyKey(obj, ['pickupLocation', 'pickup_location'])) {
    patch.pickupLocation = parseOptionalString(pickValue(obj, ['pickupLocation', 'pickup_location']), 200)
  }
  if (hasAnyKey(obj, ['pickupEta', 'pickup_eta'])) {
    const parsed = parseOptionalTimestamp(pickValue(obj, ['pickupEta', 'pickup_eta']))
    if (!parsed.ok) return parsed
    patch.pickupEta = parsed.value
  }
  if (hasAnyKey(obj, ['arrivalLocation', 'arrival_location'])) {
    patch.arrivalLocation = parseOptionalString(pickValue(obj, ['arrivalLocation', 'arrival_location']), 200)
  }
  if (hasAnyKey(obj, ['arrivalEta', 'arrival_eta'])) {
    const parsed = parseOptionalTimestamp(pickValue(obj, ['arrivalEta', 'arrival_eta']))
    if (!parsed.ok) return parsed
    patch.arrivalEta = parsed.value
  }
  if (hasAnyKey(obj, ['callSummary', 'call_summary'])) {
    const rawSummary = parseOptionalString(pickValue(obj, ['callSummary', 'call_summary']), 3000)
    patch.callSummary = rawSummary ? maskPhoneNumbersInText(rawSummary) : rawSummary
  }
  if (hasAnyKey(obj, ['pickleCalledAt', 'pickle_called_at'])) {
    const parsed = parseOptionalTimestamp(pickValue(obj, ['pickleCalledAt', 'pickle_called_at']))
    if (!parsed.ok) return parsed
    patch.pickleCalledAt = parsed.value
  }

  // Metadata
  if (hasAnyKey(obj, ['memo', 'notes'])) {
    const rawMemo = parseOptionalString(pickValue(obj, ['memo', 'notes']), 3000)
    patch.memo = rawMemo ? maskPhoneNumbersInText(rawMemo) : rawMemo
  }
  if (hasAnyKey(obj, ['source'])) {
    const parsed = parseEnum(obj.source, TRADE_SOURCES, 'source')
    if (!parsed.ok) return parsed
    if (parsed.value !== undefined) patch.source = parsed.value
  }

  return { ok: true, data: patch }
}

function toNumericOrNull(val: string | number | null | undefined): number | null {
  if (val === null || val === undefined || val === '') return null
  const n = Number(val)
  return Number.isFinite(n) ? n : null
}

function mapTradeRowToView(
  row: typeof tradeShipments.$inferSelect,
  chinaMeta?: { status: string | null },
): TradeShipmentView {
  const initialFareKrw = row.initialFareKrw ?? null
  const agreedFareKrw = row.agreedFareKrw ?? null
  const fareDeltaKrw =
    initialFareKrw != null && agreedFareKrw != null ? agreedFareKrw - initialFareKrw : null
  const normalizedOrders = normalizeFreight24OrderList(row.freight24OrderIds ?? [])

  return {
    id: row.id,
    chinaOutboundShipmentId: row.chinaOutboundShipmentId ?? null,
    chinaOutboundStatus: chinaMeta?.status ?? null,
    shipmentCode: row.shipmentCode ?? null,
    title: row.title || row.blNumber || row.shipmentCode || '무역 항차',
    blNumber: row.blNumber ?? null,
    normalizedBlNumber: row.normalizedBlNumber ?? null,
    departureDate: row.departureDate ?? null,
    expectedArrivalDate: row.expectedArrivalDate ?? null,
    cartonCount: row.cartonCount ?? null,
    cbm: toNumericOrNull(row.cbm),
    grossWeightKg: toNumericOrNull(row.grossWeightKg),
    loadingType: (row.loadingType === 'bulk_manual' ? 'bulk_manual' : 'pallet') as TradeLoadingType,
    forwarderName: row.forwarderName ?? null,
    originPort: row.originPort ?? null,
    destinationPort: row.destinationPort ?? null,
    customsStatus: (TRADE_CUSTOMS_STATUSES.includes(row.customsStatus as TradeCustomsStatus)
      ? row.customsStatus
      : 'pending') as TradeCustomsStatus,
    customsClearedAt: row.customsClearedAt ? row.customsClearedAt.toISOString() : null,
    cargoMtNo: row.cargoMtNo ?? null,
    customsProgressSummary: maskPhoneNumbersInText(row.customsProgressSummary ?? null),
    customsSyncedAt: row.customsSyncedAt ? row.customsSyncedAt.toISOString() : null,
    dispatchStatus: (TRADE_DISPATCH_STATUSES.includes(row.dispatchStatus as TradeDispatchStatus)
      ? row.dispatchStatus
      : 'none') as TradeDispatchStatus,
    freight24OrderIds: normalizedOrders,
    confirmedVehicleType: row.confirmedVehicleType ?? null,
    confirmedTonnage: row.confirmedTonnage ?? null,
    initialFareKrw,
    agreedFareKrw,
    fareDeltaKrw,
    driverName: row.driverName ?? null,
    vehicleNumber: row.vehicleNumber ?? null,
    driverPhoneMasked: maskPhoneNumber(row.driverPhoneMasked ?? null),
    pickleCallStatus: (TRADE_PICKLE_CALL_STATUSES.includes(row.pickleCallStatus as TradePickleCallStatus)
      ? row.pickleCallStatus
      : 'none') as TradePickleCallStatus,
    bulkManualConfirmed: row.bulkManualConfirmed ?? null,
    pickupLocation: row.pickupLocation || DEFAULT_PICKUP_LOCATION,
    pickupEta: row.pickupEta ? row.pickupEta.toISOString() : null,
    arrivalLocation: row.arrivalLocation || DEFAULT_ARRIVAL_LOCATION,
    arrivalEta: row.arrivalEta ? row.arrivalEta.toISOString() : null,
    callSummary: maskPhoneNumbersInText(row.callSummary ?? null),
    pickleCalledAt: row.pickleCalledAt ? row.pickleCalledAt.toISOString() : null,
    memo: maskPhoneNumbersInText(row.memo ?? null),
    source: (TRADE_SOURCES.includes(row.source as TradeSource) ? row.source : 'manual') as TradeSource,
    updatedBy: row.updatedBy ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    isVirtualChinaOutbound: false,
  }
}

interface ChinaOutboundAggregate {
  id: string
  shipmentNo: string
  displayName: string | null
  status: string
  destinationName: string | null
  forwarderName: string | null
  plannedOutboundDate: string | null
  expectedInboundDate: string | null
  memo: string | null
  boxCount: number
  palletCount: number
  totalCbm: number | null
  totalGrossWeightKg: number | null
  createdAt: Date
  updatedAt: Date
}

async function loadChinaOutboundAggregates(workspaceUserId: string): Promise<ChinaOutboundAggregate[]> {
  try {
    const shipments = await db
      .select({
        id: chinaOutboundShipments.id,
        shipmentNo: chinaOutboundShipments.shipmentNo,
        displayName: chinaOutboundShipments.displayName,
        status: chinaOutboundShipments.status,
        destinationName: chinaOutboundShipments.destinationName,
        forwarderName: chinaOutboundShipments.forwarderName,
        plannedOutboundDate: chinaOutboundShipments.plannedOutboundDate,
        memo: chinaOutboundShipments.memo,
        createdAt: chinaOutboundShipments.createdAt,
        updatedAt: chinaOutboundShipments.updatedAt,
      })
      .from(chinaOutboundShipments)
      .where(
        and(
          eq(chinaOutboundShipments.userId, workspaceUserId),
          ne(chinaOutboundShipments.status, 'cancelled'),
        ),
      )
      .orderBy(desc(chinaOutboundShipments.createdAt))

    if (shipments.length === 0) return []

    const [boxes, pallets, inboundPosts] = await Promise.all([
      db
        .select({
          shipmentId: chinaOutboundBoxes.shipmentId,
          lengthCm: chinaOutboundBoxes.lengthCm,
          widthCm: chinaOutboundBoxes.widthCm,
          heightCm: chinaOutboundBoxes.heightCm,
          manualCbm: chinaOutboundBoxes.manualCbm,
          grossWeightKg: chinaOutboundBoxes.grossWeightKg,
        })
        .from(chinaOutboundBoxes)
        .where(eq(chinaOutboundBoxes.userId, workspaceUserId))
        .catch(() => []),
      db
        .select({
          shipmentId: chinaOutboundPallets.shipmentId,
        })
        .from(chinaOutboundPallets)
        .where(eq(chinaOutboundPallets.userId, workspaceUserId))
        .catch(() => []),
      db
        .execute<{ shipmentId: string; expectedDate: string | null }>(sql`
          SELECT shipment_id AS "shipmentId", expected_date::text AS "expectedDate"
          FROM purchasing_inbound_posts
          WHERE user_id = ${workspaceUserId}
        `)
        .then((res) => (Array.isArray(res) ? res : (res as { rows?: Array<{ shipmentId: string; expectedDate: string | null }> }).rows ?? []))
        .catch(() => []),
    ])

    const boxAgg = new Map<string, { count: number; cbm: number; hasCbm: boolean; weight: number; hasWeight: boolean }>()
    for (const box of boxes) {
      const cur = boxAgg.get(box.shipmentId) ?? { count: 0, cbm: 0, hasCbm: false, weight: 0, hasWeight: false }
      cur.count += 1
      const cbmVal = calculateChinaOutboundBoxCbm({
        lengthCm: dimensionNumber(box.lengthCm),
        widthCm: dimensionNumber(box.widthCm),
        heightCm: dimensionNumber(box.heightCm),
        manualCbm: dimensionNumber(box.manualCbm),
      })
      if (cbmVal != null && Number.isFinite(cbmVal)) {
        cur.cbm += cbmVal
        cur.hasCbm = true
      }
      const wVal = dimensionNumber(box.grossWeightKg)
      if (wVal != null && Number.isFinite(wVal)) {
        cur.weight += wVal
        cur.hasWeight = true
      }
      boxAgg.set(box.shipmentId, cur)
    }

    const palletCountByShipment = new Map<string, number>()
    for (const p of pallets) {
      palletCountByShipment.set(p.shipmentId, (palletCountByShipment.get(p.shipmentId) ?? 0) + 1)
    }

    const inboundDateByShipment = new Map<string, string>()
    for (const post of inboundPosts) {
      if (post.shipmentId && post.expectedDate) {
        inboundDateByShipment.set(post.shipmentId, post.expectedDate)
      }
    }

    return shipments.map((s) => {
      const agg = boxAgg.get(s.id)
      const palletCount = palletCountByShipment.get(s.id) ?? 0
      return {
        id: s.id,
        shipmentNo: s.shipmentNo,
        displayName: s.displayName ?? null,
        status: s.status,
        destinationName: s.destinationName ?? null,
        forwarderName: s.forwarderName ?? null,
        plannedOutboundDate: s.plannedOutboundDate ?? null,
        expectedInboundDate: inboundDateByShipment.get(s.id) ?? null,
        memo: s.memo ?? null,
        boxCount: agg?.count ?? 0,
        palletCount,
        totalCbm: agg?.hasCbm ? Number(agg.cbm.toFixed(3)) : null,
        totalGrossWeightKg: agg?.hasWeight ? Number(agg.weight.toFixed(3)) : null,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      }
    })
  } catch (error) {
    if (isOptionalTableMissingError(error)) return []
    throw error
  }
}

function chinaAggregateToVirtualView(agg: ChinaOutboundAggregate): TradeShipmentView {
  return {
    id: agg.id,
    chinaOutboundShipmentId: agg.id,
    chinaOutboundStatus: agg.status,
    shipmentCode: agg.shipmentNo,
    title: agg.displayName?.trim() || agg.shipmentNo,
    blNumber: null,
    normalizedBlNumber: null,
    departureDate: agg.plannedOutboundDate,
    expectedArrivalDate: agg.expectedInboundDate,
    cartonCount: agg.boxCount > 0 ? agg.boxCount : null,
    cbm: agg.totalCbm,
    grossWeightKg: agg.totalGrossWeightKg,
    loadingType: agg.palletCount > 0 ? 'pallet' : 'bulk_manual',
    forwarderName: agg.forwarderName,
    originPort: null,
    destinationPort: agg.destinationName,
    customsStatus: 'pending',
    customsClearedAt: null,
    cargoMtNo: null,
    customsProgressSummary: null,
    customsSyncedAt: null,
    dispatchStatus: 'none',
    freight24OrderIds: [],
    confirmedVehicleType: null,
    confirmedTonnage: null,
    initialFareKrw: null,
    agreedFareKrw: null,
    fareDeltaKrw: null,
    driverName: null,
    vehicleNumber: null,
    driverPhoneMasked: null,
    pickleCallStatus: 'none',
    bulkManualConfirmed: null,
    pickupLocation: DEFAULT_PICKUP_LOCATION,
    pickupEta: null,
    arrivalLocation: DEFAULT_ARRIVAL_LOCATION,
    arrivalEta: null,
    callSummary: null,
    pickleCalledAt: null,
    memo: maskPhoneNumbersInText(agg.memo),
    source: 'china_outbound',
    updatedBy: null,
    createdAt: agg.createdAt.toISOString(),
    updatedAt: agg.updatedAt.toISOString(),
    isVirtualChinaOutbound: true,
  }
}

export function computeTradeShipmentsSummary(shipments: TradeShipmentView[]): TradeShipmentsSummary {
  let customsInProgressOrCleared = 0
  let customsCleared = 0
  let customsHold = 0
  let dispatchActiveOrConfirmed = 0
  let dispatchConfirmed = 0
  let pickleConfirmed = 0
  let bulkManualCount = 0
  let upcomingEtaCount = 0

  for (const s of shipments) {
    if (s.customsStatus === 'in_clearance' || s.customsStatus === 'cleared') {
      customsInProgressOrCleared += 1
    }
    if (s.customsStatus === 'cleared') customsCleared += 1
    if (s.customsStatus === 'hold') customsHold += 1

    if (
      s.dispatchStatus === 'quoted'
      || s.dispatchStatus === 'registered'
      || s.dispatchStatus === 'assigned'
      || s.dispatchStatus === 'driver_confirmed'
      || s.dispatchStatus === 'completed'
    ) {
      dispatchActiveOrConfirmed += 1
    }
    if (
      s.dispatchStatus === 'assigned'
      || s.dispatchStatus === 'driver_confirmed'
      || s.dispatchStatus === 'completed'
    ) {
      dispatchConfirmed += 1
    }

    if (s.pickleCallStatus === 'completed' && s.bulkManualConfirmed !== false) {
      pickleConfirmed += 1
    }
    if (s.loadingType === 'bulk_manual') bulkManualCount += 1
    if (s.arrivalEta || s.expectedArrivalDate) upcomingEtaCount += 1
  }

  return {
    total: shipments.length,
    customsInProgressOrCleared,
    customsCleared,
    customsHold,
    dispatchActiveOrConfirmed,
    dispatchConfirmed,
    pickleConfirmed,
    bulkManualCount,
    upcomingEtaCount,
  }
}

export interface ListTradeShipmentsFilters {
  id?: string | null
  blNumber?: string | null
  customsStatus?: string | null
  dispatchStatus?: string | null
  pickleCallStatus?: string | null
  loadingType?: string | null
  q?: string | null
  limit?: number
}

export async function listTradeShipments(
  workspaceUserId: string,
  filters: ListTradeShipmentsFilters = {},
): Promise<{ shipments: TradeShipmentView[]; summary: TradeShipmentsSummary }> {
  const [rows, chinaAggs] = await Promise.all([
    db
      .select()
      .from(tradeShipments)
      .where(eq(tradeShipments.userId, workspaceUserId))
      .orderBy(desc(tradeShipments.updatedAt), desc(tradeShipments.createdAt)),
    loadChinaOutboundAggregates(workspaceUserId),
  ])

  const chinaById = new Map(chinaAggs.map((c) => [c.id, c]))
  const linkedChinaIds = new Set<string>()

  const all: TradeShipmentView[] = rows.map((row) => {
    if (row.chinaOutboundShipmentId) linkedChinaIds.add(row.chinaOutboundShipmentId)
    const china = row.chinaOutboundShipmentId ? chinaById.get(row.chinaOutboundShipmentId) : undefined
    return mapTradeRowToView(row, { status: china?.status ?? null })
  })

  for (const agg of chinaAggs) {
    if (!linkedChinaIds.has(agg.id)) {
      all.push(chinaAggregateToVirtualView(agg))
    }
  }

  // Sort by expectedArrivalDate DESC (nulls last), then updatedAt DESC
  all.sort((a, b) => {
    const aDate = a.expectedArrivalDate || a.departureDate || ''
    const bDate = b.expectedArrivalDate || b.departureDate || ''
    if (aDate !== bDate) return bDate.localeCompare(aDate)
    return b.updatedAt.localeCompare(a.updatedAt)
  })

  const summary = computeTradeShipmentsSummary(all)

  const customsFilterSet = filters.customsStatus
    ? new Set(filters.customsStatus.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))
    : null
  const dispatchFilterSet = filters.dispatchStatus
    ? new Set(filters.dispatchStatus.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))
    : null
  const pickleFilterSet = filters.pickleCallStatus
    ? new Set(filters.pickleCallStatus.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))
    : null
  const loadingFilter = filters.loadingType?.trim().toLowerCase() || null
  const normBlFilter = normalizeBlNumber(filters.blNumber)
  const idFilter = filters.id?.trim() || null
  const normIdAsBl = normalizeBlNumber(idFilter)
  const searchQuery = filters.q?.trim().toLowerCase() || null

  const filtered = all.filter((item) => {
    if (idFilter) {
      const matchedId =
        item.id === idFilter
        || item.chinaOutboundShipmentId === idFilter
        || (normIdAsBl && item.normalizedBlNumber === normIdAsBl)
        || (item.shipmentCode && item.shipmentCode.toLowerCase() === idFilter.toLowerCase())
      if (!matchedId) return false
    }
    if (normBlFilter) {
      if (!item.normalizedBlNumber || !item.normalizedBlNumber.includes(normBlFilter)) return false
    }
    if (customsFilterSet && customsFilterSet.size > 0 && !customsFilterSet.has(item.customsStatus)) {
      return false
    }
    if (dispatchFilterSet && dispatchFilterSet.size > 0 && !dispatchFilterSet.has(item.dispatchStatus)) {
      return false
    }
    if (pickleFilterSet && pickleFilterSet.size > 0 && !pickleFilterSet.has(item.pickleCallStatus)) {
      return false
    }
    if (loadingFilter && item.loadingType !== loadingFilter) {
      return false
    }
    if (searchQuery) {
      const haystack = [
        item.title,
        item.blNumber,
        item.shipmentCode,
        item.cargoMtNo,
        item.forwarderName,
        item.driverName,
        item.vehicleNumber,
        item.customsProgressSummary,
        item.callSummary,
        ...item.freight24OrderIds.map((o) => o.orderId),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      if (!haystack.includes(searchQuery)) return false
    }
    return true
  })

  const limit = Math.min(Math.max(1, filters.limit ?? 50), 200)
  return {
    shipments: filtered.slice(0, limit),
    summary,
  }
}

async function findExistingTradeShipment(
  workspaceUserId: string,
  lookup: {
    id?: string | null
    chinaOutboundShipmentId?: string | null
    blNumber?: string | null
    shipmentCode?: string | null
  },
): Promise<{
  row: typeof tradeShipments.$inferSelect | null
  chinaFallback: ChinaOutboundAggregate | null
}> {
  // 1. Direct UUID lookup on trade_shipments.id or trade_shipments.china_outbound_shipment_id
  if (lookup.id && UUID_RE.test(lookup.id)) {
    const [byId] = await db
      .select()
      .from(tradeShipments)
      .where(and(eq(tradeShipments.userId, workspaceUserId), eq(tradeShipments.id, lookup.id)))
      .limit(1)
    if (byId) return { row: byId, chinaFallback: null }

    const [byChinaId] = await db
      .select()
      .from(tradeShipments)
      .where(
        and(
          eq(tradeShipments.userId, workspaceUserId),
          eq(tradeShipments.chinaOutboundShipmentId, lookup.id),
        ),
      )
      .limit(1)
    if (byChinaId) return { row: byChinaId, chinaFallback: null }
  }

  // 2. Explicit chinaOutboundShipmentId
  if (lookup.chinaOutboundShipmentId && UUID_RE.test(lookup.chinaOutboundShipmentId)) {
    const [byChinaId] = await db
      .select()
      .from(tradeShipments)
      .where(
        and(
          eq(tradeShipments.userId, workspaceUserId),
          eq(tradeShipments.chinaOutboundShipmentId, lookup.chinaOutboundShipmentId),
        ),
      )
      .limit(1)
    if (byChinaId) return { row: byChinaId, chinaFallback: null }
  }

  // 3. Normalized B/L number
  const normBl = normalizeBlNumber(lookup.blNumber)
  if (normBl) {
    const [byBl] = await db
      .select()
      .from(tradeShipments)
      .where(
        and(
          eq(tradeShipments.userId, workspaceUserId),
          eq(tradeShipments.normalizedBlNumber, normBl),
        ),
      )
      .limit(1)
    if (byBl) return { row: byBl, chinaFallback: null }
  }

  // 4. Shipment code
  const code = lookup.shipmentCode?.trim()
  if (code) {
    const [byCode] = await db
      .select()
      .from(tradeShipments)
      .where(
        and(
          eq(tradeShipments.userId, workspaceUserId),
          eq(tradeShipments.shipmentCode, code),
        ),
      )
      .limit(1)
    if (byCode) return { row: byCode, chinaFallback: null }
  }

  // 5. Fallback: match id or shipmentCode against existing `china_outbound_shipments`
  const chinaAggs = await loadChinaOutboundAggregates(workspaceUserId)
  const matchedChina = chinaAggs.find(
    (c) =>
      (lookup.id && (c.id === lookup.id || c.shipmentNo.toLowerCase() === lookup.id.toLowerCase()))
      || (lookup.chinaOutboundShipmentId && c.id === lookup.chinaOutboundShipmentId)
      || (code && c.shipmentNo.toLowerCase() === code.toLowerCase()),
  )

  return { row: null, chinaFallback: matchedChina ?? null }
}

function buildPartialUpdateValues(
  existing: typeof tradeShipments.$inferSelect | null,
  chinaFallback: ChinaOutboundAggregate | null,
  patch: ParsedTradeShipmentPatch,
  updatedBy: string | null,
  now: Date,
): Partial<typeof tradeShipments.$inferInsert> {
  const values: Partial<typeof tradeShipments.$inferInsert> = {
    updatedAt: now,
    updatedBy: updatedBy ?? existing?.updatedBy ?? null,
  }

  if (patch.chinaOutboundShipmentId !== undefined) {
    values.chinaOutboundShipmentId = patch.chinaOutboundShipmentId
  } else if (!existing && chinaFallback) {
    values.chinaOutboundShipmentId = chinaFallback.id
  }

  if (patch.shipmentCode !== undefined) {
    values.shipmentCode = patch.shipmentCode
  } else if (!existing && chinaFallback) {
    values.shipmentCode = chinaFallback.shipmentNo
  }

  if (patch.title !== undefined) {
    values.title = patch.title ?? ''
  } else if (!existing) {
    values.title =
      chinaFallback?.displayName?.trim()
      || patch.blNumber?.trim()
      || patch.shipmentCode?.trim()
      || chinaFallback?.shipmentNo
      || '신규 무역 항차'
  }

  if (patch.blNumber !== undefined) {
    values.blNumber = patch.blNumber
    values.normalizedBlNumber = normalizeBlNumber(patch.blNumber)
  }

  if (patch.departureDate !== undefined) {
    values.departureDate = patch.departureDate
  } else if (!existing && chinaFallback?.plannedOutboundDate) {
    values.departureDate = chinaFallback.plannedOutboundDate
  }

  if (patch.expectedArrivalDate !== undefined) {
    values.expectedArrivalDate = patch.expectedArrivalDate
  } else if (!existing && chinaFallback?.expectedInboundDate) {
    values.expectedArrivalDate = chinaFallback.expectedInboundDate
  }

  if (patch.cartonCount !== undefined) {
    values.cartonCount = patch.cartonCount
  } else if (!existing && chinaFallback && chinaFallback.boxCount > 0) {
    values.cartonCount = chinaFallback.boxCount
  }

  if (patch.cbm !== undefined) {
    values.cbm = patch.cbm
  } else if (!existing && chinaFallback?.totalCbm != null) {
    values.cbm = String(chinaFallback.totalCbm)
  }

  if (patch.grossWeightKg !== undefined) {
    values.grossWeightKg = patch.grossWeightKg
  } else if (!existing && chinaFallback?.totalGrossWeightKg != null) {
    values.grossWeightKg = String(chinaFallback.totalGrossWeightKg)
  }

  if (patch.loadingType !== undefined) {
    values.loadingType = patch.loadingType
  } else if (!existing && chinaFallback) {
    values.loadingType = chinaFallback.palletCount > 0 ? 'pallet' : 'bulk_manual'
  }

  if (patch.forwarderName !== undefined) {
    values.forwarderName = patch.forwarderName
  } else if (!existing && chinaFallback?.forwarderName) {
    values.forwarderName = chinaFallback.forwarderName
  }

  if (patch.originPort !== undefined) values.originPort = patch.originPort
  if (patch.destinationPort !== undefined) {
    values.destinationPort = patch.destinationPort
  } else if (!existing && chinaFallback?.destinationName) {
    values.destinationPort = chinaFallback.destinationName
  }

  // Stage 2: Customs
  if (patch.customsStatus !== undefined) {
    values.customsStatus = patch.customsStatus
    if (patch.customsSyncedAt === undefined) {
      values.customsSyncedAt = now
    }
    if (
      patch.customsStatus === 'cleared'
      && patch.customsClearedAt === undefined
      && !existing?.customsClearedAt
    ) {
      values.customsClearedAt = now
    }
  }
  if (patch.customsClearedAt !== undefined) values.customsClearedAt = patch.customsClearedAt
  if (patch.cargoMtNo !== undefined) values.cargoMtNo = patch.cargoMtNo
  if (patch.customsProgressSummary !== undefined) {
    values.customsProgressSummary = maskPhoneNumbersInText(patch.customsProgressSummary)
  }
  if (patch.customsSyncedAt !== undefined) values.customsSyncedAt = patch.customsSyncedAt
  if (patch.customsRawPayload !== undefined) {
    values.customsRawPayload = patch.customsRawPayload
      ? maskPhoneNumbersInJson(patch.customsRawPayload)
      : null
  }

  // Stage 3: Freight24 dispatch
  if (patch.dispatchStatus !== undefined) values.dispatchStatus = patch.dispatchStatus
  if (
    patch.freight24OrderIds !== undefined
    || patch.adoptedOrderId !== undefined
    || patch.cancelledOrderIds !== undefined
  ) {
    const existingOrders = normalizeFreight24OrderList(existing?.freight24OrderIds ?? [])
    values.freight24OrderIds = mergeFreight24Orders(existingOrders, patch.freight24OrderIds, {
      replace: patch.replaceFreight24Orders,
      adoptedOrderId: patch.adoptedOrderId,
      cancelledOrderIds: patch.cancelledOrderIds,
      nowIso: now.toISOString(),
    })
  }
  if (patch.confirmedVehicleType !== undefined) values.confirmedVehicleType = patch.confirmedVehicleType
  if (patch.confirmedTonnage !== undefined) values.confirmedTonnage = patch.confirmedTonnage
  if (patch.initialFareKrw !== undefined) values.initialFareKrw = patch.initialFareKrw
  if (patch.agreedFareKrw !== undefined) values.agreedFareKrw = patch.agreedFareKrw
  if (patch.driverName !== undefined) values.driverName = patch.driverName
  if (patch.vehicleNumber !== undefined) values.vehicleNumber = patch.vehicleNumber
  if (patch.driverPhoneMasked !== undefined) {
    values.driverPhoneMasked = patch.driverPhoneMasked ? maskPhoneNumber(patch.driverPhoneMasked) : null
  }

  // Stage 4: Pickle driver call & ETA
  if (patch.pickleCallStatus !== undefined) {
    values.pickleCallStatus = patch.pickleCallStatus
    if (
      patch.pickleCalledAt === undefined
      && !existing?.pickleCalledAt
      && ['completed', 'no_answer', 'declined', 'failed'].includes(patch.pickleCallStatus)
    ) {
      values.pickleCalledAt = now
    }
  }
  if (patch.bulkManualConfirmed !== undefined) values.bulkManualConfirmed = patch.bulkManualConfirmed
  if (patch.pickupLocation !== undefined) {
    values.pickupLocation = patch.pickupLocation || DEFAULT_PICKUP_LOCATION
  }
  if (patch.pickupEta !== undefined) values.pickupEta = patch.pickupEta
  if (patch.arrivalLocation !== undefined) {
    values.arrivalLocation = patch.arrivalLocation || DEFAULT_ARRIVAL_LOCATION
  }
  if (patch.arrivalEta !== undefined) values.arrivalEta = patch.arrivalEta
  if (patch.callSummary !== undefined) {
    values.callSummary = maskPhoneNumbersInText(patch.callSummary)
  }
  if (patch.pickleCalledAt !== undefined) values.pickleCalledAt = patch.pickleCalledAt

  if (patch.memo !== undefined) {
    values.memo = maskPhoneNumbersInText(patch.memo)
  } else if (!existing && chinaFallback?.memo) {
    values.memo = maskPhoneNumbersInText(chinaFallback.memo)
  }

  if (patch.source !== undefined) {
    values.source = patch.source
  } else if (!existing && chinaFallback) {
    values.source = 'china_outbound'
  }

  return values
}

function buildDryRunPreviewView(
  workspaceUserId: string,
  existing: typeof tradeShipments.$inferSelect | null,
  chinaFallback: ChinaOutboundAggregate | null,
  values: Partial<typeof tradeShipments.$inferInsert>,
  now: Date,
): TradeShipmentView {
  const merged: typeof tradeShipments.$inferSelect = {
    id: existing?.id ?? chinaFallback?.id ?? '00000000-0000-4000-8000-000000000000',
    userId: workspaceUserId,
    chinaOutboundShipmentId:
      values.chinaOutboundShipmentId !== undefined
        ? values.chinaOutboundShipmentId ?? null
        : existing?.chinaOutboundShipmentId ?? chinaFallback?.id ?? null,
    shipmentCode:
      values.shipmentCode !== undefined
        ? values.shipmentCode ?? null
        : existing?.shipmentCode ?? chinaFallback?.shipmentNo ?? null,
    title: values.title !== undefined ? values.title : existing?.title ?? chinaFallback?.displayName ?? '',
    blNumber: values.blNumber !== undefined ? values.blNumber ?? null : existing?.blNumber ?? null,
    normalizedBlNumber:
      values.normalizedBlNumber !== undefined
        ? values.normalizedBlNumber ?? null
        : existing?.normalizedBlNumber ?? null,
    departureDate:
      values.departureDate !== undefined ? values.departureDate ?? null : existing?.departureDate ?? null,
    expectedArrivalDate:
      values.expectedArrivalDate !== undefined
        ? values.expectedArrivalDate ?? null
        : existing?.expectedArrivalDate ?? null,
    cartonCount:
      values.cartonCount !== undefined ? values.cartonCount ?? null : existing?.cartonCount ?? null,
    cbm: values.cbm !== undefined ? values.cbm ?? null : existing?.cbm ?? null,
    grossWeightKg:
      values.grossWeightKg !== undefined ? values.grossWeightKg ?? null : existing?.grossWeightKg ?? null,
    loadingType: values.loadingType ?? existing?.loadingType ?? 'pallet',
    forwarderName:
      values.forwarderName !== undefined ? values.forwarderName ?? null : existing?.forwarderName ?? null,
    originPort: values.originPort !== undefined ? values.originPort ?? null : existing?.originPort ?? null,
    destinationPort:
      values.destinationPort !== undefined ? values.destinationPort ?? null : existing?.destinationPort ?? null,
    customsStatus: values.customsStatus ?? existing?.customsStatus ?? 'pending',
    customsClearedAt:
      values.customsClearedAt !== undefined
        ? values.customsClearedAt ?? null
        : existing?.customsClearedAt ?? null,
    cargoMtNo: values.cargoMtNo !== undefined ? values.cargoMtNo ?? null : existing?.cargoMtNo ?? null,
    customsProgressSummary:
      values.customsProgressSummary !== undefined
        ? values.customsProgressSummary ?? null
        : existing?.customsProgressSummary ?? null,
    customsSyncedAt:
      values.customsSyncedAt !== undefined
        ? values.customsSyncedAt ?? null
        : existing?.customsSyncedAt ?? null,
    customsRawPayload:
      values.customsRawPayload !== undefined
        ? values.customsRawPayload ?? null
        : existing?.customsRawPayload ?? null,
    dispatchStatus: values.dispatchStatus ?? existing?.dispatchStatus ?? 'none',
    freight24OrderIds: values.freight24OrderIds ?? existing?.freight24OrderIds ?? [],
    confirmedVehicleType:
      values.confirmedVehicleType !== undefined
        ? values.confirmedVehicleType ?? null
        : existing?.confirmedVehicleType ?? null,
    confirmedTonnage:
      values.confirmedTonnage !== undefined
        ? values.confirmedTonnage ?? null
        : existing?.confirmedTonnage ?? null,
    initialFareKrw:
      values.initialFareKrw !== undefined ? values.initialFareKrw ?? null : existing?.initialFareKrw ?? null,
    agreedFareKrw:
      values.agreedFareKrw !== undefined ? values.agreedFareKrw ?? null : existing?.agreedFareKrw ?? null,
    driverName: values.driverName !== undefined ? values.driverName ?? null : existing?.driverName ?? null,
    vehicleNumber:
      values.vehicleNumber !== undefined ? values.vehicleNumber ?? null : existing?.vehicleNumber ?? null,
    driverPhoneMasked:
      values.driverPhoneMasked !== undefined
        ? values.driverPhoneMasked ?? null
        : existing?.driverPhoneMasked ?? null,
    pickleCallStatus: values.pickleCallStatus ?? existing?.pickleCallStatus ?? 'none',
    bulkManualConfirmed:
      values.bulkManualConfirmed !== undefined
        ? values.bulkManualConfirmed ?? null
        : existing?.bulkManualConfirmed ?? null,
    pickupLocation: values.pickupLocation ?? existing?.pickupLocation ?? DEFAULT_PICKUP_LOCATION,
    pickupEta: values.pickupEta !== undefined ? values.pickupEta ?? null : existing?.pickupEta ?? null,
    arrivalLocation: values.arrivalLocation ?? existing?.arrivalLocation ?? DEFAULT_ARRIVAL_LOCATION,
    arrivalEta: values.arrivalEta !== undefined ? values.arrivalEta ?? null : existing?.arrivalEta ?? null,
    callSummary:
      values.callSummary !== undefined ? values.callSummary ?? null : existing?.callSummary ?? null,
    pickleCalledAt:
      values.pickleCalledAt !== undefined
        ? values.pickleCalledAt ?? null
        : existing?.pickleCalledAt ?? null,
    memo: values.memo !== undefined ? values.memo ?? null : existing?.memo ?? null,
    source: values.source ?? existing?.source ?? 'manual',
    updatedBy: values.updatedBy ?? existing?.updatedBy ?? null,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
  return mapTradeRowToView(merged, { status: chinaFallback?.status ?? null })
}

export async function upsertTradeShipments(input: {
  workspaceUserId: string
  updatedBy: string
  defaultSource: TradeSource
  dryRun: boolean
  items: ParsedTradeShipmentPatch[]
}): Promise<{
  ok: true
  dryRun: boolean
  summary: { received: number; inserted: number; updated: number }
  shipments: TradeShipmentView[]
  shipment: TradeShipmentView | null
}> {
  const now = new Date()
  let inserted = 0
  let updated = 0
  const resultShipments: TradeShipmentView[] = []

  for (const patch of input.items) {
    const { row: existing, chinaFallback } = await findExistingTradeShipment(input.workspaceUserId, {
      id: patch.id,
      chinaOutboundShipmentId: patch.chinaOutboundShipmentId,
      blNumber: patch.blNumber,
      shipmentCode: patch.shipmentCode,
    })

    const effectivePatch: ParsedTradeShipmentPatch = {
      ...patch,
      source: patch.source ?? (existing ? undefined : input.defaultSource),
    }

    const values = buildPartialUpdateValues(
      existing,
      chinaFallback,
      effectivePatch,
      input.updatedBy,
      now,
    )

    if (input.dryRun) {
      if (existing) updated += 1
      else inserted += 1
      resultShipments.push(
        buildDryRunPreviewView(input.workspaceUserId, existing, chinaFallback, values, now),
      )
      continue
    }

    if (existing) {
      const [saved] = await db
        .update(tradeShipments)
        .set(values)
        .where(and(eq(tradeShipments.id, existing.id), eq(tradeShipments.userId, input.workspaceUserId)))
        .returning()
      updated += 1
      resultShipments.push(mapTradeRowToView(saved))
    } else {
      const insertRow: typeof tradeShipments.$inferInsert = {
        userId: input.workspaceUserId,
        chinaOutboundShipmentId: values.chinaOutboundShipmentId ?? null,
        shipmentCode: values.shipmentCode ?? null,
        title: values.title || patch.blNumber || patch.shipmentCode || '신규 무역 항차',
        blNumber: values.blNumber ?? null,
        normalizedBlNumber: values.normalizedBlNumber ?? null,
        departureDate: values.departureDate ?? null,
        expectedArrivalDate: values.expectedArrivalDate ?? null,
        cartonCount: values.cartonCount ?? null,
        cbm: values.cbm ?? null,
        grossWeightKg: values.grossWeightKg ?? null,
        loadingType: values.loadingType ?? 'pallet',
        forwarderName: values.forwarderName ?? null,
        originPort: values.originPort ?? null,
        destinationPort: values.destinationPort ?? null,
        customsStatus: values.customsStatus ?? 'pending',
        customsClearedAt: values.customsClearedAt ?? null,
        cargoMtNo: values.cargoMtNo ?? null,
        customsProgressSummary: values.customsProgressSummary ?? null,
        customsSyncedAt: values.customsSyncedAt ?? null,
        customsRawPayload: values.customsRawPayload ?? null,
        dispatchStatus: values.dispatchStatus ?? 'none',
        freight24OrderIds: values.freight24OrderIds ?? [],
        confirmedVehicleType: values.confirmedVehicleType ?? null,
        confirmedTonnage: values.confirmedTonnage ?? null,
        initialFareKrw: values.initialFareKrw ?? null,
        agreedFareKrw: values.agreedFareKrw ?? null,
        driverName: values.driverName ?? null,
        vehicleNumber: values.vehicleNumber ?? null,
        driverPhoneMasked: values.driverPhoneMasked ?? null,
        pickleCallStatus: values.pickleCallStatus ?? 'none',
        bulkManualConfirmed: values.bulkManualConfirmed ?? null,
        pickupLocation: values.pickupLocation ?? DEFAULT_PICKUP_LOCATION,
        pickupEta: values.pickupEta ?? null,
        arrivalLocation: values.arrivalLocation ?? DEFAULT_ARRIVAL_LOCATION,
        arrivalEta: values.arrivalEta ?? null,
        callSummary: values.callSummary ?? null,
        pickleCalledAt: values.pickleCalledAt ?? null,
        memo: values.memo ?? null,
        source: values.source ?? input.defaultSource,
        updatedBy: input.updatedBy,
        createdAt: now,
        updatedAt: now,
      }

      const [saved] = await db.insert(tradeShipments).values(insertRow).returning()
      inserted += 1
      resultShipments.push(mapTradeRowToView(saved))
    }
  }

  return {
    ok: true,
    dryRun: input.dryRun,
    summary: {
      received: input.items.length,
      inserted,
      updated,
    },
    shipments: resultShipments,
    shipment: resultShipments[0] ?? null,
  }
}

export async function resolveTradeShipmentByIdentifier(
  workspaceUserId: string,
  rawIdentifier: string,
): Promise<{
  row: typeof tradeShipments.$inferSelect | null
  chinaFallback: ChinaOutboundAggregate | null
}> {
  const decoded = (() => {
    try {
      return decodeURIComponent(rawIdentifier).trim()
    } catch {
      return rawIdentifier.trim()
    }
  })()

  if (!decoded) return { row: null, chinaFallback: null }

  return findExistingTradeShipment(workspaceUserId, {
    id: UUID_RE.test(decoded) ? decoded : undefined,
    blNumber: decoded,
    shipmentCode: decoded,
  })
}

export async function updateTradeShipmentDispatchResult(input: {
  workspaceUserId: string
  identifier: string
  updatedBy: string
  dryRun: boolean
  patch: ParsedTradeShipmentPatch
}): Promise<
  | { ok: true; dryRun: boolean; matchedBy: 'id' | 'blNumber' | 'chinaOutbound'; shipment: TradeShipmentView }
  | { ok: false; status: 404; error: string }
> {
  const { row: existing, chinaFallback } = await resolveTradeShipmentByIdentifier(
    input.workspaceUserId,
    input.identifier,
  )

  if (!existing && !chinaFallback) {
    return {
      ok: false,
      status: 404,
      error: `해당 항차(ID 또는 B/L: ${input.identifier})를 찾을 수 없습니다.`,
    }
  }

  const matchedBy: 'id' | 'blNumber' | 'chinaOutbound' = existing
    ? UUID_RE.test(input.identifier.trim()) && existing.id === input.identifier.trim()
      ? 'id'
      : 'blNumber'
    : 'chinaOutbound'

  const now = new Date()
  const values = buildPartialUpdateValues(
    existing,
    chinaFallback,
    input.patch,
    input.updatedBy,
    now,
  )

  if (input.dryRun) {
    return {
      ok: true,
      dryRun: true,
      matchedBy,
      shipment: buildDryRunPreviewView(input.workspaceUserId, existing, chinaFallback, values, now),
    }
  }

  if (existing) {
    const [saved] = await db
      .update(tradeShipments)
      .set(values)
      .where(and(eq(tradeShipments.id, existing.id), eq(tradeShipments.userId, input.workspaceUserId)))
      .returning()
    return {
      ok: true,
      dryRun: false,
      matchedBy,
      shipment: mapTradeRowToView(saved),
    }
  }

  // Materialize a linked trade_shipments record from the existing china_outbound_shipments row
  const insertRow: typeof tradeShipments.$inferInsert = {
    userId: input.workspaceUserId,
    chinaOutboundShipmentId: chinaFallback!.id,
    shipmentCode: values.shipmentCode ?? chinaFallback!.shipmentNo,
    title: values.title || chinaFallback!.displayName || chinaFallback!.shipmentNo,
    blNumber: values.blNumber ?? null,
    normalizedBlNumber: values.normalizedBlNumber ?? null,
    departureDate: values.departureDate ?? chinaFallback!.plannedOutboundDate ?? null,
    expectedArrivalDate: values.expectedArrivalDate ?? chinaFallback!.expectedInboundDate ?? null,
    cartonCount: values.cartonCount ?? (chinaFallback!.boxCount > 0 ? chinaFallback!.boxCount : null),
    cbm: values.cbm ?? (chinaFallback!.totalCbm != null ? String(chinaFallback!.totalCbm) : null),
    grossWeightKg:
      values.grossWeightKg
      ?? (chinaFallback!.totalGrossWeightKg != null ? String(chinaFallback!.totalGrossWeightKg) : null),
    loadingType: values.loadingType ?? (chinaFallback!.palletCount > 0 ? 'pallet' : 'bulk_manual'),
    forwarderName: values.forwarderName ?? chinaFallback!.forwarderName ?? null,
    originPort: values.originPort ?? null,
    destinationPort: values.destinationPort ?? chinaFallback!.destinationName ?? null,
    customsStatus: values.customsStatus ?? 'pending',
    customsClearedAt: values.customsClearedAt ?? null,
    cargoMtNo: values.cargoMtNo ?? null,
    customsProgressSummary: values.customsProgressSummary ?? null,
    customsSyncedAt: values.customsSyncedAt ?? null,
    customsRawPayload: values.customsRawPayload ?? null,
    dispatchStatus: values.dispatchStatus ?? 'none',
    freight24OrderIds: values.freight24OrderIds ?? [],
    confirmedVehicleType: values.confirmedVehicleType ?? null,
    confirmedTonnage: values.confirmedTonnage ?? null,
    initialFareKrw: values.initialFareKrw ?? null,
    agreedFareKrw: values.agreedFareKrw ?? null,
    driverName: values.driverName ?? null,
    vehicleNumber: values.vehicleNumber ?? null,
    driverPhoneMasked: values.driverPhoneMasked ?? null,
    pickleCallStatus: values.pickleCallStatus ?? 'none',
    bulkManualConfirmed: values.bulkManualConfirmed ?? null,
    pickupLocation: values.pickupLocation ?? DEFAULT_PICKUP_LOCATION,
    pickupEta: values.pickupEta ?? null,
    arrivalLocation: values.arrivalLocation ?? DEFAULT_ARRIVAL_LOCATION,
    arrivalEta: values.arrivalEta ?? null,
    callSummary: values.callSummary ?? null,
    pickleCalledAt: values.pickleCalledAt ?? null,
    memo: values.memo ?? maskPhoneNumbersInText(chinaFallback!.memo),
    source: 'china_outbound',
    updatedBy: input.updatedBy,
    createdAt: now,
    updatedAt: now,
  }

  const [saved] = await db.insert(tradeShipments).values(insertRow).returning()
  return {
    ok: true,
    dryRun: false,
    matchedBy,
    shipment: mapTradeRowToView(saved, { status: chinaFallback!.status }),
  }
}

export function parseTradeShipmentsBatchPayload(
  rawBody: unknown,
  defaultDryRun = false,
): { ok: true; dryRun: boolean; items: ParsedTradeShipmentPatch[] } | { ok: false; error: string } {
  if (!rawBody || typeof rawBody !== 'object') {
    return { ok: false, error: '유효한 JSON 객체 본문이 필요합니다.' }
  }

  if (Array.isArray(rawBody)) {
    const items: ParsedTradeShipmentPatch[] = []
    for (let i = 0; i < rawBody.length; i += 1) {
      const parsed = parseTradeShipmentPatch(rawBody[i])
      if (!parsed.ok) return { ok: false, error: `items[${i}]: ${parsed.error}` }
      items.push(parsed.data)
    }
    if (items.length === 0) return { ok: false, error: '최소 1건 이상의 항차 정보가 필요합니다.' }
    return { ok: true, dryRun: defaultDryRun, items }
  }

  const obj = rawBody as Record<string, unknown>
  const dryRun = obj.dryRun !== undefined ? Boolean(obj.dryRun) : defaultDryRun
  const rawList = Array.isArray(obj.items)
    ? obj.items
    : Array.isArray(obj.shipments)
      ? obj.shipments
      : [obj]

  if (rawList.length === 0) {
    return { ok: false, error: '최소 1건 이상의 항차 정보가 필요합니다.' }
  }

  const items: ParsedTradeShipmentPatch[] = []
  for (let i = 0; i < rawList.length; i += 1) {
    const parsed = parseTradeShipmentPatch(rawList[i])
    if (!parsed.ok) return { ok: false, error: `items[${i}]: ${parsed.error}` }
    // Ensure at least one identifying or meaningful field exists
    const d = parsed.data
    if (
      !d.id
      && !d.chinaOutboundShipmentId
      && !d.blNumber
      && !d.shipmentCode
      && !d.title
    ) {
      return {
        ok: false,
        error: `items[${i}]: id, blNumber, shipmentCode 또는 title 중 하나 이상이 필요합니다.`,
      }
    }
    items.push(d)
  }

  return { ok: true, dryRun, items }
}
