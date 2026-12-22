export const LOGIN_SESSION_MODE_COOKIE = 'funtastic-login-session-mode'
export const LOGIN_SESSION_PROOF_COOKIE = 'funtastic-login-session-proof'
export const ONE_WEEK_SECONDS = 7 * 24 * 60 * 60
const MODE_COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60

type SessionCookieOptions = {
  httpOnly: boolean
  sameSite: 'lax'
  secure: boolean
  path: '/'
  maxAge?: number
}

export type LoginSessionCookie = {
  name: string
  value: string
  options: SessionCookieOptions
}

/**
 * The mode marker outlives the actual session-proof cookie. That lets the
 * proxy distinguish an expired seven-day/session-only login from a legacy
 * session created before this policy was added.
 */
export function buildLoginSessionCookies(input: {
  rememberForOneWeek: boolean
  secure: boolean
}): LoginSessionCookie[] {
  const base: SessionCookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: input.secure,
    path: '/',
  }

  return [
    {
      name: LOGIN_SESSION_MODE_COOKIE,
      value: input.rememberForOneWeek ? 'week' : 'session',
      options: { ...base, maxAge: MODE_COOKIE_MAX_AGE_SECONDS },
    },
    {
      name: LOGIN_SESSION_PROOF_COOKIE,
      value: '1',
      options: input.rememberForOneWeek
        ? { ...base, maxAge: ONE_WEEK_SECONDS }
        : base,
    },
  ]
}

export function buildClearedLoginSessionCookies(secure: boolean): LoginSessionCookie[] {
  const options: SessionCookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: 0,
  }

  return [
    { name: LOGIN_SESSION_MODE_COOKIE, value: '', options },
    { name: LOGIN_SESSION_PROOF_COOKIE, value: '', options },
  ]
}

export function hasExpiredManagedLoginSession(
  mode: string | undefined,
  proof: string | undefined,
): boolean {
  return (mode === 'week' || mode === 'session') && proof !== '1'
}

type RequestHeaderLookup = {
  get(name: string): string | null | undefined
}

function isLoopbackHost(rawHost: string | null | undefined): boolean {
  if (!rawHost) return false
  const firstHost = rawHost.split(',')[0]?.trim().toLowerCase() ?? ''
  if (!firstHost) return false
  if (firstHost.startsWith('[')) {
    const bracketEnd = firstHost.indexOf(']')
    const ipv6Host = bracketEnd >= 0 ? firstHost.slice(0, bracketEnd + 1) : firstHost
    return ipv6Host === '[::1]'
  }
  const hostname = firstHost.split(':')[0]
  return hostname === 'localhost' || hostname === '127.0.0.1'
}

function parseUrlOrigin(rawUrl: string | null | undefined): {
  protocol: string
  host: string
} | null {
  if (!rawUrl) return null
  try {
    const parsed = new URL(rawUrl)
    return { protocol: parsed.protocol.toLowerCase(), host: parsed.host }
  } catch {
    return null
  }
}

/**
 * Production always defaults to `Secure` session cookies.
 * Only relax `Secure` to `false` for plain-HTTP requests served strictly on
 * a loopback host (`localhost`, `127.0.0.1`, `[::1]`) so Safari and strict HTTP
 * clients can complete local `next start` preview logins without weakening
 * HTTPS production deployments.
 */
export function shouldUseSecureSessionCookie(
  requestHeaders?: RequestHeaderLookup | null,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): boolean {
  if (nodeEnv !== 'production') return false
  if (!requestHeaders) return true

  const forwardedProto = requestHeaders.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
  if (forwardedProto === 'https') return true

  const hostHeader = requestHeaders.get('x-forwarded-host') || requestHeaders.get('host')
  if (!isLoopbackHost(hostHeader)) return true

  const origin = parseUrlOrigin(requestHeaders.get('origin'))
  if (origin) {
    if (origin.protocol === 'https:') return true
    if (origin.protocol === 'http:' && isLoopbackHost(origin.host)) return false
    return true
  }

  const referer = parseUrlOrigin(requestHeaders.get('referer'))
  if (referer) {
    if (referer.protocol === 'https:') return true
    if (referer.protocol === 'http:' && isLoopbackHost(referer.host)) return false
    return true
  }

  return !(forwardedProto === 'http' || !forwardedProto)
}
