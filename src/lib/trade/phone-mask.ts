/**
 * Phone number masking utilities for trade shipment driver contacts and call summaries.
 * Ensures personal phone numbers are never stored or exposed in plaintext in DB columns,
 * API responses, or logs.
 */

const ALREADY_MASKED_RE = /^(?:01[016789]|02|0[3-6][1-5]|070|050\d)[-\s.]?\*{3,4}[-\s.]?\d{4}$/

/**
 * Masks a single phone number into `010-****-1234` (or `011-***-1234` / `032-****-1234`) form.
 * Idempotent when given an already-masked value.
 */
export function maskPhoneNumber(raw?: string | null): string | null {
  if (raw == null) return null
  const trimmed = raw.trim()
  if (!trimmed) return null

  if (ALREADY_MASKED_RE.test(trimmed)) {
    const parts = trimmed.split(/[-\s.]+/)
    if (parts.length === 3) {
      return `${parts[0]}-${parts[1]}-${parts[2]}`
    }
    return trimmed
  }

  let digits = trimmed.replace(/\D/g, '')
  if (!digits) return null

  // Normalize Korean international prefix (+82 / 82)
  if (digits.startsWith('82') && digits.length >= 11 && digits.length <= 13) {
    digits = `0${digits.slice(2)}`
  }

  // Korean mobile: 010/011/016/017/018/019 (10 or 11 digits)
  if (/^01[016789]\d{7,8}$/.test(digits)) {
    const prefix = digits.slice(0, 3)
    const last4 = digits.slice(-4)
    const middleStars = digits.length === 11 ? '****' : '***'
    return `${prefix}-${middleStars}-${last4}`
  }

  // Seoul landline: 02 (9 or 10 digits)
  if (/^02\d{7,8}$/.test(digits)) {
    const last4 = digits.slice(-4)
    const middleStars = digits.length === 10 ? '****' : '***'
    return `02-${middleStars}-${last4}`
  }

  // Other Korean area / VoIP codes (031~064, 070, 050x)
  if (/^050\d\d{7,8}$/.test(digits)) {
    return `${digits.slice(0, 4)}-****-${digits.slice(-4)}`
  }
  if (/^0[3-9]\d\d{6,8}$/.test(digits)) {
    const prefix = digits.slice(0, 3)
    const last4 = digits.slice(-4)
    return `${prefix}-****-${last4}`
  }

  // Fallback for any other digit string that looks like a phone number (>= 7 digits)
  if (digits.length >= 7) {
    const prefix = digits.slice(0, Math.min(3, digits.length - 4))
    const last4 = digits.slice(-4)
    return `${prefix}-****-${last4}`
  }

  // Short non-phone fragment: mask all but last 2 chars to be safe
  if (digits.length >= 4) {
    return `****-${digits.slice(-2)}`
  }

  return '****'
}

// Matches Korean mobile numbers with or without separators or +82 prefix inside free text.
const INLINE_MOBILE_RE =
  /(?<![0-9])(?:\+?82[-\s.]?0?1([016789])|01([016789]))[-\s.]?(\d{3,4})[-\s.]?(\d{4})(?![0-9])/g

// Matches Korean landline/070 numbers with separators inside free text (requires separators so order/BL numbers are not falsely masked).
const INLINE_LANDLINE_RE =
  /(?<![0-9])(02|0[3-6][1-5]|070)[-\s.](\d{3,4})[-\s.](\d{4})(?![0-9])/g

/**
 * Masks any phone numbers accidentally embedded inside free-text notes or call summaries.
 */
export function maskPhoneNumbersInText(text?: string | null): string | null {
  if (text == null) return null
  if (!text) return text

  let masked = text.replace(
    INLINE_MOBILE_RE,
    (_match, intlSecondDigit: string | undefined, localSecondDigit: string | undefined, middle: string, last4: string) => {
      const prefix = `01${intlSecondDigit ?? localSecondDigit ?? '0'}`
      const stars = middle.length === 4 ? '****' : '***'
      return `${prefix}-${stars}-${last4}`
    },
  )

  masked = masked.replace(
    INLINE_LANDLINE_RE,
    (_match, area: string, middle: string, last4: string) => {
      const stars = middle.length === 4 ? '****' : '***'
      return `${area}-${stars}-${last4}`
    },
  )

  return masked
}

/**
 * Recursively masks phone numbers inside string values of an arbitrary JSON-safe object.
 */
export function maskPhoneNumbersInJson<T>(value: T): T {
  if (typeof value === 'string') {
    return maskPhoneNumbersInText(value) as T
  }
  if (Array.isArray(value)) {
    return value.map((item) => maskPhoneNumbersInJson(item)) as T
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/phone|tel|mobile|hp|contact/i.test(k) && typeof v === 'string') {
        out[k] = maskPhoneNumber(v)
      } else {
        out[k] = maskPhoneNumbersInJson(v)
      }
    }
    return out as T
  }
  return value
}
