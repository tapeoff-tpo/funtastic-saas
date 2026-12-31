export interface QuarantinePartCertification {
  receiptNo: string
  materialColor: string
  approvedAt: string | null
  randomRcno: string | null
  expiresAt: string | null
  status: string
  is100kg: boolean
  isExtendedByRandom?: boolean
}

export interface QuarantineManufacturerView {
  id: string
  manufacturerCode: string
  manufacturerNameEn: string
  country: string
  category: string
  firstRegisteredAt: string | null
  lastRenewedAt: string | null
  latestCivilAppNo: string | null
  expiresAt: string | null
  daysRemaining: number | null
  status: string
  totalDeclarations: number
  declarations2026: number
  linkedSkuCount: number
  notes: string | null
  updatedAt: string
}

export interface QuarantineCertificationView {
  id: string
  receiptNo: string
  approvalNo: string | null
  inspectionType: string
  manufacturerCode: string | null
  manufacturerNameEn: string | null
  productNameEn: string | null
  productNameKo: string | null
  materialColorGroup: string | null
  hskCode: string | null
  netWeightKg: number | null
  is100kgQualified: boolean
  receiptDate: string | null
  approvedAt: string | null
  initialExpiresAt: string | null
  randomInspectionRcno: string | null
  randomApprovedAt: string | null
  allRandomHits: string[]
  effectiveExpiresAt: string | null
  daysRemaining: number | null
  status: string
  isExtendedByRandom: boolean
  customsReuseCount: number
  lastUsedAt: string | null
  linkedSkuCount: number
  linkedSkus: string[]
  notes: string | null
  updatedAt: string
}

export interface QuarantineSkuMappingView {
  id: string
  productId: string | null
  sourceSheet: string
  rowNo: number
  sku: string
  productName: string
  optionSpec: string | null
  quarantineType: string
  rawTargetFlag: string | null
  materials: string | null
  colors: string | null
  manufacturerCode: string | null
  manufacturerNameEn: string | null
  manufacturerExpiresAt: string | null
  manufacturerDaysRemaining: number | null
  manufacturerStatus: string | null
  certReceiptNos: string[]
  partCertifications: QuarantinePartCertification[]
  earliestCertExpiresAt: string | null
  earliestCertDaysRemaining: number | null
  hasRandomExtension: boolean
  legacy100kgText: string | null
  legacyExpiryText: string | null
  customsPhotoAndSpecialNotes: string | null
  hasSpecialPhotoNote: boolean
  isDiscontinued: boolean
  overallClearanceStatus: string
  updatedAt: string
}

export interface QuarantineProhibitedItemView {
  id: string
  lineNo: number
  sku: string
  productName: string
  optionSpec: string | null
  quarantineFlag: string | null
  banReason: string | null
  materials: string | null
  decision: string | null
  statusNote: string | null
  updatedAt: string
}

export interface QuarantineUnipassItemView {
  id: string
  reqRqstDt: string | null
  prcsDttm: string | null
  orgCd: string | null
  orgNm: string | null
  formNm: string | null
  reqRqstNo: string
  acapNo: string
  apreNo: string
  hsk: string | null
  prnm: string | null
  blNo: string | null
  status: string | null
  factory: string | null
  updatedAt: string
}

export interface QuarantineUrgentManufacturerHighlight {
  manufacturerCode: string
  manufacturerNameEn: string
  expiresAt: string | null
  daysRemaining: number | null
  status: string
  linkedSkuCount: number
  notes: string | null
}

export interface QuarantineSummary {
  asOfDateKst: string
  manufacturersTotal: number
  manufacturersExpiredCount: number
  manufacturersExpiringSoonCount: number
  manufacturersRenewalWindowCount: number
  manufacturersAlertCount: number
  urgentManufacturers: QuarantineUrgentManufacturerHighlight[]
  certificationsTotal: number
  certificationsExpiredCount: number
  certificationsExpiringSoonCount: number
  certificationsRenewalWindowCount: number
  certificationsAlertCount: number
  randomExtendedCertCount: number
  skuMappingsTotal: number
  uniqueSkuCount: number
  multiPartSkuCount: number
  skuValidCount: number
  skuExpiringSoonCount: number
  skuCertExpiredCount: number
  skuMissingCertCount: number
  skuManufacturerExpiredCount: number
  skuAttentionRequiredCount: number
  skuPlantCount: number
  skuKcCount: number
  skuDiscontinuedCount: number
  skuRandomExtendedCount: number
  skuSpecialPhotoNoteCount: number
  prohibitedItemsTotal: number
  nonMfdsUnipassTotal: number
}

export interface QuarantineOverviewData {
  summary: QuarantineSummary
  manufacturers: QuarantineManufacturerView[]
  certifications: QuarantineCertificationView[]
  skuMappings: QuarantineSkuMappingView[]
  prohibitedItems: QuarantineProhibitedItemView[]
  nonMfdsUnipassCerts: QuarantineUnipassItemView[]
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** Returns current calendar date in Asia/Seoul (KST) as YYYY-MM-DD. */
export function getKstTodayYmd(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const year = parts.find((p) => p.type === 'year')?.value ?? '2026'
  const month = parts.find((p) => p.type === 'month')?.value ?? '01'
  const day = parts.find((p) => p.type === 'day')?.value ?? '01'
  return `${year}-${month}-${day}`
}

export function normalizeDateYmd(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (ISO_DATE_RE.test(trimmed)) return trimmed
  const slashMatch = trimmed.match(/^(\d{4})[./](\d{1,2})[./](\d{1,2})$/)
  if (slashMatch) {
    const [, y, m, d] = slashMatch
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`
  }
  const isoPrefix = trimmed.match(/^(\d{4}-\d{2}-\d{2})T/)
  if (isoPrefix) return isoPrefix[1]
  return null
}

/** Adds calendar years to YYYY-MM-DD, safely clamping Feb 29 -> Feb 28 on non-leap target years. */
export function addYearsYmd(ymd: string | null | undefined, years: number): string | null {
  const normalized = normalizeDateYmd(ymd)
  if (!normalized) return null
  const [y, m, d] = normalized.split('-').map(Number)
  const targetYear = y + years
  const check = new Date(Date.UTC(targetYear, m - 1, d))
  if (check.getUTCMonth() !== m - 1) {
    // Leap-day overflow (e.g. 2024-02-29 + 5y -> 2029-02-28)
    return `${String(targetYear).padStart(4, '0')}-02-28`
  }
  return `${String(targetYear).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

export function computeDaysRemaining(expiresAt: string | null | undefined, todayYmd?: string): number | null {
  const exp = normalizeDateYmd(expiresAt)
  if (!exp) return null
  const today = normalizeDateYmd(todayYmd) ?? getKstTodayYmd()
  const expMs = Date.parse(`${exp}T00:00:00Z`)
  const todayMs = Date.parse(`${today}T00:00:00Z`)
  if (!Number.isFinite(expMs) || !Number.isFinite(todayMs)) return null
  return Math.round((expMs - todayMs) / 86_400_000)
}

export function formatDDay(daysRemaining: number | null | undefined): string {
  if (daysRemaining === null || daysRemaining === undefined || !Number.isFinite(daysRemaining)) {
    return '-'
  }
  if (daysRemaining > 0) return `D-${daysRemaining}`
  if (daysRemaining === 0) return 'D-Day'
  return `D+${Math.abs(daysRemaining)}`
}

export const MANUFACTURER_RENEWAL_ALERT_DAYS = 30

export function computeManufacturerExpiryStatus(
  expiresAt: string | null | undefined,
  fallbackStatus: string | null | undefined,
  todayYmd?: string,
): { daysRemaining: number | null; status: string } {
  const daysRemaining = computeDaysRemaining(expiresAt, todayYmd)
  if (daysRemaining === null) {
    const cleanFallback = typeof fallbackStatus === 'string' && fallbackStatus.trim()
      ? fallbackStatus.trim()
      : '미지정'
    return { daysRemaining: null, status: cleanFallback }
  }
  if (daysRemaining < 0) return { daysRemaining, status: '만료' }
  if (daysRemaining <= MANUFACTURER_RENEWAL_ALERT_DAYS) {
    return { daysRemaining, status: '갱신필요(30일내)' }
  }
  return { daysRemaining, status: '유효' }
}

export function isManufacturerRenewalDue(
  status: string | null | undefined,
  daysRemaining?: number | null,
): boolean {
  if (daysRemaining !== null && daysRemaining !== undefined && Number.isFinite(daysRemaining)) {
    return daysRemaining >= 0 && daysRemaining <= MANUFACTURER_RENEWAL_ALERT_DAYS
  }
  return status === '갱신필요(30일내)' || status === '즉시갱신필수(30일내)'
}

export function computeExpiryStatus(
  expiresAt: string | null | undefined,
  fallbackStatus: string | null | undefined,
  todayYmd?: string,
): { daysRemaining: number | null; status: string } {
  const daysRemaining = computeDaysRemaining(expiresAt, todayYmd)
  if (daysRemaining === null) {
    const cleanFallback = typeof fallbackStatus === 'string' && fallbackStatus.trim()
      ? fallbackStatus.trim()
      : '미지정'
    return { daysRemaining: null, status: cleanFallback }
  }
  if (daysRemaining < 0) return { daysRemaining, status: '만료' }
  if (daysRemaining <= 90) return { daysRemaining, status: '만료임박(90일내)' }
  if (daysRemaining <= 180) return { daysRemaining, status: '갱신예정(180일내)' }
  return { daysRemaining, status: '유효' }
}

/**
 * MFDS utensil/container +5 year rule:
 * - Initial expiry is approvedAt + 5 years.
 * - If randomApprovedAt exists and randomApprovedAt + 5 years > initialExpiresAt (or initial is absent),
 *   effectiveExpiresAt is automatically extended to randomApprovedAt + 5 years (isExtendedByRandom = true).
 */
export function computeCertificationDates(input: {
  approvedAt?: string | null
  initialExpiresAt?: string | null
  randomApprovedAt?: string | null
  effectiveExpiresAt?: string | null
  todayYmd?: string
}): {
  approvedAt: string | null
  initialExpiresAt: string | null
  randomApprovedAt: string | null
  effectiveExpiresAt: string | null
  isExtendedByRandom: boolean
  daysRemaining: number | null
  status: string
} {
  const approvedAt = normalizeDateYmd(input.approvedAt)
  const initialExpiresAt = approvedAt
    ? addYearsYmd(approvedAt, 5)
    : normalizeDateYmd(input.initialExpiresAt)
  const randomApprovedAt = normalizeDateYmd(input.randomApprovedAt)
  const randomExpiresAt = randomApprovedAt ? addYearsYmd(randomApprovedAt, 5) : null

  const isExtendedByRandom = Boolean(
    randomExpiresAt && (!initialExpiresAt || randomExpiresAt > initialExpiresAt),
  )
  const effectiveExpiresAt = isExtendedByRandom
    ? randomExpiresAt
    : (initialExpiresAt ?? normalizeDateYmd(input.effectiveExpiresAt))

  const { daysRemaining, status } = computeExpiryStatus(effectiveExpiresAt, '확인필요', input.todayYmd)
  return {
    approvedAt,
    initialExpiresAt,
    randomApprovedAt,
    effectiveExpiresAt,
    isExtendedByRandom,
    daysRemaining,
    status,
  }
}

export function computeOverallClearanceStatus(input: {
  isDiscontinued: boolean
  quarantineType: string
  manufacturerStatus: string | null
  certReceiptNos: string[]
  partCertifications: QuarantinePartCertification[]
  earliestCertExpiresAt: string | null
  todayYmd?: string
}): string {
  if (input.isDiscontinued) return '단종'
  if (input.quarantineType === '식물검역') return '식물검역'
  if (input.quarantineType === 'KC인증/안전확인') return 'KC인증/안전확인'

  if (input.manufacturerStatus === '만료') {
    return '제조업소만료(수입불가)'
  }

  if (input.partCertifications.length === 0 && input.certReceiptNos.length === 0) {
    return '실적번호미기재(확인필요)'
  }

  const hasExpiredPart = input.partCertifications.some((part) => part.status === '만료')
  const earliestDays = computeDaysRemaining(input.earliestCertExpiresAt, input.todayYmd)
  if (hasExpiredPart || (input.partCertifications.length === 0 && earliestDays !== null && earliestDays < 0)) {
    return '실적만료(신규정밀필요)'
  }

  const hasExpiringSoonPart = input.partCertifications.some((part) => part.status === '만료임박(90일내)')
  if (
    input.manufacturerStatus === '갱신필요(30일내)'
    || input.manufacturerStatus === '만료임박(90일내)'
    || hasExpiringSoonPart
    || (input.partCertifications.length === 0 && earliestDays !== null && earliestDays <= 90)
  ) {
    return '만료임박(90일내갱신)'
  }

  return '통관가능(유효)'
}

export function hasSpecialCustomsPhotoNote(note: string | null | undefined): boolean {
  if (!note) return false
  const trimmed = note.trim()
  if (!trimmed) return false
  return trimmed !== '-'
}

export function isAttentionRequiredClearanceStatus(status: string | null | undefined): boolean {
  return (
    status === '만료임박(90일내갱신)'
    || status === '실적만료(신규정밀필요)'
    || status === '실적번호미기재(확인필요)'
    || status === '제조업소만료(수입불가)'
  )
}
