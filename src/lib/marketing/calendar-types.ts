/**
 * Pure domain types, channel/status normalization, KPI summarization,
 * and calendar month-grid layout helpers for `/marketing/calendar`.
 */

export type MarketingChannelCode =
  | 'naver'
  | 'zigzag'
  | 'ssg'
  | 'esm'
  | 'domeggook'
  | 'ably'
  | 'coupang'
  | 'toss'
  | 'ohouse'
  | 'kakao'
  | 'multi'
  | 'other'

export type MarketingEventStatus =
  | 'applied_pending'
  | 'applied'
  | 'completed'
  | 'active'
  | 'scheduled'
  | 'ended'
  | 'cancelled'

export interface MarketingCalendarEventDto {
  id: string
  externalKey: string | null
  title: string
  channel: string
  channelCode: string
  eventType: string
  startDate: string // YYYY-MM-DD
  endDate: string // YYYY-MM-DD
  status: string
  statusLabel: string
  sellerBurdenText: string | null
  marginGuardrailText: string | null
  participatingSkuCount: number | null
  participatingSkusSummary: string | null
  externalEventId: string | null
  description: string | null
  metadata: Record<string, unknown>
  createdBy: string | null
  createdAt: string
  updatedAt: string
}

export interface MarketingCalendarSummary {
  totalCount: number
  activeOrAppliedCount: number
  appliedPendingCount: number
  appliedCount: number
  completedCount: number
  activeCount: number
  scheduledCount: number
  endedCount: number
  cancelledCount: number
  freeSupportCount: number
  januaryPromoCount: number
  marginGuardrail35Count: number
  totalParticipatingSkuCount: number
}

export interface ChannelStyleSpec {
  code: MarketingChannelCode
  label: string
  shortLabel: string
  badgeClass: string
  barClass: string
  dotClass: string
  borderClass: string
}

export const CHANNEL_STYLES: Record<MarketingChannelCode, ChannelStyleSpec> = {
  naver: {
    code: 'naver',
    label: '네이버',
    shortLabel: '네이버',
    badgeClass: 'bg-emerald-100 text-emerald-900 border-emerald-300',
    barClass: 'bg-emerald-600 text-white hover:bg-emerald-700',
    dotClass: 'bg-emerald-500',
    borderClass: 'border-l-emerald-500',
  },
  zigzag: {
    code: 'zigzag',
    label: '지그재그',
    shortLabel: '지그재그',
    badgeClass: 'bg-pink-100 text-pink-900 border-pink-300',
    barClass: 'bg-pink-600 text-white hover:bg-pink-700',
    dotClass: 'bg-pink-500',
    borderClass: 'border-l-pink-500',
  },
  ssg: {
    code: 'ssg',
    label: 'SSG.COM',
    shortLabel: 'SSG',
    badgeClass: 'bg-amber-100 text-amber-900 border-amber-300',
    barClass: 'bg-amber-500 text-slate-950 hover:bg-amber-600',
    dotClass: 'bg-amber-500',
    borderClass: 'border-l-amber-500',
  },
  esm: {
    code: 'esm',
    label: 'ESM(지마켓·옥션)',
    shortLabel: 'ESM',
    badgeClass: 'bg-blue-100 text-blue-900 border-blue-300',
    barClass: 'bg-blue-600 text-white hover:bg-blue-700',
    dotClass: 'bg-blue-500',
    borderClass: 'border-l-blue-500',
  },
  domeggook: {
    code: 'domeggook',
    label: '도매꾹',
    shortLabel: '도매꾹',
    badgeClass: 'bg-orange-100 text-orange-900 border-orange-300',
    barClass: 'bg-orange-500 text-white hover:bg-orange-600',
    dotClass: 'bg-orange-500',
    borderClass: 'border-l-orange-500',
  },
  ably: {
    code: 'ably',
    label: '에이블리',
    shortLabel: '에이블리',
    badgeClass: 'bg-rose-100 text-rose-900 border-rose-300',
    barClass: 'bg-rose-600 text-white hover:bg-rose-700',
    dotClass: 'bg-rose-500',
    borderClass: 'border-l-rose-500',
  },
  coupang: {
    code: 'coupang',
    label: '쿠팡',
    shortLabel: '쿠팡',
    badgeClass: 'bg-red-100 text-red-900 border-red-300',
    barClass: 'bg-red-600 text-white hover:bg-red-700',
    dotClass: 'bg-red-500',
    borderClass: 'border-l-red-500',
  },
  toss: {
    code: 'toss',
    label: '토스',
    shortLabel: '토스',
    badgeClass: 'bg-sky-100 text-sky-900 border-sky-300',
    barClass: 'bg-sky-600 text-white hover:bg-sky-700',
    dotClass: 'bg-sky-500',
    borderClass: 'border-l-sky-500',
  },
  ohouse: {
    code: 'ohouse',
    label: '오늘의집',
    shortLabel: '오늘의집',
    badgeClass: 'bg-cyan-100 text-cyan-900 border-cyan-300',
    barClass: 'bg-cyan-600 text-white hover:bg-cyan-700',
    dotClass: 'bg-cyan-500',
    borderClass: 'border-l-cyan-500',
  },
  kakao: {
    code: 'kakao',
    label: '카카오',
    shortLabel: '카카오',
    badgeClass: 'bg-yellow-100 text-yellow-900 border-yellow-300',
    barClass: 'bg-yellow-500 text-slate-950 hover:bg-yellow-600',
    dotClass: 'bg-yellow-500',
    borderClass: 'border-l-yellow-500',
  },
  multi: {
    code: 'multi',
    label: '전 채널',
    shortLabel: '전 채널',
    badgeClass: 'bg-indigo-100 text-indigo-900 border-indigo-300',
    barClass: 'bg-indigo-600 text-white hover:bg-indigo-700',
    dotClass: 'bg-indigo-500',
    borderClass: 'border-l-indigo-500',
  },
  other: {
    code: 'other',
    label: '기타',
    shortLabel: '기타',
    badgeClass: 'bg-slate-100 text-slate-800 border-slate-300',
    barClass: 'bg-slate-600 text-white hover:bg-slate-700',
    dotClass: 'bg-slate-500',
    borderClass: 'border-l-slate-500',
  },
}

export const CHANNEL_OPTIONS: ChannelStyleSpec[] = [
  CHANNEL_STYLES.naver,
  CHANNEL_STYLES.zigzag,
  CHANNEL_STYLES.ssg,
  CHANNEL_STYLES.esm,
  CHANNEL_STYLES.multi,
  CHANNEL_STYLES.domeggook,
  CHANNEL_STYLES.ably,
  CHANNEL_STYLES.coupang,
  CHANNEL_STYLES.toss,
  CHANNEL_STYLES.ohouse,
  CHANNEL_STYLES.kakao,
  CHANNEL_STYLES.other,
]

export interface StatusStyleSpec {
  code: MarketingEventStatus
  label: string
  symbol: string
  badgeClass: string
}

export const STATUS_STYLES: Record<MarketingEventStatus, StatusStyleSpec> = {
  applied_pending: {
    code: 'applied_pending',
    label: '신청완료(승인대기)',
    symbol: '⏳',
    badgeClass: 'bg-amber-50 text-amber-900 border-amber-300',
  },
  applied: {
    code: 'applied',
    label: '신청완료',
    symbol: '✓',
    badgeClass: 'bg-sky-50 text-sky-900 border-sky-300',
  },
  completed: {
    code: 'completed',
    label: '반영완료',
    symbol: '✔',
    badgeClass: 'bg-emerald-50 text-emerald-900 border-emerald-300',
  },
  active: {
    code: 'active',
    label: '진행중',
    symbol: '●',
    badgeClass: 'bg-violet-50 text-violet-900 border-violet-300',
  },
  scheduled: {
    code: 'scheduled',
    label: '예정',
    symbol: '◷',
    badgeClass: 'bg-slate-100 text-slate-800 border-slate-300',
  },
  ended: {
    code: 'ended',
    label: '종료',
    symbol: '■',
    badgeClass: 'bg-gray-100 text-gray-600 border-gray-300',
  },
  cancelled: {
    code: 'cancelled',
    label: '취소·보류',
    symbol: '✕',
    badgeClass: 'bg-rose-50 text-rose-800 border-rose-300',
  },
}

export const STATUS_OPTIONS: StatusStyleSpec[] = [
  STATUS_STYLES.applied_pending,
  STATUS_STYLES.applied,
  STATUS_STYLES.completed,
  STATUS_STYLES.active,
  STATUS_STYLES.scheduled,
  STATUS_STYLES.ended,
  STATUS_STYLES.cancelled,
]

export const EVENT_TYPE_PRESETS = [
  '마일리지/광고지원',
  '무료지원 기획전',
  '무료 기획전',
  '명절 빅프로모션',
  '노출최적화/판매복구',
  '쿠폰/할인행사',
  '브랜드/라이브 행사',
] as const

const STATUS_SYNONYM_MAP: Record<string, MarketingEventStatus> = {
  applied_pending: 'applied_pending',
  'applied-pending': 'applied_pending',
  pending: 'applied_pending',
  pending_approval: 'applied_pending',
  '신청완료(승인대기)': 'applied_pending',
  '신청완료 (승인대기)': 'applied_pending',
  승인대기: 'applied_pending',
  신청대기: 'applied_pending',
  applied: 'applied',
  신청완료: 'applied',
  '신청 완료': 'applied',
  접수완료: 'applied',
  completed: 'completed',
  done: 'completed',
  반영완료: 'completed',
  '반영 완료': 'completed',
  완료: 'completed',
  active: 'active',
  live: 'active',
  in_progress: 'active',
  진행중: 'active',
  '진행 중': 'active',
  scheduled: 'scheduled',
  planned: 'scheduled',
  upcoming: 'scheduled',
  예정: 'scheduled',
  ended: 'ended',
  finished: 'ended',
  closed: 'ended',
  종료: 'ended',
  cancelled: 'cancelled',
  canceled: 'cancelled',
  hold: 'cancelled',
  on_hold: 'cancelled',
  '취소·보류': 'cancelled',
  취소: 'cancelled',
  보류: 'cancelled',
}

export function normalizeMarketingStatus(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return 'scheduled'
  const lower = trimmed.toLowerCase()
  const compact = lower.replace(/\s+/g, '')
  return STATUS_SYNONYM_MAP[lower] ?? STATUS_SYNONYM_MAP[compact] ?? trimmed
}

export function getStatusStyle(status: string): StatusStyleSpec {
  const normalized = normalizeMarketingStatus(status)
  if (normalized in STATUS_STYLES) {
    return STATUS_STYLES[normalized as MarketingEventStatus]
  }
  return {
    code: 'scheduled',
    label: status || '예정',
    symbol: '•',
    badgeClass: 'bg-slate-100 text-slate-800 border-slate-300',
  }
}

export function inferChannelCode(channelText: string, explicitCode?: string | null): string {
  const rawCode = (explicitCode ?? '').trim().toLowerCase()
  if (rawCode) {
    if (rawCode in CHANNEL_STYLES) return rawCode
    // Normalize common aliases
    if (rawCode === 'gmarket' || rawCode === 'auction' || rawCode === 'esmplus') return 'esm'
    if (rawCode === 'smartstore' || rawCode === 'naver_smartstore') return 'naver'
    if (rawCode === 'all' || rawCode === 'all_channels') return 'multi'
    return rawCode
  }

  const lower = channelText.trim().toLowerCase()
  if (!lower) return 'other'
  if (lower.includes('전 채널') || lower.includes('전채널') || lower.includes('멀티') || lower.includes('all')) {
    return 'multi'
  }
  if (lower.includes('네이버') || lower.includes('스마트스토어') || lower.includes('살림딜') || lower.includes('naver')) {
    return 'naver'
  }
  if (lower.includes('지그재그') || lower.includes('zigzag')) return 'zigzag'
  if (lower.includes('ssg') || lower.includes('신세계') || lower.includes('이마트몰')) return 'ssg'
  if (lower.includes('esm') || lower.includes('지마켓') || lower.includes('g마켓') || lower.includes('옥션')) {
    return 'esm'
  }
  if (lower.includes('도매꾹') || lower.includes('domeggook')) return 'domeggook'
  if (lower.includes('에이블리') || lower.includes('ably')) return 'ably'
  if (lower.includes('쿠팡') || lower.includes('coupang') || lower.includes('로켓')) return 'coupang'
  if (lower.includes('토스') || lower.includes('toss')) return 'toss'
  if (lower.includes('오늘의집') || lower.includes('ohouse')) return 'ohouse'
  if (lower.includes('카카오') || lower.includes('톡딜') || lower.includes('선물하기') || lower.includes('kakao')) {
    return 'kakao'
  }
  return 'other'
}

export function getChannelStyle(channelCode: string, channelText = ''): ChannelStyleSpec {
  const code = inferChannelCode(channelText, channelCode)
  if (code in CHANNEL_STYLES) {
    return CHANNEL_STYLES[code as MarketingChannelCode]
  }
  return CHANNEL_STYLES.other
}

export function isValidYmd(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

export function isValidYearMonth(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
}

export function getKstTodayYmd(now: Date = new Date()): string {
  const kstMs = now.getTime() + 9 * 60 * 60 * 1000
  const kst = new Date(kstMs)
  const y = kst.getUTCFullYear()
  const m = String(kst.getUTCMonth() + 1).padStart(2, '0')
  const d = String(kst.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function getMonthDateBounds(yearMonth: string): { start: string; end: string } {
  const [year, month] = yearMonth.split('-').map(Number)
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return {
    start: `${year}-${String(month).padStart(2, '0')}-01`,
    end: `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
  }
}

export function shiftYearMonth(yearMonth: string, deltaMonths: number): string {
  const [year, month] = yearMonth.split('-').map(Number)
  const dt = new Date(Date.UTC(year, month - 1 + deltaMonths, 1))
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`
}

export function formatYearMonthKo(yearMonth: string): string {
  const [year, month] = yearMonth.split('-').map(Number)
  return `${year}년 ${month}월`
}

export function formatShortDateRange(startDate: string, endDate: string): string {
  const [, sm, sd] = startDate.split('-')
  const [, em, ed] = endDate.split('-')
  const s = `${Number(sm)}/${Number(sd)}`
  if (startDate === endDate) return s
  return `${s} ~ ${Number(em)}/${Number(ed)}`
}

export function countEventDurationDays(startDate: string, endDate: string): number {
  const [sy, sm, sd] = startDate.split('-').map(Number)
  const [ey, em, ed] = endDate.split('-').map(Number)
  const s = Date.UTC(sy, sm - 1, sd)
  const e = Date.UTC(ey, em - 1, ed)
  return Math.max(1, Math.round((e - s) / 86_400_000) + 1)
}

export function isFreeSupportEvent(event: Pick<MarketingCalendarEventDto, 'sellerBurdenText' | 'eventType' | 'title'>): boolean {
  const combined = `${event.sellerBurdenText ?? ''} ${event.eventType} ${event.title}`.toLowerCase()
  return (
    combined.includes('분담 0%')
    || combined.includes('분담0%')
    || combined.includes('무료')
    || combined.includes('100% 플랫폼')
    || combined.includes('플랫폼 전액')
  )
}

export function hasMarginGuardrail35(event: Pick<MarketingCalendarEventDto, 'marginGuardrailText' | 'description' | 'title'>): boolean {
  const combined = `${event.marginGuardrailText ?? ''} ${event.description ?? ''} ${event.title}`
  return combined.includes('35%') || combined.includes('35.') || combined.includes('가드레일')
}

export function overlapsDateRange(
  startDate: string,
  endDate: string,
  rangeStart: string,
  rangeEnd: string,
): boolean {
  return startDate <= rangeEnd && endDate >= rangeStart
}

export function summarizeMarketingCalendarEvents(
  events: MarketingCalendarEventDto[],
  highlightMonth = '2027-01',
): MarketingCalendarSummary {
  const { start: hlStart, end: hlEnd } = isValidYearMonth(highlightMonth)
    ? getMonthDateBounds(highlightMonth)
    : getMonthDateBounds('2027-01')

  let appliedPendingCount = 0
  let appliedCount = 0
  let completedCount = 0
  let activeCount = 0
  let scheduledCount = 0
  let endedCount = 0
  let cancelledCount = 0
  let freeSupportCount = 0
  let januaryPromoCount = 0
  let marginGuardrail35Count = 0
  let totalParticipatingSkuCount = 0

  for (const event of events) {
    const st = normalizeMarketingStatus(event.status)
    if (st === 'applied_pending') appliedPendingCount += 1
    else if (st === 'applied') appliedCount += 1
    else if (st === 'completed') completedCount += 1
    else if (st === 'active') activeCount += 1
    else if (st === 'scheduled') scheduledCount += 1
    else if (st === 'ended') endedCount += 1
    else if (st === 'cancelled') cancelledCount += 1

    if (st !== 'cancelled') {
      if (isFreeSupportEvent(event)) freeSupportCount += 1
      if (hasMarginGuardrail35(event)) marginGuardrail35Count += 1
      if (overlapsDateRange(event.startDate, event.endDate, hlStart, hlEnd)) {
        januaryPromoCount += 1
      }
      if (typeof event.participatingSkuCount === 'number' && event.participatingSkuCount > 0) {
        totalParticipatingSkuCount += event.participatingSkuCount
      }
    }
  }

  const activeOrAppliedCount =
    appliedPendingCount + appliedCount + activeCount + scheduledCount + completedCount

  return {
    totalCount: events.length,
    activeOrAppliedCount,
    appliedPendingCount,
    appliedCount,
    completedCount,
    activeCount,
    scheduledCount,
    endedCount,
    cancelledCount,
    freeSupportCount,
    januaryPromoCount,
    marginGuardrail35Count,
    totalParticipatingSkuCount,
  }
}

export interface CalendarWeekDayCell {
  ymd: string
  dayOfMonth: number
  inCurrentMonth: boolean
  dayOfWeek: number // 0=Sun..6=Sat
}

export interface CalendarWeekBar {
  event: MarketingCalendarEventDto
  lane: number
  startCol: number // 0..6
  spanCols: number // 1..7
  continuesBefore: boolean
  continuesAfter: boolean
}

export interface CalendarWeekRow {
  weekIndex: number
  weekStartYmd: string
  weekEndYmd: string
  days: CalendarWeekDayCell[]
  bars: CalendarWeekBar[]
  laneCount: number
}

function addDaysYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays))
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
}

/**
 * Builds a Sun-Sat monthly calendar matrix with stacked non-overlapping multi-day bars per week.
 */
export function buildMonthCalendarWeeks(
  yearMonth: string,
  events: MarketingCalendarEventDto[],
): CalendarWeekRow[] {
  const [year, month] = yearMonth.split('-').map(Number)
  const firstOfMonth = new Date(Date.UTC(year, month - 1, 1))
  const firstDow = firstOfMonth.getUTCDay() // 0=Sun..6=Sat
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()

  const gridStartYmd = addDaysYmd(`${year}-${String(month).padStart(2, '0')}-01`, -firstDow)
  const totalCells = Math.ceil((firstDow + daysInMonth) / 7) * 7
  const weekCount = totalCells / 7

  const sortedEvents = [...events].sort((a, b) => {
    if (a.startDate !== b.startDate) return a.startDate.localeCompare(b.startDate)
    const durDiff = countEventDurationDays(b.startDate, b.endDate) - countEventDurationDays(a.startDate, a.endDate)
    if (durDiff !== 0) return durDiff
    return a.title.localeCompare(b.title)
  })

  const weeks: CalendarWeekRow[] = []

  for (let w = 0; w < weekCount; w++) {
    const days: CalendarWeekDayCell[] = []
    for (let d = 0; d < 7; d++) {
      const ymd = addDaysYmd(gridStartYmd, w * 7 + d)
      const [cy, cm, cd] = ymd.split('-').map(Number)
      days.push({
        ymd,
        dayOfMonth: cd,
        inCurrentMonth: cy === year && cm === month,
        dayOfWeek: d,
      })
    }

    const weekStartYmd = days[0].ymd
    const weekEndYmd = days[6].ymd

    const weekEvents = sortedEvents.filter((ev) =>
      overlapsDateRange(ev.startDate, ev.endDate, weekStartYmd, weekEndYmd),
    )

    // Assign lanes greedily without horizontal overlap
    const laneEndCols: number[] = []
    const bars: CalendarWeekBar[] = []

    for (const ev of weekEvents) {
      const clampedStart = ev.startDate < weekStartYmd ? weekStartYmd : ev.startDate
      const clampedEnd = ev.endDate > weekEndYmd ? weekEndYmd : ev.endDate
      const startCol = days.findIndex((day) => day.ymd === clampedStart)
      const endCol = days.findIndex((day) => day.ymd === clampedEnd)
      if (startCol < 0 || endCol < 0) continue

      let lane = laneEndCols.findIndex((occupiedUntil) => occupiedUntil < startCol)
      if (lane === -1) {
        lane = laneEndCols.length
        laneEndCols.push(endCol)
      } else {
        laneEndCols[lane] = endCol
      }

      bars.push({
        event: ev,
        lane,
        startCol,
        spanCols: endCol - startCol + 1,
        continuesBefore: ev.startDate < weekStartYmd,
        continuesAfter: ev.endDate > weekEndYmd,
      })
    }

    weeks.push({
      weekIndex: w,
      weekStartYmd,
      weekEndYmd,
      days,
      bars,
      laneCount: laneEndCols.length,
    })
  }

  return weeks
}
