import { MARKETPLACE_DISPLAY_NAMES } from '@/lib/marketplace/collect-options'

/**
 * Canonical marketplace IDs supported by the SaaS platform and bot ingestion.
 */
export const SUPPORTED_BOT_MARKETPLACE_IDS = [
  'ably',
  'always',
  'auction',
  'banana-b2b',
  'cafe24',
  'cjonestyle',
  'coupang',
  'domechango',
  'domeggook',
  'domesin',
  'elevenst',
  'esm',
  'funtastic-b2b',
  'gmarket',
  'gs-shop',
  'hyundai-hmall',
  'kakao-gift',
  'kakao-store',
  'kakaobiz',
  'naver',
  'nsmall',
  'ohouse',
  'onchannel',
  'ownerclan',
  'playauto-emp',
  'specialoffer',
  'ssgmall',
  'tobizon',
  'toss-shopping',
  '10x10',
  'zigzag',
] as const

export type SupportedBotMarketplaceId = (typeof SUPPORTED_BOT_MARKETPLACE_IDS)[number]

const CANONICAL_MARKETPLACE_SET = new Set<string>(SUPPORTED_BOT_MARKETPLACE_IDS)

const MARKETPLACE_ALIASES: Record<string, string> = {
  ably: 'ably',
  에이블리: 'ably',
  always: 'always',
  올웨이즈: 'always',
  auction: 'auction',
  옥션: 'auction',
  'banana-b2b': 'banana-b2b',
  banana_b2b: 'banana-b2b',
  bananab2b: 'banana-b2b',
  '바나나b2b': 'banana-b2b',
  cafe24: 'cafe24',
  cjonestyle: 'cjonestyle',
  'cj온스타일': 'cjonestyle',
  coupang: 'coupang',
  쿠팡: 'coupang',
  domechango: 'domechango',
  도매창고: 'domechango',
  domeggook: 'domeggook',
  도매꾹: 'domeggook',
  도매매: 'domeggook',
  domesin: 'domesin',
  도매의신: 'domesin',
  elevenst: 'elevenst',
  '11st': 'elevenst',
  '11번가': 'elevenst',
  esm: 'esm',
  'funtastic-b2b': 'funtastic-b2b',
  funtastic_b2b: 'funtastic-b2b',
  funtasticb2b: 'funtastic-b2b',
  '펀타스틱b2b': 'funtastic-b2b',
  gmarket: 'gmarket',
  g마켓: 'gmarket',
  지마켓: 'gmarket',
  'gs-shop': 'gs-shop',
  gs_shop: 'gs-shop',
  gsshop: 'gs-shop',
  'gs샵': 'gs-shop',
  'hyundai-hmall': 'hyundai-hmall',
  hyundai_hmall: 'hyundai-hmall',
  hmall: 'hyundai-hmall',
  현대홈쇼핑: 'hyundai-hmall',
  'kakao-gift': 'kakao-gift',
  kakao_gift: 'kakao-gift',
  카카오선물하기: 'kakao-gift',
  'kakao-store': 'kakao-store',
  kakao_store: 'kakao-store',
  카카오쇼핑하기: 'kakao-store',
  kakaobiz: 'kakaobiz',
  'kakao-biz': 'kakaobiz',
  kakao_biz: 'kakaobiz',
  kakaobusiness: 'kakaobiz',
  'kakao-business': 'kakaobiz',
  kakao_business: 'kakaobiz',
  카카오비즈니스: 'kakaobiz',
  카카오비즈: 'kakaobiz',
  카카오채널: 'kakaobiz',
  카카오톡채널: 'kakaobiz',
  naver: 'naver',
  smartstore: 'naver',
  naver_smartstore: 'naver',
  'naver-smartstore': 'naver',
  네이버: 'naver',
  스마트스토어: 'naver',
  네이버스마트스토어: 'naver',
  nsmall: 'nsmall',
  ns홈쇼핑: 'nsmall',
  ohouse: 'ohouse',
  오늘의집: 'ohouse',
  onchannel: 'onchannel',
  온채널: 'onchannel',
  ownerclan: 'ownerclan',
  오너클랜: 'ownerclan',
  'playauto-emp': 'playauto-emp',
  playauto_emp: 'playauto-emp',
  playauto: 'playauto-emp',
  플레이오토: 'playauto-emp',
  specialoffer: 'specialoffer',
  스페셜오퍼: 'specialoffer',
  ssgmall: 'ssgmall',
  ssg: 'ssgmall',
  'ssg.com': 'ssgmall',
  ssg닷컴: 'ssgmall',
  신세계몰: 'ssgmall',
  tobizon: 'tobizon',
  투비즈온: 'tobizon',
  토비즈온: 'tobizon',
  'toss-shopping': 'toss-shopping',
  toss_shopping: 'toss-shopping',
  toss: 'toss-shopping',
  토스: 'toss-shopping',
  토스쇼핑: 'toss-shopping',
  '10x10': '10x10',
  텐바이텐: '10x10',
  zigzag: 'zigzag',
  지그재그: 'zigzag',
}

export function normalizeBotMarketplaceId(
  raw: string,
  extraAllowedIds?: ReadonlySet<string>,
): string | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 50) return null

  const lower = trimmed.toLowerCase()
  const compact = lower.replace(/[\s]+/g, '')
  const aliasMatch = MARKETPLACE_ALIASES[lower] ?? MARKETPLACE_ALIASES[compact]
  if (aliasMatch) return aliasMatch

  if (CANONICAL_MARKETPLACE_SET.has(lower)) return lower
  if (lower.startsWith('manual-') && /^[a-z0-9_-]{8,50}$/i.test(trimmed)) {
    return trimmed
  }
  if (extraAllowedIds?.has(trimmed)) return trimmed
  if (extraAllowedIds?.has(lower)) return lower

  return null
}

export function listSupportedBotMarketplaces() {
  return SUPPORTED_BOT_MARKETPLACE_IDS.map((id) => ({
    marketplaceId: id,
    displayName: MARKETPLACE_DISPLAY_NAMES[id] ?? id,
  }))
}
