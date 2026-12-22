import { and, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/lib/db'
import { claims, inquiries, marketplaceConnections, orderItems, orders } from '@/lib/db/schema'
import { generateInternalNo } from '@/lib/orders/internal-no'
import { splitPhonePair } from '@/lib/orders/phone-normalize'
import { normalizeShippingAddress } from '@/lib/orders/shipping-address'
import type { ClaimStatus, ClaimType, OrderStatus } from '@/lib/orders/types'

export const NAVER_MARKETPLACE_ID = 'naver' as const
export const NAVER_SAFE_IMPORT_SOURCE = 'naver-safe-import' as const

export type NaverSafeEntityType = 'order' | 'claim' | 'inquiry'
type InquiryType = 'product' | 'callcenter' | 'online'

const periodSchema = z.union([
  z.string().trim().min(1).max(200),
  z.strictObject({
    from: z.string().trim().min(1).max(100),
    to: z.string().trim().min(1).max(100),
  }),
])

const conditionSchema = z.union([
  z.string().trim().max(500),
  z.record(z.string(), z.unknown()),
  z.null(),
])

const rawRowSchema = z.record(z.string(), z.unknown())

export const naverStoreBatchSchema = z.strictObject({
  store: z.string().trim().min(1).max(200),
  기간: periodSchema.optional(),
  period: periodSchema.optional(),
  조건: conditionSchema.optional(),
  condition: conditionSchema.optional(),
  total: z.number().int().nonnegative().optional(),
  rows: z.array(rawRowSchema),
})

const flatRequestSchema = naverStoreBatchSchema.extend({
  dryRun: z.boolean().optional(),
})

const payloadWrapperSchema = z.strictObject({
  dryRun: z.boolean().optional(),
  payload: naverStoreBatchSchema,
})

const batchesWrapperSchema = z.strictObject({
  dryRun: z.boolean().optional(),
  batches: z.array(naverStoreBatchSchema).min(1),
})

const payloadsWrapperSchema = z.strictObject({
  dryRun: z.boolean().optional(),
  payloads: z.array(naverStoreBatchSchema).min(1),
})

export const naverSafeImportRequestSchema = z.union([
  flatRequestSchema,
  payloadWrapperSchema,
  batchesWrapperSchema,
  payloadsWrapperSchema,
])

export type NaverStoreBatchInput = z.infer<typeof naverStoreBatchSchema>
export type NaverSafeImportRequestInput = z.infer<typeof naverSafeImportRequestSchema>

export interface NaverSafeReportItem {
  entityType: NaverSafeEntityType
  rowIndices: number[]
  batchIndex: number
  store: string
  resolvedStoreAlias: string | null
  orderId: string | null
  productOrderIds: string[]
  claimId: string | null
  inquiryId: string | null
  itemCount?: number
  status?: string | null
  reasonCode: string
  reasonMessage: string
  missingFields?: string[]
  conflictingValues?: string[]
}

export interface NaverSafeStoreResolutionReport {
  batchIndex: number
  store: string
  period: string | null
  condition: string | null
  declaredTotal: number | null
  receivedRows: number
  resolvedConnectionId: string | null
  resolvedStoreAlias: string | null
  resolvedDisplayName: string | null
  resolutionStatus: 'resolved' | 'unidentified' | 'ambiguous'
}

export interface NaverSafeHeldItem extends NaverSafeReportItem {
  category: 'conflict' | 'insufficient_data'
}

export interface NaverSafeIngestReport {
  dryRun: boolean
  marketplaceId: typeof NAVER_MARKETPLACE_ID
  stores: NaverSafeStoreResolutionReport[]
  summary: {
    totalRows: number
    readyToInsert: {
      total: number
      orders: number
      orderItems: number
      claims: number
      inquiries: number
    }
    inserted: {
      total: number
      orders: number
      orderItems: number
      splitOrderCopies: number
      claims: number
      inquiries: number
    }
    skippedExisting: {
      total: number
      orders: number
      claims: number
      inquiries: number
    }
    heldConflicts: {
      total: number
      orders: number
      claims: number
      inquiries: number
    }
    heldInsufficientData: {
      total: number
      orders: number
      claims: number
      inquiries: number
    }
  }
  readyToInsert: NaverSafeReportItem[]
  inserted: NaverSafeReportItem[]
  skippedExisting: NaverSafeReportItem[]
  heldConflicts: NaverSafeReportItem[]
  heldInsufficientData: NaverSafeReportItem[]
  heldItems: NaverSafeHeldItem[]
}

export interface ParsedNaverSafeRequest {
  dryRun: boolean
  batches: NaverStoreBatchInput[]
}

export function parseNaverSafeImportRequest(rawInput: unknown): {
  ok: true
  data: ParsedNaverSafeRequest
} | {
  ok: false
  issues: Array<{ path: string; code: string; message: string }>
} {
  const parsed = naverSafeImportRequestSchema.safeParse(rawInput)
  if (!parsed.success) {
    // Return only schema path/code/message — never echo input values (PII safety).
    return {
      ok: false,
      issues: parsed.error.issues.slice(0, 20).map((issue) => ({
        path: issue.path.map(String).join('.') || '$',
        code: issue.code,
        message: issue.message,
      })),
    }
  }

  const value = parsed.data
  const dryRun = value.dryRun ?? true
  if ('payload' in value) {
    return { ok: true, data: { dryRun, batches: [value.payload] } }
  }
  if ('batches' in value) {
    return { ok: true, data: { dryRun, batches: value.batches } }
  }
  if ('payloads' in value) {
    return { ok: true, data: { dryRun, batches: value.payloads } }
  }

  const { dryRun: _unusedDryRun, ...batch } = value
  void _unusedDryRun
  return { ok: true, data: { dryRun, batches: [batch] } }
}

export function detectRequestedEntityTypes(batches: NaverStoreBatchInput[]): Set<NaverSafeEntityType> {
  const types = new Set<NaverSafeEntityType>()
  for (const batch of batches) {
    const condText = formatCondition(batch.조건 ?? batch.condition)
    for (const row of batch.rows) {
      const classified = classifyNaverRow(row, condText)
      if (classified.ok) {
        types.add(classified.entityType)
      }
    }
  }
  return types
}

// ─── Store Resolution ────────────────────────────────────────────

interface NaverConnectionRecord {
  id: string
  storeAlias: string
  displayName: string
  metadata: Record<string, unknown> | null
}

function normalizeStoreToken(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase()
}

function extractParentheticalAlias(displayName: string): string | null {
  const match = displayName.match(/\(([^()]+)\)\s*$/)
  return match?.[1]?.trim() || null
}

function resolveNaverStore(
  store: string,
  connections: NaverConnectionRecord[],
): {
  status: 'resolved' | 'unidentified' | 'ambiguous'
  connection: NaverConnectionRecord | null
} {
  const needle = normalizeStoreToken(store)
  if (!needle) return { status: 'unidentified', connection: null }

  const matches = connections.filter((conn) => {
    const candidates = new Set<string>([
      normalizeStoreToken(conn.storeAlias),
      normalizeStoreToken(conn.displayName),
    ])
    const paren = extractParentheticalAlias(conn.displayName)
    if (paren) candidates.add(normalizeStoreToken(paren))

    if (conn.metadata && typeof conn.metadata === 'object' && !Array.isArray(conn.metadata)) {
      for (const metaKey of ['storeName', 'channelName', 'storeAlias', 'shopName']) {
        const metaVal = conn.metadata[metaKey]
        if (typeof metaVal === 'string' && metaVal.trim()) {
          candidates.add(normalizeStoreToken(metaVal))
        }
      }
    }
    return candidates.has(needle)
  })

  if (matches.length === 1) return { status: 'resolved', connection: matches[0] }
  if (matches.length > 1) return { status: 'ambiguous', connection: null }
  return { status: 'unidentified', connection: null }
}

// ─── Strict Value & Status Helpers ───────────────────────────────

const PLACEHOLDER_TOKENS = new Set(['-', '--', '---', 'n/a', 'na', 'null', 'undefined', '없음', '미상'])

function readRawValue(row: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(row, key) && row[key] !== undefined) {
      return row[key]
    }
  }
  return undefined
}

function readStrictId(row: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = row[key]
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed && !PLACEHOLDER_TOKENS.has(trimmed.toLowerCase())) {
        return trimmed
      }
    } else if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
      return String(value)
    }
  }
  return null
}

function readStrictText(row: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = row[key]
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed && !PLACEHOLDER_TOKENS.has(trimmed.toLowerCase())) {
        return trimmed
      }
    }
  }
  return null
}

function readStrictPositiveInt(row: Record<string, unknown>, keys: readonly string[]): number | null {
  const raw = readRawValue(row, keys)
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 1 ? raw : null
  }
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replaceAll(',', '')
    if (!/^\d+$/.test(cleaned)) return null
    const parsed = Number(cleaned)
    return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null
  }
  return null
}

function readStrictPositiveNumber(row: Record<string, unknown>, keys: readonly string[]): number | null {
  const raw = readRawValue(row, keys)
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : null
  }
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replaceAll(',', '')
    if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null
    const parsed = Number(cleaned)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

function readStrictOptionalNonNegativeNumber(
  row: Record<string, unknown>,
  keys: readonly string[],
): { present: boolean; valid: boolean; value: number | null } {
  const raw = readRawValue(row, keys)
  if (raw === undefined || raw === null || raw === '') {
    return { present: false, valid: true, value: null }
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0
      ? { present: true, valid: true, value: raw }
      : { present: true, valid: false, value: null }
  }
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replaceAll(',', '')
    if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) {
      return { present: true, valid: false, value: null }
    }
    const parsed = Number(cleaned)
    return Number.isFinite(parsed) && parsed >= 0
      ? { present: true, valid: true, value: parsed }
      : { present: true, valid: false, value: null }
  }
  return { present: true, valid: false, value: null }
}

function readStrictPhone(row: Record<string, unknown>, keys: readonly string[]): string | null {
  const raw = readStrictText(row, keys)
  if (!raw) return null
  const digits = raw.replace(/\D/g, '')
  if (digits.length < 9 || digits.length > 12) return null
  const { phone1, phone2 } = splitPhonePair(raw)
  return phone2 ?? phone1 ?? null
}

function readStrictShippingAddress(row: Record<string, unknown>): {
  zipCode: string | null
  address1: string | null
  address2: string | undefined
} {
  const nested = row.shippingAddress ?? row.shipping_address ?? row['배송지정보']
  const nestedRec = nested && typeof nested === 'object' && !Array.isArray(nested)
    ? (nested as Record<string, unknown>)
    : null

  const rawZip = (nestedRec
    ? readStrictText(nestedRec, ['zipCode', 'zip_code', 'postalCode', 'postCode', '우편번호'])
    : null)
    ?? readStrictText(row, ['zipCode', 'zip_code', 'postalCode', 'postCode', '우편번호'])

  const rawAddress1 = (nestedRec
    ? readStrictText(nestedRec, ['address1', 'baseAddress', 'address', '주소', '기본주소', '배송지'])
    : null)
    ?? readStrictText(row, ['address1', 'baseAddress', 'shippingAddress1', 'recipientAddress', '주소', '기본주소', '배송지', '배송주소'])

  const rawAddress2 = (nestedRec
    ? readStrictText(nestedRec, ['address2', 'detailedAddress', 'addressDetail', '상세주소'])
    : null)
    ?? readStrictText(row, ['address2', 'detailedAddress', 'addressDetail', '상세주소'])

  const zipDigits = rawZip?.replace(/\D/g, '') ?? ''
  const validZip = /^\d{5,6}$/.test(zipDigits) ? zipDigits : null
  const normalized = normalizeShippingAddress({
    zipCode: validZip ?? '',
    address1: rawAddress1 ?? '',
    address2: rawAddress2 ?? '',
  })

  return {
    zipCode: validZip ?? (/^\d{5,6}$/.test(normalized.zipCode) ? normalized.zipCode : null),
    address1: normalized.address1.trim() || null,
    address2: normalized.address2.trim() || undefined,
  }
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000

export function parseStrictTimestamp(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null

  // ISO-8601 with explicit timezone offset or Z
  const isoMatch = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})$/,
  )
  if (isoMatch) {
    const isoYear = Number(isoMatch[1])
    const isoMonth = Number(isoMatch[2])
    const isoDay = Number(isoMatch[3])
    const isoHour = Number(isoMatch[4])
    const isoMinute = Number(isoMatch[5])
    const isoSecond = Number(isoMatch[6] ?? 0)
    const isoCheck = new Date(Date.UTC(isoYear, isoMonth - 1, isoDay, isoHour, isoMinute, isoSecond))
    if (
      isoYear < 2000 || isoYear > 2100
      || isoMonth < 1 || isoMonth > 12
      || isoDay < 1 || isoDay > 31
      || isoHour > 23 || isoMinute > 59 || isoSecond > 59
      || isoCheck.getUTCFullYear() !== isoYear
      || isoCheck.getUTCMonth() !== isoMonth - 1
      || isoCheck.getUTCDate() !== isoDay
    ) {
      return null
    }
    const parsed = new Date(trimmed)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }

  // Explicit KST date/time string: YYYY-MM-DD[ HH:mm[:ss]] or YYYY.MM.DD / YYYY/MM/DD
  const match = trimmed.match(
    /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/,
  )
  if (!match) return null

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4] ?? 0)
  const minute = Number(match[5] ?? 0)
  const second = Number(match[6] ?? 0)

  if (
    year < 2000 || year > 2100
    || month < 1 || month > 12
    || day < 1 || day > 31
    || hour < 0 || hour > 23
    || minute < 0 || minute > 59
    || second < 0 || second > 59
  ) {
    return null
  }

  // Verify calendar date rollover (e.g. Feb 30 rejected)
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  if (
    check.getUTCFullYear() !== year
    || check.getUTCMonth() !== month - 1
    || check.getUTCDate() !== day
  ) {
    return null
  }

  return new Date(check.getTime() - KST_OFFSET_MS)
}

const ORDER_STATUS_LOOKUP: Record<string, { status: OrderStatus; collectionStatus: string }> = {
  PAYMENT_WAITING: { status: 'new', collectionStatus: 'new' },
  결제대기: { status: 'new', collectionStatus: 'new' },
  PAYED: { status: 'new', collectionStatus: 'new' },
  결제완료: { status: 'new', collectionStatus: 'new' },
  신규: { status: 'new', collectionStatus: 'new' },
  신규주문: { status: 'new', collectionStatus: 'new' },
  발주확인: { status: 'new', collectionStatus: 'ready' },
  상품준비중: { status: 'new', collectionStatus: 'ready' },
  배송준비: { status: 'new', collectionStatus: 'ready' },
  배송준비중: { status: 'new', collectionStatus: 'ready' },
  DELIVERING: { status: 'delivering', collectionStatus: 'shipped' },
  배송중: { status: 'delivering', collectionStatus: 'shipped' },
  DELIVERED: { status: 'delivered', collectionStatus: 'delivered' },
  배송완료: { status: 'delivered', collectionStatus: 'delivered' },
  PURCHASE_DECIDED: { status: 'delivered', collectionStatus: 'delivered' },
  구매확정: { status: 'delivered', collectionStatus: 'delivered' },
  CANCELED: { status: 'cancelled', collectionStatus: 'cancelled' },
  CANCEL_DONE: { status: 'cancelled', collectionStatus: 'cancelled' },
  취소완료: { status: 'cancelled', collectionStatus: 'cancelled' },
  취소처리완료: { status: 'cancelled', collectionStatus: 'cancelled' },
  RETURNED: { status: 'cancelled', collectionStatus: 'cancelled' },
  RETURN_DONE: { status: 'cancelled', collectionStatus: 'cancelled' },
  반품완료: { status: 'cancelled', collectionStatus: 'cancelled' },
  반품처리완료: { status: 'cancelled', collectionStatus: 'cancelled' },
}

const CLAIM_COMBINED_STATUS_MAP: Record<string, { claimType: ClaimType; claimStatus: ClaimStatus }> = {
  CANCEL_REQUEST: { claimType: 'cancel', claimStatus: 'requested' },
  취소요청: { claimType: 'cancel', claimStatus: 'requested' },
  CANCELING: { claimType: 'cancel', claimStatus: 'processing' },
  취소중: { claimType: 'cancel', claimStatus: 'processing' },
  취소처리중: { claimType: 'cancel', claimStatus: 'processing' },
  CANCEL_DONE: { claimType: 'cancel', claimStatus: 'completed' },
  CANCELED: { claimType: 'cancel', claimStatus: 'completed' },
  취소완료: { claimType: 'cancel', claimStatus: 'completed' },
  취소처리완료: { claimType: 'cancel', claimStatus: 'completed' },
  CANCEL_REJECT: { claimType: 'cancel', claimStatus: 'rejected' },
  취소반려: { claimType: 'cancel', claimStatus: 'rejected' },
  취소거부: { claimType: 'cancel', claimStatus: 'rejected' },
  CANCEL_WITHDRAWN: { claimType: 'cancel', claimStatus: 'withdrawn' },
  취소철회: { claimType: 'cancel', claimStatus: 'withdrawn' },

  RETURN_REQUEST: { claimType: 'return', claimStatus: 'requested' },
  반품요청: { claimType: 'return', claimStatus: 'requested' },
  COLLECTING: { claimType: 'return', claimStatus: 'processing' },
  COLLECT_DONE: { claimType: 'return', claimStatus: 'processing' },
  반품수거중: { claimType: 'return', claimStatus: 'processing' },
  반품수거완료: { claimType: 'return', claimStatus: 'processing' },
  반품처리중: { claimType: 'return', claimStatus: 'processing' },
  RETURN_DONE: { claimType: 'return', claimStatus: 'completed' },
  RETURNED: { claimType: 'return', claimStatus: 'completed' },
  반품완료: { claimType: 'return', claimStatus: 'completed' },
  반품처리완료: { claimType: 'return', claimStatus: 'completed' },
  RETURN_REJECT: { claimType: 'return', claimStatus: 'rejected' },
  반품반려: { claimType: 'return', claimStatus: 'rejected' },
  반품거부: { claimType: 'return', claimStatus: 'rejected' },
  RETURN_WITHDRAWN: { claimType: 'return', claimStatus: 'withdrawn' },
  반품철회: { claimType: 'return', claimStatus: 'withdrawn' },

  EXCHANGE_REQUEST: { claimType: 'exchange', claimStatus: 'requested' },
  교환요청: { claimType: 'exchange', claimStatus: 'requested' },
  EXCHANGING: { claimType: 'exchange', claimStatus: 'processing' },
  EXCHANGE_REDELIVERING: { claimType: 'exchange', claimStatus: 'processing' },
  교환수거중: { claimType: 'exchange', claimStatus: 'processing' },
  교환수거완료: { claimType: 'exchange', claimStatus: 'processing' },
  교환재배송중: { claimType: 'exchange', claimStatus: 'processing' },
  교환처리중: { claimType: 'exchange', claimStatus: 'processing' },
  EXCHANGE_DONE: { claimType: 'exchange', claimStatus: 'completed' },
  EXCHANGED: { claimType: 'exchange', claimStatus: 'completed' },
  교환완료: { claimType: 'exchange', claimStatus: 'completed' },
  교환처리완료: { claimType: 'exchange', claimStatus: 'completed' },
  EXCHANGE_REJECT: { claimType: 'exchange', claimStatus: 'rejected' },
  교환반려: { claimType: 'exchange', claimStatus: 'rejected' },
  교환거부: { claimType: 'exchange', claimStatus: 'rejected' },
  EXCHANGE_WITHDRAWN: { claimType: 'exchange', claimStatus: 'withdrawn' },
  교환철회: { claimType: 'exchange', claimStatus: 'withdrawn' },
}

const CLAIM_TYPE_LOOKUP: Record<string, ClaimType> = {
  cancel: 'cancel',
  CANCEL: 'cancel',
  취소: 'cancel',
  return: 'return',
  RETURN: 'return',
  반품: 'return',
  exchange: 'exchange',
  EXCHANGE: 'exchange',
  교환: 'exchange',
}

const CLAIM_STATUS_LOOKUP: Record<string, ClaimStatus> = {
  requested: 'requested',
  REQUESTED: 'requested',
  요청: 'requested',
  접수: 'requested',
  processing: 'processing',
  PROCESSING: 'processing',
  처리중: 'processing',
  진행중: 'processing',
  completed: 'completed',
  COMPLETED: 'completed',
  완료: 'completed',
  rejected: 'rejected',
  REJECTED: 'rejected',
  반려: 'rejected',
  거부: 'rejected',
  withdrawn: 'withdrawn',
  WITHDRAWN: 'withdrawn',
  철회: 'withdrawn',
}

const INQUIRY_TYPE_LOOKUP: Record<string, InquiryType> = {
  product: 'product',
  PRODUCT: 'product',
  상품: 'product',
  상품문의: 'product',
  callcenter: 'callcenter',
  CALLCENTER: 'callcenter',
  고객문의: 'callcenter',
  전화문의: 'callcenter',
  online: 'online',
  ONLINE: 'online',
  온라인: 'online',
  온라인문의: 'online',
  '1:1문의': 'online',
  고객센터: 'online',
  배송문의: 'online',
  주문문의: 'online',
}

function normalizeStatusKey(raw: string): string {
  return raw.trim().replace(/\s+/g, '')
}

function lookupClaimCombined(rawStatus: string | null): { claimType: ClaimType; claimStatus: ClaimStatus } | null {
  if (!rawStatus) return null
  const compact = normalizeStatusKey(rawStatus)
  return CLAIM_COMBINED_STATUS_MAP[compact] ?? CLAIM_COMBINED_STATUS_MAP[compact.toUpperCase()] ?? null
}

function lookupOrderStatus(rawStatus: string | null): { status: OrderStatus; collectionStatus: string } | null {
  if (!rawStatus) return null
  const compact = normalizeStatusKey(rawStatus)
  return ORDER_STATUS_LOOKUP[compact] ?? ORDER_STATUS_LOOKUP[compact.toUpperCase()] ?? null
}

function formatPeriod(period: NaverStoreBatchInput['기간'] | NaverStoreBatchInput['period']): string | null {
  if (!period) return null
  if (typeof period === 'string') return period.trim() || null
  return `${period.from}~${period.to}`
}

function formatCondition(condition: NaverStoreBatchInput['조건'] | NaverStoreBatchInput['condition']): string | null {
  if (condition == null) return null
  if (typeof condition === 'string') return condition.trim() || null
  try {
    return JSON.stringify(condition)
  } catch {
    return null
  }
}

const INQUIRY_HINT_KEYS = [
  'marketplaceInquiryId',
  'marketplace_inquiry_id',
  'inquiryId',
  'inquiry_id',
  'inquiryNo',
  'inquiry_no',
  '문의번호',
  '문의ID',
  'question',
  'inquiryContent',
  '문의내용',
  'inquiryType',
  'inquiry_type',
  '문의유형',
] as const

const CLAIM_STRONG_HINT_KEYS = [
  'claimId',
  'claim_id',
  'marketplaceClaimId',
  'marketplace_claim_id',
  'claimType',
  'claim_type',
  'claimReason',
  'claim_reason',
  'claimRequestedAt',
  'claim_requested_at',
  'claimDate',
  'claim_date',
  '클레임ID',
  '클레임번호',
  '사건ID',
  '클레임유형',
  '클레임사유',
  '클레임요청일시',
] as const

const CLAIM_EVENT_ONLY_KEYS = [
  'requestedAt',
  'requested_at',
  'completedAt',
  'completed_at',
  'reason',
  '클레임사유',
  '요청일시',
  '접수일시',
  '완료일시',
] as const

const ORDER_ROW_HINT_KEYS = [
  'orderedAt',
  'ordered_at',
  'orderDate',
  'order_date',
  '주문일시',
  'productName',
  'product_name',
  '상품명',
  'buyerName',
  'buyer_name',
  '주문자',
  '주문자명',
  'recipientName',
  'recipient_name',
  '수취인',
  '수취인명',
  'shippingAddress',
  'shipping_address',
  'unitPrice',
  'unit_price',
] as const

const ORDER_ID_KEYS = ['orderId', 'order_id', 'marketplaceOrderId', 'marketplace_order_id', '주문번호'] as const
const PRODUCT_ORDER_ID_KEYS = ['productOrderId', 'product_order_id', 'marketplaceItemId', 'marketplace_item_id', '상품주문번호'] as const
const CLAIM_ID_KEYS = ['marketplaceClaimId', 'marketplace_claim_id', 'claimId', 'claim_id', '클레임ID', '클레임번호', '사건ID'] as const
const INQUIRY_ID_KEYS = ['marketplaceInquiryId', 'marketplace_inquiry_id', 'inquiryId', 'inquiry_id', 'inquiryNo', 'inquiry_no', '문의번호', '문의ID'] as const
const STATUS_KEYS = ['status', 'claimStatus', 'claim_status', 'productOrderStatus', 'product_order_status', 'marketplaceStatus', 'marketplace_status', 'orderStatus', 'order_status', '클레임상태', '주문상태', '처리상태', '상태'] as const
const ORDER_STATUS_KEYS = ['status', 'productOrderStatus', 'product_order_status', 'marketplaceStatus', 'marketplace_status', 'orderStatus', 'order_status', '주문상태', '처리상태', '상태'] as const
const CLAIM_STATUS_ONLY_KEYS = ['claimStatus', 'claim_status', '클레임상태'] as const

function hasNonEmptyValue(row: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.some((key) => {
    if (!Object.prototype.hasOwnProperty.call(row, key)) return false
    const value = row[key]
    if (value === undefined || value === null) return false
    if (typeof value === 'string') {
      const trimmed = value.trim()
      return Boolean(trimmed) && !PLACEHOLDER_TOKENS.has(trimmed.toLowerCase())
    }
    return true
  })
}

function classifyNaverRow(
  row: Record<string, unknown>,
  conditionText: string | null,
): { ok: true; entityType: NaverSafeEntityType } | { ok: false; rawType: string } {
  const explicit = readStrictText(row, ['recordType', 'entityType', 'kind', 'dataType', '구분', '데이터유형'])
  if (explicit) {
    const normalized = explicit.toLowerCase()
    if (normalized === 'order' || normalized === '주문') return { ok: true, entityType: 'order' }
    if (normalized === 'claim' || normalized === '클레임') return { ok: true, entityType: 'claim' }
    if (normalized === 'inquiry' || normalized === '문의') return { ok: true, entityType: 'inquiry' }
    return { ok: false, rawType: explicit }
  }

  if (hasNonEmptyValue(row, INQUIRY_HINT_KEYS)) {
    return { ok: true, entityType: 'inquiry' }
  }

  if (hasNonEmptyValue(row, CLAIM_STRONG_HINT_KEYS)) {
    return { ok: true, entityType: 'claim' }
  }

  const lowerCond = conditionText ? conditionText.toLowerCase() : ''
  if (lowerCond.includes('문의') || lowerCond.includes('inquiry')) {
    return { ok: true, entityType: 'inquiry' }
  }
  if (
    lowerCond.includes('클레임')
    || lowerCond.includes('claim')
    || lowerCond.includes('취소')
    || lowerCond.includes('반품')
    || lowerCond.includes('교환')
  ) {
    return { ok: true, entityType: 'claim' }
  }

  // Real Naver order rows carry a `claim_status` column (often empty or reflecting claim state)
  // alongside `ordered_at` and order detail fields. Only classify as `claim` when the row has
  // claim event fields (requested_at / reason / completed_at) or has a non-empty claim status
  // without order-row fields.
  const hasOrderRowHints = hasNonEmptyValue(row, ORDER_ROW_HINT_KEYS)
  const hasClaimEventHints = hasNonEmptyValue(row, CLAIM_EVENT_ONLY_KEYS)
  const nonEmptyClaimStatus = readStrictText(row, CLAIM_STATUS_ONLY_KEYS)
  const rawOrderOrStatus = readStrictText(row, ORDER_STATUS_KEYS)

  if (hasClaimEventHints && (nonEmptyClaimStatus || lookupClaimCombined(rawOrderOrStatus))) {
    return { ok: true, entityType: 'claim' }
  }

  if (!hasOrderRowHints && (nonEmptyClaimStatus || lookupClaimCombined(rawOrderOrStatus))) {
    return { ok: true, entityType: 'claim' }
  }

  return { ok: true, entityType: 'order' }
}

// ─── Internal Staged Records ─────────────────────────────────────

interface StagedRowMeta {
  batchIndex: number
  rowIndex: number
  store: string
  period: string | null
  condition: string | null
  connectionId: string
  storeAlias: string
  displayName: string
  entityType: NaverSafeEntityType
  orderId: string | null
  productOrderId: string | null
  claimId: string | null
  inquiryId: string | null
  statusSignature: string | null
  rawRow: Record<string, unknown>
}

interface ValidOrderLine {
  rowIndex: number
  productOrderId: string
  productName: string
  optionText: string
  quantity: number
  unitPrice: number
  lineTotalAmount: number
  shippingFee: number | null
  sku: string | null
  marketplaceStatus: string
  status: OrderStatus
  collectionStatus: string
  buyerName: string
  buyerPhone: string
  buyerPhone2: string | null
  recipientName: string
  recipientPhone: string
  recipientPhone2: string | null
  shippingAddress: { zipCode: string; address1: string; address2: string }
  orderedAt: Date
  deliveryMessage: string | null
}

interface ReadyOrderCandidate {
  batchIndex: number
  rowIndices: number[]
  store: string
  period: string | null
  condition: string | null
  connectionId: string
  storeAlias: string
  displayName: string
  orderId: string
  items: ValidOrderLine[]
  status: OrderStatus
  marketplaceStatus: string
  collectionStatus: string
  buyerName: string
  buyerPhone: string | null
  buyerPhone2: string | null
  recipientName: string
  recipientPhone: string | null
  recipientPhone2: string | null
  shippingAddress: { zipCode: string; address1: string; address2: string }
  orderedAt: Date
  shippingFee: number | null
  deliveryMessage: string | null
  totalAmount: number
}

interface ReadyClaimCandidate {
  batchIndex: number
  rowIndices: number[]
  store: string
  period: string | null
  condition: string | null
  connectionId: string
  storeAlias: string
  displayName: string
  claimId: string
  orderId: string | null
  productOrderId: string | null
  claimType: ClaimType
  claimStatus: ClaimStatus
  originalStatus: string
  reason: string | null
  requestedAt: Date
  completedAt: Date | null
}

interface ReadyInquiryCandidate {
  batchIndex: number
  rowIndices: number[]
  store: string
  period: string | null
  condition: string | null
  connectionId: string
  storeAlias: string
  displayName: string
  inquiryId: string
  orderId: string | null
  productOrderId: string | null
  inquiryType: InquiryType
  question: string
  answer: string | null
  originalStatus: string | null
  requestedAt: Date
  answeredAt: Date | null
}

function resolveClaimTypeAndStatus(row: Record<string, unknown>): {
  ok: true
  claimType: ClaimType
  claimStatus: ClaimStatus
  originalStatus: string
} | {
  ok: false
  conflict?: { values: string[] }
  missingFields?: string[]
} {
  const rawTypeText = readStrictText(row, ['claimType', 'claim_type', '클레임유형'])
  const rawStatusText = readStrictText(row, [
    'claimStatus',
    'claim_status',
    'status',
    'productOrderStatus',
    'product_order_status',
    '클레임상태',
    '주문상태',
    '처리상태',
    '상태',
  ])

  const combined = lookupClaimCombined(rawStatusText)
  const explicitType = rawTypeText
    ? (CLAIM_TYPE_LOOKUP[normalizeStatusKey(rawTypeText)] ?? CLAIM_TYPE_LOOKUP[normalizeStatusKey(rawTypeText).toLowerCase()] ?? null)
    : null
  const explicitStatus = rawStatusText
    ? (CLAIM_STATUS_LOOKUP[normalizeStatusKey(rawStatusText)] ?? CLAIM_STATUS_LOOKUP[normalizeStatusKey(rawStatusText).toLowerCase()] ?? null)
    : null

  if (combined && explicitType && combined.claimType !== explicitType) {
    return {
      ok: false,
      conflict: {
        values: [`type:${explicitType}`, `status:${combined.claimType}:${combined.claimStatus}`],
      },
    }
  }

  if (combined) {
    return {
      ok: true,
      claimType: combined.claimType,
      claimStatus: combined.claimStatus,
      originalStatus: rawStatusText!,
    }
  }

  if (explicitType && explicitStatus) {
    return {
      ok: true,
      claimType: explicitType,
      claimStatus: explicitStatus,
      originalStatus: rawStatusText!,
    }
  }

  const missingFields: string[] = []
  if (!explicitType) missingFields.push('claimType')
  if (!explicitStatus) missingFields.push('claimStatus')
  return { ok: false, missingFields }
}

function readExistingStoreMeta(rawData: unknown): { connectionId: string | null; storeAlias: string | null } {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
    return { connectionId: null, storeAlias: null }
  }
  const rec = rawData as Record<string, unknown>
  const connectionId = typeof rec.connectionId === 'string' && rec.connectionId.trim() ? rec.connectionId.trim() : null
  const storeAlias = typeof rec.storeAlias === 'string' && rec.storeAlias.trim() ? rec.storeAlias.trim() : null
  return { connectionId, storeAlias }
}

function isDifferentStore(
  existing: { connectionId?: string | null; rawData?: unknown },
  target: { connectionId: string; storeAlias: string },
): boolean {
  if (existing.connectionId && existing.connectionId !== target.connectionId) {
    return true
  }
  const rawMeta = readExistingStoreMeta(existing.rawData)
  if (rawMeta.connectionId && rawMeta.connectionId !== target.connectionId) {
    return true
  }
  if (
    rawMeta.storeAlias
    && normalizeStoreToken(rawMeta.storeAlias) !== normalizeStoreToken(target.storeAlias)
  ) {
    return true
  }
  return false
}

function hasVerifiableStoreIdentity(existing: { connectionId?: string | null; rawData?: unknown }): boolean {
  if (existing.connectionId) return true
  const rawMeta = readExistingStoreMeta(existing.rawData)
  return Boolean(rawMeta.connectionId || rawMeta.storeAlias)
}

function isOrderStoreConflictOrAmbiguous(
  existing: { connectionId?: string | null; rawData?: unknown },
  target: { connectionId: string; storeAlias: string },
): boolean {
  if (isDifferentStore(existing, target)) return true
  return !hasVerifiableStoreIdentity(existing)
}

function sameAddress(
  a: { zipCode: string; address1: string; address2: string },
  b: { zipCode: string; address1: string; address2: string },
): boolean {
  return a.zipCode === b.zipCode && a.address1 === b.address1 && a.address2 === b.address2
}

function buildOrderReportItem(
  candidate: ReadyOrderCandidate,
  reasonCode: string,
  reasonMessage: string,
  extra?: Pick<NaverSafeReportItem, 'missingFields' | 'conflictingValues'>,
): NaverSafeReportItem {
  return {
    entityType: 'order',
    rowIndices: candidate.rowIndices,
    batchIndex: candidate.batchIndex,
    store: candidate.store,
    resolvedStoreAlias: candidate.storeAlias,
    orderId: candidate.orderId,
    productOrderIds: candidate.items.map((item) => item.productOrderId),
    claimId: null,
    inquiryId: null,
    itemCount: candidate.items.length,
    status: candidate.status,
    reasonCode,
    reasonMessage,
    ...extra,
  }
}

function buildClaimReportItem(
  candidate: ReadyClaimCandidate,
  reasonCode: string,
  reasonMessage: string,
  extra?: Pick<NaverSafeReportItem, 'missingFields' | 'conflictingValues'>,
): NaverSafeReportItem {
  return {
    entityType: 'claim',
    rowIndices: candidate.rowIndices,
    batchIndex: candidate.batchIndex,
    store: candidate.store,
    resolvedStoreAlias: candidate.storeAlias,
    orderId: candidate.orderId,
    productOrderIds: candidate.productOrderId ? [candidate.productOrderId] : [],
    claimId: candidate.claimId,
    inquiryId: null,
    status: `${candidate.claimType}:${candidate.claimStatus}`,
    reasonCode,
    reasonMessage,
    ...extra,
  }
}

function buildInquiryReportItem(
  candidate: ReadyInquiryCandidate,
  reasonCode: string,
  reasonMessage: string,
  extra?: Pick<NaverSafeReportItem, 'missingFields' | 'conflictingValues'>,
): NaverSafeReportItem {
  return {
    entityType: 'inquiry',
    rowIndices: candidate.rowIndices,
    batchIndex: candidate.batchIndex,
    store: candidate.store,
    resolvedStoreAlias: candidate.storeAlias,
    orderId: candidate.orderId,
    productOrderIds: candidate.productOrderId ? [candidate.productOrderId] : [],
    claimId: null,
    inquiryId: candidate.inquiryId,
    status: candidate.answeredAt ? 'completed' : 'requested',
    reasonCode,
    reasonMessage,
    ...extra,
  }
}

function countByEntity(items: NaverSafeReportItem[]) {
  let ordersCount = 0
  let orderItemsCount = 0
  let claimsCount = 0
  let inquiriesCount = 0
  for (const item of items) {
    if (item.entityType === 'order') {
      ordersCount++
      orderItemsCount += item.itemCount ?? Math.max(1, item.productOrderIds.length)
    } else if (item.entityType === 'claim') {
      claimsCount++
    } else {
      inquiriesCount++
    }
  }
  return {
    total: items.length,
    orders: ordersCount,
    orderItems: orderItemsCount,
    claims: claimsCount,
    inquiries: inquiriesCount,
  }
}

// ─── Main Ingest Engine ──────────────────────────────────────────

export async function runNaverSafeIngest(params: {
  userId: string
  batches: NaverStoreBatchInput[]
  dryRun: boolean
}): Promise<NaverSafeIngestReport> {
  const { userId, batches, dryRun } = params

  const naverConnections = await db
    .select({
      id: marketplaceConnections.id,
      storeAlias: marketplaceConnections.storeAlias,
      displayName: marketplaceConnections.displayName,
      metadata: marketplaceConnections.metadata,
    })
    .from(marketplaceConnections)
    .where(
      and(
        eq(marketplaceConnections.userId, userId),
        eq(marketplaceConnections.marketplaceId, NAVER_MARKETPLACE_ID),
      ),
    )

  const storesReport: NaverSafeStoreResolutionReport[] = []
  const heldConflicts: NaverSafeReportItem[] = []
  const heldInsufficientData: NaverSafeReportItem[] = []
  const skippedExisting: NaverSafeReportItem[] = []
  const readyToInsertItems: NaverSafeReportItem[] = []
  const insertedItems: NaverSafeReportItem[] = []
  let totalRows = 0

  const stagedRows: StagedRowMeta[] = []

  // Stage 1-2: Resolve store per batch & classify rows
  for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
    const batch = batches[batchIndex]
    const period = formatPeriod(batch.기간 ?? batch.period)
    const condition = formatCondition(batch.조건 ?? batch.condition)
    const resolved = resolveNaverStore(batch.store, naverConnections)
    totalRows += batch.rows.length

    storesReport.push({
      batchIndex,
      store: batch.store,
      period,
      condition,
      declaredTotal: batch.total ?? null,
      receivedRows: batch.rows.length,
      resolvedConnectionId: resolved.connection?.id ?? null,
      resolvedStoreAlias: resolved.connection?.storeAlias ?? null,
      resolvedDisplayName: resolved.connection?.displayName ?? null,
      resolutionStatus: resolved.status,
    })

    if (resolved.status !== 'resolved' || !resolved.connection) {
      for (let rowIndex = 0; rowIndex < batch.rows.length; rowIndex += 1) {
        const row = batch.rows[rowIndex]
        const classified = classifyNaverRow(row, condition)
        const entityType: NaverSafeEntityType = classified.ok ? classified.entityType : 'order'
        const orderId = readStrictId(row, ORDER_ID_KEYS)
        const productOrderId = readStrictId(row, PRODUCT_ORDER_ID_KEYS)
        const claimId = readStrictId(row, CLAIM_ID_KEYS)
        const inquiryId = readStrictId(row, INQUIRY_ID_KEYS)

        heldConflicts.push({
          entityType,
          rowIndices: [rowIndex],
          batchIndex,
          store: batch.store,
          resolvedStoreAlias: null,
          orderId,
          productOrderIds: productOrderId ? [productOrderId] : [],
          claimId,
          inquiryId,
          reasonCode: resolved.status === 'ambiguous' ? 'AMBIGUOUS_STORE' : 'UNIDENTIFIED_STORE',
          reasonMessage:
            resolved.status === 'ambiguous'
              ? '스토어명이 여러 네이버 마켓연동과 중복 일치하여 보류했습니다.'
              : '등록된 네이버 마켓연동(marketplace_connections)에서 스토어를 식별할 수 없어 보류했습니다.',
        })
      }
      continue
    }

    for (let rowIndex = 0; rowIndex < batch.rows.length; rowIndex += 1) {
      const row = batch.rows[rowIndex]
      const rowStoreOverride = readStrictText(row, ['store', 'storeAlias', 'store_alias', '스토어', '스토어명'])
      if (rowStoreOverride) {
        const rowStoreResolved = resolveNaverStore(rowStoreOverride, naverConnections)
        if (
          rowStoreResolved.status !== 'resolved'
          || !rowStoreResolved.connection
          || rowStoreResolved.connection.id !== resolved.connection.id
        ) {
          const classified = classifyNaverRow(row, condition)
          const entityType: NaverSafeEntityType = classified.ok ? classified.entityType : 'order'
          heldConflicts.push({
            entityType,
            rowIndices: [rowIndex],
            batchIndex,
            store: batch.store,
            resolvedStoreAlias: resolved.connection.storeAlias,
            orderId: readStrictId(row, ORDER_ID_KEYS),
            productOrderIds: (() => {
              const poId = readStrictId(row, PRODUCT_ORDER_ID_KEYS)
              return poId ? [poId] : []
            })(),
            claimId: readStrictId(row, CLAIM_ID_KEYS),
            inquiryId: readStrictId(row, INQUIRY_ID_KEYS),
            reasonCode: 'ROW_STORE_MISMATCH',
            reasonMessage: '행의 스토어 정보가 상위 배치 스토어와 일치하지 않아 보류했습니다.',
            conflictingValues: [
              resolved.connection.storeAlias,
              rowStoreResolved.connection?.storeAlias ?? '[unmatched_store]',
            ],
          })
          continue
        }
      }

      const classified = classifyNaverRow(row, condition)
      if (!classified.ok) {
        heldInsufficientData.push({
          entityType: 'order',
          rowIndices: [rowIndex],
          batchIndex,
          store: batch.store,
          resolvedStoreAlias: resolved.connection.storeAlias,
          orderId: readStrictId(row, ORDER_ID_KEYS),
          productOrderIds: (() => {
            const poId = readStrictId(row, PRODUCT_ORDER_ID_KEYS)
            return poId ? [poId] : []
          })(),
          claimId: readStrictId(row, CLAIM_ID_KEYS),
          inquiryId: readStrictId(row, INQUIRY_ID_KEYS),
          reasonCode: 'INVALID_RECORD_TYPE',
          reasonMessage: '지원하지 않는 레코드 유형(recordType)이어서 보류했습니다.',
          missingFields: ['recordType'],
        })
        continue
      }

      const entityType = classified.entityType
      const orderId = readStrictId(row, ORDER_ID_KEYS)
      const productOrderId = readStrictId(row, PRODUCT_ORDER_ID_KEYS)
      const claimId = readStrictId(row, CLAIM_ID_KEYS)
      const inquiryId = readStrictId(row, INQUIRY_ID_KEYS)

      let statusSignature: string | null = null
      if (entityType === 'claim') {
        const resolvedClaim = resolveClaimTypeAndStatus(row)
        if (resolvedClaim.ok) {
          statusSignature = `${resolvedClaim.claimType}:${resolvedClaim.claimStatus}`
        } else {
          const rawStatus = readStrictText(row, STATUS_KEYS)
          statusSignature = rawStatus ? 'claim:unmapped' : null
        }
      } else if (entityType === 'order') {
        const rawStatus = readStrictText(row, ORDER_STATUS_KEYS)
        const mapped = lookupOrderStatus(rawStatus)
        const rawClaimStatus = readStrictText(row, CLAIM_STATUS_ONLY_KEYS)
        const mappedClaim = lookupClaimCombined(rawClaimStatus)
        const orderPart = mapped ? `order:${mapped.collectionStatus}` : rawStatus ? 'order:unmapped' : null
        const claimPart = mappedClaim
          ? `claim:${mappedClaim.claimType}:${mappedClaim.claimStatus}`
          : rawClaimStatus
            ? 'claim:unmapped'
            : null
        if (orderPart && claimPart) {
          statusSignature = `${orderPart}|${claimPart}`
        } else {
          statusSignature = orderPart ?? claimPart
        }
      }

      stagedRows.push({
        batchIndex,
        rowIndex,
        store: batch.store,
        period,
        condition,
        connectionId: resolved.connection.id,
        storeAlias: resolved.connection.storeAlias,
        displayName: resolved.connection.displayName,
        entityType,
        orderId,
        productOrderId,
        claimId,
        inquiryId,
        statusSignature,
        rawRow: row,
      })
    }
  }

  // Stage 3: Detect cross-store & cross-row conflicts across ALL staged rows
  const orderIdStores = new Map<string, Set<string>>()
  const productOrderStores = new Map<string, Set<string>>()
  const productOrderOrderIds = new Map<string, Set<string>>()
  const productOrderClaimStatuses = new Map<string, Set<string>>()
  const productOrderClaimIds = new Map<string, Set<string>>()
  const productOrderOrderStatuses = new Map<string, Set<string>>()

  for (const row of stagedRows) {
    if (row.orderId) {
      const set = orderIdStores.get(row.orderId) ?? new Set<string>()
      set.add(row.storeAlias)
      orderIdStores.set(row.orderId, set)
    }
    if (row.productOrderId) {
      const storeSet = productOrderStores.get(row.productOrderId) ?? new Set<string>()
      storeSet.add(row.storeAlias)
      productOrderStores.set(row.productOrderId, storeSet)

      if (row.orderId) {
        const orderSet = productOrderOrderIds.get(row.productOrderId) ?? new Set<string>()
        orderSet.add(row.orderId)
        productOrderOrderIds.set(row.productOrderId, orderSet)
      }

      if (row.entityType === 'claim') {
        if (row.statusSignature) {
          const statusSet = productOrderClaimStatuses.get(row.productOrderId) ?? new Set<string>()
          statusSet.add(row.statusSignature)
          productOrderClaimStatuses.set(row.productOrderId, statusSet)
        }
        if (row.claimId) {
          const idSet = productOrderClaimIds.get(row.productOrderId) ?? new Set<string>()
          idSet.add(row.claimId)
          productOrderClaimIds.set(row.productOrderId, idSet)
        }
      }
      if (row.entityType === 'order' && row.statusSignature) {
        const statusSet = productOrderOrderStatuses.get(row.productOrderId) ?? new Set<string>()
        statusSet.add(row.statusSignature)
        productOrderOrderStatuses.set(row.productOrderId, statusSet)
      }
    }
  }

  const crossStoreOrderIds = new Set<string>()
  for (const [oid, storeSet] of orderIdStores) {
    if (storeSet.size > 1) crossStoreOrderIds.add(oid)
  }

  const crossStoreProductOrderIds = new Set<string>()
  for (const [poid, storeSet] of productOrderStores) {
    if (storeSet.size > 1) crossStoreProductOrderIds.add(poid)
  }

  const mismatchedProductOrderOrderIds = new Set<string>()
  for (const [poid, orderSet] of productOrderOrderIds) {
    if (orderSet.size > 1) mismatchedProductOrderOrderIds.add(poid)
  }

  const conflictingClaimStatusProductOrders = new Set<string>()
  for (const [poid, statusSet] of productOrderClaimStatuses) {
    if (statusSet.size > 1) conflictingClaimStatusProductOrders.add(poid)
  }
  for (const [poid, idSet] of productOrderClaimIds) {
    if (idSet.size > 1) conflictingClaimStatusProductOrders.add(poid)
  }

  const conflictingOrderStatusProductOrders = new Set<string>()
  for (const [poid, statusSet] of productOrderOrderStatuses) {
    if (statusSet.size > 1) conflictingOrderStatusProductOrders.add(poid)
  }

  // Separate rows by entity type and validate strictly
  const orderGroups = new Map<string, StagedRowMeta[]>()
  const claimRows: StagedRowMeta[] = []
  const inquiryRows: StagedRowMeta[] = []

  for (const row of stagedRows) {
    if (row.entityType === 'order') {
      const groupKey = row.orderId
        ? `${row.connectionId}\0${row.orderId}`
        : `missing-order-id:${row.batchIndex}:${row.rowIndex}`
      const list = orderGroups.get(groupKey) ?? []
      list.push(row)
      orderGroups.set(groupKey, list)
    } else if (row.entityType === 'claim') {
      claimRows.push(row)
    } else {
      inquiryRows.push(row)
    }
  }

  // Stage 4A: Validate Orders (grouped atomically by orderId)
  const validOrders: ReadyOrderCandidate[] = []

  for (const group of orderGroups.values()) {
    const first = group[0]
    const rowIndices = group.map((r) => r.rowIndex)
    const productOrderIds = Array.from(
      new Set(group.map((r) => r.productOrderId).filter((id): id is string => Boolean(id))),
    )

    // Cross-store / cross-order / status conflict checks on order group
    if (first.orderId && crossStoreOrderIds.has(first.orderId)) {
      heldConflicts.push({
        entityType: 'order',
        rowIndices,
        batchIndex: first.batchIndex,
        store: first.store,
        resolvedStoreAlias: first.storeAlias,
        orderId: first.orderId,
        productOrderIds,
        claimId: null,
        inquiryId: null,
        reasonCode: 'CROSS_STORE_ORDER_CONFLICT',
        reasonMessage: '동일 주문번호(order_id)가 서로 다른 네이버 스토어에 중복 등장하여 보류했습니다.',
        conflictingValues: Array.from(orderIdStores.get(first.orderId) ?? []),
      })
      continue
    }

    const conflictingPoCrossStore = productOrderIds.find((poid) => crossStoreProductOrderIds.has(poid))
    if (conflictingPoCrossStore) {
      heldConflicts.push({
        entityType: 'order',
        rowIndices,
        batchIndex: first.batchIndex,
        store: first.store,
        resolvedStoreAlias: first.storeAlias,
        orderId: first.orderId,
        productOrderIds,
        claimId: null,
        inquiryId: null,
        reasonCode: 'CROSS_STORE_PRODUCT_ORDER_CONFLICT',
        reasonMessage: '동일 상품주문번호(product_order_id)가 서로 다른 스토어에 중복 등장하여 보류했습니다.',
        conflictingValues: Array.from(productOrderStores.get(conflictingPoCrossStore) ?? []),
      })
      continue
    }

    const conflictingPoOrderMismatch = productOrderIds.find((poid) => mismatchedProductOrderOrderIds.has(poid))
    if (conflictingPoOrderMismatch) {
      heldConflicts.push({
        entityType: 'order',
        rowIndices,
        batchIndex: first.batchIndex,
        store: first.store,
        resolvedStoreAlias: first.storeAlias,
        orderId: first.orderId,
        productOrderIds,
        claimId: null,
        inquiryId: null,
        reasonCode: 'PRODUCT_ORDER_ID_ORDER_MISMATCH',
        reasonMessage: '동일 상품주문번호(product_order_id)가 서로 다른 주문번호에 연결되어 보류했습니다.',
        conflictingValues: Array.from(productOrderOrderIds.get(conflictingPoOrderMismatch) ?? []),
      })
      continue
    }

    const conflictingPoStatus = productOrderIds.find(
      (poid) => conflictingOrderStatusProductOrders.has(poid) || conflictingClaimStatusProductOrders.has(poid),
    )
    if (conflictingPoStatus) {
      const values = [
        ...Array.from(productOrderOrderStatuses.get(conflictingPoStatus) ?? []),
        ...Array.from(productOrderClaimStatuses.get(conflictingPoStatus) ?? []),
      ]
      heldConflicts.push({
        entityType: 'order',
        rowIndices,
        batchIndex: first.batchIndex,
        store: first.store,
        resolvedStoreAlias: first.storeAlias,
        orderId: first.orderId,
        productOrderIds,
        claimId: null,
        inquiryId: null,
        reasonCode: 'CONFLICTING_PRODUCT_ORDER_STATUS',
        reasonMessage: '동일 상품주문번호 내 상충 상태가 존재하여 최신 상태를 추정하지 않고 보류했습니다.',
        conflictingValues: values,
      })
      continue
    }

    // Validate every required source field across all rows of this order
    const missingFields = new Set<string>()
    const parsedLines: ValidOrderLine[] = []
    let lineConflict: { code: string; message: string } | null = null

    for (const meta of group) {
      const raw = meta.rawRow
      const orderId = meta.orderId
      const productOrderId = meta.productOrderId
      const productName = readStrictText(raw, ['productName', 'product_name', '상품명'])
      const optionText = readStrictText(raw, ['optionText', 'option_text', 'productOption', 'product_option', 'optionInfo', 'option', '옵션', '옵션정보'])
      const quantity = readStrictPositiveInt(raw, ['quantity', 'qty', '수량'])
      const unitPrice = readStrictPositiveNumber(raw, ['unitPrice', 'unit_price', '단가', '상품단가'])
      const rawTotalAmount = readRawValue(raw, ['totalAmount', 'total_amount', 'totalPaymentAmount', '결제금액', '상품주문금액'])
      const totalAmount = rawTotalAmount === undefined || rawTotalAmount === null || rawTotalAmount === ''
        ? (unitPrice !== null && quantity !== null ? unitPrice * quantity : null)
        : readStrictPositiveNumber(raw, ['totalAmount', 'total_amount', 'totalPaymentAmount', '결제금액', '상품주문금액'])
      const shippingFeeParsed = readStrictOptionalNonNegativeNumber(raw, ['shippingFee', 'shipping_fee', '배송비'])
      const buyerName = readStrictText(raw, ['buyerName', 'buyer_name', 'ordererName', 'orderer_name', '주문자', '주문자명', '구매자명'])
      const buyerPhone = readStrictPhone(raw, ['buyerPhone', 'buyer_phone', 'ordererTel', 'orderer_tel', '주문자연락처', '주문자전화번호', '주문자휴대폰'])
      const buyerPhone2Raw = readStrictPhone(raw, ['buyerPhone2', 'buyer_phone2'])
      const recipientName = readStrictText(raw, ['recipientName', 'recipient_name', 'receiverName', '수취인', '수취인명', '수령인', '수령인명'])
      const recipientPhone = readStrictPhone(raw, ['recipientPhone', 'recipient_phone', 'receiverTel', '연락처', '수취인연락처', '수취인전화번호', '수취인휴대폰', '수령인연락처'])
      const recipientPhone2Raw = readStrictPhone(raw, ['recipientPhone2', 'recipient_phone2'])
      const shippingAddress = readStrictShippingAddress(raw)
      const orderedAt = parseStrictTimestamp(
        readRawValue(raw, ['orderedAt', 'ordered_at', 'orderDate', 'order_date', 'paymentDate', 'payment_date', '주문일시', '결제일시']),
      )
      const rawStatus = readStrictText(raw, ORDER_STATUS_KEYS)
      const mappedStatus = lookupOrderStatus(rawStatus)
      const deliveryMessage = readStrictText(raw, ['deliveryMessage', 'delivery_message', '배송메세지', '배송메시지'])
      const sku = readStrictText(raw, ['sku', 'optionManageCode', 'sellerManagerCode', '판매자상품코드', '옵션관리코드'])

      if (!orderId) missingFields.add('orderId')
      if (!productOrderId) missingFields.add('productOrderId')
      if (!productName) missingFields.add('productName')
      if (!optionText) missingFields.add('optionText')
      if (quantity === null) missingFields.add('quantity')
      if (unitPrice === null) missingFields.add('unitPrice')
      if (totalAmount === null) missingFields.add('totalAmount')
      if (!shippingFeeParsed.valid) missingFields.add('shippingFee')
      if (!buyerName) missingFields.add('buyerName')
      if (!buyerPhone) missingFields.add('buyerPhone')
      if (!recipientName) missingFields.add('recipientName')
      if (!recipientPhone) missingFields.add('recipientPhone')
      if (!shippingAddress.zipCode) missingFields.add('shippingAddress.zipCode')
      if (!shippingAddress.address1) missingFields.add('shippingAddress.address1')
      if (!orderedAt) missingFields.add('orderedAt')
      if (!mappedStatus || !rawStatus) missingFields.add('marketplaceStatus')

      if (
        orderId && productOrderId && productName && optionText && quantity !== null
        && unitPrice !== null && totalAmount !== null && shippingFeeParsed.valid
        && buyerName && buyerPhone && recipientName && recipientPhone
        && shippingAddress.zipCode && shippingAddress.address1 && orderedAt && mappedStatus && rawStatus
      ) {
        const buyerSplit = splitPhonePair(buyerPhone, buyerPhone2Raw)
        const recipientSplit = splitPhonePair(recipientPhone, recipientPhone2Raw)

        parsedLines.push({
          rowIndex: meta.rowIndex,
          productOrderId,
          productName,
          optionText,
          quantity,
          unitPrice,
          lineTotalAmount: totalAmount,
          shippingFee: shippingFeeParsed.value,
          sku,
          marketplaceStatus: rawStatus,
          status: mappedStatus.status,
          collectionStatus: mappedStatus.collectionStatus,
          buyerName,
          buyerPhone: buyerSplit.phone1 ?? buyerSplit.phone2 ?? buyerPhone,
          buyerPhone2: buyerSplit.phone2,
          recipientName,
          recipientPhone: recipientSplit.phone1 ?? recipientSplit.phone2 ?? recipientPhone,
          recipientPhone2: recipientSplit.phone2,
          shippingAddress: {
            zipCode: shippingAddress.zipCode,
            address1: shippingAddress.address1,
            address2: shippingAddress.address2 ?? '',
          },
          orderedAt,
          deliveryMessage,
        })
      }
    }

    if (missingFields.size > 0 || !first.orderId || parsedLines.length !== group.length) {
      heldInsufficientData.push({
        entityType: 'order',
        rowIndices,
        batchIndex: first.batchIndex,
        store: first.store,
        resolvedStoreAlias: first.storeAlias,
        orderId: first.orderId,
        productOrderIds,
        claimId: null,
        inquiryId: null,
        reasonCode: 'INSUFFICIENT_ORDER_DATA',
        reasonMessage: '주문 필수 원본 필드가 누락되었거나 유효하지 않아 임의 값을 채우지 않고 보류했습니다.',
        missingFields: Array.from(missingFields).sort(),
      })
      continue
    }

    // Deduplicate identical productOrderId lines; reject conflicting duplicate productOrderId lines or header mismatch
    const uniqueLinesByPo = new Map<string, ValidOrderLine>()
    const anchor = parsedLines[0]

    for (const line of parsedLines) {
      if (
        line.buyerName !== anchor.buyerName
        || line.buyerPhone !== anchor.buyerPhone
        || line.recipientName !== anchor.recipientName
        || line.recipientPhone !== anchor.recipientPhone
        || line.orderedAt.getTime() !== anchor.orderedAt.getTime()
        || !sameAddress(line.shippingAddress, anchor.shippingAddress)
      ) {
        lineConflict = {
          code: 'INCONSISTENT_ORDER_HEADER',
          message: '동일 주문번호 내 주문자/수취인/연락처/배송지/주문일시 정보가 서로 충돌하여 보류했습니다.',
        }
        break
      }

      const prev = uniqueLinesByPo.get(line.productOrderId)
      if (!prev) {
        uniqueLinesByPo.set(line.productOrderId, line)
        continue
      }

      if (
        prev.productName !== line.productName
        || prev.optionText !== line.optionText
        || prev.quantity !== line.quantity
        || prev.unitPrice !== line.unitPrice
        || prev.status !== line.status
      ) {
        lineConflict = {
          code: 'CONFLICTING_PRODUCT_ORDER_ROWS',
          message: '동일 상품주문번호(product_order_id)가 서로 다른 품목/수량/단가/상태로 중복되어 보류했습니다.',
        }
        break
      }
    }

    if (lineConflict) {
      heldConflicts.push({
        entityType: 'order',
        rowIndices,
        batchIndex: first.batchIndex,
        store: first.store,
        resolvedStoreAlias: first.storeAlias,
        orderId: first.orderId,
        productOrderIds,
        claimId: null,
        inquiryId: null,
        reasonCode: lineConflict.code,
        reasonMessage: lineConflict.message,
      })
      continue
    }

    const uniqueLines = Array.from(uniqueLinesByPo.values())
    const buyerPair = splitPhonePair(anchor.buyerPhone, anchor.buyerPhone2)
    const recipientPair = splitPhonePair(anchor.recipientPhone, anchor.recipientPhone2)

    validOrders.push({
      batchIndex: first.batchIndex,
      rowIndices,
      store: first.store,
      period: first.period,
      condition: first.condition,
      connectionId: first.connectionId,
      storeAlias: first.storeAlias,
      displayName: first.displayName,
      orderId: first.orderId,
      items: uniqueLines,
      // Non-destructive ingest always preserves status='new' until local mapping/confirmation.
      status: 'new',
      marketplaceStatus: anchor.marketplaceStatus,
      collectionStatus: anchor.collectionStatus,
      buyerName: anchor.buyerName,
      buyerPhone: buyerPair.phone1,
      buyerPhone2: buyerPair.phone2,
      recipientName: anchor.recipientName,
      recipientPhone: recipientPair.phone1,
      recipientPhone2: recipientPair.phone2,
      shippingAddress: anchor.shippingAddress,
      orderedAt: anchor.orderedAt,
      shippingFee: anchor.shippingFee,
      deliveryMessage: anchor.deliveryMessage,
      totalAmount: uniqueLines.reduce((sum, item) => sum + item.lineTotalAmount, 0),
    })
  }

  // Stage 4B: Validate Claims
  const parsedClaimsById = new Map<string, ReadyClaimCandidate[]>()

  for (const meta of claimRows) {
    const raw = meta.rawRow
    const productOrderIds = meta.productOrderId ? [meta.productOrderId] : []

    if (meta.orderId && crossStoreOrderIds.has(meta.orderId)) {
      heldConflicts.push({
        entityType: 'claim',
        rowIndices: [meta.rowIndex],
        batchIndex: meta.batchIndex,
        store: meta.store,
        resolvedStoreAlias: meta.storeAlias,
        orderId: meta.orderId,
        productOrderIds,
        claimId: meta.claimId,
        inquiryId: null,
        reasonCode: 'CROSS_STORE_ORDER_CONFLICT',
        reasonMessage: '클레임의 주문번호가 서로 다른 스토어에 충돌하여 보류했습니다.',
        conflictingValues: Array.from(orderIdStores.get(meta.orderId) ?? []),
      })
      continue
    }

    if (meta.productOrderId && crossStoreProductOrderIds.has(meta.productOrderId)) {
      heldConflicts.push({
        entityType: 'claim',
        rowIndices: [meta.rowIndex],
        batchIndex: meta.batchIndex,
        store: meta.store,
        resolvedStoreAlias: meta.storeAlias,
        orderId: meta.orderId,
        productOrderIds,
        claimId: meta.claimId,
        inquiryId: null,
        reasonCode: 'CROSS_STORE_PRODUCT_ORDER_CONFLICT',
        reasonMessage: '클레임의 상품주문번호가 서로 다른 스토어에 충돌하여 보류했습니다.',
        conflictingValues: Array.from(productOrderStores.get(meta.productOrderId) ?? []),
      })
      continue
    }

    if (meta.productOrderId && mismatchedProductOrderOrderIds.has(meta.productOrderId)) {
      heldConflicts.push({
        entityType: 'claim',
        rowIndices: [meta.rowIndex],
        batchIndex: meta.batchIndex,
        store: meta.store,
        resolvedStoreAlias: meta.storeAlias,
        orderId: meta.orderId,
        productOrderIds,
        claimId: meta.claimId,
        inquiryId: null,
        reasonCode: 'PRODUCT_ORDER_ID_ORDER_MISMATCH',
        reasonMessage: '동일 상품주문번호가 서로 다른 주문번호에 연결되어 보류했습니다.',
        conflictingValues: Array.from(productOrderOrderIds.get(meta.productOrderId) ?? []),
      })
      continue
    }

    if (meta.productOrderId && conflictingClaimStatusProductOrders.has(meta.productOrderId)) {
      const missingFields: string[] = []
      if (!meta.claimId) missingFields.push('claimId')
      heldConflicts.push({
        entityType: 'claim',
        rowIndices: [meta.rowIndex],
        batchIndex: meta.batchIndex,
        store: meta.store,
        resolvedStoreAlias: meta.storeAlias,
        orderId: meta.orderId,
        productOrderIds,
        claimId: meta.claimId,
        inquiryId: null,
        reasonCode: 'CONFLICTING_PRODUCT_ORDER_CLAIM_STATUS',
        reasonMessage: '동일 상품주문번호 내 상충 클레임 상태가 존재하여 시각만으로 최신 상태를 추정하지 않고 보류했습니다.',
        conflictingValues: Array.from(productOrderClaimStatuses.get(meta.productOrderId) ?? []).sort(),
        ...(missingFields.length > 0 ? { missingFields } : {}),
      })
      continue
    }

    const typeAndStatus = resolveClaimTypeAndStatus(raw)
    if (!typeAndStatus.ok && typeAndStatus.conflict) {
      heldConflicts.push({
        entityType: 'claim',
        rowIndices: [meta.rowIndex],
        batchIndex: meta.batchIndex,
        store: meta.store,
        resolvedStoreAlias: meta.storeAlias,
        orderId: meta.orderId,
        productOrderIds,
        claimId: meta.claimId,
        inquiryId: null,
        reasonCode: 'CONFLICTING_CLAIM_TYPE_AND_STATUS',
        reasonMessage: '클레임 유형과 상태 값이 서로 모순되어 보류했습니다.',
        conflictingValues: typeAndStatus.conflict.values,
      })
      continue
    }

    const requestedAt = parseStrictTimestamp(
      readRawValue(raw, [
        'requestedAt',
        'requested_at',
        'claimRequestedAt',
        'claim_requested_at',
        'claimDate',
        'claim_date',
        '클레임요청일시',
        '요청일시',
        '접수일시',
        '발생일시',
      ]),
    )
    const rawCompletedAt = readRawValue(raw, ['completedAt', 'completed_at', '완료일시', '클레임완료일시'])
    const completedAtPresent = rawCompletedAt !== undefined && rawCompletedAt !== null && rawCompletedAt !== ''
    const completedAt = completedAtPresent ? parseStrictTimestamp(rawCompletedAt) : null
    const reason = readStrictText(raw, ['reason', 'claimReason', 'claim_reason', 'originalText', '클레임사유', '사유', '상세사유'])

    const missingFields: string[] = []
    if (!meta.claimId) missingFields.push('claimId')
    if (!meta.orderId && !meta.productOrderId) missingFields.push('orderId')
    if (!typeAndStatus.ok && typeAndStatus.missingFields) {
      missingFields.push(...typeAndStatus.missingFields)
    }
    if (!requestedAt) missingFields.push('requestedAt')
    if (completedAtPresent && !completedAt) missingFields.push('completedAt')

    if (missingFields.length > 0 || !meta.claimId || !typeAndStatus.ok || !requestedAt || (completedAtPresent && !completedAt)) {
      heldInsufficientData.push({
        entityType: 'claim',
        rowIndices: [meta.rowIndex],
        batchIndex: meta.batchIndex,
        store: meta.store,
        resolvedStoreAlias: meta.storeAlias,
        orderId: meta.orderId,
        productOrderIds,
        claimId: meta.claimId,
        inquiryId: null,
        reasonCode: 'INSUFFICIENT_CLAIM_DATA',
        reasonMessage: '클레임 사건 ID 또는 필수 원본 필드가 누락되어 임의 생성하지 않고 보류했습니다.',
        missingFields: Array.from(new Set(missingFields)).sort(),
      })
      continue
    }

    const candidate: ReadyClaimCandidate = {
      batchIndex: meta.batchIndex,
      rowIndices: [meta.rowIndex],
      store: meta.store,
      period: meta.period,
      condition: meta.condition,
      connectionId: meta.connectionId,
      storeAlias: meta.storeAlias,
      displayName: meta.displayName,
      claimId: meta.claimId,
      orderId: meta.orderId,
      productOrderId: meta.productOrderId,
      claimType: typeAndStatus.claimType,
      claimStatus: typeAndStatus.claimStatus,
      originalStatus: typeAndStatus.originalStatus,
      reason,
      requestedAt,
      completedAt,
    }
    const bucket = parsedClaimsById.get(candidate.claimId) ?? []
    bucket.push(candidate)
    parsedClaimsById.set(candidate.claimId, bucket)
  }

  const validClaims: ReadyClaimCandidate[] = []
  for (const [claimId, list] of parsedClaimsById) {
    if (list.length === 1) {
      validClaims.push(list[0])
      continue
    }
    const anchor = list[0]
    const allConsistent = list.every(
      (item) =>
        item.connectionId === anchor.connectionId
        && item.orderId === anchor.orderId
        && item.productOrderId === anchor.productOrderId
        && item.claimType === anchor.claimType
        && item.claimStatus === anchor.claimStatus
        && item.reason === anchor.reason
        && item.requestedAt.getTime() === anchor.requestedAt.getTime()
        && item.completedAt?.getTime() === anchor.completedAt?.getTime(),
    )
    if (!allConsistent) {
      heldConflicts.push({
        entityType: 'claim',
        rowIndices: list.map((item) => item.rowIndices[0]),
        batchIndex: anchor.batchIndex,
        store: anchor.store,
        resolvedStoreAlias: anchor.storeAlias,
        orderId: anchor.orderId,
        productOrderIds: Array.from(new Set(list.map((item) => item.productOrderId).filter((v): v is string => Boolean(v)))),
        claimId,
        inquiryId: null,
        reasonCode: 'CONFLICTING_CLAIM_ID_ROWS',
        reasonMessage: '동일 클레임 사건 ID가 상충된 상태/스토어/주문으로 중복되어 보류했습니다.',
        conflictingValues: Array.from(new Set(list.map((item) => `${item.storeAlias}:${item.claimType}:${item.claimStatus}`))).sort(),
      })
      continue
    }
    validClaims.push({
      ...anchor,
      rowIndices: list.map((item) => item.rowIndices[0]),
    })
  }

  // Stage 4C: Validate Inquiries
  const parsedInquiriesById = new Map<string, ReadyInquiryCandidate[]>()

  for (const meta of inquiryRows) {
    const raw = meta.rawRow
    const productOrderIds = meta.productOrderId ? [meta.productOrderId] : []

    if (meta.orderId && crossStoreOrderIds.has(meta.orderId)) {
      heldConflicts.push({
        entityType: 'inquiry',
        rowIndices: [meta.rowIndex],
        batchIndex: meta.batchIndex,
        store: meta.store,
        resolvedStoreAlias: meta.storeAlias,
        orderId: meta.orderId,
        productOrderIds,
        claimId: null,
        inquiryId: meta.inquiryId,
        reasonCode: 'CROSS_STORE_ORDER_CONFLICT',
        reasonMessage: '문의에 연결된 주문번호가 서로 다른 스토어에 충돌하여 보류했습니다.',
        conflictingValues: Array.from(orderIdStores.get(meta.orderId) ?? []),
      })
      continue
    }

    const question = readStrictText(raw, ['question', 'originalText', 'content', 'inquiryContent', '문의내용', '원문'])
    const answer = readStrictText(raw, ['answer', 'answerContent', '답변내용', '답변'])
    const rawTypeText = readStrictText(raw, ['inquiryType', 'inquiry_type', 'type', '문의유형'])
    const inquiryType = rawTypeText
      ? (INQUIRY_TYPE_LOOKUP[normalizeStatusKey(rawTypeText)] ?? INQUIRY_TYPE_LOOKUP[normalizeStatusKey(rawTypeText).toLowerCase()] ?? null)
      : null
    const requestedAt = parseStrictTimestamp(
      readRawValue(raw, ['requestedAt', 'requested_at', 'createdAt', 'created_at', 'inquiryDate', '문의일시', '작성일시']),
    )
    const rawAnsweredAt = readRawValue(raw, ['answeredAt', 'answered_at', '답변일시'])
    const answeredAtPresent = rawAnsweredAt !== undefined && rawAnsweredAt !== null && rawAnsweredAt !== ''
    const answeredAt = answeredAtPresent ? parseStrictTimestamp(rawAnsweredAt) : null
    const originalStatus = readStrictText(raw, ['status', 'inquiryStatus', '답변상태', '상태'])

    const missingFields: string[] = []
    if (!meta.inquiryId) missingFields.push('marketplaceInquiryId')
    if (!question) missingFields.push('question')
    if (!inquiryType) missingFields.push('inquiryType')
    if (!requestedAt) missingFields.push('requestedAt')
    if (answeredAtPresent && !answeredAt) missingFields.push('answeredAt')

    if (missingFields.length > 0 || !meta.inquiryId || !question || !inquiryType || !requestedAt || (answeredAtPresent && !answeredAt)) {
      heldInsufficientData.push({
        entityType: 'inquiry',
        rowIndices: [meta.rowIndex],
        batchIndex: meta.batchIndex,
        store: meta.store,
        resolvedStoreAlias: meta.storeAlias,
        orderId: meta.orderId,
        productOrderIds,
        claimId: null,
        inquiryId: meta.inquiryId,
        reasonCode: 'INSUFFICIENT_INQUIRY_DATA',
        reasonMessage: '문의 ID 또는 원문/필수 필드가 누락되어 임의 ID를 생성하지 않고 보류했습니다.',
        missingFields: Array.from(new Set(missingFields)).sort(),
      })
      continue
    }

    const candidate: ReadyInquiryCandidate = {
      batchIndex: meta.batchIndex,
      rowIndices: [meta.rowIndex],
      store: meta.store,
      period: meta.period,
      condition: meta.condition,
      connectionId: meta.connectionId,
      storeAlias: meta.storeAlias,
      displayName: meta.displayName,
      inquiryId: meta.inquiryId,
      orderId: meta.orderId,
      productOrderId: meta.productOrderId,
      inquiryType,
      question,
      answer,
      originalStatus,
      requestedAt,
      answeredAt,
    }
    const bucket = parsedInquiriesById.get(candidate.inquiryId) ?? []
    bucket.push(candidate)
    parsedInquiriesById.set(candidate.inquiryId, bucket)
  }

  const validInquiries: ReadyInquiryCandidate[] = []
  for (const [inquiryId, list] of parsedInquiriesById) {
    if (list.length === 1) {
      validInquiries.push(list[0])
      continue
    }
    const anchor = list[0]
    const allConsistent = list.every(
      (item) =>
        item.connectionId === anchor.connectionId
        && item.inquiryType === anchor.inquiryType
        && item.question === anchor.question
        && item.orderId === anchor.orderId
        && item.answeredAt?.getTime() === anchor.answeredAt?.getTime(),
    )
    if (!allConsistent) {
      heldConflicts.push({
        entityType: 'inquiry',
        rowIndices: list.map((item) => item.rowIndices[0]),
        batchIndex: anchor.batchIndex,
        store: anchor.store,
        resolvedStoreAlias: anchor.storeAlias,
        orderId: anchor.orderId,
        productOrderIds: Array.from(new Set(list.map((item) => item.productOrderId).filter((v): v is string => Boolean(v)))),
        claimId: null,
        inquiryId,
        reasonCode: 'CONFLICTING_INQUIRY_ID_ROWS',
        reasonMessage: '동일 문의 ID가 상충된 내용/스토어로 중복되어 보류했습니다.',
        conflictingValues: Array.from(new Set(list.map((item) => `${item.storeAlias}:${item.inquiryType}`))).sort(),
      })
      continue
    }
    validInquiries.push({
      ...anchor,
      rowIndices: list.map((item) => item.rowIndices[0]),
    })
  }

  // Stage 5: Read-Only DB Reconciliation (0 writes; enforced by READ ONLY transaction on dryRun)
  const allReferencedOrderIds = Array.from(
    new Set([
      ...validOrders.map((o) => o.orderId),
      ...validClaims.map((c) => c.orderId).filter((id): id is string => Boolean(id)),
      ...validInquiries.map((i) => i.orderId).filter((id): id is string => Boolean(id)),
    ]),
  )

  const allReferencedProductOrderIds = Array.from(
    new Set([
      ...validOrders.flatMap((o) => o.items.map((item) => item.productOrderId)),
      ...validClaims.map((c) => c.productOrderId).filter((id): id is string => Boolean(id)),
    ]),
  )
  const referencedPoIdSet = new Set(allReferencedProductOrderIds)

  const allClaimIds = Array.from(new Set(validClaims.map((c) => c.claimId)))
  const allInquiryIds = Array.from(new Set(validInquiries.map((i) => i.inquiryId)))

  const loadExistingSnapshot = async (reader: Pick<typeof db, 'select'>) => {
    const existingOrderRows = allReferencedOrderIds.length > 0
      ? await reader
          .select({
            id: orders.id,
            userId: orders.userId,
            connectionId: orders.connectionId,
            marketplaceOrderId: orders.marketplaceOrderId,
            isCopy: orders.isCopy,
            rawData: orders.rawData,
          })
          .from(orders)
          .where(
            and(
              eq(orders.marketplaceId, NAVER_MARKETPLACE_ID),
              inArray(orders.marketplaceOrderId, allReferencedOrderIds),
            ),
          )
      : []

    const existingItemRows = allReferencedProductOrderIds.length > 0
      ? await reader
          .select({
            orderId: orders.id,
            userId: orders.userId,
            connectionId: orders.connectionId,
            marketplaceOrderId: orders.marketplaceOrderId,
            rawData: orders.rawData,
            marketplaceItemId: orderItems.marketplaceItemId,
          })
          .from(orderItems)
          .innerJoin(orders, eq(orderItems.orderId, orders.id))
          .where(
            and(
              eq(orders.marketplaceId, NAVER_MARKETPLACE_ID),
              inArray(orderItems.marketplaceItemId, allReferencedProductOrderIds),
            ),
          )
      : []

    const existingClaimRows = allClaimIds.length > 0
      ? await reader
          .select({
            id: claims.id,
            userId: claims.userId,
            marketplaceClaimId: claims.marketplaceClaimId,
            claimType: claims.claimType,
            claimStatus: claims.claimStatus,
            rawData: claims.rawData,
          })
          .from(claims)
          .where(
            and(
              eq(claims.marketplaceId, NAVER_MARKETPLACE_ID),
              inArray(claims.marketplaceClaimId, allClaimIds),
            ),
          )
      : []

    const poSqlList = allReferencedProductOrderIds.length > 0
      ? sql.join(
          allReferencedProductOrderIds.map((id) => sql`${id}`),
          sql`, `,
        )
      : null

    const existingClaimsByProductOrder = poSqlList
      ? await reader
          .select({
            id: claims.id,
            userId: claims.userId,
            marketplaceClaimId: claims.marketplaceClaimId,
            claimType: claims.claimType,
            claimStatus: claims.claimStatus,
            rawData: claims.rawData,
            rawProductOrderId: sql<string | null>`coalesce(${claims.rawData}->>'productOrderId', ${claims.rawData}->>'product_order_id')`,
          })
          .from(claims)
          .where(
            and(
              eq(claims.marketplaceId, NAVER_MARKETPLACE_ID),
              sql`(
                ${claims.marketplaceClaimId} IN (${poSqlList})
                OR ${claims.rawData}->>'productOrderId' IN (${poSqlList})
                OR ${claims.rawData}->>'product_order_id' IN (${poSqlList})
              )`,
            ),
          )
      : []

    const existingInquiryRows = allInquiryIds.length > 0
      ? await reader
          .select({
            id: inquiries.id,
            userId: inquiries.userId,
            marketplaceInquiryId: inquiries.marketplaceInquiryId,
            rawData: inquiries.rawData,
          })
          .from(inquiries)
          .where(
            and(
              eq(inquiries.userId, userId),
              eq(inquiries.marketplaceId, NAVER_MARKETPLACE_ID),
              inArray(inquiries.marketplaceInquiryId, allInquiryIds),
            ),
          )
      : []

    return {
      existingOrderRows,
      existingItemRows,
      existingClaimRows,
      existingClaimsByProductOrder,
      existingInquiryRows,
    }
  }

  const {
    existingOrderRows,
    existingItemRows,
    existingClaimRows,
    existingClaimsByProductOrder,
    existingInquiryRows,
  } = dryRun
    ? await db.transaction(async (tx) => {
        await tx.execute(sql`SET TRANSACTION READ ONLY`)
        return loadExistingSnapshot(tx)
      })
    : await loadExistingSnapshot(db)

  const existingOrdersByMktOrderId = new Map<string, typeof existingOrderRows>()
  for (const row of existingOrderRows) {
    const list = existingOrdersByMktOrderId.get(row.marketplaceOrderId) ?? []
    list.push(row)
    existingOrdersByMktOrderId.set(row.marketplaceOrderId, list)
  }

  const existingItemsByPoId = new Map<string, typeof existingItemRows>()
  for (const row of existingItemRows) {
    if (!row.marketplaceItemId) continue
    const list = existingItemsByPoId.get(row.marketplaceItemId) ?? []
    list.push(row)
    existingItemsByPoId.set(row.marketplaceItemId, list)
  }

  const existingClaimsByClaimId = new Map(existingClaimRows.map((row) => [row.marketplaceClaimId, row]))
  const existingClaimsByPoId = new Map<string, typeof existingClaimsByProductOrder>()
  for (const row of existingClaimsByProductOrder) {
    const matchedKeys = new Set<string>()
    if (referencedPoIdSet.has(row.marketplaceClaimId)) {
      matchedKeys.add(row.marketplaceClaimId)
    }
    if (row.rawProductOrderId && referencedPoIdSet.has(row.rawProductOrderId)) {
      matchedKeys.add(row.rawProductOrderId)
    }
    for (const poKey of matchedKeys) {
      const list = existingClaimsByPoId.get(poKey) ?? []
      list.push(row)
      existingClaimsByPoId.set(poKey, list)
    }
  }
  const existingInquiriesByInquiryId = new Map(existingInquiryRows.map((row) => [row.marketplaceInquiryId, row]))

  // Reconcile Orders
  const readyOrders: ReadyOrderCandidate[] = []
  for (const order of validOrders) {
    const existingList = existingOrdersByMktOrderId.get(order.orderId) ?? []
    if (existingList.length > 0) {
      const storeOrWorkspaceConflict = existingList.some(
        (existing) => existing.userId !== userId || isOrderStoreConflictOrAmbiguous(existing, order),
      )
      if (storeOrWorkspaceConflict) {
        heldConflicts.push(
          buildOrderReportItem(
            order,
            'EXISTING_ORDER_STORE_OR_WORKSPACE_CONFLICT',
            '기존 DB에 동일 주문번호가 다른 스토어·워크스페이스이거나 스토어가 불명확하여 보류했습니다.',
          ),
        )
      } else {
        skippedExisting.push(
          buildOrderReportItem(
            order,
            'EXISTING_ORDER',
            '기존 DB에 이미 존재하는 네이버 주문이므로 변경 없이 건너뛰었습니다.',
          ),
        )
      }
      continue
    }

    // Check productOrderId collisions against existing order_items
    let poConflict: string | null = null
    let poExistingSameOrder = false
    for (const item of order.items) {
      const matches = existingItemsByPoId.get(item.productOrderId) ?? []
      if (matches.length === 0) continue
      const mismatch = matches.some(
        (m) =>
          m.marketplaceOrderId !== order.orderId
          || m.userId !== userId
          || isOrderStoreConflictOrAmbiguous(m, order),
      )
      if (mismatch) {
        poConflict = item.productOrderId
        break
      }
      poExistingSameOrder = true
    }

    if (poConflict) {
      heldConflicts.push(
        buildOrderReportItem(
          order,
          'EXISTING_PRODUCT_ORDER_CONFLICT',
          '기존 DB에 동일 상품주문번호(product_order_id)가 다른 주문/스토어에 등록되어 있어 보류했습니다.',
          { conflictingValues: [poConflict] },
        ),
      )
      continue
    }

    if (poExistingSameOrder) {
      skippedExisting.push(
        buildOrderReportItem(
          order,
          'EXISTING_ORDER',
          '기존 DB에 이미 존재하는 상품주문번호이므로 변경 없이 건너뛰었습니다.',
        ),
      )
      continue
    }

    readyOrders.push(order)
    readyToInsertItems.push(
      buildOrderReportItem(order, 'READY_TO_INSERT', '신규 네이버 주문으로 비파괴 삽입 대상입니다.'),
    )
  }

  // Reconcile Claims
  const readyClaims: ReadyClaimCandidate[] = []
  for (const claim of validClaims) {
    const existingClaim = existingClaimsByClaimId.get(claim.claimId)
    if (existingClaim) {
      if (existingClaim.userId !== userId || isDifferentStore(existingClaim, claim)) {
        heldConflicts.push(
          buildClaimReportItem(
            claim,
            'EXISTING_CLAIM_CONFLICT',
            '기존 DB에 동일 클레임 ID가 다른 스토어 또는 워크스페이스로 존재하여 보류했습니다.',
          ),
        )
      } else {
        skippedExisting.push(
          buildClaimReportItem(
            claim,
            'EXISTING_CLAIM',
            '기존 DB에 이미 존재하는 클레임이므로 변경 없이 건너뛰었습니다.',
          ),
        )
      }
      continue
    }

    // Global (naver, product_order_id) protection: hold if ANY existing claim in DB already references this productOrderId
    // (regardless of manual/workspace/status) under a different claimId.
    if (claim.productOrderId) {
      const existingPoClaims = existingClaimsByPoId.get(claim.productOrderId) ?? []
      const conflictingExisting = existingPoClaims.find(
        (existing) => existing.marketplaceClaimId !== claim.claimId,
      )
      if (conflictingExisting) {
        heldConflicts.push(
          buildClaimReportItem(
            claim,
            'EXISTING_PRODUCT_ORDER_CLAIM_CONFLICT',
            '기존 DB에 동일 상품주문번호에 대한 클레임이 이미 존재하여 변경/중복 없이 보류했습니다.',
            {
              conflictingValues: [
                `${conflictingExisting.claimType}:${conflictingExisting.claimStatus}`,
                `${claim.claimType}:${claim.claimStatus}`,
              ],
            },
          ),
        )
        continue
      }
    }

    // Check target order store mismatch if order already exists in DB
    const targetOrders = claim.orderId ? (existingOrdersByMktOrderId.get(claim.orderId) ?? []) : []
    if (targetOrders.some((existing) => existing.userId === userId && isDifferentStore(existing, claim))) {
      heldConflicts.push(
        buildClaimReportItem(
          claim,
          'CROSS_STORE_TARGET_ORDER_CONFLICT',
          '클레임이 참조하는 기존 주문이 다른 네이버 스토어 소속이어서 보류했습니다.',
        ),
      )
      continue
    }

    readyClaims.push(claim)
    readyToInsertItems.push(
      buildClaimReportItem(claim, 'READY_TO_INSERT', '신규 네이버 클레임으로 비파괴 삽입 대상입니다.'),
    )
  }

  // Reconcile Inquiries
  const readyInquiries: ReadyInquiryCandidate[] = []
  for (const inquiry of validInquiries) {
    const existingInquiry = existingInquiriesByInquiryId.get(inquiry.inquiryId)
    if (existingInquiry) {
      if (isDifferentStore(existingInquiry, inquiry)) {
        heldConflicts.push(
          buildInquiryReportItem(
            inquiry,
            'EXISTING_INQUIRY_STORE_CONFLICT',
            '기존 DB에 동일 문의 ID가 다른 스토어로 등록되어 있어 보류했습니다.',
          ),
        )
      } else {
        skippedExisting.push(
          buildInquiryReportItem(
            inquiry,
            'EXISTING_INQUIRY',
            '기존 DB에 이미 존재하는 문의이므로 변경 없이 건너뛰었습니다.',
          ),
        )
      }
      continue
    }

    const targetOrders = inquiry.orderId ? (existingOrdersByMktOrderId.get(inquiry.orderId) ?? []) : []
    if (targetOrders.some((existing) => existing.userId === userId && isDifferentStore(existing, inquiry))) {
      heldConflicts.push(
        buildInquiryReportItem(
          inquiry,
          'CROSS_STORE_TARGET_ORDER_CONFLICT',
          '문의가 참조하는 기존 주문이 다른 네이버 스토어 소속이어서 보류했습니다.',
        ),
      )
      continue
    }

    readyInquiries.push(inquiry)
    readyToInsertItems.push(
      buildInquiryReportItem(inquiry, 'READY_TO_INSERT', '신규 네이버 문의로 비파괴 삽입 대상입니다.'),
    )
  }

  // Stage 6: Dry-run short-circuit (strictly 0 writes!)
  let insertedOrdersCount = 0
  let insertedOrderItemsCount = 0
  let insertedSplitCopiesCount = 0
  let insertedClaimsCount = 0
  let insertedInquiriesCount = 0

  if (!dryRun) {
    // Sort deterministically to prevent advisory lock ordering deadlocks under concurrency.
    const sortedOrders = [...readyOrders].sort((a, b) => a.orderId.localeCompare(b.orderId))
    const sortedClaims = [...readyClaims].sort((a, b) => a.claimId.localeCompare(b.claimId))
    const sortedInquiries = [...readyInquiries].sort((a, b) => a.inquiryId.localeCompare(b.inquiryId))

    for (const order of sortedOrders) {
      const outcome = await insertOrderAtomically(userId, order)
      if (outcome.status === 'inserted') {
        insertedOrdersCount += 1
        insertedOrderItemsCount += outcome.insertedItems
        insertedSplitCopiesCount += outcome.splitCopies
        insertedItems.push(
          buildOrderReportItem(order, 'INSERTED', '신규 네이버 주문을 안전하게 삽입했습니다.'),
        )
      } else if (outcome.status === 'skipped') {
        skippedExisting.push(
          buildOrderReportItem(order, 'CONCURRENT_EXISTING', '동시 처리 중 이미 등록된 주문으로 확인되어 변경 없이 건너뛰었습니다.'),
        )
      } else {
        heldConflicts.push(
          buildOrderReportItem(order, outcome.reasonCode, outcome.reasonMessage),
        )
      }
    }

    for (const claim of sortedClaims) {
      const outcome = await insertClaimAtomically(userId, claim)
      if (outcome.status === 'inserted') {
        insertedClaimsCount += 1
        insertedItems.push(
          buildClaimReportItem(claim, 'INSERTED', '신규 네이버 클레임을 안전하게 삽입했습니다.'),
        )
      } else if (outcome.status === 'skipped') {
        skippedExisting.push(
          buildClaimReportItem(claim, 'CONCURRENT_EXISTING', '동시 처리 중 이미 등록된 클레임으로 확인되어 변경 없이 건너뛰었습니다.'),
        )
      } else {
        heldConflicts.push(
          buildClaimReportItem(claim, outcome.reasonCode, outcome.reasonMessage),
        )
      }
    }

    for (const inquiry of sortedInquiries) {
      const outcome = await insertInquiryAtomically(userId, inquiry)
      if (outcome.status === 'inserted') {
        insertedInquiriesCount += 1
        insertedItems.push(
          buildInquiryReportItem(inquiry, 'INSERTED', '신규 네이버 문의를 안전하게 삽입했습니다.'),
        )
      } else if (outcome.status === 'skipped') {
        skippedExisting.push(
          buildInquiryReportItem(inquiry, 'CONCURRENT_EXISTING', '동시 처리 중 이미 등록된 문의로 확인되어 변경 없이 건너뛰었습니다.'),
        )
      } else {
        heldConflicts.push(
          buildInquiryReportItem(inquiry, outcome.reasonCode, outcome.reasonMessage),
        )
      }
    }
  }

  const readyCounts = countByEntity(readyToInsertItems)
  const skippedCounts = countByEntity(skippedExisting)
  const conflictCounts = countByEntity(heldConflicts)
  const insufficientCounts = countByEntity(heldInsufficientData)

  const heldItems: NaverSafeHeldItem[] = [
    ...heldConflicts.map((item) => ({ ...item, category: 'conflict' as const })),
    ...heldInsufficientData.map((item) => ({ ...item, category: 'insufficient_data' as const })),
  ]

  return {
    dryRun,
    marketplaceId: NAVER_MARKETPLACE_ID,
    stores: storesReport,
    summary: {
      totalRows,
      readyToInsert: {
        total: readyCounts.total,
        orders: readyCounts.orders,
        orderItems: readyCounts.orderItems,
        claims: readyCounts.claims,
        inquiries: readyCounts.inquiries,
      },
      inserted: {
        total: insertedOrdersCount + insertedClaimsCount + insertedInquiriesCount,
        orders: insertedOrdersCount,
        orderItems: insertedOrderItemsCount,
        splitOrderCopies: insertedSplitCopiesCount,
        claims: insertedClaimsCount,
        inquiries: insertedInquiriesCount,
      },
      skippedExisting: {
        total: skippedCounts.total,
        orders: skippedCounts.orders,
        claims: skippedCounts.claims,
        inquiries: skippedCounts.inquiries,
      },
      heldConflicts: {
        total: conflictCounts.total,
        orders: conflictCounts.orders,
        claims: conflictCounts.claims,
        inquiries: conflictCounts.inquiries,
      },
      heldInsufficientData: {
        total: insufficientCounts.total,
        orders: insufficientCounts.orders,
        claims: insufficientCounts.claims,
        inquiries: insufficientCounts.inquiries,
      },
    },
    readyToInsert: readyToInsertItems,
    inserted: insertedItems,
    skippedExisting,
    heldConflicts,
    heldInsufficientData,
    heldItems,
  }
}

// ─── Atomic Insert-Only Writers ──────────────────────────────────

async function insertOrderAtomically(
  userId: string,
  order: ReadyOrderCandidate,
): Promise<
  | { status: 'inserted'; insertedItems: number; splitCopies: number }
  | { status: 'skipped' }
  | { status: 'conflict'; reasonCode: string; reasonMessage: string }
> {
  // Global lock key shared with order-collector.ts (`orders:<marketplaceId>:<marketplaceOrderId>`).
  const lockKey = ['orders', NAVER_MARKETPLACE_ID, order.orderId].join(':')
  const productOrderIds = order.items.map((item) => item.productOrderId)

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey})::bigint)`)

    // Re-check inside advisory lock for concurrent inserts / store mismatches.
    const existingOrders = await tx
      .select({
        id: orders.id,
        userId: orders.userId,
        connectionId: orders.connectionId,
        rawData: orders.rawData,
      })
      .from(orders)
      .where(
        and(
          eq(orders.marketplaceId, NAVER_MARKETPLACE_ID),
          eq(orders.marketplaceOrderId, order.orderId),
        ),
      )

    if (existingOrders.length > 0) {
      const conflict = existingOrders.some(
        (existing) => existing.userId !== userId || isOrderStoreConflictOrAmbiguous(existing, order),
      )
      return conflict
        ? {
            status: 'conflict',
            reasonCode: 'CONCURRENT_CROSS_STORE_CONFLICT',
            reasonMessage: '동시 처리 중 동일 주문번호가 다른 스토어·워크스페이스이거나 스토어가 불명확하여 보류했습니다.',
          }
        : { status: 'skipped' }
    }

    const existingItems = await tx
      .select({
        userId: orders.userId,
        connectionId: orders.connectionId,
        marketplaceOrderId: orders.marketplaceOrderId,
        rawData: orders.rawData,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(
        and(
          eq(orders.marketplaceId, NAVER_MARKETPLACE_ID),
          inArray(orderItems.marketplaceItemId, productOrderIds),
        ),
      )

    if (existingItems.length > 0) {
      const conflict = existingItems.some(
        (existing) =>
          existing.marketplaceOrderId !== order.orderId
          || existing.userId !== userId
          || isOrderStoreConflictOrAmbiguous(existing, order),
      )
      return conflict
        ? {
            status: 'conflict',
            reasonCode: 'CONCURRENT_PRODUCT_ORDER_CONFLICT',
            reasonMessage: '동시 처리 중 동일 상품주문번호가 다른 주문/스토어에 등록되어 보류했습니다.',
          }
        : { status: 'skipped' }
    }

    const now = new Date()
    const nowIso = now.toISOString()
    const firstItem = order.items[0]
    const totalParts = order.items.length
    const baseAmount = totalParts > 1 ? firstItem.lineTotalAmount : order.totalAmount

    const buildRawData = (line: ValidOrderLine, partIndex: number, sourceOrderId?: string): Record<string, unknown> => ({
      source: NAVER_SAFE_IMPORT_SOURCE,
      naverSafeProtected: true,
      store: order.displayName,
      storeAlias: order.storeAlias,
      connectionId: order.connectionId,
      period: order.period,
      condition: order.condition,
      productOrderId: line.productOrderId,
      productOrderIds,
      orderIdentity: {
        orderId: order.orderId,
        itemIds: [line.productOrderId],
      },
      ingestedAt: nowIso,
      ...(totalParts > 1
        ? {
            itemSplit: {
              ...(sourceOrderId ? { sourceOrderId, originalOrderId: sourceOrderId } : { original: true }),
              splitAt: nowIso,
              totalParts,
              partIndex,
            },
          }
        : {}),
    })

    const [insertedBase] = await tx
      .insert(orders)
      .values({
        internalNo: generateInternalNo(),
        userId,
        connectionId: order.connectionId,
        marketplaceId: NAVER_MARKETPLACE_ID,
        marketplaceOrderId: order.orderId,
        status: 'new',
        marketplaceStatus: firstItem.marketplaceStatus,
        marketplaceCollectionStatus: firstItem.collectionStatus,
        buyerName: order.buyerName,
        buyerPhone: order.buyerPhone,
        buyerPhone2: order.buyerPhone2,
        recipientName: order.recipientName,
        recipientPhone: order.recipientPhone,
        recipientPhone2: order.recipientPhone2,
        shippingAddress: order.shippingAddress,
        orderedAt: order.orderedAt,
        totalAmount: String(baseAmount),
        shippingFee: order.shippingFee != null ? String(order.shippingFee) : null,
        deliveryMessage: order.deliveryMessage,
        rawData: buildRawData(firstItem, 1),
        collectedAt: now,
        isCopy: false,
      })
      .onConflictDoNothing({
        target: [orders.marketplaceId, orders.marketplaceOrderId],
        where: sql`${orders.isCopy} = false`,
      })
      .returning({ id: orders.id })

    if (!insertedBase) {
      return { status: 'skipped' }
    }

    await tx
      .insert(orderItems)
      .values({
        orderId: insertedBase.id,
        marketplaceItemId: firstItem.productOrderId,
        productName: firstItem.productName,
        optionText: firstItem.optionText,
        quantity: firstItem.quantity,
        unitPrice: String(firstItem.unitPrice),
        sku: firstItem.sku,
      })
      .onConflictDoNothing()

    let splitCopies = 0
    for (let idx = 1; idx < order.items.length; idx += 1) {
      const item = order.items[idx]
      const [insertedCopy] = await tx
        .insert(orders)
        .values({
          internalNo: generateInternalNo(),
          userId,
          connectionId: order.connectionId,
          marketplaceId: NAVER_MARKETPLACE_ID,
          marketplaceOrderId: order.orderId,
          status: 'new',
          marketplaceStatus: item.marketplaceStatus,
          marketplaceCollectionStatus: item.collectionStatus,
          buyerName: order.buyerName,
          buyerPhone: order.buyerPhone,
          buyerPhone2: order.buyerPhone2,
          recipientName: order.recipientName,
          recipientPhone: order.recipientPhone,
          recipientPhone2: order.recipientPhone2,
          shippingAddress: order.shippingAddress,
          orderedAt: order.orderedAt,
          totalAmount: String(item.lineTotalAmount),
          shippingFee: item.shippingFee != null ? String(item.shippingFee) : null,
          deliveryMessage: item.deliveryMessage ?? order.deliveryMessage,
          rawData: buildRawData(item, idx + 1, insertedBase.id),
          collectedAt: now,
          isCopy: true,
        })
        .returning({ id: orders.id })

      await tx
        .insert(orderItems)
        .values({
          orderId: insertedCopy.id,
          marketplaceItemId: item.productOrderId,
          productName: item.productName,
          optionText: item.optionText,
          quantity: item.quantity,
          unitPrice: String(item.unitPrice),
          sku: item.sku,
        })
        .onConflictDoNothing()

      splitCopies += 1
    }

    return {
      status: 'inserted',
      insertedItems: order.items.length,
      splitCopies,
    }
  })
}

async function insertClaimAtomically(
  userId: string,
  claim: ReadyClaimCandidate,
): Promise<
  | { status: 'inserted' }
  | { status: 'skipped' }
  | { status: 'conflict'; reasonCode: string; reasonMessage: string }
> {
  const claimLockKey = ['claims', NAVER_MARKETPLACE_ID, claim.claimId].join(':')
  const poLockKey = claim.productOrderId
    ? ['claim-po', NAVER_MARKETPLACE_ID, claim.productOrderId].join(':')
    : null

  return db.transaction(async (tx) => {
    const lockKeys = poLockKey ? [claimLockKey, poLockKey].sort() : [claimLockKey]
    for (const key of lockKeys) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key})::bigint)`)
    }

    const [existingClaim] = await tx
      .select({
        id: claims.id,
        userId: claims.userId,
        rawData: claims.rawData,
      })
      .from(claims)
      .where(
        and(
          eq(claims.marketplaceId, NAVER_MARKETPLACE_ID),
          eq(claims.marketplaceClaimId, claim.claimId),
        ),
      )
      .limit(1)

    if (existingClaim) {
      return existingClaim.userId !== userId || isDifferentStore(existingClaim, claim)
        ? {
            status: 'conflict',
            reasonCode: 'CONCURRENT_CLAIM_CONFLICT',
            reasonMessage: '동시 처리 중 동일 클레임 ID가 다른 스토어/워크스페이스로 등록되어 보류했습니다.',
          }
        : { status: 'skipped' }
    }

    if (claim.productOrderId) {
      const existingPoClaims = await tx
        .select({
          marketplaceClaimId: claims.marketplaceClaimId,
          claimType: claims.claimType,
          claimStatus: claims.claimStatus,
        })
        .from(claims)
        .where(
          and(
            eq(claims.marketplaceId, NAVER_MARKETPLACE_ID),
            sql`(
              ${claims.marketplaceClaimId} = ${claim.productOrderId}
              OR ${claims.rawData}->>'productOrderId' = ${claim.productOrderId}
              OR ${claims.rawData}->>'product_order_id' = ${claim.productOrderId}
            )`,
          ),
        )
      const conflicting = existingPoClaims.find(
        (row) => row.marketplaceClaimId !== claim.claimId,
      )
      if (conflicting) {
        return {
          status: 'conflict',
          reasonCode: 'CONCURRENT_PRODUCT_ORDER_CLAIM_CONFLICT',
          reasonMessage: '동시 처리 중 동일 상품주문번호에 기존 클레임이 확인되어 보류했습니다.',
        }
      }
    }

    // Best-effort link to existing order in the same workspace & verified store; NULL when unlinked or store-ambiguous.
    let linkedOrderId: string | null = null
    if (claim.productOrderId) {
      const [itemOrder] = await tx
        .select({
          id: orders.id,
          connectionId: orders.connectionId,
          rawData: orders.rawData,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(
          and(
            eq(orders.userId, userId),
            eq(orders.marketplaceId, NAVER_MARKETPLACE_ID),
            eq(orderItems.marketplaceItemId, claim.productOrderId),
          ),
        )
        .limit(1)

      if (itemOrder) {
        if (isDifferentStore(itemOrder, claim)) {
          return {
            status: 'conflict',
            reasonCode: 'CROSS_STORE_TARGET_ORDER_CONFLICT',
            reasonMessage: '클레임이 참조하는 주문이 다른 스토어 소속이어서 보류했습니다.',
          }
        }
        if (hasVerifiableStoreIdentity(itemOrder)) {
          linkedOrderId = itemOrder.id
        }
      }
    }

    if (!linkedOrderId && claim.orderId) {
      const [baseOrder] = await tx
        .select({
          id: orders.id,
          connectionId: orders.connectionId,
          rawData: orders.rawData,
        })
        .from(orders)
        .where(
          and(
            eq(orders.userId, userId),
            eq(orders.marketplaceId, NAVER_MARKETPLACE_ID),
            eq(orders.marketplaceOrderId, claim.orderId),
            eq(orders.isCopy, false),
          ),
        )
        .limit(1)

      if (baseOrder) {
        if (isDifferentStore(baseOrder, claim)) {
          return {
            status: 'conflict',
            reasonCode: 'CROSS_STORE_TARGET_ORDER_CONFLICT',
            reasonMessage: '클레임이 참조하는 주문이 다른 스토어 소속이어서 보류했습니다.',
          }
        }
        if (hasVerifiableStoreIdentity(baseOrder)) {
          linkedOrderId = baseOrder.id
        }
      }
    }

    const inserted = await tx
      .insert(claims)
      .values({
        orderId: linkedOrderId,
        userId,
        marketplaceId: NAVER_MARKETPLACE_ID,
        marketplaceClaimId: claim.claimId,
        claimType: claim.claimType,
        claimStatus: claim.claimStatus,
        reason: claim.reason,
        rawData: {
          source: NAVER_SAFE_IMPORT_SOURCE,
          naverSafeProtected: true,
          store: claim.displayName,
          storeAlias: claim.storeAlias,
          connectionId: claim.connectionId,
          period: claim.period,
          condition: claim.condition,
          marketplaceOrderId: claim.orderId,
          productOrderId: claim.productOrderId,
          originalStatus: claim.originalStatus,
          completedAt: claim.completedAt?.toISOString() ?? null,
          ingestedAt: new Date().toISOString(),
        },
        requestedAt: claim.requestedAt,
      })
      .onConflictDoNothing({
        target: [claims.marketplaceId, claims.marketplaceClaimId],
      })
      .returning({ id: claims.id })

    return inserted.length > 0 ? { status: 'inserted' } : { status: 'skipped' }
  })
}

async function insertInquiryAtomically(
  userId: string,
  inquiry: ReadyInquiryCandidate,
): Promise<
  | { status: 'inserted' }
  | { status: 'skipped' }
  | { status: 'conflict'; reasonCode: string; reasonMessage: string }
> {
  const lockKey = ['inquiries', userId, NAVER_MARKETPLACE_ID, inquiry.inquiryId].join(':')

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey})::bigint)`)

    const [existing] = await tx
      .select({
        id: inquiries.id,
        rawData: inquiries.rawData,
      })
      .from(inquiries)
      .where(
        and(
          eq(inquiries.userId, userId),
          eq(inquiries.marketplaceId, NAVER_MARKETPLACE_ID),
          eq(inquiries.marketplaceInquiryId, inquiry.inquiryId),
        ),
      )
      .limit(1)

    if (existing) {
      return isDifferentStore(existing, inquiry)
        ? {
            status: 'conflict',
            reasonCode: 'CONCURRENT_INQUIRY_STORE_CONFLICT',
            reasonMessage: '동시 처리 중 동일 문의 ID가 다른 스토어로 등록되어 보류했습니다.',
          }
        : { status: 'skipped' }
    }

    let linkedOrderId: string | null = null
    if (inquiry.orderId) {
      const [baseOrder] = await tx
        .select({
          id: orders.id,
          connectionId: orders.connectionId,
          rawData: orders.rawData,
        })
        .from(orders)
        .where(
          and(
            eq(orders.userId, userId),
            eq(orders.marketplaceId, NAVER_MARKETPLACE_ID),
            eq(orders.marketplaceOrderId, inquiry.orderId),
            eq(orders.isCopy, false),
          ),
        )
        .limit(1)

      if (baseOrder) {
        if (isDifferentStore(baseOrder, inquiry)) {
          return {
            status: 'conflict',
            reasonCode: 'CROSS_STORE_TARGET_ORDER_CONFLICT',
            reasonMessage: '문의가 참조하는 주문이 다른 스토어 소속이어서 보류했습니다.',
          }
        }
        if (hasVerifiableStoreIdentity(baseOrder)) {
          linkedOrderId = baseOrder.id
        }
      }
    }

    const inserted = await tx
      .insert(inquiries)
      .values({
        userId,
        marketplaceId: NAVER_MARKETPLACE_ID,
        marketplaceInquiryId: inquiry.inquiryId,
        marketplaceOrderId: inquiry.orderId,
        orderId: linkedOrderId,
        inquiryType: inquiry.inquiryType,
        question: inquiry.question,
        answeredAt: inquiry.answeredAt,
        requestedAt: inquiry.requestedAt,
        rawData: {
          source: NAVER_SAFE_IMPORT_SOURCE,
          naverSafeProtected: true,
          store: inquiry.displayName,
          storeAlias: inquiry.storeAlias,
          connectionId: inquiry.connectionId,
          period: inquiry.period,
          condition: inquiry.condition,
          marketplaceOrderId: inquiry.orderId,
          productOrderId: inquiry.productOrderId,
          originalText: inquiry.question,
          answer: inquiry.answer,
          originalStatus: inquiry.originalStatus,
          ingestedAt: new Date().toISOString(),
        },
      })
      .onConflictDoNothing({
        target: [inquiries.userId, inquiries.marketplaceId, inquiries.marketplaceInquiryId],
      })
      .returning({ id: inquiries.id })

    return inserted.length > 0 ? { status: 'inserted' } : { status: 'skipped' }
  })
}
