import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Sidebar } from '@/components/layout/sidebar'

let pathname = '/orders'

vi.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push: vi.fn() }),
}))

vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    auth: { signOut: vi.fn() },
  }),
}))

vi.mock('@/components/layout/nav-state', () => ({
  useNavState: () => ({
    favorites: [],
    toggleFavorite: vi.fn(),
    isFavorite: () => false,
  }),
}))

vi.mock('@/components/layout/sidebar-menu-order', async () => {
  const actual = await vi.importActual<typeof import('@/components/layout/sidebar-menu-order')>(
    '@/components/layout/sidebar-menu-order',
  )
  return {
    ...actual,
    fetchSidebarMenuOrder: vi.fn(async () => null),
    readSidebarMenuOrder: vi.fn(() => null),
  }
})

describe('Sidebar', () => {
  it('always displays order-related items expanded at the top without a collapse arrow', () => {
    pathname = '/orders'
    render(<Sidebar />)

    expect(screen.getByText('전체 주문')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '주문관련' })).not.toBeInTheDocument()
  })

  it('keeps order-related items visible even when on dashboard and places settings as a footer gear icon', () => {
    pathname = '/dashboard'
    render(<Sidebar />)

    expect(screen.getByText('전체 주문')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '설정' })).toHaveAttribute('href', '/settings')
  })
})
