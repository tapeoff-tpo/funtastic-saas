import { createHash } from 'node:crypto'
import { z } from 'zod'
import { splitPhonePair } from '@/lib/orders/phone-normalize'
import { normalizeShippingAddress } from '@/lib/orders/shipping-address'
import type { ClaimStatus, ClaimType } from '@/lib/orders/types'
import {
  MAX_CLAIM_MEMO_LENGTH,
  scrubDisallowedUrisFromRawData,
  validateAndNormalizeClaimImages,
} from '@/lib/orders/claim-attachments'
import {
  INQUIRY_MEDIA_RAW_KEYS,
  INQUIRY_VIDEO_RAW_KEYS,
  mergeInquiryAttachmentsNonDestructively,
  mergeInquiryImagesNonDestructively,
  validateAndNormalizeInquiryAttachments,
  type InquiryMediaAttachment,
} from '@/lib/cs/inquiry-attachments'
import {
  extractInquiryChannelName,
  getKakaoBizChannelSlug,
  INQUIRY_CHANNEL_NAME_KEYS,
  INQUIRY_SOURCE_URL_KEYS,
  validateAndNormalizeInquirySourceUrl,
} from '@/lib/cs/kakaobiz'
import { classifyCancelOrHoldStatus } from '@/lib/shipping/cancelled-waybill-recall'
import { normalizeBotMarketplaceId } from './marketplaces'
export { parseDelimitedRecords } from './delimited'

export type BotEntityType = 'order' | 'claim' | 'inquiry'
export type BotInquiryType = 'product' | 'callcenter' | 'online'

const PLACEHOLDER_TOKENS = new Set([
  '-',
  '--',
  '---',
  'n/a',
  'na',
  'null',
  'undefined',
  'none',
  '없음',
  '미상',
])

const SYSTEM_PLACEHOLDER_TEXT_PATTERNS: readonly RegExp[] = [
  /^배송지\s*미입력$/,
  /^카카오(?:톡)?선물하기\s*\(배송지확인\)$/,
  /^배송지\s*확인$/,
  /^배송지\s*미확인$/,
  /^배송지\s*입력\s*전$/,
  /^선물하기\s*고객$/,
  /^미입력$/,
  /^(?:000|010)-?0000-?0000$/,
  /^0{5,}$/,
]

export function isBlankOrPlaceholderText(value: string | null | undefined): boolean {
  if (typeof value !== 'string') return true
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed === '-') return true
  return SYSTEM_PLACEHOLDER_TEXT_PATTERNS.some((pattern) => pattern.test(trimmed))
}

export function isUsableUnmaskedText(value: string | null | undefined): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  return !isBlankOrPlaceholderText(trimmed) && !trimmed.includes('*')
}

const rawRecordSchema = z.record(z.string(), z.unknown())

const requestObjectSchema = z.object({
  dryRun: z.boolean().optional(),
  marketplaceId: z.string().trim().min(1).max(50).optional(),
  entityType: z.enum(['order', 'claim', 'inquiry']).optional(),
  botId: z.string().trim().max(80).optional(),
  item: rawRecordSchema.optional(),
  items: z.array(rawRecordSchema).optional(),
  orders: z.array(rawRecordSchema).optional(),
  claims: z.array(rawRecordSchema).optional(),
  inquiries: z.array(rawRecordSchema).optional(),
})

export interface RawIngestEntry {
  index: number
  hintedEntityType?: BotEntityType
  hintedMarketplaceId?: string
  raw: Record<string, unknown>
}

export interface ParsedBotIngestRequest {
  dryRun: boolean
  botId: string | null
  entries: RawIngestEntry[]
}

export interface NormalizedBotOrderItem {
  marketplaceItemId: string | null
  productName: string
  optionText: string | null
  quantity: number
  unitPrice: number
  sku: string | null
}

export interface NormalizedBotOrder {
  kind: 'order'
  indices: number[]
  marketplaceId: string
  marketplaceOrderId: string
  connectionId: string | null
  storeAlias: string | null
  orderedAt: Date | null
  buyerName: string
  hasExplicitBuyerName: boolean
  buyerPhone: string | null
  buyerPhone2: string | null
  recipientName: string
  hasExplicitRecipientName: boolean
  recipientPhone: string | null
  recipientPhone2: string | null
  shippingAddress: { zipCode: string; address1: string; address2?: string }
  totalAmount: number
  shippingFee: number | null
  shippingType: string | null
  deliveryMessage: string | null
  marketplaceStatus: string | null
  marketplaceCollectionStatus: string | null
  cancelSignal: 'cancelled' | 'cancel_requested' | null
  cancelReason: string | null
  items: NormalizedBotOrderItem[]
  rawData: Record<string, unknown>
  missingForInsert?: { reasonCode: string; message: string }
}

export interface NormalizedBotClaim {
  kind: 'claim'
  index: number
  marketplaceId: string
  marketplaceClaimId: string
  marketplaceOrderId: string | null
  claimType: ClaimType
  claimStatus: ClaimStatus
  reason: string | null
  processingMemo: string | null
  images: string[]
  productName: string | null
  optionName: string | null
  buyerName: string | null
  quantity: number | null
  requestedAt: Date
  rawData: Record<string, unknown>
}

export interface NormalizedBotInquiry {
  kind: 'inquiry'
  index: number
  marketplaceId: string
  marketplaceInquiryId: string
  marketplaceOrderId: string | null
  inquiryType: BotInquiryType
  question: string
  answer: string | null
  requestedAt: Date | null
  answeredAt: Date | null
  externalCompleted: boolean
  productName: string | null
  sourceUrl: string | null
  images: string[]
  attachments: InquiryMediaAttachment[]
  followUpMessage?: string | null
  rawData: Record<string, unknown>
  missingForInsert?: { reasonCode: string; message: string }
}

/**
 * Determines whether an incoming inquiry question text should non-destructively upgrade
 * an existing stored question (blank -> text, ellipsis summary -> full text, or shorter -> longer).
 * Never downgrades a longer full question to a shorter summary.
 */
export function shouldUpgradeInquiryQuestion(
  existingQuestion: string | null | undefined,
  incomingQuestion: string | null | undefined,
): boolean {
  const existing = (existingQuestion ?? '').trim()
  const incoming = (incomingQuestion ?? '').trim()
  if (!incoming) return false
  if (existing === incoming) return false

  if (existing.length === 0) return true

  const existingHasEllipsis = /(?:\.{2,}|…)\s*$/.test(existing)
  const incomingHasEllipsis = /(?:\.{2,}|…)\s*$/.test(incoming)
  if (existingHasEllipsis && !incomingHasEllipsis) {
    const existingBase = existing.replace(/(?:\.{2,}|…)+\s*$/, '').trim()
    if (existingBase.length === 0) return true
    if (incoming.startsWith(existingBase) && incoming.length >= existingBase.length) {
      return true
    }
  }

  return incoming.length > existing.length
}

export interface NormalizationErrorEntry {
  index: number
  entityType: BotEntityType | 'unknown'
  marketplaceId: string | null
  externalId: string | null
  marketplaceOrderId: string | null
  reasonCode: string
  message: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readRaw(row: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(row, key) && row[key] !== undefined && row[key] !== null) {
      return row[key]
    }
  }
  return undefined
}

function cleanText(value: unknown): string | null {
  if (value === undefined || value === null) return null
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : null
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || PLACEHOLDER_TOKENS.has(trimmed.toLowerCase())) return null
  return trimmed
}

function readText(row: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const val = cleanText(row[key])
    if (val) return val
  }
  return null
}

function readId(row: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const raw = row[key]
    if (typeof raw === 'string') {
      const cleaned = cleanText(raw)
      if (cleaned) return cleaned
    } else if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) {
      return String(raw)
    }
  }
  return null
}

function readInt(row: Record<string, unknown>, keys: readonly string[]): number | null {
  const raw = readRaw(row, keys)
  if (raw === undefined || raw === '') return null
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Math.trunc(raw) : null
  }
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replaceAll(',', '')
    if (!/^-?\d+$/.test(cleaned)) return null
    const parsed = Number(cleaned)
    return Number.isSafeInteger(parsed) ? parsed : null
  }
  return null
}

function readNumber(row: Record<string, unknown>, keys: readonly string[]): number | null {
  const raw = readRaw(row, keys)
  if (raw === undefined || raw === '') return null
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null
  }
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replaceAll(',', '').replace(/[^\d.-]/g, '')
    if (!cleaned || cleaned === '-' || cleaned === '.') return null
    const parsed = Number(cleaned)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/**
 * Parses timestamps in ISO8601, KST YYYY-MM-DD HH:MM(:SS), YYYY.MM.DD HH:MM(:SS),
 * YYYY/MM/DD HH:MM(:SS), YYYY-MM-DD, or Unix epoch (s/ms).
 * Timezone-less strings are interpreted as Asia/Seoul (+09:00).
 */
export function parseBotTimestamp(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value < 1e11 ? value * 1000 : value
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? null : d
  }
  if (typeof value !== 'string') return null
  const trimmed = cleanText(value)
  if (!trimmed) return null

  if (/^\d{10,13}$/.test(trimmed)) {
    const num = Number(trimmed)
    const ms = trimmed.length === 10 ? num * 1000 : num
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? null : d
  }

  // ISO8601 with explicit timezone offset or Z
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const d = new Date(trimmed)
    return Number.isNaN(d.getTime()) ? null : d
  }

  // Normalized date/time without timezone -> KST (+09:00)
  const normalized = trimmed.replace(/[./]/g, '-').replace('T', ' ')
  const dtMatch = normalized.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?(?:\.(\d+))?)?$/,
  )
  if (dtMatch) {
    const [, y, m, d, hh = '00', mm = '00', ss = '00'] = dtMatch
    const iso = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T${hh.padStart(2, '0')}:${mm.padStart(2, '0')}:${ss.padStart(2, '0')}+09:00`
    const parsed = new Date(iso)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }

  // Fallback for JS Date strings that include timezone
  if (/(GMT|UTC|[+-]\d{2}:?\d{2})/i.test(trimmed)) {
    const parsed = new Date(trimmed)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }

  return null
}

function parseTimestampFromKeys(row: Record<string, unknown>, keys: readonly string[]): Date | null {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(row, key)) continue
    const parsed = parseBotTimestamp(row[key])
    if (parsed) return parsed
  }
  return null
}

function compactDateKey(raw: string | null, date: Date): string {
  if (raw) {
    const digits = raw.replace(/\D/g, '')
    if (digits.length >= 8) return digits.slice(0, 14)
  }
  return date.toISOString().replace(/\D/g, '').slice(0, 14)
}

function shortHash(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 8)
}

export function parseBotIngestRequest(
  rawBody: unknown,
  options: { defaultDryRun?: boolean; defaultEntityType?: BotEntityType } = {},
): { ok: true; data: ParsedBotIngestRequest } | { ok: false; issues: Array<{ path: string; message: string }> } {
  if (Array.isArray(rawBody)) {
    if (rawBody.length === 0) {
      return { ok: false, issues: [{ path: '$', message: 'items 배열이 비어 있습니다.' }] }
    }
    const entries: RawIngestEntry[] = []
    for (let i = 0; i < rawBody.length; i += 1) {
      if (!isRecord(rawBody[i])) {
        return { ok: false, issues: [{ path: `$[${i}]`, message: '각 항목은 JSON 객체여야 합니다.' }] }
      }
      entries.push({
        index: i,
        hintedEntityType: options.defaultEntityType,
        raw: rawBody[i] as Record<string, unknown>,
      })
    }
    return {
      ok: true,
      data: { dryRun: options.defaultDryRun ?? false, botId: null, entries },
    }
  }

  if (!isRecord(rawBody)) {
    return { ok: false, issues: [{ path: '$', message: '요청 본문은 JSON 객체 또는 배열이어야 합니다.' }] }
  }

  const parsed = requestObjectSchema.safeParse(rawBody)
  if (!parsed.success) {
    // Never echo raw values in validation errors (PII safety).
    return {
      ok: false,
      issues: parsed.error.issues.slice(0, 20).map((issue) => ({
        path: issue.path.map(String).join('.') || '$',
        message: issue.message,
      })),
    }
  }

  const data = parsed.data
  const dryRun = data.dryRun ?? options.defaultDryRun ?? false
  const topMarketplace = data.marketplaceId
  const topEntity = data.entityType ?? options.defaultEntityType
  const botId = data.botId ?? null
  const entries: RawIngestEntry[] = []
  let idx = 0

  if (data.item) {
    entries.push({ index: idx++, hintedEntityType: topEntity, hintedMarketplaceId: topMarketplace, raw: data.item })
  }
  if (data.items) {
    for (const row of data.items) {
      entries.push({ index: idx++, hintedEntityType: topEntity, hintedMarketplaceId: topMarketplace, raw: row })
    }
  }
  if (data.orders) {
    for (const row of data.orders) {
      entries.push({ index: idx++, hintedEntityType: 'order', hintedMarketplaceId: topMarketplace, raw: row })
    }
  }
  if (data.claims) {
    for (const row of data.claims) {
      entries.push({ index: idx++, hintedEntityType: 'claim', hintedMarketplaceId: topMarketplace, raw: row })
    }
  }
  if (data.inquiries) {
    for (const row of data.inquiries) {
      entries.push({ index: idx++, hintedEntityType: 'inquiry', hintedMarketplaceId: topMarketplace, raw: row })
    }
  }

  // Flat single-item object (no wrapper keys)
  const hasWrapper = Boolean(data.item || data.items || data.orders || data.claims || data.inquiries)
  if (!hasWrapper) {
    entries.push({
      index: 0,
      hintedEntityType: topEntity,
      hintedMarketplaceId: topMarketplace,
      raw: rawBody as Record<string, unknown>,
    })
  }

  if (entries.length === 0) {
    return { ok: false, issues: [{ path: '$', message: '등록할 항목이 최소 1건 이상 필요합니다.' }] }
  }

  return {
    ok: true,
    data: { dryRun, botId, entries },
  }
}

export function detectEntityTypeFromRaw(
  raw: Record<string, unknown>,
  hinted?: BotEntityType,
): BotEntityType | null {
  const explicit = readText(raw, ['entityType', 'recordType', 'kind', 'source', 'dataType', '구분'])
  if (explicit) {
    const lower = explicit.toLowerCase()
    if (lower === 'order' || lower === 'orders' || lower === '주문') return 'order'
    if (lower === 'claim' || lower === 'claims' || lower === '클레임') return 'claim'
    if (lower === 'inquiry' || lower === 'inquiries' || lower === 'qna' || lower === '문의') return 'inquiry'
  }
  if (hinted) return hinted

  if (
    readId(raw, ['inquiryId', 'marketplaceInquiryId', 'talkIdx', 'board_idx', 'qnaId', 'roomId', '문의ID', '문의번호'])
    || readText(raw, ['question', 'inquiryType', 'inquiryStatus', 'replyStatus', 'thread_content', 'qnaTitle', 'questionText'])
    || isRecord(raw.questionInfo)
    || isRecord(raw.latest_message)
  ) {
    return 'inquiry'
  }

  if (
    readId(raw, ['claimId', 'marketplaceClaimId', 'claimGroupId', 'orderClaimId', 'returnId', 'requestId', 'cancel_sno', 'exchange_sno', 'returnIdx', 'changeIdx'])
    || readText(raw, ['claimType', 'claimStatus', 'cancelStatus', 'changeStatus', 'base_status'])
    || isRecord(raw.cancelInfo)
    || isRecord(raw.refundInfo)
  ) {
    return 'claim'
  }

  if (
    Array.isArray(raw.items)
    || readText(raw, ['orderedAt', 'order_date', 'paymentDate', 'dateOrder', 'payedAt'])
    || readText(raw, ['buyerName', 'recipientName', 'ordererName', 'receiveName'])
  ) {
    return 'order'
  }

  return null
}

function normalizeClaimType(rawValue: string | null): ClaimType | null {
  if (!rawValue) return null
  const s = rawValue.trim().toLowerCase()
  if (s === 'cancel' || s.includes('취소') || s.includes('cancel') || s.includes('출고중지') || s.includes('발송중지')) return 'cancel'
  if (s === 'return' || s === 'refund' || s.includes('반품') || s.includes('환불') || s.includes('return') || s.includes('refund')) {
    return 'return'
  }
  if (s === 'exchange' || s.includes('교환') || s.includes('exchange') || s.includes('change')) return 'exchange'
  return null
}

function normalizeClaimStatus(rawValue: string | null, claimType: ClaimType): ClaimStatus | null {
  if (!rawValue) return null
  const s = rawValue.trim().toLowerCase()

  if (s === 'requested' || s === 'request' || s === '신규' || s === '접수' || s === '요청') return 'requested'
  if (s === 'processing' || s === 'progress' || s === '처리중' || s === '진행' || s === '진행중') return 'processing'
  if (s === 'completed' || s === 'complete' || s === 'done' || s === '완료') return 'completed'
  if (s === 'rejected' || s === 'reject' || s === '반려' || s === '거부') return 'rejected'
  if (s === 'withdrawn' || s === 'withdraw' || s === '철회') return 'withdrawn'

  // Rejection / cancellation of a return/exchange claim
  if (s.includes('거부') || s.includes('반려') || s.includes('거절') || s === 'rejected') return 'rejected'
  if (
    (claimType === 'return' || claimType === 'exchange')
    && (s.includes('취소') || s.includes('철회') || s.includes('withdrawn'))
  ) {
    return 'withdrawn'
  }

  // Requested states (check before completion so "취소요청", "cancel_requested" never misclassify)
  if (
    s.includes('요청')
    || s.includes('접수')
    || s === 'requested'
    || s === 'cancel_request'
    || s === 'cancel_requested'
    || s === '출고중지'
    || s === '발송중지'
    || s.startsWith('canceling-')
    || s.startsWith('cancelling-')
  ) {
    return 'requested'
  }

  // Completion states across malls
  if (
    s.includes('완료')
    || s === 'completed'
    || s === 'cancelled'
    || s === 'canceled'
    || s === 'cancel_done'
    || s === 'cancel_complete'
    || s === 'cancelled_order'
    || s === 'refunded'
    || s.startsWith('canceled-')
    || s.startsWith('cancelled-')
    || s === '취소'
    || s === '배송취소'
    || s === '구매취소'
    || s === '판매취소'
    || s === '공급사주문취소'
    || s === '판매사주문취소'
  ) {
    return 'completed'
  }

  // Processing / collection / redelivery / hold states
  if (
    s.includes('진행')
    || s.includes('보류')
    || s.includes('수거')
    || (s.includes('승인') && !s.includes('승인 요청'))
    || s.includes('재배송')
    || s === 'approved'
    || s === 'collect_requested'
    || s === 'collecting'
    || s === 'collected'
    || s === 'redelivering'
    || s === 'delivering'
    || s === 'refunding'
    || s.startsWith('refunding-')
  ) {
    return 'processing'
  }

  return null
}

function normalizeAblyExchangeStatus(code: number): ClaimStatus {
  if (code >= 4) return 'completed'
  if (code >= 1) return 'processing'
  return 'requested'
}

function normalizeInquiryType(rawType: string | null, raw: Record<string, unknown>): BotInquiryType {
  if (rawType) {
    const lower = rawType.trim().toLowerCase()
    if (lower === 'product' || lower.includes('상품') || lower.includes('item') || lower.includes('qna')) {
      return 'product'
    }
    if (lower === 'callcenter' || lower.includes('콜') || lower.includes('고객') || lower.includes('1:1')) {
      return 'callcenter'
    }
    if (lower === 'online' || lower.includes('온라인') || lower.includes('주문') || lower.includes('배송') || lower.includes('메신저')) {
      return 'online'
    }
  }
  if (readId(raw, ['qnaId', 'itemNo']) || isRecord(raw.product)) return 'product'
  return 'online'
}

function normalizeOrderStatusString(rawStatus: string | null): { collectionStatus: string } {
  if (!rawStatus) return { collectionStatus: 'new' }
  const s = rawStatus.trim().toLowerCase()
  if (s.includes('취소') || s.includes('cancel')) return { collectionStatus: 'cancelled' }
  if (s.includes('반품') || s.includes('교환') || s.includes('환불') || s.includes('return') || s.includes('exchange') || s.includes('refund')) {
    return { collectionStatus: 'claim' }
  }
  if (s.includes('배송완료') || s.includes('구매확정') || s === 'arrived' || s === 'reviewed' || s === 'delivered') {
    return { collectionStatus: 'delivered' }
  }
  if (s.includes('배송중') || s === 'shipping' || s === 'in_transit') {
    return { collectionStatus: 'shipping' }
  }
  if (s.includes('준비') || s === 'preparing' || s === 'ready_to_ship') {
    return { collectionStatus: 'ready' }
  }
  return { collectionStatus: 'new' }
}

/**
 * Expands wrapper objects (e.g., Toss claim groups with `lines[]`, Ably claim envelopes with `order_items[]`)
 * into flat claim candidate entries before field normalization.
 */
function expandRawEntry(entry: RawIngestEntry, entityType: BotEntityType, marketplaceId: string): RawIngestEntry[] {
  const raw = entry.raw

  // Toss group-level claim with lines[]
  if (entityType === 'claim' && marketplaceId === 'toss-shopping' && Array.isArray(raw.lines) && raw.lines.length > 0 && !readId(raw, ['claimId', 'marketplaceClaimId'])) {
    const groupMeta: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(raw)) {
      if (k !== 'lines') groupMeta[k] = v
    }
    return raw.lines
      .filter((line): line is Record<string, unknown> => isRecord(line))
      .map((line) => ({
        index: entry.index,
        hintedEntityType: 'claim',
        hintedMarketplaceId: marketplaceId,
        raw: {
          ...groupMeta,
          ...line,
          claimGroupId: raw.claimGroupId ?? groupMeta.claimGroupId,
          orderId: raw.orderId ?? (isRecord(line.order) ? line.order.id : undefined),
          requestedDt: raw.requestedDt,
          claimType: raw.type ?? raw.claimType,
          reason: line.requestRejectReason ?? raw.detailReason ?? raw.reasonLabel ?? raw.reasonCode,
          _tossGroupMeta: groupMeta,
          _tossLine: line,
        },
      }))
  }

  // Ably cancel/return envelope with order_items[]
  if (entityType === 'claim' && marketplaceId === 'ably' && Array.isArray(raw.order_items) && raw.order_items.length > 0 && !readId(raw, ['claimId', 'marketplaceClaimId', 'cancel_sno'])) {
    const returnType = readText(raw, ['return_type'])
    const derivedType: ClaimType = returnType?.toLowerCase().includes('return') ? 'return' : 'cancel'
    return raw.order_items
      .filter((oi): oi is Record<string, unknown> => isRecord(oi))
      .map((oi) => ({
        index: entry.index,
        hintedEntityType: 'claim',
        hintedMarketplaceId: marketplaceId,
        raw: {
          ...oi,
          parentSno: raw.sno,
          return_delivery: raw.return_delivery,
          return_type: raw.return_type,
          claimType: oi.cancel_type ?? derivedType,
        },
      }))
  }

  return [entry]
}

function deriveClaimId(
  marketplaceId: string,
  claimType: ClaimType,
  raw: Record<string, unknown>,
  marketplaceOrderId: string | null,
  requestedAt: Date,
): string | null {
  const explicit = readId(raw, ['claimId', 'marketplaceClaimId', 'referenceId', 'orderClaimId', '클레임ID', '클레임번호'])
  if (explicit) {
    // Allow explicit canonical IDs; caller takes ownership of explicit ID format.
    return explicit.slice(0, 200)
  }

  if (marketplaceId === 'toss-shopping') {
    const groupId = readId(raw, ['claimGroupId'])
    return groupId ? `${claimType}:group:${groupId}` : null
  }

  if (marketplaceId === 'banana-b2b') {
    const reqId = readId(raw, ['requestId'])
    if (reqId) return `${claimType}:${reqId}`
  }

  if (marketplaceId === 'domeggook') {
    const orderNo = marketplaceOrderId ?? readId(raw, ['no', 'orderNo'])
    if (!orderNo) return null
    if (claimType === 'cancel') return `cancel:${orderNo}`
    const rawDate = readText(raw, ['dateApply', 'requestedAt', 'dateOrder'])
    const dateKey = compactDateKey(rawDate, requestedAt)
    return `${claimType}:${orderNo}:${dateKey}`
  }

  if (marketplaceId === 'ably') {
    const exchangeSno = readId(raw, ['exchange_sno'])
    if (exchangeSno) return `exchange:${exchangeSno}`
    const cancelSno = readId(raw, ['cancel_sno'])
    if (cancelSno) return `${claimType}:${cancelSno}`
    const sno = readId(raw, ['sno'])
    if (sno) return `${claimType}:${sno}`
  }

  if (marketplaceId === 'always') {
    const id = readId(raw, ['_id']) ?? marketplaceOrderId
    if (id) return `${claimType}:${id}`
  }

  if (marketplaceId === 'domesin') {
    if (claimType === 'return') {
      const returnIdx = readId(raw, ['returnIdx', 'orderIdx'])
      if (returnIdx) return `return:${returnIdx}`
    }
    if (claimType === 'exchange') {
      const changeIdx = readId(raw, ['changeIdx', 'orderIdx'])
      if (changeIdx) return `exchange:${changeIdx}`
    }
    const orderIdx = readId(raw, ['orderIdx']) ?? marketplaceOrderId
    if (orderIdx) return `${claimType}:${orderIdx}`
  }

  if (marketplaceId === 'ownerclan') {
    const ordercode = readId(raw, ['ordercode']) ?? marketplaceOrderId
    if (ordercode) return `${claimType}:${ordercode}`
  }

  if (marketplaceId === 'funtastic-b2b') {
    const returnId = readId(raw, ['returnId'])
    if (returnId) return `${claimType}:${returnId}`
  }

  const fallback = readId(raw, ['id', 'returnId', 'requestId', 'productOrderId'])
  return fallback ? `${claimType}:${fallback}`.slice(0, 200) : null
}

function deriveInquiryId(marketplaceId: string, raw: Record<string, unknown>): string | null {
  const explicit = readId(raw, ['inquiryId', 'marketplaceInquiryId', 'referenceId', '문의ID', '문의번호'])
  if (explicit) return explicit.slice(0, 255)

  if (marketplaceId === 'ownerclan') {
    const vidx = readId(raw, ['vidx'])
    const boardIdx = readId(raw, ['board_idx'])
    if (vidx && boardIdx) return `${vidx}:${boardIdx}`
    if (boardIdx) return boardIdx
    const no = readId(raw, ['no'])
    if (no) return no
  }

  if (marketplaceId === 'toss-shopping') {
    const qnaId = readId(raw, ['qnaId'])
    if (qnaId) return `qna:${qnaId}`
    const roomId = readId(raw, ['roomId'])
    if (roomId) return `msg:${roomId}`
  }

  if (marketplaceId === 'ably') {
    const sno = readId(raw, ['sno'])
    if (sno) return sno
  }

  if (marketplaceId === 'always') {
    const id = readId(raw, ['_id'])
    if (id) return id
  }

  if (marketplaceId === 'banana-b2b') {
    const id = readId(raw, ['id'])
    if (id) return id
  }

  if (marketplaceId === 'domeggook') {
    const no = readId(raw, ['no'])
    if (no) return no
  }

  if (marketplaceId === 'domesin') {
    const talkIdx = readId(raw, ['talkIdx'])
    if (talkIdx) return talkIdx
  }

  if (marketplaceId === 'kakaobiz') {
    const roomId = readId(raw, ['roomId', 'room_id', 'chatRoomId', 'chat_room_id', 'chatId', 'chat_id'])
    if (roomId) {
      if (roomId.toLowerCase().startsWith('kakaobiz-')) return roomId.slice(0, 255)
      const rawChannel = readText(raw, INQUIRY_CHANNEL_NAME_KEYS)
      const slug = getKakaoBizChannelSlug(rawChannel)
      return (slug ? `kakaobiz-${slug}-${roomId}` : `kakaobiz-${roomId}`).slice(0, 255)
    }
  }

  return readId(raw, ['id', 'sno', 'no'])?.slice(0, 255) ?? null
}

function extractOrderItemsFromRaw(raw: Record<string, unknown>): {
  items: NormalizedBotOrderItem[]
  error?: string
} {
  if (Array.isArray(raw.items) && raw.items.length > 0) {
    const parsedItems: NormalizedBotOrderItem[] = []
    for (const entry of raw.items) {
      if (!isRecord(entry)) {
        return { items: [], error: 'items 배열의 각 요소는 객체여야 합니다.' }
      }
      const productName = readText(entry, [
        'productName',
        'product_name',
        'itemTitle',
        'goods_name',
        'title',
        'product_and_option',
        '상품명',
      ])
      if (!productName) {
        return { items: [], error: '주문 상품명(productName)이 누락되었습니다.' }
      }
      const quantity = readInt(entry, ['quantity', 'qty', 'ea', '수량']) ?? 1
      if (quantity < 1) {
        return { items: [], error: '주문 수량(quantity)은 1 이상이어야 합니다.' }
      }
      const explicitUnit = readNumber(entry, ['unitPrice', 'unit_price', 'price', '단가'])
      const lineTotal = readNumber(entry, ['totalPrice', 'totalAmount', 'amount', 'amt', 'exact_amount', '결제금액'])
      const unitPrice = explicitUnit ?? (lineTotal != null ? Math.round((lineTotal / quantity) * 100) / 100 : 0)
      parsedItems.push({
        marketplaceItemId: readId(entry, [
          'marketplaceItemId',
          'marketplace_item_id',
          'orderProductId',
          'productOrderId',
          'sno',
          'id',
        ]),
        productName,
        optionText: readText(entry, ['optionText', 'option_text', 'optionName', 'option_info', 'opt', '옵션']),
        quantity,
        unitPrice: Math.max(0, unitPrice),
        sku: readText(entry, ['sku', 'productManagementCode', 'productItemManagementCode', 'goods_custom_code', 'selfcode']),
      })
    }
    return { items: parsedItems }
  }

  // Flat single-item order row
  const itemInfo = isRecord(raw.itemInfo) ? raw.itemInfo : null
  const productName =
    readText(raw, [
      'productName',
      'product_name',
      'itemTitle',
      'goods_name',
      'title',
      'productInfo',
      '상품명',
    ])
    ?? (itemInfo ? readText(itemInfo, ['itemTitle', 'productName']) : null)

  if (!productName) {
    return { items: [], error: '주문 상품명(productName 또는 items)이 필요합니다.' }
  }

  const quantity = readInt(raw, ['quantity', 'qty', 'ea', '수량']) ?? 1
  if (quantity < 1) {
    return { items: [], error: '주문 수량(quantity)은 1 이상이어야 합니다.' }
  }
  const explicitUnit = readNumber(raw, ['unitPrice', 'unit_price', 'price', 'unit_price', '단가'])
  const lineTotal = readNumber(raw, ['totalAmount', 'totalPrice', 'amount', 'amt', 'exact_amount', 'productTotal', '결제금액'])
  const unitPrice = explicitUnit ?? (lineTotal != null ? Math.round((lineTotal / quantity) * 100) / 100 : 0)

  const selectedOption = isRecord(raw.selectedOption) ? raw.selectedOption : null
  const optionText =
    readText(raw, ['optionText', 'option_text', 'optionName', 'option_info', 'opt', '옵션'])
    ?? (selectedOption ? readText(selectedOption, ['optionCode', 'name']) : null)

  return {
    items: [
      {
        marketplaceItemId: readId(raw, [
          'marketplaceItemId',
          'marketplace_item_id',
          'orderProductId',
          'productOrderId',
          'sno',
        ]),
        productName,
        optionText,
        quantity,
        unitPrice: Math.max(0, unitPrice),
        sku: readText(raw, ['sku', 'productManagementCode', 'productItemManagementCode', 'goods_custom_code', 'itemNo']),
      },
    ],
  }
}

function normalizeSingleOrder(
  entry: RawIngestEntry,
  marketplaceId: string,
  botId: string | null,
): { ok: true; value: NormalizedBotOrder } | { ok: false; error: NormalizationErrorEntry } {
  const raw = entry.raw
  const marketplaceOrderId = readId(raw, [
    'marketplaceOrderId',
    'marketplace_order_id',
    'orderNumber',
    'order_number',
    'orderId',
    'order_id',
    'orderNo',
    'ordercode',
    'order_sno',
    'orderIdx',
    'orderCode',
    'no',
    '_id',
    '주문번호',
  ])

  if (!marketplaceOrderId || marketplaceOrderId.length > 200) {
    return {
      ok: false,
      error: {
        index: entry.index,
        entityType: 'order',
        marketplaceId,
        externalId: null,
        marketplaceOrderId: null,
        reasonCode: 'MISSING_ORDER_ID',
        message: '주문번호(marketplaceOrderId / orderId)가 필요합니다.',
      },
    }
  }

  const orderedAt = parseTimestampFromKeys(raw, [
    'orderedAt',
    'ordered_at',
    'orderDate',
    'order_date',
    'paymentDate',
    'payedAt',
    'dateOrder',
    'datePay',
    'createdAt',
    '주문일시',
  ])

  const itemExtraction = extractOrderItemsFromRaw(raw)

  const addressInfo = isRecord(raw.addressInfo) ? raw.addressInfo : null
  const shippingAddrObj = isRecord(raw.shippingAddress) ? raw.shippingAddress : null

  const explicitBuyerName = readText(raw, [
    'buyerName',
    'buyer_name',
    'ordererName',
    'userName',
    'buyName',
    '주문자명',
    '구매자명',
  ])
  const explicitRecipientName =
    readText(raw, ['recipientName', 'recipient_name', 'receiverName', 'receiveName', '수령인명'])
    ?? (addressInfo ? readText(addressInfo, ['recipient']) : null)

  const buyerPhonePair = splitPhonePair(
    readText(raw, ['buyerPhone', 'buyer_phone', 'ordererPhone', 'buyer_tel', 'buyMobile', '구매자연락처']),
    readText(raw, ['buyerPhone2', 'buyer_phone2']),
  )
  const recipientPhonePair = splitPhonePair(
    readText(raw, ['recipientPhone', 'recipient_phone', 'receiverPhone', 'receiveTel', 'receiver_tel', 'receiveMobile', '수령인연락처'])
      ?? (addressInfo ? readText(addressInfo, ['recipientPhoneNumber']) : null),
    readText(raw, ['recipientPhone2', 'recipient_phone2', 'receiveTel2']),
  )

  const shippingAddress = normalizeShippingAddress({
    zipCode:
      (shippingAddrObj ? readText(shippingAddrObj, ['zipCode', 'postcode']) : null)
      ?? (addressInfo ? readText(addressInfo, ['postcode']) : null)
      ?? readText(raw, ['zipCode', 'zip_code', '우편번호'])
      ?? '',
    address1:
      (shippingAddrObj ? readText(shippingAddrObj, ['address1', 'address']) : null)
      ?? (addressInfo ? readText(addressInfo, ['postcodeAddress']) : null)
      ?? readText(raw, ['address1', 'address', 'receiveAddr', '배송지'])
      ?? '',
    address2:
      (shippingAddrObj ? readText(shippingAddrObj, ['address2', 'detailAddress']) : null)
      ?? (addressInfo ? readText(addressInfo, ['detailAddress']) : null)
      ?? readText(raw, ['address2', 'detailAddress', '상세주소'])
      ?? undefined,
  })

  const marketplaceStatus = readText(raw, [
    'marketplaceStatus',
    'marketplace_status',
    'orderProductStatus',
    'orderStatus',
    'cancelStatus',
    'status',
    'base_status',
    '주문상태',
  ])
  const rawCollectionStatus = readText(raw, [
    'marketplaceCollectionStatus',
    'marketplace_collection_status',
  ])
  const detectedCancelClass =
    classifyCancelOrHoldStatus(marketplaceStatus)
    ?? classifyCancelOrHoldStatus(rawCollectionStatus)
  const cancelSignal: 'cancelled' | 'cancel_requested' | null =
    detectedCancelClass === 'cancelled'
      ? 'cancelled'
      : detectedCancelClass === 'cancel_requested' || detectedCancelClass === 'hold'
        ? 'cancel_requested'
        : null
  const cancelReason = cancelSignal
    ? readText(raw, [
        'cancelReason',
        'cancel_reason',
        'reason',
        'detailReason',
        'reasonDetail',
        'holdReason',
        '취소사유',
        '사유',
      ])
    : null

  const hasUnmaskedRecipientUpdate = Boolean(
    isUsableUnmaskedText(explicitRecipientName)
    || isUsableUnmaskedText(explicitBuyerName)
    || isUsableUnmaskedText(recipientPhonePair.phone1)
    || isUsableUnmaskedText(recipientPhonePair.phone2)
    || isUsableUnmaskedText(shippingAddress.zipCode)
    || isUsableUnmaskedText(shippingAddress.address1)
    || isUsableUnmaskedText(shippingAddress.address2),
  )
  const allowExistingOnlyPartialUpdate = hasUnmaskedRecipientUpdate || cancelSignal !== null

  let missingForInsert: { reasonCode: string; message: string } | undefined
  if (!orderedAt) {
    if (!allowExistingOnlyPartialUpdate) {
      return {
        ok: false,
        error: {
          index: entry.index,
          entityType: 'order',
          marketplaceId,
          externalId: marketplaceOrderId,
          marketplaceOrderId,
          reasonCode: 'MISSING_ORDERED_AT',
          message: '유효한 주문일시(orderedAt)가 필요합니다.',
        },
      }
    }
    missingForInsert = {
      reasonCode: 'MISSING_ORDERED_AT',
      message: '유효한 주문일시(orderedAt)가 필요합니다.',
    }
  } else if (itemExtraction.error || itemExtraction.items.length === 0) {
    if (!allowExistingOnlyPartialUpdate) {
      return {
        ok: false,
        error: {
          index: entry.index,
          entityType: 'order',
          marketplaceId,
          externalId: marketplaceOrderId,
          marketplaceOrderId,
          reasonCode: 'INVALID_ORDER_ITEMS',
          message: itemExtraction.error ?? '주문 상품(items)이 필요합니다.',
        },
      }
    }
    missingForInsert = {
      reasonCode: 'INVALID_ORDER_ITEMS',
      message: itemExtraction.error ?? '주문 상품(items)이 필요합니다.',
    }
  }

  const buyerName = explicitBuyerName ?? explicitRecipientName ?? ''
  if (!buyerName && !missingForInsert) {
    if (!allowExistingOnlyPartialUpdate) {
      return {
        ok: false,
        error: {
          index: entry.index,
          entityType: 'order',
          marketplaceId,
          externalId: marketplaceOrderId,
          marketplaceOrderId,
          reasonCode: 'MISSING_BUYER_NAME',
          message: '주문자명(buyerName)이 필요합니다.',
        },
      }
    }
    missingForInsert = {
      reasonCode: 'MISSING_BUYER_NAME',
      message: '주문자명(buyerName)이 필요합니다.',
    }
  }

  const recipientName = explicitRecipientName ?? buyerName

  const itemsTotal = itemExtraction.items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0)
  const totalAmount =
    readNumber(raw, ['totalAmount', 'totalPrice', 'exact_amount', 'amt', 'total_amount', '결제금액'])
    ?? itemsTotal

  const shippingFee = readNumber(raw, ['shippingFee', 'shipping_fee', 'deliveryFee', 'amtDeli', 'delivery_amount', '배송비'])
  const deliveryMessage = readText(raw, [
    'deliveryMessage',
    'delivery_message',
    'shippingNote',
    'receiveReq',
    'delivery_memo',
    'memo',
    '배송메세지',
  ])
  const marketplaceCollectionStatus =
    rawCollectionStatus
    ?? (cancelSignal ? 'cancelled' : normalizeOrderStatusString(marketplaceStatus).collectionStatus)

  const storeAlias = readText(raw, ['storeAlias', 'store', 'storeName', 'channel', '계정'])
  const connectionId = readId(raw, ['connectionId'])

  const rawSource = isRecord(raw.rawData) ? raw.rawData : raw

  return {
    ok: true,
    value: {
      kind: 'order',
      indices: [entry.index],
      marketplaceId,
      marketplaceOrderId,
      connectionId,
      storeAlias,
      orderedAt,
      buyerName,
      hasExplicitBuyerName: Boolean(explicitBuyerName),
      buyerPhone: buyerPhonePair.phone1,
      buyerPhone2: buyerPhonePair.phone2,
      recipientName,
      hasExplicitRecipientName: Boolean(explicitRecipientName),
      recipientPhone: recipientPhonePair.phone1,
      recipientPhone2: recipientPhonePair.phone2,
      shippingAddress,
      totalAmount: Math.max(0, totalAmount),
      shippingFee: shippingFee != null && shippingFee >= 0 ? shippingFee : null,
      shippingType: readText(raw, ['shippingType', 'shipping_type', 'deliveryType', 'deliMethodName']),
      deliveryMessage,
      marketplaceStatus,
      marketplaceCollectionStatus,
      cancelSignal,
      cancelReason,
      items: itemExtraction.items,
      rawData: {
        ...rawSource,
        source: 'bot-ingest',
        botIngestProtected: true,
        ...(botId ? { botId } : {}),
        ...(storeAlias ? { storeAlias } : {}),
        ingestedAt: new Date().toISOString(),
      },
      ...(missingForInsert ? { missingForInsert } : {}),
    },
  }
}

function normalizeSingleClaim(
  entry: RawIngestEntry,
  marketplaceId: string,
  botId: string | null,
): { ok: true; value: NormalizedBotClaim } | { ok: false; error: NormalizationErrorEntry } {
  const raw = entry.raw
  const cancelInfo = isRecord(raw.cancelInfo) ? raw.cancelInfo : null
  const refundInfo = isRecord(raw.refundInfo) ? raw.refundInfo : null
  const orderObj = isRecord(raw.order) ? raw.order : null
  const productObj = isRecord(raw.product) ? raw.product : null
  const itemInfo = isRecord(raw.itemInfo) ? raw.itemInfo : null

  const marketplaceOrderId =
    readId(raw, [
      'marketplaceOrderId',
      'marketplace_order_id',
      'orderNumber',
      'order_number',
      'orderId',
      'order_id',
      'orderNo',
      'ordercode',
      'order_sno',
      'orderIdx',
      'orderCode',
      'no',
      '_id',
      '주문번호',
    ])
    ?? (orderObj ? readId(orderObj, ['id']) : null)

  const rawTypeHint =
    readText(raw, ['claimType', 'claim_type', 'type', 'cancel_type', 'return_type', '클레임유형'])
    ?? (cancelInfo ? 'cancel' : refundInfo ? 'return' : null)
    ?? readText(raw, ['base_status', 'claimStatus', 'cancelStatus', 'changeStatus', 'status', '_queryStateLabel', '클레임상태'])

  const claimType = normalizeClaimType(rawTypeHint)
  if (!claimType) {
    return {
      ok: false,
      error: {
        index: entry.index,
        entityType: 'claim',
        marketplaceId,
        externalId: null,
        marketplaceOrderId,
        reasonCode: 'INVALID_CLAIM_TYPE',
        message: '클레임 유형(claimType: cancel | return | exchange)을 확인할 수 없습니다.',
      },
    }
  }

  const rawStatusText = readText(raw, [
    'claimStatus',
    'claim_status',
    'cancelStatus',
    'changeStatus',
    'base_status',
    'status',
    '_queryStateLabel',
    '클레임상태',
    '상태',
  ]) ?? (refundInfo ? readText(refundInfo, ['refundStatus']) : null)

  const exchangeStatusNum = readInt(raw, ['exchange_status'])
  const claimStatus =
    normalizeClaimStatus(rawStatusText, claimType)
    ?? (exchangeStatusNum != null ? normalizeAblyExchangeStatus(exchangeStatusNum) : null)

  if (!claimStatus) {
    return {
      ok: false,
      error: {
        index: entry.index,
        entityType: 'claim',
        marketplaceId,
        externalId: null,
        marketplaceOrderId,
        reasonCode: 'INVALID_CLAIM_STATUS',
        message: '클레임 상태(claimStatus: requested | processing | completed | rejected | withdrawn)를 확인할 수 없습니다.',
      },
    }
  }

  const requestedAt =
    parseTimestampFromKeys(raw, [
      'requestedAt',
      'requested_at',
      'requestedDt',
      'regDate',
      'dateApply',
      'cancel_received_at',
      'canceledAt',
      'dateDeny',
      'orderedAt',
      'order_date',
      'dateOrder',
      'createdAt',
      'created_at',
      '접수일시',
    ])
    ?? (cancelInfo ? parseTimestampFromKeys(cancelInfo, ['cancelRequestedAt', 'canceledAt']) : null)
    ?? (refundInfo ? parseTimestampFromKeys(refundInfo, ['refundRequestedAt']) : null)

  if (!requestedAt) {
    return {
      ok: false,
      error: {
        index: entry.index,
        entityType: 'claim',
        marketplaceId,
        externalId: null,
        marketplaceOrderId,
        reasonCode: 'MISSING_REQUESTED_AT',
        message: '유효한 클레임 접수일시(requestedAt)가 필요합니다.',
      },
    }
  }

  const marketplaceClaimId = deriveClaimId(marketplaceId, claimType, raw, marketplaceOrderId, requestedAt)
  if (!marketplaceClaimId) {
    return {
      ok: false,
      error: {
        index: entry.index,
        entityType: 'claim',
        marketplaceId,
        externalId: null,
        marketplaceOrderId,
        reasonCode: 'MISSING_CLAIM_ID',
        message: '클레임 원본 ID(claimId / marketplaceClaimId)가 필요합니다.',
      },
    }
  }

  const reasonParts = [
    readText(raw, ['reason', 'reasonLabel', 'cancelReason', 'refundReason', 'originalText', '클레임사유', '사유']),
    readText(raw, ['detailReason', 'reasonDetail', 'user_comment', 'buyMemo', 'note']),
    cancelInfo ? readText(cancelInfo, ['cancelReason', 'cancelDetailedReason']) : null,
    refundInfo ? readText(refundInfo, ['refundReason', 'refundDetailedReason']) : null,
  ].filter((part): part is string => Boolean(part))
  const reason = Array.from(new Set(reasonParts)).join(' - ') || null

  const rawProcessingMemo = readText(raw, [
    'processingMemo',
    'processing_memo',
    'adminMemo',
    'admin_memo',
    'memo',
    '처리메모',
    '관리자메모',
  ])
  const processingMemo = rawProcessingMemo ? rawProcessingMemo.slice(0, MAX_CLAIM_MEMO_LENGTH) : null

  const rawReturnObj = isRecord(raw.rawReturn) ? raw.rawReturn : null
  const imageFieldSources: unknown[] = []
  for (const key of ['images', 'imageUrls', 'image_urls', 'attachments', 'photoUrls', 'photos']) {
    if (Object.prototype.hasOwnProperty.call(raw, key) && raw[key] !== undefined && raw[key] !== null) {
      imageFieldSources.push(raw[key])
    }
  }
  if (rawReturnObj && rawReturnObj.images !== undefined && rawReturnObj.images !== null) {
    imageFieldSources.push(rawReturnObj.images)
  }

  const validatedImagesSet = new Set<string>()
  const images: string[] = []
  for (const source of imageFieldSources) {
    const validated = validateAndNormalizeClaimImages(source)
    if (!validated.ok) {
      return {
        ok: false,
        error: {
          index: entry.index,
          entityType: 'claim',
          marketplaceId,
          externalId: marketplaceClaimId,
          marketplaceOrderId,
          reasonCode: 'INVALID_IMAGE_URL',
          message: validated.error,
        },
      }
    }
    for (const url of validated.urls) {
      if (!validatedImagesSet.has(url)) {
        validatedImagesSet.add(url)
        images.push(url)
      }
    }
  }
  const mergedImageCheck = validateAndNormalizeClaimImages(images)
  if (!mergedImageCheck.ok) {
    return {
      ok: false,
      error: {
        index: entry.index,
        entityType: 'claim',
        marketplaceId,
        externalId: marketplaceClaimId,
        marketplaceOrderId,
        reasonCode: 'INVALID_IMAGE_URL',
        message: mergedImageCheck.error,
      },
    }
  }

  const productName =
    readText(raw, ['productName', 'product_name', 'productTitle', 'itemTitle', 'goods_name', 'title', 'productInfo', '상품명'])
    ?? (productObj ? readText(productObj, ['name']) : null)
    ?? (itemInfo ? readText(itemInfo, ['itemTitle']) : null)

  const optionName = readText(raw, ['optionName', 'option_name', 'optionText', 'option_text', '옵션', '옵션명'])
  const buyerName = readText(raw, ['buyerName', 'buyer_name', 'ordererCompanyName', 'ordererName', '구매자명', '주문자명', '업체명'])
  const quantity = readInt(raw, ['quantity', 'qty', '수량'])
  const productOrderId = readId(raw, ['productOrderId', 'product_order_id', 'orderProductId', 'marketplaceItemId', '상품주문번호'])

  const rawSource = isRecord(raw.rawData) ? raw.rawData : raw
  const scrubbedRaw = scrubDisallowedUrisFromRawData(rawSource)
  const sanitizedRawSource = isRecord(scrubbedRaw) ? scrubbedRaw : {}
  delete sanitizedRawSource.imageUrls
  delete sanitizedRawSource.image_urls
  delete sanitizedRawSource.attachments
  delete sanitizedRawSource.photoUrls
  delete sanitizedRawSource.photos
  delete sanitizedRawSource._inspection
  delete sanitizedRawSource._csWorkflow

  return {
    ok: true,
    value: {
      kind: 'claim',
      index: entry.index,
      marketplaceId,
      marketplaceClaimId,
      marketplaceOrderId,
      claimType,
      claimStatus,
      reason,
      processingMemo,
      images: mergedImageCheck.urls,
      productName,
      optionName,
      buyerName,
      quantity: quantity != null && quantity > 0 ? quantity : null,
      requestedAt,
      rawData: {
        ...sanitizedRawSource,
        source: 'bot-ingest',
        botIngestProtected: true,
        ...(botId ? { botId } : {}),
        marketplaceOrderId,
        ...(productOrderId ? { productOrderId } : {}),
        originalStatus: rawStatusText ?? claimStatus,
        ...(reason ? { originalText: reason } : {}),
        ...(processingMemo ? { processingMemo } : {}),
        ...(mergedImageCheck.urls.length > 0 ? { images: mergedImageCheck.urls } : { images: [] }),
        ...(productName ? { productName } : {}),
        ...(optionName ? { optionName } : {}),
        ...(buyerName ? { buyerName } : {}),
        ...(quantity != null && quantity > 0 ? { quantity } : {}),
        ingestedAt: new Date().toISOString(),
      },
    },
  }
}

const INQUIRY_STATUS_KEYS = [
  'status',
  'inquiryStatus',
  'inquiry_status',
  'replyStatus',
  'reply_status',
  'state',
  'answerStatus',
  'answer_status',
  'statusName',
  'status_name',
  'get_status_display',
  '상태',
  '처리상태',
  '답변상태',
] as const

const INQUIRY_WAITING_STATUSES = new Set([
  'requested',
  'unanswered',
  'pending',
  'waiting',
  'open',
  'unreplied',
  'not_answered',
  'not answered',
  '대기',
  '답변대기',
  '답변 대기',
  '미답변',
  '접수',
  '미처리',
])

const INQUIRY_COMPLETED_STATUSES = new Set([
  'answered',
  'closed',
  'completed',
  'complete',
  'done',
  'resolved',
  'finished',
  'replied',
  '답변완료',
  '답변 완료',
  '처리완료',
  '처리 완료',
  '종결',
  '종료',
  '완료',
  '상담종료',
  '상담완료',
  '문의종료',
  '문의완료',
])

function readInquiryStatusSignals(raw: Record<string, unknown>): {
  rawStatus: string | null
  isWaiting: boolean
  hasCompletedStatus: boolean
  isCompletedBool: boolean
} {
  let rawStatus: string | null = null
  let hasWaitingStatus = false
  let hasCompletedStatus = false

  for (const key of INQUIRY_STATUS_KEYS) {
    const val = cleanText(raw[key])
    if (!val) continue
    const lower = val.toLowerCase()
    const isNumericOnly = /^\d+$/.test(lower)
    if (!rawStatus || (/^\d+$/.test(rawStatus) && !isNumericOnly)) {
      rawStatus = val
    }
    if (INQUIRY_WAITING_STATUSES.has(lower)) {
      hasWaitingStatus = true
    } else if (INQUIRY_COMPLETED_STATUSES.has(lower)) {
      hasCompletedStatus = true
    }
  }

  const isWaitingBool =
    raw.is_waiting === true
    || raw.isWaiting === true
    || raw.answered === false
    || raw.isAnswered === false
    || raw.is_answered === false

  const isCompletedBool =
    raw.answered === true
    || raw.isAnswered === true
    || raw.is_answered === true
    || raw.is_waiting === false
    || raw.isWaiting === false
    || raw.isClosed === true
    || raw.is_closed === true
    || raw.closed === true
    || raw.completed === true

  return {
    rawStatus,
    isWaiting: (hasWaitingStatus || isWaitingBool) && !hasCompletedStatus,
    hasCompletedStatus,
    isCompletedBool,
  }
}

function normalizeSingleInquiry(
  entry: RawIngestEntry,
  marketplaceId: string,
  botId: string | null,
): { ok: true; value: NormalizedBotInquiry } | { ok: false; error: NormalizationErrorEntry } {
  const raw = entry.raw
  const questionInfo = isRecord(raw.questionInfo) ? raw.questionInfo : null
  const answerInfo = isRecord(raw.answerInfo) ? raw.answerInfo : null
  const questionObj = isRecord(raw.question) ? raw.question : null
  const productObj = isRecord(raw.product) ? raw.product : null
  const orderItemObj = isRecord(raw.order_item) ? raw.order_item : null
  const fieldsObj = isRecord(raw.fields) ? raw.fields : null
  const latestMsgObj = isRecord(raw.latest_message) ? raw.latest_message : null

  const marketplaceInquiryId = deriveInquiryId(marketplaceId, raw)
  if (!marketplaceInquiryId) {
    return {
      ok: false,
      error: {
        index: entry.index,
        entityType: 'inquiry',
        marketplaceId,
        externalId: null,
        marketplaceOrderId: null,
        reasonCode: 'MISSING_INQUIRY_ID',
        message: '문의 원본 ID(inquiryId / marketplaceInquiryId)가 필요합니다.',
      },
    }
  }

  let marketplaceOrderId =
    readId(raw, [
      'marketplaceOrderId',
      'marketplace_order_id',
      'orderNumber',
      'order_number',
      'orderId',
      'order_id',
      'orderNo',
      'ordercode',
      'orderIdx',
      'orderCode',
      '주문번호',
    ])
    ?? (orderItemObj ? readId(orderItemObj, ['order_sno']) : null)
    ?? (fieldsObj ? readId(fieldsObj, ['주문 코드', '주문번호']) : null)

  // Domesin talk has orderInfo text (e.g. order code / summary) when orderIdx is null
  if (!marketplaceOrderId && marketplaceId === 'domesin') {
    const orderInfo = readText(raw, ['orderInfo'])
    const codeMatch = orderInfo?.match(/\b([A-Z0-9_-]{6,40})\b/)
    if (codeMatch?.[1]) marketplaceOrderId = codeMatch[1]
  }

  const questionTitle = readText(raw, ['title', 'qnaTitle', 'subject', '문의제목'])
  const questionBody =
    readText(raw, ['question', 'originalText', 'content', 'questionText', 'memo', 'thread_content', 'detailText', 'contentPreview', 'lastMessage', '문의내용'])
    ?? (questionInfo ? readText(questionInfo, ['text', 'detailReason']) : null)
    ?? (questionObj ? readText(questionObj, ['content']) : null)
    ?? (fieldsObj ? readText(fieldsObj, ['내용']) : null)
    ?? (latestMsgObj ? readText(latestMsgObj, ['content']) : null)

  const question =
    questionBody && questionTitle && !questionBody.includes(questionTitle)
      ? `[${questionTitle}] ${questionBody}`
      : (questionBody ?? questionTitle)

  const requestedAt =
    parseTimestampFromKeys(raw, [
      'requestedAt',
      'requested_at',
      'createdAt',
      'created_at',
      'regDt',
      'date',
      'dateReg',
      'recentMessageTime',
      'updated_latest_message_at',
      '접수일시',
    ])
    ?? (questionInfo ? parseTimestampFromKeys(questionInfo, ['createdAt']) : null)
    ?? (questionObj ? parseTimestampFromKeys(questionObj, ['regDt']) : null)

  const firstAnswerObj = Array.isArray(raw.answers) && isRecord(raw.answers[0]) ? raw.answers[0] : null
  const answerObj = isRecord(raw.answer) ? raw.answer : null
  const answer =
    readText(raw, ['answerText', 'answer', 'comMemo', '답변내용', '답변'])
    ?? (answerObj ? readText(answerObj, ['content', 'text', 'memo']) : null)
    ?? (firstAnswerObj ? readText(firstAnswerObj, ['content', 'text']) : null)
    ?? (answerInfo ? readText(answerInfo, ['text']) : null)
    ?? (fieldsObj ? readText(fieldsObj, ['답변']) : null)

  let answeredAt =
    parseTimestampFromKeys(raw, [
      'answeredAt',
      'answered_at',
      'externalAnsweredAt',
      'external_answered_at',
      'dateReply',
      'repliedAt',
      'replied_at',
      'closedAt',
      'closed_at',
      'completedAt',
      'completed_at',
      'resolvedAt',
      'resolved_at',
      '답변일시',
      '완료일시',
      '종결일시',
    ])
    ?? (answerObj ? parseTimestampFromKeys(answerObj, ['date', 'createdAt', 'regDt']) : null)
    ?? (firstAnswerObj ? parseTimestampFromKeys(firstAnswerObj, ['regDt', 'createdAt']) : null)
    ?? (answerInfo ? parseTimestampFromKeys(answerInfo, ['createdAt']) : null)

  const { rawStatus, isWaiting, hasCompletedStatus, isCompletedBool } = readInquiryStatusSignals(raw)
  let externalCompleted = false

  if (isWaiting) {
    answeredAt = null
    externalCompleted = false
  } else if (
    answeredAt !== null
    || hasCompletedStatus
    || isCompletedBool
    || Boolean(answer && answer.trim().length > 0)
  ) {
    externalCompleted = true
    if (!answeredAt) {
      answeredAt =
        parseTimestampFromKeys(raw, ['updatedAt', 'updated_at', 'updated_latest_message_at'])
        ?? new Date()
    }
  }

  // Validate optional attachment media URLs (images, videos, files; http/https only, max 15, block data:/javascript:)
  const videoKeySet = new Set<string>(INQUIRY_VIDEO_RAW_KEYS)
  const mediaFieldSources: Array<{ source: unknown; defaultType: 'image' | 'video' }> = []
  const nestedRawDataObj = isRecord(raw.rawData) ? raw.rawData : null
  for (const container of [raw, nestedRawDataObj, questionInfo]) {
    if (!container) continue
    for (const key of INQUIRY_MEDIA_RAW_KEYS) {
      if (
        Object.prototype.hasOwnProperty.call(container, key)
        && container[key] !== undefined
        && container[key] !== null
      ) {
        mediaFieldSources.push({
          source: container[key],
          defaultType: videoKeySet.has(key) ? 'video' : 'image',
        })
      }
    }
  }

  const collectedAttachmentsByUrl = new Map<string, InquiryMediaAttachment>()
  const collectedAttachments: InquiryMediaAttachment[] = []
  for (const { source, defaultType } of mediaFieldSources) {
    const validated = validateAndNormalizeInquiryAttachments(source, defaultType)
    if (!validated.ok) {
      return {
        ok: false,
        error: {
          index: entry.index,
          entityType: 'inquiry',
          marketplaceId,
          externalId: marketplaceInquiryId,
          marketplaceOrderId,
          reasonCode: 'INVALID_IMAGE_URL',
          message: validated.error,
        },
      }
    }
    for (const att of validated.attachments) {
      const existingAtt = collectedAttachmentsByUrl.get(att.url)
      if (!existingAtt) {
        collectedAttachmentsByUrl.set(att.url, { ...att })
        collectedAttachments.push(collectedAttachmentsByUrl.get(att.url)!)
      } else {
        if (existingAtt.type === 'image' && att.type === 'video') existingAtt.type = 'video'
        if (!existingAtt.mimeType && att.mimeType) existingAtt.mimeType = att.mimeType
        if (!existingAtt.fileName && att.fileName) existingAtt.fileName = att.fileName
        if (!existingAtt.caption && att.caption) existingAtt.caption = att.caption
        if (!existingAtt.receivedAt && att.receivedAt) existingAtt.receivedAt = att.receivedAt
      }
    }
  }
  const mergedAttachmentCheck = validateAndNormalizeInquiryAttachments(collectedAttachments)
  if (!mergedAttachmentCheck.ok) {
    return {
      ok: false,
      error: {
        index: entry.index,
        entityType: 'inquiry',
        marketplaceId,
        externalId: marketplaceInquiryId,
        marketplaceOrderId,
        reasonCode: 'INVALID_IMAGE_URL',
        message: mergedAttachmentCheck.error,
      },
    }
  }
  const mergedImageCheck = mergedAttachmentCheck

  const followUpMessage = readText(raw, [
    'followUpMessage',
    'follow_up_message',
    'newMessage',
    'new_message',
    'latestMessageText',
  ])

  const rawSourceUrlCandidate =
    readRaw(raw, INQUIRY_SOURCE_URL_KEYS)
    ?? (isRecord(raw.rawData) ? readRaw(raw.rawData, INQUIRY_SOURCE_URL_KEYS) : undefined)
  const validatedSourceUrl = validateAndNormalizeInquirySourceUrl(rawSourceUrlCandidate)
  if (!validatedSourceUrl.ok) {
    return {
      ok: false,
      error: {
        index: entry.index,
        entityType: 'inquiry',
        marketplaceId,
        externalId: marketplaceInquiryId,
        marketplaceOrderId,
        reasonCode: 'INVALID_SOURCE_URL',
        message: validatedSourceUrl.error,
      },
    }
  }

  let missingForInsert: { reasonCode: string; message: string } | undefined
  if (!question) {
    if (!externalCompleted && mergedImageCheck.urls.length === 0 && !validatedSourceUrl.url) {
      return {
        ok: false,
        error: {
          index: entry.index,
          entityType: 'inquiry',
          marketplaceId,
          externalId: marketplaceInquiryId,
          marketplaceOrderId,
          reasonCode: 'MISSING_QUESTION',
          message: '문의 원문(question / originalText / content)이 필요합니다.',
        },
      }
    }
    missingForInsert = {
      reasonCode: 'MISSING_QUESTION',
      message: '문의 원문(question / originalText / content)이 필요합니다.',
    }
  } else if (!requestedAt) {
    // Allow lightweight detail-enrichment / completion updates against existing inquiries
    // while still rejecting non-existent inserts with MISSING_REQUESTED_AT.
    missingForInsert = {
      reasonCode: 'MISSING_REQUESTED_AT',
      message: '유효한 문의 접수일시(requestedAt)가 필요합니다.',
    }
  }

  const inquiryType = normalizeInquiryType(
    readText(raw, ['inquiryType', 'inquiry_type', 'type', 'category', 'parent_category_display', '문의유형']),
    raw,
  )

  const productName =
    readText(raw, ['productName', 'product_name', 'itemTitle', 'productTitle', 'productItemName', '상품명'])
    ?? (productObj ? readText(productObj, ['productName', 'title', 'name']) : null)
    ?? (orderItemObj && isRecord(orderItemObj.goods) ? readText(orderItemObj.goods, ['name']) : null)

  const rawSource = isRecord(raw.rawData) ? raw.rawData : raw

  const resolvedChannelName = extractInquiryChannelName({
    marketplaceId,
    rawData: raw,
    question: question ?? '',
    marketplaceInquiryId,
  })
  const explicitSubChannel =
    readText(raw, ['subChannel', 'sub_channel', 'kakaoChannel', 'kakao_channel'])
    ?? (isRecord(raw.rawData)
      ? readText(raw.rawData, ['subChannel', 'sub_channel', 'kakaoChannel', 'kakao_channel'])
      : null)

  const scrubbedRawSource = scrubDisallowedUrisFromRawData(rawSource)
  const sanitizedRawSource = isRecord(scrubbedRawSource) ? scrubbedRawSource : {}
  delete sanitizedRawSource.imageUrls
  delete sanitizedRawSource.image_urls
  delete sanitizedRawSource.attachments
  delete sanitizedRawSource.mediaUrls
  delete sanitizedRawSource.media_urls
  delete sanitizedRawSource.videoUrls
  delete sanitizedRawSource.video_urls
  delete sanitizedRawSource.videos
  delete sanitizedRawSource.photoUrls
  delete sanitizedRawSource.photos

  const nowIso = new Date().toISOString()

  return {
    ok: true,
    value: {
      kind: 'inquiry',
      index: entry.index,
      marketplaceId,
      marketplaceInquiryId,
      marketplaceOrderId,
      inquiryType,
      question: question ?? '',
      answer,
      requestedAt,
      answeredAt,
      externalCompleted,
      productName,
      sourceUrl: validatedSourceUrl.url,
      images: mergedAttachmentCheck.urls,
      attachments: mergedAttachmentCheck.attachments,
      ...(followUpMessage ? { followUpMessage } : {}),
      rawData: {
        ...sanitizedRawSource,
        source: 'bot-ingest',
        botIngestProtected: true,
        ...(botId ? { botId } : {}),
        marketplaceOrderId,
        ...(question ? { originalText: question } : {}),
        ...(mergedAttachmentCheck.urls.length > 0
          ? {
              images: mergedAttachmentCheck.urls,
              attachments: mergedAttachmentCheck.attachments,
              mediaEvidenceReceived: true,
              lastMediaReceivedAt: nowIso,
            }
          : {}),
        answer,
        answeredAt: answeredAt ? answeredAt.toISOString() : null,
        originalStatus: rawStatus ?? (answeredAt ? 'completed' : 'requested'),
        ...(productName ? { productName } : {}),
        ...(resolvedChannelName ? { channelName: resolvedChannelName } : {}),
        ...(explicitSubChannel ? { subChannel: resolvedChannelName ?? explicitSubChannel.slice(0, 80) } : {}),
        ...(validatedSourceUrl.url ? { sourceUrl: validatedSourceUrl.url } : {}),
        ingestedAt: nowIso,
      },
      ...(missingForInsert ? { missingForInsert } : {}),
    },
  }
}

export function normalizeBotIngestEntries(params: {
  entries: RawIngestEntry[]
  botId: string | null
  extraAllowedMarketplaces?: ReadonlySet<string>
}): {
  orders: NormalizedBotOrder[]
  claims: NormalizedBotClaim[]
  inquiries: NormalizedBotInquiry[]
  errors: NormalizationErrorEntry[]
  inBatchDuplicateSkips: Array<{
    index: number
    entityType: BotEntityType
    marketplaceId: string
    externalId: string
    marketplaceOrderId: string | null
    message: string
  }>
  inBatchConflicts: Array<{
    index: number
    entityType: BotEntityType
    marketplaceId: string
    externalId: string
    marketplaceOrderId: string | null
    reasonCode: string
    message: string
  }>
} {
  const { entries, botId, extraAllowedMarketplaces } = params
  const errors: NormalizationErrorEntry[] = []
  const inBatchDuplicateSkips: Array<{
    index: number
    entityType: BotEntityType
    marketplaceId: string
    externalId: string
    marketplaceOrderId: string | null
    message: string
  }> = []
  const inBatchConflicts: Array<{
    index: number
    entityType: BotEntityType
    marketplaceId: string
    externalId: string
    marketplaceOrderId: string | null
    reasonCode: string
    message: string
  }> = []

  const ordersByKey = new Map<string, NormalizedBotOrder>()
  const claimsByKey = new Map<string, NormalizedBotClaim>()
  const inquiriesByKey = new Map<string, NormalizedBotInquiry>()

  for (const entry of entries) {
    const rawMarketplace =
      readText(entry.raw, ['marketplaceId', 'marketplace_id', 'marketplace', 'mall', '판매처'])
      ?? entry.hintedMarketplaceId

    if (!rawMarketplace) {
      errors.push({
        index: entry.index,
        entityType: entry.hintedEntityType ?? 'unknown',
        marketplaceId: null,
        externalId: null,
        marketplaceOrderId: null,
        reasonCode: 'MISSING_MARKETPLACE_ID',
        message: 'marketplaceId가 필요합니다.',
      })
      continue
    }

    const marketplaceId = normalizeBotMarketplaceId(rawMarketplace, extraAllowedMarketplaces)
    if (!marketplaceId) {
      errors.push({
        index: entry.index,
        entityType: entry.hintedEntityType ?? 'unknown',
        marketplaceId: rawMarketplace,
        externalId: null,
        marketplaceOrderId: null,
        reasonCode: 'INVALID_MARKETPLACE_ID',
        message: `지원하지 않는 marketplaceId입니다: ${rawMarketplace}`,
      })
      continue
    }

    const entityType = detectEntityTypeFromRaw(entry.raw, entry.hintedEntityType)
    if (!entityType) {
      errors.push({
        index: entry.index,
        entityType: 'unknown',
        marketplaceId,
        externalId: null,
        marketplaceOrderId: null,
        reasonCode: 'UNKNOWN_ENTITY_TYPE',
        message: 'entityType(order | claim | inquiry)을 지정하거나 판별할 수 있는 필드가 필요합니다.',
      })
      continue
    }

    const expanded = expandRawEntry(entry, entityType, marketplaceId)
    for (const subEntry of expanded) {
      if (entityType === 'order') {
        const result = normalizeSingleOrder(subEntry, marketplaceId, botId)
        if (!result.ok) {
          errors.push(result.error)
          continue
        }
        const key = `${result.value.marketplaceId}\0${result.value.marketplaceOrderId}`
        const existing = ordersByKey.get(key)
        if (!existing) {
          ordersByKey.set(key, result.value)
        } else {
          // Prefer non-masked recipient/shipping values when combining rows of the same order in a batch.
          const isUnmasked = (v: string | null | undefined) =>
            typeof v === 'string' && v.trim().length > 0 && v.trim() !== '-' && !v.includes('*')
          if (
            result.value.hasExplicitRecipientName
            && isUnmasked(result.value.recipientName)
            && (!existing.hasExplicitRecipientName || !isUnmasked(existing.recipientName))
          ) {
            existing.recipientName = result.value.recipientName
            existing.hasExplicitRecipientName = true
          }
          if (
            result.value.hasExplicitBuyerName
            && isUnmasked(result.value.buyerName)
            && (!existing.hasExplicitBuyerName || !isUnmasked(existing.buyerName))
          ) {
            existing.buyerName = result.value.buyerName
            existing.hasExplicitBuyerName = true
          }
          if (isUnmasked(result.value.recipientPhone) && !isUnmasked(existing.recipientPhone)) {
            existing.recipientPhone = result.value.recipientPhone
          }
          if (isUnmasked(result.value.recipientPhone2) && !isUnmasked(existing.recipientPhone2)) {
            existing.recipientPhone2 = result.value.recipientPhone2
          }
          if (isUnmasked(result.value.shippingAddress.zipCode) && !isUnmasked(existing.shippingAddress.zipCode)) {
            existing.shippingAddress.zipCode = result.value.shippingAddress.zipCode
          }
          if (isUnmasked(result.value.shippingAddress.address1) && !isUnmasked(existing.shippingAddress.address1)) {
            existing.shippingAddress.address1 = result.value.shippingAddress.address1
          }
          if (isUnmasked(result.value.shippingAddress.address2) && !isUnmasked(existing.shippingAddress.address2)) {
            existing.shippingAddress.address2 = result.value.shippingAddress.address2
          }
          if (existing.missingForInsert && !result.value.missingForInsert && result.value.orderedAt) {
            existing.orderedAt = result.value.orderedAt
            existing.missingForInsert = undefined
          }
          if (result.value.cancelSignal) {
            if (existing.cancelSignal !== 'cancelled' || result.value.cancelSignal === 'cancelled') {
              existing.cancelSignal = result.value.cancelSignal
              existing.marketplaceStatus = result.value.marketplaceStatus ?? existing.marketplaceStatus
              existing.marketplaceCollectionStatus = 'cancelled'
              existing.cancelReason = result.value.cancelReason ?? existing.cancelReason
            }
          }

          if (result.value.items.length === 0) {
            inBatchDuplicateSkips.push({
              index: subEntry.index,
              entityType: 'order',
              marketplaceId,
              externalId: result.value.marketplaceOrderId,
              marketplaceOrderId: result.value.marketplaceOrderId,
              message: '동일 배치 내 중복 주문 라인을 건너뛰었습니다.',
            })
            continue
          }

          // Merge distinct order lines within the same batch; skip exact line duplicates.
          for (const item of result.value.items) {
            const dupItem = existing.items.some((prev) =>
              item.marketplaceItemId && prev.marketplaceItemId
                ? prev.marketplaceItemId === item.marketplaceItemId
                : prev.productName === item.productName && (prev.optionText ?? '') === (item.optionText ?? ''),
            )
            if (dupItem) {
              inBatchDuplicateSkips.push({
                index: subEntry.index,
                entityType: 'order',
                marketplaceId,
                externalId: result.value.marketplaceOrderId,
                marketplaceOrderId: result.value.marketplaceOrderId,
                message: '동일 배치 내 중복 주문 라인을 건너뛰었습니다.',
              })
            } else {
              existing.items.push(item)
              existing.indices.push(subEntry.index)
              existing.totalAmount += item.unitPrice * item.quantity
            }
          }
        }
        continue
      }

      if (entityType === 'claim') {
        const result = normalizeSingleClaim(subEntry, marketplaceId, botId)
        if (!result.ok) {
          errors.push(result.error)
          continue
        }
        const key = `${result.value.marketplaceId}\0${result.value.marketplaceClaimId}`
        const existing = claimsByKey.get(key)
        if (!existing) {
          claimsByKey.set(key, result.value)
        } else if (
          existing.claimType !== result.value.claimType
          || (existing.marketplaceOrderId && result.value.marketplaceOrderId && existing.marketplaceOrderId !== result.value.marketplaceOrderId)
        ) {
          inBatchConflicts.push({
            index: subEntry.index,
            entityType: 'claim',
            marketplaceId,
            externalId: result.value.marketplaceClaimId,
            marketplaceOrderId: result.value.marketplaceOrderId,
            reasonCode: 'IN_BATCH_CLAIM_ID_COLLISION',
            message: '동일 배치 내 클레임 원본 ID가 다른 유형 또는 주문번호와 충돌합니다.',
          })
        } else {
          inBatchDuplicateSkips.push({
            index: subEntry.index,
            entityType: 'claim',
            marketplaceId,
            externalId: result.value.marketplaceClaimId,
            marketplaceOrderId: result.value.marketplaceOrderId,
            message: '동일 배치 내 중복 클레임 건을 건너뛰었습니다.',
          })
        }
        continue
      }

      const result = normalizeSingleInquiry(subEntry, marketplaceId, botId)
      if (!result.ok) {
        errors.push(result.error)
        continue
      }
      const key = `${result.value.marketplaceId}\0${result.value.marketplaceInquiryId}`
      const existing = inquiriesByKey.get(key)
      if (!existing) {
        inquiriesByKey.set(key, result.value)
      } else if (
        existing.marketplaceOrderId
        && result.value.marketplaceOrderId
        && existing.marketplaceOrderId !== result.value.marketplaceOrderId
      ) {
        inBatchConflicts.push({
          index: subEntry.index,
          entityType: 'inquiry',
          marketplaceId,
          externalId: result.value.marketplaceInquiryId,
          marketplaceOrderId: result.value.marketplaceOrderId,
          reasonCode: 'IN_BATCH_INQUIRY_ID_COLLISION',
          message: '동일 배치 내 문의 원본 ID가 다른 주문번호와 충돌합니다.',
        })
      } else {
        if (shouldUpgradeInquiryQuestion(existing.question, result.value.question)) {
          existing.question = result.value.question
          existing.rawData.originalText = result.value.question
        }
        const mergedInBatchAttachments = mergeInquiryAttachmentsNonDestructively(
          existing.attachments,
          result.value.attachments,
        )
        if (mergedInBatchAttachments) {
          existing.attachments = mergedInBatchAttachments.merged
          existing.images = mergedInBatchAttachments.merged.map((a) => a.url)
          existing.rawData.attachments = mergedInBatchAttachments.merged
          existing.rawData.images = existing.images
          existing.rawData.mediaEvidenceReceived = true
          existing.rawData.lastMediaReceivedAt = new Date().toISOString()
        } else {
          const mergedInBatchImages = mergeInquiryImagesNonDestructively(
            existing.images,
            result.value.images,
          )
          if (mergedInBatchImages) {
            existing.images = mergedInBatchImages
            existing.rawData.images = mergedInBatchImages
          }
        }
        if (result.value.sourceUrl) {
          existing.sourceUrl = result.value.sourceUrl
          existing.rawData.sourceUrl = result.value.sourceUrl
        }
        inBatchDuplicateSkips.push({
          index: subEntry.index,
          entityType: 'inquiry',
          marketplaceId,
          externalId: result.value.marketplaceInquiryId,
          marketplaceOrderId: result.value.marketplaceOrderId,
          message: '동일 배치 내 중복 문의 건을 건너뛰었습니다.',
        })
      }
    }
  }

  return {
    orders: [...ordersByKey.values()],
    claims: [...claimsByKey.values()],
    inquiries: [...inquiriesByKey.values()],
    errors,
    inBatchDuplicateSkips,
    inBatchConflicts,
  }
}

export { shortHash }
