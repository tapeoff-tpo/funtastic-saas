import type { CurrentUser } from './current-user'
import type { LoginSessionCookie } from './login-session'
import { MENU_PATHS, type MenuAccess } from './menu-permissions'

export const PROXY_SESSION_COOKIE = 'funtastic_proxy_session'
export const PROXY_SESSION_TTL_SECONDS = 180

const PAYLOAD_VERSION = 1
const MAX_CLOCK_SKEW_SECONDS = 30
const KEY_DERIVATION_DOMAIN = 'funtastic-proxy-session-hmac-v1'

/**
 * Server-only secret environment variable names checked in priority order.
 * Never includes NEXT_PUBLIC_* variables or any hardcoded plaintext fallback.
 */
const SECRET_ENV_KEYS = [
  'PROXY_SESSION_SECRET',
  'AUTH_SESSION_SECRET',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SAAS_DEPOSIT_SYNC_TOKEN',
  'DATABASE_URL',
] as const

type ProxySessionPayload = {
  v: typeof PAYLOAD_VERSION
  c: string
  u: string
  sh: string
  iat: number
  exp: number
  pw?: 1
  sa: 0 | 1
  am: string | null
  ax?: string[]
  ro?: string
  rx?: string[]
  np?: 1
  dp: 0 | 1
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function computeCatalogueFingerprint(paths: readonly string[]): string {
  let hash = 0x811c9dc5
  const input = `${paths.length}:${paths.join('\n')}`
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

const MENU_CATALOGUE_FINGERPRINT = computeCatalogueFingerprint(MENU_PATHS)
const MENU_INDEX_BY_PATH = new Map<string, number>(
  MENU_PATHS.map((path, index) => [path, index]),
)
const MENU_BITSET_BYTE_LENGTH = Math.ceil(MENU_PATHS.length / 8)

function asArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes.buffer as ArrayBuffer
  }
  return bytes.slice().buffer as ArrayBuffer
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(value: string): Uint8Array | null {
  if (value === '') return new Uint8Array(0)
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null
  const remainder = value.length % 4
  if (remainder === 1) return null
  const padded = value.replace(/-/g, '+').replace(/_/g, '/')
    + (remainder === 0 ? '' : '='.repeat(4 - remainder))
  try {
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes
  } catch {
    return null
  }
}

function resolveRawSigningSecret(): string | null {
  for (const envKey of SECRET_ENV_KEYS) {
    const candidate = process.env[envKey]?.trim()
    if (candidate && candidate.length >= 16) {
      return `${envKey}:${candidate}`
    }
  }
  return null
}

let cachedSigningKey: {
  secretMaterial: string
  keyPromise: Promise<CryptoKey>
} | null = null

function getHmacSigningKey(): Promise<CryptoKey> | null {
  const secretMaterial = resolveRawSigningSecret()
  if (!secretMaterial || !globalThis.crypto?.subtle) {
    return null
  }
  if (cachedSigningKey?.secretMaterial === secretMaterial) {
    return cachedSigningKey.keyPromise
  }
  const keyPromise = (async () => {
    const domainSeparated = encoder.encode(`${KEY_DERIVATION_DOMAIN}\0${secretMaterial}`)
    const derivedKeyBytes = await globalThis.crypto.subtle.digest(
      'SHA-256',
      asArrayBuffer(domainSeparated),
    )
    return globalThis.crypto.subtle.importKey(
      'raw',
      derivedKeyBytes,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign', 'verify'],
    )
  })()
  cachedSigningKey = { secretMaterial, keyPromise }
  return keyPromise
}

async function hashSessionToken(sessionToken: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    asArrayBuffer(encoder.encode(sessionToken)),
  )
  return toBase64Url(new Uint8Array(digest))
}

function encodeMenuList(paths: readonly string[]): { bitset: string; extra?: string[] } {
  const bytes = new Uint8Array(MENU_BITSET_BYTE_LENGTH)
  const extra: string[] = []
  for (const path of paths) {
    const index = MENU_INDEX_BY_PATH.get(path)
    if (index !== undefined) {
      bytes[index >> 3]! |= 1 << (index & 7)
    } else if (!extra.includes(path)) {
      extra.push(path)
    }
  }
  return {
    bitset: toBase64Url(bytes),
    ...(extra.length > 0 ? { extra } : {}),
  }
}

function decodeMenuList(bitset: string, extra?: unknown): string[] | null {
  const bytes = fromBase64Url(bitset)
  if (!bytes || bytes.length !== MENU_BITSET_BYTE_LENGTH) {
    return null
  }
  if (extra !== undefined && (!Array.isArray(extra) || extra.some((item) => typeof item !== 'string'))) {
    return null
  }
  const paths: string[] = []
  for (let index = 0; index < MENU_PATHS.length; index++) {
    if ((bytes[index >> 3]! & (1 << (index & 7))) !== 0) {
      paths.push(MENU_PATHS[index]!)
    }
  }
  if (Array.isArray(extra)) {
    for (const item of extra) {
      if (!paths.includes(item)) {
        paths.push(item)
      }
    }
  }
  return paths
}

export async function createProxySessionCookieValue(input: {
  sessionToken: string
  user: CurrentUser
  nowMs?: number
  ttlSeconds?: number
}): Promise<string | null> {
  const { sessionToken, user } = input
  const authorization = user.authorization
  if (!sessionToken || !user.id || !authorization?.access || authorization.deactivatedAt) {
    return null
  }
  const keyPromise = getHmacSigningKey()
  if (!keyPromise) {
    return null
  }

  const ttlSeconds = input.ttlSeconds ?? PROXY_SESSION_TTL_SECONDS
  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0 || ttlSeconds > PROXY_SESSION_TTL_SECONDS) {
    return null
  }

  const iat = Math.floor((input.nowMs ?? Date.now()) / 1000)
  const exp = iat + ttlSeconds
  const access = authorization.access
  const encodedAllowed = access.allowedMenus === null ? null : encodeMenuList(access.allowedMenus)
  const encodedReadOnly = access.readOnlyMenus === undefined ? undefined : encodeMenuList(access.readOnlyMenus)

  const payload: ProxySessionPayload = {
    v: PAYLOAD_VERSION,
    c: MENU_CATALOGUE_FINGERPRINT,
    u: user.id,
    sh: await hashSessionToken(sessionToken),
    iat,
    exp,
    ...(user.mustChangePassword ? { pw: 1 } : {}),
    sa: access.superAdmin ? 1 : 0,
    am: encodedAllowed ? encodedAllowed.bitset : null,
    ...(encodedAllowed?.extra ? { ax: encodedAllowed.extra } : {}),
    ...(encodedReadOnly ? { ro: encodedReadOnly.bitset } : {}),
    ...(encodedReadOnly?.extra ? { rx: encodedReadOnly.extra } : {}),
    ...(access.newProductsReadOnly ? { np: 1 } : {}),
    dp: access.canDeletePurchases ? 1 : 0,
  }

  const encodedPayload = toBase64Url(encoder.encode(JSON.stringify(payload)))
  const key = await keyPromise
  const signature = await globalThis.crypto.subtle.sign(
    'HMAC',
    key,
    asArrayBuffer(encoder.encode(encodedPayload)),
  )
  return `${encodedPayload}.${toBase64Url(new Uint8Array(signature))}`
}

export async function verifyProxySessionCookieValue(
  cookieValue: string | undefined,
  sessionToken: string | undefined,
  nowMs: number = Date.now(),
): Promise<CurrentUser | null> {
  if (!cookieValue || !sessionToken) {
    return null
  }
  const dotIndex = cookieValue.indexOf('.')
  if (dotIndex <= 0 || cookieValue.indexOf('.', dotIndex + 1) !== -1) {
    return null
  }
  const keyPromise = getHmacSigningKey()
  if (!keyPromise) {
    return null
  }

  const encodedPayload = cookieValue.slice(0, dotIndex)
  const encodedSignature = cookieValue.slice(dotIndex + 1)
  const signatureBytes = fromBase64Url(encodedSignature)
  if (!signatureBytes || signatureBytes.length !== 32) {
    return null
  }

  try {
    const key = await keyPromise
    const signatureValid = await globalThis.crypto.subtle.verify(
      'HMAC',
      key,
      asArrayBuffer(signatureBytes),
      asArrayBuffer(encoder.encode(encodedPayload)),
    )
    if (!signatureValid) {
      return null
    }

    const payloadBytes = fromBase64Url(encodedPayload)
    if (!payloadBytes) {
      return null
    }
    const raw = JSON.parse(decoder.decode(payloadBytes)) as Partial<ProxySessionPayload>
    if (
      raw.v !== PAYLOAD_VERSION
      || raw.c !== MENU_CATALOGUE_FINGERPRINT
      || typeof raw.u !== 'string'
      || raw.u.length === 0
      || typeof raw.sh !== 'string'
      || typeof raw.iat !== 'number'
      || !Number.isInteger(raw.iat)
      || typeof raw.exp !== 'number'
      || !Number.isInteger(raw.exp)
      || (raw.sa !== 0 && raw.sa !== 1)
      || (raw.dp !== 0 && raw.dp !== 1)
      || (raw.pw !== undefined && raw.pw !== 1)
      || (raw.np !== undefined && raw.np !== 1)
      || (raw.am !== null && typeof raw.am !== 'string')
      || (raw.ro !== undefined && typeof raw.ro !== 'string')
    ) {
      return null
    }

    const nowSeconds = Math.floor(nowMs / 1000)
    if (
      nowSeconds >= raw.exp
      || raw.iat > nowSeconds + MAX_CLOCK_SKEW_SECONDS
      || raw.exp <= raw.iat
      || raw.exp - raw.iat > PROXY_SESSION_TTL_SECONDS + MAX_CLOCK_SKEW_SECONDS
    ) {
      return null
    }

    const expectedSessionHash = await hashSessionToken(sessionToken)
    if (raw.sh !== expectedSessionHash) {
      return null
    }

    let allowedMenus: string[] | null = null
    if (raw.am !== null) {
      allowedMenus = decodeMenuList(raw.am, raw.ax)
      if (!allowedMenus) return null
    }

    let readOnlyMenus: string[] | undefined
    if (raw.ro !== undefined) {
      const decodedReadOnly = decodeMenuList(raw.ro, raw.rx)
      if (!decodedReadOnly) return null
      readOnlyMenus = decodedReadOnly
    }

    const access: MenuAccess = {
      superAdmin: raw.sa === 1,
      allowedMenus,
      ...(raw.np === 1 ? { newProductsReadOnly: true } : {}),
      ...(readOnlyMenus !== undefined ? { readOnlyMenus } : {}),
      canDeletePurchases: raw.dp === 1,
    }

    return {
      id: raw.u,
      mustChangePassword: raw.pw === 1,
      authorization: {
        deactivatedAt: null,
        email: '',
        access,
      },
    }
  } catch {
    return null
  }
}

export async function buildProxySessionCookie(input: {
  sessionToken: string
  user: CurrentUser
  secure: boolean
  nowMs?: number
  ttlSeconds?: number
}): Promise<LoginSessionCookie | null> {
  const ttlSeconds = input.ttlSeconds ?? PROXY_SESSION_TTL_SECONDS
  const value = await createProxySessionCookieValue({
    sessionToken: input.sessionToken,
    user: input.user,
    nowMs: input.nowMs,
    ttlSeconds,
  })
  if (!value) {
    return null
  }
  return {
    name: PROXY_SESSION_COOKIE,
    value,
    options: {
      httpOnly: true,
      sameSite: 'lax',
      secure: input.secure,
      path: '/',
      maxAge: ttlSeconds,
    },
  }
}

export function buildClearedProxySessionCookie(secure: boolean): LoginSessionCookie {
  return {
    name: PROXY_SESSION_COOKIE,
    value: '',
    options: {
      httpOnly: true,
      sameSite: 'lax',
      secure,
      path: '/',
      maxAge: 0,
    },
  }
}
