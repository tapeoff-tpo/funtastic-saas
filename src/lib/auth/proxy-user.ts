import type { NextRequest, NextResponse } from 'next/server'
import { LOCAL_SESSION_COOKIE, validateLocalSession } from './local-session'
import type { CurrentUser } from './current-user'
import { shouldUseSecureSessionCookie } from './login-session'
import {
  PROXY_SESSION_COOKIE,
  buildClearedProxySessionCookie,
  buildProxySessionCookie,
  verifyProxySessionCookieValue,
} from './proxy-session-cookie'

export async function getProxyUser(
  request: NextRequest,
  response: NextResponse,
): Promise<CurrentUser | null> {
  const sessionToken = request.cookies.get(LOCAL_SESSION_COOKIE)?.value
  const snapshotValue = request.cookies.get(PROXY_SESSION_COOKIE)?.value

  if (sessionToken && snapshotValue) {
    const verified = await verifyProxySessionCookieValue(snapshotValue, sessionToken)
    if (verified) {
      return verified
    }
  }

  const user = await validateLocalSession(sessionToken)
  const secure = shouldUseSecureSessionCookie(request.headers)
  if (!user) {
    if (snapshotValue !== undefined) {
      const cleared = buildClearedProxySessionCookie(secure)
      response.cookies.set(cleared.name, cleared.value, cleared.options)
    }
    return null
  }

  if (sessionToken) {
    const issued = await buildProxySessionCookie({ sessionToken, user, secure })
    if (issued) {
      request.cookies.set(issued.name, issued.value)
      response.cookies.set(issued.name, issued.value, issued.options)
    }
  }
  return user
}
