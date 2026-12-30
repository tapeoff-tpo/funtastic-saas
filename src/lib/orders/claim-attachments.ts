export const MAX_CLAIM_IMAGE_COUNT = 15
export const MAX_CLAIM_IMAGE_URL_LENGTH = 2048
export const MAX_CLAIM_MEMO_LENGTH = 2000

const DISALLOWED_SCHEMES_RE = /^(?:data|javascript|vbscript|file|blob):/i

export type ClaimImageValidationResult =
  | { ok: true; urls: string[] }
  | { ok: false; error: string }

function extractCandidateStrings(input: unknown): { ok: true; values: string[] } | { ok: false; error: string } {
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
      const obj = item as Record<string, unknown>
      const candidate = obj.url ?? obj.imageUrl ?? obj.image_url ?? obj.src
      if (typeof candidate === 'string') {
        const trimmed = candidate.trim()
        if (trimmed) values.push(trimmed)
        continue
      }
    }
    return { ok: false, error: '첨부 이미지 배열의 각 항목은 유효한 http:// 또는 https:// URL 문자열이어야 합니다.' }
  }

  return { ok: true, values }
}

export function isSafeExternalImageUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_CLAIM_IMAGE_URL_LENGTH) return false
  if (DISALLOWED_SCHEMES_RE.test(trimmed)) return false

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false
  }
  if (!parsed.hostname) {
    return false
  }

  return true
}

/**
 * Strictly validates external image URLs for claim ingestion and manual entry.
 * Rejects data: (base64), javascript:, non-http(s) schemes, overly long URLs, and >MAX_CLAIM_IMAGE_COUNT items.
 */
export function validateAndNormalizeClaimImages(input: unknown): ClaimImageValidationResult {
  const extracted = extractCandidateStrings(input)
  if (!extracted.ok) return extracted

  const seen = new Set<string>()
  const urls: string[] = []

  for (const rawUrl of extracted.values) {
    if (DISALLOWED_SCHEMES_RE.test(rawUrl)) {
      return {
        ok: false,
        error: '허용되지 않는 이미지 URL 스킴입니다. http:// 또는 https:// 외부 이미지 URL만 등록할 수 있으며 base64(data:)·javascript:는 차단됩니다.',
      }
    }

    if (rawUrl.length > MAX_CLAIM_IMAGE_URL_LENGTH) {
      return {
        ok: false,
        error: `첨부 이미지 URL 길이는 최대 ${MAX_CLAIM_IMAGE_URL_LENGTH}자를 초과할 수 없습니다.`,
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

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' || !parsed.hostname) {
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

  if (urls.length > MAX_CLAIM_IMAGE_COUNT) {
    return {
      ok: false,
      error: `첨부 이미지는 최대 ${MAX_CLAIM_IMAGE_COUNT}장까지 등록할 수 있습니다.`,
    }
  }

  return { ok: true, urls }
}

function collectSafeUrlsFromUnknown(value: unknown, seen: Set<string>, out: string[]): void {
  if (!value) return
  const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
  for (const entry of list) {
    if (out.length >= MAX_CLAIM_IMAGE_COUNT) return
    let candidate: unknown = entry
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const obj = entry as Record<string, unknown>
      candidate = obj.url ?? obj.imageUrl ?? obj.image_url ?? obj.src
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
 * Defensive read-side extractor for claim attachments stored in raw_data.
 * Always filters to safe http/https URLs, deduplicates, and caps length.
 */
export function extractClaimImagesFromRawData(rawData: unknown): string[] {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return []
  const record = rawData as Record<string, unknown>
  const seen = new Set<string>()
  const out: string[] = []

  for (const key of ['images', 'imageUrls', 'image_urls', 'attachments', 'photoUrls', 'photos']) {
    collectSafeUrlsFromUnknown(record[key], seen, out)
  }

  if (record.rawReturn && typeof record.rawReturn === 'object' && !Array.isArray(record.rawReturn)) {
    const rawReturn = record.rawReturn as Record<string, unknown>
    collectSafeUrlsFromUnknown(rawReturn.images, seen, out)
  }

  return out
}

export function extractClaimProcessingMemoFromRawData(rawData: unknown): string | null {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return null
  const record = rawData as Record<string, unknown>
  for (const key of ['processingMemo', 'adminMemo', 'memo']) {
    const val = record[key]
    if (typeof val === 'string' && val.trim()) {
      return val.trim()
    }
  }
  return null
}

export function extractClaimOriginalReason(reason: string | null, rawData: unknown): string | null {
  if (rawData && typeof rawData === 'object' && !Array.isArray(rawData)) {
    const record = rawData as Record<string, unknown>
    for (const key of ['originalReason', 'originalText']) {
      const val = record[key]
      if (typeof val === 'string' && val.trim()) {
        return val.trim()
      }
    }
  }
  return reason?.trim() ? reason.trim() : null
}

/**
 * Recursively strips data: / javascript: URI strings from arbitrary raw JSON payloads
 * so oversized base64 blobs never get stored inside Aiven PostgreSQL JSONB columns.
 */
export function scrubDisallowedUrisFromRawData(value: unknown, depth = 0): unknown {
  if (depth > 8) return undefined
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (DISALLOWED_SCHEMES_RE.test(trimmed)) {
      return undefined
    }
    return value
  }
  if (Array.isArray(value)) {
    const cleaned: unknown[] = []
    for (const item of value) {
      const next = scrubDisallowedUrisFromRawData(item, depth + 1)
      if (next !== undefined) cleaned.push(next)
    }
    return cleaned
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      const next = scrubDisallowedUrisFromRawData(val, depth + 1)
      if (next !== undefined) {
        out[key] = next
      }
    }
    return out
  }
  return value
}
