import { cookies, headers } from 'next/headers'
import { NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/auth/current-user'
import { LOCAL_SESSION_COOKIE } from '@/lib/auth/local-session'
import { shouldUseSecureSessionCookie } from '@/lib/auth/login-session'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import {
  PROXY_SESSION_COOKIE,
  buildClearedProxySessionCookie,
  buildProxySessionCookie,
} from '@/lib/auth/proxy-session-cookie'

export async function GET() {
  const user = await getCurrentUser()
  const access = user ? await getUserMenuAccess(user.id, user) : null
  const cookieStore = await cookies()
  const secure = shouldUseSecureSessionCookie(await headers())

  if (!user || !access) {
    const denied = NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
    if (cookieStore.has(PROXY_SESSION_COOKIE)) {
      const cleared = buildClearedProxySessionCookie(secure)
      denied.cookies.set(cleared.name, cleared.value, cleared.options)
    }
    return denied
  }

  const response = NextResponse.json(access, { headers: { 'Cache-Control': 'private, no-store' } })
  const sessionToken = cookieStore.get(LOCAL_SESSION_COOKIE)?.value
  if (sessionToken) {
    const proxyCookie = await buildProxySessionCookie({
      sessionToken,
      user: user.authorization ? user : {
        ...user,
        authorization: { deactivatedAt: null, email: '', access },
      },
      secure,
    })
    if (proxyCookie) {
      response.cookies.set(proxyCookie.name, proxyCookie.value, proxyCookie.options)
    }
  }
  return response
}
