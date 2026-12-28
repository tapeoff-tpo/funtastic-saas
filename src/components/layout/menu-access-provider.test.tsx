import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MENU_ACCESS_POLL_INTERVAL_MS,
  MenuAccessProvider,
  useMenuAccess,
} from './menu-access-provider'
import type { MenuAccess } from '@/lib/auth/menu-permissions'

const refreshRouter = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: refreshRouter }),
}))

function Probe() {
  const access = useMenuAccess()
  return <div data-testid="menus">{access.allowedMenus ? access.allowedMenus.join(',') : 'all'}</div>
}

describe('MenuAccessProvider polling discipline', () => {
  const initialAccess: MenuAccess = {
    superAdmin: false,
    allowedMenus: ['/orders'],
  }

  beforeEach(() => {
    refreshRouter.mockReset()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-28T12:00:00Z'))
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('uses SSR initialAccess immediately and suppresses 30s and window focus bursts within 5 minutes', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(initialAccess), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    render(
      <MenuAccessProvider initialAccess={initialAccess}>
        <Probe />
      </MenuAccessProvider>,
    )

    expect(screen.getByTestId('menus')).toHaveTextContent('/orders')
    expect(MENU_ACCESS_POLL_INTERVAL_MS).toBeGreaterThanOrEqual(5 * 60_000)
    expect(fetchMock).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(120_000)
      window.dispatchEvent(new Event('focus'))
    })
    expect(fetchMock).not.toHaveBeenCalled()

    // Reaches 5-minute mark -> polls once
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ superAdmin: false, allowedMenus: ['/orders', '/inventory'] }), { status: 200 }),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MENU_ACCESS_POLL_INTERVAL_MS - 150_000)
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('menus')).toHaveTextContent('/orders,/inventory')
    expect(refreshRouter).toHaveBeenCalledOnce()
  })

  it('skips background polling while hidden and refreshes once when focused after 5+ minutes', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(initialAccess), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    render(
      <MenuAccessProvider initialAccess={initialAccess}>
        <Probe />
      </MenuAccessProvider>,
    )

    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MENU_ACCESS_POLL_INTERVAL_MS + 60_000)
    })
    expect(fetchMock).not.toHaveBeenCalled()

    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
