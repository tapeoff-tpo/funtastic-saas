'use server'
import { compare } from 'bcryptjs'
import { createHash } from 'node:crypto'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { buildLoginSessionCookies, shouldUseSecureSessionCookie } from '@/lib/auth/login-session'
import { authDatabase, createLocalSession, LOCAL_SESSION_COOKIE } from '@/lib/auth/local-session'
import { buildProxySessionCookie } from '@/lib/auth/proxy-session-cookie'

export async function login(formData: FormData) {
  const email=String(formData.get('email') ?? '').trim().toLowerCase()
  const password=String(formData.get('password') ?? '')
  const sql=authDatabase()
  const [limit]=await sql`INSERT INTO app_auth_login_limits(email_hash) VALUES(${createHash('sha256').update(email).digest('hex')}) ON CONFLICT(email_hash) DO UPDATE SET attempts=CASE WHEN app_auth_login_limits.window_start<now()-interval '15 minutes' THEN 1 ELSE app_auth_login_limits.attempts+1 END,window_start=CASE WHEN app_auth_login_limits.window_start<now()-interval '15 minutes' THEN now() ELSE app_auth_login_limits.window_start END RETURNING attempts`
  if(Number(limit.attempts)>10)return {error:'로그인 시도가 많습니다. 15분 후 다시 시도해주세요.'}
  const [account]=await sql`SELECT user_id::text,password_hash FROM app_auth_accounts WHERE lower(email)=${email} AND approval_status='approved'`
  if(!account?.password_hash || !await compare(password,String(account.password_hash)))return {error:'로그인 정보가 올바르지 않거나 비밀번호 설정·승인이 필요합니다.'}
  const {token,expiresAt,user}=await createLocalSession(String(account.user_id))
  const cookieStore = await cookies()
  const requestHeaders = await headers()
  const secure = shouldUseSecureSessionCookie(requestHeaders)
  const rememberForOneWeek = formData.get('rememberForOneWeek') === 'on'
  cookieStore.set(LOCAL_SESSION_COOKIE, token, {
    httpOnly: true, secure, sameSite: 'lax', path: '/',
    ...(rememberForOneWeek ? { expires: expiresAt } : {}),
  })
  const proxyCookie = await buildProxySessionCookie({ sessionToken: token, user, secure })
  if (proxyCookie) {
    cookieStore.set(proxyCookie.name, proxyCookie.value, proxyCookie.options)
  }
  for (const cookie of buildLoginSessionCookies({ rememberForOneWeek, secure })) {
    cookieStore.set(cookie.name, cookie.value, cookie.options)
  }
  redirect('/dashboard')
}
