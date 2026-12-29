'use server'

import { redirect } from 'next/navigation'
import { cookies, headers } from 'next/headers'
import { createClient } from '@/lib/auth/server'
import { buildClearedLoginSessionCookies, shouldUseSecureSessionCookie } from '@/lib/auth/login-session'
import { buildClearedProxySessionCookie } from '@/lib/auth/proxy-session-cookie'

export async function signOut() {
  const supabase = await createClient()
  await supabase.auth.signOut()
  const cookieStore = await cookies()
  const secure = shouldUseSecureSessionCookie(await headers())
  const clearedProxy = buildClearedProxySessionCookie(secure)
  cookieStore.set(clearedProxy.name, clearedProxy.value, clearedProxy.options)
  for (const cookie of buildClearedLoginSessionCookies(secure)) {
    cookieStore.set(cookie.name, cookie.value, cookie.options)
  }
  redirect('/login')
}
