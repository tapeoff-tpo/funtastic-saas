import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PROXY_SESSION_COOKIE } from '@/lib/auth/proxy-session-cookie'
import {
  LOGIN_SESSION_MODE_COOKIE,
  LOGIN_SESSION_PROOF_COOKIE,
} from '@/lib/auth/login-session'

const mocks = vi.hoisted(() => ({
  signOut: vi.fn(),
  cookieSet: vi.fn(),
}))

vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({
    auth: { signOut: mocks.signOut },
  }),
}))

vi.mock('next/headers', () => ({
  cookies: async () => ({ set: mocks.cookieSet }),
  headers: async () => new Headers({
    host: 'funtastic-saas-vercel.vercel.app',
    'x-forwarded-proto': 'https',
  }),
}))

vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`)
  },
}))

import { signOut } from './actions'

describe('signOut server action', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('revokes the DB session and clears the proxy snapshot and login session cookies before redirecting', async () => {
    await expect(signOut()).rejects.toThrow('redirect:/login')
    expect(mocks.signOut).toHaveBeenCalledOnce()

    const clearedNames = mocks.cookieSet.mock.calls.map((call) => call[0])
    expect(clearedNames).toContain(PROXY_SESSION_COOKIE)
    expect(clearedNames).toContain(LOGIN_SESSION_MODE_COOKIE)
    expect(clearedNames).toContain(LOGIN_SESSION_PROOF_COOKIE)
    for (const [, value, options] of mocks.cookieSet.mock.calls) {
      expect(value).toBe('')
      expect(options).toMatchObject({ maxAge: 0, httpOnly: true, path: '/' })
    }
  })
})
