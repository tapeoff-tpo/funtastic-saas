/**
 * Pure parser for Daou Office 2026 settlement documents (`daou_settlement_2026_full.json`)
 * and deterministic monthly projected settlement schedule generator from `sales_report_channel_rows`.
 *
 * Critical parsing guarantees:
 * 1. Strips NBSP (\u00a0) and Zero-Width Space (\u200b) from every cell.
 * 2. Splits `tables[0][0]` by `\n` so the 1st platform (`오너클랜`) merged with the header row is NEVER dropped.
 * 3. Checks `tables[1][0]` by `\n` too (skips dummy `.` / `0 원`, captures real rows if present).
 * 4. Preserves all 2026-01~2026-12 real settlement rows including 2027-01 carryover payout dates and negative return rows.
 * 5. Supplements Daou's 21 unique platforms with major channels (Coupang Rocket, Coupang Wing, Naver SmartStore, Toss, Funtastic B2B, etc.) for 30+ complete platform rules.
 */

import {
  firstWeekdayAfterDay,
  getMonthDateBounds,
  isManualInvoiceMethod,
  isValidYmd,
  lastBusinessDayOfMonth,
  nthBusinessDayOfMonth,
  shiftToBusinessDay,
  type SettlementCalendarEntryInput,
  type SettlementPlatformRuleInput,
} from './settlement-calendar-types'

export interface DaouMonthlyDocument {
  id: number | string
  year: number
  month: number
  tables: string[][][]
}

export interface ParsedDaouBundle {
  rules: SettlementPlatformRuleInput[]
  entries: SettlementCalendarEntryInput[]
  stats: {
    documentsProcessed: number
    daouPlatformRulesCount: number
    supplementPlatformRulesCount: number
    totalPlatformRulesCount: number
    totalEntriesCount: number
    totalAmountKrw: number
    carryover2027EntriesCount: number
    carryover2027AmountKrw: number
    byPayoutMonth: Record<string, { count: number; amountKrw: number }>
  }
}

export interface SalesReportChannelSettlementRow {
  siteName: string
  mallName?: string | null
  channelGroup?: string | null
  excludedFromSubtotal?: boolean
  expectedSettlementKrw: number
  confirmedSalesKrw?: number
}

export function cleanDaouCell(raw: string | null | undefined): string {
  return String(raw ?? '')
    .replace(/[\u00a0\u200b]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim()
}

function cleanOuterQuotes(raw: string): string {
  const trimmed = cleanDaouCell(raw)
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

/**
 * Splits a merged header+first-row cell like `"플랫폼\n오너클랜"` into its value part `"오너클랜"`.
 */
export function extractAfterHeaderNewline(raw: string | null | undefined): string {
  const text = String(raw ?? '').replace(/[\u00a0\u200b]/g, ' ')
  const nlIndex = text.indexOf('\n')
  if (nlIndex === -1) return ''
  return cleanOuterQuotes(text.slice(nlIndex + 1))
}

export function parseWonAmount(raw: string | null | undefined): number {
  const cleaned = cleanDaouCell(raw)
  if (!cleaned) return 0
  const numeric = cleaned.replace(/[^0-9-]/g, '')
  if (!numeric || numeric === '-') return 0
  const val = Number(numeric)
  return Number.isFinite(val) ? val : 0
}

interface CanonicalPlatformDef {
  code: string
  name: string
  aliases: string[]
  channelGroup: 'B2B' | 'SPECIAL' | 'B2C'
  payoutScheduleType: string
  payoutDay: number | null
  payoutDelayDays: number
  sortOrder: number
  defaultAdminUrl?: string
  defaultPayoutBasis?: string
  defaultRequiresApplication?: boolean
  defaultInvoiceMethod?: string
  supplementOnly?: boolean
}

const CANONICAL_PLATFORMS: CanonicalPlatformDef[] = [
  {
    code: 'ownerclan',
    name: '오너클랜',
    aliases: ['오너클랜', 'ownerclan'],
    channelGroup: 'B2B',
    payoutScheduleType: 'biweekly',
    payoutDay: 13,
    payoutDelayDays: 14,
    sortOrder: 1,
  },
  {
    code: 'domeggook',
    name: '도매꾹',
    aliases: ['도매꾹', '도매매', 'domeggook'],
    channelGroup: 'B2B',
    payoutScheduleType: 'weekly',
    payoutDay: 6,
    payoutDelayDays: 7,
    sortOrder: 2,
  },
  {
    code: 'onchannel',
    name: '온채널',
    aliases: ['온채널', 'onchannel'],
    channelGroup: 'B2B',
    payoutScheduleType: 'weekly',
    payoutDay: 8,
    payoutDelayDays: 7,
    sortOrder: 3,
  },
  {
    code: 'specialoffer',
    name: '스페셜오퍼',
    aliases: ['스페셜오퍼', '25.6스페셜오퍼', '25.7스페셜오퍼', 'specialoffer'],
    channelGroup: 'B2B',
    payoutScheduleType: 'monthly_fixed_next_biz',
    payoutDay: 11,
    payoutDelayDays: 11,
    sortOrder: 4,
  },
  {
    code: 'funn',
    name: '펀앤',
    aliases: ['펀앤', 'funN', 'funn'],
    channelGroup: 'B2B',
    payoutScheduleType: 'monthly_fixed_next_biz',
    payoutDay: 10,
    payoutDelayDays: 10,
    sortOrder: 5,
  },
  {
    code: 'domechango',
    name: '도매창고',
    aliases: ['도매창고', '도매창고12월', '도매창고1월', 'domechango'],
    channelGroup: 'B2B',
    payoutScheduleType: 'monthly_business_day',
    payoutDay: 5,
    payoutDelayDays: 8,
    sortOrder: 6,
  },
  {
    code: 'tobizon',
    name: '투비즈온(코워크)',
    aliases: ['투비즈온(코워크)', '투비즈온', '코워크', '코워크몰', '코워크몰12월', '코워크몰1월', 'tobizon'],
    channelGroup: 'B2B',
    payoutScheduleType: 'after_invoice',
    payoutDay: 15,
    payoutDelayDays: 15,
    sortOrder: 7,
  },
  {
    code: 'domesin',
    name: '도매의신',
    aliases: ['도매의신', '도매의신12월', '도매의신1월', 'domesin'],
    channelGroup: 'B2B',
    payoutScheduleType: 'first_wednesday_after_day',
    payoutDay: 5,
    payoutDelayDays: 10,
    sortOrder: 8,
  },
  {
    code: 'banana-b2b',
    name: '바나나B2B',
    aliases: ['바나나B2B', '바나나', 'banana-b2b'],
    channelGroup: 'B2B',
    payoutScheduleType: 'on_request',
    payoutDay: 5,
    payoutDelayDays: 2,
    sortOrder: 9,
  },
  {
    code: 'ohouse',
    name: '오늘의집',
    aliases: ['오늘의집', 'ohouse'],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_business_day',
    payoutDay: 5,
    payoutDelayDays: 8,
    sortOrder: 10,
  },
  {
    code: 'cjonestyle',
    name: 'CJ온스타일',
    aliases: ['CJ오쇼핑', 'CJ온스타일', 'cjonestyle'],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_business_day',
    payoutDay: 5,
    payoutDelayDays: 8,
    sortOrder: 11,
  },
  {
    code: 'kakao-gift',
    name: '카카오톡선물하기',
    aliases: ['카카오 선물하기', '카카오선물하기', '카카오톡선물하기', 'kakao-gift'],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_fixed_prev_biz',
    payoutDay: 10,
    payoutDelayDays: 10,
    sortOrder: 12,
  },
  {
    code: 'ably',
    name: '에이블리',
    aliases: ['에이블리', 'ably'],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_fixed_next_biz',
    payoutDay: 10,
    payoutDelayDays: 11,
    sortOrder: 13,
  },
  {
    code: 'ssg',
    name: 'SSG.COM (신세계)',
    aliases: ['신세계', '신세계몰', 'SSG.COM', 'ssg', 'ssgmall'],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_fixed_prev_biz',
    payoutDay: 10,
    payoutDelayDays: 10,
    sortOrder: 14,
  },
  {
    code: 'ggumim',
    name: '집꾸미기',
    aliases: ['집꾸미기', '집꾸미기(3)', 'ggumim'],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_fixed_prev_biz',
    payoutDay: 15,
    payoutDelayDays: 15,
    sortOrder: 15,
  },
  {
    code: 'hmall',
    name: '현대홈쇼핑',
    aliases: ['현대홈쇼핑', '현대홈쇼핑(3)', '현대', 'hyundai-hmall', 'hmall'],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_fixed_prev_biz',
    payoutDay: 27,
    payoutDelayDays: 27,
    sortOrder: 16,
  },
  {
    code: 'nsmall',
    name: 'NS홈쇼핑',
    aliases: ['NS홈쇼핑', 'NS홈쇼핑(신)', 'NS몰', 'NS', 'ns', 'ns홈쇼핑', '엔에스홈쇼핑', 'nsmall'],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_fixed_prev_biz',
    payoutDay: 20,
    payoutDelayDays: 20,
    sortOrder: 17,
  },
  {
    code: '10x10',
    name: '텐바이텐',
    aliases: ['텐바이텐', '10x10'],
    channelGroup: 'B2C',
    payoutScheduleType: 'month_end_prev_biz',
    payoutDay: 31,
    payoutDelayDays: 30,
    sortOrder: 18,
  },
  {
    code: '1300k',
    name: '1300K',
    aliases: ['1300K', '1300k'],
    channelGroup: 'B2C',
    payoutScheduleType: 'month_end_prev_biz',
    payoutDay: 31,
    payoutDelayDays: 30,
    sortOrder: 19,
  },
  {
    code: 'gsshop',
    name: 'GS shop (지에스홈쇼핑)',
    aliases: ['지에스홈쇼핑', 'GS shop', 'GS홈쇼핑', 'gs-shop', 'gsshop'],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_business_day',
    payoutDay: 6,
    payoutDelayDays: 10,
    sortOrder: 20,
  },
  {
    code: '10000recipe',
    name: '만개의레시피',
    aliases: ['만개의레시피', '만개스토어', '10000recipe'],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_fixed_next_biz',
    payoutDay: 10,
    payoutDelayDays: 10,
    sortOrder: 21,
  },
  {
    code: '11st-shooting',
    name: '11번가 슈팅배송',
    aliases: ['슈팅배송', '11번가 슈팅배송', '11st-shooting'],
    channelGroup: 'SPECIAL',
    payoutScheduleType: 'monthly_fixed_prev_biz',
    payoutDay: 30,
    payoutDelayDays: 30,
    sortOrder: 22,
  },
  {
    code: 'kakao-store',
    name: '카카오톡스토어',
    aliases: ['카카오', '카카오톡스토어', '카카오톡스토어_프로모션', 'kakao-store'],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_fixed_prev_biz',
    payoutDay: 10,
    payoutDelayDays: 10,
    sortOrder: 23,
    defaultAdminUrl: 'https://store-sell.kakao.com/',
    defaultPayoutBasis: '매월 10일 (전영업일) / 구매확정 익영업일 수시',
    defaultRequiresApplication: false,
    defaultInvoiceMethod: '자동발행',
  },
  // Supplemental major platforms not listed in Daou tables[0]
  {
    code: 'coupang-rocket',
    name: '쿠팡 로켓배송(신)',
    aliases: ['쿠팡 로켓배송(신)', '쿠팡 로켓배송', '로켓배송', 'coupang-rocket'],
    channelGroup: 'SPECIAL',
    payoutScheduleType: 'monthly_fixed_prev_biz',
    payoutDay: 25,
    payoutDelayDays: 25,
    sortOrder: 24,
    defaultAdminUrl: 'https://supplier.coupang.com/',
    defaultPayoutBasis: '매입 확정 익월 25일 (전영업일, 쿠팡 서플라이어 허브)',
    defaultRequiresApplication: false,
    defaultInvoiceMethod: '자동발행',
    supplementOnly: true,
  },
  {
    code: 'coupang-wing',
    name: '쿠팡 마켓플레이스(윙)',
    aliases: ['쿠팡', '쿠팡 마켓플레이스(윙)', '쿠팡 윙', 'coupang', 'coupang-wing'],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_fixed_prev_biz',
    payoutDay: 15,
    payoutDelayDays: 15,
    sortOrder: 25,
    defaultAdminUrl: 'https://wing.coupang.com/',
    defaultPayoutBasis: '주정산 70% + 익월 15일(전영업일) 월정산 잔액 입금',
    defaultRequiresApplication: false,
    defaultInvoiceMethod: '자동발행',
    supplementOnly: true,
  },
  {
    code: 'naver',
    name: '네이버 스마트스토어',
    aliases: [
      '네이버 스마트스토어',
      '스마트스토어',
      '스마트스토어_생활살림',
      '벨로드 스마트스토어',
      '네이버 풀필먼트',
      'naver',
    ],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_fixed_next_biz',
    payoutDay: 5,
    payoutDelayDays: 3,
    sortOrder: 26,
    defaultAdminUrl: 'https://sell.smartstore.naver.com/',
    defaultPayoutBasis: '구매확정 익영업일 수시 정산 (네이버페이 빠른정산 포함)',
    defaultRequiresApplication: false,
    defaultInvoiceMethod: '자동발행',
    supplementOnly: true,
  },
  {
    code: 'toss-shopping',
    name: '토스쇼핑',
    aliases: ['토스쇼핑', '토스', 'toss-shopping'],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_fixed_next_biz',
    payoutDay: 7,
    payoutDelayDays: 7,
    sortOrder: 27,
    defaultAdminUrl: 'https://shopping-seller.toss.im/',
    defaultPayoutBasis: '구매확정 후 3영업일 / 주간 정산 입금',
    defaultRequiresApplication: false,
    defaultInvoiceMethod: '자동발행',
    supplementOnly: true,
  },
  {
    code: 'funtastic-b2b',
    name: '펀타스틱 B2B',
    aliases: ['펀타스틱 B2B', '펀타스틱 퍼스트몰', 'funtastic-b2b'],
    channelGroup: 'B2B',
    payoutScheduleType: 'monthly_fixed_next_biz',
    payoutDay: 5,
    payoutDelayDays: 5,
    sortOrder: 28,
    defaultAdminUrl: 'https://funtastic.co.kr/',
    defaultPayoutBasis: '자사 B2B 도매몰 결제/입금 확인 수시 정산',
    defaultRequiresApplication: false,
    defaultInvoiceMethod: '홈택스',
    supplementOnly: true,
  },
  {
    code: 'esm',
    name: 'ESM (G마켓·옥션)',
    aliases: [
      'ESM옥션',
      'ESM지마켓',
      '옥션',
      '지마켓',
      'G마켓',
      '스마일배송',
      '스마일배송(옥션,지마켓)',
      'gmarket',
      'auction',
      'esm',
    ],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_fixed_next_biz',
    payoutDay: 6,
    payoutDelayDays: 3,
    sortOrder: 29,
    defaultAdminUrl: 'https://www.esmplus.com/',
    defaultPayoutBasis: '구매확정 익영업일 수시 정산 (ESM+)',
    defaultRequiresApplication: false,
    defaultInvoiceMethod: '자동발행',
    supplementOnly: true,
  },
  {
    code: 'zigzag',
    name: '카카오스타일 (지그재그)',
    aliases: ['카카오스타일 (지그재그, 포스티)', '카카오스타일', '지그재그', 'zigzag'],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_fixed_prev_biz',
    payoutDay: 10,
    payoutDelayDays: 10,
    sortOrder: 30,
    defaultAdminUrl: 'https://partners.kakaostyle.com/',
    defaultPayoutBasis: '매월 10일 (전영업일) / 주정산 입금',
    defaultRequiresApplication: false,
    defaultInvoiceMethod: '자동발행',
    supplementOnly: true,
  },
  {
    code: '11st',
    name: '11번가',
    aliases: ['11번가', '11st'],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_fixed_next_biz',
    payoutDay: 6,
    payoutDelayDays: 3,
    sortOrder: 31,
    defaultAdminUrl: 'https://soffice.11st.co.kr/',
    defaultPayoutBasis: '구매확정 익영업일 수시 정산 (셀러오피스)',
    defaultRequiresApplication: false,
    defaultInvoiceMethod: '자동발행',
    supplementOnly: true,
  },
  {
    code: 'always',
    name: '올웨이즈',
    aliases: ['올웨이즈', 'always'],
    channelGroup: 'B2C',
    payoutScheduleType: 'monthly_fixed_prev_biz',
    payoutDay: 8,
    payoutDelayDays: 7,
    sortOrder: 32,
    defaultAdminUrl: 'https://seller.alwayzshop.com/',
    defaultPayoutBasis: '구매확정 기준 주간 정산 입금',
    defaultRequiresApplication: false,
    defaultInvoiceMethod: '자동발행',
    supplementOnly: true,
  },
  // Occasional B2B partners appearing in 2026 Daou settlement history
  {
    code: 'shoppling',
    name: '샵플링',
    aliases: ['샵플링', '4월 샵플링', 'shoppling'],
    channelGroup: 'B2B',
    payoutScheduleType: 'after_invoice',
    payoutDay: 15,
    payoutDelayDays: 15,
    sortOrder: 33,
    defaultPayoutBasis: '세금계산서 발행 후 정산 입금',
    defaultRequiresApplication: true,
    defaultInvoiceMethod: '홈택스',
    supplementOnly: true,
  },
  {
    code: 'topcommerce',
    name: '탑커머스',
    aliases: ['탑커머스', '탑커머스12월', '탑커머스1월', 'topcommerce'],
    channelGroup: 'B2B',
    payoutScheduleType: 'after_invoice',
    payoutDay: 15,
    payoutDelayDays: 15,
    sortOrder: 34,
    defaultPayoutBasis: '세금계산서 발행 후 순차 입금',
    defaultRequiresApplication: true,
    defaultInvoiceMethod: '홈택스',
    supplementOnly: true,
  },
  {
    code: 'officehub',
    name: '오피스허브',
    aliases: ['오피스허브', 'officehub'],
    channelGroup: 'B2B',
    payoutScheduleType: 'after_invoice',
    payoutDay: 20,
    payoutDelayDays: 20,
    sortOrder: 35,
    defaultPayoutBasis: '세금계산서 발행 후 정산 입금',
    defaultRequiresApplication: true,
    defaultInvoiceMethod: '홈택스',
    supplementOnly: true,
  },
]

const DEF_BY_CODE = new Map<string, CanonicalPlatformDef>(
  CANONICAL_PLATFORMS.map((d) => [d.code, d]),
)

function normalizeMatchToken(raw: string): string {
  return cleanDaouCell(raw)
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[()[\].,_-]/g, '')
}

export function resolveCanonicalPlatform(rawName: string): {
  code: string
  name: string
  def: CanonicalPlatformDef | null
} {
  const cleaned = cleanDaouCell(rawName)
  const token = normalizeMatchToken(cleaned)

  // 1. Exact alias match
  for (const def of CANONICAL_PLATFORMS) {
    if (normalizeMatchToken(def.code) === token || normalizeMatchToken(def.name) === token) {
      return { code: def.code, name: def.name, def }
    }
    for (const alias of def.aliases) {
      if (normalizeMatchToken(alias) === token) {
        return { code: def.code, name: def.name, def }
      }
    }
  }

  // 2. Pattern / prefix / substring matching (handles labels like `도매창고12월`, `25.6스페셜오퍼`, `스마트스토어_벨로드`, etc.)
  const lower = cleaned.toLowerCase()
  if (lower.includes('오너클랜')) return { code: 'ownerclan', name: '오너클랜', def: DEF_BY_CODE.get('ownerclan')! }
  if (lower.includes('도매꾹') || lower.includes('도매매')) return { code: 'domeggook', name: '도매꾹', def: DEF_BY_CODE.get('domeggook')! }
  if (lower.includes('온채널')) return { code: 'onchannel', name: '온채널', def: DEF_BY_CODE.get('onchannel')! }
  if (lower.includes('스페셜오퍼')) return { code: 'specialoffer', name: '스페셜오퍼', def: DEF_BY_CODE.get('specialoffer')! }
  if (lower.includes('펀앤') || lower === 'funn') return { code: 'funn', name: '펀앤', def: DEF_BY_CODE.get('funn')! }
  if (lower.includes('도매창고')) return { code: 'domechango', name: '도매창고', def: DEF_BY_CODE.get('domechango')! }
  if (lower.includes('투비즈온') || lower.includes('코워크')) return { code: 'tobizon', name: '투비즈온(코워크)', def: DEF_BY_CODE.get('tobizon')! }
  if (lower.includes('도매의신')) return { code: 'domesin', name: '도매의신', def: DEF_BY_CODE.get('domesin')! }
  if (lower.includes('바나나')) return { code: 'banana-b2b', name: '바나나B2B', def: DEF_BY_CODE.get('banana-b2b')! }
  if (lower.includes('오늘의집')) return { code: 'ohouse', name: '오늘의집', def: DEF_BY_CODE.get('ohouse')! }
  if (lower.includes('cj오쇼핑') || lower.includes('cj온스타일') || lower.includes('cjonstyle')) return { code: 'cjonestyle', name: 'CJ온스타일', def: DEF_BY_CODE.get('cjonestyle')! }
  if (lower.includes('선물하기')) return { code: 'kakao-gift', name: '카카오톡선물하기', def: DEF_BY_CODE.get('kakao-gift')! }
  if (lower.includes('카카오스타일') || lower.includes('지그재그')) return { code: 'zigzag', name: '카카오스타일 (지그재그)', def: DEF_BY_CODE.get('zigzag')! }
  if (lower.includes('카카오')) return { code: 'kakao-store', name: '카카오톡스토어', def: DEF_BY_CODE.get('kakao-store')! }
  if (lower.includes('에이블리')) return { code: 'ably', name: '에이블리', def: DEF_BY_CODE.get('ably')! }
  if (lower.includes('신세계') || lower.includes('ssg')) return { code: 'ssg', name: 'SSG.COM (신세계)', def: DEF_BY_CODE.get('ssg')! }
  if (lower.includes('집꾸미기')) return { code: 'ggumim', name: '집꾸미기', def: DEF_BY_CODE.get('ggumim')! }
  if (lower.includes('현대')) return { code: 'hmall', name: '현대홈쇼핑', def: DEF_BY_CODE.get('hmall')! }
  if (lower === 'ns' || lower.includes('ns홈쇼핑') || lower.includes('ns몰') || lower.includes('엔에스')) return { code: 'nsmall', name: 'NS홈쇼핑', def: DEF_BY_CODE.get('nsmall')! }
  if (lower.includes('텐바이텐') || lower.includes('10x10')) return { code: '10x10', name: '텐바이텐', def: DEF_BY_CODE.get('10x10')! }
  if (lower.includes('1300k')) return { code: '1300k', name: '1300K', def: DEF_BY_CODE.get('1300k')! }
  if (lower.includes('지에스') || lower.includes('gs shop') || lower.includes('gs홈쇼핑')) return { code: 'gsshop', name: 'GS shop (지에스홈쇼핑)', def: DEF_BY_CODE.get('gsshop')! }
  if (lower.includes('만개')) return { code: '10000recipe', name: '만개의레시피', def: DEF_BY_CODE.get('10000recipe')! }
  if (lower.includes('슈팅배송')) return { code: '11st-shooting', name: '11번가 슈팅배송', def: DEF_BY_CODE.get('11st-shooting')! }
  if (lower.includes('11번가')) return { code: '11st', name: '11번가', def: DEF_BY_CODE.get('11st')! }
  if (lower.includes('로켓배송') || lower.includes('로켓')) return { code: 'coupang-rocket', name: '쿠팡 로켓배송(신)', def: DEF_BY_CODE.get('coupang-rocket')! }
  if (lower.includes('쿠팡') || lower.includes('coupang')) return { code: 'coupang-wing', name: '쿠팡 마켓플레이스(윙)', def: DEF_BY_CODE.get('coupang-wing')! }
  if (lower.includes('스마트스토어') || lower.includes('네이버')) return { code: 'naver', name: '네이버 스마트스토어', def: DEF_BY_CODE.get('naver')! }
  if (lower.includes('토스')) return { code: 'toss-shopping', name: '토스쇼핑', def: DEF_BY_CODE.get('toss-shopping')! }
  if (lower.includes('펀타스틱')) return { code: 'funtastic-b2b', name: '펀타스틱 B2B', def: DEF_BY_CODE.get('funtastic-b2b')! }
  if (lower.includes('esm') || lower.includes('지마켓') || lower.includes('옥션') || lower.includes('스마일배송')) return { code: 'esm', name: 'ESM (G마켓·옥션)', def: DEF_BY_CODE.get('esm')! }
  if (lower.includes('올웨이즈')) return { code: 'always', name: '올웨이즈', def: DEF_BY_CODE.get('always')! }
  if (lower.includes('샵플링')) return { code: 'shoppling', name: '샵플링', def: DEF_BY_CODE.get('shoppling')! }
  if (lower.includes('탑커머스')) return { code: 'topcommerce', name: '탑커머스', def: DEF_BY_CODE.get('topcommerce')! }
  if (lower.includes('오피스허브')) return { code: 'officehub', name: '오피스허브', def: DEF_BY_CODE.get('officehub')! }

  const slug = cleaned
    .toLowerCase()
    .replace(/[^a-z0-9가-힣]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'other'
  return { code: slug, name: cleaned || '기타 플랫폼', def: null }
}

function parseRequiresApplication(raw: string): { required: boolean; note: string } {
  const note = cleanDaouCell(raw)
  const lower = note.toLowerCase()
  const required =
    note === 'ㅇ' ||
    note === 'O' ||
    lower === 'o' ||
    lower === 'y' ||
    lower === 'yes' ||
    note.includes('필요') ||
    note.includes('신청')
  return { required, note: note || '선택안함' }
}

/**
 * Parses `tables[0]` from Daou monthly documents (latest month takes priority,
 * while earlier-only platforms like `펀앤` are preserved), then adds supplemental major platforms.
 */
export function parseDaouPlatformRules(docs: DaouMonthlyDocument[]): {
  rules: SettlementPlatformRuleInput[]
  daouCount: number
  supplementCount: number
} {
  // Sort newest -> oldest so 2026-12 values (e.g. latest 정산신청여부 `ㅇ`) win over older months,
  // while older-only platforms like `펀앤` (present in 2026-01~04) are still captured.
  const sorted = [...docs].sort((a, b) => b.year - a.year || b.month - a.month)
  const byCode = new Map<string, SettlementPlatformRuleInput>()

  for (const doc of sorted) {
    const t0 = doc.tables?.[0]
    if (!Array.isArray(t0)) continue

    for (let rowIdx = 0; rowIdx < t0.length; rowIdx++) {
      const row = t0[rowIdx]
      if (!Array.isArray(row) || row.length === 0) continue

      const cells =
        rowIdx === 0
          ? row.map((cell) => extractAfterHeaderNewline(cell))
          : row.map((cell) => cleanOuterQuotes(cell))

      const rawName = cells[0] ?? ''
      if (!rawName || rawName === '플랫폼') continue

      const adminUrl = cells[1] ? cleanDaouCell(cells[1]) : null
      const payoutBasis = cells[2] ? cleanOuterQuotes(cells[2]) : null
      const businessRegNo = cells[3] ? cleanDaouCell(cells[3]) : null
      const appParsed = parseRequiresApplication(cells[4] ?? '')
      const rawInvoiceMethod = cleanDaouCell(cells[5] ?? '') || '자동발행'

      // Skip blank duplicate trailing rows (e.g. row 22 `오늘의집` with empty url & empty basis)
      const resolved = resolveCanonicalPlatform(rawName)
      const existing = byCode.get(resolved.code)
      if (existing) {
        // Fill any missing fields from older docs or duplicate rows without clobbering richer data
        if (!existing.adminUrl && adminUrl) existing.adminUrl = adminUrl
        if (!existing.payoutBasis && payoutBasis) existing.payoutBasis = payoutBasis
        if (!existing.businessRegNo && businessRegNo) existing.businessRegNo = businessRegNo
        if (!existing.requiresApplication && appParsed.required) {
          existing.requiresApplication = true
          existing.applicationNote = appParsed.note
        }
        continue
      }

      const def = resolved.def
      const effectiveAdminUrl = adminUrl || def?.defaultAdminUrl || null
      const effectivePayoutBasis = payoutBasis || def?.defaultPayoutBasis || null
      const effectiveInvoiceMethod = rawInvoiceMethod || def?.defaultInvoiceMethod || '자동발행'
      const requiresManualInvoice = isManualInvoiceMethod(effectiveInvoiceMethod)

      byCode.set(resolved.code, {
        externalKey: `platform:${resolved.code}`,
        platformCode: resolved.code,
        platformName: def?.name ?? rawName,
        aliases: Array.from(new Set([rawName, ...(def?.aliases ?? [])])),
        adminUrl: effectiveAdminUrl,
        payoutBasis: effectivePayoutBasis,
        businessRegNo: businessRegNo || null,
        requiresApplication: appParsed.required,
        applicationNote: appParsed.note,
        invoiceMethod: effectiveInvoiceMethod,
        requiresManualInvoice,
        payoutScheduleType: def?.payoutScheduleType ?? 'monthly_fixed',
        payoutDay: def?.payoutDay ?? null,
        payoutDelayDays: def?.payoutDelayDays ?? 14,
        channelGroup: def?.channelGroup ?? null,
        sortOrder: def?.sortOrder ?? 100 + rowIdx,
        isActive: true,
        source: 'daou_master',
        metadata: {
          daouRawPlatformName: rawName,
          daouSourceMonth: `${doc.year}-${String(doc.month).padStart(2, '0')}`,
          daouRowIndex: rowIdx,
        },
      })
    }
  }

  const daouCount = byCode.size
  let supplementCount = 0

  for (const def of CANONICAL_PLATFORMS) {
    if (byCode.has(def.code)) continue
    const invoiceMethod = def.defaultInvoiceMethod ?? '자동발행'
    byCode.set(def.code, {
      externalKey: `platform:${def.code}`,
      platformCode: def.code,
      platformName: def.name,
      aliases: def.aliases,
      adminUrl: def.defaultAdminUrl ?? null,
      payoutBasis: def.defaultPayoutBasis ?? null,
      businessRegNo: null,
      requiresApplication: def.defaultRequiresApplication ?? false,
      applicationNote: def.defaultRequiresApplication ? 'ㅇ' : 'X',
      invoiceMethod,
      requiresManualInvoice: isManualInvoiceMethod(invoiceMethod),
      payoutScheduleType: def.payoutScheduleType,
      payoutDay: def.payoutDay,
      payoutDelayDays: def.payoutDelayDays,
      channelGroup: def.channelGroup,
      sortOrder: def.sortOrder,
      isActive: true,
      source: 'platform_supplement',
      metadata: {
        supplemented: true,
      },
    })
    supplementCount += 1
  }

  const rules = Array.from(byCode.values()).sort(
    (a, b) => (a.sortOrder ?? 100) - (b.sortOrder ?? 100) || a.platformName.localeCompare(b.platformName, 'ko'),
  )

  return { rules, daouCount, supplementCount }
}

/**
 * Parses all 2026-01 ~ 2026-12 `tables[1]` real settlement schedules from Daou JSON.
 */
export function parseDaouSettlementDocuments(docs: DaouMonthlyDocument[]): ParsedDaouBundle {
  const { rules, daouCount, supplementCount } = parseDaouPlatformRules(docs)
  const rulesByCode = new Map(rules.map((r) => [r.platformCode, r]))

  const sortedChrono = [...docs].sort((a, b) => a.year - b.year || a.month - b.month)
  const entries: SettlementCalendarEntryInput[] = []
  const byPayoutMonth: Record<string, { count: number; amountKrw: number }> = {}
  let totalAmountKrw = 0
  let carryover2027EntriesCount = 0
  let carryover2027AmountKrw = 0

  for (const doc of sortedChrono) {
    const docYm = `${doc.year}-${String(doc.month).padStart(2, '0')}`
    const t1 = doc.tables?.[1]
    if (!Array.isArray(t1)) continue

    for (let rowIdx = 0; rowIdx < t1.length; rowIdx++) {
      const row = t1[rowIdx]
      if (!Array.isArray(row) || row.length === 0) continue

      const cells =
        rowIdx === 0
          ? row.map((cell) => extractAfterHeaderNewline(cell))
          : row.map((cell) => cleanOuterQuotes(cell))

      const rawLabel = cleanDaouCell(cells[0] ?? '')
      const rawDate = cleanDaouCell(cells[1] ?? '')
      const rawAmount = cleanDaouCell(cells[2] ?? '')
      const rawInvoice = cleanDaouCell(cells[3] ?? '')
      const rawDeposit = cleanDaouCell(cells[4] ?? '')

      // Skip placeholder `.` row, blank rows, and `합계 : ...` summary footer rows
      if (
        !rawLabel ||
        rawLabel === '.' ||
        rawLabel.includes('합계') ||
        rawAmount.includes('합계')
      ) {
        continue
      }

      const amount = parseWonAmount(rawAmount)
      if (!isValidYmd(rawDate)) {
        continue
      }
      if (amount === 0 && rawLabel === '.') {
        continue
      }

      const resolved = resolveCanonicalPlatform(rawLabel)
      const matchedRule = rulesByCode.get(resolved.code)
      const invoiceMethod = matchedRule?.invoiceMethod ?? '홈택스'
      const requiresApplication = matchedRule?.requiresApplication ?? false

      const invoiceStatus =
        rawInvoice === '발행완료'
          ? 'issued'
          : rawInvoice === '자동발행'
            ? 'auto'
            : !isManualInvoiceMethod(invoiceMethod)
              ? 'auto'
              : 'pending'

      const depositStatus =
        rawDeposit === '입금완료' || rawDeposit === '확인완료' ? 'confirmed' : 'pending'

      // If invoice is already issued in Daou actual ledger, treat application as applied
      const applicationStatus = requiresApplication
        ? invoiceStatus === 'issued'
          ? 'applied'
          : 'pending'
        : 'not_required'

      const externalKey = `daou:${docYm}:r${rowIdx}`

      entries.push({
        externalKey,
        platformCode: resolved.code,
        platformName: matchedRule?.platformName ?? resolved.name,
        rawLabel,
        sourceMonth: docYm,
        payoutDate: rawDate,
        recordType: 'actual',
        expectedAmount: amount,
        actualAmount: depositStatus === 'confirmed' ? amount : null,
        requiresApplication,
        applicationStatus,
        invoiceMethod,
        invoiceStatus,
        depositStatus,
        adminUrl: matchedRule?.adminUrl ?? null,
        source: 'daou_2026',
        memo:
          rawLabel !== (matchedRule?.platformName ?? resolved.name)
            ? `다우오피스 ${docYm} 실정산 (${rawLabel})`
            : `다우오피스 ${docYm} 실정산`,
        metadata: {
          daouDocumentId: String(doc.id),
          daouDocMonth: docYm,
          daouRowIndex: rowIdx,
          daouRawInvoiceStatus: rawInvoice || '선택안함',
          daouRawDepositStatus: rawDeposit || '선택안함',
        },
        createdBy: 'bot:daou-settlement-import',
      })

      totalAmountKrw += amount
      const payoutYm = rawDate.slice(0, 7)
      byPayoutMonth[payoutYm] = byPayoutMonth[payoutYm] ?? { count: 0, amountKrw: 0 }
      byPayoutMonth[payoutYm].count += 1
      byPayoutMonth[payoutYm].amountKrw += amount

      if (payoutYm.startsWith('2027-')) {
        carryover2027EntriesCount += 1
        carryover2027AmountKrw += amount
      }
    }
  }

  return {
    rules,
    entries,
    stats: {
      documentsProcessed: sortedChrono.length,
      daouPlatformRulesCount: daouCount,
      supplementPlatformRulesCount: supplementCount,
      totalPlatformRulesCount: rules.length,
      totalEntriesCount: entries.length,
      totalAmountKrw,
      carryover2027EntriesCount,
      carryover2027AmountKrw,
      byPayoutMonth,
    },
  }
}

/**
 * Computes the deterministic payout date inside `targetMonth` (YYYY-MM) for a platform rule,
 * strictly observing Korean weekends and public holidays (e.g., 2027-01-01 New Year's Day).
 */
export function computeProjectedPayoutDate(
  targetMonth: string,
  rule: Pick<SettlementPlatformRuleInput, 'platformCode' | 'payoutScheduleType' | 'payoutDay'>,
): string {
  const { lastDay } = getMonthDateBounds(targetMonth)
  const clampDay = (day: number) =>
    `${targetMonth}-${String(Math.min(Math.max(1, day), lastDay)).padStart(2, '0')}`

  switch (rule.payoutScheduleType) {
    case 'monthly_business_day':
      return nthBusinessDayOfMonth(targetMonth, rule.payoutDay ?? 5)
    case 'monthly_fixed_prev_biz':
      return shiftToBusinessDay(clampDay(rule.payoutDay ?? 10), 'prev')
    case 'monthly_fixed_next_biz':
      return shiftToBusinessDay(clampDay(rule.payoutDay ?? 10), 'next')
    case 'first_wednesday_after_day':
      return firstWeekdayAfterDay(targetMonth, rule.payoutDay ?? 5, 3)
    case 'month_end_prev_biz':
      return lastBusinessDayOfMonth(targetMonth)
    case 'weekly':
      return shiftToBusinessDay(clampDay(rule.payoutDay ?? 6), 'next')
    case 'biweekly':
      // When carryover rows already exist on 1st/2nd week (e.g. 오너클랜 1/6, 1/13), remainder lands on 3rd week
      return shiftToBusinessDay(clampDay(rule.payoutDay ?? 20), 'next')
    case 'on_request':
      return shiftToBusinessDay(clampDay(rule.payoutDay ?? 5), 'next')
    case 'after_invoice':
      return shiftToBusinessDay(clampDay(rule.payoutDay ?? 15), 'prev')
    case 'monthly_fixed':
    default:
      return shiftToBusinessDay(clampDay(rule.payoutDay ?? 15), 'prev')
  }
}

/**
 * Generates idempotent projected settlement entries for `targetMonth` (e.g., `2027-01`)
 * from the previous month's `sales_report_channel_rows` (`2026-12-31_final`), respecting
 * any existing actual Daou settlement entries already scheduled in `targetMonth`.
 */
export function generateProjectedSettlementsFromSalesReport(params: {
  targetMonth: string
  sourceMonth: string
  snapshotKey?: string | null
  channelRows: SalesReportChannelSettlementRow[]
  rules: SettlementPlatformRuleInput[]
  existingActualEntries: Array<{
    platformCode: string
    payoutDate: string
    expectedAmount: number
  }>
}): {
  projectedEntries: SettlementCalendarEntryInput[]
  skippedPlatforms: Array<{ platformCode: string; platformName: string; reason: string }>
} {
  const { targetMonth, sourceMonth, snapshotKey, channelRows, rules, existingActualEntries } = params
  const rulesByCode = new Map(rules.map((r) => [r.platformCode, r]))

  // Aggregate expectedSettlementKrw by canonical platformCode
  const byPlatform = new Map<
    string,
    { platformName: string; totalExpectedKrw: number; sourceSites: string[] }
  >()

  for (const row of channelRows) {
    if (row.excludedFromSubtotal) continue
    const site = cleanDaouCell(row.siteName)
    if (!site || site.includes('합계') || site.includes('소계') || site.includes('총계')) continue
    const amount = Math.round(Number(row.expectedSettlementKrw) || 0)
    if (amount <= 0) continue

    const resolved = resolveCanonicalPlatform(site)
    const rule = rulesByCode.get(resolved.code)
    const canonicalName = rule?.platformName ?? resolved.name
    const existing = byPlatform.get(resolved.code) ?? {
      platformName: canonicalName,
      totalExpectedKrw: 0,
      sourceSites: [],
    }
    existing.totalExpectedKrw += amount
    if (!existing.sourceSites.includes(site)) existing.sourceSites.push(site)
    byPlatform.set(resolved.code, existing)
  }

  // Sum existing actual entries per platform in targetMonth to avoid double-counting carryover real settlements
  const actualByPlatform = new Map<string, { sum: number; dates: Set<string>; count: number }>()
  for (const act of existingActualEntries) {
    if (!act.payoutDate.startsWith(`${targetMonth}-`)) continue
    const acc = actualByPlatform.get(act.platformCode) ?? {
      sum: 0,
      dates: new Set<string>(),
      count: 0,
    }
    acc.sum += Number(act.expectedAmount) || 0
    acc.dates.add(act.payoutDate)
    acc.count += 1
    actualByPlatform.set(act.platformCode, acc)
  }

  const projectedEntries: SettlementCalendarEntryInput[] = []
  const skippedPlatforms: Array<{ platformCode: string; platformName: string; reason: string }> = []

  for (const [platformCode, agg] of byPlatform.entries()) {
    const rule = rulesByCode.get(platformCode)
    const actualInfo = actualByPlatform.get(platformCode)

    let projectedAmount = agg.totalExpectedKrw
    let carryoverMemoSuffix = ''

    if (actualInfo && actualInfo.count > 0) {
      const remaining = Math.round(agg.totalExpectedKrw - actualInfo.sum)
      if (remaining <= 0) {
        skippedPlatforms.push({
          platformCode,
          platformName: agg.platformName,
          reason: `확정 실정산 ${actualInfo.count}건(${Math.round(actualInfo.sum).toLocaleString('ko-KR')}원)이 이미 반영됨`,
        })
        continue
      }
      projectedAmount = remaining
      carryoverMemoSuffix = ` · 다우 실정산 ${actualInfo.count}건(${Math.round(actualInfo.sum).toLocaleString('ko-KR')}원) 차감 잔여분`
    }

    let payoutDate = computeProjectedPayoutDate(targetMonth, {
      platformCode,
      payoutScheduleType: rule?.payoutScheduleType ?? 'monthly_fixed_prev_biz',
      payoutDay: rule?.payoutDay ?? 15,
    })

    // Never collide with an existing actual payout date for the same platform (e.g. 오너클랜 1/6, 1/13 -> shift remainder to 1/20)
    if (actualInfo?.dates.has(payoutDate)) {
      const nextWeekDay = Math.min(28, Number(payoutDate.slice(8, 10)) + 7)
      payoutDate = shiftToBusinessDay(
        `${targetMonth}-${String(nextWeekDay).padStart(2, '0')}`,
        'next',
      )
    }

    const requiresApplication = rule?.requiresApplication ?? false
    const invoiceMethod = rule?.invoiceMethod ?? '자동발행'
    const manualInvoice = isManualInvoiceMethod(invoiceMethod)

    projectedEntries.push({
      externalKey: `proj:${targetMonth}:from-${sourceMonth}:${platformCode}`,
      platformCode,
      platformName: agg.platformName,
      rawLabel: agg.sourceSites.join(', '),
      sourceMonth,
      payoutDate,
      recordType: 'projected',
      expectedAmount: projectedAmount,
      actualAmount: null,
      requiresApplication,
      applicationStatus: requiresApplication ? 'pending' : 'not_required',
      invoiceMethod,
      invoiceStatus: manualInvoice ? 'pending' : 'auto',
      depositStatus: 'pending',
      adminUrl: rule?.adminUrl ?? null,
      source: 'sales_report_projection',
      memo: `${sourceMonth} 마감 매출보고(${snapshotKey ?? 'final'}) 예상정산금 기준${carryoverMemoSuffix}`,
      metadata: {
        snapshotKey: snapshotKey ?? null,
        sourceMonth,
        fullMonthExpectedSettlementKrw: agg.totalExpectedKrw,
        deductedActualCarryoverKrw: actualInfo?.sum ?? 0,
        sourceSites: agg.sourceSites,
      },
      createdBy: 'bot:sales-report-projection',
    })
  }

  projectedEntries.sort(
    (a, b) => a.payoutDate.localeCompare(b.payoutDate) || b.expectedAmount - a.expectedAmount,
  )

  return { projectedEntries, skippedPlatforms }
}
