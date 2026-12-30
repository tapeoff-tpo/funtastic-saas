/**
 * Bulk external shipped / cancelled synchronization without any inventory mutation.
 *
 * Designed for Sabangnet (and other external OMS) reconciliation where inventory
 * deduction is handled separately through `출고반영`.
 *
 * SAFETY INVARIANT:
 * This module MUST NEVER import or invoke any inventory deduction/restoration
 * helpers (`deductForOrder`, `restoreForOrder`, `adjustStockInTransaction`, etc.).
 */

import { and, asc, eq, inArray, notInArray, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/lib/db'
import { orders, shipments } from '@/lib/db/schema'
import { getCarrierName } from '@/lib/shipping/carrier-codes'
import { normalizeTrackingNumber } from '@/lib/shipping/tracking-number'
import { isMarketplaceAllowedForBot } from '@/lib/bot-ingest/auth'
import { logOrderChanges, type OrderChangeLogInput } from './change-log'
import {
  getPreMappingSetSplitComponentMeta,
  getPreMappingSetSplitParentMeta,
} from './pre-mapping-set-split-meta'
import type { OrderStatus } from './types'

export const MAX_EXTERNAL_SHIPPED_BATCH_SIZE = 500

const ACTIVE_TRANSITIONABLE_STATUSES = new Set<OrderStatus>([
  'new',
  'confirmed',
  'preparing',
  'ready',
])

const TERMINAL_STATUSES = new Set<OrderStatus>([
  'shipped',
  'delivering',
  'delivered',
  'cancelled',
])

export type ExternalSyncTargetStatus = 'shipped' | 'cancelled'

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

/**
 * Parse external shippedAt values cleanly:
 * - ISO-8601 with timezone (`2026-12-29T15:30:00Z`, `2026-12-29T15:30:00+09:00`)
 * - Date-only (`2026-12-29`) -> KST start of day
 * - Space/T-separated local datetime (`2026-12-29 14:22:00`) -> KST
 */
export function parseExternalShippedAt(value: string | null | undefined): Date | null {
  if (value == null) return null
  const trimmed = value.trim()
  if (!trimmed) return null

  const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (dateOnlyMatch) {
    const [, y, m, d] = dateOnlyMatch
    const parsed = new Date(`${y}-${m}-${d}T00:00:00+09:00`)
    if (Number.isNaN(parsed.getTime())) return null
    // Guard against rollover such as 2026-02-31
    const kstCheck = new Date(parsed.getTime() + 9 * 60 * 60 * 1000)
    if (
      kstCheck.getUTCFullYear() !== Number(y)
      || kstCheck.getUTCMonth() + 1 !== Number(m)
      || kstCheck.getUTCDate() !== Number(d)
    ) {
      return null
    }
    return parsed
  }

  const localDateTimeMatch = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/,
  )
  if (localDateTimeMatch) {
    const [, y, m, d, hh, mm, ss = '00', ms] = localDateTimeMatch
    const iso = `${y}-${m}-${d}T${hh}:${mm}:${ss}${ms ? `.${ms}` : ''}+09:00`
    const parsed = new Date(iso)
    if (Number.isNaN(parsed.getTime())) return null
    const kstCheck = new Date(parsed.getTime() + 9 * 60 * 60 * 1000)
    if (
      kstCheck.getUTCFullYear() !== Number(y)
      || kstCheck.getUTCMonth() + 1 !== Number(m)
      || kstCheck.getUTCDate() !== Number(d)
    ) {
      return null
    }
    return parsed
  }

  const parsed = new Date(trimmed)
  if (Number.isNaN(parsed.getTime())) return null
  return parsed
}

const CARRIER_ALIAS_MAP: Record<string, { carrierId: string; defaultName: string }> = {
  'cj-logistics': { carrierId: 'CJGLS', defaultName: 'CJ대한통운' },
  cj: { carrierId: 'CJGLS', defaultName: 'CJ대한통운' },
  cjgls: { carrierId: 'CJGLS', defaultName: 'CJ대한통운' },
  'cj대한통운': { carrierId: 'CJGLS', defaultName: 'CJ대한통운' },
  '대한통운': { carrierId: 'CJGLS', defaultName: 'CJ대한통운' },
  hanjin: { carrierId: 'HANJIN', defaultName: '한진택배' },
  '한진택배': { carrierId: 'HANJIN', defaultName: '한진택배' },
  '한진': { carrierId: 'HANJIN', defaultName: '한진택배' },
  hyundai: { carrierId: 'HYUNDAI', defaultName: '현대택배' },
  lotte: { carrierId: 'HYUNDAI', defaultName: '롯데택배' },
  '현대택배': { carrierId: 'HYUNDAI', defaultName: '현대택배' },
  '롯데택배': { carrierId: 'HYUNDAI', defaultName: '롯데택배' },
  epost: { carrierId: 'EPOST', defaultName: '우체국택배' },
  '우체국택배': { carrierId: 'EPOST', defaultName: '우체국택배' },
  '우체국': { carrierId: 'EPOST', defaultName: '우체국택배' },
  kgb: { carrierId: 'KGB', defaultName: '로젠택배' },
  logen: { carrierId: 'KGB', defaultName: '로젠택배' },
  '로젠택배': { carrierId: 'KGB', defaultName: '로젠택배' },
  '로젠': { carrierId: 'KGB', defaultName: '로젠택배' },
  kdexp: { carrierId: 'KDEXP', defaultName: '경동택배' },
  kyungdong: { carrierId: 'KDEXP', defaultName: '경동택배' },
  '경동택배': { carrierId: 'KDEXP', defaultName: '경동택배' },
  '경동': { carrierId: 'KDEXP', defaultName: '경동택배' },
  chunil: { carrierId: 'CHUNIL', defaultName: '천일택배' },
  '천일택배': { carrierId: 'CHUNIL', defaultName: '천일택배' },
  daesin: { carrierId: 'DAESIN', defaultName: '대신택배' },
  '대신택배': { carrierId: 'DAESIN', defaultName: '대신택배' },
  '대신': { carrierId: 'DAESIN', defaultName: '대신택배' },
  ilyang: { carrierId: 'ILYANG', defaultName: '일양로지스' },
  '일양로지스': { carrierId: 'ILYANG', defaultName: '일양로지스' },
  cvsnet: { carrierId: 'CVSNET', defaultName: 'CVSnet편의점택배' },
  'cvsnet편의점택배': { carrierId: 'CVSNET', defaultName: 'CVSnet편의점택배' },
  registpost: { carrierId: 'REGISTPOST', defaultName: '우편등기' },
  '우편등기': { carrierId: 'REGISTPOST', defaultName: '우편등기' },
  hdexp: { carrierId: 'HDEXP', defaultName: '합동택배' },
  '합동택배': { carrierId: 'HDEXP', defaultName: '합동택배' },
  honam: { carrierId: 'HONAM', defaultName: '호남택배' },
  '호남택배': { carrierId: 'HONAM', defaultName: '호남택배' },
  etc: { carrierId: 'ETC', defaultName: '기타택배' },
  '기타택배': { carrierId: 'ETC', defaultName: '기타택배' },
}

export function resolveExternalCarrierInfo(
  rawCarrierId: string | null | undefined,
  rawCarrierName: string | null | undefined,
): { carrierId: string; carrierName: string } {
  const trimmedId = rawCarrierId?.trim() ?? ''
  const trimmedName = rawCarrierName?.trim() ?? ''

  if (trimmedId) {
    const byId = CARRIER_ALIAS_MAP[trimmedId.toLowerCase()]
    if (byId) {
      return {
        carrierId: byId.carrierId,
        carrierName: trimmedName || byId.defaultName,
      }
    }
    return {
      carrierId: trimmedId.slice(0, 50),
      carrierName: (trimmedName || getCarrierName(trimmedId)).slice(0, 100),
    }
  }

  if (trimmedName) {
    const byName = CARRIER_ALIAS_MAP[trimmedName.toLowerCase()]
    if (byName) {
      return {
        carrierId: byName.carrierId,
        carrierName: trimmedName.slice(0, 100),
      }
    }
    return {
      carrierId: 'ETC',
      carrierName: trimmedName.slice(0, 100),
    }
  }

  return { carrierId: 'ETC', carrierName: '기타택배' }
}

const externalShippedItemSchema = z.object({
  orderId: z.string().uuid('orderId는 유효한 UUID여야 합니다.'),
  targetStatus: z.enum(['shipped', 'cancelled']).optional().default('shipped'),
  carrierId: z.string().trim().max(50).optional().nullable(),
  carrierName: z.string().trim().max(100).optional().nullable(),
  trackingNumber: z.string().trim().max(100).optional().nullable(),
  shippedAt: z.string().trim().max(64).optional().nullable(),
}).superRefine((item, ctx) => {
  if (item.shippedAt && item.shippedAt.trim().length > 0) {
    const parsed = parseExternalShippedAt(item.shippedAt)
    if (!parsed) {
      ctx.addIssue({
        code: 'custom',
        path: ['shippedAt'],
        message: `유효하지 않은 shippedAt 날짜 형식입니다: ${item.shippedAt}`,
      })
    }
  }
})

const markExternalShippedBodySchema = z.object({
  dryRun: z.boolean().optional(),
  skipInventoryDeduction: z.boolean({
    error: 'skipInventoryDeduction: true를 반드시 명시해야 합니다.',
  }).refine((value) => value === true, {
    message: '이 엔드포인트는 재고 차감/복원을 수행하지 않으므로 skipInventoryDeduction은 반드시 true여야 합니다.',
  }),
  source: z.string().trim().min(1).max(80).optional().default('external-sync'),
  reason: z.string().trim().min(1).max(300).optional().default('외부 출고·취소 동기화 (재고 변동 제외)'),
  includeSetSourceParents: z.boolean().optional().default(true),
  items: z
    .array(externalShippedItemSchema)
    .min(1, 'items는 최소 1건 이상이어야 합니다.')
    .max(
      MAX_EXTERNAL_SHIPPED_BATCH_SIZE,
      `요청당 최대 ${MAX_EXTERNAL_SHIPPED_BATCH_SIZE}건까지 처리할 수 있습니다.`,
    ),
})

export interface NormalizedExternalShippedItem {
  orderId: string
  targetStatus: ExternalSyncTargetStatus
  carrierId: string | null
  carrierName: string | null
  trackingNumber: string | null
  normalizedTrackingNumber: string | null
  shippedAt: Date | null
}

export interface ParsedMarkExternalShippedRequest {
  dryRun: boolean
  skipInventoryDeduction: true
  source: string
  reason: string
  includeSetSourceParents: boolean
  items: NormalizedExternalShippedItem[]
}

export type ParseMarkExternalShippedResult =
  | { ok: true; data: ParsedMarkExternalShippedRequest }
  | { ok: false; error: string; issues: Array<{ path: string; message: string }> }

export function parseMarkExternalShippedRequest(
  rawBody: unknown,
  options: { defaultDryRun?: boolean } = {},
): ParseMarkExternalShippedResult {
  const parsed = markExternalShippedBodySchema.safeParse(rawBody)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => ({
      path: issue.path.join('.') || 'body',
      message: issue.message,
    }))
    return {
      ok: false,
      error: issues[0]?.message ?? '요청 본문 검증에 실패했습니다.',
      issues,
    }
  }

  const data = parsed.data
  const normalizedItems: NormalizedExternalShippedItem[] = data.items.map((item) => {
    const trimmedTracking = item.trackingNumber?.trim() || null
    const normalizedTracking = trimmedTracking ? normalizeTrackingNumber(trimmedTracking) : null
    return {
      orderId: item.orderId,
      targetStatus: item.targetStatus,
      carrierId: item.carrierId?.trim() || null,
      carrierName: item.carrierName?.trim() || null,
      trackingNumber: normalizedTracking ? trimmedTracking : null,
      normalizedTrackingNumber: normalizedTracking || null,
      shippedAt: parseExternalShippedAt(item.shippedAt),
    }
  })

  return {
    ok: true,
    data: {
      dryRun: data.dryRun ?? options.defaultDryRun ?? false,
      skipInventoryDeduction: true,
      source: data.source,
      reason: data.reason,
      includeSetSourceParents: data.includeSetSourceParents,
      items: normalizedItems,
    },
  }
}

export interface SetSourceParentInfo {
  isSourceParent: boolean
  childOrderIds: string[]
}

function getSetSourceParentInfo(rawData: unknown): SetSourceParentInfo {
  const preMeta = getPreMappingSetSplitParentMeta(rawData)
  if (preMeta) {
    const childOrderIds = Array.isArray(preMeta.childOrderIds)
      ? preMeta.childOrderIds.filter((id): id is string => typeof id === 'string' && UUID_REGEX.test(id))
      : []
    return { isSourceParent: true, childOrderIds }
  }

  const raw = asRecord(rawData)
  const legacySetSplit = asRecord(raw?.setSplit)
  if (legacySetSplit?.role === 'source-parent') {
    const rawChildIds = Array.isArray(legacySetSplit.childOrderIds) ? legacySetSplit.childOrderIds : []
    const childOrderIds = rawChildIds.filter(
      (id): id is string => typeof id === 'string' && UUID_REGEX.test(id),
    )
    return { isSourceParent: true, childOrderIds }
  }

  return { isSourceParent: false, childOrderIds: [] }
}

function getSetSourceParentIdFromChild(rawData: unknown): string | null {
  const compMeta = getPreMappingSetSplitComponentMeta(rawData)
  if (compMeta?.sourceOrderId && UUID_REGEX.test(compMeta.sourceOrderId)) {
    return compMeta.sourceOrderId
  }

  const raw = asRecord(rawData)
  const legacySetSplit = asRecord(raw?.setSplit)
  if (
    legacySetSplit?.role === 'component'
    && typeof legacySetSplit.sourceOrderId === 'string'
    && UUID_REGEX.test(legacySetSplit.sourceOrderId)
  ) {
    return legacySetSplit.sourceOrderId
  }

  return null
}

export type ExternalSyncItemOutcome =
  | 'updated'
  | 'would_update'
  | 'updated_parent'
  | 'would_update_parent'
  | 'skipped'
  | 'error'

export type ExternalSyncShipmentAction =
  | 'inserted'
  | 'updated'
  | 'would_insert'
  | 'would_update'
  | 'none'

export interface ExternalSyncItemResult {
  orderId: string
  targetStatus: ExternalSyncTargetStatus
  previousStatus: OrderStatus | null
  outcome: ExternalSyncItemOutcome
  code: string
  reason?: string
  shipmentAction?: ExternalSyncShipmentAction
  uploadStatus?: 'uploaded' | 'confirmed'
}

export interface ExternalSyncParentResult {
  orderId: string
  previousStatus: OrderStatus
  targetStatus: ExternalSyncTargetStatus
  outcome: 'updated_parent' | 'would_update_parent'
  childCount: number
  explicitlyRequested: boolean
}

export interface ExternalSyncErrorEntry {
  orderId: string
  code: string
  message: string
}

export interface MarkExternalShippedResult {
  ok: true
  dryRun: boolean
  skipInventoryDeduction: true
  source: string
  reason: string
  includeSetSourceParents: boolean
  summary: {
    received: number
    uniqueOrderIds: number
    updated: number
    updatedParents: number
    wouldUpdate: number
    wouldUpdateParents: number
    shipmentsUpserted: number
    wouldUpsertShipments: number
    skipped: number
    errors: number
    inventoryDeductions: 0
  }
  updatedParentOrderIds: string[]
  wouldUpdateParentOrderIds: string[]
  parents: ExternalSyncParentResult[]
  items: ExternalSyncItemResult[]
  errors: ExternalSyncErrorEntry[]
}

export interface MarkExternalShippedActor {
  authType: 'bot_token' | 'session'
  actorUserId: string | null
  botId: string | null
  allowedMarketplaces: string[] | null
}

type OrderRowSnapshot = {
  id: string
  status: OrderStatus
  isHeld: boolean
  holdReason: string | null
  marketplaceId: string
  isCopy: boolean
  rawData: Record<string, unknown> | null
}

type ShipmentRowSnapshot = {
  id: string
  orderId: string
  trackingNumber: string
  normalizedTrackingNumber: string
  carrierId: string
  carrierName: string
  uploadStatus: 'pending' | 'uploading' | 'uploaded' | 'failed' | 'confirmed'
  shippedAt: Date | null
  lastUploadAt: Date | null
}

type DrizzleRunner = Pick<typeof db, 'select' | 'insert' | 'update'>

async function executeExternalSyncCore(
  runner: DrizzleRunner,
  workspaceUserId: string,
  request: ParsedMarkExternalShippedRequest,
  actor: MarkExternalShippedActor,
  options: { lockForUpdate: boolean },
): Promise<MarkExternalShippedResult> {
  const { dryRun, source, reason, includeSetSourceParents, items } = request
  const now = new Date()

  const itemResults: Array<ExternalSyncItemResult | null> = new Array(items.length).fill(null)
  const errors: ExternalSyncErrorEntry[] = []

  // Deduplicate orderIds while detecting conflicting targetStatus values in the same batch.
  const firstIndexByOrderId = new Map<string, number>()
  const primaryItemByOrderId = new Map<string, { index: number; item: NormalizedExternalShippedItem }>()
  const conflictedOrderIds = new Set<string>()

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const existingIdx = firstIndexByOrderId.get(item.orderId)
    if (existingIdx === undefined) {
      firstIndexByOrderId.set(item.orderId, i)
      primaryItemByOrderId.set(item.orderId, { index: i, item })
      continue
    }

    const primary = items[existingIdx]
    if (primary.targetStatus !== item.targetStatus) {
      conflictedOrderIds.add(item.orderId)
      const message = '동일 요청 내 같은 orderId에 서로 다른 targetStatus가 지정되었습니다.'
      itemResults[i] = {
        orderId: item.orderId,
        targetStatus: item.targetStatus,
        previousStatus: null,
        outcome: 'error',
        code: 'CONFLICTING_DUPLICATE_IN_REQUEST',
        reason: message,
      }
      errors.push({ orderId: item.orderId, code: 'CONFLICTING_DUPLICATE_IN_REQUEST', message })
    } else {
      itemResults[i] = {
        orderId: item.orderId,
        targetStatus: item.targetStatus,
        previousStatus: null,
        outcome: 'skipped',
        code: 'DUPLICATE_IN_REQUEST',
        reason: '동일 요청 내 중복 orderId를 건너뛰었습니다.',
      }
    }
  }

  for (const conflictedId of conflictedOrderIds) {
    const primary = primaryItemByOrderId.get(conflictedId)
    if (primary) {
      const message = '동일 요청 내 같은 orderId에 서로 다른 targetStatus가 지정되었습니다.'
      itemResults[primary.index] = {
        orderId: conflictedId,
        targetStatus: primary.item.targetStatus,
        previousStatus: null,
        outcome: 'error',
        code: 'CONFLICTING_DUPLICATE_IN_REQUEST',
        reason: message,
      }
      errors.push({ orderId: conflictedId, code: 'CONFLICTING_DUPLICATE_IN_REQUEST', message })
      primaryItemByOrderId.delete(conflictedId)
    }
  }

  const queryOrderIds = Array.from(primaryItemByOrderId.keys()).sort()

  // Load requested orders strictly scoped to the canonical workspace owner.
  const loadedOrderRows: OrderRowSnapshot[] = queryOrderIds.length === 0
    ? []
    : await (() => {
        const baseQuery = runner
          .select({
            id: orders.id,
            status: orders.status,
            isHeld: orders.isHeld,
            holdReason: orders.holdReason,
            marketplaceId: orders.marketplaceId,
            isCopy: orders.isCopy,
            rawData: orders.rawData,
          })
          .from(orders)
          .where(and(eq(orders.userId, workspaceUserId), inArray(orders.id, queryOrderIds)))
          .orderBy(asc(orders.id))
        return options.lockForUpdate ? baseQuery.for('update') : baseQuery
      })()

  const orderById = new Map<string, OrderRowSnapshot>(loadedOrderRows.map((row) => [row.id, row]))

  const activeTransitions: Array<{
    index: number
    item: NormalizedExternalShippedItem
    order: OrderRowSnapshot
  }> = []
  const explicitParentEntries = new Map<string, { index: number; item: NormalizedExternalShippedItem }>()
  const candidateParentIds = new Set<string>()
  const effectiveStatusByOrderId = new Map<string, OrderStatus>()

  for (const [orderId, entry] of primaryItemByOrderId) {
    const order = orderById.get(orderId)
    if (!order) {
      const message = '해당 워크스페이스에서 주문을 찾을 수 없습니다.'
      itemResults[entry.index] = {
        orderId,
        targetStatus: entry.item.targetStatus,
        previousStatus: null,
        outcome: 'error',
        code: 'NOT_FOUND',
        reason: message,
      }
      errors.push({ orderId, code: 'NOT_FOUND', message })
      continue
    }

    if (!isMarketplaceAllowedForBot(actor.allowedMarketplaces, order.marketplaceId)) {
      const message = `허용되지 않은 마켓플레이스(${order.marketplaceId}) 주문입니다.`
      itemResults[entry.index] = {
        orderId,
        targetStatus: entry.item.targetStatus,
        previousStatus: order.status,
        outcome: 'error',
        code: 'MARKETPLACE_FORBIDDEN',
        reason: message,
      }
      errors.push({ orderId, code: 'MARKETPLACE_FORBIDDEN', message })
      continue
    }

    const parentInfo = getSetSourceParentInfo(order.rawData)
    if (parentInfo.isSourceParent) {
      if (!includeSetSourceParents) {
        itemResults[entry.index] = {
          orderId,
          targetStatus: entry.item.targetStatus,
          previousStatus: order.status,
          outcome: 'skipped',
          code: 'SET_SOURCE_PARENT_EXCLUDED',
          reason: 'includeSetSourceParents가 false이므로 세트 분리 원본 부모를 전환하지 않습니다.',
        }
        continue
      }
      explicitParentEntries.set(orderId, entry)
      candidateParentIds.add(orderId)
      continue
    }

    // Track set source parent for child component rows (even when already terminal, for idempotent retries).
    if (includeSetSourceParents) {
      const parentId = getSetSourceParentIdFromChild(order.rawData)
      if (parentId && parentId !== order.id) {
        candidateParentIds.add(parentId)
      }
    }

    if (TERMINAL_STATUSES.has(order.status)) {
      effectiveStatusByOrderId.set(order.id, order.status)
      itemResults[entry.index] = {
        orderId,
        targetStatus: entry.item.targetStatus,
        previousStatus: order.status,
        outcome: 'skipped',
        code: 'ALREADY_TERMINAL',
        reason: `이미 종결 상태(${order.status})인 주문입니다.`,
        shipmentAction: 'none',
      }
      continue
    }

    if (!ACTIVE_TRANSITIONABLE_STATUSES.has(order.status)) {
      const message = `전환할 수 없는 주문 상태(${order.status})입니다.`
      itemResults[entry.index] = {
        orderId,
        targetStatus: entry.item.targetStatus,
        previousStatus: order.status,
        outcome: 'error',
        code: 'UNSUPPORTED_STATUS',
        reason: message,
      }
      errors.push({ orderId, code: 'UNSUPPORTED_STATUS', message })
      continue
    }

    activeTransitions.push({ index: entry.index, item: entry.item, order })
    effectiveStatusByOrderId.set(order.id, entry.item.targetStatus)
  }

  // Load existing shipments for active shipped items that carry a tracking number.
  const activeShippedIdsWithTracking = activeTransitions
    .filter((entry) => entry.item.targetStatus === 'shipped' && Boolean(entry.item.normalizedTrackingNumber))
    .map((entry) => entry.order.id)

  const existingShipmentsByOrderId = new Map<string, ShipmentRowSnapshot[]>()
  if (activeShippedIdsWithTracking.length > 0) {
    const shipmentRows = await runner
      .select({
        id: shipments.id,
        orderId: shipments.orderId,
        trackingNumber: shipments.trackingNumber,
        normalizedTrackingNumber: shipments.normalizedTrackingNumber,
        carrierId: shipments.carrierId,
        carrierName: shipments.carrierName,
        uploadStatus: shipments.uploadStatus,
        shippedAt: shipments.shippedAt,
        lastUploadAt: shipments.lastUploadAt,
      })
      .from(shipments)
      .where(and(
        eq(shipments.userId, workspaceUserId),
        inArray(shipments.orderId, activeShippedIdsWithTracking),
      ))

    for (const row of shipmentRows) {
      const list = existingShipmentsByOrderId.get(row.orderId) ?? []
      list.push(row)
      existingShipmentsByOrderId.set(row.orderId, list)
    }
  }

  const pendingLogs: OrderChangeLogInput[] = []
  let updatedActiveCount = 0
  let wouldUpdateActiveCount = 0
  let shipmentsUpsertedCount = 0
  let wouldUpsertShipmentsCount = 0

  for (const entry of activeTransitions) {
    const { item, order, index } = entry
    const isShippedTarget = item.targetStatus === 'shipped'
    const hasTracking = isShippedTarget && Boolean(item.trackingNumber && item.normalizedTrackingNumber)

    let shipmentAction: ExternalSyncShipmentAction = 'none'
    let shipmentUploadStatus: 'uploaded' | 'confirmed' | undefined
    let resolvedCarrier: { carrierId: string; carrierName: string } | null = null

    if (hasTracking && item.trackingNumber && item.normalizedTrackingNumber) {
      resolvedCarrier = resolveExternalCarrierInfo(item.carrierId, item.carrierName)
      const orderShipments = existingShipmentsByOrderId.get(order.id) ?? []
      const matchedShipment = orderShipments.find((row) => {
        const existingNormalized = row.normalizedTrackingNumber || normalizeTrackingNumber(row.trackingNumber)
        return existingNormalized === item.normalizedTrackingNumber
      })

      // Never downgrade uploaded/confirmed to pending; always store at least 'uploaded'.
      const nextUploadStatus: 'uploaded' | 'confirmed' =
        matchedShipment?.uploadStatus === 'confirmed' ? 'confirmed' : 'uploaded'
      shipmentUploadStatus = nextUploadStatus

      const resolvedShippedAt = item.shippedAt ?? matchedShipment?.shippedAt ?? now
      const resolvedLastUploadAt = matchedShipment?.lastUploadAt ?? resolvedShippedAt

      if (dryRun) {
        shipmentAction = matchedShipment ? 'would_update' : 'would_insert'
        wouldUpsertShipmentsCount += 1
      } else {
        if (matchedShipment) {
          await runner
            .update(shipments)
            .set({
              trackingNumber: item.trackingNumber,
              normalizedTrackingNumber: item.normalizedTrackingNumber,
              carrierId: resolvedCarrier.carrierId,
              carrierName: resolvedCarrier.carrierName,
              uploadStatus: nextUploadStatus,
              marketplaceUploadError: null,
              shippedAt: resolvedShippedAt,
              lastUploadAt: resolvedLastUploadAt,
              updatedAt: now,
            })
            .where(and(eq(shipments.id, matchedShipment.id), eq(shipments.userId, workspaceUserId)))
          shipmentAction = 'updated'
        } else {
          await runner.insert(shipments).values({
            orderId: order.id,
            userId: workspaceUserId,
            trackingNumber: item.trackingNumber,
            normalizedTrackingNumber: item.normalizedTrackingNumber,
            carrierId: resolvedCarrier.carrierId,
            carrierName: resolvedCarrier.carrierName,
            uploadStatus: 'uploaded',
            marketplaceUploadError: null,
            lastUploadAt: resolvedLastUploadAt,
            shippedAt: resolvedShippedAt,
            updatedAt: now,
          })
          shipmentAction = 'inserted'
        }
        shipmentsUpsertedCount += 1
      }
    }

    if (dryRun) {
      wouldUpdateActiveCount += 1
      itemResults[index] = {
        orderId: order.id,
        targetStatus: item.targetStatus,
        previousStatus: order.status,
        outcome: 'would_update',
        code: 'WOULD_TRANSITION',
        shipmentAction,
        ...(shipmentUploadStatus ? { uploadStatus: shipmentUploadStatus } : {}),
      }
    } else {
      // Transition status while preserving order_items, locked_components, gifts, memos, and rawData.
      // For non-parent held rows, release hold so shipped/cancelled rows do not remain stuck in held tab.
      await runner
        .update(orders)
        .set({
          status: item.targetStatus,
          previousStatus: order.status,
          ...(order.isHeld ? { isHeld: false, holdReason: null, heldAt: null } : {}),
          updatedAt: now,
        })
        .where(and(eq(orders.id, order.id), eq(orders.userId, workspaceUserId)))

      pendingLogs.push({
        orderId: order.id,
        userId: workspaceUserId,
        actorId: actor.actorUserId,
        action: isShippedTarget ? 'status.external_shipped' : 'status.external_cancelled',
        title: isShippedTarget ? '외부 출고완료 동기화' : '외부 취소 동기화',
        description: `${order.status} → ${item.targetStatus} (${source}: ${reason})`.slice(0, 500),
        before: { status: order.status },
        after: {
          status: item.targetStatus,
          ...(hasTracking && resolvedCarrier && item.trackingNumber
            ? { carrierId: resolvedCarrier.carrierId, trackingNumber: item.trackingNumber }
            : {}),
          ...(isShippedTarget && item.shippedAt
            ? { shippedAt: item.shippedAt.toISOString() }
            : {}),
        },
        metadata: {
          source,
          reason,
          skipInventoryDeduction: true,
          authType: actor.authType,
          ...(actor.botId ? { botId: actor.botId } : {}),
        },
      })

      updatedActiveCount += 1
      itemResults[index] = {
        orderId: order.id,
        targetStatus: item.targetStatus,
        previousStatus: order.status,
        outcome: 'updated',
        code: 'TRANSITIONED',
        shipmentAction,
        ...(shipmentUploadStatus ? { uploadStatus: shipmentUploadStatus } : {}),
      }
    }
  }

  // Evaluate candidate set source parent rows when includeSetSourceParents is enabled.
  const parentResults: ExternalSyncParentResult[] = []
  const updatedParentOrderIds: string[] = []
  const wouldUpdateParentOrderIds: string[] = []

  if (includeSetSourceParents && candidateParentIds.size > 0) {
    const missingParentIds = Array.from(candidateParentIds)
      .filter((parentId) => !orderById.has(parentId))
      .sort()

    if (missingParentIds.length > 0) {
      const extraParentQuery = runner
        .select({
          id: orders.id,
          status: orders.status,
          isHeld: orders.isHeld,
          holdReason: orders.holdReason,
          marketplaceId: orders.marketplaceId,
          isCopy: orders.isCopy,
          rawData: orders.rawData,
        })
        .from(orders)
        .where(and(eq(orders.userId, workspaceUserId), inArray(orders.id, missingParentIds)))
        .orderBy(asc(orders.id))
      const extraParentRows = options.lockForUpdate
        ? await extraParentQuery.for('update')
        : await extraParentQuery
      for (const row of extraParentRows) {
        orderById.set(row.id, row)
      }
    }

    const activeParents: Array<{ parent: OrderRowSnapshot; parentInfo: SetSourceParentInfo }> = []
    for (const parentId of Array.from(candidateParentIds).sort()) {
      const parent = orderById.get(parentId)
      if (!parent) continue
      const parentInfo = getSetSourceParentInfo(parent.rawData)
      if (!parentInfo.isSourceParent) continue

      const explicitEntry = explicitParentEntries.get(parentId)
      if (TERMINAL_STATUSES.has(parent.status)) {
        if (explicitEntry) {
          itemResults[explicitEntry.index] = {
            orderId: parentId,
            targetStatus: explicitEntry.item.targetStatus,
            previousStatus: parent.status,
            outcome: 'skipped',
            code: 'ALREADY_TERMINAL',
            reason: `이미 종결 상태(${parent.status})인 세트 분리 원본 주문입니다.`,
            shipmentAction: 'none',
          }
        }
        continue
      }

      if (!ACTIVE_TRANSITIONABLE_STATUSES.has(parent.status)) {
        if (explicitEntry) {
          const message = `전환할 수 없는 세트 분리 원본 주문 상태(${parent.status})입니다.`
          itemResults[explicitEntry.index] = {
            orderId: parentId,
            targetStatus: explicitEntry.item.targetStatus,
            previousStatus: parent.status,
            outcome: 'error',
            code: 'UNSUPPORTED_STATUS',
            reason: message,
          }
          errors.push({ orderId: parentId, code: 'UNSUPPORTED_STATUS', message })
        }
        continue
      }

      if (!isMarketplaceAllowedForBot(actor.allowedMarketplaces, parent.marketplaceId)) {
        if (explicitEntry) {
          const message = `허용되지 않은 마켓플레이스(${parent.marketplaceId}) 주문입니다.`
          itemResults[explicitEntry.index] = {
            orderId: parentId,
            targetStatus: explicitEntry.item.targetStatus,
            previousStatus: parent.status,
            outcome: 'error',
            code: 'MARKETPLACE_FORBIDDEN',
            reason: message,
          }
          errors.push({ orderId: parentId, code: 'MARKETPLACE_FORBIDDEN', message })
        }
        continue
      }

      activeParents.push({ parent, parentInfo })
    }

    if (activeParents.length > 0) {
      const activeParentIds = activeParents.map((entry) => entry.parent.id)
      const referencedChildIds = new Set<string>()
      for (const entry of activeParents) {
        for (const childId of entry.parentInfo.childOrderIds) {
          if (childId !== entry.parent.id) referencedChildIds.add(childId)
        }
      }

      const parentIdSqlList = sql.join(activeParentIds.map((id) => sql`${id}`), sql`, `)
      const childLookupConditions = [
        sql`(${orders.rawData}->'preMappingSetSplit'->>'sourceOrderId') IN (${parentIdSqlList})`,
        sql`(${orders.rawData}->'setSplit'->>'sourceOrderId') IN (${parentIdSqlList})`,
      ]
      if (referencedChildIds.size > 0) {
        childLookupConditions.push(inArray(orders.id, Array.from(referencedChildIds)))
      }

      const childRowsQuery = runner
        .select({
          id: orders.id,
          status: orders.status,
          rawData: orders.rawData,
        })
        .from(orders)
        .where(and(
          eq(orders.userId, workspaceUserId),
          or(...childLookupConditions),
          notInArray(orders.id, activeParentIds),
        ))
        .orderBy(asc(orders.id))

      const allChildRows = options.lockForUpdate
        ? await childRowsQuery.for('update')
        : await childRowsQuery

      const childById = new Map(allChildRows.map((row) => [row.id, row]))
      const childrenByParentId = new Map<string, Map<string, { id: string; status: OrderStatus }>>()

      for (const { parent, parentInfo } of activeParents) {
        const map = new Map<string, { id: string; status: OrderStatus }>()
        for (const childId of parentInfo.childOrderIds) {
          if (childId === parent.id) continue
          const child = childById.get(childId)
          if (child) map.set(child.id, { id: child.id, status: child.status })
        }
        childrenByParentId.set(parent.id, map)
      }

      for (const child of allChildRows) {
        const parentId = getSetSourceParentIdFromChild(child.rawData)
        if (!parentId || parentId === child.id) continue
        const map = childrenByParentId.get(parentId)
        if (map) {
          map.set(child.id, { id: child.id, status: child.status })
        }
      }

      for (const { parent } of activeParents) {
        const childMap = childrenByParentId.get(parent.id)
        const children = childMap ? Array.from(childMap.values()) : []
        const explicitEntry = explicitParentEntries.get(parent.id)

        if (children.length === 0) {
          if (explicitEntry) {
            itemResults[explicitEntry.index] = {
              orderId: parent.id,
              targetStatus: explicitEntry.item.targetStatus,
              previousStatus: parent.status,
              outcome: 'skipped',
              code: 'SET_PARENT_NO_CHILDREN_FOUND',
              reason: '연결된 세트 구성품 주문을 찾을 수 없어 부모 행을 전환하지 않았습니다.',
              shipmentAction: 'none',
            }
          }
          continue
        }

        const childEffectiveStatuses = children.map(
          (child) => effectiveStatusByOrderId.get(child.id) ?? child.status,
        )
        const allChildrenTerminal = childEffectiveStatuses.every((status) => TERMINAL_STATUSES.has(status))

        if (!allChildrenTerminal) {
          if (explicitEntry) {
            itemResults[explicitEntry.index] = {
              orderId: parent.id,
              targetStatus: explicitEntry.item.targetStatus,
              previousStatus: parent.status,
              outcome: 'skipped',
              code: 'SET_PARENT_HAS_ACTIVE_CHILDREN',
              reason: '미종결 구성품 주문이 남아 있어 세트 분리 원본 부모를 전환하지 않았습니다.',
              shipmentAction: 'none',
            }
          }
          continue
        }

        const allChildrenCancelled = childEffectiveStatuses.every((status) => status === 'cancelled')
        const parentTargetStatus: ExternalSyncTargetStatus = allChildrenCancelled ? 'cancelled' : 'shipped'

        if (dryRun) {
          wouldUpdateParentOrderIds.push(parent.id)
          parentResults.push({
            orderId: parent.id,
            previousStatus: parent.status,
            targetStatus: parentTargetStatus,
            outcome: 'would_update_parent',
            childCount: children.length,
            explicitlyRequested: Boolean(explicitEntry),
          })
          if (explicitEntry) {
            itemResults[explicitEntry.index] = {
              orderId: parent.id,
              targetStatus: parentTargetStatus,
              previousStatus: parent.status,
              outcome: 'would_update_parent',
              code: 'WOULD_TRANSITION_SET_PARENT',
              shipmentAction: 'none',
            }
          }
        } else {
          // Preserve isHeld and holdReason on set source parent so it leaves `매핑 완료` (status='new')
          // without double-counting alongside child rows in `출고완료` / `취소` tabs (excludeHeld=true).
          await runner
            .update(orders)
            .set({
              status: parentTargetStatus,
              previousStatus: parent.status,
              updatedAt: now,
            })
            .where(and(eq(orders.id, parent.id), eq(orders.userId, workspaceUserId)))

          pendingLogs.push({
            orderId: parent.id,
            userId: workspaceUserId,
            actorId: actor.actorUserId,
            action: parentTargetStatus === 'cancelled' ? 'status.external_cancelled' : 'status.external_shipped',
            title: parentTargetStatus === 'cancelled'
              ? '외부 취소 동기화 (세트 원본)'
              : '외부 출고완료 동기화 (세트 원본)',
            description: `${parent.status} → ${parentTargetStatus} (${source}: 구성품 ${children.length}건 모두 종결)`.slice(0, 500),
            before: { status: parent.status },
            after: { status: parentTargetStatus },
            metadata: {
              source,
              reason,
              skipInventoryDeduction: true,
              setSourceParentAuto: true,
              childCount: children.length,
              authType: actor.authType,
              ...(actor.botId ? { botId: actor.botId } : {}),
            },
          })

          updatedParentOrderIds.push(parent.id)
          parentResults.push({
            orderId: parent.id,
            previousStatus: parent.status,
            targetStatus: parentTargetStatus,
            outcome: 'updated_parent',
            childCount: children.length,
            explicitlyRequested: Boolean(explicitEntry),
          })
          if (explicitEntry) {
            itemResults[explicitEntry.index] = {
              orderId: parent.id,
              targetStatus: parentTargetStatus,
              previousStatus: parent.status,
              outcome: 'updated_parent',
              code: 'TRANSITIONED_SET_PARENT',
              shipmentAction: 'none',
            }
          }
        }
      }
    }
  }

  if (!dryRun && pendingLogs.length > 0) {
    await logOrderChanges(pendingLogs, runner)
  }

  const finalizedItems: ExternalSyncItemResult[] = itemResults.map((result, idx) => (
    result ?? {
      orderId: items[idx].orderId,
      targetStatus: items[idx].targetStatus,
      previousStatus: null,
      outcome: 'skipped',
      code: 'NO_OP',
      shipmentAction: 'none',
    }
  ))

  const skippedCount = finalizedItems.filter((entry) => entry.outcome === 'skipped').length

  return {
    ok: true,
    dryRun,
    skipInventoryDeduction: true,
    source,
    reason,
    includeSetSourceParents,
    summary: {
      received: items.length,
      uniqueOrderIds: firstIndexByOrderId.size,
      updated: updatedActiveCount,
      updatedParents: updatedParentOrderIds.length,
      wouldUpdate: wouldUpdateActiveCount,
      wouldUpdateParents: wouldUpdateParentOrderIds.length,
      shipmentsUpserted: shipmentsUpsertedCount,
      wouldUpsertShipments: wouldUpsertShipmentsCount,
      skipped: skippedCount,
      errors: errors.length,
      inventoryDeductions: 0,
    },
    updatedParentOrderIds,
    wouldUpdateParentOrderIds,
    parents: parentResults,
    items: finalizedItems,
    errors,
  }
}

export async function markExternalOrdersShippedOrCancelled(
  workspaceUserId: string,
  request: ParsedMarkExternalShippedRequest,
  actor: MarkExternalShippedActor,
): Promise<MarkExternalShippedResult> {
  if (request.dryRun) {
    // Pure read-only path: zero transactions, zero locks, zero DB writes.
    return executeExternalSyncCore(db, workspaceUserId, request, actor, { lockForUpdate: false })
  }

  return db.transaction((tx) =>
    executeExternalSyncCore(tx, workspaceUserId, request, actor, { lockForUpdate: true }),
  )
}
