export const KAKAOBIZ_MARKETPLACE_ID = 'kakaobiz'
export const KAKAOBIZ_DISPLAY_NAME = '카카오비즈니스'
export const MAX_INQUIRY_SOURCE_URL_LENGTH = 2048
export const MAX_INQUIRY_CHANNEL_NAME_LENGTH = 80

export const KAKAOBIZ_SUB_CHANNELS = [
  '펀타스틱',
  '펀타스틱#대량구매 상담',
  '펀타스틱cs 1',
  '펀타스틱cs 2',
  '집정리',
  '펀타스틱#구매대행 상담',
] as const

export type KakaoBizSubChannel = (typeof KAKAOBIZ_SUB_CHANNELS)[number]

const DISALLOWED_URL_SCHEMES_RE = /^(?:data|javascript|vbscript|file|blob):/i

const KAKAOBIZ_CHANNEL_ALIAS_MAP: ReadonlyMap<string, KakaoBizSubChannel> = new Map([
  ['펀타스틱', '펀타스틱'],
  ['funtastic', '펀타스틱'],
  ['펀타스틱#대량구매상담', '펀타스틱#대량구매 상담'],
  ['펀타스틱대량구매상담', '펀타스틱#대량구매 상담'],
  ['대량구매상담', '펀타스틱#대량구매 상담'],
  ['대량구매', '펀타스틱#대량구매 상담'],
  ['bulk', '펀타스틱#대량구매 상담'],
  ['funtastic-bulk', '펀타스틱#대량구매 상담'],
  ['펀타스틱cs1', '펀타스틱cs 1'],
  ['cs1', '펀타스틱cs 1'],
  ['funtastic-cs1', '펀타스틱cs 1'],
  ['펀타스틱cs2', '펀타스틱cs 2'],
  ['cs2', '펀타스틱cs 2'],
  ['funtastic-cs2', '펀타스틱cs 2'],
  ['집정리', '집정리'],
  ['jipjungri', '집정리'],
  ['home', '집정리'],
  ['펀타스틱#구매대행상담', '펀타스틱#구매대행 상담'],
  ['펀타스틱구매대행상담', '펀타스틱#구매대행 상담'],
  ['구매대행상담', '펀타스틱#구매대행 상담'],
  ['구매대행', '펀타스틱#구매대행 상담'],
  ['purchasing', '펀타스틱#구매대행 상담'],
  ['daehaeng', '펀타스틱#구매대행 상담'],
  ['funtastic-purchasing', '펀타스틱#구매대행 상담'],
])

const KAKAOBIZ_CHANNEL_SLUGS: Record<KakaoBizSubChannel, string> = {
  펀타스틱: 'funtastic',
  '펀타스틱#대량구매 상담': 'bulk',
  '펀타스틱cs 1': 'cs1',
  '펀타스틱cs 2': 'cs2',
  집정리: 'jipjungri',
  '펀타스틱#구매대행 상담': 'purchasing',
}

const IGNORED_BRACKET_TAGS = new Set([
  '카카오비즈니스',
  '카카오비즈',
  '카카오채널',
  '카카오톡채널',
  'kakaobiz',
  '재유입',
  '신규',
  '문의',
  '상담',
  '긴급',
  '확인필요',
])

function normalizeChannelLookupKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_]+/g, '')
}

export function isKakaoBizMarketplace(marketplaceId?: string | null): boolean {
  return (marketplaceId ?? '').trim().toLowerCase() === KAKAOBIZ_MARKETPLACE_ID
}

export function normalizeKakaoBizChannelName(raw: string): string | null {
  const trimmed = raw.trim().slice(0, MAX_INQUIRY_CHANNEL_NAME_LENGTH)
  if (!trimmed) return null
  const key = normalizeChannelLookupKey(trimmed)
  if (IGNORED_BRACKET_TAGS.has(key)) return null
  return KAKAOBIZ_CHANNEL_ALIAS_MAP.get(key) ?? trimmed
}

export function getKakaoBizChannelSlug(channelName?: string | null): string | null {
  if (!channelName) return null
  const normalized = normalizeKakaoBizChannelName(channelName)
  if (!normalized) return null
  if (normalized in KAKAOBIZ_CHANNEL_SLUGS) {
    return KAKAOBIZ_CHANNEL_SLUGS[normalized as KakaoBizSubChannel]
  }
  const slug = normalized
    .toLowerCase()
    .replace(/[^a-z0-9가-힣]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
  return slug || null
}

export type SourceUrlValidationResult =
  | { ok: true; url: string | null }
  | { ok: false; error: string }

/**
 * Strictly validates an inquiry sourceUrl (e.g., KakaoBusiness chat room URL).
 * Allows only http:// and https:// URLs with a valid hostname.
 * Rejects javascript:, data:, vbscript:, file:, blob:, and malformed URLs.
 */
export function validateAndNormalizeInquirySourceUrl(input: unknown): SourceUrlValidationResult {
  if (input === undefined || input === null) {
    return { ok: true, url: null }
  }
  if (typeof input !== 'string') {
    return { ok: false, error: 'sourceUrl은 http:// 또는 https:// 문자열 URL이어야 합니다.' }
  }
  const trimmed = input.trim()
  if (!trimmed || trimmed === '-') {
    return { ok: true, url: null }
  }
  if (DISALLOWED_URL_SCHEMES_RE.test(trimmed)) {
    return {
      ok: false,
      error: '허용되지 않는 sourceUrl 스킴입니다. http:// 또는 https:// URL만 허용되며 javascript:·data: 스킴은 차단됩니다.',
    }
  }
  if (trimmed.length > MAX_INQUIRY_SOURCE_URL_LENGTH) {
    return {
      ok: false,
      error: `sourceUrl 길이는 최대 ${MAX_INQUIRY_SOURCE_URL_LENGTH}자를 초과할 수 없습니다.`,
    }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return {
      ok: false,
      error: '유효하지 않은 sourceUrl 형식입니다. http:// 또는 https:// URL만 허용됩니다.',
    }
  }

  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    return {
      ok: false,
      error: '허용되지 않는 sourceUrl 스킴입니다. http:// 또는 https:// URL만 허용됩니다.',
    }
  }

  return { ok: true, url: parsed.toString() }
}

export function isSafeInquirySourceUrl(value: unknown): value is string {
  const result = validateAndNormalizeInquirySourceUrl(value)
  return result.ok && Boolean(result.url)
}

function readRawString(record: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const val = record[key]
    if (typeof val === 'string') {
      const trimmed = val.trim()
      if (trimmed && trimmed !== '-') return trimmed
    }
  }
  return null
}

export const INQUIRY_SOURCE_URL_KEYS = [
  'sourceUrl',
  'source_url',
  'externalUrl',
  'external_url',
  'originUrl',
  'origin_url',
  'inquiryUrl',
  'inquiry_url',
  'chatUrl',
  'chat_url',
  'roomUrl',
  'room_url',
  'url',
] as const

export const INQUIRY_CHANNEL_NAME_KEYS = [
  'channelName',
  'channel_name',
  'subChannel',
  'sub_channel',
  'kakaoChannel',
  'kakao_channel',
  'kakaoChannelName',
  'channel',
] as const

export function extractSafeSourceUrl(rawData: unknown): string | null {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return null
  const record = rawData as Record<string, unknown>

  const direct = readRawString(record, INQUIRY_SOURCE_URL_KEYS)
  if (direct) {
    const checked = validateAndNormalizeInquirySourceUrl(direct)
    if (checked.ok && checked.url) return checked.url
  }

  const nested = record.rawData
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    const nestedCandidate = readRawString(nested as Record<string, unknown>, INQUIRY_SOURCE_URL_KEYS)
    if (nestedCandidate) {
      const checked = validateAndNormalizeInquirySourceUrl(nestedCandidate)
      if (checked.ok && checked.url) return checked.url
    }
  }

  return null
}

function parseChannelFromQuestionBrackets(question?: string | null): string | null {
  if (!question) return null
  const bracketMatches = question.matchAll(/\[([^\]]{1,60})\]/g)
  let firstCustomCandidate: string | null = null

  for (const match of bracketMatches) {
    const tag = match[1]?.trim()
    if (!tag) continue
    const key = normalizeChannelLookupKey(tag)
    if (!key || IGNORED_BRACKET_TAGS.has(key) || key.startsWith('확인필요')) continue

    const canonical = KAKAOBIZ_CHANNEL_ALIAS_MAP.get(key)
    if (canonical) return canonical

    if (!firstCustomCandidate) {
      firstCustomCandidate = tag.slice(0, MAX_INQUIRY_CHANNEL_NAME_LENGTH)
    }
  }

  return firstCustomCandidate
}

function parseChannelFromInquiryId(marketplaceInquiryId?: string | null): string | null {
  if (!marketplaceInquiryId) return null
  const trimmed = marketplaceInquiryId.trim()
  const match = trimmed.match(/^kakaobiz-([a-z0-9가-힣#_-]+)-[^-]+$/i)
  if (!match?.[1]) return null
  const key = normalizeChannelLookupKey(match[1])
  return KAKAOBIZ_CHANNEL_ALIAS_MAP.get(key) ?? null
}

export function extractInquiryChannelName(params: {
  marketplaceId?: string | null
  rawData?: unknown
  question?: string | null
  marketplaceInquiryId?: string | null
}): string | null {
  const { marketplaceId, rawData, question, marketplaceInquiryId } = params
  const isKakaoBiz = isKakaoBizMarketplace(marketplaceId)

  if (rawData && typeof rawData === 'object' && !Array.isArray(rawData)) {
    const record = rawData as Record<string, unknown>
    const direct = readRawString(record, INQUIRY_CHANNEL_NAME_KEYS)
    if (direct) {
      return isKakaoBiz
        ? normalizeKakaoBizChannelName(direct)
        : direct.slice(0, MAX_INQUIRY_CHANNEL_NAME_LENGTH)
    }

    const nested = record.rawData
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const nestedVal = readRawString(nested as Record<string, unknown>, INQUIRY_CHANNEL_NAME_KEYS)
      if (nestedVal) {
        return isKakaoBiz
          ? normalizeKakaoBizChannelName(nestedVal)
          : nestedVal.slice(0, MAX_INQUIRY_CHANNEL_NAME_LENGTH)
      }
    }
  }

  if (!isKakaoBiz) return null

  return (
    parseChannelFromQuestionBrackets(question)
    ?? parseChannelFromInquiryId(marketplaceInquiryId)
    ?? null
  )
}

export function extractInquiryChannelMeta(params: {
  marketplaceId?: string | null
  rawData?: unknown
  question?: string | null
  marketplaceInquiryId?: string | null
}): { channelName: string | null; sourceUrl: string | null } {
  return {
    channelName: extractInquiryChannelName(params),
    sourceUrl: extractSafeSourceUrl(params.rawData),
  }
}
