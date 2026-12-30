import {
  isSafeExternalImageUrl,
  MAX_CLAIM_IMAGE_COUNT,
  MAX_CLAIM_IMAGE_URL_LENGTH,
} from '@/lib/orders/claim-attachments'

export const MAX_INQUIRY_IMAGE_COUNT = MAX_CLAIM_IMAGE_COUNT
export const MAX_INQUIRY_IMAGE_URL_LENGTH = MAX_CLAIM_IMAGE_URL_LENGTH

export const INQUIRY_IMAGE_RAW_KEYS = [
  'images',
  'imageUrls',
  'image_urls',
  'attachments',
  'photoUrls',
  'photos',
] as const

const DISALLOWED_SCHEMES_RE = /^(?:data|javascript|vbscript|file|blob):/i
const HTTP_URL_IN_TEXT_RE = /https?:\/\/[^\s<>'"]+/gi
const TRAILING_PUNCTUATION_RE = /[),.;:\]'"!?]+$/
const IMAGE_PATH_EXT_RE = /\.(?:jpe?g|png|webp|gif|bmp|avif|heic|jfif)$/i

export type InquiryImageValidationResult =
  | { ok: true; urls: string[] }
  | { ok: false; error: string }

function readObjectImageCandidate(obj: Record<string, unknown>): unknown {
  return (
    obj.url
    ?? obj.imageUrl
    ?? obj.image_url
    ?? obj.src
    ?? obj.fileUrl
    ?? obj.file_url
    ?? obj.attachmentUrl
    ?? obj.attachment_url
  )
}

function extractCandidateStrings(
  input: unknown,
): { ok: true; values: string[] } | { ok: false; error: string } {
  if (input === undefined || input === null) {
    return { ok: true, values: [] }
  }

  if (typeof input === 'string') {
    const lines = input
      .split(/[\r\n]+/)
      .map((line) => line.trim())
      .filter(Boolean)
    return { ok: true, values: lines }
  }

  if (!Array.isArray(input)) {
    return { ok: false, error: '첨부 이미지는 문자열 URL 배열(images) 형식이어야 합니다.' }
  }

  const values: string[] = []
  for (const item of input) {
    if (item === undefined || item === null) continue
    if (typeof item === 'string') {
      const trimmed = item.trim()
      if (trimmed) values.push(trimmed)
      continue
    }
    if (typeof item === 'object' && !Array.isArray(item)) {
      const candidate = readObjectImageCandidate(item as Record<string, unknown>)
      if (typeof candidate === 'string') {
        const trimmed = candidate.trim()
        if (trimmed) values.push(trimmed)
        continue
      }
    }
    return {
      ok: false,
      error: '첨부 이미지 배열의 각 항목은 유효한 http:// 또는 https:// URL 문자열이어야 합니다.',
    }
  }

  return { ok: true, values }
}

/**
 * Strictly validates external image URLs for inquiry bot ingestion.
 * Allows only http:// or https:// URLs, rejects base64 (data:), javascript:, vbscript:,
 * overly long URLs, and lists exceeding MAX_INQUIRY_IMAGE_COUNT (15).
 */
export function validateAndNormalizeInquiryImages(input: unknown): InquiryImageValidationResult {
  const extracted = extractCandidateStrings(input)
  if (!extracted.ok) return extracted

  const seen = new Set<string>()
  const urls: string[] = []

  for (const rawUrl of extracted.values) {
    if (DISALLOWED_SCHEMES_RE.test(rawUrl)) {
      return {
        ok: false,
        error:
          '허용되지 않는 이미지 URL 스킴입니다. http:// 또는 https:// 외부 이미지 URL만 등록할 수 있으며 base64(data:)·javascript:는 차단됩니다.',
      }
    }

    if (rawUrl.length > MAX_INQUIRY_IMAGE_URL_LENGTH) {
      return {
        ok: false,
        error: `첨부 이미지 URL 길이는 최대 ${MAX_INQUIRY_IMAGE_URL_LENGTH}자를 초과할 수 없습니다.`,
      }
    }

    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      return {
        ok: false,
        error: '유효하지 않은 이미지 URL 형식입니다. http:// 또는 https:// URL만 허용됩니다.',
      }
    }

    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return {
        ok: false,
        error: '허용되지 않는 이미지 URL 스킴입니다. http:// 또는 https:// 외부 이미지 URL만 등록할 수 있습니다.',
      }
    }

    const normalized = parsed.toString()
    if (!seen.has(normalized)) {
      seen.add(normalized)
      urls.push(normalized)
    }
  }

  if (urls.length > MAX_INQUIRY_IMAGE_COUNT) {
    return {
      ok: false,
      error: `첨부 이미지는 최대 ${MAX_INQUIRY_IMAGE_COUNT}장까지 등록할 수 있습니다.`,
    }
  }

  return { ok: true, urls }
}

function collectSafeUrlsFromUnknown(value: unknown, seen: Set<string>, out: string[]): void {
  if (!value) return
  const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
  for (const entry of list) {
    if (out.length >= MAX_INQUIRY_IMAGE_COUNT) return
    let candidate: unknown = entry
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      candidate = readObjectImageCandidate(entry as Record<string, unknown>)
    }
    if (isSafeExternalImageUrl(candidate)) {
      const normalized = new URL(candidate.trim()).toString()
      if (!seen.has(normalized)) {
        seen.add(normalized)
        out.push(normalized)
      }
    }
  }
}

/**
 * Extracts safe http(s) image URLs embedded directly inside inquiry question text
 * (e.g. https://prs.ohouse.com/.../photo.jpg?w=1080).
 */
export function extractImageUrlsFromQuestionText(question: string | null | undefined): string[] {
  if (!question || typeof question !== 'string') return []

  const seen = new Set<string>()
  const out: string[] = []
  const matches = question.match(HTTP_URL_IN_TEXT_RE)
  if (!matches) return out

  for (const rawMatch of matches) {
    if (out.length >= MAX_INQUIRY_IMAGE_COUNT) break
    const cleaned = rawMatch.replace(TRAILING_PUNCTUATION_RE, '').trim()
    if (!isSafeExternalImageUrl(cleaned)) continue

    let parsed: URL
    try {
      parsed = new URL(cleaned)
    } catch {
      continue
    }

    let decodedPathname = parsed.pathname
    try {
      decodedPathname = decodeURIComponent(parsed.pathname)
    } catch {
      // Keep original pathname when percent-encoding is malformed
    }

    if (!IMAGE_PATH_EXT_RE.test(decodedPathname)) continue

    const normalized = parsed.toString()
    if (!seen.has(normalized)) {
      seen.add(normalized)
      out.push(normalized)
    }
  }

  return out
}

/**
 * Defensive read-side extractor for inquiry attachment URLs stored in raw_data.
 * Filters strictly to safe http/https URLs, deduplicates, and caps at MAX_INQUIRY_IMAGE_COUNT.
 */
export function extractInquiryImagesFromRawData(rawData: unknown): string[] {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return []
  const record = rawData as Record<string, unknown>
  const seen = new Set<string>()
  const out: string[] = []

  for (const key of INQUIRY_IMAGE_RAW_KEYS) {
    collectSafeUrlsFromUnknown(record[key], seen, out)
  }

  for (const nestedKey of ['questionInfo', 'rawInquiry'] as const) {
    const nested = record[nestedKey]
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const nestedRec = nested as Record<string, unknown>
      for (const key of INQUIRY_IMAGE_RAW_KEYS) {
        collectSafeUrlsFromUnknown(nestedRec[key], seen, out)
      }
    }
  }

  return out
}

/**
 * Combines safe inquiry image URLs from both raw_data attachment fields and inline question text.
 * Preserves order (explicit raw_data images first, then inline text image URLs), deduplicates,
 * and caps at MAX_INQUIRY_IMAGE_COUNT (15).
 */
export function extractInquiryImages(rawData: unknown, question?: string | null): string[] {
  const fromRaw = extractInquiryImagesFromRawData(rawData)
  const fromText = extractImageUrlsFromQuestionText(question)
  if (fromText.length === 0) return fromRaw

  const seen = new Set(fromRaw)
  const merged = [...fromRaw]
  for (const url of fromText) {
    if (merged.length >= MAX_INQUIRY_IMAGE_COUNT) break
    if (!seen.has(url)) {
      seen.add(url)
      merged.push(url)
    }
  }
  return merged
}

/**
 * Merges newly incoming validated inquiry image URLs onto existing images without removing existing URLs.
 * Returns the merged array only when at least one new image URL is added; otherwise null.
 */
export function mergeInquiryImagesNonDestructively(
  existingImages: readonly string[],
  incomingImages: readonly string[],
): string[] | null {
  if (incomingImages.length === 0) return null
  const seen = new Set(existingImages)
  const merged = [...existingImages]

  for (const rawUrl of incomingImages) {
    if (merged.length >= MAX_INQUIRY_IMAGE_COUNT) break
    if (!isSafeExternalImageUrl(rawUrl)) continue
    const normalized = new URL(rawUrl.trim()).toString()
    if (!seen.has(normalized)) {
      seen.add(normalized)
      merged.push(normalized)
    }
  }

  return merged.length > existingImages.length ? merged : null
}
