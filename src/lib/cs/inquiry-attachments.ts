import {
  isSafeExternalImageUrl,
  MAX_CLAIM_IMAGE_COUNT,
  MAX_CLAIM_IMAGE_URL_LENGTH,
} from '@/lib/orders/claim-attachments'

export const MAX_INQUIRY_IMAGE_COUNT = MAX_CLAIM_IMAGE_COUNT
export const MAX_INQUIRY_IMAGE_URL_LENGTH = MAX_CLAIM_IMAGE_URL_LENGTH

export const INQUIRY_VIDEO_RAW_KEYS = [
  'videoUrls',
  'video_urls',
  'videos',
] as const

export const INQUIRY_MEDIA_RAW_KEYS = [
  'attachments',
  'mediaUrls',
  'media_urls',
  'images',
  'imageUrls',
  'image_urls',
  'videoUrls',
  'video_urls',
  'videos',
  'photoUrls',
  'photos',
] as const

export const INQUIRY_IMAGE_RAW_KEYS = INQUIRY_MEDIA_RAW_KEYS

export type InquiryMediaType = 'image' | 'video' | 'file'

export interface InquiryMediaAttachment {
  url: string
  type: InquiryMediaType
  mimeType?: string | null
  fileName?: string | null
  caption?: string | null
  receivedAt?: string | null
}

const DISALLOWED_SCHEMES_RE = /^(?:data|javascript|vbscript|file|blob):/i
const HTTP_URL_IN_TEXT_RE = /https?:\/\/[^\s<>'"]+/gi
const TRAILING_PUNCTUATION_RE = /[),.;:\]'"!?]+$/
const IMAGE_PATH_EXT_RE = /\.(?:jpe?g|png|webp|gif|bmp|avif|heic|jfif)$/i
const VIDEO_PATH_EXT_RE = /\.(?:mp4|mov|webm|m4v)$/i
const FILE_PATH_EXT_RE = /\.(?:pdf|zip|rar|7z|xlsx?|docx?|pptx?|csv|txt|hwp)$/i

const DEFECT_OR_DAMAGE_KEYWORD_RE =
  /(?:불량|파손|깨짐|깨졌|깨져|부서|찢어|누락|빠졌|빠져|안\s*왔|안왔|오배송|다른\s*상품|잘못\s*왔|잘못왔|고장|작동\s*안|작동안|하자|찌그러|스크래치|흠집|기스|오염|얼룩|변색|교환|반품|환불|불일치)/i

export type InquiryImageValidationResult =
  | { ok: true; urls: string[] }
  | { ok: false; error: string }

export type InquiryAttachmentValidationResult =
  | { ok: true; attachments: InquiryMediaAttachment[]; urls: string[] }
  | { ok: false; error: string }

function readObjectMediaCandidate(obj: Record<string, unknown>): unknown {
  return (
    obj.url
    ?? obj.mediaUrl
    ?? obj.media_url
    ?? obj.videoUrl
    ?? obj.video_url
    ?? obj.imageUrl
    ?? obj.image_url
    ?? obj.src
    ?? obj.fileUrl
    ?? obj.file_url
    ?? obj.attachmentUrl
    ?? obj.attachment_url
  )
}

function readOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function decodePathnameSafe(url: string): string {
  try {
    const parsed = new URL(url)
    try {
      return decodeURIComponent(parsed.pathname)
    } catch {
      return parsed.pathname
    }
  } catch {
    return ''
  }
}

export function inferInquiryMediaType(input: {
  url: string
  explicitType?: unknown
  mimeType?: string | null
  fileName?: string | null
  defaultType?: InquiryMediaType
}): InquiryMediaType {
  const explicit = typeof input.explicitType === 'string' ? input.explicitType.trim().toLowerCase() : ''
  if (explicit === 'video' || explicit.startsWith('video/')) return 'video'
  if (explicit === 'image' || explicit.startsWith('image/')) return 'image'
  if (explicit === 'file') return 'file'

  const mime = (input.mimeType ?? '').trim().toLowerCase()
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('image/')) return 'image'

  const fileName = (input.fileName ?? '').trim()
  if (fileName && VIDEO_PATH_EXT_RE.test(fileName)) return 'video'
  if (fileName && IMAGE_PATH_EXT_RE.test(fileName)) return 'image'
  if (fileName && FILE_PATH_EXT_RE.test(fileName)) return 'file'

  const pathname = decodePathnameSafe(input.url)
  if (VIDEO_PATH_EXT_RE.test(pathname)) return 'video'
  if (IMAGE_PATH_EXT_RE.test(pathname)) return 'image'
  if (FILE_PATH_EXT_RE.test(pathname)) return 'file'

  // Check query param hints (e.g. ?ext=mp4 or ?contentType=video/mp4)
  try {
    const parsed = new URL(input.url)
    const extHint = parsed.searchParams.get('ext') ?? parsed.searchParams.get('format') ?? ''
    if (/^(?:mp4|mov|webm|m4v)$/i.test(extHint.trim())) return 'video'
    const ctHint = parsed.searchParams.get('contentType') ?? parsed.searchParams.get('mime') ?? ''
    if (ctHint.trim().toLowerCase().startsWith('video/')) return 'video'
  } catch {
    // Ignore
  }

  return input.defaultType ?? 'image'
}

export function isDefectOrDamageInquiryText(text: string | null | undefined): boolean {
  if (!text || typeof text !== 'string') return false
  return DEFECT_OR_DAMAGE_KEYWORD_RE.test(text)
}

interface RawMediaEntry {
  url: string
  explicitType?: unknown
  mimeType?: string | null
  fileName?: string | null
  caption?: string | null
  receivedAt?: string | null
}

function extractCandidateEntries(
  input: unknown,
): { ok: true; entries: RawMediaEntry[] } | { ok: false; error: string } {
  if (input === undefined || input === null) {
    return { ok: true, entries: [] }
  }

  if (typeof input === 'string') {
    const entries = input
      .split(/[\r\n]+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((url) => ({ url }))
    return { ok: true, entries }
  }

  if (!Array.isArray(input)) {
    return { ok: false, error: '첨부 미디어는 문자열 URL 또는 객체 배열 형식이어야 합니다.' }
  }

  const entries: RawMediaEntry[] = []
  for (const item of input) {
    if (item === undefined || item === null) continue
    if (typeof item === 'string') {
      const trimmed = item.trim()
      if (trimmed) entries.push({ url: trimmed })
      continue
    }
    if (typeof item === 'object' && !Array.isArray(item)) {
      const obj = item as Record<string, unknown>
      const candidate = readObjectMediaCandidate(obj)
      if (typeof candidate === 'string') {
        const trimmed = candidate.trim()
        if (trimmed) {
          entries.push({
            url: trimmed,
            explicitType: obj.type ?? obj.mediaType ?? obj.media_type,
            mimeType: readOptionalString(obj.mimeType ?? obj.mime_type ?? obj.contentType ?? obj.content_type),
            fileName: readOptionalString(obj.fileName ?? obj.file_name ?? obj.name),
            caption: readOptionalString(obj.caption ?? obj.description ?? obj.alt),
            receivedAt: readOptionalString(obj.receivedAt ?? obj.received_at ?? obj.createdAt ?? obj.created_at),
          })
        }
        continue
      }
    }
    return {
      ok: false,
      error: '첨부 미디어 배열의 각 항목은 유효한 http:// 또는 https:// URL 문자열 또는 객체여야 합니다.',
    }
  }

  return { ok: true, entries }
}

function validateSafeMediaUrl(rawUrl: string): { ok: true; url: string } | { ok: false; error: string } {
  if (DISALLOWED_SCHEMES_RE.test(rawUrl)) {
    return {
      ok: false,
      error:
        '허용되지 않는 미디어 URL 스킴입니다. http:// 또는 https:// 외부 URL만 등록할 수 있으며 base64(data:)·javascript:는 차단됩니다.',
    }
  }

  if (rawUrl.length > MAX_INQUIRY_IMAGE_URL_LENGTH) {
    return {
      ok: false,
      error: `첨부 미디어 URL 길이는 최대 ${MAX_INQUIRY_IMAGE_URL_LENGTH}자를 초과할 수 없습니다.`,
    }
  }

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return {
      ok: false,
      error: '유효하지 않은 미디어 URL 형식입니다. http:// 또는 https:// URL만 허용됩니다.',
    }
  }

  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    return {
      ok: false,
      error: '허용되지 않는 미디어 URL 스킴입니다. http:// 또는 https:// 외부 URL만 등록할 수 있습니다.',
    }
  }

  return { ok: true, url: parsed.toString() }
}

/**
 * Strictly validates external media URLs (images, videos, files) for inquiry bot ingestion.
 * Allows only http:// or https:// URLs, rejects base64 (data:), javascript:, vbscript:,
 * overly long URLs, and lists exceeding MAX_INQUIRY_IMAGE_COUNT (15).
 */
export function validateAndNormalizeInquiryAttachments(
  input: unknown,
  defaultType: InquiryMediaType = 'image',
): InquiryAttachmentValidationResult {
  const extracted = extractCandidateEntries(input)
  if (!extracted.ok) return extracted

  const byUrl = new Map<string, InquiryMediaAttachment>()
  const ordered: InquiryMediaAttachment[] = []

  for (const entry of extracted.entries) {
    const urlCheck = validateSafeMediaUrl(entry.url)
    if (!urlCheck.ok) return urlCheck

    const type = inferInquiryMediaType({
      url: urlCheck.url,
      explicitType: entry.explicitType,
      mimeType: entry.mimeType,
      fileName: entry.fileName,
      defaultType,
    })

    const existing = byUrl.get(urlCheck.url)
    if (!existing) {
      const normalized: InquiryMediaAttachment = {
        url: urlCheck.url,
        type,
        ...(entry.mimeType ? { mimeType: entry.mimeType } : {}),
        ...(entry.fileName ? { fileName: entry.fileName } : {}),
        ...(entry.caption ? { caption: entry.caption } : {}),
        ...(entry.receivedAt ? { receivedAt: entry.receivedAt } : {}),
      }
      byUrl.set(urlCheck.url, normalized)
      ordered.push(normalized)
    } else {
      // Upgrade metadata if a richer object entry arrives for the same URL
      if (existing.type === 'image' && type === 'video') existing.type = 'video'
      if (!existing.mimeType && entry.mimeType) existing.mimeType = entry.mimeType
      if (!existing.fileName && entry.fileName) existing.fileName = entry.fileName
      if (!existing.caption && entry.caption) existing.caption = entry.caption
      if (!existing.receivedAt && entry.receivedAt) existing.receivedAt = entry.receivedAt
    }
  }

  if (ordered.length > MAX_INQUIRY_IMAGE_COUNT) {
    return {
      ok: false,
      error: `첨부 미디어는 최대 ${MAX_INQUIRY_IMAGE_COUNT}개까지 등록할 수 있습니다.`,
    }
  }

  return {
    ok: true,
    attachments: ordered,
    urls: ordered.map((a) => a.url),
  }
}

/**
 * Backward-compatible strict validator returning URL strings only.
 */
export function validateAndNormalizeInquiryImages(input: unknown): InquiryImageValidationResult {
  const result = validateAndNormalizeInquiryAttachments(input, 'image')
  if (!result.ok) return result
  return { ok: true, urls: result.urls }
}

function collectSafeAttachmentsFromUnknown(
  value: unknown,
  byUrl: Map<string, InquiryMediaAttachment>,
  out: InquiryMediaAttachment[],
  defaultType: InquiryMediaType,
): void {
  if (!value) return
  const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
  for (const entry of list) {
    if (out.length >= MAX_INQUIRY_IMAGE_COUNT) return
    let candidateUrl: unknown = entry
    let explicitType: unknown
    let mimeType: string | null = null
    let fileName: string | null = null
    let caption: string | null = null
    let receivedAt: string | null = null

    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const obj = entry as Record<string, unknown>
      candidateUrl = readObjectMediaCandidate(obj)
      explicitType = obj.type ?? obj.mediaType ?? obj.media_type
      mimeType = readOptionalString(obj.mimeType ?? obj.mime_type ?? obj.contentType ?? obj.content_type)
      fileName = readOptionalString(obj.fileName ?? obj.file_name ?? obj.name)
      caption = readOptionalString(obj.caption ?? obj.description ?? obj.alt)
      receivedAt = readOptionalString(obj.receivedAt ?? obj.received_at ?? obj.createdAt ?? obj.created_at)
    }

    if (isSafeExternalImageUrl(candidateUrl)) {
      const normalized = new URL(candidateUrl.trim()).toString()
      const type = inferInquiryMediaType({
        url: normalized,
        explicitType,
        mimeType,
        fileName,
        defaultType,
      })
      const existing = byUrl.get(normalized)
      if (!existing) {
        const attachment: InquiryMediaAttachment = {
          url: normalized,
          type,
          ...(mimeType ? { mimeType } : {}),
          ...(fileName ? { fileName } : {}),
          ...(caption ? { caption } : {}),
          ...(receivedAt ? { receivedAt } : {}),
        }
        byUrl.set(normalized, attachment)
        out.push(attachment)
      } else {
        if (existing.type === 'image' && type === 'video') existing.type = 'video'
        if (!existing.mimeType && mimeType) existing.mimeType = mimeType
        if (!existing.fileName && fileName) existing.fileName = fileName
        if (!existing.caption && caption) existing.caption = caption
        if (!existing.receivedAt && receivedAt) existing.receivedAt = receivedAt
      }
    }
  }
}

/**
 * Extracts safe http(s) image URLs embedded directly inside inquiry question text
 * (e.g. https://prs.ohouse.com/.../photo.jpg?w=1080).
 */
export function extractImageUrlsFromQuestionText(question: string | null | undefined): string[] {
  return extractMediaAttachmentsFromQuestionText(question)
    .filter((item) => item.type === 'image')
    .map((item) => item.url)
}

/**
 * Extracts safe http(s) image AND video URLs embedded directly inside inquiry question text.
 */
export function extractMediaAttachmentsFromQuestionText(
  question: string | null | undefined,
): InquiryMediaAttachment[] {
  if (!question || typeof question !== 'string') return []

  const seen = new Set<string>()
  const out: InquiryMediaAttachment[] = []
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

    let mediaType: InquiryMediaType | null = null
    if (VIDEO_PATH_EXT_RE.test(decodedPathname)) {
      mediaType = 'video'
    } else if (IMAGE_PATH_EXT_RE.test(decodedPathname)) {
      mediaType = 'image'
    }
    if (!mediaType) continue

    const normalized = parsed.toString()
    if (!seen.has(normalized)) {
      seen.add(normalized)
      out.push({ url: normalized, type: mediaType })
    }
  }

  return out
}

const VIDEO_KEY_SET = new Set<string>(INQUIRY_VIDEO_RAW_KEYS)

/**
 * Defensive read-side extractor for structured inquiry media attachments stored in raw_data.
 * Filters strictly to safe http/https URLs, deduplicates, preserves image/video/file types,
 * and caps at MAX_INQUIRY_IMAGE_COUNT.
 */
export function extractInquiryAttachmentsFromRawData(rawData: unknown): InquiryMediaAttachment[] {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return []
  const record = rawData as Record<string, unknown>
  const byUrl = new Map<string, InquiryMediaAttachment>()
  const out: InquiryMediaAttachment[] = []

  // Process explicit `attachments` first so structured metadata (type/mimeType/caption/receivedAt) wins,
  // followed by images/mediaUrls/videoUrls/photos.
  const orderedKeys = [
    'images',
    'imageUrls',
    'image_urls',
    'attachments',
    'mediaUrls',
    'media_urls',
    'videoUrls',
    'video_urls',
    'videos',
    'photoUrls',
    'photos',
  ] as const

  for (const key of orderedKeys) {
    collectSafeAttachmentsFromUnknown(
      record[key],
      byUrl,
      out,
      VIDEO_KEY_SET.has(key) ? 'video' : 'image',
    )
  }

  for (const nestedKey of ['questionInfo', 'rawInquiry'] as const) {
    const nested = record[nestedKey]
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const nestedRec = nested as Record<string, unknown>
      for (const key of orderedKeys) {
        collectSafeAttachmentsFromUnknown(
          nestedRec[key],
          byUrl,
          out,
          VIDEO_KEY_SET.has(key) ? 'video' : 'image',
        )
      }
    }
  }

  return out
}

/**
 * Defensive read-side extractor returning normalized URL strings (images + videos) from raw_data.
 */
export function extractInquiryImagesFromRawData(rawData: unknown): string[] {
  return extractInquiryAttachmentsFromRawData(rawData).map((item) => item.url)
}

/**
 * Combines safe inquiry attachments (images + videos + files) from raw_data and inline question text.
 */
export function extractInquiryAttachments(
  rawData: unknown,
  question?: string | null,
): InquiryMediaAttachment[] {
  const fromRaw = extractInquiryAttachmentsFromRawData(rawData)
  const fromText = extractMediaAttachmentsFromQuestionText(question)
  if (fromText.length === 0) return fromRaw

  const seen = new Set(fromRaw.map((a) => a.url))
  const merged = [...fromRaw]
  for (const item of fromText) {
    if (merged.length >= MAX_INQUIRY_IMAGE_COUNT) break
    if (!seen.has(item.url)) {
      seen.add(item.url)
      merged.push(item)
    }
  }
  return merged
}

/**
 * Combines safe inquiry media URLs from both raw_data attachment fields and inline question text.
 * Preserves order (explicit raw_data first, then inline text URLs), deduplicates,
 * and caps at MAX_INQUIRY_IMAGE_COUNT (15).
 */
export function extractInquiryImages(rawData: unknown, question?: string | null): string[] {
  return extractInquiryAttachments(rawData, question).map((item) => item.url)
}

/**
 * Merges newly incoming validated inquiry attachments onto existing attachments without removing existing entries.
 * Returns `{ merged, added }` only when at least one new attachment URL is added; otherwise null.
 */
export function mergeInquiryAttachmentsNonDestructively(
  existingAttachments: readonly InquiryMediaAttachment[],
  incomingAttachments: readonly InquiryMediaAttachment[],
): { merged: InquiryMediaAttachment[]; added: InquiryMediaAttachment[] } | null {
  if (incomingAttachments.length === 0) return null
  const seen = new Set(existingAttachments.map((a) => a.url))
  const merged: InquiryMediaAttachment[] = existingAttachments.map((a) => ({ ...a }))
  const added: InquiryMediaAttachment[] = []

  for (const entry of incomingAttachments) {
    if (merged.length >= MAX_INQUIRY_IMAGE_COUNT) break
    if (!isSafeExternalImageUrl(entry.url)) continue
    const normalizedUrl = new URL(entry.url.trim()).toString()
    if (!seen.has(normalizedUrl)) {
      seen.add(normalizedUrl)
      const normalizedItem: InquiryMediaAttachment = {
        ...entry,
        url: normalizedUrl,
        type: inferInquiryMediaType({
          url: normalizedUrl,
          explicitType: entry.type,
          mimeType: entry.mimeType,
          fileName: entry.fileName,
        }),
      }
      merged.push(normalizedItem)
      added.push(normalizedItem)
    }
  }

  return added.length > 0 ? { merged, added } : null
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
