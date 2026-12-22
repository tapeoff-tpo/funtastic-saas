import { describe, expect, it } from 'vitest'
import {
  LOGIN_SESSION_MODE_COOKIE,
  LOGIN_SESSION_PROOF_COOKIE,
  ONE_WEEK_SECONDS,
  buildClearedLoginSessionCookies,
  buildLoginSessionCookies,
  hasExpiredManagedLoginSession,
  shouldUseSecureSessionCookie,
} from './login-session'

describe('login session policy', () => {
  it('keeps a checked login valid for one week', () => {
    const cookies = buildLoginSessionCookies({ rememberForOneWeek: true, secure: true })

    expect(cookies).toEqual([
      expect.objectContaining({ name: LOGIN_SESSION_MODE_COOKIE, value: 'week' }),
      expect.objectContaining({
        name: LOGIN_SESSION_PROOF_COOKIE,
        value: '1',
        options: expect.objectContaining({ maxAge: ONE_WEEK_SECONDS, secure: true }),
      }),
    ])
  })

  it('uses a browser-session proof when login persistence is not checked', () => {
    const cookies = buildLoginSessionCookies({ rememberForOneWeek: false, secure: false })

    expect(cookies[0]).toMatchObject({
      name: LOGIN_SESSION_MODE_COOKIE,
      value: 'session',
      options: { maxAge: 400 * 24 * 60 * 60 },
    })
    expect(cookies[1]).toMatchObject({
      name: LOGIN_SESSION_PROOF_COOKIE,
      value: '1',
      options: { secure: false },
    })
    expect(cookies[1].options.maxAge).toBeUndefined()
  })

  it('only treats managed sessions with a missing proof as expired', () => {
    expect(hasExpiredManagedLoginSession('week', undefined)).toBe(true)
    expect(hasExpiredManagedLoginSession('session', undefined)).toBe(true)
    expect(hasExpiredManagedLoginSession('week', '1')).toBe(false)
    expect(hasExpiredManagedLoginSession(undefined, undefined)).toBe(false)
  })

  it('clears both session policy cookies on sign-out', () => {
    const cookies = buildClearedLoginSessionCookies(true)
    expect(cookies).toHaveLength(2)
    expect(cookies.every((cookie) => cookie.options.maxAge === 0)).toBe(true)
  })

  it('keeps Secure cookies on production HTTPS and non-loopback hosts while allowing local HTTP loopback preview', () => {
    expect(shouldUseSecureSessionCookie(null, 'development')).toBe(false)
    expect(shouldUseSecureSessionCookie(null, 'production')).toBe(true)
    expect(
      shouldUseSecureSessionCookie(
        new Headers({
          host: 'funtastic-saas-vercel.vercel.app',
          'x-forwarded-proto': 'https',
          origin: 'https://funtastic-saas-vercel.vercel.app',
        }),
        'production',
      ),
    ).toBe(true)
    expect(
      shouldUseSecureSessionCookie(
        new Headers({
          host: 'funtastic-saas-vercel.vercel.app',
          origin: 'http://funtastic-saas-vercel.vercel.app',
        }),
        'production',
      ),
    ).toBe(true)
    expect(
      shouldUseSecureSessionCookie(
        new Headers({
          host: 'localhost:3105',
          'x-forwarded-proto': 'https',
          origin: 'https://localhost:3105',
        }),
        'production',
      ),
    ).toBe(true)
    expect(
      shouldUseSecureSessionCookie(
        new Headers({
          host: 'localhost:3105',
          origin: 'http://localhost:3105',
        }),
        'production',
      ),
    ).toBe(false)
    expect(
      shouldUseSecureSessionCookie(
        new Headers({
          host: '127.0.0.1:3105',
          origin: 'http://127.0.0.1:3105',
        }),
        'production',
      ),
    ).toBe(false)
    expect(
      shouldUseSecureSessionCookie(
        new Headers({
          host: 'localhost:3105',
          origin: 'http://evil.example',
        }),
        'production',
      ),
    ).toBe(true)
  })
})
