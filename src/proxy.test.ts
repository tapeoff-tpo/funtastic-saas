import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { proxy } from './proxy'

const mocks = vi.hoisted(() => ({ user: vi.fn(), access: vi.fn() }))
vi.mock('@/lib/auth/proxy-user', () => ({ getProxyUser: mocks.user }))
vi.mock('@/lib/auth/menu-access', () => ({ getUserMenuAccess: mocks.access }))
function request(path: string, method = 'GET') {
  return new NextRequest(`https://app.example${path}`, { method, headers: { cookie: 'funtastic_session=untrusted-cookie', referer: 'https://app.example/purchasing/china-shipments' } })
}
describe('request menu authorization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.user.mockResolvedValue({ id: 'staff-id', mustChangePassword: false })
    mocks.access.mockResolvedValue({ superAdmin: false, allowedMenus: ['/purchasing/china-shipments'] })
  })
  it('rejects a direct forbidden API despite an allowed Referer', async () => {
    const response = await proxy(request('/api/purchasing/items/export'))
    expect(response.status).toBe(403)
    expect(response.headers.get('Cache-Control')).toContain('no-store')
  })
  it('redirects forbidden page visits without rendering the page and blocks POST actions', async () => {
    expect((await proxy(request('/costs'))).headers.get('location')).toBe('https://app.example/access-denied')
    expect((await proxy(request('/costs', 'POST'))).status).toBe(403)
  })
  it('lets an allowed shipment request proceed', async () => {
    expect((await proxy(request('/api/purchasing/china-shipments/1/workbook'))).headers.get('x-middleware-next')).toBe('1')
  })
  it('forwards refreshed auth cookies to both the route request and browser', async () => {
    mocks.user.mockImplementationOnce(async (req, res) => {
      req.cookies.set('funtastic_session', 'refreshed-cookie')
      res.cookies.set('funtastic_session', 'refreshed-cookie')
      return { id: 'staff-id' }
    })
    const response = await proxy(request('/purchasing/china-shipments'))
    expect(response.headers.get('x-middleware-request-cookie')).toContain('refreshed-cookie')
    expect(response.cookies.get('funtastic_session')?.value).toBe('refreshed-cookie')
  })
  it('validates identity instead of trusting the mere presence of an auth cookie', async () => {
    mocks.user.mockResolvedValue(null)
    expect((await proxy(request('/api/purchasing/china-shipments/1/workbook'))).status).toBe(401)
    expect(mocks.access).not.toHaveBeenCalled()
  })
  it('leaves separately authenticated device endpoints and public metadata assets independent', async () => {
    expect((await proxy(request('/api/sms-bridge/messages', 'POST'))).headers.get('x-middleware-next')).toBe('1')
    expect((await proxy(new NextRequest('https://app.example/manifest.webmanifest'))).headers.get('x-middleware-next')).toBe('1')
    expect(mocks.user).not.toHaveBeenCalled()
  })
  it('exempts /api/bot/inquiries(/*) from login redirect for bot-token and unauthenticated JSON auth while enforcing menu access for session cookies', async () => {
    for (const path of [
      '/api/bot/inquiries',
      '/api/bot/inquiries/draft-targets',
      '/api/bot/inquiries/dispatch/claim',
      '/api/bot/inquiries/inq-1/complete',
    ]) {
      const noCookieRes = await proxy(new NextRequest(`https://app.example${path}`, { method: 'POST' }))
      expect(noCookieRes.headers.get('x-middleware-next')).toBe('1')
      expect(noCookieRes.headers.get('location')).toBeNull()

      const botTokenRes = await proxy(
        new NextRequest(`https://app.example${path}`, {
          method: 'POST',
          headers: { authorization: 'Bearer bot-secret' },
        }),
      )
      expect(botTokenRes.headers.get('x-middleware-next')).toBe('1')
      expect(botTokenRes.headers.get('location')).toBeNull()
    }
    expect(mocks.user).not.toHaveBeenCalled()

    // Session cookie without /cs/inquiries permission is still blocked with 403
    const forbiddenSessionRes = await proxy(request('/api/bot/inquiries/draft-targets', 'GET'))
    expect(forbiddenSessionRes.status).toBe(403)
  })
  it('exempts /api/orders/bulk/mark-external-shipped from login redirect for bot-token and unauthenticated JSON auth while enforcing /orders edit permission for session cookies', async () => {
    const path = '/api/orders/bulk/mark-external-shipped'
    const noCookieRes = await proxy(new NextRequest(`https://app.example${path}`, { method: 'POST' }))
    expect(noCookieRes.headers.get('x-middleware-next')).toBe('1')
    expect(noCookieRes.headers.get('location')).toBeNull()

    const bearerRes = await proxy(
      new NextRequest(`https://app.example${path}`, {
        method: 'POST',
        headers: { authorization: 'Bearer bot-secret' },
      }),
    )
    expect(bearerRes.headers.get('x-middleware-next')).toBe('1')
    expect(bearerRes.headers.get('location')).toBeNull()

    const xBotTokenRes = await proxy(
      new NextRequest(`https://app.example${path}`, {
        method: 'POST',
        headers: { 'x-bot-token': 'bot-secret', 'x-bot-id': 'sabangnet-sync-bot' },
      }),
    )
    expect(xBotTokenRes.headers.get('x-middleware-next')).toBe('1')
    expect(xBotTokenRes.headers.get('location')).toBeNull()
    expect(mocks.user).not.toHaveBeenCalled()

    // Session cookie without /orders permission is blocked with 403
    const forbiddenSessionRes = await proxy(request(path, 'POST'))
    expect(forbiddenSessionRes.status).toBe(403)

    // Session cookie with editable /orders permission is allowed
    mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/orders'] })
    const allowedSessionRes = await proxy(request(path, 'POST'))
    expect(allowedSessionRes.headers.get('x-middleware-next')).toBe('1')

    // Session cookie with read-only /orders permission is blocked on POST
    mocks.access.mockResolvedValueOnce({
      superAdmin: false,
      allowedMenus: ['/orders'],
      readOnlyMenus: ['/orders'],
    })
    const readOnlySessionRes = await proxy(request(path, 'POST'))
    expect(readOnlySessionRes.status).toBe(403)
  })
  it('exempts /api/bot/health from login redirect for unauthenticated and bot-token callers while enforcing /dashboard permission for session cookies', async () => {
    const path = '/api/bot/health'
    const noCookieRes = await proxy(new NextRequest(`https://app.example${path}`, { method: 'GET' }))
    expect(noCookieRes.headers.get('x-middleware-next')).toBe('1')
    expect(noCookieRes.headers.get('location')).toBeNull()

    const botTokenRes = await proxy(
      new NextRequest(`https://app.example${path}`, {
        method: 'GET',
        headers: { authorization: 'Bearer bot-secret' },
      }),
    )
    expect(botTokenRes.headers.get('x-middleware-next')).toBe('1')
    expect(botTokenRes.headers.get('location')).toBeNull()
    expect(mocks.user).not.toHaveBeenCalled()

    // Session without /dashboard permission is blocked with 403
    const forbiddenSessionRes = await proxy(request(path, 'GET'))
    expect(forbiddenSessionRes.status).toBe(403)

    // Admin session with /dashboard permission is allowed
    mocks.access.mockResolvedValueOnce({ superAdmin: true, allowedMenus: null })
    const allowedSessionRes = await proxy(request(path, 'GET'))
    expect(allowedSessionRes.headers.get('x-middleware-next')).toBe('1')
  })
  it('exempts /api/bot/trade(/*) from login redirect for bot-token and unauthenticated callers while enforcing trade menu permissions for session cookies', async () => {
    for (const path of [
      '/api/bot/trade/shipments',
      '/api/bot/trade/shipments/WH-261231-001/dispatch-result',
      '/api/bot/trade/shipments/WH-261231-001/unipass-sync',
    ]) {
      const noCookieRes = await proxy(new NextRequest(`https://app.example${path}`, { method: 'POST' }))
      expect(noCookieRes.headers.get('x-middleware-next')).toBe('1')
      expect(noCookieRes.headers.get('location')).toBeNull()

      const botTokenRes = await proxy(
        new NextRequest(`https://app.example${path}`, {
          method: 'POST',
          headers: { authorization: 'Bearer bot-secret' },
        }),
      )
      expect(botTokenRes.headers.get('x-middleware-next')).toBe('1')
      expect(botTokenRes.headers.get('location')).toBeNull()
    }
    expect(mocks.user).not.toHaveBeenCalled()

    // Session cookie with /purchasing/china-shipments is allowed
    const allowedSessionRes = await proxy(request('/api/bot/trade/shipments', 'GET'))
    expect(allowedSessionRes.headers.get('x-middleware-next')).toBe('1')

    // Session cookie without trade menu permission is blocked with 403
    mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/orders'] })
    const forbiddenSessionRes = await proxy(request('/api/bot/trade/shipments', 'POST'))
    expect(forbiddenSessionRes.status).toBe(403)
  })
  it('exempts /api/bot/costs(/*) from login redirect for bot-token and unauthenticated callers while enforcing /costs menu permissions for session cookies', async () => {
    const path = '/api/bot/costs/batches'
    const noCookieRes = await proxy(new NextRequest(`https://app.example${path}`, { method: 'POST' }))
    expect(noCookieRes.headers.get('x-middleware-next')).toBe('1')
    expect(noCookieRes.headers.get('location')).toBeNull()

    const botTokenRes = await proxy(
      new NextRequest(`https://app.example${path}`, {
        method: 'POST',
        headers: { authorization: 'Bearer bot-secret' },
      }),
    )
    expect(botTokenRes.headers.get('x-middleware-next')).toBe('1')
    expect(botTokenRes.headers.get('location')).toBeNull()
    expect(mocks.user).not.toHaveBeenCalled()

    // Session cookie without /costs permission is blocked with 403
    mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/orders'] })
    const forbiddenSessionRes = await proxy(request(path, 'GET'))
    expect(forbiddenSessionRes.status).toBe(403)

    // Session cookie with /costs permission is allowed
    mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/costs'] })
    const allowedSessionRes = await proxy(request(path, 'GET'))
    expect(allowedSessionRes.headers.get('x-middleware-next')).toBe('1')
  })
  it('exempts /api/bot/analytics/sales-reports from login redirect for unauthenticated and bot-token callers while enforcing /analytics permission for session cookies', async () => {
    const path = '/api/bot/analytics/sales-reports'
    const noCookieRes = await proxy(new NextRequest(`https://app.example${path}`, { method: 'POST' }))
    expect(noCookieRes.headers.get('x-middleware-next')).toBe('1')
    expect(noCookieRes.headers.get('location')).toBeNull()

    const botTokenRes = await proxy(
      new NextRequest(`https://app.example${path}`, {
        method: 'POST',
        headers: { authorization: 'Bearer bot-secret' },
      }),
    )
    expect(botTokenRes.headers.get('x-middleware-next')).toBe('1')
    expect(botTokenRes.headers.get('location')).toBeNull()
    expect(mocks.user).not.toHaveBeenCalled()

    mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/orders'] })
    const forbiddenSessionRes = await proxy(request(path, 'GET'))
    expect(forbiddenSessionRes.status).toBe(403)

    mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/analytics'] })
    const allowedSessionRes = await proxy(request(path, 'GET'))
    expect(allowedSessionRes.headers.get('x-middleware-next')).toBe('1')
  })
  it('exempts /api/bot/analytics/product-intelligence from login redirect for unauthenticated and bot-token callers while enforcing /analytics permission for session cookies', async () => {
    const path = '/api/bot/analytics/product-intelligence'
    const noCookieRes = await proxy(new NextRequest(`https://app.example${path}`, { method: 'GET' }))
    expect(noCookieRes.headers.get('x-middleware-next')).toBe('1')
    expect(noCookieRes.headers.get('location')).toBeNull()

    const botTokenRes = await proxy(
      new NextRequest(`https://app.example${path}`, {
        method: 'GET',
        headers: { authorization: 'Bearer bot-secret' },
      }),
    )
    expect(botTokenRes.headers.get('x-middleware-next')).toBe('1')
    expect(botTokenRes.headers.get('location')).toBeNull()
    expect(mocks.user).not.toHaveBeenCalled()

    mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/orders'] })
    const forbiddenSessionRes = await proxy(request(path, 'GET'))
    expect(forbiddenSessionRes.status).toBe(403)

    mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/analytics'] })
    const allowedSessionRes = await proxy(request(path, 'GET'))
    expect(allowedSessionRes.headers.get('x-middleware-next')).toBe('1')
  })
  it('exempts /api/bot/analytics/settlement-calendar from login redirect for bot-token and unauthenticated callers while enforcing /analytics/settlements permissions for session cookies', async () => {
    const path = '/api/bot/analytics/settlement-calendar'
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
      const noCookieRes = await proxy(new NextRequest(`https://app.example${path}`, { method }))
      expect(noCookieRes.headers.get('x-middleware-next')).toBe('1')
      expect(noCookieRes.headers.get('location')).toBeNull()

      const bearerRes = await proxy(
        new NextRequest(`https://app.example${path}`, {
          method,
          headers: { authorization: 'Bearer bot-secret' },
        }),
      )
      expect(bearerRes.headers.get('x-middleware-next')).toBe('1')
      expect(bearerRes.headers.get('location')).toBeNull()

      const xBotTokenRes = await proxy(
        new NextRequest(`https://app.example${path}`, {
          method,
          headers: { 'x-bot-token': 'bot-secret' },
        }),
      )
      expect(xBotTokenRes.headers.get('x-middleware-next')).toBe('1')
      expect(xBotTokenRes.headers.get('location')).toBeNull()
    }
    expect(mocks.user).not.toHaveBeenCalled()

    mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/orders'] })
    const forbiddenSessionRes = await proxy(request(path, 'GET'))
    expect(forbiddenSessionRes.status).toBe(403)

    mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/analytics/settlements'] })
    const allowedSessionRes = await proxy(request(path, 'POST'))
    expect(allowedSessionRes.headers.get('x-middleware-next')).toBe('1')

    mocks.access.mockResolvedValueOnce({
      superAdmin: false,
      allowedMenus: ['/analytics/settlements'],
      readOnlyMenus: ['/analytics/settlements'],
    })
    const readOnlyWriteRes = await proxy(request(path, 'PATCH'))
    expect(readOnlyWriteRes.status).toBe(403)
  })
  it('exempts /api/bot/quarantine/sync from login redirect for bot-token and unauthenticated callers while enforcing quarantine menu permissions for session cookies', async () => {
    const path = '/api/bot/quarantine/sync'
    const noCookieRes = await proxy(new NextRequest(`https://app.example${path}`, { method: 'GET' }))
    expect(noCookieRes.headers.get('x-middleware-next')).toBe('1')
    expect(noCookieRes.headers.get('location')).toBeNull()

    const botTokenRes = await proxy(
      new NextRequest(`https://app.example${path}`, {
        method: 'POST',
        headers: { authorization: 'Bearer bot-secret' },
      }),
    )
    expect(botTokenRes.headers.get('x-middleware-next')).toBe('1')
    expect(botTokenRes.headers.get('location')).toBeNull()
    expect(mocks.user).not.toHaveBeenCalled()

    // Session cookie without quarantine/trade permission is blocked with 403
    mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/orders'] })
    const forbiddenSessionRes = await proxy(request(path, 'GET'))
    expect(forbiddenSessionRes.status).toBe(403)

    // Session cookie with /purchasing/quarantine permission is allowed
    mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/purchasing/quarantine'] })
    const allowedSessionRes = await proxy(request(path, 'GET'))
    expect(allowedSessionRes.headers.get('x-middleware-next')).toBe('1')
  })
  it('exempts /api/bot/marketing/calendar from login redirect for bot-token and unauthenticated callers while enforcing /marketing/calendar permissions for session cookies', async () => {
    const path = '/api/bot/marketing/calendar'
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
      const noCookieRes = await proxy(new NextRequest(`https://app.example${path}`, { method }))
      expect(noCookieRes.headers.get('x-middleware-next')).toBe('1')
      expect(noCookieRes.headers.get('location')).toBeNull()

      const bearerRes = await proxy(
        new NextRequest(`https://app.example${path}`, {
          method,
          headers: { authorization: 'Bearer bot-secret' },
        }),
      )
      expect(bearerRes.headers.get('x-middleware-next')).toBe('1')
      expect(bearerRes.headers.get('location')).toBeNull()

      const xBotTokenRes = await proxy(
        new NextRequest(`https://app.example${path}`, {
          method,
          headers: { 'x-bot-token': 'bot-secret' },
        }),
      )
      expect(xBotTokenRes.headers.get('x-middleware-next')).toBe('1')
      expect(xBotTokenRes.headers.get('location')).toBeNull()
    }
    expect(mocks.user).not.toHaveBeenCalled()

    // Session cookie without /marketing/calendar permission is blocked with 403
    mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/orders'] })
    const forbiddenSessionRes = await proxy(request(path, 'GET'))
    expect(forbiddenSessionRes.status).toBe(403)

    // Session cookie with editable /marketing/calendar permission is allowed
    mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/marketing/calendar'] })
    const allowedSessionRes = await proxy(request(path, 'POST'))
    expect(allowedSessionRes.headers.get('x-middleware-next')).toBe('1')

    // Session cookie with read-only /marketing/calendar permission is blocked on write
    mocks.access.mockResolvedValueOnce({
      superAdmin: false,
      allowedMenus: ['/marketing/calendar'],
      readOnlyMenus: ['/marketing/calendar'],
    })
    const readOnlyWriteRes = await proxy(request(path, 'PATCH'))
    expect(readOnlyWriteRes.status).toBe(403)
  })
  it('allows unauthenticated access to PWA manifest and icon assets without login redirect', async () => {
    for (const assetPath of ['/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png']) {
      const response = await proxy(new NextRequest(`https://app.example${assetPath}`))
      expect(response.headers.get('x-middleware-next')).toBe('1')
      expect(response.headers.get('location')).toBeNull()
    }
    expect(mocks.user).not.toHaveBeenCalled()
  })
  it('redirects unauthenticated /inventory/dead-stock and /analytics/dead-stock visits to /login and enforces menu permissions', async () => {
    for (const path of ['/inventory/dead-stock', '/analytics/dead-stock']) {
      const noCookieRes = await proxy(new NextRequest(`https://app.example${path}`, { method: 'GET' }))
      expect(noCookieRes.status).toBe(307)
      expect(noCookieRes.headers.get('location')).toBe('https://app.example/login')

      mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/orders'] })
      const forbiddenRes = await proxy(request(path, 'GET'))
      expect(forbiddenRes.headers.get('location')).toBe('https://app.example/access-denied')

      mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/inventory/dead-stock'] })
      const allowedRes = await proxy(request(path, 'GET'))
      expect(allowedRes.headers.get('x-middleware-next')).toBe('1')
    }

    // Export route allows bot-token & unauth JSON auth, while enforcing menu permissions for session cookies
    const exportPath = '/api/analytics/product-intelligence/export'
    const exportNoCookie = await proxy(new NextRequest(`https://app.example${exportPath}`, { method: 'GET' }))
    expect(exportNoCookie.headers.get('x-middleware-next')).toBe('1')
    mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/orders'] })
    expect((await proxy(request(exportPath, 'GET'))).status).toBe(403)
    mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/inventory/dead-stock'] })
    expect((await proxy(request(exportPath, 'GET'))).headers.get('x-middleware-next')).toBe('1')

    // Reserve-exclusion toggle route respects read-only & session permissions
    const reservePath = '/api/analytics/dead-stock/reserve-exclusions'
    mocks.access.mockResolvedValueOnce({ superAdmin: false, allowedMenus: ['/inventory/dead-stock'] })
    expect((await proxy(request(reservePath, 'POST'))).headers.get('x-middleware-next')).toBe('1')
    mocks.access.mockResolvedValueOnce({
      superAdmin: false,
      allowedMenus: ['/inventory/dead-stock'],
      readOnlyMenus: ['/inventory/dead-stock'],
    })
    expect((await proxy(request(reservePath, 'POST'))).status).toBe(403)
  })
  it('clears any residual proxy snapshot cookie when visiting /login', async () => {
    const req = new NextRequest('https://app.example/login', {
      headers: { cookie: 'funtastic_session=revoked; funtastic_proxy_session=stale.sig' },
    })
    const response = await proxy(req)
    expect(response.headers.get('x-middleware-next')).toBe('1')
    expect(response.cookies.get('funtastic_proxy_session')?.maxAge).toBe(0)
    expect(mocks.user).not.toHaveBeenCalled()
  })
})
