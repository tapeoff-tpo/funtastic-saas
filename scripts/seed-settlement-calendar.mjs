#!/usr/bin/env node
/**
 * Unified idempotent seed CLI for Settlement Calendar (0088):
 *   1. Platform Master Guide (35 platforms: Daou tables[0] incl. row-0 오너클랜 + 펀앤 + supplemental major malls)
 *   2. 2026-01 ~ 2026-12 Real Daou Settlement Schedules (297 rows incl. 2027-01 carryover rows)
 *   3. 2027-01 Projected Settlement Schedule from `sales_report_snapshots` (`2026-12-31_final`)
 *
 * Usage:
 *   # Via Bot API (recommended right after production deploy):
 *   BOT_INGEST_API_TOKEN=... node scripts/seed-settlement-calendar.mjs \
 *     --api https://funtastic-saas-vercel.vercel.app/api/bot/analytics/settlement-calendar \
 *     [--input /Users/tapeoff/Desktop/TPO/outputs/settlement_calendar_20270101/daou_settlement_2026_full.json] \
 *     [--target-month 2027-01] [--source-month 2026-12] [--snapshot-key 2026-12-31_final] \
 *     [--dry-run] [--skip-projection]
 *
 *   # Or directly via PostgreSQL DATABASE_URL (after 0088 migration is applied):
 *   DATABASE_URL=... node scripts/seed-settlement-calendar.mjs --db [--dry-run] [--skip-projection]
 *
 *   # Or parse-only local verification (zero DB/network calls):
 *   node scripts/seed-settlement-calendar.mjs --parse-only
 */

import fs from 'node:fs'

export const DEFAULT_API_URL =
  'https://funtastic-saas-vercel.vercel.app/api/bot/analytics/settlement-calendar'

export const DEFAULT_DAOU_JSON_PATH =
  '/Users/tapeoff/Desktop/TPO/outputs/settlement_calendar_20270101/daou_settlement_2026_full.json'

const MANUAL_INVOICE_METHODS = new Set([
  '위하고',
  '홈택스',
  '팝빌',
  '자체시스템',
  '텍스빌',
  '정산요청',
  '직접발행',
])

const KR_PUBLIC_HOLIDAYS = new Set([
  '2026-01-01', '2026-02-16', '2026-02-17', '2026-02-18', '2026-03-01', '2026-03-02',
  '2026-05-05', '2026-05-24', '2026-05-25', '2026-06-06', '2026-08-15', '2026-08-17',
  '2026-09-24', '2026-09-25', '2026-09-26', '2026-10-03', '2026-10-05', '2026-10-09',
  '2026-12-25',
  '2027-01-01', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09', '2027-03-01',
  '2027-05-05', '2027-05-13', '2027-06-06', '2027-08-15', '2027-08-16', '2027-09-14',
  '2027-09-15', '2027-09-16', '2027-10-03', '2027-10-04', '2027-10-09', '2027-10-11',
  '2027-12-25',
])

const CANONICAL_PLATFORMS = [
  { code: 'ownerclan', name: '오너클랜', aliases: ['오너클랜', 'ownerclan'], channelGroup: 'B2B', payoutScheduleType: 'biweekly', payoutDay: 13, payoutDelayDays: 14, sortOrder: 1 },
  { code: 'domeggook', name: '도매꾹', aliases: ['도매꾹', '도매매', 'domeggook'], channelGroup: 'B2B', payoutScheduleType: 'weekly', payoutDay: 6, payoutDelayDays: 7, sortOrder: 2 },
  { code: 'onchannel', name: '온채널', aliases: ['온채널', 'onchannel'], channelGroup: 'B2B', payoutScheduleType: 'weekly', payoutDay: 8, payoutDelayDays: 7, sortOrder: 3 },
  { code: 'specialoffer', name: '스페셜오퍼', aliases: ['스페셜오퍼', '25.6스페셜오퍼', '25.7스페셜오퍼', 'specialoffer'], channelGroup: 'B2B', payoutScheduleType: 'monthly_fixed_next_biz', payoutDay: 11, payoutDelayDays: 11, sortOrder: 4 },
  { code: 'funn', name: '펀앤', aliases: ['펀앤', 'funN', 'funn'], channelGroup: 'B2B', payoutScheduleType: 'monthly_fixed_next_biz', payoutDay: 10, payoutDelayDays: 10, sortOrder: 5 },
  { code: 'domechango', name: '도매창고', aliases: ['도매창고', '도매창고12월', '도매창고1월', 'domechango'], channelGroup: 'B2B', payoutScheduleType: 'monthly_business_day', payoutDay: 5, payoutDelayDays: 8, sortOrder: 6 },
  { code: 'tobizon', name: '투비즈온(코워크)', aliases: ['투비즈온(코워크)', '투비즈온', '코워크', '코워크몰', '코워크몰12월', '코워크몰1월', 'tobizon'], channelGroup: 'B2B', payoutScheduleType: 'after_invoice', payoutDay: 15, payoutDelayDays: 15, sortOrder: 7 },
  { code: 'domesin', name: '도매의신', aliases: ['도매의신', '도매의신12월', '도매의신1월', 'domesin'], channelGroup: 'B2B', payoutScheduleType: 'first_wednesday_after_day', payoutDay: 5, payoutDelayDays: 10, sortOrder: 8 },
  { code: 'banana-b2b', name: '바나나B2B', aliases: ['바나나B2B', '바나나', 'banana-b2b'], channelGroup: 'B2B', payoutScheduleType: 'on_request', payoutDay: 5, payoutDelayDays: 2, sortOrder: 9 },
  { code: 'ohouse', name: '오늘의집', aliases: ['오늘의집', 'ohouse'], channelGroup: 'B2C', payoutScheduleType: 'monthly_business_day', payoutDay: 5, payoutDelayDays: 8, sortOrder: 10 },
  { code: 'cjonestyle', name: 'CJ온스타일', aliases: ['CJ오쇼핑', 'CJ온스타일', 'cjonestyle'], channelGroup: 'B2C', payoutScheduleType: 'monthly_business_day', payoutDay: 5, payoutDelayDays: 8, sortOrder: 11 },
  { code: 'kakao-gift', name: '카카오톡선물하기', aliases: ['카카오 선물하기', '카카오선물하기', '카카오톡선물하기', 'kakao-gift'], channelGroup: 'B2C', payoutScheduleType: 'monthly_fixed_prev_biz', payoutDay: 10, payoutDelayDays: 10, sortOrder: 12 },
  { code: 'ably', name: '에이블리', aliases: ['에이블리', 'ably'], channelGroup: 'B2C', payoutScheduleType: 'monthly_fixed_next_biz', payoutDay: 10, payoutDelayDays: 11, sortOrder: 13 },
  { code: 'ssg', name: 'SSG.COM (신세계)', aliases: ['신세계', '신세계몰', 'SSG.COM', 'ssg', 'ssgmall'], channelGroup: 'B2C', payoutScheduleType: 'monthly_fixed_prev_biz', payoutDay: 10, payoutDelayDays: 10, sortOrder: 14 },
  { code: 'ggumim', name: '집꾸미기', aliases: ['집꾸미기', '집꾸미기(3)', 'ggumim'], channelGroup: 'B2C', payoutScheduleType: 'monthly_fixed_prev_biz', payoutDay: 15, payoutDelayDays: 15, sortOrder: 15 },
  { code: 'hmall', name: '현대홈쇼핑', aliases: ['현대홈쇼핑', '현대홈쇼핑(3)', '현대', 'hyundai-hmall', 'hmall'], channelGroup: 'B2C', payoutScheduleType: 'monthly_fixed_prev_biz', payoutDay: 27, payoutDelayDays: 27, sortOrder: 16 },
  { code: 'nsmall', name: 'NS홈쇼핑', aliases: ['NS홈쇼핑', 'NS홈쇼핑(신)', 'NS몰', 'NS', 'ns', 'ns홈쇼핑', '엔에스홈쇼핑', 'nsmall'], channelGroup: 'B2C', payoutScheduleType: 'monthly_fixed_prev_biz', payoutDay: 20, payoutDelayDays: 20, sortOrder: 17 },
  { code: '10x10', name: '텐바이텐', aliases: ['텐바이텐', '10x10'], channelGroup: 'B2C', payoutScheduleType: 'month_end_prev_biz', payoutDay: 31, payoutDelayDays: 30, sortOrder: 18 },
  { code: '1300k', name: '1300K', aliases: ['1300K', '1300k'], channelGroup: 'B2C', payoutScheduleType: 'month_end_prev_biz', payoutDay: 31, payoutDelayDays: 30, sortOrder: 19 },
  { code: 'gsshop', name: 'GS shop (지에스홈쇼핑)', aliases: ['지에스홈쇼핑', 'GS shop', 'GS홈쇼핑', 'gs-shop', 'gsshop'], channelGroup: 'B2C', payoutScheduleType: 'monthly_business_day', payoutDay: 6, payoutDelayDays: 10, sortOrder: 20 },
  { code: '10000recipe', name: '만개의레시피', aliases: ['만개의레시피', '만개스토어', '10000recipe'], channelGroup: 'B2C', payoutScheduleType: 'monthly_fixed_next_biz', payoutDay: 10, payoutDelayDays: 10, sortOrder: 21 },
  { code: '11st-shooting', name: '11번가 슈팅배송', aliases: ['슈팅배송', '11번가 슈팅배송', '11st-shooting'], channelGroup: 'SPECIAL', payoutScheduleType: 'monthly_fixed_prev_biz', payoutDay: 30, payoutDelayDays: 30, sortOrder: 22 },
  { code: 'kakao-store', name: '카카오톡스토어', aliases: ['카카오', '카카오톡스토어', '카카오톡스토어_프로모션', 'kakao-store'], channelGroup: 'B2C', payoutScheduleType: 'monthly_fixed_prev_biz', payoutDay: 10, payoutDelayDays: 10, sortOrder: 23, defaultAdminUrl: 'https://store-sell.kakao.com/', defaultPayoutBasis: '매월 10일 (전영업일) / 구매확정 익영업일 수시', defaultRequiresApplication: false, defaultInvoiceMethod: '자동발행' },
  { code: 'coupang-rocket', name: '쿠팡 로켓배송(신)', aliases: ['쿠팡 로켓배송(신)', '쿠팡 로켓배송', '로켓배송', 'coupang-rocket'], channelGroup: 'SPECIAL', payoutScheduleType: 'monthly_fixed_prev_biz', payoutDay: 25, payoutDelayDays: 25, sortOrder: 24, defaultAdminUrl: 'https://supplier.coupang.com/', defaultPayoutBasis: '매입 확정 익월 25일 (전영업일, 쿠팡 서플라이어 허브)', defaultRequiresApplication: false, defaultInvoiceMethod: '자동발행' },
  { code: 'coupang-wing', name: '쿠팡 마켓플레이스(윙)', aliases: ['쿠팡', '쿠팡 마켓플레이스(윙)', '쿠팡 윙', 'coupang', 'coupang-wing'], channelGroup: 'B2C', payoutScheduleType: 'monthly_fixed_prev_biz', payoutDay: 15, payoutDelayDays: 15, sortOrder: 25, defaultAdminUrl: 'https://wing.coupang.com/', defaultPayoutBasis: '주정산 70% + 익월 15일(전영업일) 월정산 잔액 입금', defaultRequiresApplication: false, defaultInvoiceMethod: '자동발행' },
  { code: 'naver', name: '네이버 스마트스토어', aliases: ['네이버 스마트스토어', '스마트스토어', '스마트스토어_생활살림', '벨로드 스마트스토어', '네이버 풀필먼트', 'naver'], channelGroup: 'B2C', payoutScheduleType: 'monthly_fixed_next_biz', payoutDay: 5, payoutDelayDays: 3, sortOrder: 26, defaultAdminUrl: 'https://sell.smartstore.naver.com/', defaultPayoutBasis: '구매확정 익영업일 수시 정산 (네이버페이 빠른정산 포함)', defaultRequiresApplication: false, defaultInvoiceMethod: '자동발행' },
  { code: 'toss-shopping', name: '토스쇼핑', aliases: ['토스쇼핑', '토스', 'toss-shopping'], channelGroup: 'B2C', payoutScheduleType: 'monthly_fixed_next_biz', payoutDay: 7, payoutDelayDays: 7, sortOrder: 27, defaultAdminUrl: 'https://shopping-seller.toss.im/', defaultPayoutBasis: '구매확정 후 3영업일 / 주간 정산 입금', defaultRequiresApplication: false, defaultInvoiceMethod: '자동발행' },
  { code: 'funtastic-b2b', name: '펀타스틱 B2B', aliases: ['펀타스틱 B2B', '펀타스틱 퍼스트몰', 'funtastic-b2b'], channelGroup: 'B2B', payoutScheduleType: 'monthly_fixed_next_biz', payoutDay: 5, payoutDelayDays: 5, sortOrder: 28, defaultAdminUrl: 'https://funtastic.co.kr/', defaultPayoutBasis: '자사 B2B 도매몰 결제/입금 확인 수시 정산', defaultRequiresApplication: false, defaultInvoiceMethod: '홈택스' },
  { code: 'esm', name: 'ESM (G마켓·옥션)', aliases: ['ESM옥션', 'ESM지마켓', '옥션', '지마켓', 'G마켓', '스마일배송', '스마일배송(옥션,지마켓)', 'gmarket', 'auction', 'esm'], channelGroup: 'B2C', payoutScheduleType: 'monthly_fixed_next_biz', payoutDay: 6, payoutDelayDays: 3, sortOrder: 29, defaultAdminUrl: 'https://www.esmplus.com/', defaultPayoutBasis: '구매확정 익영업일 수시 정산 (ESM+)', defaultRequiresApplication: false, defaultInvoiceMethod: '자동발행' },
  { code: 'zigzag', name: '카카오스타일 (지그재그)', aliases: ['카카오스타일 (지그재그, 포스티)', '카카오스타일', '지그재그', 'zigzag'], channelGroup: 'B2C', payoutScheduleType: 'monthly_fixed_prev_biz', payoutDay: 10, payoutDelayDays: 10, sortOrder: 30, defaultAdminUrl: 'https://partners.kakaostyle.com/', defaultPayoutBasis: '매월 10일 (전영업일) / 주정산 입금', defaultRequiresApplication: false, defaultInvoiceMethod: '자동발행' },
  { code: '11st', name: '11번가', aliases: ['11번가', '11st'], channelGroup: 'B2C', payoutScheduleType: 'monthly_fixed_next_biz', payoutDay: 6, payoutDelayDays: 3, sortOrder: 31, defaultAdminUrl: 'https://soffice.11st.co.kr/', defaultPayoutBasis: '구매확정 익영업일 수시 정산 (셀러오피스)', defaultRequiresApplication: false, defaultInvoiceMethod: '자동발행' },
  { code: 'always', name: '올웨이즈', aliases: ['올웨이즈', 'always'], channelGroup: 'B2C', payoutScheduleType: 'monthly_fixed_prev_biz', payoutDay: 8, payoutDelayDays: 7, sortOrder: 32, defaultAdminUrl: 'https://seller.alwayzshop.com/', defaultPayoutBasis: '구매확정 기준 주간 정산 입금', defaultRequiresApplication: false, defaultInvoiceMethod: '자동발행' },
  { code: 'shoppling', name: '샵플링', aliases: ['샵플링', '4월 샵플링', 'shoppling'], channelGroup: 'B2B', payoutScheduleType: 'after_invoice', payoutDay: 15, payoutDelayDays: 15, sortOrder: 33, defaultPayoutBasis: '세금계산서 발행 후 정산 입금', defaultRequiresApplication: true, defaultInvoiceMethod: '홈택스' },
  { code: 'topcommerce', name: '탑커머스', aliases: ['탑커머스', '탑커머스12월', '탑커머스1월', 'topcommerce'], channelGroup: 'B2B', payoutScheduleType: 'after_invoice', payoutDay: 15, payoutDelayDays: 15, sortOrder: 34, defaultPayoutBasis: '세금계산서 발행 후 순차 입금', defaultRequiresApplication: true, defaultInvoiceMethod: '홈택스' },
  { code: 'officehub', name: '오피스허브', aliases: ['오피스허브', 'officehub'], channelGroup: 'B2B', payoutScheduleType: 'after_invoice', payoutDay: 20, payoutDelayDays: 20, sortOrder: 35, defaultPayoutBasis: '세금계산서 발행 후 정산 입금', defaultRequiresApplication: true, defaultInvoiceMethod: '홈택스' },
]

const DEF_BY_CODE = new Map(CANONICAL_PLATFORMS.map((d) => [d.code, d]))

function cleanCell(raw) {
  return String(raw ?? '')
    .replace(/[\u00a0\u200b]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim()
}

function cleanOuterQuotes(raw) {
  const t = cleanCell(raw)
  return t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1).trim() : t
}

function extractAfterNewline(raw) {
  const text = String(raw ?? '').replace(/[\u00a0\u200b]/g, ' ')
  const nl = text.indexOf('\n')
  return nl === -1 ? '' : cleanOuterQuotes(text.slice(nl + 1))
}

function isManualInvoice(method) {
  const m = (method ?? '').trim()
  if (!m || m === '자동발행' || m === '불필요') return false
  return MANUAL_INVOICE_METHODS.has(m) || !m.includes('자동')
}

function normToken(s) {
  return cleanCell(s).toLowerCase().replace(/\s+/g, '').replace(/[()[\].,_-]/g, '')
}

function resolvePlatform(rawName) {
  const cleaned = cleanCell(rawName)
  const token = normToken(cleaned)
  for (const def of CANONICAL_PLATFORMS) {
    if (normToken(def.code) === token || normToken(def.name) === token) return { code: def.code, name: def.name, def }
    for (const a of def.aliases) {
      if (normToken(a) === token) return { code: def.code, name: def.name, def }
    }
  }
  const lower = cleaned.toLowerCase()
  if (lower.includes('오너클랜')) return { code: 'ownerclan', name: '오너클랜', def: DEF_BY_CODE.get('ownerclan') }
  if (lower.includes('도매꾹') || lower.includes('도매매')) return { code: 'domeggook', name: '도매꾹', def: DEF_BY_CODE.get('domeggook') }
  if (lower.includes('온채널')) return { code: 'onchannel', name: '온채널', def: DEF_BY_CODE.get('onchannel') }
  if (lower.includes('스페셜오퍼')) return { code: 'specialoffer', name: '스페셜오퍼', def: DEF_BY_CODE.get('specialoffer') }
  if (lower.includes('펀앤') || lower === 'funn') return { code: 'funn', name: '펀앤', def: DEF_BY_CODE.get('funn') }
  if (lower.includes('도매창고')) return { code: 'domechango', name: '도매창고', def: DEF_BY_CODE.get('domechango') }
  if (lower.includes('투비즈온') || lower.includes('코워크')) return { code: 'tobizon', name: '투비즈온(코워크)', def: DEF_BY_CODE.get('tobizon') }
  if (lower.includes('도매의신')) return { code: 'domesin', name: '도매의신', def: DEF_BY_CODE.get('domesin') }
  if (lower.includes('바나나')) return { code: 'banana-b2b', name: '바나나B2B', def: DEF_BY_CODE.get('banana-b2b') }
  if (lower.includes('오늘의집')) return { code: 'ohouse', name: '오늘의집', def: DEF_BY_CODE.get('ohouse') }
  if (lower.includes('cj오쇼핑') || lower.includes('cj온스타일') || lower.includes('cjonstyle')) return { code: 'cjonestyle', name: 'CJ온스타일', def: DEF_BY_CODE.get('cjonestyle') }
  if (lower.includes('선물하기')) return { code: 'kakao-gift', name: '카카오톡선물하기', def: DEF_BY_CODE.get('kakao-gift') }
  if (lower.includes('카카오스타일') || lower.includes('지그재그')) return { code: 'zigzag', name: '카카오스타일 (지그재그)', def: DEF_BY_CODE.get('zigzag') }
  if (lower.includes('카카오')) return { code: 'kakao-store', name: '카카오톡스토어', def: DEF_BY_CODE.get('kakao-store') }
  if (lower.includes('에이블리')) return { code: 'ably', name: '에이블리', def: DEF_BY_CODE.get('ably') }
  if (lower.includes('신세계') || lower.includes('ssg')) return { code: 'ssg', name: 'SSG.COM (신세계)', def: DEF_BY_CODE.get('ssg') }
  if (lower.includes('집꾸미기')) return { code: 'ggumim', name: '집꾸미기', def: DEF_BY_CODE.get('ggumim') }
  if (lower.includes('현대')) return { code: 'hmall', name: '현대홈쇼핑', def: DEF_BY_CODE.get('hmall') }
  if (lower === 'ns' || lower.includes('ns홈쇼핑') || lower.includes('ns몰') || lower.includes('엔에스')) return { code: 'nsmall', name: 'NS홈쇼핑', def: DEF_BY_CODE.get('nsmall') }
  if (lower.includes('텐바이텐') || lower.includes('10x10')) return { code: '10x10', name: '텐바이텐', def: DEF_BY_CODE.get('10x10') }
  if (lower.includes('1300k')) return { code: '1300k', name: '1300K', def: DEF_BY_CODE.get('1300k') }
  if (lower.includes('지에스') || lower.includes('gs shop') || lower.includes('gs홈쇼핑')) return { code: 'gsshop', name: 'GS shop (지에스홈쇼핑)', def: DEF_BY_CODE.get('gsshop') }
  if (lower.includes('만개')) return { code: '10000recipe', name: '만개의레시피', def: DEF_BY_CODE.get('10000recipe') }
  if (lower.includes('슈팅배송')) return { code: '11st-shooting', name: '11번가 슈팅배송', def: DEF_BY_CODE.get('11st-shooting') }
  if (lower.includes('11번가')) return { code: '11st', name: '11번가', def: DEF_BY_CODE.get('11st') }
  if (lower.includes('로켓배송') || lower.includes('로켓')) return { code: 'coupang-rocket', name: '쿠팡 로켓배송(신)', def: DEF_BY_CODE.get('coupang-rocket') }
  if (lower.includes('쿠팡') || lower.includes('coupang')) return { code: 'coupang-wing', name: '쿠팡 마켓플레이스(윙)', def: DEF_BY_CODE.get('coupang-wing') }
  if (lower.includes('스마트스토어') || lower.includes('네이버')) return { code: 'naver', name: '네이버 스마트스토어', def: DEF_BY_CODE.get('naver') }
  if (lower.includes('토스')) return { code: 'toss-shopping', name: '토스쇼핑', def: DEF_BY_CODE.get('toss-shopping') }
  if (lower.includes('펀타스틱')) return { code: 'funtastic-b2b', name: '펀타스틱 B2B', def: DEF_BY_CODE.get('funtastic-b2b') }
  if (lower.includes('esm') || lower.includes('지마켓') || lower.includes('옥션') || lower.includes('스마일배송')) return { code: 'esm', name: 'ESM (G마켓·옥션)', def: DEF_BY_CODE.get('esm') }
  if (lower.includes('올웨이즈')) return { code: 'always', name: '올웨이즈', def: DEF_BY_CODE.get('always') }
  if (lower.includes('샵플링')) return { code: 'shoppling', name: '샵플링', def: DEF_BY_CODE.get('shoppling') }
  if (lower.includes('탑커머스')) return { code: 'topcommerce', name: '탑커머스', def: DEF_BY_CODE.get('topcommerce') }
  if (lower.includes('오피스허브')) return { code: 'officehub', name: '오피스허브', def: DEF_BY_CODE.get('officehub') }
  const slug = cleaned.toLowerCase().replace(/[^a-z0-9가-힣]+/g, '-').replace(/^-+|-+$/g, '') || 'other'
  return { code: slug, name: cleaned || '기타 플랫폼', def: null }
}

function parseWon(raw) {
  const num = cleanCell(raw).replace(/[^0-9-]/g, '')
  if (!num || num === '-') return 0
  const n = Number(num)
  return Number.isFinite(n) ? n : 0
}

function isBusinessDay(ymd) {
  const [y, m, d] = ymd.split('-').map(Number)
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  if (dow === 0 || dow === 6) return false
  return !KR_PUBLIC_HOLIDAYS.has(ymd)
}

function fmtUtc(dt) {
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
}

function shiftBiz(ymd, dir) {
  const [y, m, d] = ymd.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  const step = dir === 'prev' ? -1 : 1
  for (let i = 0; i < 15; i++) {
    const c = fmtUtc(dt)
    if (isBusinessDay(c)) return c
    dt.setUTCDate(dt.getUTCDate() + step)
  }
  return ymd
}

function nthBizDay(ym, nth) {
  const [y, m] = ym.split('-').map(Number)
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate()
  let cnt = 0
  for (let day = 1; day <= lastDay; day++) {
    const ymd = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    if (isBusinessDay(ymd)) {
      cnt += 1
      if (cnt === nth) return ymd
    }
  }
  return shiftBiz(`${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`, 'prev')
}

function firstWeekdayAfter(ym, afterDay, dow) {
  const [y, m] = ym.split('-').map(Number)
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate()
  for (let day = Math.min(afterDay + 1, lastDay); day <= lastDay; day++) {
    const dt = new Date(Date.UTC(y, m - 1, day))
    if (dt.getUTCDay() === dow) {
      const ymd = fmtUtc(dt)
      return isBusinessDay(ymd) ? ymd : shiftBiz(ymd, 'next')
    }
  }
  return shiftBiz(`${y}-${String(m).padStart(2, '0')}-${String(Math.min(afterDay + 2, lastDay)).padStart(2, '0')}`, 'next')
}

function computeProjectedDate(targetMonth, rule) {
  const [y, m] = targetMonth.split('-').map(Number)
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const clamp = (d) => `${targetMonth}-${String(Math.min(Math.max(1, d), lastDay)).padStart(2, '0')}`
  switch (rule.payoutScheduleType) {
    case 'monthly_business_day': return nthBizDay(targetMonth, rule.payoutDay ?? 5)
    case 'monthly_fixed_prev_biz': return shiftBiz(clamp(rule.payoutDay ?? 10), 'prev')
    case 'monthly_fixed_next_biz': return shiftBiz(clamp(rule.payoutDay ?? 10), 'next')
    case 'first_wednesday_after_day': return firstWeekdayAfter(targetMonth, rule.payoutDay ?? 5, 3)
    case 'month_end_prev_biz': return shiftBiz(clamp(lastDay), 'prev')
    case 'weekly': return shiftBiz(clamp(rule.payoutDay ?? 6), 'next')
    case 'biweekly': return shiftBiz(clamp(rule.payoutDay ?? 20), 'next')
    case 'on_request': return shiftBiz(clamp(rule.payoutDay ?? 5), 'next')
    case 'after_invoice': return shiftBiz(clamp(rule.payoutDay ?? 15), 'prev')
    default: return shiftBiz(clamp(rule.payoutDay ?? 15), 'prev')
  }
}

export function parseDaouSettlementJson(docs) {
  const newestFirst = [...docs].sort((a, b) => b.year - a.year || b.month - a.month)
  const byCode = new Map()

  for (const doc of newestFirst) {
    const t0 = doc.tables?.[0]
    if (!Array.isArray(t0)) continue
    for (let rowIdx = 0; rowIdx < t0.length; rowIdx++) {
      const row = t0[rowIdx]
      if (!Array.isArray(row) || row.length === 0) continue
      const cells = rowIdx === 0 ? row.map(extractAfterNewline) : row.map(cleanOuterQuotes)
      const rawName = cells[0] ?? ''
      if (!rawName || rawName === '플랫폼') continue

      const adminUrl = cells[1] ? cleanCell(cells[1]) : null
      const payoutBasis = cells[2] ? cleanOuterQuotes(cells[2]) : null
      const businessRegNo = cells[3] ? cleanCell(cells[3]) : null
      const appNote = cleanCell(cells[4] ?? '') || '선택안함'
      const requiresApplication = appNote === 'ㅇ' || appNote.toUpperCase() === 'O' || appNote.includes('필요')
      const rawInv = cleanCell(cells[5] ?? '') || '자동발행'

      const resolved = resolvePlatform(rawName)
      const existing = byCode.get(resolved.code)
      if (existing) {
        if (!existing.adminUrl && adminUrl) existing.adminUrl = adminUrl
        if (!existing.payoutBasis && payoutBasis) existing.payoutBasis = payoutBasis
        if (!existing.businessRegNo && businessRegNo) existing.businessRegNo = businessRegNo
        if (!existing.requiresApplication && requiresApplication) {
          existing.requiresApplication = true
          existing.applicationNote = appNote
        }
        continue
      }

      const def = resolved.def
      const invoiceMethod = rawInv || def?.defaultInvoiceMethod || '자동발행'
      byCode.set(resolved.code, {
        externalKey: `platform:${resolved.code}`,
        platformCode: resolved.code,
        platformName: def?.name ?? rawName,
        aliases: Array.from(new Set([rawName, ...(def?.aliases ?? [])])),
        adminUrl: adminUrl || def?.defaultAdminUrl || null,
        payoutBasis: payoutBasis || def?.defaultPayoutBasis || null,
        businessRegNo: businessRegNo || null,
        requiresApplication,
        applicationNote: appNote,
        invoiceMethod,
        requiresManualInvoice: isManualInvoice(invoiceMethod),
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

  const daouPlatformRulesCount = byCode.size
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
      requiresManualInvoice: isManualInvoice(invoiceMethod),
      payoutScheduleType: def.payoutScheduleType,
      payoutDay: def.payoutDay,
      payoutDelayDays: def.payoutDelayDays,
      channelGroup: def.channelGroup,
      sortOrder: def.sortOrder,
      isActive: true,
      source: 'platform_supplement',
      metadata: { supplemented: true },
    })
  }

  const rules = Array.from(byCode.values()).sort(
    (a, b) => a.sortOrder - b.sortOrder || a.platformName.localeCompare(b.platformName, 'ko'),
  )
  const rulesByCode = new Map(rules.map((r) => [r.platformCode, r]))

  const chrono = [...docs].sort((a, b) => a.year - b.year || a.month - b.month)
  const entries = []
  let totalAmountKrw = 0
  let carryover2027EntriesCount = 0
  let carryover2027AmountKrw = 0

  for (const doc of chrono) {
    const docYm = `${doc.year}-${String(doc.month).padStart(2, '0')}`
    const t1 = doc.tables?.[1]
    if (!Array.isArray(t1)) continue

    for (let rowIdx = 0; rowIdx < t1.length; rowIdx++) {
      const row = t1[rowIdx]
      if (!Array.isArray(row) || row.length === 0) continue
      const cells = rowIdx === 0 ? row.map(extractAfterNewline) : row.map(cleanOuterQuotes)
      const rawLabel = cleanCell(cells[0] ?? '')
      const rawDate = cleanCell(cells[1] ?? '')
      const rawAmount = cleanCell(cells[2] ?? '')
      const rawInvoice = cleanCell(cells[3] ?? '')
      const rawDeposit = cleanCell(cells[4] ?? '')

      if (!rawLabel || rawLabel === '.' || rawLabel.includes('합계') || rawAmount.includes('합계')) continue
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) continue

      const amount = parseWon(rawAmount)
      const resolved = resolvePlatform(rawLabel)
      const rule = rulesByCode.get(resolved.code)
      const invoiceMethod = rule?.invoiceMethod ?? '홈택스'
      const requiresApplication = rule?.requiresApplication ?? false
      const invoiceStatus =
        rawInvoice === '발행완료'
          ? 'issued'
          : rawInvoice === '자동발행'
            ? 'auto'
            : !isManualInvoice(invoiceMethod)
              ? 'auto'
              : 'pending'
      const depositStatus = rawDeposit === '입금완료' || rawDeposit === '확인완료' ? 'confirmed' : 'pending'
      const applicationStatus = requiresApplication ? (invoiceStatus === 'issued' ? 'applied' : 'pending') : 'not_required'

      entries.push({
        externalKey: `daou:${docYm}:r${rowIdx}`,
        platformCode: resolved.code,
        platformName: rule?.platformName ?? resolved.name,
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
        adminUrl: rule?.adminUrl ?? null,
        source: 'daou_2026',
        memo:
          rawLabel !== (rule?.platformName ?? resolved.name)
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
      if (rawDate.startsWith('2027-')) {
        carryover2027EntriesCount += 1
        carryover2027AmountKrw += amount
      }
    }
  }

  return {
    rules,
    entries,
    stats: {
      documentsProcessed: chrono.length,
      daouPlatformRulesCount,
      supplementPlatformRulesCount: rules.length - daouPlatformRulesCount,
      totalPlatformRulesCount: rules.length,
      totalEntriesCount: entries.length,
      totalAmountKrw,
      carryover2027EntriesCount,
      carryover2027AmountKrw,
    },
  }
}

function parseArgs(argv) {
  const args = {
    input: DEFAULT_DAOU_JSON_PATH,
    api: '',
    useApi: false,
    db: false,
    parseOnly: false,
    dryRun: false,
    skipProjection: false,
    targetMonth: '2027-01',
    sourceMonth: '2026-12',
    snapshotKey: '2026-12-31_final',
    chunkSize: 60,
  }
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--input' && argv[i + 1]) args.input = argv[++i]
    else if (a === '--api') {
      args.useApi = true
      if (argv[i + 1] && !argv[i + 1].startsWith('--')) args.api = argv[++i]
    } else if (a.startsWith('--api=')) {
      args.useApi = true
      args.api = a.slice('--api='.length)
    } else if (a === '--db') args.db = true
    else if (a === '--parse-only') args.parseOnly = true
    else if (a === '--dry-run') args.dryRun = true
    else if (a === '--skip-projection') args.skipProjection = true
    else if (a === '--target-month' && argv[i + 1]) args.targetMonth = argv[++i]
    else if (a === '--source-month' && argv[i + 1]) args.sourceMonth = argv[++i]
    else if (a === '--snapshot-key' && argv[i + 1]) args.snapshotKey = argv[++i]
    else if (a === '--chunk-size' && argv[i + 1]) args.chunkSize = Math.max(10, Number(argv[++i]) || 60)
  }
  return args
}

async function postApi(apiUrl, token, payload) {
  const res = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'x-bot-id': 'settlement-calendar-seed-cli',
    },
    body: JSON.stringify(payload),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`)
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${json?.error || text.slice(0, 300)}`)
  }
  return json
}

async function runViaApi(args, bundle) {
  const token = process.env.BOT_INGEST_API_TOKEN?.trim()
  if (!token) throw new Error('BOT_INGEST_API_TOKEN 환경 변수가 필요합니다.')
  const apiUrl =
    args.api?.trim() || process.env.SETTLEMENT_CALENDAR_API_URL?.trim() || DEFAULT_API_URL

  console.log(
    `[seed-settlement-calendar] mode=api url=${apiUrl} dryRun=${args.dryRun} rules=${bundle.rules.length} entries=${bundle.entries.length}`,
  )

  // 1. Upsert platform master rules
  const rulesRes = await postApi(apiUrl, token, {
    dryRun: args.dryRun,
    rules: bundle.rules,
  })
  console.log('[seed-settlement-calendar] Rules result:', {
    created: rulesRes.rulesCreatedCount,
    updated: rulesRes.rulesUpdatedCount,
  })

  // 2. Upsert Daou 2026-01~12 real settlement entries in chunks
  let totalCreated = 0
  let totalUpdated = 0
  for (let i = 0; i < bundle.entries.length; i += args.chunkSize) {
    const chunk = bundle.entries.slice(i, i + args.chunkSize)
    const res = await postApi(apiUrl, token, {
      dryRun: args.dryRun,
      items: chunk,
    })
    totalCreated += res.entriesCreatedCount ?? 0
    totalUpdated += res.entriesUpdatedCount ?? 0
    console.log(
      `[seed-settlement-calendar] Entries chunk ${i + 1}..${i + chunk.length}/${bundle.entries.length}: created=${res.entriesCreatedCount}, updated=${res.entriesUpdatedCount}`,
    )
  }
  console.log('[seed-settlement-calendar] Daou entries total:', { created: totalCreated, updated: totalUpdated })

  // 3. Generate projected schedule from sales_report_snapshots (2026-12-31_final -> 2027-01)
  if (!args.skipProjection) {
    const projRes = await postApi(apiUrl, token, {
      action: 'generate_projection',
      targetMonth: args.targetMonth,
      sourceMonth: args.sourceMonth,
      snapshotKey: args.snapshotKey,
      dryRun: args.dryRun,
    })
    console.log('[seed-settlement-calendar] Projection result:', {
      targetMonth: projRes.targetMonth,
      sourceMonth: projRes.sourceMonth,
      snapshotKey: projRes.snapshotKey,
      projectedCount: projRes.projectedCount,
      projectedTotalKrw: projRes.projectedTotalKrw,
      createdCount: projRes.createdCount,
      updatedCount: projRes.updatedCount,
      skippedPlatforms: projRes.skippedPlatforms?.length ?? 0,
    })
  }
}

async function runViaDb(args, bundle) {
  const dbUrl = process.env.DATABASE_URL?.trim()
  if (!dbUrl) throw new Error('DATABASE_URL 환경 변수가 필요합니다.')
  const { default: postgres } = await import('postgres')
  const sql = postgres(dbUrl, {
    ssl: dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1') ? undefined : 'require',
    max: 2,
  })

  try {
    const [ws] = await sql`
      SELECT COALESCE(
        (SELECT id FROM user_profiles WHERE deactivated_at IS NULL AND (email ILIKE 'admin123%' OR display_name ILIKE 'admin123%') ORDER BY created_at ASC LIMIT 1),
        (SELECT user_id FROM marketplace_connections ORDER BY created_at ASC LIMIT 1),
        (SELECT user_id FROM orders ORDER BY created_at ASC LIMIT 1),
        (SELECT id FROM user_profiles WHERE role = 'super_admin' AND deactivated_at IS NULL ORDER BY created_at ASC LIMIT 1)
      ) AS id
    `
    if (!ws?.id) throw new Error('워크스페이스 소유자(admin123)를 찾을 수 없습니다.')
    const userId = ws.id

    console.log(
      `[seed-settlement-calendar] mode=db workspaceUserId=${userId} dryRun=${args.dryRun} rules=${bundle.rules.length} entries=${bundle.entries.length}`,
    )

    if (args.dryRun) {
      console.log('[seed-settlement-calendar] dryRun=true — DB writes skipped.')
      return
    }

    // 1. Upsert platform rules
    for (const r of bundle.rules) {
      await sql`
        INSERT INTO settlement_platform_rules (
          user_id, external_key, platform_code, platform_name, aliases,
          admin_url, payout_basis, business_reg_no, requires_application, application_note,
          invoice_method, requires_manual_invoice, payout_schedule_type, payout_day,
          payout_delay_days, channel_group, sort_order, is_active, source, metadata
        ) VALUES (
          ${userId}, ${r.externalKey}, ${r.platformCode}, ${r.platformName}, ${sql.json(r.aliases)},
          ${r.adminUrl}, ${r.payoutBasis}, ${r.businessRegNo}, ${r.requiresApplication}, ${r.applicationNote},
          ${r.invoiceMethod}, ${r.requiresManualInvoice}, ${r.payoutScheduleType}, ${r.payoutDay},
          ${r.payoutDelayDays}, ${r.channelGroup}, ${r.sortOrder}, ${r.isActive}, ${r.source}, ${sql.json(r.metadata)}
        )
        ON CONFLICT (user_id, platform_code) DO UPDATE SET
          external_key = EXCLUDED.external_key,
          platform_name = EXCLUDED.platform_name,
          aliases = EXCLUDED.aliases,
          admin_url = COALESCE(EXCLUDED.admin_url, settlement_platform_rules.admin_url),
          payout_basis = COALESCE(EXCLUDED.payout_basis, settlement_platform_rules.payout_basis),
          business_reg_no = COALESCE(EXCLUDED.business_reg_no, settlement_platform_rules.business_reg_no),
          requires_application = EXCLUDED.requires_application,
          application_note = EXCLUDED.application_note,
          invoice_method = EXCLUDED.invoice_method,
          requires_manual_invoice = EXCLUDED.requires_manual_invoice,
          payout_schedule_type = EXCLUDED.payout_schedule_type,
          payout_day = EXCLUDED.payout_day,
          payout_delay_days = EXCLUDED.payout_delay_days,
          channel_group = EXCLUDED.channel_group,
          sort_order = EXCLUDED.sort_order,
          source = EXCLUDED.source,
          metadata = settlement_platform_rules.metadata || EXCLUDED.metadata,
          updated_at = now()
      `
    }

    // 2. Upsert Daou 2026-01~12 real settlement entries
    for (const e of bundle.entries) {
      await sql`
        INSERT INTO settlement_calendar_entries (
          user_id, external_key, platform_code, platform_name, raw_label, source_month,
          payout_date, record_type, expected_amount, actual_amount,
          requires_application, application_status, invoice_method, invoice_status,
          deposit_status, admin_url, source, memo, metadata, created_by
        ) VALUES (
          ${userId}, ${e.externalKey}, ${e.platformCode}, ${e.platformName}, ${e.rawLabel}, ${e.sourceMonth},
          ${e.payoutDate}, ${e.recordType}, ${e.expectedAmount}, ${e.actualAmount},
          ${e.requiresApplication}, ${e.applicationStatus}, ${e.invoiceMethod}, ${e.invoiceStatus},
          ${e.depositStatus}, ${e.adminUrl}, ${e.source}, ${e.memo}, ${sql.json(e.metadata)}, ${e.createdBy}
        )
        ON CONFLICT (user_id, external_key) DO UPDATE SET
          platform_code = EXCLUDED.platform_code,
          platform_name = EXCLUDED.platform_name,
          raw_label = EXCLUDED.raw_label,
          source_month = EXCLUDED.source_month,
          payout_date = EXCLUDED.payout_date,
          record_type = EXCLUDED.record_type,
          expected_amount = EXCLUDED.expected_amount,
          requires_application = EXCLUDED.requires_application,
          invoice_method = EXCLUDED.invoice_method,
          invoice_status = CASE
            WHEN settlement_calendar_entries.invoice_status = 'issued' THEN 'issued'
            ELSE EXCLUDED.invoice_status
          END,
          deposit_status = CASE
            WHEN settlement_calendar_entries.deposit_status = 'confirmed' THEN 'confirmed'
            ELSE EXCLUDED.deposit_status
          END,
          admin_url = COALESCE(EXCLUDED.admin_url, settlement_calendar_entries.admin_url),
          memo = EXCLUDED.memo,
          metadata = settlement_calendar_entries.metadata || EXCLUDED.metadata,
          updated_at = now()
      `
    }

    // 3. Optional projection from sales_report_snapshots
    if (!args.skipProjection) {
      const snapshots = await sql`
        SELECT id, snapshot_key, title
        FROM sales_report_snapshots
        WHERE user_id = ${userId} AND report_month = ${args.sourceMonth}
        ORDER BY (snapshot_key = ${args.snapshotKey}) DESC, is_default DESC, as_of_date DESC
        LIMIT 1
      `
      if (snapshots.length === 0) {
        console.warn(`[seed-settlement-calendar] ${args.sourceMonth} 매출보고 스냅샷 없음 — 예상정산 건너뜀.`)
      } else {
        const snap = snapshots[0]
        const channelRows = await sql`
          SELECT site_name, mall_name, channel_group, excluded_from_subtotal, expected_settlement_krw
          FROM sales_report_channel_rows
          WHERE snapshot_id = ${snap.id}
          ORDER BY row_order ASC
        `
        const rulesByCode = new Map(bundle.rules.map((r) => [r.platformCode, r]))
        const actuals = bundle.entries.filter((e) => e.payoutDate.startsWith(`${args.targetMonth}-`))
        const actualByCode = new Map()
        for (const a of actuals) {
          const acc = actualByCode.get(a.platformCode) ?? { sum: 0, dates: new Set(), count: 0 }
          acc.sum += a.expectedAmount
          acc.dates.add(a.payoutDate)
          acc.count += 1
          actualByCode.set(a.platformCode, acc)
        }
        const byPlatform = new Map()
        for (const row of channelRows) {
          if (row.excluded_from_subtotal) continue
          const site = cleanCell(row.site_name)
          if (!site || site.includes('합계') || site.includes('소계') || site.includes('총계')) continue
          const amt = Math.round(Number(row.expected_settlement_krw) || 0)
          if (amt <= 0) continue
          const res = resolvePlatform(site)
          const rule = rulesByCode.get(res.code)
          const acc = byPlatform.get(res.code) ?? { name: rule?.platformName ?? res.name, sum: 0, sites: [] }
          acc.sum += amt
          if (!acc.sites.includes(site)) acc.sites.push(site)
          byPlatform.set(res.code, acc)
        }

        let projCount = 0
        for (const [code, agg] of byPlatform.entries()) {
          const rule = rulesByCode.get(code)
          const act = actualByCode.get(code)
          let amt = agg.sum
          let suffix = ''
          if (act && act.count > 0) {
            const rem = Math.round(agg.sum - act.sum)
            if (rem <= 0) continue
            amt = rem
            suffix = ` · 다우 실정산 ${act.count}건(${Math.round(act.sum).toLocaleString('ko-KR')}원) 차감 잔여분`
          }
          let payoutDate = computeProjectedDate(args.targetMonth, rule ?? { payoutScheduleType: 'monthly_fixed_prev_biz', payoutDay: 15 })
          if (act?.dates.has(payoutDate)) {
            const nextDay = Math.min(28, Number(payoutDate.slice(8, 10)) + 7)
            payoutDate = shiftBiz(`${args.targetMonth}-${String(nextDay).padStart(2, '0')}`, 'next')
          }
          const reqApp = rule?.requiresApplication ?? false
          const invMethod = rule?.invoiceMethod ?? '자동발행'
          const manualInv = isManualInvoice(invMethod)
          const extKey = `proj:${args.targetMonth}:from-${args.sourceMonth}:${code}`
          await sql`
            INSERT INTO settlement_calendar_entries (
              user_id, external_key, platform_code, platform_name, raw_label, source_month,
              payout_date, record_type, expected_amount, actual_amount,
              requires_application, application_status, invoice_method, invoice_status,
              deposit_status, admin_url, source, memo, metadata, created_by
            ) VALUES (
              ${userId}, ${extKey}, ${code}, ${agg.name}, ${agg.sites.join(', ')}, ${args.sourceMonth},
              ${payoutDate}, 'projected', ${amt}, ${null},
              ${reqApp}, ${reqApp ? 'pending' : 'not_required'}, ${invMethod}, ${manualInv ? 'pending' : 'auto'},
              'pending', ${rule?.adminUrl ?? null}, 'sales_report_projection',
              ${`${args.sourceMonth} 마감 매출보고(${snap.snapshot_key}) 예상정산금 기준${suffix}`},
              ${sql.json({ snapshotKey: snap.snapshot_key, sourceMonth: args.sourceMonth, sourceSites: agg.sites })},
              'bot:sales-report-projection'
            )
            ON CONFLICT (user_id, external_key) DO UPDATE SET
              payout_date = EXCLUDED.payout_date,
              expected_amount = EXCLUDED.expected_amount,
              memo = EXCLUDED.memo,
              metadata = settlement_calendar_entries.metadata || EXCLUDED.metadata,
              updated_at = now()
          `
          projCount += 1
        }
        console.log(`[seed-settlement-calendar] DB projection upserted: ${projCount} rows from ${snap.snapshot_key}`)
      }
    }

    console.log('[seed-settlement-calendar] DB seed complete.')
  } finally {
    await sql.end()
  }
}

async function main() {
  const args = parseArgs(process.argv)
  if (!args.useApi && !args.db && !args.parseOnly) {
    console.error(
      '사용법: node scripts/seed-settlement-calendar.mjs --api [URL] | --db | --parse-only [--input PATH] [--dry-run] [--skip-projection]',
    )
    process.exit(1)
  }
  if (!fs.existsSync(args.input)) {
    throw new Error(`다우오피스 JSON 파일을 찾을 수 없습니다: ${args.input}`)
  }
  const docs = JSON.parse(fs.readFileSync(args.input, 'utf8'))
  const bundle = parseDaouSettlementJson(docs)

  console.log('[seed-settlement-calendar] Parsed Daou JSON stats:', bundle.stats)

  if (args.parseOnly) return
  if (args.useApi) await runViaApi(args, bundle)
  else await runViaDb(args, bundle)
}

const isDirectRun =
  process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/'))

if (isDirectRun) {
  main().catch((error) => {
    console.error('[seed-settlement-calendar] 실패:', error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
