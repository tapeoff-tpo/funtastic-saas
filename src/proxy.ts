import { NextResponse, type NextRequest } from 'next/server'
import { getProxyUser } from '@/lib/auth/proxy-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canAccessApi, canAccessPage } from '@/lib/auth/menu-permissions'
import {
  LOGIN_SESSION_MODE_COOKIE,
  LOGIN_SESSION_PROOF_COOKIE,
  hasExpiredManagedLoginSession,
  shouldUseSecureSessionCookie,
} from '@/lib/auth/login-session'
import {
  PROXY_SESSION_COOKIE,
  buildClearedProxySessionCookie,
} from '@/lib/auth/proxy-session-cookie'

function copyResponseCookies(source: NextResponse, target: NextResponse): NextResponse {
  for (const cookie of source.cookies.getAll()) {
    target.cookies.set(cookie)
  }
  return target
}

function clearProxySnapshotCookieIfPresent(request: NextRequest, response: NextResponse) {
  if (!request.cookies.has(PROXY_SESSION_COOKIE)) return
  const cleared = buildClearedProxySessionCookie(shouldUseSecureSessionCookie(request.headers))
  response.cookies.set(cleared.name, cleared.value, cleared.options)
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  const supabaseResponse = NextResponse.next({
    request,
  })

  // Public & static metadata / PWA icon endpoints do not need an auth lookup.
  const isPublicMetadataAsset =
    pathname === '/manifest.webmanifest'
    || pathname === '/favicon.ico'
    || pathname === '/robots.txt'
    || pathname === '/sitemap.xml'
    || pathname === '/apple-touch-icon.png'
    || /^\/icon-[0-9a-zA-Z_-]+\.png$/.test(pathname)
  const isSmsBridgeDeviceEndpoint =
    pathname === '/api/sms-bridge/pair'
    || pathname === '/api/sms-bridge/messages'
    || pathname === '/api/sms-bridge/heartbeat'
  // Figma plugins cannot send the browser's Supabase cookie. These routes
  // authenticate with a one-time pairing code or an opaque bridge token.
  const isFigmaBridgeEndpoint = pathname.startsWith('/api/operations/detail-pages/bridge/')
  // Figma loads image fills directly and cannot carry the SaaS auth cookie.
  // Detail-page assets are non-sensitive generated product images only.
  const isDetailPageAsset = pathname.startsWith('/detail-page-assets/')
  const isBotApiEndpoint =
    pathname === '/api/bot/health'
    || pathname === '/api/bot/ingest'
    || pathname.startsWith('/api/bot/ingest/')
    || pathname === '/api/bot/inquiries'
    || pathname.startsWith('/api/bot/inquiries/')
    || pathname === '/api/bot/shipping/blocked-waybills'
    || pathname === '/api/bot/shipping/office-recalls'
    || pathname.startsWith('/api/bot/shipping/')
    || pathname === '/api/bot/claims/inspections'
    || pathname.startsWith('/api/bot/claims/')
    || pathname === '/api/bot/trade/shipments'
    || pathname.startsWith('/api/bot/trade/')
    || pathname === '/api/bot/costs/batches'
    || pathname.startsWith('/api/bot/costs/')
    || pathname === '/api/bot/analytics/sales-reports'
    || pathname === '/api/bot/analytics/product-intelligence'
    || pathname === '/api/bot/analytics/settlement-calendar'
    || pathname.startsWith('/api/bot/analytics/')
    || pathname === '/api/bot/quarantine/sync'
    || pathname.startsWith('/api/bot/quarantine/')
    || pathname === '/api/bot/marketing/calendar'
    || pathname.startsWith('/api/bot/marketing/')
    || pathname === '/api/orders/bulk/mark-external-shipped'
    || pathname === '/api/analytics/product-intelligence/export'
    || pathname.startsWith('/api/analytics/dead-stock/')
  const hasBotTokenHeader = Boolean(
    request.headers.get('authorization')?.trim() || request.headers.get('x-bot-token')?.trim(),
  )

  if (
    (process.env.NODE_ENV === 'development' && (pathname === '/deposit-preview' || pathname === '/deposit-preview/rtpay'))
    || pathname === '/api/health'
    || pathname === '/set-password'
    || pathname.startsWith('/api/debug/')
    || pathname.startsWith('/auth/callback')
    || isPublicMetadataAsset
    || isSmsBridgeDeviceEndpoint
    || isFigmaBridgeEndpoint
    || isDetailPageAsset
    || (isBotApiEndpoint && hasBotTokenHeader)
  ) {
    return supabaseResponse
  }

  const hasAuthCookie = request.cookies
    .getAll()
    .some((cookie) => cookie.name === 'funtastic_session')

  if (!hasAuthCookie) {
    if (isBotApiEndpoint) {
      return supabaseResponse
    }
    if (pathname === '/login') {
      clearProxySnapshotCookieIfPresent(request, supabaseResponse)
      return supabaseResponse
    }

    const url = request.nextUrl.clone()
    url.pathname = '/login'
    const redirectResponse = NextResponse.redirect(url)
    clearProxySnapshotCookieIfPresent(request, redirectResponse)
    return redirectResponse
  }

  const sessionMode = request.cookies.get(LOGIN_SESSION_MODE_COOKIE)?.value
  const sessionProof = request.cookies.get(LOGIN_SESSION_PROOF_COOKIE)?.value
  if (process.env.AUTH_PROVIDER !== 'local' && hasExpiredManagedLoginSession(sessionMode, sessionProof)) {
    if (pathname.startsWith('/api/')) {
      const expiredApi = NextResponse.json(
        { error: '로그인 세션이 만료되었습니다. 다시 로그인해주세요.' },
        { status: 401 },
      )
      clearProxySnapshotCookieIfPresent(request, expiredApi)
      return expiredApi
    }

    if (pathname !== '/login') {
      const url = request.nextUrl.clone()
      url.pathname = '/login'
      url.searchParams.set('reason', 'session_expired')
      const expiredRedirect = NextResponse.redirect(url)
      clearProxySnapshotCookieIfPresent(request, expiredRedirect)
      return expiredRedirect
    }
  }

  // Prevent caching of authenticated responses
  supabaseResponse.headers.set('Cache-Control', 'private, no-store')

  if (pathname !== '/login') {
    const user = await getProxyUser(request, supabaseResponse)
    const access = user ? await getUserMenuAccess(user.id, user) : null
    const isApi = pathname.startsWith('/api/')
    if (!access) {
      const denied = isApi
        ? NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
        : NextResponse.redirect(new URL('/login', request.url))
      return copyResponseCookies(supabaseResponse, denied)
    }
    const allowed = isApi ? canAccessApi(access, pathname, request.method) : canAccessPage(access, pathname)
    if (!allowed) {
      const forbidden = (isApi || request.method !== 'GET')
        ? NextResponse.json({ error: '이 메뉴에 접근할 권한이 없습니다.' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } })
        : NextResponse.redirect(new URL('/access-denied', request.url))
      return copyResponseCookies(supabaseResponse, forbidden)
    }
    const next = NextResponse.next({ request: { headers: request.headers } })
    copyResponseCookies(supabaseResponse, next)
    next.headers.set('Cache-Control', 'private, no-store')
    return next
  }

  // Visiting /login (e.g. after a server-side redirect when DB session was revoked)
  // immediately drops any short-lived proxy snapshot cookie without a DB trip.
  clearProxySnapshotCookieIfPresent(request, supabaseResponse)
  return supabaseResponse
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon\\.ico|manifest\\.webmanifest|apple-touch-icon\\.png|icon-[^/]+\\.png|robots\\.txt|sitemap\\.xml|api/auth).*)'],
}
