import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { getProxyUser } from './proxy-user'
import {
  PROXY_SESSION_COOKIE,
  createProxySessionCookieValue,
} from './proxy-session-cookie'

const mocks = vi.hoisted(() => ({ validate: vi.fn() }))
vi.mock('./local-session', () => ({ LOCAL_SESSION_COOKIE: 'funtastic_session', validateLocalSession: mocks.validate }))

const TOKEN = 'a'.repeat(43)
const VERIFIED_USER = {
  id: 'verified-staff-id',
  mustChangePassword: false,
  authorization: {
    deactivatedAt: null as null,
    email: 'staff@example.com',
    access: {
      superAdmin: false,
      allowedMenus: ['/orders'],
      canDeletePurchases: false,
    },
  },
}

describe('Proxy identity validation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('PROXY_SESSION_SECRET', 'proxy-user-test-secret-material-32bytes')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('skips the remote database completely when a valid HMAC proxy snapshot cookie matches the session token', async () => {
    const signed = await createProxySessionCookieValue({
      sessionToken: TOKEN,
      user: VERIFIED_USER,
    })
    const request = new NextRequest('https://app.example/orders', {
      headers: { cookie: `funtastic_session=${TOKEN}; ${PROXY_SESSION_COOKIE}=${signed}` },
    })
    const response = NextResponse.next()

    const user = await getProxyUser(request, response)
    expect(user).toMatchObject({
      id: 'verified-staff-id',
      mustChangePassword: false,
      authorization: {
        access: { superAdmin: false, allowedMenus: ['/orders'], canDeletePurchases: false },
      },
    })
    expect(mocks.validate).not.toHaveBeenCalled()
  })

  it('falls back once to the database when the signed cookie is missing or expired and re-issues the signed cookie', async () => {
    mocks.validate.mockResolvedValue(VERIFIED_USER)
    const request = new NextRequest('https://app.example/orders', {
      headers: { cookie: `funtastic_session=${TOKEN}` },
    })
    const response = NextResponse.next()

    expect(await getProxyUser(request, response)).toEqual(VERIFIED_USER)
    expect(mocks.validate).toHaveBeenCalledExactlyOnceWith(TOKEN)
    const reissued = response.cookies.get(PROXY_SESSION_COOKIE)
    expect(reissued?.value).toBeTruthy()
    expect(reissued?.httpOnly).toBe(true)

    // Subsequent click with reissued cookie makes 0 DB queries
    mocks.validate.mockClear()
    const secondRequest = new NextRequest('https://app.example/orders', {
      headers: { cookie: `funtastic_session=${TOKEN}; ${PROXY_SESSION_COOKIE}=${reissued!.value}` },
    })
    expect((await getProxyUser(secondRequest, NextResponse.next()))?.id).toBe('verified-staff-id')
    expect(mocks.validate).not.toHaveBeenCalled()
  })

  it('clears a tampered or stale signed cookie when database fallback rejects the session', async () => {
    mocks.validate.mockResolvedValue(null)
    const request = new NextRequest('https://app.example/orders', {
      headers: { cookie: `funtastic_session=${TOKEN}; ${PROXY_SESSION_COOKIE}=tampered.value` },
    })
    const response = NextResponse.next()

    expect(await getProxyUser(request, response)).toBeNull()
    expect(mocks.validate).toHaveBeenCalledExactlyOnceWith(TOKEN)
    expect(response.cookies.get(PROXY_SESSION_COOKIE)?.maxAge).toBe(0)
  })

  it('never derives identity from an unverified cookie', async () => {
    mocks.validate.mockResolvedValue(null)
    expect(await getProxyUser(new NextRequest('https://app.example/orders'), NextResponse.next())).toBeNull()
    expect(mocks.validate).toHaveBeenCalledWith(undefined)
  })
})
