import {
  MAX_CLAIM_IMAGE_COUNT,
  MAX_CLAIM_MEMO_LENGTH,
  isSafeExternalImageUrl,
  validateAndNormalizeClaimImages,
} from '@/lib/orders/claim-attachments'

export const CLAIM_INSPECTION_VERDICTS = [
  'good',
  'defective',
  'damaged',
  'contaminated',
  'wrong_item',
  'missing_parts',
  'used',
  'other',
] as const

export type ClaimInspectionVerdict = (typeof CLAIM_INSPECTION_VERDICTS)[number]

export const CLAIM_INSPECTION_FAULT_PARTIES = [
  'customer',
  'seller',
  'carrier',
] as const

export type ClaimInspectionFaultParty = (typeof CLAIM_INSPECTION_FAULT_PARTIES)[number]

export const CLAIM_INSPECTION_INVENTORY_ACTIONS = [
  'restock_usable',
  'restock_defective',
  'no_inventory',
] as const

export type ClaimInspectionInventoryAction = (typeof CLAIM_INSPECTION_INVENTORY_ACTIONS)[number]

export type ClaimInspectionStatus = 'pending' | 'done'

export interface ClaimInspectionInventoryReflectionItem {
  sku: string
  warehouseZone: string
  availableQuantity: number
  defectiveQuantity: number
}

export interface ClaimInspectionInventoryReflectionSummary {
  action: ClaimInspectionInventoryAction
  warehouseZone: string | null
  totalAvailableQuantity: number
  totalDefectiveQuantity: number
  items: ClaimInspectionInventoryReflectionItem[]
}

export interface ClaimInspectionReshipDeductionItem {
  sku: string
  quantity: number
}

export interface ClaimInspectionReshipDeductionRecord {
  deductedAt: string
  deductedBy: string | null
  warehouseId: string
  warehouseName: string
  items: ClaimInspectionReshipDeductionItem[]
  trackingNumber: string | null
  source: 'cs_direct_reship'
}

export interface ClaimInspectionReshipDeductionInput {
  enabled: boolean
  warehouseZone: string | null
  trackingNumber: string | null
  items: ClaimInspectionReshipDeductionItem[]
}

export interface ClaimInspectionRecord {
  status: ClaimInspectionStatus
  verdict: ClaimInspectionVerdict
  faultParty: ClaimInspectionFaultParty
  memo: string
  photos: string[]
  inventoryAction: ClaimInspectionInventoryAction
  inventoryReflectedAt: string | null
  inventoryReflectionSummary: ClaimInspectionInventoryReflectionSummary | null
  reshipDeduction?: ClaimInspectionReshipDeductionRecord | null
  inspectedAt: string | null
  inspectedBy: string | null
}

export interface ClaimInspectionQuantityInput {
  sku: string
  warehouseZone?: string | null
  availableQuantity: number
  defectiveQuantity: number
}

export interface ValidatedClaimInspectionInput {
  verdict: ClaimInspectionVerdict
  faultParty: ClaimInspectionFaultParty
  memo: string
  photos: string[]
  inventoryAction: ClaimInspectionInventoryAction
  warehouseZone: string | null
  quantities: ClaimInspectionQuantityInput[]
  reshipDeduction: ClaimInspectionReshipDeductionInput | null
}

export const CLAIM_INSPECTION_VERDICT_LABELS: Record<ClaimInspectionVerdict, string> = {
  good: '양품',
  defective: '불량',
  damaged: '파손',
  contaminated: '오염',
  wrong_item: '오배송',
  missing_parts: '구성품 누락',
  used: '사용 흔적',
  other: '기타',
}

export const CLAIM_INSPECTION_FAULT_LABELS: Record<ClaimInspectionFaultParty, string> = {
  customer: '고객 귀책',
  seller: '판매자 귀책',
  carrier: '택배사 귀책',
}

export const CLAIM_INSPECTION_INVENTORY_ACTION_LABELS: Record<ClaimInspectionInventoryAction, string> = {
  restock_usable: '가용재고 재입고',
  restock_defective: '불량·불용 처리',
  no_inventory: '재고 미반영',
}

export const INSPECTION_REQUIRED_CODE = 'INSPECTION_REQUIRED'
export const INSPECTION_REQUIRED_MESSAGE =
  '물류 상품검수 결과를 먼저 저장해야 완료 처리할 수 있습니다.'

const VERDICT_SET = new Set<string>(CLAIM_INSPECTION_VERDICTS)
const FAULT_PARTY_SET = new Set<string>(CLAIM_INSPECTION_FAULT_PARTIES)
const INVENTORY_ACTION_SET = new Set<string>(CLAIM_INSPECTION_INVENTORY_ACTIONS)

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseInventoryReflectionSummary(
  value: unknown,
): ClaimInspectionInventoryReflectionSummary | null {
  if (!isPlainRecord(value)) return null
  const action =
    typeof value.action === 'string' && INVENTORY_ACTION_SET.has(value.action)
      ? (value.action as ClaimInspectionInventoryAction)
      : 'no_inventory'
  const warehouseZone =
    typeof value.warehouseZone === 'string' && value.warehouseZone.trim()
      ? value.warehouseZone.trim()
      : null
  const rawItems = Array.isArray(value.items) ? value.items : []
  const items: ClaimInspectionInventoryReflectionItem[] = []
  for (const entry of rawItems) {
    if (!isPlainRecord(entry)) continue
    const sku = typeof entry.sku === 'string' ? entry.sku.trim() : ''
    const zone = typeof entry.warehouseZone === 'string' ? entry.warehouseZone.trim() : ''
    const availableQuantity = Number(entry.availableQuantity ?? 0)
    const defectiveQuantity = Number(entry.defectiveQuantity ?? 0)
    if (!sku || !zone) continue
    if (!Number.isFinite(availableQuantity) || !Number.isFinite(defectiveQuantity)) continue
    items.push({
      sku,
      warehouseZone: zone,
      availableQuantity: Math.max(0, Math.floor(availableQuantity)),
      defectiveQuantity: Math.max(0, Math.floor(defectiveQuantity)),
    })
  }
  const totalAvailableQuantity = Number.isFinite(Number(value.totalAvailableQuantity))
    ? Math.max(0, Math.floor(Number(value.totalAvailableQuantity)))
    : items.reduce((sum, item) => sum + item.availableQuantity, 0)
  const totalDefectiveQuantity = Number.isFinite(Number(value.totalDefectiveQuantity))
    ? Math.max(0, Math.floor(Number(value.totalDefectiveQuantity)))
    : items.reduce((sum, item) => sum + item.defectiveQuantity, 0)

  return {
    action,
    warehouseZone,
    totalAvailableQuantity,
    totalDefectiveQuantity,
    items,
  }
}

function parseReshipDeductionRecord(
  value: unknown,
): ClaimInspectionReshipDeductionRecord | null {
  if (!isPlainRecord(value)) return null
  const deductedAt =
    typeof value.deductedAt === 'string' && value.deductedAt.trim()
      ? value.deductedAt.trim()
      : null
  if (!deductedAt) return null

  const warehouseName =
    typeof value.warehouseName === 'string' && value.warehouseName.trim()
      ? value.warehouseName.trim()
      : typeof value.warehouseId === 'string' && value.warehouseId.trim()
        ? value.warehouseId.trim()
        : '1창고'
  const warehouseId =
    typeof value.warehouseId === 'string' && value.warehouseId.trim()
      ? value.warehouseId.trim()
      : warehouseName

  const rawItems = Array.isArray(value.items) ? value.items : []
  const items: ClaimInspectionReshipDeductionItem[] = []
  for (const entry of rawItems) {
    if (!isPlainRecord(entry)) continue
    const sku = typeof entry.sku === 'string' ? entry.sku.trim() : ''
    const quantity = Number(entry.quantity ?? 0)
    if (!sku || !Number.isFinite(quantity) || quantity <= 0) continue
    items.push({ sku, quantity: Math.floor(quantity) })
  }

  const trackingNumber =
    typeof value.trackingNumber === 'string' && value.trackingNumber.trim()
      ? value.trackingNumber.trim().slice(0, 100)
      : null
  const deductedBy =
    typeof value.deductedBy === 'string' && value.deductedBy.trim()
      ? value.deductedBy.trim()
      : null

  return {
    deductedAt,
    deductedBy,
    warehouseId,
    warehouseName,
    items,
    trackingNumber,
    source: 'cs_direct_reship',
  }
}

export function extractClaimInspectionFromRawData(
  rawData: unknown,
): ClaimInspectionRecord | null {
  if (!isPlainRecord(rawData)) return null
  const rawInspection = rawData._inspection
  if (!isPlainRecord(rawInspection)) return null

  const status: ClaimInspectionStatus =
    rawInspection.status === 'done' ? 'done' : 'pending'
  const verdict: ClaimInspectionVerdict =
    typeof rawInspection.verdict === 'string' && VERDICT_SET.has(rawInspection.verdict)
      ? (rawInspection.verdict as ClaimInspectionVerdict)
      : 'other'
  const faultParty: ClaimInspectionFaultParty =
    typeof rawInspection.faultParty === 'string' && FAULT_PARTY_SET.has(rawInspection.faultParty)
      ? (rawInspection.faultParty as ClaimInspectionFaultParty)
      : 'customer'
  const memo =
    typeof rawInspection.memo === 'string'
      ? rawInspection.memo.trim().slice(0, MAX_CLAIM_MEMO_LENGTH)
      : ''

  const photos: string[] = []
  const seen = new Set<string>()
  if (Array.isArray(rawInspection.photos)) {
    for (const candidate of rawInspection.photos) {
      if (photos.length >= MAX_CLAIM_IMAGE_COUNT) break
      if (isSafeExternalImageUrl(candidate)) {
        const normalized = new URL(candidate.trim()).toString()
        if (!seen.has(normalized)) {
          seen.add(normalized)
          photos.push(normalized)
        }
      }
    }
  }

  const inventoryAction: ClaimInspectionInventoryAction =
    typeof rawInspection.inventoryAction === 'string'
    && INVENTORY_ACTION_SET.has(rawInspection.inventoryAction)
      ? (rawInspection.inventoryAction as ClaimInspectionInventoryAction)
      : 'no_inventory'

  const inventoryReflectedAt =
    typeof rawInspection.inventoryReflectedAt === 'string'
    && rawInspection.inventoryReflectedAt.trim()
      ? rawInspection.inventoryReflectedAt.trim()
      : null

  const inventoryReflectionSummary = parseInventoryReflectionSummary(
    rawInspection.inventoryReflectionSummary,
  )

  const reshipDeduction = parseReshipDeductionRecord(rawInspection.reshipDeduction)

  const inspectedAt =
    typeof rawInspection.inspectedAt === 'string' && rawInspection.inspectedAt.trim()
      ? rawInspection.inspectedAt.trim()
      : null

  const inspectedBy =
    typeof rawInspection.inspectedBy === 'string' && rawInspection.inspectedBy.trim()
      ? rawInspection.inspectedBy.trim()
      : null

  return {
    status,
    verdict,
    faultParty,
    memo,
    photos,
    inventoryAction,
    inventoryReflectedAt,
    inventoryReflectionSummary,
    reshipDeduction,
    inspectedAt,
    inspectedBy,
  }
}

export function isClaimInspectionDone(rawData: unknown): boolean {
  return extractClaimInspectionFromRawData(rawData)?.status === 'done'
}

export function requiresInspectionForCompletion(
  claimType: string | null | undefined,
  targetStatus: string | null | undefined,
): boolean {
  return targetStatus === 'completed' && (claimType === 'return' || claimType === 'exchange')
}

export function validateClaimInspectionInput(
  body: unknown,
): { ok: true; value: ValidatedClaimInspectionInput } | { ok: false; error: string } {
  if (!isPlainRecord(body)) {
    return { ok: false, error: '검수 입력 형식이 올바르지 않습니다.' }
  }

  const verdict = typeof body.verdict === 'string' ? body.verdict.trim() : ''
  if (!VERDICT_SET.has(verdict)) {
    return { ok: false, error: '유효한 검수 판정을 선택해주세요.' }
  }

  const faultParty = typeof body.faultParty === 'string' ? body.faultParty.trim() : ''
  if (!FAULT_PARTY_SET.has(faultParty)) {
    return { ok: false, error: '유효한 귀책 구분을 선택해주세요.' }
  }

  const rawMemo = body.memo === undefined || body.memo === null ? '' : body.memo
  if (typeof rawMemo !== 'string') {
    return { ok: false, error: '검수 메모는 문자열이어야 합니다.' }
  }
  const memo = rawMemo.trim()
  if (memo.length > MAX_CLAIM_MEMO_LENGTH) {
    return {
      ok: false,
      error: `검수 메모는 최대 ${MAX_CLAIM_MEMO_LENGTH}자까지 입력할 수 있습니다.`,
    }
  }

  const photoValidation = validateAndNormalizeClaimImages(body.photos ?? [])
  if (!photoValidation.ok) {
    return { ok: false, error: photoValidation.error }
  }

  const rawInventoryAction =
    typeof body.inventoryAction === 'string' && body.inventoryAction.trim()
      ? body.inventoryAction.trim()
      : 'no_inventory'
  if (!INVENTORY_ACTION_SET.has(rawInventoryAction)) {
    return { ok: false, error: '유효한 재고 처리 방식을 선택해주세요.' }
  }

  const warehouseZone =
    typeof body.warehouseZone === 'string' && body.warehouseZone.trim()
      ? body.warehouseZone.trim()
      : null

  const quantities: ClaimInspectionQuantityInput[] = []
  if (body.quantities !== undefined && body.quantities !== null) {
    if (!Array.isArray(body.quantities)) {
      return { ok: false, error: '재고 반영 수량 목록 형식이 올바르지 않습니다.' }
    }
    for (const entry of body.quantities) {
      if (!isPlainRecord(entry)) {
        return { ok: false, error: '재고 반영 수량 항목 형식이 올바르지 않습니다.' }
      }
      const sku = typeof entry.sku === 'string' ? entry.sku.trim() : ''
      const availableQuantity = Number(entry.availableQuantity ?? 0)
      const defectiveQuantity = Number(entry.defectiveQuantity ?? 0)
      const itemWarehouseZone =
        typeof entry.warehouseZone === 'string' && entry.warehouseZone.trim()
          ? entry.warehouseZone.trim()
          : warehouseZone
      if (
        !sku
        || !Number.isInteger(availableQuantity)
        || !Number.isInteger(defectiveQuantity)
        || availableQuantity < 0
        || defectiveQuantity < 0
      ) {
        return { ok: false, error: '재고 반영 SKU 및 수량은 0 이상의 정수여야 합니다.' }
      }
      quantities.push({
        sku,
        warehouseZone: itemWarehouseZone,
        availableQuantity,
        defectiveQuantity,
      })
    }
  }

  let reshipDeduction: ClaimInspectionReshipDeductionInput | null = null
  if (body.reshipDeduction !== undefined && body.reshipDeduction !== null) {
    if (!isPlainRecord(body.reshipDeduction)) {
      return { ok: false, error: '재발송 출고 차감 입력 형식이 올바르지 않습니다.' }
    }
    if (body.reshipDeduction.enabled === true) {
      const reshipWarehouseZone =
        typeof body.reshipDeduction.warehouseZone === 'string' && body.reshipDeduction.warehouseZone.trim()
          ? body.reshipDeduction.warehouseZone.trim()
          : '1창고'
      const rawTracking = body.reshipDeduction.trackingNumber
      if (rawTracking !== undefined && rawTracking !== null && typeof rawTracking !== 'string') {
        return { ok: false, error: '재발송 송장번호는 문자열이어야 합니다.' }
      }
      const trackingNumber = typeof rawTracking === 'string' && rawTracking.trim()
        ? rawTracking.trim()
        : null
      if (trackingNumber && trackingNumber.length > 100) {
        return { ok: false, error: '재발송 송장번호는 최대 100자까지 입력할 수 있습니다.' }
      }

      if (!Array.isArray(body.reshipDeduction.items) || body.reshipDeduction.items.length === 0) {
        return { ok: false, error: '재발송 출고 차감할 SKU와 1 이상의 수량을 입력해주세요.' }
      }

      const mergedItems = new Map<string, number>()
      for (const entry of body.reshipDeduction.items) {
        if (!isPlainRecord(entry)) {
          return { ok: false, error: '재발송 출고 차감 품목 형식이 올바르지 않습니다.' }
        }
        const sku = typeof entry.sku === 'string' ? entry.sku.trim() : ''
        const quantity = Number(entry.quantity)
        if (!sku || !Number.isInteger(quantity) || quantity <= 0) {
          return { ok: false, error: '재발송 출고 차감 SKU와 수량(1 이상의 정수)을 올바르게 입력해주세요.' }
        }
        mergedItems.set(sku, (mergedItems.get(sku) ?? 0) + quantity)
      }

      reshipDeduction = {
        enabled: true,
        warehouseZone: reshipWarehouseZone,
        trackingNumber,
        items: Array.from(mergedItems.entries()).map(([sku, quantity]) => ({ sku, quantity })),
      }
    }
  }

  return {
    ok: true,
    value: {
      verdict: verdict as ClaimInspectionVerdict,
      faultParty: faultParty as ClaimInspectionFaultParty,
      memo,
      photos: photoValidation.urls,
      inventoryAction: rawInventoryAction as ClaimInspectionInventoryAction,
      warehouseZone,
      quantities,
      reshipDeduction,
    },
  }
}
