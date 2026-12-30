import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  authorization: vi.fn(),
  signOut: vi.fn(),
  menuOrder: vi.fn(),
  storageHealth: vi.fn(),
}))
vi.mock('@/lib/auth/current-user', () => ({ getCurrentUser: mocks.user }))
vi.mock('@/lib/auth/menu-access', () => ({ getUserAuthorization: mocks.authorization }))
vi.mock('@/lib/auth/server', () => ({ createClient: async () => ({ auth: { signOut: mocks.signOut } }) }))
vi.mock('@/lib/settings/sidebar-menu-settings', () => ({ getSidebarMenuOrder: mocks.menuOrder }))
vi.mock('@/lib/db/storage-health', () => ({ getCachedDatabaseStorageHealth: mocks.storageHealth }))
vi.mock('@/components/layout/app-shell', () => ({ AppShell: () => null }))
vi.mock('next/navigation', () => ({ redirect: (path: string) => { throw new Error(`redirect:${path}`) } }))
import AuthLayout from './layout'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.user.mockResolvedValue({ id: 'staff', mustChangePassword: false })
  mocks.authorization.mockResolvedValue({ deactivatedAt: null, access: { superAdmin: false, allowedMenus: ['/inventory'] } })
  mocks.menuOrder.mockResolvedValue({ version: 4, sections: ['inventory'], items: { inventory: ['/inventory'] } })
  mocks.storageHealth.mockResolvedValue({ status: 'ok', usedMb: 312, tablespaceUsedMb: 336, limitMb: 1024 })
})
describe('single-query authenticated layout guard', () => {
  it('passes current permissions, SSR sidebar menu order, and cached storage health without client waterfall', async () => {
    const view = await AuthLayout({ children: 'content' })
    expect(view.props.menuAccess).toEqual({ superAdmin: false, allowedMenus: ['/inventory'] })
    expect(view.props.initialMenuOrder).toEqual({ version: 4, sections: ['inventory'], items: { inventory: ['/inventory'] } })
    expect(view.props.dbStorageHealth).toMatchObject({ status: 'ok' })
    expect(mocks.authorization).toHaveBeenCalledExactlyOnceWith('staff', { id: 'staff', mustChangePassword: false })
    expect(mocks.menuOrder).toHaveBeenCalledExactlyOnceWith('staff')
  })
  it('skips getSidebarMenuOrder DB query when sidebarMenuOrder is already preloaded by session validation', async () => {
    const preloadedOrder = { version: 4, sections: ['dashboard'], items: { dashboard: ['/dashboard'] } }
    mocks.user.mockResolvedValue({ id: 'staff', mustChangePassword: false, sidebarMenuOrder: preloadedOrder })
    const view = await AuthLayout({ children: 'content' })
    expect(view.props.initialMenuOrder).toEqual(preloadedOrder)
    expect(mocks.menuOrder).not.toHaveBeenCalled()
  })
  it('still signs out deactivated users and fails closed for missing authorization', async () => {
    mocks.authorization.mockResolvedValue({ deactivatedAt: new Date(), access: null })
    await expect(AuthLayout({ children: null })).rejects.toThrow('redirect:/login?reason=deactivated')
    expect(mocks.signOut).toHaveBeenCalledTimes(1)
    mocks.authorization.mockResolvedValue(null)
    await expect(AuthLayout({ children: null })).rejects.toThrow('redirect:/login')
  })
  it('retains forced password changes and anonymous redirects', async () => {
    mocks.user.mockResolvedValue({ id: 'staff', mustChangePassword: true })
    await expect(AuthLayout({ children: null })).rejects.toThrow('redirect:/change-password')
    mocks.user.mockResolvedValue(null)
    await expect(AuthLayout({ children: null })).rejects.toThrow('redirect:/login')
  })
})
