import {
  extractSafeSourceUrl,
  validateAndNormalizeInquirySourceUrl,
} from './kakaobiz'

export interface ResolveInquirySourceUrlParams {
  marketplaceId?: string | null
  marketplaceInquiryId?: string | null
  inquiryType?: string | null
  sourceUrl?: string | null
  rawData?: unknown
}

function readRawString(
  rawData: unknown,
  keys: readonly string[],
): string | null {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
    return null
  }
  const record = rawData as Record<string, unknown>
  for (const key of keys) {
    const val = record[key]
    if (typeof val === 'string' && val.trim() && val.trim() !== '-') {
      return val.trim()
    }
    if (typeof val === 'number' && Number.isSafeInteger(val) && val > 0) {
      return String(val)
    }
  }
  const nested = record.rawData
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    for (const key of keys) {
      const val = (nested as Record<string, unknown>)[key]
      if (typeof val === 'string' && val.trim() && val.trim() !== '-') {
        return val.trim()
      }
      if (typeof val === 'number' && Number.isSafeInteger(val) && val > 0) {
        return String(val)
      }
    }
  }
  return null
}

function normalizeMarketplaceKey(value?: string | null): string {
  return (value ?? '').trim().toLowerCase()
}

function resolveKakaoBizUrl(
  externalId: string,
  rawData: unknown,
): string {
  // Pattern: kakaobiz-<profileId>-<numericChatId> (e.g. kakaobiz-_Lscuj-4887347955797021 or kakaobiz-funtastic-4887347955797021)
  const idMatch = externalId.match(/^kakaobiz-([^-]+)-(\d+)$/i)
  let profileId = idMatch?.[1]?.trim() || readRawString(rawData, ['profileId', 'profile_id', 'channelId', 'channel_id'])
  const rawChatId = idMatch?.[2]?.trim() || readRawString(rawData, ['chatId', 'chat_id', 'roomId', 'room_id', 'chatRoomId', 'chat_room_id'])
  const chatId = rawChatId && /^\d+$/.test(rawChatId) ? rawChatId : null

  if (profileId && profileId.toLowerCase() === 'funtastic') {
    profileId = '_Lscuj'
  }

  if (profileId && chatId) {
    return `https://business.kakao.com/${encodeURIComponent(profileId)}/chats/${encodeURIComponent(chatId)}`
  }
  return 'https://business.kakao.com/dashboard/'
}

function resolveOwnerclanUrl(externalId: string, rawData: unknown): string {
  const fromRaw = readRawString(rawData, ['board_idx', 'boardIdx', 'num', 'counselNum'])
  if (fromRaw && /^\d+$/.test(fromRaw)) {
    return `https://www.ownerclan.com/vender/shop_counsel_view.php?num=${fromRaw}`
  }

  // e.g. ownerclan-13243, 99999:13243, 13243
  const colonMatch = externalId.match(/:(\d+)$/)
  if (colonMatch?.[1]) {
    return `https://www.ownerclan.com/vender/shop_counsel_view.php?num=${colonMatch[1]}`
  }
  const suffixMatch = externalId.match(/(?:^|[-_])(\d+)$/)
  if (suffixMatch?.[1]) {
    return `https://www.ownerclan.com/vender/shop_counsel_view.php?num=${suffixMatch[1]}`
  }

  return 'https://www.ownerclan.com/vender/shop_counsel.php'
}

function resolveDomesinUrl(externalId: string, rawData: unknown): string {
  const fromRaw = readRawString(rawData, ['talkIdx', 'talk_idx', 'idx'])
  if (fromRaw && /^\d+$/.test(fromRaw)) {
    return `https://www.domesin.com/scm/M_talk/talk_view.html?idx=${fromRaw}`
  }

  // e.g. domesin-talk-905778-full, domesin-905778, 905778
  const talkMatch = externalId.match(/talk[-_]?(\d+)/i)
  if (talkMatch?.[1]) {
    return `https://www.domesin.com/scm/M_talk/talk_view.html?idx=${talkMatch[1]}`
  }
  const anyNumMatch = externalId.match(/(?:^|[-_])(\d+)(?:[-_]|$)/)
  if (anyNumMatch?.[1]) {
    return `https://www.domesin.com/scm/M_talk/talk_view.html?idx=${anyNumMatch[1]}`
  }

  return 'https://www.domesin.com/scm/M_talk/talk_list.html'
}

function resolveCoupangUrl(
  externalId: string,
  inquiryType: string,
  rawData: unknown,
): string {
  const lowerId = externalId.toLowerCase()
  const lowerType = inquiryType.toLowerCase()
  const rawType = (readRawString(rawData, ['inquiryType', 'inquiry_type', 'category', 'type']) ?? '').toLowerCase()

  if (
    lowerId.includes('qna')
    || lowerId.includes('product')
    || /(?:^|[-_])165\d+/.test(lowerId)
    || lowerType === 'product'
    || rawType.includes('product')
    || rawType.includes('상품')
  ) {
    return 'https://wing.coupang.com/tenants/cs/product/inquiries'
  }

  if (
    lowerId.includes('cs')
    || lowerId.includes('callcenter')
    || lowerId.includes('customer')
    || /(?:^|[-_])65\d+/.test(lowerId)
    || lowerType === 'callcenter'
  ) {
    return 'https://wing.coupang.com/tenants/cs/customer/inquiries'
  }

  return 'https://wing.coupang.com/tenants/cs/customer/inquiries'
}

/**
 * Resolves the safe external origin URL (http:// or https://) for any inquiry.
 *
 * Priority:
 * 1. Explicit safe `sourceUrl` / `externalUrl` stored on the inquiry or in `rawData`.
 * 2. Smart fallback URL derived from `marketplaceId`, `marketplaceInquiryId`, `inquiryType`, and `rawData`
 *    so all existing inquiries open directly in the source marketplace/channel without re-ingestion.
 */
export function resolveInquirySourceUrl(params: ResolveInquirySourceUrlParams): string | null {
  if (params.sourceUrl) {
    const explicitCheck = validateAndNormalizeInquirySourceUrl(params.sourceUrl)
    if (explicitCheck.ok && explicitCheck.url) {
      return explicitCheck.url
    }
  }

  const fromRaw = extractSafeSourceUrl(params.rawData)
  if (fromRaw) {
    return fromRaw
  }

  const mkt = normalizeMarketplaceKey(params.marketplaceId)
  const externalId = (params.marketplaceInquiryId ?? '').trim()
  const lowerExternalId = externalId.toLowerCase()
  const inquiryType = (params.inquiryType ?? '').trim()

  if (
    mkt === 'kakaobiz'
    || mkt === 'kakao-biz'
    || mkt === 'kakao_biz'
    || mkt === 'kakao_business'
    || mkt === '카카오비즈니스'
    || lowerExternalId.startsWith('kakaobiz-')
  ) {
    return resolveKakaoBizUrl(externalId, params.rawData)
  }

  if (
    mkt === 'funtastic-b2b'
    || mkt === 'funtastic_b2b'
    || mkt === 'funtasticb2b'
    || mkt === '펀타스틱b2b'
    || lowerExternalId.startsWith('funtastic-inq-')
  ) {
    return 'https://funtasticb2b.com/admin/inquiries'
  }

  if (mkt === 'domeggook' || mkt === '도매꾹' || lowerExternalId.startsWith('domeggook-')) {
    return 'https://domeggook.com/sc/cs/qnaList'
  }

  if (mkt === 'ownerclan' || mkt === '오너클랜' || lowerExternalId.startsWith('ownerclan-')) {
    return resolveOwnerclanUrl(externalId, params.rawData)
  }

  if (mkt === 'domesin' || mkt === '도매의신' || lowerExternalId.startsWith('domesin-')) {
    return resolveDomesinUrl(externalId, params.rawData)
  }

  if (mkt === 'onchannel' || mkt === '온채널' || lowerExternalId.startsWith('onchannel-')) {
    return 'https://www.onchannel.co.kr/admin_new/member_request.php'
  }

  if (mkt === 'coupang' || mkt === '쿠팡' || lowerExternalId.startsWith('coupang-')) {
    return resolveCoupangUrl(externalId, inquiryType, params.rawData)
  }

  if (
    mkt === 'naver'
    || mkt === 'smartstore'
    || mkt === 'naver-smartstore'
    || mkt === '네이버'
    || mkt === '스마트스토어'
    || lowerExternalId.startsWith('naver-')
  ) {
    return 'https://sell.smartstore.naver.com/#/naverpay/qna/customerInquiry'
  }

  if (mkt === 'hmall' || mkt === 'hyundai-hmall' || mkt === 'hyundai_hmall' || mkt === '현대홈쇼핑' || lowerExternalId.startsWith('hmall-')) {
    return 'https://partner.hmall.com/'
  }

  if (mkt === 'ohouse' || mkt === 'todayhouse' || mkt === '오늘의집' || lowerExternalId.startsWith('ohouse-')) {
    return 'https://orora.ohou.se/'
  }

  if (mkt === 'ably' || mkt === '에이블리' || lowerExternalId.startsWith('ably-')) {
    return 'https://my.a-bly.com/'
  }

  if (mkt === 'toss' || mkt === 'toss-shopping' || mkt === 'toss_shopping' || mkt === '토스쇼핑') {
    return 'https://partner-shopping.toss.im/product-qna'
  }

  if (mkt === '11st' || mkt === 'elevenst' || mkt === '11번가') {
    return 'https://soffice.11st.co.kr/'
  }

  if (mkt === 'esm' || mkt === 'gmarket' || mkt === 'auction' || mkt === 'g마켓' || mkt === '옥션') {
    return 'https://www.esmplus.com/'
  }

  if (mkt === 'ssg' || mkt === 'ssgmall' || mkt === '신세계몰') {
    return 'https://po.ssgadm.com/'
  }

  if (mkt === 'shinsegae' || mkt === '신세계') {
    return 'https://po.shinsegaeadm.com/'
  }

  if (mkt === 'cjonestyle' || mkt === 'cj' || mkt === 'cj온스타일') {
    return 'https://partner.cjonstyle.com/'
  }

  if (mkt === 'gs-shop' || mkt === 'gsshop' || mkt === 'gs샵') {
    return 'https://with.gsshop.com/'
  }

  if (mkt === '10x10' || mkt === 'tenbyten' || mkt === '텐바이텐') {
    return 'https://webadmin.10x10.co.kr/'
  }

  if (mkt === 'banana-b2b' || mkt === 'banana_b2b' || mkt === '바나나b2b') {
    return 'https://bananab2b.com/'
  }

  if (mkt === 'kakaostyle' || mkt === 'zigzag' || mkt === 'posty' || mkt === '지그재그') {
    return 'https://partner.kakaostyle.com/'
  }

  if (mkt === 'kakao-store' || mkt === 'kakaostore' || mkt === '카카오쇼핑하기') {
    return 'https://store-sell.kakao.com/'
  }

  if (mkt === 'kakao-gift' || mkt === 'kakaogift' || mkt === '카카오선물하기') {
    return 'https://gift-biz.kakao.com/'
  }

  if (mkt === 'always' || mkt === 'alwayz' || mkt === '올웨이즈') {
    return 'https://ilevit.alwayz.co/'
  }

  if (mkt === 'thirtymall' || mkt === '떠리몰') {
    return 'https://partner.thirtymall.com/'
  }

  if (mkt === 'tobizon' || mkt === '투비즈온') {
    return 'https://www.tobizon.co.kr/'
  }

  if (mkt === 'nsmall' || mkt === 'ns홈쇼핑') {
    return 'https://nicem.nsmall.com/'
  }

  return null
}

/**
 * Extracts a compact, human-readable domain/host display label from a safe URL
 * (e.g. "wing.coupang.com", "business.kakao.com").
 */
export function formatInquirySourceDomain(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.hostname.replace(/^www\./i, '')
  } catch {
    return null
  }
}
