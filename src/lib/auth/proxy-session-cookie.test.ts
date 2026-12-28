import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PROXY_SESSION_COOKIE,
  PROXY_SESSION_TTL_SECONDS,
  buildClearedProxySessionCookie,
  buildProxySessionCookie,
  createProxySessionCookieValue,
  verifyProxySessionCookieValue,
} from './proxy-session-cookie'
import type { CurrentUser } from './current-user'

const SESSION_TOKEN = 'a'.repeat(43)
const OTHER_SESSION_TOKEN = 'b'.repeat(43)

function sampleUser(overrides: Partial<CurrentUser> = {}): CurrentUser {
  return {
    id: '00000000-0000-4000-8000-000000000101',
    mustChangePassword: false,
    authorization: {
      deactivatedAt: null,
      email: 'staff@example.com',
      access: {
        superAdmin: false,
        allowedMenus: ['/orders', '/cs/inquiries', '/purchasing/orders'],
        readOnlyMenus: ['/purchasing/orders'],
        newProductsReadOnly: true,
        canDeletePurchases: true,
      },
    },
    ...overrides,
  }
}

describe('HMAC-signed proxy session cookie', () => {
  beforeEach(() => {
    vi.stubEnv('PROXY_SESSION_SECRET', 'unit-test-proxy-signing-secret-material-32b')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('signs and verifies restricted menu access, read-only flags, and session binding via Web Crypto', async () => {
    const nowMs = 1_760_000_000_000
    const user = sampleUser()
    const cookie = await buildProxySessionCookie({
      sessionToken: SESSION_TOKEN,
      user,
      secure: true,
      nowMs,
    })

    expect(cookie).not.toBeNull()
    expect(cookie?.name).toBe(PROXY_SESSION_COOKIE)
    expect(cookie?.options).toEqual({
      httpOnly: true,
      sameSite: 'lax',
      secure: true,
      path: '/',
      maxAge: PROXY_SESSION_TTL_SECONDS,
    })

    const verified = await verifyProxySessionCookieValue(cookie!.value, SESSION_TOKEN, nowMs + 60_000)
    expect(verified).toEqual({
      id: user.id,
      mustChangePassword: false,
      authorization: {
        deactivatedAt: null,
        email: '',
        access: {
          superAdmin: false,
          allowedMenus: ['/orders', '/cs/inquiries', '/purchasing/orders'],
          readOnlyMenus: ['/purchasing/orders'],
          newProductsReadOnly: true,
          canDeletePurchases: true,
        },
      },
    })
  })

  it('round-trips unrestricted super-admin permissions compactly', async () => {
    const nowMs = 1_760_000_000_000
    const user = sampleUser({
      mustChangePassword: true,
      authorization: {
        deactivatedAt: null,
        email: 'owner@example.com',
        access: {
          superAdmin: true,
          allowedMenus: null,
          canDeletePurchases: false,
        },
      },
    })

    const value = await createProxySessionCookieValue({ sessionToken: SESSION_TOKEN, user, nowMs })
    expect(value).toBeTruthy()
    expect(value!.length).toBeLessThan(350)

    const verified = await verifyProxySessionCookieValue(value!, SESSION_TOKEN, nowMs)
    expect(verified).toEqual({
      id: user.id,
      mustChangePassword: true,
      authorization: {
        deactivatedAt: null,
        email: '',
        access: {
          superAdmin: true,
          allowedMenus: null,
          canDeletePurchases: false,
        },
      },
    })
  })

  it('rejects payload tampering, signature tampering, and session token substitution', async () => {
    const nowMs = 1_760_000_000_000
    const value = await createProxySessionCookieValue({
      sessionToken: SESSION_TOKEN,
      user: sampleUser(),
      nowMs,
    })
    expect(value).toBeTruthy()

    const [payload, signature] = value!.split('.')
    const forgedJson = Buffer.from(JSON.stringify({
      ...JSON.parse(Buffer.from(payload!, 'base64url').toString('utf8')),
      sa: 1,
      am: null,
    })).toString('base64url')

    expect(await verifyProxySessionCookieValue(`${forgedJson}.${signature}`, SESSION_TOKEN, nowMs)).toBeNull()
    const flippedSigChar = signature!.endsWith('A') ? 'B' : 'A'
    expect(
      await verifyProxySessionCookieValue(
        `${payload}.${signature!.slice(0, -1)}${flippedSigChar}`,
        SESSION_TOKEN,
        nowMs,
      ),
    ).toBeNull()
    expect(await verifyProxySessionCookieValue(value!, OTHER_SESSION_TOKEN, nowMs)).toBeNull()
  })

  it('rejects expired cookies and future-dated cookies outside clock skew', async () => {
    const nowMs = 1_760_000_000_000
    const value = await createProxySessionCookieValue({
      sessionToken: SESSION_TOKEN,
      user: sampleUser(),
      nowMs,
    })

    expect(
      await verifyProxySessionCookieValue(
        value!,
        SESSION_TOKEN,
        nowMs + PROXY_SESSION_TTL_SECONDS * 1_000,
      ),
    ).toBeNull()
    expect(
      await verifyProxySessionCookieValue(
        value!,
        SESSION_TOKEN,
        nowMs - 60_000,
      ),
    ).toBeNull()
  })

  it('fails closed when no server-only signing secret exists and never trusts NEXT_PUBLIC_* vars', async () => {
    vi.stubEnv('PROXY_SESSION_SECRET', '')
    vi.stubEnv('AUTH_SESSION_SECRET', '')
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '')
    vi.stubEnv('SAAS_DEPOSIT_SYNC_TOKEN', '')
    vi.stubEnv('DATABASE_URL', '')
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'public-anon-key-must-never-sign-cookies-12345')

    expect(
      await createProxySessionCookieValue({
        sessionToken: SESSION_TOKEN,
        user: sampleUser(),
      }),
    ).toBeNull()
  })

  it('builds an immediate maxAge=0 deletion cookie for sign-out and invalidation', () => {
    expect(buildClearedProxySessionCookie(true)).toEqual({
      name: PROXY_SESSION_COOKIE,
      value: '',
      options: {
        httpOnly: true,
        sameSite: 'lax',
        secure: true,
        path: '/',
        maxAge: 0,
      },
    })
  })
})
