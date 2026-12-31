/**
 * Types, constants, Korean business-day helpers, and formatting utilities
 * for the redesigned Settlement Calendar (0088).
 */

export type SettlementRecordType = 'actual' | 'projected' | 'manual'
export type SettlementApplicationStatus = 'not_required' | 'pending' | 'applied'
export type SettlementInvoiceStatus = 'pending' | 'issued' | 'auto' | 'not_required'
export type SettlementDepositStatus = 'pending' | 'confirmed' | 'delayed' | 'cancelled'

export type SettlementPayoutScheduleType =
  | 'monthly_fixed'
  | 'monthly_fixed_prev_biz'
  | 'monthly_fixed_next_biz'
  | 'monthly_business_day'
  | 'first_wednesday_after_day'
  | 'month_end_prev_biz'
  | 'weekly'
  | 'biweekly'
  | 'split_monthly'
  | 'on_request'
  | 'after_invoice'

export interface SettlementPlatformRuleDto {
  id: string
  externalKey: string | null
  platformCode: string
  platformName: string
  aliases: string[]
  adminUrl: string | null
  payoutBasis: string | null
  businessRegNo: string | null
  requiresApplication: boolean
  applicationNote: string | null
  invoiceMethod: string
  requiresManualInvoice: boolean
  payoutScheduleType: string
  payoutDay: number | null
  payoutDelayDays: number
  commissionRate: number | null
  channelGroup: string | null
  sortOrder: number
  isActive: boolean
  source: string
  metadata: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

export interface SettlementPlatformRuleInput {
  externalKey?: string | null
  platformCode: string
  platformName: string
  aliases?: string[]
  adminUrl?: string | null
  payoutBasis?: string | null
  businessRegNo?: string | null
  requiresApplication?: boolean
  applicationNote?: string | null
  invoiceMethod?: string
  requiresManualInvoice?: boolean
  payoutScheduleType?: string
  payoutDay?: number | null
  payoutDelayDays?: number
  commissionRate?: number | null
  channelGroup?: string | null
  sortOrder?: number
  isActive?: boolean
  source?: string
  metadata?: Record<string, unknown>
}

export interface SettlementCalendarEntryDto {
  id: string
  externalKey: string | null
  platformCode: string
  platformName: string
  rawLabel: string | null
  sourceMonth: string | null
  payoutDate: string
  recordType: SettlementRecordType
  expectedAmount: number
  actualAmount: number | null
  effectiveAmount: number
  requiresApplication: boolean
  applicationStatus: SettlementApplicationStatus
  invoiceMethod: string
  requiresManualInvoice: boolean
  invoiceStatus: SettlementInvoiceStatus
  depositStatus: SettlementDepositStatus
  needsAction: boolean
  depositConfirmedAt: string | null
  invoiceIssuedAt: string | null
  adminUrl: string | null
  payoutBasis: string | null
  source: string
  memo: string | null
  metadata: Record<string, unknown>
  createdBy: string | null
  createdAt: string
  updatedAt: string
}

export interface SettlementCalendarEntryInput {
  externalKey?: string | null
  platformCode: string
  platformName: string
  rawLabel?: string | null
  sourceMonth?: string | null
  payoutDate: string
  recordType?: SettlementRecordType
  expectedAmount: number
  actualAmount?: number | null
  requiresApplication?: boolean
  applicationStatus?: SettlementApplicationStatus
  invoiceMethod?: string
  invoiceStatus?: SettlementInvoiceStatus
  depositStatus?: SettlementDepositStatus
  adminUrl?: string | null
  source?: string
  memo?: string | null
  metadata?: Record<string, unknown>
  createdBy?: string | null
}

export interface SettlementCalendarSummary {
  month: string
  totalAmountKrw: number
  actualAmountKrw: number
  projectedAmountKrw: number
  manualAmountKrw: number
  totalCount: number
  actualCount: number
  projectedCount: number
  manualCount: number
  thisWeekAmountKrw: number
  thisWeekCount: number
  thisWeekRange: { start: string; end: string }
  actionRequiredCount: number
  actionRequiredAmountKrw: number
  confirmedAmountKrw: number
  confirmedCount: number
  unconfirmedAmountKrw: number
  unconfirmedCount: number
  confirmationRate: number
}

export interface SettlementCalendarPageData {
  month: string
  todayYmd: string
  entries: SettlementCalendarEntryDto[]
  rules: SettlementPlatformRuleDto[]
  summary: SettlementCalendarSummary
  availableMonths: string[]
}

export const MANUAL_INVOICE_METHODS = new Set([
  '위하고',
  '홈택스',
  '팝빌',
  '자체시스템',
  '텍스빌',
  '정산요청',
  '직접발행',
])

export function isManualInvoiceMethod(method: string | null | undefined): boolean {
  const normalized = (method ?? '').trim()
  if (!normalized || normalized === '자동발행' || normalized === '불필요') return false
  return MANUAL_INVOICE_METHODS.has(normalized) || !normalized.includes('자동')
}

export function isValidYearMonth(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
}

export function isValidYmd(value: string): boolean {
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

export function getKstTodayYmd(now: Date = new Date()): string {
  const kstMs = now.getTime() + 9 * 60 * 60 * 1000
  return new Date(kstMs).toISOString().slice(0, 10)
}

export function getKstCurrentMonth(now: Date = new Date()): string {
  return getKstTodayYmd(now).slice(0, 7)
}

export function shiftYearMonth(ym: string, deltaMonths: number): string {
  const [y, m] = ym.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1 + deltaMonths, 1))
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`
}

export function getMonthDateBounds(ym: string): { start: string; end: string; lastDay: number } {
  if (!isValidYearMonth(ym)) {
    throw new Error(`유효하지 않은 월 형식입니다: ${ym}`)
  }
  const [y, m] = ym.split('-').map(Number)
  const start = `${y}-${String(m).padStart(2, '0')}-01`
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const end = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
  return { start, end, lastDay }
}

/**
 * Korean public holidays (2026~2027) for accurate settlement payout business-day shifts.
 */
export const KR_PUBLIC_HOLIDAYS = new Set<string>([
  // 2026
  '2026-01-01',
  '2026-02-16', '2026-02-17', '2026-02-18',
  '2026-03-01', '2026-03-02',
  '2026-05-05', '2026-05-24', '2026-05-25',
  '2026-06-06',
  '2026-08-15', '2026-08-17',
  '2026-09-24', '2026-09-25', '2026-09-26',
  '2026-10-03', '2026-10-05', '2026-10-09',
  '2026-12-25',
  // 2027
  '2027-01-01',
  '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09',
  '2027-03-01',
  '2027-05-05', '2027-05-13',
  '2027-06-06',
  '2027-08-15', '2027-08-16',
  '2027-09-14', '2027-09-15', '2027-09-16',
  '2027-10-03', '2027-10-04', '2027-10-09', '2027-10-11',
  '2027-12-25',
])

export function formatUtcYmd(dt: Date): string {
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
}

export function isKoreanBusinessDay(ymd: string): boolean {
  const [y, m, d] = ymd.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  const dow = dt.getUTCDay()
  if (dow === 0 || dow === 6) return false
  return !KR_PUBLIC_HOLIDAYS.has(ymd)
}

export function shiftToBusinessDay(ymd: string, direction: 'prev' | 'next'): string {
  const [y, m, d] = ymd.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  const step = direction === 'prev' ? -1 : 1
  for (let i = 0; i < 15; i++) {
    const candidate = formatUtcYmd(dt)
    if (isKoreanBusinessDay(candidate)) return candidate
    dt.setUTCDate(dt.getUTCDate() + step)
  }
  return ymd
}

export function nthBusinessDayOfMonth(ym: string, nth: number): string {
  const [y, m] = ym.split('-').map(Number)
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate()
  let count = 0
  for (let day = 1; day <= lastDay; day++) {
    const ymd = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    if (isKoreanBusinessDay(ymd)) {
      count += 1
      if (count === nth) return ymd
    }
  }
  return shiftToBusinessDay(`${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`, 'prev')
}

export function lastBusinessDayOfMonth(ym: string): string {
  const { end } = getMonthDateBounds(ym)
  return shiftToBusinessDay(end, 'prev')
}

export function firstWeekdayAfterDay(ym: string, afterDay: number, targetDow: number): string {
  const [y, m] = ym.split('-').map(Number)
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate()
  for (let day = Math.min(afterDay + 1, lastDay); day <= lastDay; day++) {
    const dt = new Date(Date.UTC(y, m - 1, day))
    if (dt.getUTCDay() === targetDow) {
      const ymd = formatUtcYmd(dt)
      return isKoreanBusinessDay(ymd) ? ymd : shiftToBusinessDay(ymd, 'next')
    }
  }
  return shiftToBusinessDay(`${y}-${String(m).padStart(2, '0')}-${String(Math.min(afterDay + 2, lastDay)).padStart(2, '0')}`, 'next')
}

export function entryNeedsManualAction(entry: {
  requiresApplication: boolean
  applicationStatus: string
  invoiceMethod: string
  invoiceStatus: string
  depositStatus: string
}): boolean {
  if (entry.depositStatus === 'cancelled') return false
  const needsApp = entry.requiresApplication && entry.applicationStatus === 'pending'
  const needsInv = isManualInvoiceMethod(entry.invoiceMethod) && entry.invoiceStatus === 'pending'
  return needsApp || needsInv
}

export function computeWeekRange(anchorYmd: string): { start: string; end: string } {
  const [y, m, d] = anchorYmd.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  const mondayOffset = (dt.getUTCDay() + 6) % 7
  const startDt = new Date(dt)
  startDt.setUTCDate(dt.getUTCDate() - mondayOffset)
  const endDt = new Date(startDt)
  endDt.setUTCDate(startDt.getUTCDate() + 6)
  return { start: formatUtcYmd(startDt), end: formatUtcYmd(endDt) }
}

export function computeSettlementSummary(
  month: string,
  entries: SettlementCalendarEntryDto[],
  todayYmd: string,
): SettlementCalendarSummary {
  let totalAmountKrw = 0
  let actualAmountKrw = 0
  let projectedAmountKrw = 0
  let manualAmountKrw = 0
  let totalCount = 0
  let actualCount = 0
  let projectedCount = 0
  let manualCount = 0
  let actionRequiredCount = 0
  let actionRequiredAmountKrw = 0
  let confirmedAmountKrw = 0
  let confirmedCount = 0
  let unconfirmedAmountKrw = 0
  let unconfirmedCount = 0

  const isViewingTodayMonth = todayYmd.startsWith(`${month}-`)
  const weekAnchor = isViewingTodayMonth ? todayYmd : `${month}-01`
  const thisWeekRange = computeWeekRange(weekAnchor)
  let thisWeekAmountKrw = 0
  let thisWeekCount = 0

  for (const entry of entries) {
    if (entry.depositStatus === 'cancelled') continue
    const amt = entry.effectiveAmount
    totalAmountKrw += amt
    totalCount += 1

    if (entry.recordType === 'actual') {
      actualAmountKrw += amt
      actualCount += 1
    } else if (entry.recordType === 'projected') {
      projectedAmountKrw += amt
      projectedCount += 1
    } else {
      manualAmountKrw += amt
      manualCount += 1
    }

    if (entry.payoutDate >= thisWeekRange.start && entry.payoutDate <= thisWeekRange.end) {
      thisWeekAmountKrw += amt
      thisWeekCount += 1
    }

    if (entry.needsAction) {
      actionRequiredCount += 1
      actionRequiredAmountKrw += amt
    }

    if (entry.depositStatus === 'confirmed') {
      confirmedAmountKrw += amt
      confirmedCount += 1
    } else {
      unconfirmedAmountKrw += amt
      unconfirmedCount += 1
    }
  }

  const confirmationRate =
    totalAmountKrw > 0 ? Math.max(0, Math.min(100, Math.round((confirmedAmountKrw / totalAmountKrw) * 1000) / 10)) : 0

  return {
    month,
    totalAmountKrw: Math.round(totalAmountKrw),
    actualAmountKrw: Math.round(actualAmountKrw),
    projectedAmountKrw: Math.round(projectedAmountKrw),
    manualAmountKrw: Math.round(manualAmountKrw),
    totalCount,
    actualCount,
    projectedCount,
    manualCount,
    thisWeekAmountKrw: Math.round(thisWeekAmountKrw),
    thisWeekCount,
    thisWeekRange,
    actionRequiredCount,
    actionRequiredAmountKrw: Math.round(actionRequiredAmountKrw),
    confirmedAmountKrw: Math.round(confirmedAmountKrw),
    confirmedCount,
    unconfirmedAmountKrw: Math.round(unconfirmedAmountKrw),
    unconfirmedCount,
    confirmationRate,
  }
}

export function formatKrwFull(amount: number): string {
  const rounded = Math.round(amount)
  return `${rounded.toLocaleString('ko-KR')}원`
}

export function formatKrwCompact(amount: number): string {
  const rounded = Math.round(amount)
  const abs = Math.abs(rounded)
  const sign = rounded < 0 ? '-' : ''
  if (abs >= 100_000_000) {
    return `${sign}${(abs / 100_000_000).toFixed(2).replace(/\.00$/, '')}억`
  }
  if (abs >= 10_000) {
    const man = abs / 10_000
    const formatted = man >= 100 ? Math.round(man).toLocaleString('ko-KR') : man.toFixed(1).replace(/\.0$/, '')
    return `${sign}${formatted}만원`
  }
  return `${sign}${abs.toLocaleString('ko-KR')}원`
}

export function normalizeRecordType(raw: unknown): SettlementRecordType {
  const val = String(raw ?? '').trim().toLowerCase()
  if (val === 'projected' || val === '예상' || val === '예상정산') return 'projected'
  if (val === 'manual' || val === '수동') return 'manual'
  return 'actual'
}

export function normalizeDepositStatus(raw: unknown): SettlementDepositStatus {
  const val = String(raw ?? '').trim().toLowerCase()
  if (val === 'confirmed' || val === '입금완료' || val === '완료' || val === '확인완료') return 'confirmed'
  if (val === 'delayed' || val === '지연') return 'delayed'
  if (val === 'cancelled' || val === '취소') return 'cancelled'
  return 'pending'
}

export function normalizeInvoiceStatus(
  raw: unknown,
  invoiceMethod?: string | null,
): SettlementInvoiceStatus {
  const val = String(raw ?? '').trim().toLowerCase()
  if (val === 'issued' || val === '발행완료' || val === '완료') return 'issued'
  if (val === 'auto' || val === '자동발행') return 'auto'
  if (val === 'not_required' || val === '불필요' || val === '미대상') return 'not_required'
  if (val === 'pending' || val === '미발행' || val === '선택안함' || val === '') {
    return !isManualInvoiceMethod(invoiceMethod) && val === '' ? 'auto' : 'pending'
  }
  return 'pending'
}

export function normalizeApplicationStatus(
  raw: unknown,
  requiresApplication: boolean,
): SettlementApplicationStatus {
  const val = String(raw ?? '').trim().toLowerCase()
  if (val === 'applied' || val === '신청완료' || val === '완료') return 'applied'
  if (val === 'pending' || val === '미신청' || val === '대기') return 'pending'
  if (val === 'not_required' || val === '불필요') return 'not_required'
  return requiresApplication ? 'pending' : 'not_required'
}
